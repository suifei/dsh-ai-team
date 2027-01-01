/**
 * 给模型看的每一条记录都写明是什么时候的：两条说法对不上时，看得出哪一条在后面。
 * 写的是那件事发生的时候：定下来、说出口、合进主分支的那一刻。查到它的时候、顺手碰过它的时候，都不算。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { Memory } from '#memory';
import { Docs, logText } from '../lib/place.js';
import { standingText, turns } from '../lib/prompts.js';
import { clock } from '../lib/text.js';
import { center, HEAD, LEAF } from './center.js';
import { integrated, coder, git, leaf, masked, project, put, repo, TIME, untimed } from './kit.js';

const at = (minute, second = 0) => new Date(2026, 2, 5, 9, minute, second, 7).getTime(), has = new RegExp(TIME);
/** 自己拨的钟：每问一次走一毫秒，先后分得清。 */
const ticking = (start = at(0)) => { let now = start; return { now: () => (now += 1), to: (time) => { now = time; } }; };
const talking = (steps, more = {}) => project({ agents: [], qas: [], goals: [], pmo: async (s) => { const step = steps.shift(); return typeof step === 'function' ? step(s) : step ?? '好的'; }, ...more });

test('写法只有一种：yyyy-MM-dd HH:mm:ss.sss，和共享记忆里的一样；照字面排就是先后，跨年也是', async () => {
	const days = [new Date(2026, 0, 2, 3, 4, 5, 6), new Date(2026, 11, 31, 23, 59, 59, 999), new Date(2027, 0, 1), new Date(2027, 9, 10, 10, 10, 10, 10)].map((day) => day.getTime());
	assert.deepEqual(days.map(clock), ['2026-01-02 03:04:05.006', '2026-12-31 23:59:59.999', '2027-01-01 00:00:00.000', '2027-10-10 10:10:10.010']); assert.deepEqual(days.map(clock).toReversed().sort(), days.map(clock)); assert.equal(clock(days[1] - 0.001), '2026-12-31 23:59:59.999', '文件的时间带小数，四舍五入，不是砍掉');
	const memory = new Memory(null, { now: () => at(1), sources: [{ name: 'note', records: () => days.map((time, n) => ({ id: `note ${n}`, title: `N${n}`, time, parts: [{ text: 'x' }] })) }] });
	for (const [n, time] of days.entries()) assert.match(await memory.read({ id: `note ${n}` }), new RegExp(`^# N${n}\\nLast changed ${clock(time)}\\. It is now ${clock(at(1))}\\.`)); memory.close();
});

/** 一行写的是哪一种记录。提案里的目标跟着提案走，被取代的共识只列编号，都不单独写时间。 */
const RECORD = /^(?:- )?(?:chat \d+|agreement \d+ |proposal \d+[ ,(]|session \d+|#\d+ \||T\d+ “|G\d+ \(|QA[ (,]|PMO,|Program,|Attempt \d+|[\w./一-龥-]+\.(?:md|txt) [(|])/, PART = /^## (?:chat|Comment|Attempt|proposal|Handoff|What to do|Acceptance criteria|Project commands|Status|Files the human)[^\n]*/;
test('哪一页都一样：人说的话、共识、提案、任务、尝试、留言、会话、文档，凡是记录，每一行都有时间', () => {
	const pages = readFileSync(new URL('./pages.md', import.meta.url), 'utf8').split('\n'), records = pages.filter((line) => RECORD.test(line)); assert.ok(records.length > 250, `只认出 ${records.length} 行`);
	const gone = /^- (?:\/项目\/随手记\.txt \(has nothing to do with the project\)|docs\/AGENTS\.md \(deleted\))$/, within = /^proposal \d+, confirmed by the human\. The options/;           // 文件已经不在，说不出时间；目标下面写它出自哪份提案，目标自己有时间
	assert.deepEqual(records.filter((line) => !has.test(line) && !gone.test(line) && !within.test(line)), []);
	assert.ok(pages.filter((line) => PART.test(line) && has.test(line)).length > 40);
});

test('开场第一句是现在几点；重看任务说明时，写明是什么时候写的、现在几点、中途什么时候又告诉过它什么', async (t) => {
	const time = ticking(), got = {}; let p;
	p = await project({ clock: time, leaves: [leaf('a')], agent: async (s) => { got.brief = s.brief; time.to(at(20)); p.hub.agreements.record({ kind: 'requirement', text: '错误信息一律用中文', why: '人类说的' }); s.put({ 'src/a.mjs': 'export const a = 1;\n' }); time.to(at(40)); got.again = await s.call('read_task'); await s.call('check'); await s.call('finish', { approach: 'x', note: 'x' }); } });
	t.after(p.close); await p.until(() => p.notices('delivered').length === 1); const [, opened] = new RegExp(`^It is now (${TIME})\\.\\n\\n# Task #1`).exec(got.brief);
	const [head, ...rest] = got.again.split('\n'); assert.match(head, new RegExp(`^This was written ${opened}\\. It is now ${clock(at(40)).slice(0, -3)}\\d{3}\\.$`)); assert.ok(rest.join('\n').startsWith(got.brief.split('\n').slice(1).join('\n')), '原文一字不差');
	assert.match(rest.join('\n'), new RegExp(`\\nWhat the program told you at ${clock(at(20)).slice(0, -3)}\\d{3}:\\nNotice from the program: the agreements have changed\\.[\\s\\S]*错误信息一律用中文`));
	for (const row of p.trace) assert.match(row.brief, new RegExp(`^It is now ${TIME}\\.\\n\\n`), `${row.role} ${row.kind}`);
});

test('要求写的是定下来的时候：领走、提交、打回、改派都不算；PMO 改了要求才算。这样才看得出，后来的共识比它新', async () => {
	const time = ticking(), { hub } = center({ clock: time, leaves: [LEAF('T1', { detail: '错误信息用英文' })] }); hub.myWork('A'); const written = hub.issue(1).written_at;
	time.to(at(10)); hub.agreements.record({ kind: 'requirement', text: '错误信息用中文', why: '人类说的' }); time.to(at(20)); hub.claim('A', 1); time.to(at(30)); hub.submit('A', 1, { mode: 'code', head: HEAD, note: '好了' }); hub.dispatch('Q'); hub.verdict('Q', 1, { head: HEAD, pass: false, problems: 'x' });
	assert.equal(hub.issue(1).written_at, written); assert.ok(written < at(10) && hub.agreements.get(1).at > at(10) && hub.issue(1).updated_at > at(30), '最后一次碰它的时间另有一处');
	hub.block('A', 1, '两处说法不一样'); time.to(at(40)); hub.resolve(1, { action: 'reopen', note: '以中文为准', set: { detail: '错误信息用中文' } }); assert.ok(hub.issue(1).written_at > at(40));
});

test('查出来也一样：先写的要求和后定的共识并排放着，时间一比就知道该听哪一条', async (t) => {
	const time = ticking(); let seen = '';
	const p = await project({ clock: time, autostart: false, leaves: [leaf('a', null, { accept: '错误信息用英文' })], agent: async (s) => { seen = await s.call('read_memory', { find: '错误信息' }); await coder(() => p.hub)(s); } });
	t.after(p.close); time.to(at(30)); p.hub.agreements.record({ kind: 'requirement', text: '错误信息用中文', why: '客户都在国内' }); time.to(at(50)); p.engine.start(); await p.until(() => p.notices('delivered').length === 1);
	const [, task] = new RegExp(`- #1 \\| (${TIME}), [^\\n]*用英文`).exec(seen), [, agreed] = new RegExp(`- agreement 1 \\| (${TIME}), Text: 错误信息用中文`).exec(seen); assert.ok(task < agreed, seen); assert.ok(agreed.startsWith(clock(at(30)).slice(0, 16)));
});

test('文档写的是合进主分支的时候；主分支没动就不再读；改过又改回来的，内容没变，时间也要变', async () => {
	const root = repo({ 'docs/a.md': '# 甲\n一\n', 'docs/b.md': '# 乙\n', 'src/x.js': '' }), when = (minute, work) => { process.env.GIT_COMMITTER_DATE = new Date(at(minute)).toISOString(); try { return work(); } finally { delete process.env.GIT_COMMITTER_DATE; } }, commit = (minute, files) => when(minute, () => { put(root, files); git(root, 'add', '-A'); git(root, 'commit', '-qm', `第 ${minute} 分`); });
	commit(5, { 'docs/a.md': '# 甲\n二\n' }); const p = await project({ root, autostart: false }), asked = [], tree = p.engine.repo, docs = new Docs(new Proxy(tree, { get: (_, name) => (...args) => { asked.push([name, args[0]]); return tree[name](...args); } })), times = async () => Object.fromEntries((await docs.all()).map((row) => [row.file, `${row.text.split('\n')[1]} ${clock(row.time)}`]));
	const first = await times(); assert.equal(first['docs/a.md'], `二 ${clock(at(5) - 7)}`); assert.deepEqual(Object.keys(first).includes('src/x.js'), false); asked.length = 0; await times(); assert.deepEqual(asked.map(([name]) => name), ['head'], '主分支没动');
	commit(15, { 'docs/a.md': '# 甲\n三\n', 'docs/new.md': '# 新\n' }); commit(25, { 'docs/a.md': '# 甲\n二\n' }); asked.length = 0; const then = await times(); assert.equal(then['docs/a.md'], `二 ${clock(at(25) - 7)}`, '改回来也是改'); assert.equal(then['docs/b.md'], first['docs/b.md']); assert.equal(then['docs/new.md'], ` ${clock(at(15) - 7)}`); assert.deepEqual(asked.find(([name]) => name === 'read')[1], ['docs/new.md'], '内容没变的不重读');
	assert.match(logText(await tree.log()), new RegExp(`^[0-9a-f]+ ${clock(at(25) - 7)} 第 25 分\\n[0-9a-f]+ ${clock(at(15) - 7)} 第 15 分\\n`)); await p.close();
});

test('常驻指令、守则、项目命令写的是最后一次改的时候；没有时间、时间写坏了的照样给，只是不写', async (t) => {
	const say = (time) => standingText([{ category: 'instruction', body: '用中文', time }]).split('\n').at(-1); for (const time of [at(3), new Date(at(3)), new Date(at(3)).toISOString()]) assert.equal(say(time), `- (${clock(at(3))}) 用中文`); for (const time of [undefined, null, NaN, '昨天']) assert.equal(say(time), '- 用中文', String(time));
	const time = ticking(at(0)), p = await project({ clock: time, autostart: false }), file = join(p.root, '.ai-team', 'TEAM.md'); t.after(p.close); utimesSync(file, at(2) / 1000, at(2) / 1000); time.to(at(12)); p.hub.setCommands({ build: 'none', test: 'node --test', integration: 'none' }); time.to(at(30));
	const read = (args) => p.engine.kit.memory.read(args); assert.match(await read({}), new RegExp(`- \\.ai-team/TEAM\\.md \\(${clock(at(2))}\\)`)); assert.match(await read({ id: 'project' }), new RegExp(`## Project commands, ${clock(at(12)).slice(0, -3)}\\d{3}\\n`)); assert.match(await read({ id: 'project' }), new RegExp(`## Status, ${clock(at(30)).slice(0, 16)}`), '状态是现在的');
});

test('会话：做完的写结束的时候，还在做的写从什么时候开始', async (t) => {
	const time = ticking(), pages = []; const p = await project({ clock: time, leaves: [leaf('a')], agent: async (s) => { pages.push(await s.call('read_memory', {}), await s.call('main_log')); await coder(() => p.hub)(s); }, pmo: async (s) => { if (s.kind === 'integrate') pages.push(await s.call('read_memory', {})); return integrated(s); } });
	t.after(p.close); await p.until(() => p.notices('delivered').length === 1); const row = p.hub.runs.all().find((one) => one.id === 1); assert.match(pages[0], new RegExp(`- session 1: A worked on #1, still running since ${clock(row.at)}`)); assert.match(pages[1], new RegExp(`^[0-9a-f]+ ${TIME} `)); assert.match(pages[2], new RegExp(`- session 1: A worked on #1, finished ${clock(row.at + row.ms)}`));
});

test('人类的话按处理的先后排：排过队的那句写得比上一条答复早，要说明为什么；没有这种情况就不说', async (t) => {
	assert.equal(turns([]), ''); assert.equal(turns([{ at: 1 }, { at: 1 }, { at: 2 }]), ''); assert.match(turns([{ at: 1 }, { at: 3 }, { at: 2 }]), /it can be older than the line above it\.$/);
	let p; p = await talking([() => { p.engine.say('二'); return '答一'; }, '答二'], { clock: ticking() }); t.after(p.close); p.engine.say('一'); await p.until(() => p.notices('reply').length === 2); const [first, second] = p.trace; assert.doesNotMatch(first.brief, /answered one by one/); assert.match(masked(second.brief), /# The latest conversation\n\(The human’s messages are answered one by one\.[^\n]*\)\nchat 1, human, 〔时间〕: 一\nchat 3, PMO, 〔时间〕: 答一\nchat 2, human, 〔时间〕, not answered yet: 二\n/);
});

test('人类亲口说的当场记下；已经有相近的，连同时间一起列出来，请 PMO 把过时的那条取消。没有相近的就不提', async (t) => {
	const said = [], near = [/^Recorded as agreement 2, effective immediately\.[\s\S]*\nThese already say something about it:\n- agreement 1 \(〔时间〕\): 错误信息一律用英文写\nWhere the new one changes what an older agreement says, cancel the old one/, /^Recorded as agreement 3, effective immediately\.(?![\s\S]*These already say)/];
	const p = await talking([async (s) => { for (const text of ['错误信息一律用中文写', '导出的文件名带上日期']) said.push(await s.call('record_agreement', { kind: 'requirement', text, why: '人类说的', said: 1 })); return '记下了'; }]); t.after(p.close);
	p.hub.agreements.record({ kind: 'requirement', text: '错误信息一律用英文写', why: '以前定的' }); p.engine.say('错误信息改成中文，文件名带日期'); await p.until(() => p.notices('reply').length === 1); for (const [n, rule] of near.entries()) assert.match(masked(said[n]), rule); assert.equal(p.hub.agreements.active().length, 3, '列出来只是提醒，不替它决定');
});

test('去掉时间，剩下的一字不变：测试里比较先后和内容时用', () => {
	const now = clock(at(1)); assert.equal(untimed(`chat 1, human, ${now}, not answered yet: 一\n- ${now}, Attempt 1: 二\n- agreement 2 (design, set by the PMO ${now}, only for T4): 三\n- a.md | ${now}, line 3: 四`), 'chat 1, human, not answered yet: 一\n- Attempt 1: 二\n- agreement 2 (design, set by the PMO, only for T4): 三\n- a.md | line 3: 四');
});
