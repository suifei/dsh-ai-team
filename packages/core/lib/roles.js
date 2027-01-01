/** QA 和 PMO 的执行器。能用程序判断的不启动模型；模型只交结论，结论由程序执行。 */
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { Refused } from '#hub';
import { boolean, choice, integer, list, params, text } from './args.js';
import { LIBRARY, READ_TOOLS } from './loop.js';
import { msg, Problem } from './messages.js';
import { SHELL } from './proc.js';
import { boardText, pmoBrief, qaBrief, resultOf, unclosed } from './prompts.js';
import { clip, describe, firstOf, short } from './score.js';

/** 验收命令怎么跑。PMO 和 QA 都能写，工程师改不了，写错了任务就卡住，所以写之前要知道。 */
const EACH = `Each command runs on its own in the project root, with ${SHELL}, and exits with 0 once it is met. The engineer cannot change it, so a wrong one blocks the task`;

/** 审查一条已投递的任务。@returns {Promise<'pass'|'fail'|'down'|'stale'|'cancelled'>} */
export async function review(kit, qa, issue, signal) {
	const { hub, repo, ci } = kit, id = issue.id;
	const send = (result) => {
		try { hub.verdict(qa.name, id, { head: issue.head, ...result }); return result.pass ? 'pass' : 'fail'; }
		catch (error) { if (error instanceof Refused) return 'stale'; throw error; }
	};
	return repo.temp(issue.mode === 'code' ? issue.head : null, async (copy) => {
		const { dir } = copy;
		let score = null;
		if (issue.mode !== 'reply') {
			score = await ci.judge(copy, issue, { signal });
			if (signal.aborted) return 'stale';
			if (!score.pass) return send({ pass: false, problems: msg(issue.mode === 'code' ? 'failed_clean' : 'failed_main', { score: describe(score), output: clip(score.output, 3000) }) });
		}
		let said = null;
		const base = issue.mode === 'code' ? await repo.base(issue.head) : null;
		const talk = hub.talk(id);
		const answer = issue.mode === 'reply' ? resultOf(talk) : '';
		const session = await kit.session({
			role: 'qa', member: qa.name, kind: 'review', issue: id, title: msg('title_review', { id, title: issue.title }), cwd: dir, model: qa.models[0], baseTools: issue.mode === 'reply' ? [...READ_TOOLS, 'web_search', 'web_fetch'] : READ_TOOLS, guard: kit.guard(dir, { readOnly: true }),
			since: hub.agreements.live, base,
			brief: qaBrief({ hub, issue, talk: issue.mode === 'reply' ? talk.filter((row) => row.body !== answer) : talk, answer, score,
				stat: base ? await repo.diff(base, issue.head, { stat: true }) : '', diff: base ? await repo.diff(base, issue.head) : '', later: base ? (await repo.log({ from: base, merges: true })).map((row) => `- ${row.title}`).join('\n') : '', save: kit.save }),
			signal,
			tools: [{ name: 'verdict', final: true, description: `Give your verdict. If the result passes, write in note what you checked. If it does not, list the concrete problems${issue.mode === 'reply' ? '' : '; if one command can reproduce a problem, put it in check'}.`,
				parameters: params({ pass: boolean('Whether the result passes'), note: text('If it passes: what you checked, point by point, and how, in a few sentences. The whole team can look it up'), problems: list('Leave empty if it passes', params({ where: text('Where it is'), now: text('What happens now'), expect: text('What should happen'), verify: text('How to verify it') })), ...issue.mode === 'reply' ? {} : { check: text(`Optional. A command that fails now and will pass once the problem is fixed. ${EACH}`) }, conflict: text('Optional. Only if rules contradict each other and you cannot judge right or wrong: which two, and what each of them says. The PMO then decides; the result neither passes nor goes back') }, ['pass']),
				run: async (args) => {
					if (args.conflict?.trim()) { said = { pass: false, conflict: args.conflict }; return { text: 'Received. The PMO will decide.', end: 'done' }; }
					if (args.pass) { said = { pass: true, note: args.note }; return { text: 'Received', end: 'done' }; }
					if (!args.problems?.length) return 'If it does not pass, problems must not be empty.';
					const check = args.check?.trim() ?? '';
					if (check) {
						const row = await ci.run(dir, check, { slot: id, signal });
						if (row.ok) return 'This command passes now, so it does not reproduce the problem. Give one that fails, or leave check empty.';
						if (row.code === 126 || row.code === 127 || row.timedOut) return `This command could not be run properly: ${clip(row.output, 500)}`;
					}
					said = { pass: false, checks: check ? [check] : [], problems: msg('problems', { rows: args.problems, check }) };
					return { text: 'Received', end: 'done' };
				} }],
		});
		if (session.ended === 'down') { hub.undispatch(qa.name, id); return 'down'; }
		if (signal.aborted || session.ended === 'aborted') return 'cancelled';
		if (said) return send({ ...said, agreed: session.seen });
		throw session.error ? new Error(session.error) : new Problem(msg('nothing_judged'));       // 交给调度歇一会儿再投递，连续几次就转 PMO
	});
}

/** 任务的各项内容。发布前后都能改的是前一组；后一组只在计划里能改，发布以后就定了。 */
const TASK = {
	title: text('Title'), detail: text('What to do, clear enough that the engineer has no questions'), accept: text('Acceptance criteria'), checks: list(`Commands that verify the task. ${EACH}`),
	scope: list('Files that may be changed, for example src/api/**. Leave it out if there is no limit'),
	who: text('Name of the engineer who should do it: the one whose post suits it best, or the one the human asked for. The task waits for that person. Leave it out if it makes no difference; then whoever is free takes it'),
}, PLAN = {
	goal: text('Id of the goal it belongs to'), kind: choice(['code', 'reply'], 'code: change the code; reply: deliver an answer, for example the result of some research'), deps: list('Ids of the tasks it depends on'),
	prio: integer('Priority. Higher numbers go first. Default 0'), setup: boolean('Whether this task is there to make the project commands pass'),
};
const NEW_TASK = params({ id: text('Task id, unique in the project, for example T1'), ...TASK, ...PLAN }, ['id', 'goal', 'title', 'detail', 'accept']);
const ACCEPTANCE = params({
	goal: text('Goal id in this proposal'), expect: text('An observable result in everyday language, with a specific example or boundary'),
	verify: text('How the person can tell it works: concrete actions and what to compare, not shell syntax'),
	command: text('Optional project-relative automated check run on final delivery. Omit for a manual sign-off. Never use a placeholder command'),
	minPassed: integer('Minimum passing test count, only if specified'),
}, ['goal', 'expect', 'verify']);
const GOAL = params({ id: text('Goal id, for example G1'), text: text('The goal, word for word. Say clearly at which point it counts as done') });
const set = (fields) => params(fields, [], 'Only the fields to change');

/** 留给谁做的，只能是现在有的工程师。写错了名字，任务会落到随便哪个人手上，谁也不知道。 */
function meantFor(kit, rows) {
	const names = kit.roster().agents.map((one) => one.name);
	return rows.map((row) => {
		if (typeof row?.who !== 'string') return row;
		const who = row.who.trim().replace(/^@/, '');
		if (who !== '' && !names.includes(who)) throw new Refused(`There is no engineer called “${who}”. The engineers are: ${names.join(', ') || 'nobody at the moment'}`);
		return { ...row, who };
	});
}
/** 几条改动，每条的 set 里可能写了 who。 */
const changes = (kit, rows = []) => { const sets = meantFor(kit, rows.map((row) => row.set)); return rows.map((row, n) => ({ ...row, set: sets[n] })); };

/** tell：会话中途当场回人类一句。只有正在回应人类的会话才有。标了 final 的做了就收不回来，之前要先看完人类刚送进来的话。 */
export function pmoTools(kit, { dir, signal, tell, review, checkReview }) {
	const { hub, repo, ci } = kit;
	return [
		...(tell && hub.get('integration_wait')?.after !== undefined ? [{ name: 'resume_integration', final: true, description: 'Request a fresh review only when the current human message resolves the open question or explicitly rejects the proposed change and keeps the original goal. Not for a progress question, delay, or discussion. To accept a proposal use accept_proposal instead.',
			parameters: params({ said: integer('The number of the human chat line that settled the question') }), run: ({ said }) => kit.resumeReview(said, signal) }] : []),
		...(review ? [{ name: 'approve_integration', final: true, description: 'Confirm that the reviewed work has no gaps against the goals and agreements. This ends the review. Do not approve if evidence is missing, a decision is pending or you added work.',
			parameters: params({ summary: text('What you verified against the requirements and how. This goes to the human when all goals are complete') }), run: ({ summary }) => {
				if (hub.get('integration_wait')) throw new Refused('Wait for the human decision before approving');
				if (!review.ok) throw new Refused('Integration checks failed. Add the missing work or ask the human');
				review.summary = summary.trim();
				return { text: 'Received', end: 'done' };
			} }] : []),
		{ name: 'run_on_main', description: 'Run a command in a fresh copy of the latest main branch, to find out how things stand or to try a command before you put it into checks.', parameters: params({ command: text('Command') }), run: async (args) => {
			const refused = kit.guard(dir)('bash', args);
			if (refused) return refused;
			const row = await repo.temp(null, ({ dir: at }) => ci.run(at, args.command, { slot: 'pmo', signal }));
			return `${row.ok ? 'Succeeded' : `Failed with exit code ${row.code}`}\n${row.output}`;
		} },
		{ name: 'propose', final: true, description: 'Make a proposal to the human. Required before goals are added or changed and before the direction changes. If there are several options, put only the one you recommend into goals: that is the one carried out when the human agrees. If they prefer another one they will say so, and you propose again.', parameters: params({ text: text('The options, your recommendation, and what it costs'), goals: list('The goals in this proposal, word for word. Leave it empty if it is not about goals', GOAL), acceptance: list('Draft acceptance items. At least one for each goal, even when the human only described a wish', ACCEPTANCE) }, ['text', 'goals']), run: (args) => {
			const id = hub.tx(() => {
				const proposal = hub.propose(args.text, args.goals);
				const preview = kit.acceptance.draft(proposal, args.goals, args.acceptance);
				if (review || hub.get('integration_wait')) hub.set('integration_wait', { proposal, after: hub.chat.last });
				hub.chat.notice('proposal', msg('proposal', { id: proposal, text: [args.text, preview].filter(Boolean).join('\n\n'), goals: args.goals }));
				return proposal;
			});
			return `Proposal #${id} has been sent to the human together with a note on how to agree. The program tells you when they do. You can finish now; do not repeat the proposal in your reply, and do not ask them to choose something and agree in the same sentence.`;
		} },
		{ name: 'accept_proposal', final: true, description: 'The human has accepted the proposal that is waiting, but not with a plain yes, so the program left it to you. Use this only if they accept it as it stands. If they want something different, make a new proposal.', parameters: params({ said: integer('The chat line in which the human accepts it. For chat 37, fill in 37') }), run: async ({ said }) => { const id = await kit.accept(said, signal); return { text: `Proposal #${id} is confirmed. You will be called again to carry it out.`, end: 'done' }; } },
		{ name: 'set_commands', final: true, description: `Register the build, test and integration test commands. They run in the project root with ${SHELL}. The program tries them right away and returns the result.`, parameters: params({ build: text('Build, including installing the dependencies. “none” if there is no such step'), test: text('Tests'), integration: text('Integration test') }), run: async (args) => {
			await kit.ensureIgnored();
			if (checkReview) await checkReview();
			hub.tx(() => { hub.setCommands(args); hub.set('main_tests', null); });                   // 换了命令，数法也变了
			const result = await kit.verifyCommands();
			if (result.ok && result.uncounted) return 'The trial run passed. The commands are ready to use. One thing: the program cannot tell from the output how many tests ran, so it will not notice if tests disappear later. If the test tool has an option that lists every test or prints a summary (go test needs -v, for example), register the command with it. Or let the command print the line AI_TEAM_RESULT passed=12 failed=0 at the end.';
			return result.ok ? 'The trial run passed. The commands are ready to use.' : `The trial run failed: ${result.detail}\nChange the commands and register them again, or put a setup task into the WBS that fixes it. Until it is fixed only setup tasks are published. If it is a lot of work, split it into several tasks that follow one another, all marked setup.`;
		} },
		{ name: 'save_wbs', final: true, description: 'Save the WBS: add goals and tasks, and change or delete tasks that have not been published. If one item is not valid, nothing is saved.', parameters: params({
			goals: list('Ids of the goals to write, for example G1. The program fills in the text the human confirmed, so do not copy it'), leaves: list('New tasks', NEW_TASK),
			change: list('Changes to tasks that have not been published', params({ id: text('Task id'), set: set({ ...TASK, ...PLAN }) })),
			drop: list('Ids of unpublished tasks to delete'), confirm: integer('Number of the proposal the human confirmed') }, []), run: (args) => {
			if (!hub.commands) throw new Refused('Register the project commands first');
			const ids = hub.saveWbs({ ...args, leaves: meantFor(kit, args.leaves ?? []), change: Object.fromEntries(changes(kit, args.change).map((row) => [row.id, row.set])) });
			return `Saved.${ids.length > 0 ? ` Published: ${ids.map((id) => `#${id}`).join(', ')}.` : ''}\n${boardText(hub)}`;
		} },
		{ name: 'pause', final: true, description: 'Pause the work so that you can revise the plan, once the human has confirmed a change of goals.', parameters: params({ confirm: integer('Number of the proposal the human confirmed') }), run: ({ confirm }) => { hub.pause({ confirm }); return `Paused. Tasks that are not closed:\n${unclosed(hub).map((row) => `#${row.id} ${row.title} (${row.status})`).join('\n') || 'None'}\nWhen the WBS is ready, call resume and say what happens to each of them.`; } },
		{ name: 'resume', final: true, description: 'The revision is finished: resume the work. Say for every task that is not closed what happens to it. keep: it stays as it is; rewrite: adjust it to the new goals; void: cancel it.', parameters: params({ changes: list('One entry for every task that is not closed', params({ issue: integer('Task number'), action: choice(['keep', 'rewrite', 'void']), note: text('Explanation. Not needed for keep'), set: set(TASK) }, ['issue', 'action'])) }), run: (args) => { hub.resume({ changes: changes(kit, args.changes) }); return hub.paused ? 'The plan is saved. The human has stopped the work, so it goes on when they say so.' : 'Work continues.'; } },
		{ name: 'resolve', final: true, description: 'Deal with a stuck task. reopen: open it again after changing the requirements or the approach; recheck: it got stuck in review and the rules are settled now, so QA reviews the same result again; void: cancel it.', parameters: params({ issue: integer('Task number'), action: choice(['reopen', 'recheck', 'void']), note: text('What you decided and why. The engineer and QA will see it'), set: set(TASK), restart: boolean('Only for reopen. true: drop the old code and start again from the main branch (default); false: go on from the best result') }, ['issue', 'action', 'note']), run: ({ issue, set: fields, ...rest }) => { hub.resolve(issue, { ...rest, set: meantFor(kit, [fields])[0] }); return 'Done.'; } },
		{ name: 'ask_about_file', description: 'Ask what an uncommitted file is for, without waiting for an answer. Only for incidental files unrelated to acceptance. Use ask_human for a decision.', parameters: params({ path: text('File listed in the main folder') }), run: ({ path }) => {
			if (!Object.hasOwn(kit.humanFiles, path)) throw new Refused('This is not an uncommitted file in the main folder');
			return hub.tx(() => {
				const known = hub.get('human_files'), row = known[path];
				if (row.asked === row.mark) return 'Already asked';
				hub.set('human_files', { ...known, [path]: { ...row, asked: row.mark } });
				hub.chat.notice('question', msg('file_purpose', { file: path }));
				return 'Sent to the human';
			});
		} },
		{ name: 'mark_file', description: 'Record what a file is for that the human put into the main folder.', parameters: params({ path: text('File'), use: choice(['use', 'manage', 'ignore'], 'use: for reference; manage: should become part of the project; ignore: has nothing to do with the project'), note: text('What it is') }), run: (args) => { hub.tx(() => hub.set('human_files', { ...(hub.get('human_files') ?? {}), [args.path]: { ...hub.get('human_files')?.[args.path], mark: kit.humanFiles?.[args.path] ?? null, use: args.use, note: args.note } })); return 'Recorded'; } },
		{ name: 'ask_human', final: true, description: 'Ask the human a question. It is put into the conversation; do not wait for the answer.', parameters: params({ question: text('The question, with the options and your recommendation') }), run: (args) => { hub.tx(() => { if (review || hub.get('integration_wait')) hub.set('integration_wait', { ...hub.get('integration_wait'), after: hub.chat.last }); hub.chat.notice('question', args.question); }); return 'Sent to the human'; } },
		...(tell ? [{ name: 'tell_human', description: 'Answer the human right away and go on working. Only for a message they sent you while you were at work, when they should not have to wait until you are finished. Otherwise put it into the text you finish with.', parameters: params({ text: text('What to tell them') }), run: (args) => tell(args.text) }] : []),
	];
}

/** 主目录里新出现或改过的、人类没提交的文件。看过一次就记下来，不重复问。 */
const isRule = (kit, file) => { const name = file.slice(file.lastIndexOf('/') + 1).toLowerCase(); return kit.ruleFiles().some((one) => one.toLowerCase() === name); };
export async function newHumanFiles(kit) {
	const { hub, repo } = kit, dirty = await repo.dirty(), known = hub.get('human_files') ?? {};
	kit.humanFiles = dirty;
	const fresh = Object.keys(dirty).filter((file) => known[file]?.mark !== dirty[file]);
	hub.tx(() => hub.set('human_files', Object.fromEntries(Object.keys(dirty).map((file) => [file, { ...known[file], mark: dirty[file] }]))));
	return firstOf(fresh, 20, { where: '; read_memory with the id “project” lists them all', show: (file) => {
		let body = '';
		try { body = readFileSync(join(repo.root, file), 'utf8'); body = body.includes('\0') ? '(binary file)' : short(body, 300); } catch { body = '(deleted or not readable)'; }
		// 宿主按目录加载项目规则：人类主目录里的，只有 PMO 的会话读得到
		const mine = isRule(kit, file) ? 'project rules with changes that are not committed. Only you can see them, the engineers and QA cannot. If the whole team has to follow them, ask the human to commit them to the main branch. Content: ' : '';
		return `${file}: ${mine}${body}`;
	} });
}

/**
 * 开一次 PMO 会话。kind：talk 回应人类，blocked 处理卡住的任务，integrate 集成审查，stalled 项目停住。
 * words：人类挑了哪句话要马上送进来，每走一步问一声。tell：当场回他一句。
 */
export async function consult(kit, pmo, kind, { chat = [], issues = [], integration = null, confirmed = null, note = '', rules = [], words, tell, checkReview }, signal) {
	const { hub, repo } = kit, files = await newHumanFiles(kit), dir = repo.root;
	const review = kind === 'integrate' ? { ok: integration.ok, summary: null } : null;
	const session = await kit.session({
		role: 'pmo', member: pmo.name, kind, issue: null, title: { talk: msg('title_talk'), blocked: msg('title_blocked'), integrate: msg('title_integrate'), stalled: msg('title_stalled') }[kind],
		cwd: dir, model: pmo.models[0], baseTools: ['read', 'glob', 'grep', 'web_search', 'web_fetch', ...LIBRARY], guard: kit.guard(dir, { readOnly: true }),
		brief: pmoBrief({ kind, hub, chat, files, issues, integration, confirmed, note, rules, save: kit.save }), attachments: chat.flatMap((row) => row.files ?? []), tools: pmoTools(kit, { dir, signal, tell, review, checkReview }), checkReview,
		signal, words,
	});
	// 只有这次工具调用能给出通过结论，不能信任会话返回的任意字段或正文。
	return review ? { ...session, approval: review.summary } : session;
}
