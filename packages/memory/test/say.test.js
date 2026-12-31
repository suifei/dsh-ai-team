/** 结果怎么说：给几行、每份给几处、一处给多长，刚好到边上的、多出一个的，都要数得对。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { contents, found, heading, mentions, whole, within } from '../lib/say.js';
import { NOW, NOW_IS, WROTE, WROTE_IS } from './kit.js';

const many = (n, one) => Array.from({ length: n }, (_, at) => one(at + 1));
/** 找到的一份：编号、几处原文。 */
const OLD = { time: WROTE, dated: true }, row = (id, texts, more = {}) => ({ id, title: `标题 ${id}`, flag: null, ...OLD, lead: null, parts: texts.map((text, n) => ({ id, at: `第 ${n + 1} 处`, line: null, text, ...OLD, also: [] })), ...more });
/** 时间另有一组测试专门看，别的测试里都是同一个时间，去掉它，要看的才显眼。 */
const full = (rows, more = {}) => found('词', ['词'], { named: [], rows, places: rows.reduce((sum, one) => sum + one.parts.length, 0), records: rows.length, latest: null, close: [], lost: [], ...more }, NOW), bare = (text) => text.replaceAll(`${WROTE_IS}, `, ''), say = (...given) => bare(full(...given)), lines = (text) => text.split('\n').filter((one) => one.startsWith('- '));
const HOW = `Each is marked with when it was last changed; it is now ${NOW_IS}. Give the id to read the original, or both id and find to see every place in one record`;

test('最多三十行，每份最多五处：先让每一份都露一处，剩下的空位按先后给第二处、第三处；没给的写明还有多少', () => {
	const places = (rows) => { const got = new Map(); for (const one of lines(say(rows))) { const id = one.slice(2, one.indexOf(' |')); got.set(id, (got.get(id) ?? 0) + 1); } return [...got.values()]; };
	assert.deepEqual(places([row('a', many(7, String)), row('b', ['1']), row('c', ['1', '2'])]), [5, 1, 2]); assert.deepEqual(places(many(28, (n) => row(`r${n}`, ['1', '2', '3']))), [2, 2, ...Array(26).fill(1)]); assert.deepEqual(places([row('x', ['1']), ...many(28, (n) => row(`r${n}`, ['1', '2']))]), [1, 2, ...Array(27).fill(1)], '只有一处的跳过，空位给下一份'); assert.deepEqual(places(many(29, (n) => row(`r${n}`, ['1', '2']))), [2, ...Array(28).fill(1)]);
	assert.equal(lines(say(many(31, (n) => row(`r${n}`, ['1', '2'])))).length, 30); assert.match(say(many(31, (n) => row(`r${n}`, ['1']))), /\n1 more record not listed\. Add a word to narrow it down\.$/); assert.doesNotMatch(say(many(30, (n) => row(`r${n}`, ['1']))), /not listed/);
	const text = lines(say([row('a', many(7, String)), row('b', many(5, String))])); assert.deepEqual(text.map((one) => /more in/.test(one)), [...Array(4).fill(false), true, ...Array(5).fill(false)], '写在最后一处上，正好给完的不写'); assert.equal(text[4], '- a | 第 5 处: 5 (2 more in a)');
});

test('一共没几处就给长一点，多了就短一点', () => {
	const long = `词${'，'.repeat(900)}`, shown = (n) => lines(say(many(n, (k) => row(`r${k}`, [long]))))[0].replace(/^[^:]*: |…$/g, '').length; assert.equal(shown(5), 800); assert.equal(shown(6), 240);
	const near = say([], { close: [row('c', [long])] }); assert.equal(lines(near)[0].replace(/^[^:]*: |…$/g, '').length, 240); assert.equal(say([row('a', ['x'])], { named: [row('n', [], { lead: { at: '', text: long } })] }).split('\n')[1].replace(/^.* — |…$/g, '').length, 240);
});

test('一处怎么写：作不作数写在前面，原文里已经写了的不重复；太短的带上正文；自己有编号的不带；同样的内容还在哪里，最多写五个', () => {
	const lead = { at: '正事', text: '这份说的是别的' }, one = (text, more = {}, part = {}) => lines(say([{ ...row('a 1', [text], { lead, ...more }), parts: [{ id: 'a 1', at: '一', line: null, text, ...OLD, also: [], ...part }] }]))[0];
	assert.equal(one('短'), '- a 1 | 一: 短 — 正事: 这份说的是别的'); assert.equal(one('短', { lead: { at: '', text: '没有抬头' } }), '- a 1 | 一: 短 — 没有抬头'); assert.equal(one('短', { lead: null }), '- a 1 | 一: 短'); assert.equal(one('短', { lead: { at: '一', text: '短' } }), '- a 1 | 一: 短', '它自己就是正文'); assert.equal(one('短', {}, { id: 'a 7', at: 'a 7, 某人' }), '- a 7 | 某人: 短', '编号只写一遍');
	assert.equal(one('长'.repeat(79)), `- a 1 | 一: ${'长'.repeat(79)} — 正事: 这份说的是别的`); assert.equal(one('长'.repeat(80)), `- a 1 | 一: ${'长'.repeat(80)}`);
	assert.equal(one('短', { flag: '作废了', lead: null }), '- a 1 | 作废了, 一: 短'); assert.equal(one('短（作废了）', { flag: '作废了', lead: null }), '- a 1 | 一: 短（作废了）'); assert.equal(one('写着 null', { lead: null }, { at: '' }), `- a 1 | ${WROTE_IS}: 写着 null`);
	const also = (n) => one('短', { lead: null }, { also: many(n, (k) => ({ id: `b ${k}`, ...OLD })) }); assert.equal(also(1), '- a 1 | 一: 短 (the same is in b 1)'); assert.equal(also(5), '- a 1 | 一: 短 (the same is in b 1, b 2, b 3, b 4, b 5)'); assert.equal(also(6), '- a 1 | 一: 短 (the same is in b 1, b 2, b 3, b 4, b 5 and 1 more)');
});

test('点了名的、按词找到的、意思相近的、一样都没有的，各是一段；读不了的写在最后', () => {
	const close = many(10, (n) => row(`c${n}`, ['像'])), named = [row('n 1', [], { flag: '还没审', lead: { at: '正事', text: '内容' } }), row('n 2', [])];
	assert.equal(say([row('a', ['词'])], { named }), `Records you named:\n- n 1 | 还没审, 标题 n 1 — 正事: 内容\n- n 2 | 标题 n 2\nFound in 1 place, 1 record, the best match first. ${HOW}:\n- a | 第 1 处: 词`);
	assert.deepEqual(lines(say([row('c2', ['词'])], { close })).map((one) => one.slice(2, 5).trim()), ['c2', 'c1', 'c3', 'c4'], '列过的不再列，只补三份'); assert.match(say([row('a', ['词'])], { close: close.slice(0, 1) }), /\nNot listed above, but close in meaning:\n- c1 \| 第 1 处: 像$/); assert.equal(say([row('a', ['词'])], { close: [row('a', ['词'])] }), say([row('a', ['词'])]), '全都列过了，就没有这一段');
	assert.equal(lines(say([], { close })).length, 8); assert.ok(say([], { close }).startsWith(`Nothing contains these words. This is the closest in meaning. ${HOW}:\n- c1 | `)); assert.ok(say([], { close, named: named.slice(1) }).includes(`\nNothing else contains these words. This is the closest in meaning. ${HOW}:\n`)); assert.equal(say([], { close: [{ ...row('c', ['像']), parts: [{ id: 'c', at: '一', line: null, text: '像', ...OLD, also: [{ id: 'd', ...OLD }] }] }] }).split('\n')[1], '- c | 一: 像 (the same is in d)');
	assert.equal(say([]), 'Nothing found for “词”. Try other words, or the same in another language. Leave everything empty to see which records there are.'); assert.equal(say([], { named: named.slice(1) }), 'Records you named:\n- n 2 | 标题 n 2\nNothing else found for “词”.');
	const lost = (n) => say([row('a', ['词'])], { lost: many(n, (k) => `s${k}`) }).split('\n').at(-1); assert.equal(lost(1), '(Cannot be read right now, so this may be incomplete: s1.)'); assert.equal(lost(5), '(Cannot be read right now, so this may be incomplete: s1, s2, s3, s4, s5.)'); assert.match(lost(6), / and 1 more\.\)$/); assert.equal(lost(7), '(Cannot be read right now, so this may be incomplete: s1, s2, s3, s4, s5 and 2 more.)');
});

test('还有谁提到：最多写三十个；总目录：每一类最多写二十个标题，读不了的写明原因', () => {
	const rows = (n) => many(n, (k) => row(`r${k}`, ['x'])); assert.equal(mentions([], 0), ''); const names = (n) => many(n, (k) => `r${k} (${WROTE_IS})`).join(', '); assert.equal(mentions(rows(2), 2), `\n\nAlso mentioned in: ${names(2)}.`); assert.equal(mentions(rows(30), 30), `\n\nAlso mentioned in: ${names(30)}.`); assert.equal(mentions(rows(31), 33), `\n\nAlso mentioned in: ${names(30)} and 3 more.`);
	const kind = (n, more = {}) => ({ name: 'k', records: many(n, (k) => ({ id: `k ${k}`, title: ` 第\n${k} 份 ` })), when: many(n, () => null), ...more }), all = (...kinds) => contents(kinds, NOW), now = `It is now ${NOW_IS}.\n\n`; assert.equal(all(kind(1), kind(0, { name: 'none' })), `${now}## k (1)\n- k 1 | 第 1 份\n\n## none (0)`); assert.equal(all(kind(0), kind(0)), 'There is nothing here yet.'); assert.equal(all(kind(0), kind(0, { name: 'bad', error: new Error('没有权限') })), `${now}## k (0)\n\n## bad\nCannot be read right now: 没有权限`); assert.equal(all(kind(0, { error: '不行' })), `${now}## k\nCannot be read right now: 不行`);
	assert.equal(lines(all(kind(20))).length, 20); assert.equal(lines(all(kind(21))).at(-1), '- 1 more; the id “k” lists them all'); assert.deepEqual(lines(all(kind(23))).slice(19), ['- k 20 | 第 20 份', '- 3 more; the id “k” lists them all']);
});

test('只在一份里找：标题也算；没有抬头的用标题；给的是整块原文；最多给二十处', () => {
	const inside = (parts, asked) => within({ id: 'a 1', title: '总标题' }, parts, asked.join(' '), asked, null, NOW), head = `Found in 1 place in a 1 (it is now ${NOW_IS}):\n\n`; assert.equal(inside([{ at: '一', text: '别的' }], ['总标题']), `${head}## Title\n总标题`); assert.equal(inside([{ text: '有词' }], ['词']), `${head}## 总标题\n有词`); assert.equal(inside([{ at: '有词的一节', text: '内容' }], ['词']), `${head}## 有词的一节\n内容`);
	const wide = (n) => inside([{ at: '一', text: `词${'x'.repeat(n - 1)}` }], ['词']).split('\n').at(-1); assert.equal(wide(2000).length, 2000); assert.equal(wide(1900), `词${'x'.repeat(1899)}`);
	const places = (n) => inside(many(n, (k) => ({ at: `第 ${k}`, text: '词' })), ['词']); assert.equal(places(20).match(/^## /gm).length, 20); assert.doesNotMatch(places(20), /not listed/); assert.equal(places(21).match(/^## /gm).length, 20); assert.match(places(21), /^Found in 21 places in a 1 \([^)]*\):[\s\S]*\n\n1 more place not listed\. Add a word to narrow it down\.$/);
	assert.match(inside([{ at: '一', text: '甲 乙' }, { at: '二', text: '甲' }], ['甲', '乙', '丙']), /^Nothing contains all 3 words in one place\. These contain 2 of them\.\nFound in 1 place in a 1 \([^)]*\):\n\n## 一\n甲 乙$/); assert.equal(inside([{ at: '一', text: '别的' }], ['没有']), 'Nothing found for “没有” in a 1. Give only the id to read all of it.');
});

test('时间：每一处都写；来源没写的，写明只是什么时候收录的，并且在前面解释一句；同样的内容在别处更晚的，写明最晚是哪一次', () => {
	const seen = { time: NOW, dated: false }, late = { time: WROTE + 1, dated: true }, one = (part, also = []) => ({ ...row('a', ['词']), parts: [{ id: 'a', at: '一', line: null, text: '词', ...part, also }] }), first = (...given) => lines(full([one(...given)]))[0], LATE = '2026-12-30 09:08:07.061', WHY = '“known since” is only when it was first seen here, so it may be older.';
	assert.equal(first(OLD), `- a | ${WROTE_IS}, 一: 词`); assert.equal(first(seen), `- a | known since ${NOW_IS}, 一: 词`); assert.ok(!full([one(OLD)]).includes(WHY)); for (const text of [full([one(seen)]), full([one(OLD)], { named: [row('n', [], seen)] }), full([], { close: [one(seen)] })]) assert.ok(text.includes(`; it is now ${NOW_IS}. ${WHY} Give the id`), text);
	const other = (id, when) => ({ id, ...when }); assert.equal(first(OLD, [other('b', OLD), other('c', late)]), `- a | ${WROTE_IS}, 一: 词 (the same is in b, c, last on ${LATE})`); assert.equal(first(late, [other('b', OLD), other('c', late)]), `- a | ${LATE}, 一: 词 (the same is in b, c)`, '不比它晚的不用说'); assert.equal(first(OLD, [other('b', seen)]), `- a | ${WROTE_IS}, 一: 词 (the same is in b)`, '收录的时间说明不了谁先谁后');
	assert.equal(first(OLD, many(7, (n) => other(`b${n}`, n === 7 ? late : OLD))), `- a | ${WROTE_IS}, 一: 词 (the same is in b1, b2, b3, b4, b5 and 2 more, last on ${LATE})`, '最晚的那一处没列出来，时间也要说');
});

test('没列出来的里面，有比列出来的都新的，写明是哪一处：不然会把看得到的当成最新的', () => {
	const at = (n, dated = true) => ({ time: WROTE + n, dated }), chat = (times) => ({ ...row('chat', []), parts: times.map((one, n) => ({ id: `chat ${n + 1}`, at: '某人', line: null, text: '词', ...one, also: [] })) }), tail = (rows) => / \((\d more in [^)]*)\)$/.exec(lines(full(rows)).at(-1))?.[1];
	assert.equal(tail([chat([5, 1, 2, 3, 4, 9, 7].map((n) => at(n)))]), '2 more in chat, the latest of them chat 6, 2026-12-30 09:08:07.069'); assert.equal(tail([chat([9, 1, 2, 3, 4, 5, 7].map((n) => at(n)))]), '2 more in chat', '最新的已经列出来了'); assert.equal(tail([chat([9, 1, 2, 3, 4, 9].map((n) => at(n)))]), '1 more in chat', '一样新'); assert.equal(tail([chat([...[1, 1, 1, 1, 1].map((n) => at(n)), at(9, false)])]), '1 more in chat', '不知道是什么时候的，不能说它最新'); assert.equal(tail([chat([...[1, 1, 1, 1, 1].map((n) => at(n, false)), at(1)])]), '1 more in chat, the latest of them chat 6, 2026-12-30 09:08:07.061', '列出来的都不知道是什么时候的');
	const more = (latest) => full(many(30, (n) => row(`r${n}`, ['词'])), { records: 33, latest }).split('\n').at(-1); assert.equal(more({ id: 'z 1', ...at(8) }), '3 more records not listed, the latest of them z 1, 2026-12-30 09:08:07.068. Add a word to narrow it down.'); for (const none of [null, { id: 'z 1', ...at(0) }, { id: 'z 1', ...at(-5) }]) assert.equal(more(none), '3 more records not listed. Add a word to narrow it down.');
});

test('整份、只在一份里找：抬头写明作不作数、什么时候的；各段自己的时间写在各段上；列不完的，留最近的二十处', () => {
	const record = { id: 'a 1', title: '标题', flag: '作废了' }; assert.equal(heading(record, { time: WROTE, dated: true }, NOW), `# 标题\n(作废了)\nLast changed ${WROTE_IS}. It is now ${NOW_IS}.`); assert.equal(heading({ title: '标题（作废了）', flag: '作废了' }, null, NOW), `# 标题（作废了）\nIt is now ${NOW_IS}.`); assert.equal(heading({ title: '标题' }, { time: WROTE, dated: false }, NOW), `# 标题\nKnown since ${WROTE_IS}, but it may be older. It is now ${NOW_IS}.`);
	assert.equal(whole([{ at: '一', text: '甲', time: WROTE }, { text: '乙', time: new Date(WROTE) }, { at: '三', text: '丙', time: '昨天' }, { text: '丁' }]), `## 一, ${WROTE_IS}\n甲\n\n## ${WROTE_IS}\n乙\n\n## 三\n丙\n\n丁`);
	const inside = (parts, when = null) => within(record, parts, '词', ['词'], when, NOW); assert.match(inside([{ at: '一', text: '词' }], { time: WROTE, dated: true }), new RegExp(`^Found in 1 place in a 1 \\(作废了, last changed ${WROTE_IS}, it is now ${NOW_IS}\\):\n\n## 一\n词$`)); assert.match(inside([{ at: '一', text: '词', time: WROTE }], { time: WROTE, dated: false }), new RegExp(`^Found in 1 place in a 1 \\(作废了, known since ${WROTE_IS}, it is now ${NOW_IS}\\):\n\n## 一, ${WROTE_IS}\n词$`));
	const steps = (n, time) => inside(many(n, (k) => ({ at: `第 ${k} 步`, text: '词', time }))), heads = (text) => [...text.matchAll(/^## 第 (\d+) 步/gm)].map((one) => Number(one[1])); assert.deepEqual(heads(steps(23, WROTE)), many(20, (k) => k + 3)); assert.match(steps(23, WROTE), /\n\n3 earlier places not listed\. Add a word to narrow it down\.$/); assert.deepEqual(heads(steps(23, undefined)), many(20, (k) => k)); assert.match(steps(23, undefined), /\n\n3 more places not listed\./);
	assert.equal(contents([{ name: 'k', records: [{ id: 'k 1', title: '甲', flag: '作废了' }, { id: 'k 2', title: '乙' }], when: [{ time: WROTE, dated: true }, { time: WROTE, dated: false }] }], NOW), `It is now ${NOW_IS}.\n\n## k (2)\n- k 1 | ${WROTE_IS}, 作废了, 甲\n- k 2 | known since ${WROTE_IS}, 乙`);
});
