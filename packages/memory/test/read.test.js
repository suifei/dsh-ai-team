/** 给模型看的文字：整份、只在一份里找、找遍全部、总目录，每一种都写明从哪来、还有多少没列、接下来怎么看。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { note, notes, NOW_IS, open, WROTE_IS } from './kit.js';

const HOW = `Each is marked with when it was last changed; it is now ${NOW_IS}. Give the id to read the original, or both id and find to see every place in one record`, KNOWN = ' “known since” is only when it was first seen here, so it may be older.', CHANGED = `Last changed ${WROTE_IS}. It is now ${NOW_IS}.`, SEEN = `Known since ${NOW_IS}, but it may be older. It is now ${NOW_IS}.`;

test('看一整条：标题，一段一个小标题，要现取的接在后面；空的段不写；自己有写法的照它的写', async (t) => {
	const parts = [{ at: '正文', text: '第一段' }, { text: '没有小标题' }, { at: '空的', text: '' }, { at: '没有', text: undefined }, null, { at: '抄来的', text: '找的时候不算', quiet: true }], load = async () => [{ at: '现取的', text: '第三段' }];
	const memory = open(t, notes([{ id: 'note 1', title: '标题', parts, load }, { id: 'note 2', title: 'x', parts, load, view: async (loaded) => `自己写的，取到 ${loaded.length} 段` }, { id: 'note 3', title: '只有标题' }]));
	assert.equal(await memory.read({ id: 'note 1' }), `# 标题\n${SEEN}\n\n## 正文\n第一段\n\n没有小标题\n\n## 抄来的\n找的时候不算\n\n## 现取的\n第三段`); assert.equal(await memory.read({ id: 'note 2' }), `# x\n${SEEN}\n\n自己写的，取到 1 段`); assert.equal(await memory.read({ id: 'note 3' }), `# 只有标题\n${SEEN}`); assert.deepEqual(memory.troubles, []);
});

test('只在一条里找：哪几处、第几行；几个词凑不齐就给最接近的，并且说明；一处也没有就直说；太多的写明还有多少', async (t) => {
	const memory = open(t, notes([{ id: 'docs/a.md', title: 'docs/a.md', parts: [{ at: '用法', line: 3, text: '日期用横线\n金额用整数' }, { at: '例子', line: 9, text: '日期：2026-12-31' }, { at: '附录', text: '别的' }] }, { id: 'log', title: 'Log', parts: Array.from({ length: 23 }, (_, n) => ({ at: `第 ${n + 1} 步`, text: `日期 ${n}` })) }, { id: 'long', title: 'Long', parts: [{ at: '很长', text: `${'前言。'.repeat(700)}要找的在这里${'后记。'.repeat(700)}` }] }]));
	const when = `(known since ${NOW_IS}, it is now ${NOW_IS})`; assert.equal(await memory.read({ id: 'docs/a.md', find: '日期' }), `Found in 2 places in docs/a.md ${when}:\n\n## 用法, lines 3–4\n日期用横线\n金额用整数\n\n## 例子, line 9\n日期：2026-12-31`); assert.equal(await memory.read({ id: 'docs/a.md', find: '例子' }), `Found in 1 place in docs/a.md ${when}:\n\n## 例子, line 9\n日期：2026-12-31`, '小标题里的也算');
	assert.equal(await memory.read({ id: 'docs/a.md', find: '金额 没有的词' }), `Nothing contains all 2 words in one place. These contain 1 of them.\nFound in 1 place in docs/a.md ${when}:\n\n## 用法, lines 3–4\n日期用横线\n金额用整数`); assert.equal(await memory.read({ id: 'docs/a.md', find: '没有的词' }), 'Nothing found for “没有的词” in docs/a.md. Give only the id to read all of it.');
	const many = await memory.read({ id: 'log', find: '日期' }); assert.match(many, /^Found in 23 places in log \(/); assert.match(many, /\n\n3 more places not listed\. Add a word to narrow it down\.$/); assert.equal(many.match(/^## /gm).length, 20);
	assert.match(await memory.read({ id: 'long', find: '要找的' }), /^Found in 1 place in long \([^)]*\):\n\n## 很长, part 2 of 3\n[\s\S]*要找的在这里/, '很长的一段，只给含有它的那一块');
});

test('找遍全部：一条一行，写明编号、哪一节、作不作数；同一条里还有几处、还有几条没列，都有数；只有几个字的带上正文', async (t) => {
	const rows = [note(1, '日期用横线'), note(2, '日期用斜杠', { flag: 'replaced by note 1' }), { id: 'note 3', title: '日期', parts: [{ at: 'Text', text: '这一条讲的是怎么把日期写到文件里去，写的时候要注意什么' }] }, { id: 'talk', title: 'Talk', parts: Array.from({ length: 8 }, (_, n) => ({ id: `line ${n}`, at: `line ${n}, human`, text: `日期 第 ${n} 句` })) }], text = await open(t, notes(rows)).read({ find: '日期' });
	assert.ok(text.startsWith(`Found in 12 places, 4 records, the best match first. ${HOW.replace('. Give', `.${KNOWN} Give`)}:\n`), text); assert.ok(text.includes(`\n- note 2 | ${WROTE_IS}, replaced by note 1, Text: 日期用斜杠`)); assert.match(text, /\n- line \d \| known since [\d:. -]+, human: 日期 第 \d 句/, '有自己编号的那一段，给它的编号，小标题里不再重复'); assert.match(text, / \(3 more in talk\)/); assert.match(text, /\n- note 3 \| known since [\d:. -]+, Title: 日期 — Text: 这一条讲的是/, '只命中了标题，看不出讲什么');
	const many = await open(t, notes(Array.from({ length: 45 }, (_, n) => note(n, `日期 ${n}`)))).read({ find: '日期' }); assert.match(many, /^Found in 45 places, 45 records/); assert.match(many, /\n15 more records not listed\. Add a word to narrow it down\.$/); assert.equal(many.match(/^- /gm).length, 30);
	const same = await open(t, notes(Array.from({ length: 9 }, (_, n) => note(n, '一样的日期')))).read({ find: '日期' }); assert.match(same, /^Found in 1 place, 1 record,/); assert.match(same, / \(the same is in note 1, note 2, note 3, note 4, note 5 and 3 more\)$/);
	const wide = (n) => notes(Array.from({ length: n }, (_, at) => note(at, `${'前面的话。'.repeat(200)}日期 ${at}${'后面的话。'.repeat(200)}`))), size = async (n) => Math.max(...(await open(t, wide(n)).read({ find: '日期' })).split('\n').filter((line) => line.startsWith('- ')).map((line) => line.length)); assert.ok(await size(2) > 700, '只有几处时多给一点，省得再打开'); assert.ok(await size(9) < 400);
});

test('点了名的、直接就是一个编号的：先给这一条，再说还有谁提到它', async (t) => {
	const memory = open(t, notes([note(1, '日期用横线'), note(2, '照 note 1 做'), note(3, '也看看 note 1'), note(4, '没有关系')]));
	assert.equal(await memory.read({ find: 'note 1' }), `# Note 1\n${CHANGED}\n\n## Text\n日期用横线\n\nAlso mentioned in: note 2 (${WROTE_IS}), note 3 (${WROTE_IS}).`); assert.equal(await memory.read({ find: 'note 4' }), `# Note 4\n${CHANGED}\n\n## Text\n没有关系`);
	assert.equal(await memory.read({ find: 'note 1 斜杠' }), `Records you named:\n- note 1 | ${WROTE_IS}, Note 1 — Text: 日期用横线\nNothing else found for “note 1 斜杠”.`); assert.equal(await memory.read({ find: 'note 1 做' }), `Records you named:\n- note 1 | ${WROTE_IS}, Note 1 — Text: 日期用横线\nFound in 1 place, 1 record, the best match first. ${HOW}:\n- note 2 | ${WROTE_IS}, Text: 照 note 1 做`);
	assert.equal(await memory.read({ id: '笔记 9' }), `There is no record with the id “笔记 9”. These are the ones there are:\n\n# note\nIt is now ${NOW_IS}.\n\n${[1, 2, 3, 4].map((n) => `- note ${n} | ${WROTE_IS}, Note ${n}`).join('\n')}`, '没有这一号，就列出这一类有哪些，不拿它去搜'); assert.equal(await memory.read({ id: 'X9' }), `There is no record with the id “X9”.\n\n${await memory.read()}`, '看不出是哪一类，也找不到，就给总目录');
	assert.match(await memory.read({ id: 'note 9', find: '横线' }), /^There is no record with the id “note 9”\. Searching for it instead: Found in 1 place, 1 record,[^\n]*\n- note 1 \|/); assert.match(await memory.read({ id: '斜杠 横线' }), /^There is no record with the id “斜杠 横线”\. Searching for it instead: Found in 1 place, 1 record,/);
});

test('都不填给总目录：每一类有几条、最前面的几条；宿主有自己的写法就用它的；什么都没有也直说', async (t) => {
	const many = Array.from({ length: 23 }, (_, n) => note(n + 1, 'x')); assert.equal(await open(t, [notes(many), { name: 'log', records: () => [] }]).read(), `It is now ${NOW_IS}.\n\n## note (23)\n${Array.from({ length: 20 }, (_, n) => `- note ${n + 1} | ${WROTE_IS}, Note ${n + 1}`).join('\n')}\n- 3 more; the id “note” lists them all\n\n## log (0)`);
	assert.equal(await open(t, notes([])).read({}), 'There is nothing here yet.'); assert.equal(await open(t, notes(many), { index: async () => '自己写的目录' }).read({ id: '  ', find: '' }), '自己写的目录');
});

test('太长的：存成文件，写明在哪；没有地方存、存不了，就给开头，告诉它怎么看别的部分', async (t) => {
	const saved = [], text = '很长的内容。'.repeat(100), rows = notes([note(1, text)]), save = (name, all) => { saved.push([name, all]); return `/存的/${name}.md`; };
	const kept = await open(t, rows, { room: 200, save }).read({ id: 'note 1' }); assert.deepEqual(saved, [['memory-note-1', `# Note 1\n${CHANGED}\n\n## Text\n${text}`]]); assert.equal(kept, `${saved[0][1].slice(0, 200)}\n…\n(${saved[0][1].length - 200} more characters. The full text is in /存的/memory-note-1.md)`);
	await open(t, rows, { room: 20, save }).read({ id: '“笔记 1”', find: '内容。 很长的，' }); assert.equal(saved[1][0], 'memory-note-1-内容-很长的'); await open(t, rows, { room: 20, save }).read({ find: `没有的${'长'.repeat(80)}` }); assert.equal(saved[2][0], `memory-没有的${'长'.repeat(50)}`); await open(t, rows, { room: 20, save }).read({ find: '？！' }); assert.equal(saved[3][0], 'memory');
	const hint = /\n…\n\(\d+ more characters\. Give both id and find to see a certain part of it\.\)$/, bare = open(t, rows, { room: 200 }); assert.match(await bare.read({ id: 'note 1' }), hint); assert.deepEqual(bare.troubles, [], '没给存的地方，不是出错');
	const head = `# Note 1\n${CHANGED}\n\n## Text\n`.length, fits = (n) => open(t, notes([note(1, 'x'.repeat(n - head))])).read({ id: 'note 1' }); assert.equal((await fits(30_000)).length, 30_000, '不说就是三万字'); assert.match(await fits(30_001), /x\n…\n\(1 more characters\./);
	const full = open(t, rows, { room: 200, save: () => { throw new Error('磁盘满了'); } }); assert.match(await full.read({ id: 'note 1' }), hint); assert.deepEqual(full.troubles, [['save', '磁盘满了']]);
});

test('点了好几份的名，不当成只要其中一份；点了名的也写明作不作数；取不到的原因，不管是什么样的错都说得出来', async (t) => {
	const memory = open(t, notes([note(1, '一', { flag: '作废了' }), note(2, '二')])); assert.equal(await memory.read({ find: 'note 1 note 2' }), `Records you named:\n- note 1 | ${WROTE_IS}, 作废了, Note 1 — Text: 一\n- note 2 | ${WROTE_IS}, Note 2 — Text: 二\nNothing else found for “note 1 note 2”.`); assert.equal((await memory.search('note 1 x')).named[0].flag, '作废了');
	const bad = open(t, { name: 'log', records: () => [{ id: 'log 1', title: 'L', load: () => { throw '就一句话'; } }] }); assert.equal(await bad.read({ id: 'log 1' }), `# L\n${SEEN}\n\nThe rest cannot be read: 就一句话`);
});

test('给界面用的：不说就最多四十份，一共有多少照实数', async (t) => { const { rows, records, places } = await open(t, notes(Array.from({ length: 50 }, (_, n) => note(n, `日期 ${n}`)))).search('日期'); assert.deepEqual([rows.length, records, places], [40, 50, 50]); });
