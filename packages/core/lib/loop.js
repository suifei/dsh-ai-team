/**
 * 执行闭环：模型负责解决问题，程序负责控制过程。
 *
 * 量基线 → 开一个会话改代码 → 程序检查 → 和最佳成果比较：有改善就保存为新的最佳，没变化就保留现场，变差就退回最佳。
 * 没做成就再开一个会话接着做，不按次数、步数、用量、时间叫停。只有三种情况会停：
 *   全部通过，交给 QA；工程师说解决不了，也没有更强的模型；会话本身连续出错。后两种转 blocked，附完整记录交 PMO。
 * 每次尝试都是新会话，开场内容长度固定，不会越滚越长。最佳成果在任务库里，重启后接着来。
 */
import { isAbsolute, relative, resolve } from 'node:path';
import { choice, params, text } from './args.js';
import { count, msg, Problem, render } from './messages.js';
import { agentBrief, attemptsOf, HANDOFF, replyBrief } from './prompts.js';
import { out } from './repo.js';
import { clip, compare, describe, firstOf, lostTests } from './score.js';

/** 技能和 MCP 的资料，三个角色都能读。MCP 的工具不给：有没有副作用认不出来，会话又没有人在旁边批准。 */
export const LIBRARY = ['skill', 'list_mcp_resources', 'list_mcp_resource_templates', 'read_mcp_resource'];
export const FILE_TOOLS = ['bash', 'pwsh', 'read', 'write', 'edit', 'glob', 'grep', ...LIBRARY];
export const READ_TOOLS = ['bash', 'pwsh', 'read', 'glob', 'grep', ...LIBRARY];

/** @returns {Promise<'submitted'|'blocked'|'down'|'paused'|'stale'>} */
export async function solve(kit, agent, id, signal) {
	return kit.hub.need(id).kind === 'reply' ? answer(kit, agent, id, signal) : code(kit, agent, id, signal);
}

const mine = (hub, agent, id, epoch) => {
	const issue = hub.issue(id);
	return issue.owner === agent.name && (issue.status === 'claimed' || issue.status === 'changes_requested') && issue.epoch === epoch ? issue : null;
};

/** 起步用哪一档模型：从最弱的开始，跳过已经证明做不好的。 */
function startTier(hub, models) {
	let tier = 0;
	while (tier < models.length - 1) { const rate = hub.ability(models[tier].model); if (rate === null || rate >= 0.5) break; tier += 1; }
	return tier;
}

async function code(kit, agent, id, signal) {
	const { hub, repo, check } = kit;
	let issue = hub.need(id);
	const epoch = issue.epoch, dir = await repo.open(id);

	// ---- 开工：保存现场，退回变差的半成品，同步最新主分支，量基线
	// 测试数以主分支为准，不能拿现场当基线：现场可能已经被删过测试。先读数再同步，主分支此刻前进也只会偏宽，不会误判
	const base = { total: hub.get('main_tests') };
	let conflicts = [];
	await repo.commit(dir, `issue ${id}: save work in progress`);
	if (issue.fresh) await repo.restart(dir, id);
	else {
		if (issue.best && issue.best !== await out(dir, 'rev-parse', 'HEAD')) {
			const now = await check(dir, issue, { signal });
			if (compare(now, issue.best_score) === 'worse' || (lostTests(base, now) > 0 && !hub.allowsLostTests(issue))) await repo.reset(dir, issue.best);
		}
		conflicts = await repo.sync(dir, id);
	}
	let score = await check(dir, issue, { conflicts, signal });
	if (!score.pass && score.stage > 0) score = await check(dir, issue, { conflicts, signal, exclusive: true });
	if (signal.aborted || !mine(hub, agent, id, epoch)) return 'stale';
	const started = score;
	const best = { sha: await out(dir, 'rev-parse', 'HEAD'), score };
	const attempts = hub.attempts(id, epoch);
	hub.track(id, { fresh: false, best: best.sha, best_score: score, base_score: issue.base_score ?? score, ...(attempts.length === 0 && issue.tier === 0 ? { tier: startTier(hub, agent.models) } : {}) });

	const keepBest = (sha, value) => { best.sha = sha; best.score = value; hub.track(id, { best: sha, best_score: value }); };
	const stronger = (issue, why) => {
		if (issue.tier + 1 >= agent.models.length) return false;
		hub.track(id, { tier: issue.tier + 1 });
		hub.say(id, 'system', msg('stronger', { why, model: agent.models[issue.tier + 1].model }));
		return true;
	};
	const stuck = (why) => {
		hub.block(agent.name, id, msg('stuck', { why, score: describe(best.score), attempts: attemptsOf(hub.attempts(id, epoch)) }));
		return 'blocked';
	};

	for (;;) {
		issue = mine(hub, agent, id, epoch);
		if (signal.aborted || !issue) return 'stale';
		if (hub.paused) return 'paused';
		const tried = hub.attempts(id, epoch);
		const mode = tried.at(-1) && tried.at(-1).tier < issue.tier ? 'takeover' : 'normal';       // 刚换了更强的模型
		const from = await out(dir, 'rev-parse', 'HEAD'), before = best.score, model = agent.models[Math.min(issue.tier, agent.models.length - 1)];

		// ---- 一次尝试
		const said = {}, seen = new Map();
		const outside = async () => (await repo.changed(dir, from)).filter((file) => !hub.allowed(hub.issue(id), file));
		/** 量当前内容，决定进退。没过可能是被别的命令干扰：要扔掉成果之前，或者同样的内容又来问一次，就单独再跑一遍，以那次为准。 */
		const measure = async () => {
			await repo.changed(dir, from);
			const tree = await out(dir, 'write-tree');
			let row = seen.get(tree);
			if (!row?.sure) {
				const now = row ? null : await check(dir, hub.issue(id), { conflicts, signal });
				row = !now || compare(now, best.score) === 'worse' ? { now: await check(dir, hub.issue(id), { conflicts, signal, exclusive: true }), sure: true } : { now, sure: now.pass };
				if (!signal.aborted) seen.set(tree, row);
			}
			const { now } = row;
			const free = hub.allowsLostTests(hub.issue(id)), lost = free ? 0 : lostTests(base, now);
			return { now, tree, lost, silent: free || lost > 0 || base.total === null || now.total === null ? 0 : Math.max(0, base.total - now.total), verdict: lost > 0 ? 'worse' : compare(now, best.score) };
		};
		/** 检查当前内容，有改善就保存。写明差在哪，ok 才能交付。 */
		const look = async () => {
			const extra = await outside();
			if (extra.length > 0) return { ok: false, text: `Not run. These files are outside the scope of the task: ${extra.join(', ')}. If they really have to change, call declare with the reason first. Otherwise change them back.` };
			const { now, lost, silent, verdict } = await measure();
			if (verdict === 'better') keepBest(await repo.commit(dir, `issue ${id}: ${issue.title}`), now);
			const passed = now.pass && lost === 0, head = { better: 'Better than before, saved as the best result.', same: 'No improvement over the best result.', worse: `Worse than the best result so far, ${render(describe(best.score))}. Go back with restore_best and try a different approach.` }[verdict];
			return { ok: passed, text: [`Result: ${render(describe(now))}. ${lost > 0 ? `${count(lost, 'test is', 'tests are')} missing compared with the main branch, so this does not count as better. ` : silent > 0 ? `The main branch has ${count(base.total, 'test')}, but only ${now.total} reported a result here: ${silent === 1 ? 'one was' : 'some were'} removed, or something keeps ${silent === 1 ? 'it' : 'them'} from running, a syntax error for example. ` : ''}${head}${passed ? ' You can call finish now.' : ''}`,
				now.names.length > 0 ? `Failing: ${firstOf(now.names, 20).join(', ')}` : '', now.output ? clip(now.output, 4000) : '',
				// 只剩验收命令不过，又没有进展：也许命令本身就写错了。不提醒的话，它会想方设法绕过去
				verdict === 'same' && !now.pass && now.stage === 2 && now.rows.every((row) => row.ok || row.kind === 'check') ? 'Only acceptance commands still fail. If you are sure that one of them fails whatever the code does, the command itself is wrong. Do not work around it: use give_up, and say which one it is and what it should be.' : '',
				now.extra ? `Also created or changed by the commands, and not saved: ${now.made.join(', ')}${now.extra > now.made.length ? ` and ${now.extra - now.made.length} more` : ''}. If the task has to deliver any of this, run the command yourself and then call check again. Otherwise ignore it.` : ''].filter(Boolean).join('\n') };
		};
		const mineOnly = async (...args) => repo.diff(dir, '--cached', ...args, await out(dir, 'merge-base', repo.main, 'HEAD'));       // 和分叉点比。和最新主分支比，别人刚合进去的会显示成被删掉
		const tools = [
			{ name: 'check', description: 'Run the build, the tests and the acceptance commands, and compare the result with the best one so far. An improvement is saved automatically.', parameters: params({}), run: async () => (await look()).text },
			{ name: 'restore_best', description: 'Drop the current changes and go back to the best result.', parameters: params({}), run: async () => { await repo.commit(dir, `issue ${id}: content before going back`); await repo.reset(dir, best.sha); return `Back at the best result: ${render(describe(best.score))}`; } },
			{ name: 'diff', description: 'Show everything this task has changed compared with the main branch.', parameters: params({}), run: async () => {
				await repo.changed(dir, from);
				return await mineOnly() || 'No changes';           // 太长由宿主存成文件。这里先截一刀，中间那段就哪儿都找不到了
			} },
			{ name: 'main_log', description: 'Show the latest commits on the main branch.', parameters: params({}), run: () => repo.log() },
			{ name: 'declare', description: 'Declare an exception and give the reason. QA will review it. what=path: a file of this project that is outside the scope has to change; put the file or directory in target. what=tests: the task really requires tests to be deleted; say in target which ones.', parameters: params({ what: choice(['path', 'tests']), target: text('File, directory or tests'), reason: text('Why it has to be this way') }), run: (args) => {
				// 登记了就等于放行，所以只认项目里的文件。有过一次：登记的是团队程序自己的代码，回了一句“已记录”，它就去改了
				const target = args.what === 'path' && isAbsolute(args.target) ? relative(dir, args.target) : args.target;
				if (args.what === 'path' && (isAbsolute(target) || /^(\.\.|~)(?=$|[\\/])/.test(target))) return `${args.target} is not a file of this project, so it cannot be declared. Nothing outside the project is yours to change. If the task cannot be done without it, use give_up and say what has to change there.`;
				hub.declare(agent.name, id, { ...args, target }); return 'Recorded';
			} },
			{ name: 'finish', final: true, description: 'Hand in this task. The program checks it on the spot and passes it on to QA only if everything passes. Otherwise it comes back to you together with what is still wrong.', parameters: params({ approach: text('The approach you took, in one or two sentences'), note: text('What you changed and what your own checks showed. After a rejection, answer each problem of the last round') }), run: async (args) => {
				// 不合格要当场说清楚。只回“收到”，工程师以为交了，换个会话又从头再来，永远停不下来
				const { ok, text: found } = await look();
				if (ok && await mineOnly('--name-only')) { Object.assign(said, args, { finished: true, returned: null }); return { text: 'Received', end: 'done' }; }
				Object.assign(said, { approach: args.approach, returned: msg(ok ? 'returned_empty' : 'returned_failing') });
				return ok ? 'This cannot be handed in: the task has not changed anything. If it is already done on the main branch, use already_solved and name the commit. If no file has to change, use give_up and say why.'
					: `This cannot be handed in yet, because not everything passes. ${found}\nIf you can fix it, go on. If it really cannot be done, for example because the requirements contradict each other or the command itself is wrong, use give_up with the reason and what shows it.`;
			} },
			{ name: 'already_solved', final: true, description: 'Another commit on the main branch already solves this task.', parameters: params({ commit: text('The commit on the main branch'), note: text('Why that solves it') }), run: async (args) => {
				const sha = await repo.head(args.commit).catch(() => null);
				if (!sha || !await repo.contains(sha)) return 'There is no such commit on the main branch. Check with main_log.';
				Object.assign(said, { solved: sha, note: args.note }); return { text: 'Received', end: 'done' };
			} },
			{ name: 'give_up', final: true, description: 'You cannot go on. Say why and what is missing.', parameters: params({ kind: choice(['missing', 'hard'], 'missing: information or access is missing, the requirements contradict each other, or a command is wrong; this goes to the PMO. hard: everything is there, but you cannot solve it; a stronger model takes over'), reason: text('Why, and what it would take to go on') }), run: (args) => { said.gaveUp = args.reason; said.hard = args.kind === 'hard'; return { text: 'Received', end: 'done' }; } },
		];
		const session = await kit.session({
			role: 'agent', member: agent.name, kind: 'code', issue: id, title: `#${id} ${issue.title}`, cwd: dir, model, baseTools: FILE_TOOLS, guard: kit.guard(dir), tools,
			since: hub.live,                                                    // 写在 brief 前面：准备开场消息期间变的，宁可说两遍，不能漏
			brief: agentBrief({ hub, issue, best, files: await repo.touched(from), attempts: tried, mode, conflicts: repo.markers(dir, conflicts), save: repo.save }),
			signal, handoff: HANDOFF,
		});
		if (session.handoff) hub.say(id, 'handoff', session.handoff, agent.name);

		// ---- 收场：先保住现场，再由程序判定
		if (session.ended === 'down') { await repo.commit(dir, `issue ${id}: save work in progress`); return 'down'; }
		if (signal.aborted || !mine(hub, agent, id, epoch)) { await repo.commit(dir, `issue ${id}: save work in progress`); return 'stale'; }
		if (said.solved) { hub.submit(agent.name, id, { mode: 'solved', head: said.solved, note: said.note || msg('solved_by', { sha: said.solved.slice(0, 10) }), epoch }); return 'submitted'; }

		const extra = await outside();
		if (extra.length > 0) await repo.restore(dir, from, extra);
		const { now, lost, verdict } = await measure();
		if (signal.aborted) return 'stale';
		const cut = session.ended === 'steps' || session.ended === 'error';       // 没做完就断了，不等于做法不对
		const approach = said.approach || clip(session.text, 300) || null;
		const sha = await repo.commit(dir, `issue ${id}: ${issue.title}`);
		const remark = [extra.length > 0 && msg('reverted_outside', { files: extra.length > 10 ? [...extra.slice(0, 10), '…'] : extra }), lost > 0 && msg('tests_lost', { n: lost }), session.ended === 'error' && msg('session_error', { why: clip(session.error, 200) }),
			session.ended === 'steps' && msg('session_limit'), said.gaveUp && msg('engineer_gave_up'), said.returned, session.handoff && msg('left_note'), sha === from && msg('left_nothing')];
		const log = (value, sha, after = now, more = null) => said.gaveUp && !said.hard ? null : hub.recordAttempt(       // 缺资料不是做得不好，不算一次尝试
			{ issue: id, epoch, tier: issue.tier, model: model?.model, approach, verdict: value, before, after, sha, note: [more, ...remark].filter(Boolean) });
		await repo.keep(id, `${epoch}-${tried.length + 1}`, sha);

		const done = !said.gaveUp && now.pass && lost === 0 && (!cut || !started.pass);              // 检查本来就全过时，没做完的不能当成做完
		if (done && (await repo.touched(sha)).length > 0) {
			keepBest(sha, now);
			log('solved', sha);
			hub.submit(agent.name, id, { mode: 'code', head: sha, note: said.note || approach || msg('done'), epoch });
			return 'submitted';
		}
		const improved = compare(best.score, before) === 'better';                   // 途中保存过更好的成果，也算有改善
		if (verdict === 'worse') {
			await repo.reset(dir, best.sha);
			if (improved) log('better', best.sha, best.score, msg('last_worse', { score: describe(now) }));
			else log('worse', sha);
		} else if (verdict === 'better' || improved) { keepBest(sha, now); log('better', sha); }
		else { if (cut) keepBest(sha, now); log('same', sha); }
		if (said.gaveUp) {
			if (said.hard && stronger(issue, msg('unsolved', { why: said.gaveUp }))) { await repo.reset(dir, best.sha); continue; }
			return stuck(said.gaveUp);
		}
		// 会话本身出了问题，不是做得不好。交给调度歇一会儿再试，连续几次就转 PMO；马上重来会空转
		if (session.ended === 'error') throw new Error(session.error);
		if (session.ended === 'done' && !said.finished && sha === from) throw new Problem(msg('nothing_done', { returned: said.returned ?? null }));
		kit.steady(`issue:${id}`);
	}
}

/** 非编程任务：产物是写进任务的答复，没有分支和合并。 */
async function answer(kit, agent, id, signal) {
	const { hub, repo } = kit, epoch = hub.need(id).epoch;
	for (;;) {
		const issue = mine(hub, agent, id, epoch);
		if (signal.aborted || !issue) return 'stale';
		if (hub.paused) return 'paused';
		const said = {}, model = agent.models[Math.min(issue.tier, agent.models.length - 1)];
		const session = await repo.temp(repo.main, (dir) => kit.session({
			role: 'agent', member: agent.name, kind: 'reply', issue: id, title: `#${id} ${issue.title}`, cwd: dir, model, baseTools: [...READ_TOOLS, 'web_search', 'web_fetch'], guard: kit.guard(dir, { readOnly: true }),
			since: hub.live, brief: replyBrief({ hub, issue, save: repo.save }), signal, handoff: HANDOFF,
			tools: [
				{ name: 'answer', final: true, description: 'Hand in the answer to this task.', parameters: params({ text: text('The complete answer') }), run: (args) => { said.text = args.text; return { text: 'Received', end: 'done' }; } },
				{ name: 'give_up', final: true, description: 'You cannot go on. Say why and what is missing.', parameters: params({ reason: text('Why, and what it would take to go on') }), run: (args) => { said.gaveUp = args.reason; return { text: 'Received', end: 'done' }; } },
			],
		}));
		if (session.handoff) hub.say(id, 'handoff', session.handoff, agent.name);
		if (session.ended === 'down') return 'down';
		if (signal.aborted || !mine(hub, agent, id, epoch)) return 'stale';
		if (said.gaveUp) { hub.block(agent.name, id, said.gaveUp); return 'blocked'; }
		if (said.text) { hub.submit(agent.name, id, { mode: 'reply', head: said.text, epoch }); return 'submitted'; }
		hub.recordAttempt({ issue: id, epoch, tier: issue.tier, model: model?.model, approach: clip(session.text, 300), verdict: 'same', note: [msg('no_answer')] });
		if (session.ended !== 'steps') throw session.error ? new Error(session.error) : new Problem(msg('nothing_answered'));
		kit.steady(`issue:${id}`);
	}
}
