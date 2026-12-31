/**
 * 模型看到的每一页，整页对照 pages.md。
 * 样板项目（scene.js）里什么情况都有，页面写成什么样，一字一句都在那份文件里，改了提示词或者页面，差异一眼看得到。
 * 要改：改完代码跑 UPDATE_PAGES=1 node --test test/pages.test.js，再把 pages.md 的差异逐页读一遍。
 */
process.env.TZ = 'UTC'; process.env.GIT_COMMITTER_DATE = '2026-03-05T08:30:00Z';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Hub } from '#hub';
import { DEFAULTS } from '../lib/config.js';
import { readMemory } from '../lib/memory.js';
import { SHELL } from '../lib/proc.js';
import { agentBrief, boardText, changesText, pmoBrief, projectRulesText, qaBrief, replyBrief, rulesText, standingText, steerText, systemPrompt } from '../lib/prompts.js';
import { center, GOAL, HEAD, LEAF } from './center.js';
import { approve, BASE, leaf, plan, project, until } from './kit.js';
import { bare, crowd, empty, heavy, scene, single } from './scene.js';

const FILE = fileURLToPath(new URL('pages.md', import.meta.url)), MARK = '═══ ', PAGES = new Map(), save = (name) => `/tmp/${name}.md`;
/** 项目每次开在不同的临时目录，Windows 上路径用反斜杠：都写成一个样子再对。 */
const moved = (text, root) => text.split(root).map((part, n) => n === 0 ? part : `/项目${part.replace(/^\S*/, (path) => path.replaceAll('\\', '/'))}`).join('');
const page = (name, text) => { assert.ok(!PAGES.has(name), name); PAGES.set(name, text.trimEnd()); };

/** 用 read_memory 看到的。 */
async function records(s) {
	const show = async (name, args, self = 99) => page(`read_memory：${name}`, moved(await readMemory(s.engine.kit, args, self), s.root));
	await show('目录', {});
	for (const id of ['G1', 'G2', 'T1', '#2', 'T3', 'T4', 'T5', '共识', '共识 1', 'agreement 2', 'agreement 3', 'agreement 4', 'agreement 5', 'agreement 6', 'agreement 7', 'agreement 8', 'agreement 9', '提案', 'proposal 1', 'proposal 2', '对话', 'chat 1', 'chat 3', '会话', 'session 1', 'session 2', 'session 3', 'session 4', '项目', '文档', 'notes.txt', '技能', '技能 对账', 'MCP', 'MCP jira', '长期记忆', '长期记忆 旧接口', 'T9', '整数分']) await show(id, { id });
	await show('正在查的这次会话', { id: 'this session' }, 1);
	for (const find of ['整数分', '金额 整数分', '整数分 没写过', '没写过', '青岚', 'CSV', '旧文件']) await show(`找“${find}”`, { find });
	await show('找“整数分”，自己这次会话不算', { find: '整数分' }, 1);
	for (const [id, find] of [['docs/设计.md', '整数分'], ['T1', '编号 报错'], ['T1', '编号 没写过'], ['T1', '没写过'], ['session 1', '开场'], ['session 1', '早先']]) await show(`在 ${id} 里找“${find}”`, { id, find });
}

/** 每个角色的开场消息。 */
function briefs(s) {
	const { hub, score, sha } = s, issue = hub.issue(4), best = { score: score(2, { names: ['导出空账本', '导出后能再读回来'], output: 'not ok 1 - 导出空账本' }) };
	page('工程师：第一次做', agentBrief({ hub, issue: { ...issue, id: 9, round: 0 }, best: { score: score(1) }, files: [], attempts: [], mode: 'fresh', conflicts: [], save }));
	page('工程师：打回以后', agentBrief({ hub, issue: { ...hub.issue(1), round: 1 }, best: { score: score(0) }, files: ['src/add.js'], attempts: [], mode: 'fresh', conflicts: [], save }));
	page('工程师：接手，要解决冲突', agentBrief({ hub, issue, best, files: ['src/export.js', 'tests/export.t.mjs'], attempts: hub.list('attempts', { issue: 4, epoch: 0 }), mode: 'takeover', conflicts: ['src/export.js'], save }));
	page('工程师：写答复', replyBrief({ hub, issue: hub.issue(2), save }));
	page('QA：代码', qaBrief({ hub, issue: { ...issue, mode: 'code', head: sha('d') }, talk: hub.talk(1), diff: 'diff --git a b', stat: 'src/export.js | 12 ++', score: score(0), later: 'c3f56f5 别的任务', save }));
	page('QA：已经解决了', qaBrief({ hub, issue: { ...hub.issue(1), mode: 'solved' }, talk: [], score: score(0), later: '', save }));
	page('QA：答复', qaBrief({ hub, issue: hub.issue(2), talk: [], answer: '答案全文', later: '', save }));
	const base = { hub, chat: [], files: [], issues: [], save };
	page('PMO：和人类沟通', pmoBrief({ ...base, kind: 'talk', chat: hub.chat.conversation(), files: ['新来的.txt'] }));
	page('PMO：提案确认了', pmoBrief({ ...base, kind: 'talk', confirmed: hub.list('proposals', { id: 2 })[0] }));
	page('PMO：任务卡住', pmoBrief({ ...base, kind: 'blocked', issues: [4, 1] }));
	page('PMO：集成审查，没通过', pmoBrief({ ...base, kind: 'integrate', issues: [1, 3], integration: { ok: false, output: 'not ok 3 - 合起来跑', log: 'abc 记一笔' }, rules: ['AGENTS.md', 'docs/AGENTS.md (deleted)'] }));
	page('PMO：集成审查，人类自己提交的', pmoBrief({ ...base, kind: 'integrate', issues: [], integration: { ok: true, output: '', log: 'abc 记一笔' } }));
	page('PMO：项目停住', pmoBrief({ ...base, kind: 'stalled', issues: ['There are tasks, but no engineers.'] }));
}

/** 中途的通知和系统提示词。 */
function notices(s) {
	const { hub } = s, changed = [1, 5, 6].map((id) => hub.agreements.get(id));
	page('通知：共识变了，给工程师', changesText(hub, changed, 'agent')); page('通知：共识变了，给 QA', changesText(hub, changed.slice(0, 1), 'qa'));
	page('通知：守则变了', rulesText('新的守则')); page('通知：守则清空了', rulesText('')); page('通知：项目规则变了', projectRulesText([{ file: 'AGENTS.md', text: '新的规则\n' }, { file: 'docs/AGENTS.md', text: null }]));
	const time = Date.UTC(2026, 2, 5, 10, 1, 2, 34), said = [{ id: 21, who: 'human', at: time, text: '导出的文件名也要能选', files: [{ type: 'image', name: '截图.png' }] }, { id: 22, who: 'human', at: time + 5_500, text: '确认', offer: 2 }], plan = hub.list('proposals', { id: 2 })[0];
	page('通知：人类送进来一句', steerText({ rows: said.slice(0, 1), save })); page('通知：人类点了头', steerText({ rows: said.slice(1), offers: [plan], save })); page('通知：人类送进来两句，其中一句是点头，还叫了停', steerText({ rows: said, offers: [plan], halted: true, save })); page('通知：人类叫停了', steerText({ rows: [], halted: true, save })); page('通知：人类让继续', steerText({ rows: [], halted: false, save }));
	const standing = standingText([{ category: 'instruction', body: '回复用中文', time: new Date(time) }, { category: 'reference', body: '不该出现' }, { category: 'preference', body: '先出能跑的' }]);
	page('系统提示词：工程师', systemPrompt('agent', { rules: '（守则）', commands: hub.commands, extra: standing })); page('系统提示词：QA', systemPrompt('qa', { rules: '（守则）', commands: hub.commands, extra: '' })); page('系统提示词：PMO，项目命令登记过了', `…\n${systemPrompt('pmo', { rules: '', commands: hub.commands }).split('\n').slice(-6).join('\n')}`); page('系统提示词：PMO', systemPrompt('pmo', { rules: '', commands: null, extra: standingText([{ category: 'reference', body: '不该出现' }]) }));
}

/** 项目处在不同情况时的全貌。 */
function boards() {
	const empty = new Hub(':memory:', DEFAULTS); page('全貌：还没有目标', boardText(empty)); empty.close();
	const { hub } = center({ leaves: [LEAF('T1'), LEAF('T2', { deps: ['T1'] })] }); hub.commandsVerified(false, 'npm test: not found'); page('全貌：命令跑不通', boardText(hub)); hub.tx(() => hub.set('commands_ok', null)); page('全貌：正在试命令', boardText(hub)); hub.commandsVerified(true);
	hub.myWork('A'); hub.claim('A', 1); hub.submit('A', 1, { mode: 'code', head: HEAD, note: '好了' }); hub.dispatch('Q'); hub.pause({ byHuman: true }); page('全貌：人类叫停了', boardText(hub)); hub.resume({ byHuman: true });
	const plan = hub.propose('改', [GOAL]); hub.confirm(plan); hub.pause({ confirm: plan }); page('全貌：正在改目标', boardText(hub)); hub.resume({ changes: [{ issue: 1, action: 'keep' }] });
	hub.dispatch('Q'); hub.verdict('Q', 1, { head: HEAD, pass: true, agreed: 0 }); page('全貌：等着合并', boardText(hub)); hub.merged(1, HEAD); hub.offline('A'); hub.saveWbs({ leaves: [LEAF('T3')], drop: ['T2'] }); page('全貌：补过一次任务', boardText(hub)); hub.saveWbs({ drop: ['T3'] }); hub.closeGoals(); page('全貌：目标完成了', boardText(hub)); hub.close();
}

/** 一百个以上同样的字收成一个记号，截在哪里看得出来。 */
const cut = (text) => text.replace(/(.)\1{99,}/gu, (run, letter) => `〔${letter}×${[...run].length}〕`);
/** 做了很久的任务：太多、太长的都要省略，而且写明省了多少、去哪里看。 */
async function worn(t) {
	const { hub, score, some, long } = await heavy(t), issue = hub.issue(3), best = { score: score(some(25, '用例'), long('错', 5000)) }, talk = hub.talk(3);
	page('很久的任务：工程师', cut(agentBrief({ hub, issue, best, files: some(65, 'src/').map((file) => `${file}.js`), attempts: hub.list('attempts', { issue: 3, epoch: 0 }), mode: 'fresh', conflicts: [], save })));
	page('很久的任务：QA', cut(qaBrief({ hub, issue: { ...issue, mode: 'code', head: 'd'.repeat(40), round: 3 }, talk, diff: long('改', 31_000), stat: long('文', 21_000), score: score([], ''), later: long('新', 2500), save })));
	page('很久的任务：QA 审答复', cut(qaBrief({ hub, issue: hub.issue(1), talk: [], answer: long('答', 25_000), later: '', save })));
	page('很久的任务：PMO', cut(pmoBrief({ hub, kind: 'blocked', chat: hub.chat.conversation(30), files: [], issues: [3], save })));
}

/** 数量的两头：什么都没有、正好一件、多到要省略。 */
async function amounts(t) {
	for (const [name, make, asks] of [
		['空项目', empty, [{}, { id: '项目' }, { id: '对话' }, { id: '会话' }, { id: '文档' }]],
		['最简项目', bare, [{}, { id: 'G1' }, { id: 'T1' }, { id: '项目' }, { id: '共识' }, { id: '提案' }, { id: '技能' }, { find: '示例' }]],
		['一件的项目', single, [{}, { id: 'G1' }, { id: 'T1' }, { id: 'T2' }, { id: '项目' }, { id: '共识 1' }, { id: '对话' }, { find: '唯一的一行' }]],
		['很多的项目', crowd, [{}, { find: '到处都有的词' }, { find: '每次都说的' }, { id: 'docs/长.md', find: '命中' }, { id: 'docs/长.md', find: '藏在中间' }, { find: '藏在中间' }]],
	]) { const p = await make(t); for (const args of asks) page(`${name}：${args.id ? args.find ? `在 ${args.id} 里找“${args.find}”` : args.id : args.find ? `找“${args.find}”` : '目录'}`, cut(moved(await readMemory(p.engine.kit, args), p.root))); }
}

/** 每个角色手里的工具：名字、说明、参数。模型每一步都看得到，和提示词一样要紧。 */
async function tools(t) {
	const shape = (one, indent = '  ') => Object.entries(one.properties ?? {}).map(([name, row]) => {
		const inner = row.type === 'array' ? row.items : row, kind = inner.enum?.join(' | ') ?? (inner.properties ? 'fields' : inner.type);
		return `${indent}- ${name} (${row.type === 'array' ? 'list of ' : ''}${kind}${one.required.includes(name) ? '' : ', optional'})${row.description ? `: ${row.description}` : ''}${inner.properties ? `\n${shape(inner, `${indent}  `)}` : ''}`;
	}).join('\n');
	/** 工具的定义要能原样写成 JSON：值是 undefined 的字段写不出来，有的宿主会因此拒绝整个会话。 */
	const plain = (s) => { for (const { name, description, parameters } of s.tools) assert.deepEqual(JSON.parse(JSON.stringify({ name, description, parameters })), { name, description, parameters }, `${s.role} ${s.kind}：${name}`); };
	const seen = new Map(), look = (s) => plain(s) || seen.set(`${s.role} ${s.kind}${s.role === 'qa' ? `，任务 ${s.issue}` : ''}`, `Built in: ${s.baseTools.join(', ')}\n${s.tools.map((tool) => `\n${tool.name}: ${tool.description}\n${shape(tool.parameters)}`).join('\n')}`.replaceAll(SHELL, '/bin/sh'));
	const p = await project({ files: BASE, leaves: [leaf('T1', { 'src/a.mjs': 'export const a = 1;\n' }), leaf('T2', null, { kind: 'reply' })],
		agent: async (s) => { look(s); if (s.kind === 'reply') return s.call('answer', { text: '答案' }); s.put(plan(p.hub.issue(1)).files); return s.call('finish', { approach: 'a', note: 'b' }); },
		qa: async (s) => { look(s); await approve(s); }, pmo: async (s) => { look(s); } });
	t.after(p.close); await until(p, () => seen.size >= 5);
	assert.deepEqual([...seen.keys()].sort(), ['agent code', 'agent reply', 'pmo integrate', 'qa review，任务 1', 'qa review，任务 2']);
	for (const [name, key] of [['工程师写代码', 'agent code'], ['工程师写答复', 'agent reply'], ['QA 审查代码', 'qa review，任务 1'], ['QA 审查答复', 'qa review，任务 2'], ['PMO', 'pmo integrate']]) page(`工具：${name}`, seen.get(key));
}

test('每一页都和存下来的一样', async (t) => {
	const s = await scene(t); await records(s); briefs(s); notices(s); boards(); await amounts(t); await worn(t); await tools(t);
	const text = [...PAGES].map(([name, body]) => `${MARK}${name}\n${body}\n`).join('\n');
	if (process.env.UPDATE_PAGES) { writeFileSync(FILE, text); return; }
	const want = new Map(readFileSync(FILE, 'utf8').split(`\n${MARK}`).map((part, n) => { const row = n === 0 ? part.slice(MARK.length) : part, end = row.indexOf('\n'); return [row.slice(0, end), row.slice(end + 1).trimEnd()]; }));
	for (const [name, body] of PAGES) assert.equal(body, want.get(name), name); assert.deepEqual([...want.keys()], [...PAGES.keys()]);
});
