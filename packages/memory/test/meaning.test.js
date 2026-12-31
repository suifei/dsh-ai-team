/** 按意思找：宿主给一个“文字 → 向量”的函数，就多一种找法。没有它、它坏了、它很慢，按字面找的那一半都照常。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { after, folder, found, gate, note, notes, open } from './kit.js';

/** 假的向量服务：每一维是一件事，几种说法都算它。真的模型当然没有这么准，这里只验证库怎么用它。 */
const SENSE = [['金额', '价钱', '费用', '多少钱', 'cost', 'price'], ['日期', '时间', '哪天', 'date', 'day'], ['删除', '去掉', 'remove', 'delete'], ['排序', '先后', 'order', 'sort']];
const sense = (text) => [...SENSE.map((words) => words.filter((word) => text.includes(word)).length), 0.05];
function service() { const asked = [], one = async (texts, { query }) => { asked.push({ texts, query }); return texts.map(sense); }; return Object.defineProperty(Object.assign(one, { asked }), 'texts', { get: () => asked.filter((row) => !row.query).flatMap((row) => row.texts) }); }
const ROWS = [note(1, '费用一律存成整数'), note(2, '列表按时间倒着排'), note(3, '不能去掉已经归档的'), note(4, '和谁都没有关系的一条')];

const nearest = async (memory, find) => (await memory.search(find)).close[0]?.id;

test('字面上一个词都对不上，意思相近的也找得到，并且说明白；有字面上对得上的，先后只看字面，意思相近的另外列几份，不重复', async (t) => {
	const embed = service(), memory = open(t, notes(ROWS), { vectors: { embed } }); await memory.sync(); const { rows, places, records, close } = await memory.search('价钱'); assert.deepEqual([rows, places, records], [[], 0, 0], '数的是含有这个词的'); assert.equal(close[0].id, 'note 1'); assert.equal(close[0].parts[0].text, '费用一律存成整数');
	assert.match(await memory.read({ find: '价钱' }), /^Nothing contains these words\. This is the closest in meaning\. Each is marked with[^\n]*\n- note 1 \| [\d:. -]+, Text: 费用一律存成整数\n/); assert.equal(await open(t, notes(ROWS)).read({ find: '价钱' }), 'Nothing found for “价钱”. Try other words, or the same in another language. Leave everything empty to see which records there are.', '没有向量就找不到');
	assert.match(await memory.read({ id: '价钱' }), /^There is no record with the id “价钱”\. Searching for it instead: Nothing contains these words\./); assert.match(await memory.read({ find: 'note 4 价钱' }), /^Records you named:\n- note 4 \|[^\n]*\nNothing else contains these words\. This is the closest in meaning\.[^\n]*\n- note 1 \|/);
	const many = [note(1, '费用一律存成整数'), note(2, '价钱写在合同里，签字以后才算'), note(3, '价钱，价钱，说的其实是排序，按先后，order，sort'), ...Array.from({ length: 8 }, (_, n) => note(n + 4, `费用 ${n}`))], plain = open(t, notes(many)), more = open(t, notes(many), { vectors: { embed } }); await more.sync();
	assert.deepEqual((await more.search('价钱')).rows, (await plain.search('价钱')).rows, '先后只看字面，有没有向量都一样'); const text = await more.read({ find: '价钱' }), [words, meaning] = text.split('\nNot listed above, but close in meaning:\n'); assert.equal(words, await plain.read({ find: '价钱' })); assert.equal(meaning.split('\n').length, 3, '只补几份'); assert.doesNotMatch(meaning, /note [23] /, '上面列过的不再列');
	assert.equal(embed.asked.at(-1).query, true); assert.deepEqual(embed.asked.at(-1).texts, ['价钱'], '问的是要找的那句话');
});

test('只算一次：没变的不再算，变了的才算；写了 exact 和 quiet 的从来不算；关掉再打开也不用重算；换了模型全部重算', async (t) => {
	const file = join(folder(t), 'm.db'), embed = service(), rows = [note(1, '日期'), { id: 'note 2', title: 'Note 2', parts: [{ at: 'said', text: '流水账', exact: true }, { at: '抄来的', text: '不找的', quiet: true }] }], first = open(t, notes(rows), { file, vectors: { embed, model: 'a' } });
	await first.sync(); assert.deepEqual(embed.texts.sort(), ['Note 1', 'Note 2', '日期']); await first.sync(); await found(first, '日期'); assert.equal(embed.texts.length, 3); rows[0] = note(1, '时间'); await first.sync(); assert.deepEqual(embed.texts.slice(3), ['时间']); await first.close();
	const again = open(t, notes(rows), { file, vectors: { embed, model: 'a' } }); await again.sync(); assert.equal(embed.texts.length, 4); await again.close(); const other = open(t, notes(rows), { file, vectors: { embed, model: 'b' } }); await other.sync(); assert.equal(embed.texts.length, 7); await other.close();
	const none = open(t, notes(rows), { file }); await none.sync(); await none.close(); const back = open(t, notes(rows), { file, vectors: { embed, model: 'b' } }); await back.sync(); assert.equal(embed.texts.length, 7, '中间有一次没带向量服务打开，算好的还在'); await back.close(); const noname = open(t, notes(rows), { file, vectors: { embed } }); await noname.sync(); assert.equal(embed.texts.length, 10, '不写模型名也是换了');
});

test('服务那边悄悄换了模型，向量长短变了：旧的作废，重算，不会拿长短不同的硬比', async (t) => {
	let wide = false; const embed = async (texts) => texts.map((text) => wide ? [...sense(text), 0, 0] : sense(text)), memory = open(t, notes(ROWS), { vectors: { embed } }); await memory.sync(); assert.equal(await nearest(memory, '价钱'), 'note 1');
	wide = true; assert.deepEqual((await memory.search('价钱')).close, [], '这一次来不及，只按字面找'); await memory.sync(); assert.equal(await nearest(memory, '价钱'), 'note 1'); assert.deepEqual(memory.troubles, []);
});

test('服务出错、不回话、回的东西不对：按字面照常找；不会每找一次都去等它、都报一次；好了以后自己接上', async (t) => {
	for (const [name, bad] of Object.entries({ 出错: async () => { throw new Error('连不上'); }, 当场出错: () => { throw new Error('连不上'); }, 不回话: () => new Promise(() => {}), 少给几个: async () => [[1, 0]], 不是数: async (texts) => texts.map(() => [NaN, 1]), 全是零: async (texts) => texts.map(() => [0, 0]), 无穷大: async (texts) => texts.map(() => [Infinity, 1]), 空的: async (texts) => texts.map(() => []), 什么都没给: async () => undefined, 长短不一: async (texts) => texts.map((_, n) => Array(n + 1).fill(1)) })) {
		let broken = true, asked = 0; const memory = open(t, notes(ROWS), { patience: 40, vectors: { embed: (texts, more) => { asked += 1; return broken ? bad(texts, more) : texts.map(sense); } } });
		for (let n = 0; n < 5; n += 1) assert.deepEqual(await found(memory, '费用'), ['note 1'], name); await sleep(60); await found(memory, '费用'); assert.ok(asked <= 3, `${name}：问了 ${asked} 次`); assert.ok(memory.troubles.length <= 2, `${name}：报了 ${memory.troubles.length} 次`); if (name !== '不回话') assert.ok(memory.troubles.length >= 1, name); assert.ok(memory.troubles.every(([what]) => what === 'embed'));
		broken = false; await sleep(250); await found(memory, '费用'); if (name === '不回话') { await memory.close(); continue; } await memory.sync(); assert.equal(await nearest(memory, '价钱'), 'note 1', `${name}：好了以后`);
	}
});

test('正在算向量的时候照样能找，不用等；关掉也不用等，下次打开接着算', async (t) => {
	const file = join(folder(t), 'm.db'), door = gate(), rows = Array.from({ length: 100 }, (_, n) => note(n, `第 ${n} 条 费用`)); let batches = 0; const slow = open(t, notes(rows), { file, vectors: { embed: async (texts, { query }) => { if (!query) { batches += 1; if (batches > 1) await door.wait; } return texts.map(sense); } } });
	assert.equal((await slow.search('费用', { most: 200 })).rows.length, 100); await sleep(20); assert.equal(batches, 2, '一批一批地算，算完一批存一批'); await slow.close(); assert.deepEqual(slow.troubles, [], '关掉不算出错'); door.open();
	const embed = service(), again = open(t, notes(rows), { file, vectors: { embed } }); await again.sync(); assert.equal(embed.texts.length, 200 - 32, '上次算好的那一批不用再算'); assert.ok(embed.asked.every((row) => row.texts.length <= 32));
});

test('意思相近的最多给十份，最像的在前；不要的几份不出现', async (t) => {
	const rows = Array.from({ length: 14 }, (_, n) => note(n + 1, `${'费用，'.repeat(n % 7 + 1)}日期，第 ${n} 条`)), memory = open(t, notes(rows), { vectors: { embed: async (texts) => texts.map((text) => [text.split('费用').length - 1, 1]) } }); await memory.sync(); const { close } = await memory.search('费用费用费用费用费用费用费用', { skip: ['note 7'] });
	assert.equal(close.length, 10); assert.deepEqual(close.slice(0, 3).map((row) => row.id), ['note 14', 'note 6', 'note 13']); assert.ok(!close.some((row) => row.id === 'note 7'));
});

test('等不到就叫对方也停下：过了时限、记忆关了，给它的 signal 都会响；少给了几个，说得出缺多少', async (t) => {
	const signals = [], memory = open(t, notes(ROWS), { patience: 20, vectors: { embed: (texts, { query, signal }) => { if (!query) return texts.map(sense); signals.push(signal); return new Promise(() => {}); } } }); await memory.sync(); await memory.search('价钱'); assert.equal(signals[0].aborted, true); assert.match(signals[0].reason.message, /timeout/i);
	const shut = open(t, notes(ROWS), { vectors: { embed: (texts, { signal }) => { signals.push(signal); return new Promise(() => {}); } } }), asking = shut.search('价钱'); await sleep(10); assert.deepEqual(signals.slice(1).map((one) => one.aborted), [false, false], '找的、抄的各一次'); await shut.close(); assert.deepEqual(signals.slice(1).map((one) => one.aborted), [true, true]); await assert.rejects(asking, /closed/); assert.deepEqual(shut.troubles, []);
	const few = open(t, notes(ROWS), { vectors: { embed: async () => [[1, 0]] } }); await few.sync(); assert.deepEqual(few.troubles, [['embed', 'Expected 8 embeddings of the same length']]); const none = open(t, notes(ROWS)); await none.sync(); assert.deepEqual(none.troubles, [], '没给服务，不是出错');
});

test('正要存向量、正要比向量的时候，索引文件坏了：换个新的从头再来，不怪向量服务，也不歇', async (t) => {
	const { prepare } = DatabaseSync.prototype; after(t, () => { DatabaseSync.prototype.prepare = prepare; });
	for (const [name, which] of [['存', /^insert or replace into vectors/], ['比', /^select 1 from meta where k='size'/]]) {
		let hit = 0; DatabaseSync.prototype.prepare = function (sql) { if (which.test(sql) && hit === 0) { hit += 1; throw Object.assign(new Error('database disk image is malformed'), { code: 'ERR_SQLITE_ERROR', errcode: 11 }); } return prepare.call(this, sql); };
		const memory = open(t, notes(ROWS), { file: join(folder(t), 'm.db'), vectors: { embed: service() } }); await memory.sync(); await memory.search('价钱'); await memory.sync(); assert.equal(await nearest(memory, '价钱'), 'note 1', name); assert.equal(hit, 1, name); assert.deepEqual(memory.troubles, [['index', 'database disk image is malformed']], name);
	}
});

test('存着的向量长短不对（别的程序刚换了模型、文件坏了一点）：那几段先不比，别的照样比', async (t) => {
	const file = join(folder(t), 'm.db'), memory = open(t, notes(ROWS), { file, vectors: { embed: service() } }); await memory.sync(); assert.equal(await nearest(memory, '价钱'), 'note 1'); const { close } = await memory.search('价钱');
	const db = new DatabaseSync(file); for (const blob of [new Uint8Array(3), new Uint8Array(64)]) { db.prepare('update vectors set vector=? where text in (select p.text from pieces p join records r on r.n=p.record where p.exact=0 and r.place like ?)').run(blob, '%note 1'); const now = (await memory.search('价钱')).close.map((row) => row.id); assert.ok(!now.includes('note 1')); assert.equal(now.length, close.length - 1); } db.close(); assert.deepEqual(memory.troubles, []);
});
