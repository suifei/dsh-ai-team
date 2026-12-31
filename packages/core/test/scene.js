/**
 * 一个什么情况都有的样板项目：目标、提案、共识、任务、留言、会话、文档、技能、附件，每一种状态至少一件。
 * 时间是定死的，每次造出来的都一样，用来把模型看到的每一页整页对照（pages.test.js）。
 */
import { utimesSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { msg } from '../lib/messages.js';
import { BASE, git, leaf, project, put } from './kit.js';

const at = (minute) => Date.UTC(2026, 2, 5, 9, minute);
/** 文件最后一次改动的时间也定死。 */
const touched = (path, when) => utimesSync(path, when / 1000, when / 1000), still = async (making) => { const p = await making; touched(join(p.root, '.ai-team', 'TEAM.md'), at(-30)); return p; };
/** 会话的经过，宿主按编号给。 */
const STEPS = {
	's-code': [{ at: at(9), kind: 'opening message', text: '# Task #1 (T1)：……开场消息全文……', quiet: true }, { at: at(9) + 4_250, kind: 'called read', text: 'file_path: src/core.mjs' }, { at: at(9) + 4_307, kind: 'result', text: 'export const LIMIT = 10;\n'.repeat(12) }, { at: at(9) + 31_900, kind: 'said', text: '金额按整数分存，\n四舍五入到分。' }],
	's-gone': null,
};
const library = {
	transcript: async (ref) => { if (STEPS[ref] === null) throw new Error('the log file was deleted'); return STEPS[ref] ?? []; },
	pages: async () => [{ id: 'skill release', about: 'How to publish a version', time: at(-90), load: async () => 'Run the tests, then raise the version number.' }, { id: 'skill 对账', about: '月底怎么对账', load: async () => '先导出，再逐笔核对。' }, { id: 'MCP jira', about: 'connected; tools: find', load: async () => 'find: look up a ticket' }],
	path: (file) => file.path ?? null,
	standing: () => [{ id: '语言', category: 'instruction', body: '回复用中文', time: at(-45) }, { id: 'pace', category: 'preference', body: 'Working version first' }, { id: '旧接口', category: 'reference', body: '旧接口的说明在 wiki 第 12 页' }, { id: 'x', category: 'other', body: '别的' }],
};
const FILES = { ...BASE, 'AGENTS.md': '# 项目规则\n\n- 错误信息一律用中文。\n', 'docs/设计.md': `# 存储设计\n\n${Array.from({ length: 60 }, (_, n) => `第 ${n + 1} 条：${n % 25 === 4 ? '金额一律存整数分' : '说明文字，凑够长度，好让整份超过一段能放下的字数，这里再多写几个字'}。`).join('\n')}\n`, 'docs/notes.txt': '没有标题的说明\n' };

export async function scene(t, { more = {} } = {}) {
	let now = at(0); const clock = { now: () => now }, later = (minutes = 1) => { now += minutes * 60_000; };
	const p = await still(project({ autostart: false, goals: [], leaves: [], commands: null, clock, files: { ...FILES, ...more }, library, agents: ['青岚', '玄策'], qas: ['白砚'] })), { hub } = p; t.after(p.close);
	const run = (row, end = {}) => { const id = hub.runs.start(row); if (row.ref) hub.runs.ref(id, row.ref); if (end) { later(); hub.runs.end(id, { ms: 60_000, outcome: 'done', input: 1000, output: 100, steps: 3, ...end }); } return id; };
	const score = (failed, more = {}) => ({ pass: failed === 0, failed, total: 6, names: [], rows: [], output: '', ...more }), sha = (letter) => letter.repeat(40);
	const work = (id, issue, row) => hub.recordAttempt({ issue: id, epoch: 0, tier: 0, model: 'm-small', ...row }), heard = () => { hub.chat.hand(hub.chat.queue()); hub.chat.heard(hub.chat.unheard()); };

	// 人类提要求，PMO 提案，人类改主意，确认
	hub.chat.hear('做一个记账工具：add、list、export。金额一律存整数分。'); later(); heard(); later(); hub.chat.reply('好的，我先提一份方案。');
	const first = hub.propose('方案一：数据存成 CSV。\n好处是能直接用表格软件打开，代价是并发写会互相覆盖。', [{ id: 'G1', text: '记账工具：add、list、export 三个命令' }]); later();
	hub.chat.hear('不要 CSV，用 JSON。样例在附件里。', 'new', [{ type: 'file', name: '样例.json', path: '/附件/样例.json' }, { type: 'image', name: '截图.png' }, { type: 'image' }]); heard(); later();
	const plan = hub.propose('方案二：数据存成一个 JSON 文件。', [{ id: 'G1', text: '记账工具：add、list、export 三个命令，数据存 JSON。' }, { id: 'G2', text: '写一份使用说明。' }]); hub.confirm(plan); later();
	hub.setCommands({ build: 'npm ci', test: 'npm test', integration: 'none' }); hub.commandsVerified(true);
	hub.saveWbs({ goals: ['G1', 'G2'], confirm: plan, leaves: [
		{ id: 'T1', goal: 'G1', title: '记一笔', detail: '实现 add 命令。', accept: '金额存整数分；重复的编号要报错', checks: ['npm run check:add'], scope: ['src/', 'tests/'] },
		{ id: 'T2', goal: 'G1', title: '定导出格式', detail: '写清楚导出文件的格式。', accept: '每一列都有说明', kind: 'reply' },
		{ id: 'T3', goal: 'G1', title: '导出', detail: '实现 export 命令。', accept: '和 T2 定的格式一致', deps: ['T1', 'T2'], prio: 5 },
		{ id: 'T4', goal: 'G2', title: '写说明', detail: '写 docs/使用说明.md。', accept: '三个命令都有例子', deps: ['T3'] },
		{ id: 'T5', goal: 'G1', title: '列出来', detail: '实现 list 命令。', accept: '按日期排序' }] });
	hub.agreements.record({ kind: 'requirement', text: '金额一律存整数分', why: '避免小数误差', said: 1 }); later();
	hub.agreements.record({ kind: 'design', text: '数据存在 ledger.json，内容是 version 和 items 两个字段', why: '以后加字段时旧文件还能读' }); later();
	hub.agreements.record({ kind: 'convention', text: '错误信息写到标准输出', why: '先这样', applies: ['T5'] }); later();

	// T1 打回一次后合并；T2 是答复；T5 卡住后不做了；T3 正在做
	hub.myWork('青岚'); hub.myWork('玄策'); hub.claim('青岚', 1); hub.claim('玄策', 2); later();
	run({ issue: 1, role: 'agent', member: '青岚', model: 'm-small', kind: 'code', ref: 's-code' }, { text: 'add 命令写好了。' });
	work(1, 1, { approach: '先按元存，再换算', before: score(3), after: score(2, { rows: [{ kind: 'test', command: 'npm test', ok: false, passed: 4, failed: 2 }] }), verdict: 'better', note: ['2 tests are missing'] });
	work(1, 1, { approach: '直接按分存', before: score(2), after: score(0), verdict: 'solved', sha: sha('a') }); later();
	hub.agreements.record({ kind: 'fact', text: '编号从 1 开始，删掉的不再用', why: '样例里就是这样' }, { by: '青岚', issue: 1, run: 1 });
	hub.submit('青岚', 1, { mode: 'code', head: sha('a'), note: '按分存了，自测通过。' }); hub.dispatch('白砚'); later();
	run({ issue: 1, role: 'qa', member: '白砚', kind: 'review' });
	hub.verdict('白砚', 1, { head: sha('a'), pass: false, problems: msg('problems', { rows: [{ where: 'src/add.js:12', now: '重复的编号照样写入', expect: '报错并退出 2', verify: '同一个编号加两次' }], check: 'npm run check:dup' }), checks: ['npm run check:dup'] }); later();
	hub.submit('青岚', 1, { mode: 'code', head: sha('b'), note: '重复的编号会报错了。' }); hub.dispatch('白砚'); hub.verdict('白砚', 1, { head: sha('b'), pass: true, note: '加了两次同一个编号，第二次报错。', agreed: hub.agreements.live }); hub.merged(1, sha('c')); later();
	run({ issue: 2, role: 'agent', member: '玄策', kind: 'reply', ref: 's-gone' }, { outcome: 'aborted' });
	hub.block('玄策', 2, '不知道给谁看'); hub.resolve(2, { action: 'reopen', note: '给写导出的人看' }); hub.myWork('玄策'); hub.claim('玄策', 1);
	hub.submit('玄策', 2, { mode: 'reply', head: '导出为 JSON 数组，每项有 date、amount、note 三列。\namount 是整数分。' }); hub.dispatch('白砚'); hub.verdict('白砚', 2, { head: hub.issue(2).head, pass: true, note: '三列都有说明。', agreed: hub.agreements.live });
	run({ issue: 2, role: 'qa', member: '白砚', kind: 'review', ref: 's-empty' }, { text: '三列都有说明，通过。' }); later();

	// 共识变来变去：3 被 5 取代，5 又取消；工程师在 T3 里提了三条：一条新的，一条要取代自己在 T1 里定的，一条自己撤回
	hub.agreements.record({ kind: 'convention', text: '错误信息写到标准错误，退出码 2', why: '脚本好判断', replaces: 3 }); hub.agreements.record({ kind: 'cancel', why: 'AGENTS.md 里已经写了', replaces: 5 }); later();
	hub.myWork('青岚'); hub.publish(); hub.claim('青岚', 1); hub.declare('青岚', 4, { what: 'path', target: 'package.json', reason: '要加一个命令' }); hub.declare('青岚', 4, { what: 'tests', target: 'tests/csv.t.mjs', reason: '不再支持 CSV' });
	const mine = run({ issue: 4, role: 'agent', member: '青岚', model: 'm-big', kind: 'code' }, { outcome: 'steps' }); hub.agreements.record({ kind: 'design', text: '导出的列名用英文小写', why: '和 ledger.json 一致', applies: ['T3', 'G2'] }, { by: '青岚', issue: 4, run: mine });
	hub.agreements.record({ kind: 'fact', text: '编号从 1 开始，删掉的可以再用', why: '人类的样例里有重复用的', replaces: 4 }, { by: '青岚', issue: 4 });
	const gone = hub.agreements.record({ kind: 'fact', text: '旧文件没有 version', why: '看过样例' }, { by: '青岚', issue: 4 }).row; hub.agreements.record({ kind: 'cancel', why: '看错了', replaces: gone.id }, { by: '青岚', issue: 4 });
	work(4, 0, { before: score(6), after: score(6), verdict: 'same', model: null }); work(4, 0, { approach: '一次读完再写', before: score(6), after: score(6), verdict: 'worse', note: [msg('reverted_outside', { files: ['docs/x.md'] }), msg('session_error', { why: '连接断了' })] });
	hub.track(4, { best_score: score(4, { names: ['导出空账本', '导出后能再读回来'], output: 'not ok 1 - 导出空账本' }) }); hub.say(4, 'handoff', '已经查清：空账本要导出 []。下一步先改 src/export.js。', '青岚'); later();
	// T5 做不下去，PMO 处理一次，最后不做了
	hub.block('玄策', 3, '不知道按哪个日期排'); hub.resolve(3, { action: 'reopen', note: '按记账日期排', set: { accept: '按记账日期排序' } }); hub.myWork('玄策'); hub.claim('玄策', 1); hub.block('玄策', 3, '和 export 重复'); hub.resolve(3, { action: 'void', note: '合到 T3 里做' }); later();
	hub.propose('方案三：再加一个 rm 命令。', []); later(); hub.chat.hear('等我想想'); later(); hub.chat.notice('question', '要不要支持多种货币？'); hub.chat.notice('down', '模型服务用不了，过一阵再试。'); later(); hub.chat.hand(hub.chat.queue()); hub.chat.hear('还没轮到的，谁都看不到'); hub.chat.recall('team', '（以前的记录）', [{ type: 'file', name: 'old.txt' }], at(1)); later();
	run({ role: 'pmo', member: '墨渊', kind: 'talk' }, null); run({ role: 'pmo', member: '墨渊', kind: 'integrate' }, { outcome: 'error', text: '连接断了' });
	put(p.root, { '价目表.txt': '一行\n' }); touched(join(p.root, '价目表.txt'), at(12));
	hub.tx(() => { hub.set('flaky', ['导出空账本']); hub.set('outside', 'c3f56f5 手工改的'); hub.set('human_files', { '价目表.txt': { use: 'use', note: '价格以它为准' }, '随手记.txt': { use: 'ignore' }, '新来的.txt': {} }); });
	return { ...p, later, run, work, score, sha, first, plan, put: (files) => put(p.root, files), git: (...args) => git(p.root, ...args) };
}

/** 刚打开、什么都还没有的项目。 */
export async function empty(t) { const p = await still(project({ autostart: false, clock: { now: () => at(0) }, commands: null, goals: [], files: { 'src/a.js': '\n' }, library: { pages: async () => [] } })); t.after(p.close); return p; }

/** 几乎什么都没有的项目：一个目标、一条任务，没有共识、对话、文档、技能，每一步都没有命令。目标出自哪份提案也不知道（旧版本留下的）。 */
export async function bare(t) {
	const p = await still(project({ autostart: false, clock: { now: () => at(0) }, commands: { build: 'none', test: 'none', integration: 'none' }, files: { 'src/a.js': '\n' }, leaves: [leaf('T1', null, { detail: '' })], library: { pages: async () => [] } })), { hub } = p; t.after(p.close);
	const db = new DatabaseSync(join(p.root, '.ai-team', 'hub.db')); db.exec('delete from proposals'); db.close(); hub.myWork('A'); hub.publish();
	return p;
}

/** 每样正好一件的项目：一条共识、一句话、一个附件、一次尝试、一条留言、一项例外、一份文档、一个技能。 */
export async function single(t) {
	const now = at(0), p = await still(project({ autostart: false, clock: { now: () => now }, files: { 'src/a.js': '\n', 'docs/a.md': '# 一\n唯一的一行\n' }, leaves: [leaf('T1', null, { detail: '先做这个' }), leaf('T2', null, { detail: '再做这个', deps: ['T1'], checks: ['npm run a'], scope: ['src/'] })],
		library: { pages: async () => [{ id: 'skill one', about: '一个', load: async () => '内容' }], standing: () => [{ id: 'a', category: 'preference', body: '一条' }] } })), { hub } = p; t.after(p.close);
	const score = { pass: false, failed: 1, total: null, names: ['唯一的失败'], rows: [], output: 'x' };
	hub.chat.hear('只说一句', 'done', [{ type: 'file', name: 'a.csv' }]); hub.agreements.record({ kind: 'design', text: '唯一的共识', why: '原因', applies: ['G1'] }); hub.myWork('A'); hub.claim('A', 1); hub.submit('A', 1, { mode: 'code', head: 'a'.repeat(40), note: '做完了' }); hub.dispatch('Q'); hub.verdict('Q', 1, { head: 'a'.repeat(40), pass: true, agreed: hub.agreements.live }); hub.merged(1, 'b'.repeat(40));
	hub.myWork('A'); hub.publish(); hub.claim('A', 1); hub.agreements.record({ kind: 'fact', text: '唯一的草稿', why: '看过' }, { by: 'A', issue: 2 }); hub.declare('A', 2, { what: 'path', target: 'b.js', reason: '要改' }); hub.recordAttempt({ issue: 2, epoch: 0, tier: 0, before: score, after: score, verdict: 'same' }); hub.say(2, 'qa', '没写是哪位 QA 说的');
	hub.tx(() => { hub.set('flaky', ['唯一的一项']); hub.set('human_files', { 'a.txt': {} }); });
	return { ...p, score };
}

/** 东西很多的项目：35 份文档、25 次会话，同一个词到处都是。 */
export async function crowd(t) {
	const docs = Object.fromEntries(Array.from({ length: 35 }, (_, n) => [`docs/${String(n + 1).padStart(2, '0')}.md`, `# 第 ${n + 1} 份\n到处都有的词，第 ${n + 1} 份\n`]));
	const p = await still(project({ autostart: false, files: { 'src/a.js': '\n', ...docs, 'docs/长.md': `# 长\n${Array.from({ length: 30 }, (_, n) => `第 ${n + 1} 段：命中 ${'字'.repeat(1480)}`).join('\n')}\n${'前'.repeat(2500)}藏在中间${'后'.repeat(2500)}\n` }, leaves: [leaf('T1')], clock: { now: () => at(0) } })), { hub } = p; t.after(p.close);
	const steps = [...Array.from({ length: 5 }, (_, n) => ({ at: at(1), kind: 'said', text: `每次都说的第 ${n + 1} 句` }))]; p.engine.kit.library.transcript = async () => steps;
	for (let n = 0; n < 25; n += 1) { const id = hub.runs.start({ role: 'pmo', member: 'P', kind: 'talk' }); hub.runs.ref(id, `r${id}`); hub.runs.end(id, { ms: 1, outcome: 'done' }); }
	return p;
}

/** 一条做了很久的任务：每样都多到要省略，每段都长到只能放开头和结尾。长的那些用同一个字，截在哪里看得出来。 */
export async function heavy(t) {
	const p = await still(project({ autostart: false, clock: { now: () => at(0) }, files: { 'src/a.js': '\n' }, goals: [{ id: 'G1', text: `目标${'目'.repeat(25_000)}标` }], leaves: [leaf('T1', null, { kind: 'reply' }), leaf('T2', null, { detail: '先做的' }), leaf('T3', null, { detail: '做了很久的', deps: ['T1', 'T2'] })] })), { hub } = p; t.after(p.close);
	const score = (names, output) => ({ pass: false, failed: names.length, total: 40, names, rows: [], output }), some = (n, noun) => Array.from({ length: n }, (_, at) => `${noun}${at + 1}`), long = (letter, n) => `头${letter.repeat(n)}尾`;
	hub.myWork('A'); hub.claim('A', 1); hub.submit('A', 1, { mode: 'reply', head: long('答', 25_000) }); hub.dispatch('Q'); hub.verdict('Q', 1, { head: hub.issue(1).head, pass: true, agreed: hub.agreements.live });
	hub.myWork('A'); hub.claim('A', 1); for (const [head, note] of [['a', '第一次交'], ['b', long('改', 1500)]]) { hub.submit('A', 2, { mode: 'code', head: head.repeat(40), note }); hub.dispatch('Q'); hub.verdict('Q', 2, { head: head.repeat(40), pass: head === 'b', problems: '差一处', agreed: hub.agreements.live }); if (head === 'a') { hub.myWork('A'); hub.claim('A', 1); } } hub.merged(2, 'c'.repeat(40));
	hub.myWork('A'); hub.publish(); hub.claim('A', 1);
	for (let n = 1; n <= 13; n += 1) hub.recordAttempt({ issue: 3, epoch: 0, tier: 0, approach: n === 13 ? long('法', 400) : `办法 ${n}`, before: score(['a'], ''), after: score(['a'], ''), verdict: 'same' });
	for (let n = 1; n <= 8; n += 1) hub.runs.end(hub.runs.start({ issue: 3, role: 'agent', member: 'A', kind: 'code' }), { ms: 1, outcome: 'steps' });
	for (let n = 1; n <= 13; n += 1) hub.say(3, 'qa', n === 12 ? long('旧', 400) : `上一轮的第 ${n} 句`, 'Q');
	hub.submit('A', 3, { mode: 'code', head: 'd'.repeat(40), note: long('交', 21_000) }); hub.dispatch('Q'); hub.verdict('Q', 3, { head: 'd'.repeat(40), pass: false, problems: long('错', 21_000), agreed: hub.agreements.live }); hub.myWork('A'); hub.claim('A', 1); hub.say(3, 'handoff', long('记', 21_000), 'A');
	for (let n = 1; n <= 35; n += 1) hub.chat.hear(n === 30 ? long('话', 21_000) : `第 ${n} 句`, 'done');
	return { ...p, score, some, long };
}
