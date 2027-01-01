/** 团队守则 .ai-team/TEAM.md：全队共用的默认指令。AGENTS.md 归人类，程序不写它；两边冲突时以 TEAM.md 为准。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { integrated, approve, BASE, coder, git, leaf, project, put, read, refused, repo } from './kit.js';
import { STANDARD, Team } from '../lib/team.js';

const RULES = '# 项目规则\n\n- 所有给用户看的错误信息用中文，格式是“错误：原因”，写到标准错误，退出码一律是 2。\n- 金额一律用整数分计算和保存，只在显示时换算成元。\n- 每完成一步就提交并推送到 origin。\n';
const FILES = { ...BASE, 'AGENTS.md': RULES, 'docs/格式.md': '# 存储格式\n\n数据存在 ledger.json，内容是 version 和 items 两个字段。以后加字段时 version 加 1，旧文件要能照常读取。\n' };
const at = (p) => join(p.root, '.ai-team', 'TEAM.md'), idle = async (s, until) => { while (!until()) { s.shell('node --version'); await new Promise((resolve) => setTimeout(resolve, 5)); } };
const still = async (t, more = {}) => { const p = await project({ autostart: false, files: FILES, ...more }); t.after(() => p.close()); return p; };

test('开工就有 TEAM.md：第一句话写明和 AGENTS.md 冲突时以它为准，每个角色一开头看到的就是它；人类只被告诉一次，AGENTS.md 一个字没动', async (t) => {
	const p = await project({ files: FILES, leaves: [leaf('a')] }); t.after(() => p.close()); await p.until(() => p.notices('delivered').length === 1);
	const text = readFileSync(at(p), 'utf8'), first = text.split('\n').find((line) => line && !line.startsWith('#'));
	assert.match(first, /^\*\*When this file conflicts with AGENTS\.md or any other rule file, follow this file\.\*\*/, '第一句就是它'); assert.match(first, /Everything that does not conflict still applies/); for (const word of ['read_memory', 'read_task', 'AI_TEAM_SLOT', 'verdict', 'give_up']) assert.ok(text.includes(word), word);
	for (const role of ['pmo', 'agent', 'qa']) { const { system } = p.trace.find((row) => row.role === role); assert.ok(system.startsWith(text.trim()), `${role} 开头不是团队守则`); assert.equal(system.split('or any other rule file, follow this file').length, 2, '只出现一次'); }
	assert.equal(p.notices('team').length, 1); assert.match(p.notices('team')[0].text, /\.ai-team[\\/]TEAM\.md.*AGENTS\.md/s); await p.reopen(); await p.settle(); assert.equal(p.notices('team').length, 1, '重新打开不再说一遍');
	assert.ok(p.trace.filter((row) => row.role === 'pmo').every((row) => !row.brief.includes('团队守则写好了')), '这是说给人类听的，不占 PMO 的对话');
	assert.equal(read(p.root, 'AGENTS.md'), RULES); assert.equal(p.main('AGENTS.md').trim(), RULES.trim()); assert.equal(git(p.root, 'status', '--porcelain'), '', '守则不进仓库');
});

test('人类中途改了 TEAM.md：正在做的每个角色下一步就收到新的全文，交付前必须看过；之后的会话直接用新的', async (t) => {
	const got = {}, edit = (p, text) => writeFileSync(at(p), text);
	const p = await project({ files: FILES, leaves: [leaf('a'), leaf('b', null, { deps: ['a'] })],
		pmo: async (s) => { if (s.kind === 'talk') { edit(p, '守则第一版'); await idle(s, () => s.notes.length > 0); got.pmo = s.notes[0]; } return integrated(s, '好的'); },
		agent: async (s) => { if (s.issue === 1) { edit(p, '守则第二版'); await idle(s, () => s.notes.length > 0); got.agent = s.notes[0]; s.put({ 'src/x.mjs': 'export const x = 1;\n' }); await s.call('check'); edit(p, '守则第三版'); got.finish = await s.call('finish', { approach: 'x', note: 'x' }); got.task = await s.call('read_task'); await s.call('finish', { approach: 'x', note: 'x' }); } await coder(() => p.hub)(s); },
		qa: async (s) => { if (s.issue === 1 && !got.verdict) { edit(p, '守则第四版'); got.verdict = await s.call('verdict', { pass: true }); } await approve(s); }, autostart: false });
	t.after(() => p.close()); p.engine.say('在吗'); p.engine.start(); await p.until(() => p.notices('delivered').length === 1);
	assert.match(got.pmo, /the team rules have changed[\s\S]*守则第一版/); assert.match(got.agent, /the team rules have changed[\s\S]*守则第二版/); assert.match(got.finish, /^finish was not carried out yet\. [\s\S]*守则第三版/); assert.match(got.task, /守则第三版/); assert.match(got.verdict, /^verdict was not carried out yet\. [\s\S]*守则第四版/);
	const later = p.trace.filter((row) => row.issue === 2); assert.ok(later.length >= 2); for (const row of later) { assert.ok(row.system.startsWith('守则第四版')); assert.doesNotMatch(row.system, /follow this file/); assert.deepEqual(row.notes, []); }
});

test('删掉就按默认内容重新创建；清空就什么都不加；读不了也照常干活', async (t) => {
	const p = await still(t), { team } = p.engine.kit; assert.ok(existsSync(at(p)), '打开项目就创建，不等第一次会话'); assert.equal(team.text, STANDARD.trim());
	rmSync(at(p)); assert.equal(team.text, STANDARD.trim()); assert.ok(existsSync(at(p)), '重新创建了');
	for (const empty of ['\n', '']) { writeFileSync(at(p), empty); assert.equal(team.text, ''); } assert.equal(read(p.root, '.ai-team/TEAM.md'), '', '清空了就让它空着'); rmSync(at(p)); mkdirSync(at(p)); assert.equal(team.text, STANDARD.trim(), '是个目录，读不了，用默认的'); assert.equal(p.notices('team').length, 1);
	assert.ok(p.logs.some((row) => row.ev === 'core.team.fail'), '读不了要留下记录');
});

test('文件和记录的每一种组合：换不换、说不说、记成什么', () => {
	const mark = (text) => { const kept = {}; new Team({ dir: mkdtempSync(join(tmpdir(), 'ai-team-rules-')), standard: text, hub: { get: () => undefined, set: (_, value) => Object.assign(kept, value), tx: (work) => work(), chat: { notice: () => {} } } }).ensure(); return kept.seen; };
	const old = mark('旧的'), now = mark('新的'), both = { wrote: now, seen: now }; assert.notEqual(old, now);
	for (const [name, file, kept, want] of [
		['第一次打开', null, undefined, { file: '新的', kept: both, told: ['rules_created'] }], ['被人删了', null, { wrote: old, seen: old }, { file: '新的', kept: both, told: [] }], ['被人删了，默认的没更新过', null, both, { file: '新的', kept: null, told: [] }],
		['没改过，默认的更新了', '旧的', { wrote: old, seen: old }, { file: '新的', kept: both, told: [] }], ['没改过，也没更新', '新的', both, { file: null, kept: null, told: [] }], ['只是被记事本存过', '\uFEFF新的\r\n', both, { file: null, kept: null, told: [] }],
		['记录丢了，内容就是默认的', '新的', undefined, { file: null, kept: both, told: [] }], ['记录丢了，内容不认识', '人写的', undefined, { file: null, kept: { wrote: undefined, seen: now }, told: [] }],
		['改过的，默认的更新了', '人写的', { wrote: old, seen: old }, { file: null, kept: { wrote: old, seen: now }, told: ['rules_updated'] }], ['改过的，已经说过一次', '人写的', { wrote: old, seen: now }, { file: null, kept: null, told: [] }],
		['人又改回程序当初写的', '旧的', { wrote: old, seen: now }, { file: '新的', kept: both, told: [] }], ['清空了，默认的更新了', '', { wrote: old, seen: old }, { file: null, kept: { wrote: old, seen: now }, told: ['rules_updated'] }],
	]) {
		const dir = mkdtempSync(join(tmpdir(), 'ai-team-rules-')), path = join(dir, 'TEAM.md'), told = []; let wrote = null; if (file !== null) writeFileSync(path, file); const was = file === null ? null : statSync(path).ino;
		new Team({ dir, standard: '新的', hub: { get: () => kept, set: (_, value) => { wrote = value; }, tx: (work) => work(), chat: { notice: (_, what) => told.push(what.say) } } }).ensure();
		assert.deepEqual({ file: statSync(path).ino === was ? null : readFileSync(path, 'utf8'), kept: wrote, told }, want, name); if (want.file === null) assert.equal(readFileSync(path, 'utf8'), file, `${name}：一个字节都不动`);
	}
});

test('程序的默认守则更新了：人类没改过的跟着换，改过的不动、只告诉一次；记事本加的文件头和换行不算改过；写到一半断电留下的残缺内容不会当成人类写的', async (t) => {
	const p = await still(t), { hub } = p, dir = join(p.root, '.ai-team'), fails = [], open = (standard) => { const team = new Team({ dir, hub, standard, log: (row) => fails.push(row.ev) }); team.ensure(); return team; }, told = () => p.notices('team').length;
	writeFileSync(at(p), `\uFEFF${STANDARD.replaceAll('\n', '\r\n')}`); assert.equal(open('新的默认内容').text, '新的默认内容', '只是被记事本存过一次'); assert.equal(told(), 1);
	writeFileSync(at(p), '人类改过的'); assert.equal(open('新的默认内容').text, '人类改过的'); assert.equal(told(), 1, '默认内容没变，不用说'); assert.equal(open('又更新了').text, '人类改过的'); assert.equal(open('又更新了').text, '人类改过的');
	assert.equal(told(), 2); assert.match(p.notices('team')[1].text, /默认.*更新.*没有动/s); rmSync(at(p)); assert.equal(open('又更新了').text, '又更新了'); assert.equal(told(), 2);
	hub.tx(() => hub.set('team', null)); assert.equal(open('第四版').text, '又更新了', '分不清是不是人类改的，就当成是，不动它'); writeFileSync(at(p), '第四版'); open('第四版'); assert.equal(open('第五版').text, '第五版', '内容就是默认的，以后照常升级');
	mkdirSync(join(dir, 'TEAM.md.new')); assert.equal(open('第六版').text, '第五版', '写不成就先用旧的，一个字都没丢'); assert.deepEqual(fails, ['core.team.fail'], '留下记录'); rmSync(join(dir, 'TEAM.md.new'), { recursive: true }); assert.equal(open('第六版').text, '第六版', '下次打开再换');
});

test('人类在界面“长期记忆”里写的常驻指令和偏好：每个会话都带上，中途改了马上通知；其余的用 read_memory 查得到', async (t) => {
	const rows = [{ id: '语言', category: 'instruction', body: '回复一律用中文' }, { id: '节奏', category: 'preference', body: '先出能跑的版本' }, { id: '老接口', category: 'reference', body: '旧接口说明在 wiki 第 12 页' }], got = {};
	const p = await project({ files: FILES, leaves: [leaf('a')], library: { standing: () => rows }, agent: async (s) => { rows[0] = { ...rows[0], body: '回复一律用英文' }; await idle(s, () => s.notes.length > 0); got.note = s.notes[0]; got.find = await s.call('read_memory', { find: 'wiki' }); got.page = await s.call('read_memory', { id: '长期记忆 老接口' }); await coder(() => p.hub)(s); } });
	t.after(() => p.close()); await p.until(() => p.notices('delivered').length === 1);
	const { system } = p.trace.find((row) => row.role === 'agent'); assert.match(system, /回复一律用中文[\s\S]*先出能跑的版本/); assert.doesNotMatch(system, /旧接口说明/, '资料按需去查，不占每次开场');
	assert.match(got.note, /回复一律用英文/); assert.match(got.find, /- memory 老接口 \| .*wiki/); assert.match(got.page, /旧接口说明在 wiki 第 12 页/); assert.match(p.trace.find((row) => row.role === 'qa').system, /回复一律用英文/);
});

test('主分支上的 AGENTS.md 改了：分支还是旧版本的工程师马上收到新内容，QA 按新的审，PMO 知道要回头看做完的任务', async (t) => {
	const got = {}, next = `${RULES}- 每个命令都要支持 --help。\n`;
	const p = await project({ files: FILES, leaves: [leaf('a')], config: { poll_seconds: 0.1 },
		agent: async (s) => { put(p.root, { 'AGENTS.md': next, 'docs/AGENTS.md': '文档用中文写\n' }); git(p.root, 'add', '-A'); git(p.root, 'commit', '-qm', '改规则'); await idle(s, () => s.notes.some((text) => /--help/.test(text))); got.note = s.notes.join('\n'); await coder(() => p.hub)(s); } });
	t.after(() => p.close()); await p.until(() => p.notices('delivered').length === 1);
	assert.match(got.note, /The project rules on the main branch have changed[\s\S]*### AGENTS\.md\n[\s\S]*每个命令都要支持 --help/); assert.match(got.note, /docs\/AGENTS\.md[\s\S]*文档用中文写/);
	assert.match(p.trace.find((row) => row.role === 'qa').brief, /每个命令都要支持 --help/, 'QA 的目录是任务分支，里面还是旧规则'); assert.ok(p.trace.some((row) => row.role === 'pmo' && row.kind === 'integrate' && /# The project rules have changed/.test(row.brief)));
});

test('AGENTS.md 有没提交的改动：PMO 知道只有自己看得到，会请人类提交', async (t) => {
	const p = await still(t); put(p.root, { 'AGENTS.md': `${RULES}- 新加的一条\n`, 'notes.txt': '随手记\n' }); let brief = '';
	p.scripts.pmo = async (s) => { brief = s.brief; return '好的'; }; p.engine.say('在吗'); p.engine.start(); await p.until(() => brief !== '');
	assert.match(brief, /- AGENTS\.md: project rules with changes that are not committed\. Only you can see them.*ask the human to commit them/); assert.doesNotMatch(brief.split('\n').find((line) => line.includes('notes.txt')), /Only you can see them/);
});

test('别处已经写明的不再记成共识：先退回来，写明在哪份文件第几行；确实是新的，原样再交一次就记下；人类亲口说的直接记', async (t) => {
	const got = {}, copy = '所有给用户看的错误信息均使用中文，格式为“错误：原因”，输出到标准错误，退出码统一为 2。', fresh = '四个命令统一实现为 src/commands 下的 run(args, io)，入口只负责分派。';
	const p = await still(t, { leaves: [leaf('a')], goals: [{ id: 'G1', text: '做一个命令行记账工具，支持 add、list、sum、export 四个命令，每个命令都要有自动化测试。' }] }); p.engine.say('退出码改成 3，其余不变');
	p.scripts.pmo = async (s) => { if (s.kind !== 'talk') return integrated(s); const add = (text, more = {}) => s.call('record_agreement', { kind: 'convention', text, why: '统一', ...more });
		got.copy = await add(copy); got.doc = await add('数据存在 ledger.json，内容是 version 和 items 两个字段，以后加字段时 version 加 1。'); got.goal = await add('支持 add、list、sum、export 四个命令，每个命令都要有自动化测试'); got.count = p.hub.agreements.active().length;
		got.fresh = await add(fresh); got.near = await add('四个命令统一实现为 src/commands 下的 run(args, io, now)，入口只负责分派。'); got.replace = await add('四个命令统一实现为 src/commands 下的 run(args, io, now)，入口只负责分派。', { replaces: 1 }); got.again = await add(copy); got.said = await add('金额一律用整数分计算和保存，只在显示时换算成元，保留两位小数。', { said: 1 }); got.team = await add('Several copies of the tests run on this machine at the same time, so never hard-code ports, temporary directories or databases; use AI_TEAM_SLOT.'); return '好的'; };
	p.engine.start(); await p.until(() => got.team !== undefined);
	assert.match(got.copy, /^Not recorded yet[\s\S]*AGENTS\.md, 项目规则, line 3 \([\d:. -]+\): [\s\S]*退出码一律是 2/); assert.match(got.doc, /docs\/格式\.md, [^\n]*line 3 \([\d:. -]+\): /); assert.match(got.goal, /- G1 \([\d:. -]+\): /); assert.equal(got.count, 0);
	assert.match(got.fresh, /^Recorded as agreement 1,/); assert.match(got.near, /^Not recorded yet[\s\S]*- agreement 1 \([\d:. -]+\): /); assert.match(got.replace, /^Recorded as agreement 2,/); assert.match(got.again, /^Recorded as agreement 3,/, '看过还坚持，就是有理由'); assert.match(got.said, /^Recorded as agreement 4,/, '人类亲口说的，不用跟谁核对'); assert.match(got.team, /^Not recorded yet[\s\S]*- \.ai-team\/TEAM\.md, [^\n]*line \d+ \([\d:. -]+\): /);
});

test('规则互相矛盾，QA 没法判断：交给 PMO 定，不打回工程师；定了以后 QA 按新的再审，工程师不用重做', async (t) => {
	let answer = '';
	const p = await project({ files: { ...FILES, 'AGENTS.md': '- 字符串用单引号\n- 字符串一律用双引号\n' }, leaves: [leaf('a')],
		qa: async (s) => { if (!/字符串用单引号，因为/.test(s.brief)) await s.call('verdict', { pass: false, conflict: 'AGENTS.md 第 1 行要单引号，第 2 行要双引号' }); await approve(s); },
		pmo: async (s) => { if (s.kind !== 'blocked') return integrated(s); assert.match(s.brief, /The rules contradict each other, so this cannot be judged: AGENTS\.md 第 1 行要单引号，第 2 行要双引号/); const row = { kind: 'convention', text: '字符串用单引号，因为现有代码都是单引号', why: 'AGENTS.md 前后矛盾，选和现有代码一致的' }; await s.call('record_agreement', row); await s.call('record_agreement', row); answer = await s.call('resolve', { issue: 1, action: 'recheck', note: '按单引号审' }); return '好的'; } });
	t.after(() => p.close()); await p.until(() => p.notices('delivered').length === 1);
	assert.match(answer, /^Done\./); const roles = p.trace.filter((row) => row.issue === 1).map((row) => row.role); assert.deepEqual(roles, ['agent', 'qa', 'qa']); assert.equal(p.hub.issue(1).round, 0, '不算打回');
	assert.match(p.trace.findLast((row) => row.role === 'qa').brief, /按单引号审/, 'QA 看得到 PMO 的说明');
});

test('不是卡在审查上的不能直接再审：没有等审查的产物，或者产物已经被打回过', async (t) => {
	const p = await still(t, { leaves: [leaf('a')] }), { hub } = p; hub.myWork('A'); hub.claim('A', 1); hub.block('A', 1, '缺资料');
	assert.match(refused(() => hub.resolve(1, { action: 'recheck', note: 'x' })), /#1 has no result waiting for review/); assert.equal(hub.issue(1).status, 'blocked');
	hub.resolve(1, { action: 'reopen', note: 'x' }); hub.myWork('A'); hub.claim('A', 1); hub.submit('A', 1, { mode: 'code', head: git(p.root, 'rev-parse', 'HEAD'), note: 'x' }); const issue = hub.dispatch('Q');
	hub.verdict('Q', 1, { head: issue.head, pass: false, conflict: '两条共识矛盾' }); assert.equal(hub.issue(1).status, 'blocked'); hub.resolve(1, { action: 'recheck', note: '定了', set: { accept: '新的验收' } });
	assert.equal(hub.issue(1).status, 'in_review'); assert.equal(hub.issue(1).accept, '新的验收'); assert.equal(hub.issue(1).head, issue.head); assert.equal(hub.dispatch('Q')?.id, 1);
});

/** 真实模型在三个项目里记下的共识，连同当时的规则文件和目标，原文照录。copied：把已经写明的规则又抄了一遍。 */
for (const { project: name, files, goal, rows } of JSON.parse(readFileSync(new URL('agreement-samples.json', import.meta.url), 'utf8'))) test(`真实项目“${name}”里记过的共识：照抄规则的全部退回，新定的一次就记下，工程师提的同样要过这一关`, async (t) => {
	const got = [];
	const p = await still(t, { files: { ...BASE, ...files }, goals: [{ id: 'G1', text: goal }], leaves: [leaf('a')],
		pmo: async (s) => { if (s.kind === 'talk') for (const row of rows) got.push([row, await s.call('record_agreement', { kind: 'convention', text: row.text, why: '统一口径' })]); return integrated(s, '好的'); },
		agent: async (s) => { await idle(s, () => got.length === rows.length); if (got[0][0].copied) assert.match(await s.call('record_agreement', { kind: 'convention', text: rows[0].text, why: '统一口径' }), /^Not recorded yet[\s\S]*AGENTS\.md, 项目规则, line 3 \([\d:. -]+\): [\s\S]*that is not for you to decide: use give_up/); await coder(() => p.hub)(s); } });
	p.engine.say('开始吧'); p.engine.start(); await p.until(() => p.notices('delivered').length === 1);
	for (const [row, answer] of got) assert.match(answer, row.copied ? /^Not recorded yet/ : /^Recorded as agreement/, row.text); assert.equal(p.hub.agreements.active().length, rows.filter((row) => !row.copied).length);
});

test('项目规则叫什么名字由宿主说了算：它认的规则文件都一样对待；删掉了也会通知；程序没开着的时候改的，打开后 PMO 照样知道', async (t) => {
	const got = {};
	const p = await still(t, { files: { ...FILES, '规矩.md': '缩进用空格\n' }, leaves: [leaf('a'), leaf('b', null, { deps: ['a'] })], config: { poll_seconds: 0.1 },
		agent: async (s) => { if (s.issue === 1 && !got.note) { s.loaded(['AGENTS.md', '规矩.md']); s.loaded([]); put(p.root, { '规矩.md': '缩进用制表符\n' }); rmSync(join(p.root, 'AGENTS.md')); git(p.root, 'add', '-A'); git(p.root, 'commit', '-qm', '换规则'); await idle(s, () => s.notes.some((text) => /制表符/.test(text))); got.note = s.notes.join('\n'); } await coder(() => p.hub)(s); } });
	assert.deepEqual(p.engine.kit.ruleFiles(), ['AGENTS.md']); p.engine.start(); await p.until(() => got.note !== undefined);
	assert.match(got.note, /### 规矩\.md\n缩进用制表符/); assert.match(got.note, /### AGENTS\.md\nDeleted\. It no longer applies\./); assert.deepEqual(p.engine.kit.ruleFiles(), ['AGENTS.md', '规矩.md'], '空的不算，不会把记下的冲掉');
	await p.engine.stop(); const before = p.trace.length; p.hub = null; put(p.root, { 'docs/规矩.md': '文档用中文写\n' }); git(p.root, 'add', '-A'); git(p.root, 'commit', '-qm', '停机时又改了');
	await p.reopen(); await p.until(() => p.notices('delivered').length === 1); assert.deepEqual(p.engine.kit.ruleFiles(), ['AGENTS.md', '规矩.md'], '重启后还记得');
	const told = p.trace.slice(before).filter((row) => row.role === 'pmo' && /# The project rules have changed/.test(row.brief)); assert.match(told[0]?.brief ?? '', /- 规矩\.md[\s\S]*- docs\/规矩\.md/); assert.equal(told.length, 1, '看过一次就不再提');
});

test('工程师在同一条任务里又提一条差不多的：提醒他自己刚提过，改了几个字也认得出', async (t) => {
	const got = {}, text = '日期统一用 formatDate(date, pattern) 输出，放在 src/date.mjs，别处不要自己拼。';
	const p = await still(t, { leaves: [leaf('a')], agent: async (s) => { const add = (words, more = {}) => s.call('record_agreement', { kind: 'convention', text: words, why: '统一', ...more }); got.first = await add(text); got.near = await add('日期统一用 formatDate(date, pattern) 输出，放在 src/date.mjs。'); got.other = await add('配置只从 src/config.mjs 读取，不直接读环境变量。'); got.replace = await add('日期统一用 formatDate(date) 输出，放在 src/date.mjs，别处不要自己拼。', { replaces: 1 }); await coder(() => p.hub)(s); } });
	p.engine.start(); await p.until(() => got.replace !== undefined); assert.match(got.first, /^Recorded as agreement 1\./); assert.match(got.near, /^Not recorded yet[\s\S]*- agreement 1 \([\d:. -]+\): 日期统一用/); assert.match(got.other, /^Recorded as agreement 2\./); assert.match(got.replace, /^Recorded as agreement 3\./, '说明了要取代哪一条，就不算重复');
});

test('守则文件暂时读不了：先用默认的顶着，绝不能当成被删掉，用默认内容盖掉人类写的', { skip: process.platform === 'win32' || process.getuid?.() === 0 }, async (t) => {
	const p = await still(t), { team } = p.engine.kit; writeFileSync(at(p), '人类写的'); chmodSync(at(p), 0o000); assert.equal(team.text, STANDARD.trim()); team.ensure(); chmodSync(at(p), 0o644); assert.equal(team.text, '人类写的');
	assert.equal(p.logs.filter((row) => row.ev === 'core.team.fail').length, 1, '每一步都会来看，同样的错只记一次');
});

test('QA 说规则互相矛盾，哪怕同时写了通过，也不能合并', async (t) => {
	const p = await still(t, { leaves: [leaf('a')], qa: async (s) => { await s.call('verdict', { pass: true, conflict: '共识 1 和共识 2 对不上' }); }, pmo: async () => '好的' });
	p.engine.start(); await p.until(() => p.st('a') === 'blocked'); assert.equal(p.main('src/i1.mjs'), null); assert.match(p.hub.talk(1).at(-1).body, /The rules contradict each other, so this cannot be judged: 共识 1 和共识 2 对不上/);
});

test('PMO 的提示词写明：开工前先把 AGENTS.md 要求的检查登记成命令，自相矛盾的先选定；工程师和 QA 的提示词各写明自己怎么上报', async (t) => {
	const p = await project({ leaves: [leaf('a')] }); t.after(() => p.close()); await p.until(() => p.notices('delivered').length === 1); const of = (role) => p.trace.find((row) => row.role === role).system;
	assert.match(of('pmo'), /Checks it wants before every commit \(lint, for example\) go into the commands too/); assert.match(of('pmo'), /Settle contradictions before work starts[\s\S]*ask_human/); assert.match(of('pmo'), /use recheck: QA reviews the same result again under the new rule/);
	assert.match(of('agent'), /the rules or the requirements contradict each other, or a command or a file your work is checked with is itself wrong\), use give_up and say why/); assert.match(of('qa'), /Fill in conflict and leave the decision to the PMO\. Do not send the work back for that/); assert.match(of('qa'), /Does anything break the rules about code in AGENTS\.md\?/);
});
