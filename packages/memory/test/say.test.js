/** 结果怎么说：给几行、每份给几处、一处给多长，刚好到边上的、多出一个的，都要数得对。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { contents, found, mentions, within } from '../lib/say.js';

const many = (n, one) => Array.from({ length: n }, (_, at) => one(at + 1));
/** 找到的一份：编号、几处原文。 */
const row = (id, texts, more = {}) => ({ id, title: `标题 ${id}`, flag: null, lead: null, parts: texts.map((text, n) => ({ id, at: `第 ${n + 1} 处`, line: null, text, also: [] })), ...more });
const say = (rows, more = {}) => found('词', ['词'], { named: [], rows, places: rows.reduce((sum, one) => sum + one.parts.length, 0), records: rows.length, close: [], lost: [], ...more }), lines = (text) => text.split('\n').filter((one) => one.startsWith('- '));
const HOW = 'Give the id to read the original, or both id and find to see every place in one record';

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
	const lead = { at: '正事', text: '这份说的是别的' }, one = (text, more = {}, part = {}) => lines(say([{ ...row('a 1', [text], { lead, ...more }), parts: [{ id: 'a 1', at: '一', line: null, text, also: [], ...part }] }]))[0];
	assert.equal(one('短'), '- a 1 | 一: 短 — 正事: 这份说的是别的'); assert.equal(one('短', { lead: { at: '', text: '没有抬头' } }), '- a 1 | 一: 短 — 没有抬头'); assert.equal(one('短', { lead: null }), '- a 1 | 一: 短'); assert.equal(one('短', { lead: { at: '一', text: '短' } }), '- a 1 | 一: 短', '它自己就是正文'); assert.equal(one('短', {}, { id: 'a 7', at: 'a 7, 某人' }), '- a 7 | 某人: 短', '编号只写一遍');
	assert.equal(one('长'.repeat(79)), `- a 1 | 一: ${'长'.repeat(79)} — 正事: 这份说的是别的`); assert.equal(one('长'.repeat(80)), `- a 1 | 一: ${'长'.repeat(80)}`);
	assert.equal(one('短', { flag: '作废了', lead: null }), '- a 1 | 作废了, 一: 短'); assert.equal(one('短（作废了）', { flag: '作废了', lead: null }), '- a 1 | 一: 短（作废了）'); assert.equal(one('写着 null', { lead: null }, { at: '' }), '- a 1 | 写着 null');
	const also = (n) => one('短', { lead: null }, { also: many(n, (k) => `b ${k}`) }); assert.equal(also(1), '- a 1 | 一: 短 (the same is in b 1)'); assert.equal(also(5), '- a 1 | 一: 短 (the same is in b 1, b 2, b 3, b 4, b 5)'); assert.equal(also(6), '- a 1 | 一: 短 (the same is in b 1, b 2, b 3, b 4, b 5 and 1 more)');
});

test('点了名的、按词找到的、意思相近的、一样都没有的，各是一段；读不了的写在最后', () => {
	const close = many(10, (n) => row(`c${n}`, ['像'])), named = [row('n 1', [], { flag: '还没审', lead: { at: '正事', text: '内容' } }), row('n 2', [])];
	assert.equal(say([row('a', ['词'])], { named }), `Records you named:\n- n 1 | 还没审, 标题 n 1 — 正事: 内容\n- n 2 | 标题 n 2\nFound in 1 place, 1 record, the best match first. ${HOW}:\n- a | 第 1 处: 词`);
	assert.deepEqual(lines(say([row('c2', ['词'])], { close })).map((one) => one.slice(2, 5).trim()), ['c2', 'c1', 'c3', 'c4'], '列过的不再列，只补三份'); assert.match(say([row('a', ['词'])], { close: close.slice(0, 1) }), /\nNot listed above, but close in meaning:\n- c1 \| 第 1 处: 像$/); assert.equal(say([row('a', ['词'])], { close: [row('a', ['词'])] }), say([row('a', ['词'])]), '全都列过了，就没有这一段');
	assert.equal(lines(say([], { close })).length, 8); assert.ok(say([], { close }).startsWith(`Nothing contains these words. This is the closest in meaning. ${HOW}:\n- c1 | `)); assert.ok(say([], { close, named: named.slice(1) }).includes(`\nNothing else contains these words. This is the closest in meaning. ${HOW}:\n`)); assert.equal(say([], { close: [{ ...row('c', ['像']), parts: [{ id: 'c', at: '一', line: null, text: '像', also: ['d'] }] }] }).split('\n')[1], '- c | 一: 像 (the same is in d)');
	assert.equal(say([]), 'Nothing found for “词”. Try other words, or the same in another language. Leave everything empty to see which records there are.'); assert.equal(say([], { named: named.slice(1) }), 'Records you named:\n- n 2 | 标题 n 2\nNothing else found for “词”.');
	const lost = (n) => say([row('a', ['词'])], { lost: many(n, (k) => `s${k}`) }).split('\n').at(-1); assert.equal(lost(1), '(Cannot be read right now, so this may be incomplete: s1.)'); assert.equal(lost(5), '(Cannot be read right now, so this may be incomplete: s1, s2, s3, s4, s5.)'); assert.match(lost(6), / and 1 more\.\)$/); assert.equal(lost(7), '(Cannot be read right now, so this may be incomplete: s1, s2, s3, s4, s5 and 2 more.)');
});

test('还有谁提到：最多写三十个；总目录：每一类最多写二十个标题，读不了的写明原因', () => {
	const rows = (n) => many(n, (k) => row(`r${k}`, ['x'])); assert.equal(mentions([], 0), ''); assert.equal(mentions(rows(2), 2), '\n\nAlso mentioned in: r1, r2.'); assert.equal(mentions(rows(30), 30), `\n\nAlso mentioned in: ${many(30, (k) => `r${k}`).join(', ')}.`); assert.equal(mentions(rows(31), 33), `\n\nAlso mentioned in: ${many(30, (k) => `r${k}`).join(', ')} and 3 more.`);
	const kind = (n, more = {}) => ({ name: 'k', records: many(n, (k) => ({ id: `k ${k}`, title: ` 第\n${k} 份 ` })), ...more }); assert.equal(contents([kind(1), kind(0, { name: 'none' })]), '## k (1)\n- k 1: 第 1 份\n\n## none (0)'); assert.equal(contents([kind(0), kind(0)]), 'There is nothing here yet.'); assert.equal(contents([kind(0), kind(0, { name: 'bad', error: new Error('没有权限') })]), '## k (0)\n\n## bad\nCannot be read right now: 没有权限'); assert.equal(contents([kind(0, { error: '不行' })]), '## k\nCannot be read right now: 不行');
	assert.equal(lines(contents([kind(20)])).length, 20); assert.equal(lines(contents([kind(21)])).at(-1), '- 1 more; the id “k” lists them all'); assert.deepEqual(lines(contents([kind(23)])).slice(19), ['- k 20: 第 20 份', '- 3 more; the id “k” lists them all']);
});

test('只在一份里找：标题也算；没有抬头的用标题；给的是整块原文；最多给二十处', () => {
	const inside = (parts, asked) => within({ id: 'a 1', title: '总标题' }, parts, asked.join(' '), asked); assert.equal(inside([{ at: '一', text: '别的' }], ['总标题']), 'Found in 1 place in a 1:\n\n## Title\n总标题'); assert.equal(inside([{ text: '有词' }], ['词']), 'Found in 1 place in a 1:\n\n## 总标题\n有词'); assert.equal(inside([{ at: '有词的一节', text: '内容' }], ['词']), 'Found in 1 place in a 1:\n\n## 有词的一节\n内容');
	const wide = (n) => inside([{ at: '一', text: `词${'x'.repeat(n - 1)}` }], ['词']).split('\n').at(-1); assert.equal(wide(2000).length, 2000); assert.equal(wide(1900), `词${'x'.repeat(1899)}`);
	const places = (n) => inside(many(n, (k) => ({ at: `第 ${k}`, text: '词' })), ['词']); assert.equal(places(20).match(/^## /gm).length, 20); assert.doesNotMatch(places(20), /not listed/); assert.equal(places(21).match(/^## /gm).length, 20); assert.match(places(21), /^Found in 21 places in a 1:[\s\S]*\n\n1 more place not listed\. Add a word to narrow it down\.$/);
	assert.match(inside([{ at: '一', text: '甲 乙' }, { at: '二', text: '甲' }], ['甲', '乙', '丙']), /^Nothing contains all 3 words in one place\. These contain 2 of them\.\nFound in 1 place in a 1:\n\n## 一\n甲 乙$/); assert.equal(inside([{ at: '一', text: '别的' }], ['没有']), 'Nothing found for “没有” in a 1. Give only the id to read all of it.');
});
