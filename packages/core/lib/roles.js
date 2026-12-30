/** QA 和 PMO 的执行器。能用程序判断的不启动模型；模型只交结论，结论由程序执行。 */
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { Refused } from './hub.js';
import { LIBRARY, params, READ_TOOLS, sandbox } from './loop.js';
import { boardText, pmoBrief, qaBrief, resultOf } from './prompts.js';
import { out } from './repo.js';
import { clip, describe } from './score.js';

const text = (description) => ({ type: 'string', description });
const list = (description) => ({ type: 'array', items: { type: 'string' }, description });
/** 接口拒绝时把原因交还给模型改正，不当成程序错误。 */
const guarded = (work) => async (args) => { try { return await work(args); } catch (error) { if (error instanceof Refused) return `被拒绝：${error.message}`; throw error; } };

/** 审查一条已投递的任务。@returns {Promise<'pass'|'fail'|'down'|'stale'>} */
export async function review(kit, qa, issue, signal) {
	const { hub, repo, ci } = kit, id = issue.id;
	const send = (result) => {
		try { hub.verdict(qa.name, id, { head: issue.head, ...result }); return result.pass ? 'pass' : 'fail'; }
		catch (error) { if (error instanceof Refused) return 'stale'; throw error; }
	};
	return repo.temp(issue.mode === 'code' ? issue.head : repo.main, async (dir) => {
		let score = null;
		if (issue.mode !== 'reply') {
			score = await ci.judge(dir, issue, { signal });
			if (signal.aborted) return 'stale';
			if (!score.pass) return send({ pass: false, problems: `${issue.mode === 'code' ? '在干净目录里检查没有通过' : '主分支上验收没有通过，不能算已解决'}：${describe(score)}\n${clip(score.output, 3000)}` });
		}
		let said = null;
		const base = issue.mode === 'code' ? await out(repo.root, 'merge-base', repo.main, issue.head) : null;
		const talk = hub.talk(id);
		const answer = issue.mode === 'reply' ? resultOf(talk) : '';
		const session = await kit.session({
			role: 'qa', member: qa.name, kind: 'review', issue: id, title: `审查 #${id} ${issue.title}`, cwd: dir, model: qa.models[0], baseTools: issue.mode === 'reply' ? [...READ_TOOLS, 'web_search', 'web_fetch'] : READ_TOOLS, guard: sandbox(repo.root, dir, { readOnly: true }),
			since: hub.live,
			brief: qaBrief({ hub, issue, talk: issue.mode === 'reply' ? talk.filter((row) => row.body !== answer) : talk, answer, score,
				stat: base ? await repo.diff(dir, '--stat', base, issue.head) : '', diff: base ? await repo.diff(dir, base, issue.head) : '', later: base ? await repo.merged(base) : '', save: repo.save }),
			signal,
			tools: [{ name: 'verdict', final: true, description: '给出审查结论。通过时在 note 里写核对了什么；不通过必须附具体问题，能用一条命令复现的，填进 check。',
				parameters: params({ pass: { type: 'boolean', description: '是否通过' }, note: text('通过时填：逐条核对了什么、怎么核对的，几句话。全队查得到'), problems: { type: 'array', description: '通过时留空', items: params({ where: text('在哪'), now: text('现在怎样'), expect: text('应该怎样'), verify: text('怎么验证') }) }, check: text('可选。一条现在会失败、改好后会通过的命令'), conflict: text('可选。规则互相矛盾、没法判断对错时才填：哪两条，各是怎么说的。填了就交给 PMO 定，不算通过，也不打回') }, ['pass']),
				run: async (args) => {
					if (args.conflict?.trim()) { said = { pass: false, conflict: args.conflict }; return { text: '收到，交给 PMO 定', end: 'done' }; }
					if (args.pass) { said = { pass: true, note: args.note }; return { text: '收到', end: 'done' }; }
					if (!args.problems?.length) return '不通过必须写明问题';
					const checks = [];
					if (args.check?.trim() && issue.mode === 'code') {
						const row = await ci.run(dir, args.check, { slot: id, signal });
						if (row.ok) return '这条命令现在是通过的，不能复现问题。换一条会失败的命令，或者不填 check。';
						if (row.code === 126 || row.code === 127 || row.timedOut) return `这条命令没能正常运行：${clip(row.output, 500)}`;
						checks.push(args.check.trim());
					}
					said = { pass: false, checks, problems: args.problems.map((row, at) => `${at + 1}. ${row.where}：现在${row.now}；应该${row.expect}；验证：${row.verify}`).join('\n') + (checks.length > 0 ? `\n复现命令（已确认现在会失败，并加入检查）：${checks[0]}` : '') };
					return { text: '收到', end: 'done' };
				} }],
		});
		if (session.ended === 'down') { hub.undispatch(qa.name, id); return 'down'; }
		if (said) return send({ ...said, agreed: session.seen });
		if (signal.aborted) return 'stale';
		throw new Error(session.error ?? 'QA 没有给出结论就结束了');       // 交给调度歇一会儿再投递，连续几次就转 PMO
	});
}

const leafSchema = params({
	id: text('任务编号，全项目唯一，例如 T1'), goal: text('所属目标编号'), title: text('标题'), detail: text('要做什么，写到工程师不用再问'), accept: text('验收标准'),
	checks: list('能直接运行的验收命令，在项目根目录执行，通过时退出码为 0'), kind: { type: 'string', enum: ['code', 'reply'], description: 'code：改代码；reply：交一份答复，例如调研' },
	deps: list('依赖的任务编号'), prio: { type: 'integer', description: '优先级，大的先做，默认 0' }, setup: { type: 'boolean', description: '是否负责跑通项目命令' }, scope: list('允许改动的文件范围，例如 src/api/**。不填表示不限'),
}, ['id', 'goal', 'title', 'detail', 'accept']);
const goalSchema = params({ id: text('目标编号，例如 G1'), text: text('目标原文，写清楚做到什么程度算完成') });

export function pmoTools(kit, { dir, signal }) {
	const { hub, repo, ci } = kit;
	const tools = [
		{ name: 'run_on_main', description: '在最新主分支的一份全新副本里运行一条命令，用来了解现状。', parameters: params({ command: text('命令') }), run: async (args) => {
			const refused = sandbox(repo.root, dir)('bash', args);
			if (refused) return refused;
			const row = await repo.temp(repo.main, (at) => ci.run(at, args.command, { slot: 'pmo', signal }));
			return `${row.ok ? '成功' : `失败，退出码 ${row.code}`}\n${row.output}`;
		} },
		{ name: 'propose', description: '向人类提案。涉及新增或修改目标、调整方向时必须先提案。有几个方案时，goals 只写你推荐的那个，人类单独回复“确认”就按它执行；人类想选别的方案会直接说，到时再重新提案。', parameters: params({ text: text('方案、你的推荐、代价'), goals: { type: 'array', items: goalSchema, description: '提案里的目标原文。不涉及目标就留空' } }), run: (args) => {
			const id = hub.propose(args.text, args.goals);
			hub.notice('proposal', `${args.text}${args.goals.length > 0 ? `\n\n目标：\n${args.goals.map((goal) => `- ${goal.id}：${goal.text}`).join('\n')}` : ''}\n\n要改或者要选别的方案，直接说。同意这份提案，单独回复“确认”开始执行（提案 #${id}）。`);
			return `提案 #${id} 已发给人类，等待确认。人类单独回复“确认”才算数，带别的内容不算，不要请人类在同一句里再选方案。现在可以结束。`;
		} },
		{ name: 'set_commands', description: '登记构建、测试、集成测试三条命令，程序会立即试跑并返回结果。', parameters: params({ build: text('构建，包含安装依赖。没有就写“无”'), test: text('测试'), integration: text('集成测试') }), run: async (args) => {
			await kit.ensureIgnored();
			hub.setCommands(args);
			const result = await kit.verifyCommands();
			return result.ok ? '试跑通过，可以使用。' : `试跑没有通过：${result.detail}\n改命令重新登记，或者在 WBS 里放 setup 任务修好它。修好之前只会发布 setup 任务，活多就拆成几条依次做，都标 setup。`;
		} },
		{ name: 'save_wbs', description: '保存 WBS。新增目标和任务、修改或删除还没发布的任务。有一项不合格就全部退回。', parameters: params({
			goals: list('要写入的目标编号，例如 G1。内容由程序按人类确认过的原文写入，不用抄'), leaves: { type: 'array', items: leafSchema, description: '新增的任务' },
			change: { type: 'array', description: '修改未发布的任务', items: params({ id: text('任务编号'), set: { type: 'object', description: '要改的字段', additionalProperties: true } }) },
			drop: list('要删除的未发布任务编号'), confirm: { type: 'integer', description: '人类确认过的提案编号' } }, []), run: (args) => {
			const ids = hub.saveWbs({ ...args, goals: (args.goals ?? []).map((goal) => typeof goal === 'string' ? { id: goal } : goal), change: Object.fromEntries((args.change ?? []).map((row) => [row.id, row.set])) });
			return `已保存。${ids.length > 0 ? `系统已发布 ${ids.map((id) => `#${id}`).join('、')}。` : ''}\n${boardText(hub)}`;
		} },
		{ name: 'pause', description: '人类确认了目标调整之后，暂停系统准备修订。', parameters: params({ confirm: { type: 'integer', description: '人类确认过的提案编号' } }), run: (args) => { hub.pause(args); return `已暂停。没关闭的任务：\n${hub.all("select id,title,status from issues where status!='closed'").map((row) => `#${row.id} ${row.title}（${row.status}）`).join('\n') || '无'}\n改完 WBS 后用 resume 给每条写明处置。`; } },
		{ name: 'resume', description: '修订完成，恢复运行。必须给每条没关闭的任务写明处置：keep 保留，rewrite 按新目标改写，void 终止。', parameters: params({ changes: { type: 'array', items: params({ issue: { type: 'integer' }, action: { type: 'string', enum: ['keep', 'rewrite', 'void'] }, note: text('说明，keep 可不填'), set: { type: 'object', description: 'rewrite 时要改的字段：title、detail、accept、checks、scope', additionalProperties: true } }, ['issue', 'action']) } }), run: (args) => { hub.resume({ changes: args.changes }); return '已恢复运行。'; } },
		{ name: 'resolve', description: '处理一条卡住的任务。reopen：改要求或换做法后重开；recheck：卡在审查上的，规则定清楚以后让 QA 再审同一份产物；void：终止。', parameters: params({ issue: { type: 'integer' }, action: { type: 'string', enum: ['reopen', 'recheck', 'void'] }, note: text('处理说明，工程师和 QA 会看到'), set: { type: 'object', description: '要改的字段：title、detail、accept、checks、scope', additionalProperties: true }, restart: { type: 'boolean', description: '只对 reopen 有用。true：丢开旧代码，从主分支重来（默认）；false：在最佳成果上继续' } }, ['issue', 'action', 'note']), run: ({ issue, ...rest }) => { hub.resolve(issue, rest); return '已处理。'; } },
		{ name: 'mark_file', description: '记下人类放在主目录里的文件是做什么的。', parameters: params({ path: text('文件'), use: { type: 'string', enum: ['use', 'manage', 'ignore'], description: 'use：拿来参考；manage：应该纳入项目；ignore：与项目无关' }, note: text('是什么') }), run: (args) => { hub.tx(() => hub.set('human_files', { ...(hub.get('human_files') ?? {}), [args.path]: { mark: kit.humanFiles?.[args.path] ?? null, use: args.use, note: args.note } })); return '已记录'; } },
		{ name: 'ask_human', description: '问人类一个问题。会发到对话里，不等回答。', parameters: params({ question: text('问题，附上选项和你的建议') }), run: (args) => { hub.notice('question', args.question); return '已发给人类'; } },
	];
	return tools.map((tool) => ({ ...tool, run: guarded(tool.run) }));
}

/** 主目录里新出现或改过的、人类没提交的文件。看过一次就记下来，不重复问。 */
const isRule = (kit, file) => { const name = file.slice(file.lastIndexOf('/') + 1).toLowerCase(); return kit.ruleFiles().some((one) => one.toLowerCase() === name); };
export async function newHumanFiles(kit) {
	const { hub, repo } = kit, dirty = await repo.dirty(), known = hub.get('human_files') ?? {};
	kit.humanFiles = dirty;
	const fresh = Object.keys(dirty).filter((file) => known[file]?.mark !== dirty[file]).slice(0, 20);
	hub.tx(() => hub.set('human_files', Object.fromEntries(Object.keys(dirty).map((file) => [file, { ...known[file], mark: dirty[file] }]))));
	return fresh.map((file) => {
		let body = '';
		try { body = readFileSync(join(repo.root, file), 'utf8').slice(0, 300); } catch { body = '（已删除或不能读取）'; }
		// 宿主按目录加载项目规则：人类主目录里的，只有 PMO 的会话读得到
		const mine = isRule(kit, file) ? '项目规则，有没提交的改动。现在只有你看得到，工程师和 QA 看不到；要全队照做，请人类提交到主分支。内容：' : '';
		return `${file}：${mine}${body.includes('\0') ? '（二进制文件）' : body.replaceAll('\n', ' ')}`;
	});
}

/** 开一次 PMO 会话。kind：talk 回应人类，blocked 处理卡住的任务，integrate 集成审查，stalled 项目停住。 */
export async function consult(kit, pmo, kind, { chat = [], issues = [], integration = null, confirmed = null, rules = [] }, signal) {
	const { hub, repo } = kit, files = await newHumanFiles(kit), dir = repo.root;
	return kit.session({
		role: 'pmo', member: pmo.name, kind, issue: null, title: { talk: '和人类沟通', blocked: '处理卡住的任务', integrate: '集成审查', stalled: '项目停住' }[kind],
		cwd: dir, model: pmo.models[0], baseTools: ['read', 'glob', 'grep', 'web_search', 'web_fetch', ...LIBRARY], guard: sandbox(repo.root, dir, { readOnly: true }),
		brief: pmoBrief({ kind, hub, chat, files, issues, integration, confirmed, rules, save: repo.save }), attachments: chat.flatMap((row) => row.files ?? []), tools: pmoTools(kit, { dir, signal }),
		signal,
	});
}
