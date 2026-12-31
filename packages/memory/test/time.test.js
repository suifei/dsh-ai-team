/** 查出来的每一条都写明是什么时候的，好判断哪一条最新。来源写了时间就用它的；没写的，用第一次收进索引的时间，并且写明这只说明“至少从那时起就有了”。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { age, clock, moment, newest, stamp } from '../lib/time.js';
import { folder, found, gate, note, notes, NOW, NOW_IS, open, WROTE, WROTE_IS } from './kit.js';

const at = (...parts) => new Date(...parts).getTime(), T = (n) => WROTE + n * 1000;

test('写法是 yyyy-MM-dd HH:mm:ss.sss，按字面比就是先后：跨了年、同一秒里都不会反', () => {
	assert.equal(clock(at(2026, 0, 2, 3, 4, 5, 6)), '2026-01-02 03:04:05.006'); assert.equal(clock(at(2026, 11, 31, 23, 59, 59, 999)), '2026-12-31 23:59:59.999'); assert.equal(clock(new Date(at(2026, 5, 1)).setFullYear(987)), '0987-06-01 00:00:00.000');
	const rows = [at(2026, 11, 31, 23, 59, 59, 999), at(2027, 0, 1), at(2027, 0, 1, 0, 0, 0, 1), at(2027, 0, 1, 10), at(2027, 9, 1), at(2027, 10, 2)]; assert.deepEqual(rows.map(clock).sort(), rows.map(clock)); assert.match(clock(Date.now()), /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}$/);
	assert.deepEqual([stamp({ time: WROTE, dated: true }), stamp({ time: WROTE, dated: false }), stamp(null), stamp(undefined), stamp({ time: null, dated: false })], [WROTE_IS, `known since ${WROTE_IS}`, '', '', '']);
});

test('来源写的时间：数字、Date、带小数的文件时间都认；没写、不是时间的算没有，不会写出 NaN', () => {
	assert.equal(moment(WROTE), WROTE); assert.equal(moment(new Date(WROTE)), WROTE); assert.equal(moment(WROTE + 0.4), WROTE); assert.equal(moment(0), 0); assert.equal(moment(-1), -1); assert.equal(moment(8.64e15), 8.64e15); for (const bad of [undefined, null, NaN, Infinity, -Infinity, '昨天', 'x', {}, new Date('x'), 8.64e15 + 1]) assert.equal(moment(bad), null, String(bad));
	assert.deepEqual(age(5, 9), { time: 5, dated: true }); assert.deepEqual(age(0, 9), { time: 0, dated: true }); assert.deepEqual(age(null, 9), { time: 9, dated: false }); assert.deepEqual([newest([{ time: 2 }, { time: 7, n: 1 }, { time: 7, n: 2 }, { time: 1 }]), newest([])], [{ time: 7, n: 1 }, null]);
});

test('一段自己写了时间的用自己的，没写的用整条的，都没写的用收录的；整条的没写，看各段里最新的', async (t) => {
	const memory = open(t, notes([note(1, '日期 甲', { time: T(1) }), note(2, '', { time: T(1), parts: [{ at: '一', text: '日期 乙', time: T(5) }, { at: '二', text: '日期 乙，另一段' }] }), note(3, '', { time: undefined, parts: [{ at: '一', text: '日期 丙', time: T(3) }, { at: '二', text: '别的', time: T(8) }, { at: '三', text: '日期 丙，没有时间的' }, null] }), note(4, '日期 丁', { time: undefined }), note(5, '', { time: '乱写的', parts: undefined, title: '日期 戊' })])), { rows } = await memory.search('日期');
	const seen = Object.fromEntries(rows.map((row) => [row.id, [[row.time, row.dated], ...row.parts.map((part) => [part.time, part.dated])]])); assert.deepEqual(seen, { 'note 1': [[T(1), true], [T(1), true]], 'note 2': [[T(1), true], [T(5), true], [T(1), true]], 'note 3': [[T(8), true], [T(3), true], [NOW, false]], 'note 4': [[NOW, false], [NOW, false]], 'note 5': [[NOW, false], [NOW, false]] });
	assert.deepEqual((await memory.search('note 3 日期')).named.map((row) => [row.time, row.dated]), [[T(8), true]]); assert.deepEqual((await memory.search('note 4 日期')).named.map((row) => [row.time, row.dated]), [[NOW, false]]);
	const text = await memory.read({ find: '日期' }); for (const line of text.split('\n').slice(1)) assert.match(line, /^- note \d \| (?:known since )?\d{4}-\d\d-\d\d \d\d:\d\d:\d\d\.\d{3}[,:] /, '每一行都有时间');
});

test('现取的内容、分成几块的长内容，时间也跟着；带小数的文件时间存得进去', async (t) => {
	const memory = open(t, { name: 'log', records: () => [{ id: 'log 1', title: 'L', time: T(9) + 0.123, load: () => [{ at: '第一步', text: '日期', time: T(2) + 0.7 }, { at: '很长', text: `${'前言。'.repeat(900)}金额`, time: new Date(T(4)) }] }] }); assert.equal((await memory.search('日期')).rows[0].parts[0].time, T(2) + 1); const [row] = (await memory.search('金额')).rows; assert.deepEqual([row.time, row.parts[0].time, row.parts[0].at], [T(9), T(4), '很长, part 2 of 2']); assert.deepEqual(memory.troubles, []);
});

test('收录的时间：第一次收进来是什么时候就是什么时候，再找、关掉再打开都不变；改了的那一段从改了以后算起，没改的不动；索引删掉重建就从头算', async (t) => {
	let clock_ = T(100); const file = join(folder(t), 'm.db'), now = () => clock_, rows = [note(1, '', { time: undefined, parts: [{ at: '一', text: '日期 甲' }, { at: '二', text: '日期 乙' }] })], first = open(t, notes(rows), { file, now }), times = async (memory) => { const { rows: [row] } = await memory.search('日期'); return [row.time, ...row.parts.map((part) => [part.at, part.time]).sort()]; };
	assert.deepEqual(await times(first), [T(100), ['一', T(100)], ['二', T(100)]]); clock_ = T(200); assert.deepEqual(await times(first), [T(100), ['一', T(100)], ['二', T(100)]]); rows[0].parts[1].text = '日期 丙'; assert.deepEqual(await times(first), [T(200), ['一', T(100)], ['二', T(200)]]); await first.close();
	clock_ = T(300); const again = open(t, notes(rows), { file, now }); assert.deepEqual(await times(again), [T(200), ['一', T(100)], ['二', T(200)]]); await again.close(); for (const tail of ['', '-wal', '-shm']) rmSync(`${file}${tail}`, { force: true }); assert.deepEqual(await times(open(t, notes(rows), { file, now })), [T(300), ['一', T(300)], ['二', T(300)]]);
	const late = open(t, notes([note(1, '日期', { time: T(1) })]), { now }); assert.equal((await late.search('日期')).rows[0].time, T(1), '来源写了的，和什么时候收录没有关系');
});

test('只改了时间：整条的不用重抄、重取，结果里马上是新的；一段的也一样看得到', async (t) => {
	let loads = 0; const rows = [{ id: 'log 1', title: 'L', stamp: 'a', time: T(1), load: () => { loads += 1; return [{ text: '日期' }]; } }, note(2, '', { parts: [{ at: '一', text: '金额', time: T(1) }] })], memory = open(t, notes(rows)); assert.equal((await memory.search('日期')).rows[0].time, T(1)); rows[0].time = T(2); assert.equal((await memory.search('日期')).rows[0].parts[0].time, T(2)); assert.equal(loads, 1);
	rows[1].parts[0].time = T(3); assert.equal((await memory.search('金额')).rows[0].parts[0].time, T(3)); rows[1].parts[0].time = undefined; assert.equal((await memory.search('金额')).rows[0].parts[0].time, WROTE);
});

test('同一句话说过几次：同一份里算最近的一次；在别的地方更晚说过的，写明最晚是什么时候', async (t) => {
	const line = (n, text) => ({ id: `chat ${n}`, at: `chat ${n}, 人类`, text, time: T(n) }), chat = { name: 'chat', records: () => [{ id: 'all', title: '对话', parts: [line(1, '日期用横线'), line(2, '日期用斜杠'), line(3, '日期用横线')] }] }, memory = open(t, [chat, notes([note(1, '日期用横线', { time: T(0) })])]), { rows } = await memory.search('横线');
	assert.deepEqual(rows.find((row) => row.id === 'all').parts.map(({ id, time, also }) => [id, time, also]), [['chat 3', T(3), [{ id: 'chat 1', time: T(1), dated: true }]]], '说过横线，又说斜杠，又说回横线：给最后一次'); const text = await open(t, [notes([note(1, '日期用横线', { time: T(0), parts: [{ at: '人类', text: '日期用横线' }] })]), { name: 'chat', records: () => [{ id: 'all', title: '对话', parts: [{ ...line(3, '日期用横线'), at: '人类' }] }] }]).read({ find: '横线' }); assert.match(text, new RegExp(`\\n- note 1 \\| ${WROTE_IS}, 人类: 日期用横线 \\(the same is in chat 3, last on ${clock(T(3))}\\)$`));
});

test('分数一样的，新的在前；没列出来的那些里最新的一处，单独说出来', async (t) => {
	const memory = open(t, notes([{ id: 'all', title: '对话', parts: Array.from({ length: 4 }, (_, n) => ({ id: `chat ${n + 1}`, at: '人类', text: `日期${'一二三四'[n]}`, time: T(n) })) }])); assert.deepEqual((await memory.search('日期')).rows[0].parts.map((part) => part.id), ['chat 4', 'chat 3', 'chat 2', 'chat 1']);
	const many = open(t, notes(Array.from({ length: 9 }, (_, n) => note(n + 1, `日期${'，别的话'.repeat(n)}`, { time: T(n === 6 ? 99 : n) })))), all = await many.search('日期'); assert.equal(all.latest, null, '都列出来了'); const few = await many.search('日期', { most: 3 }); assert.deepEqual([few.rows.length, few.records, few.latest], [3, 9, { id: 'note 7', time: T(99), dated: true }]);
	const unknown = await open(t, notes(Array.from({ length: 3 }, (_, n) => note(n + 1, `日期 ${n}`, { time: undefined })))).search('日期', { most: 1 }); assert.deepEqual([unknown.records, unknown.latest], [3, null], '都不知道是什么时候的，说不出哪个最新');
});

test('打开一条：整条有时间的写在标题下面；各段自己有时间的写在各段上；都没有的写什么时候收录的', async (t) => {
	const memory = open(t, notes([note(1, '甲'), note(2, '', { time: undefined, parts: [{ at: '一', text: '乙', time: T(1) }, { at: '二', text: '丙' }] }), note(3, '丁', { time: undefined, flag: '还没审' }), note(4, '戊', { view: () => '自己的写法' }), note(5, '', { parts: [{ at: '一', text: '己', time: T(5) }] })]));
	assert.equal(await memory.read({ id: 'note 1' }), `# Note 1\nLast changed ${WROTE_IS}. It is now ${NOW_IS}.\n\n## Text\n甲`); assert.equal(await memory.read({ id: 'note 2' }), `# Note 2\nIt is now ${NOW_IS}.\n\n## 一, ${clock(T(1))}\n乙\n\n## 二\n丙`); assert.equal(await memory.read({ id: 'note 4' }), `# Note 4\nLast changed ${WROTE_IS}. It is now ${NOW_IS}.\n\n自己的写法`); assert.equal(await memory.read({ id: 'note 5' }), `# Note 5\nLast changed ${WROTE_IS}. It is now ${NOW_IS}.\n\n## 一, ${clock(T(5))}\n己`);
	assert.equal(await memory.read({ id: 'note 3' }), `# Note 3\n(还没审)\nKnown since ${NOW_IS}, but it may be older. It is now ${NOW_IS}.\n\n## Text\n丁`); assert.match(await memory.read({ id: 'note 3', find: '丁' }), new RegExp(`^Found in 1 place in note 3 \\(还没审, known since ${NOW_IS}, it is now ${NOW_IS}\\):`)); assert.match(await memory.read({ id: 'note 1', find: '甲' }), new RegExp(`^Found in 1 place in note 1 \\(last changed ${WROTE_IS}, it is now ${NOW_IS}\\):`)); assert.equal((await memory.read()).split('\n')[5], `- note 3 | known since ${NOW_IS}, 还没审, Note 3`);
});

test('头一回打开、头一回列出来的，当场收录：以后再看还是那个时间，不是每看一次都变成刚才；临时拼出来的清单不算一条记录', async (t) => {
	const file = join(folder(t), 'm.db'); let day = NOW, loads = 0; const now = () => day, bare = (n, more) => note(n, `内容 ${n}`, { time: undefined, ...more }), log = (id, load) => ({ id: `log ${id}`, title: `L${id}`, load });
	const sources = [notes([bare(1), bare(2), note(3, '有时间的')]), { name: 'plan', records: () => [note(8, 'x', { id: 'plan 1', time: T(2) }), note(9, 'y', { id: 'plan 2', time: undefined })], list: (when) => ({ id: 'plans', title: '全部计划', parts: [{ text: ['plan 1', 'plan 2', '没有这一条'].map((id) => `${id}（${when(id)}）`).join('\n') }] }) }, { name: 'log', records: () => [log(1, async () => { loads += 1; return [{ text: '取来的' }]; }), log(2, async () => { loads += 1; throw new Error('读不了'); })] }], memory = open(t, sources, { file, now });
	assert.match(await memory.read({ id: 'note 1' }), new RegExp(`\nKnown since ${NOW_IS}, but`)); assert.equal(await memory.read({ id: 'plan' }), `# 全部计划\nIt is now ${NOW_IS}.\n\nplan 1（${clock(T(2))}）\nplan 2（known since ${NOW_IS}）\n没有这一条（）`);
	assert.match(await memory.read({ id: 'log 1' }), new RegExp(`^# L1\nKnown since ${NOW_IS}, but[^\n]*\n\n取来的$`)); assert.match(await memory.read({ id: 'log 2' }), new RegExp(`^# L2\nKnown since ${NOW_IS}, but[^\n]*\n\nThe rest cannot be read: 读不了$`)); assert.equal(loads, 2, '打开的时候已经取过，收录不再取一遍');
	day += 60_000; assert.match(await memory.read({ id: 'note 1' }), new RegExp(`\nKnown since ${NOW_IS}, but it may be older. It is now ${clock(day)}\\.`)); assert.match(await memory.read({ id: '笔记' }), new RegExp(`\n- note 1 \\| known since ${NOW_IS}, Note 1\n- note 2 \\| known since ${clock(day)}, Note 2\n- note 3 \\| ${WROTE_IS}, Note 3$`), '第二条是现在列清单才头一回看到的');
	const look = (sql) => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare(sql).all().map((row) => Object.values(row)[0]); } finally { db.close(); } }; assert.deepEqual(look('select place from records order by place').map((place) => place.replace('\n', ' ')), ['log log 1', 'log log 2', 'note note 1', 'note note 2', 'plan plan 2'], '有自己时间的，等到找的时候再抄');
	day += 60_000; await memory.sync(); await memory.close(); const again = open(t, sources, { file, now }); assert.match(await again.read({ id: 'plan 2' }), new RegExp(`\nKnown since ${NOW_IS}, but`), '关掉再打开，也还是那个时间'); assert.match(await again.read(), new RegExp(`^It is now ${clock(day)}\\.\n\n## note \\(3\\)\n- note 1 \\| known since ${NOW_IS}, `));
});

test('查重也写明是什么时候的：一段自己的、整条的、收录的', async (t) => {
	const rule = (n, more, part) => ({ id: `rule ${n}`, title: `规矩 ${n}`, parts: [{ at: 'Text', text: '日期一律写成横线的样子', rule: true, ...part }], ...more }), rows = await open(t, notes([rule(1, { time: T(1) }, { time: T(4) }), rule(2, { time: T(2) }), rule(3)])).similar('日期一律写成横线的样子'); assert.deepEqual(rows.map((row) => [row.id, row.time, row.dated]).sort(), [['rule 1', T(4), true], ['rule 2', T(2), true], ['rule 3', NOW, false]]);
});

test('正在算向量的那段删掉了，编号又给了新的一段：不能把旧的向量记到新的头上', async (t) => {
	const file = join(folder(t), 'm.db'), door = gate(), rows = [note(1, '旧的一段')]; let asked = 0; const memory = open(t, notes(rows), { file, vectors: { embed: async (texts, { query }) => { if (query) return texts.map(() => [1, 0]); asked += 1; if (asked === 1) { await door.wait; return texts.map(() => [1, 0]); } return texts.map(() => [0, 1]); } } });
	const first = memory.sync(), look = (sql) => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare(sql).all().map((row) => ({ ...row })); } finally { db.close(); } }; while (asked === 0) await new Promise((resolve) => { setImmediate(resolve); }); const before = look('select n, text from texts order by n'); rows.length = 0; await found(memory, 'x'); rows.push(note(2, '新的一段')); await found(memory, 'x');
	const after = look('select n, text from texts order by n'); assert.deepEqual(after.map((row) => row.n), before.map((row) => row.n), '编号真的重新用了，这个测试才有意义'); door.open(); await first; await memory.sync(); const { close } = await memory.search('随便'); assert.deepEqual(close.map((row) => row.id), ['note 2']); const vectors = look('select t.text, v.vector from vectors v join texts t on t.n=v.text order by t.n'); assert.equal(vectors.length, 2); for (const row of vectors) assert.deepEqual([...new Float32Array(new Uint8Array(row.vector).buffer)], [0, 1], `${row.text}：用的是它自己的`); assert.equal(look('select count(*) n from vectors')[0].n, 2);
});
