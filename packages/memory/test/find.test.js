/** 按关键词找：写法不同也找得到，不相干的不冒出来，最有用的排在前面。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { split } from '../lib/find.js';
import { cut } from '../lib/text.js';
import { found, note, notes, NOW, open, random, WROTE } from './kit.js';

/** [原文, 找得到它的词, 找不到它的词]。每个词单独找。 */
const WAYS = [
	['日期一律用横线，不用斜杠', ['日期', '期', '杠', '横线', '一律用横线', '不用斜杠', '日期一律用横线', '横线，不用', '「斜杠」'], ['首页', '日历', '线横']],
	['function bestScore(rows) {}', ['bestScore', 'best_score', 'best-score', 'BestScore', 'bestscore', 'BESTSCORE', 'score', 'best', 'bestScore(rows)', 'rows'], ['scorer', 'bestRow']],
	['const best_score = 1', ['bestScore', 'best_score', 'best-score', 'best score', 'score'], ['scores_best']],
	['class HTTPServer extends Base', ['HTTPServer', 'httpserver', 'http_server', 'http', 'server'], ['ftp', 'serve_r']],
	['user-id 要唯一，不能重复', ['user-id', 'userId', 'user_id', 'USER_ID', '唯一', 'user-id 要'], ['userids_x']],
	['把 ledger.json 存成 v0.6.9版本', ['ledger.json', 'ledger', 'json', 'v0.6.9', '0.6.9', 'v0.6.9版本', '版本'], ['0.6.8', 'v0.7']],
	['T1 做完了，T10 还没有', ['T1', 't10', 'T10'], ['T2', 'T100']],
	['提交 3fa9c1b2d4 坏了', ['3fa9c1b2d4', '3fa9c1b', '3FA9C1B2'], ['3fa9d', 'c1b3']],
	['reviews were merged into categories', ['review', 'reviews', 'reviewing', 'merge', 'merged', 'merging', 'category', 'categories'], ['reviewer_x', 'cat_x']],
	['Résumé des règles d’équipe', ['resume', 'Résumé', 'RÉSUMÉ', 'regles', 'équipe', 'equipe'], ['resumex']],
	['用 --json 输出 => 箭头', ['--json', 'json', '=>', '=> 箭头', '箭头'], ['<=']],
	['세션을 다시 엽니다', ['세션', '세션을', '다시'], ['회의']],
	['セッションを再開する', ['セッション', '再開', 'ｾｯｼｮﾝ'], ['終了']],
	['ภาษาไทยไม่มีช่องว่างระหว่างคำ', ['ภาษา', 'ไม่มี', 'ช่องว่าง'], ['อังกฤษ']],
	['Все задачи закрыты', ['задачи', 'ЗАДАЧИ', 'закрыты'], ['открыты']],
	['ｆｕｌｌ ｗｉｄｔｈ １２３ 号', ['full', 'width', '123', '１２３'], ['1234567']],
	['连接 github 的时候超时', ['github', 'hub', '超时'], ['gitlab']],                                             // hub 夹在一个词中间，别处都没有才算
];

test('同一个词，大小写、全角半角、重音、驼峰、下划线、连字符、单复数写法不同都找得到；不相干的找不到', async (t) => {
	for (const [text, yes, no] of WAYS) {
		const memory = open(t, notes([note(1, text), note(2, '别的内容')]));
		for (const word of yes) assert.deepEqual(await found(memory, word), ['note 1'], `“${word}”应该找到“${text}”`);
		for (const word of no) assert.deepEqual(await found(memory, word), [], `“${word}”不应该找到“${text}”`);
	}
});

test('内容里夹着看不见的字符，前后都找得到，读出来也不会断掉', async (t) => {
	const memory = open(t, notes([note(1, '前面\u0000后面\u0007还有\u200b零宽\ufeff结尾')])); for (const word of ['前面', '后面', '还有', '零宽', '结尾']) assert.deepEqual(await found(memory, word), ['note 1'], word); assert.match((await memory.search('结尾')).rows[0].parts[0].text, /^前面␀后面[\s\S]*结尾$/);
});

test('放在一起找也一样：一个词只找出含有它的那几份', async (t) => {
	const memory = open(t, notes(WAYS.map(([text], n) => note(n + 1, text)))); for (const [n, [, yes]] of WAYS.entries()) for (const word of yes) assert.ok((await found(memory, word)).includes(`note ${n + 1}`), word);
	assert.deepEqual(await found(memory, 'T1'), ['note 7']); assert.deepEqual(await found(memory, 'T10'), ['note 7']); assert.deepEqual(await found(memory, '箭头'), ['note 11']);
});

test('空的、只有标点的、特别长的、带引号和星号的，都不会出错', async (t) => {
	const memory = open(t, notes([note(1, '用“引号”和 * 星号，还有 NEAR(a b) AND OR NOT "x"')]));
	for (const word of ['', '   ', '，', '"', '*', '""', '" OR 1', 'NEAR', 'AND', 'a:b', '{text}', "'; drop table texts; --", '('.repeat(50), '词'.repeat(3000), 'x'.repeat(5000), '\u0000', '\ud800', '👩‍💻', '\u202e倒着']) { const { rows } = await memory.search(word); assert.ok(Array.isArray(rows), word); }
	assert.deepEqual(await found(memory, '"x"'), ['note 1']); assert.deepEqual(await found(memory, '*'), ['note 1']); assert.deepEqual(await found(memory, 'NOT'), ['note 1']); assert.deepEqual(memory.troubles, []);
});

test('几个词一起找：含得全的在前；少见的词比到处都有的词分量重；几个词分散在几段里的也排得上来', async (t) => {
	const rows = [...Array.from({ length: 20 }, (_, n) => note(`x${n}`, `导出 任务 第 ${n} 条，和别的没有关系`)), note('全', '导出 csv 时 日期 用斜杠'), note('少见', '这里只说了 csv'), { id: 'note 散', title: 'Note 散', parts: [{ at: '一', text: '导出的格式' }, { at: '二', text: 'csv 文件' }, { at: '三', text: '日期的写法' }] }], memory = open(t, notes(rows));
	const list = await found(memory, '导出 csv 日期'); assert.deepEqual(list.slice(0, 2).sort(), ['note 全', 'note 散']); assert.equal(list[2], 'note 少见', '只有一个少见的词，也比只有到处都有的词强');
	const { places, records } = await memory.search('导出 csv 日期'); assert.equal(records, 23); assert.equal(places, 25);
});

test('连着写的长词，原文中间多了几个字也找得到，但是排在写得一样的后面；只沾一点边的不算', async (t) => {
	const memory = open(t, notes([note(1, '错误信息要写成中文'), note(2, '错误的信息'), note(3, '信息很多')])); assert.deepEqual(await found(memory, '错误信息'), ['note 1', 'note 2']);
});

test('一样的内容只列一次，算在排在前面的来源里，写明还在哪几份里；抬头里的时间和编号不一样，也算一样', async (t) => {
	const text = '税率按 2026 年的新表', log = (n) => ({ id: `log ${n}`, title: `第 ${n} 次`, parts: [{ at: `12-3${n} 10:0${n} said`, text }] }), memory = open(t, [{ name: 'log', records: () => [log(1), log(2)] }, notes([note(1, text), note(2, `${text}，另外还有`)])]);
	const { rows, places, records } = await memory.search('税率'); assert.deepEqual(rows.map((row) => [row.id, row.parts[0].also.map((one) => one.id)]).sort(), [['log 1', ['log 2']], ['note 1', []], ['note 2', []]], '抬头里的字不同（said、Text）就是两段'); assert.equal(places, 3); assert.equal(records, 3);
	assert.match(await memory.read({ find: '税率' }), /- log 1 \| known since [\d:. -]+, 12-31 10:01 said: 税率按 2026 年的新表 \(the same is in log 2\)/);
});

test('来源可以调轻重：量很大的流水账不会把正经的记录挤到后面', async (t) => {
	const logs = Array.from({ length: 50 }, (_, n) => ({ id: `log ${n}`, title: `第 ${n} 次`, parts: [{ at: 'said', text: `导出 csv 第 ${n} 次` }] })), rule = note(1, '导出 csv 的时候，日期一律写成斜杠的样子，金额保留两位小数，表头固定，换行用 CRLF');
	const at = async (weight) => (await found(open(t, [notes([rule, ...Array.from({ length: 200 }, (_, n) => note(`x${n}`, `别的事情 ${n}`))]), { name: 'log', weight, records: () => logs }]), '导出 csv', { most: 100 })).indexOf('note 1'); assert.ok(await at(1) > 5, '不调轻重，它排在很后面'); assert.equal(await at(0.3), 0);
});

test('词里点了名的记录单独列在最前面，剩下的词拿去找；不要的几份不出现，点了名也不出现', async (t) => {
	const memory = open(t, notes([note(1, '日期用横线'), note(2, '金额用整数'), note(3, '日期和金额都要检查'), note(12, '日期')])), { named, rows } = await memory.search('笔记 2 日期');
	assert.deepEqual(named, [{ id: 'note 2', title: 'Note 2', flag: null, time: WROTE, dated: true, lead: { at: 'Text', text: '金额用整数' } }]); assert.deepEqual(rows.map((row) => row.id).sort(), ['note 1', 'note 12', 'note 3'], '“2”已经用来点名，不再当成要找的词');
	const less = await memory.search('笔记 2 日期', { skip: ['note 2', 'note 3'] }); assert.deepEqual(less.named, []); assert.deepEqual(less.rows.map((row) => row.id).sort(), ['note 1', 'note 12']);
	assert.deepEqual((await memory.search('2 日期')).named, [], '光一个数字不算点名'); assert.deepEqual((await memory.search('日期', { most: 1 })).rows.length, 1);
	for (const word of ['note 2', 'note2', '笔记2', '笔记 #2', 'NOTE 2', '“笔记 2”']) assert.deepEqual((await memory.search(`${word} 日期`)).named.map((row) => row.id), ['note 2'], word);
});

test('长文档切成几块，每一块写明是原文第几行到第几行，和原文对得上；拼起来一个字不少', async (t) => {
	for (let seed = 1; seed <= 60; seed += 1) {
		const { int, pick, chance } = random(seed), lines = Array.from({ length: 1 + int(300) }, (_, n) => chance(0.15) ? '' : `${n} ${pick(['短', '中等长度的一行，写了一些内容', 'x'.repeat(int(400))])}${chance(0.01) ? '很长很长的一行'.repeat(400) : ''}`), text = lines.join('\n'), rows = cut(text);
		for (const { text: part, from, to } of rows) { assert.ok(part.length <= 2000, `种子 ${seed}：一块有 ${part.length} 字`); if (from === to) assert.ok(lines[from - 1].includes(part), `种子 ${seed}`); else assert.ok(lines.slice(from - 1, to).join('\n').includes(part), `种子 ${seed}：第 ${from}–${to} 行`); }
		let all = ''; for (const [n, row] of rows.entries()) all += `${n === 0 ? '' : row.from > rows[n - 1].to ? '\n' : ''}${row.text}`; assert.equal(all, text, `种子 ${seed}`);
	}
	const text = Array.from({ length: 400 }, (_, n) => `第 ${n + 1} 行：${n === 316 ? '藏在这里' : '说明文字'}`).join('\n'), memory = open(t, notes([{ id: 'docs/a.md', title: 'docs/a.md', parts: [{ at: '用法', line: 11, text }] }])), [{ parts: [{ at, line, text: part }] }] = (await memory.search('藏在这里')).rows;
	assert.equal(at, '用法, line 327', '说明从原文第 11 行开始，藏着的是第 327 行'); assert.equal(line, 327); assert.ok(text.includes(part) && part.includes('藏在这里') && part.length < 2000);
	const [, from, to] = /^## 用法, lines (\d+)–(\d+)\n/m.exec(await memory.read({ id: 'docs/a.md', find: '藏在这里' })); assert.ok(from <= 327 && 327 <= to, '只在一份里找，给的是整块，写的是整块的范围'); assert.ok((await memory.read({ id: 'docs/a.md', find: '藏在这里' })).endsWith(text.split('\n').slice(from - 11, to - 10).join('\n')));
});

test('排先后的细处：同样多的按来源里的先后，不看谁先进的索引；没写轻重的算 1；长词对上得多的在前，写得一样的不因为词长就多算；几段里各有几个词的，整份一起算', async (t) => {
	const rows = [note(2, '导出 三四')], memory = open(t, notes(rows)); await memory.sync(); rows.unshift(note(1, '导出 一二')); assert.deepEqual(await found(memory, '导出'), ['note 1', 'note 2']);
	const heavy = open(t, [notes([note(1, '导出 一二')]), { name: 'rule', weight: 1.5, records: () => [{ id: 'rule 1', title: 'R', parts: [{ at: 'Text', text: '导出 三四' }] }] }]); assert.deepEqual(await found(heavy, '导出'), ['rule 1', 'note 1']);
	assert.deepEqual(await found(open(t, notes([note(1, '记账的格式要改'), note(2, '记账时换个账本'), note(3, '账目不对，不改')])), '记账本'), ['note 2', 'note 1'], '三个字的词，对上一半也算');
	assert.deepEqual(await found(open(t, notes([note(1, 'csv 一 二 三 四 五'), note(2, '错误信息说明')])), 'csv 错误信息说明'), ['note 1', 'note 2'], '两份各含有一个词，一样多');
	const spread = { id: 'note 9', title: 'Note 9', parts: [{ at: '一', text: '金额 甲 乙 丙 丁 戊' }, { at: '二', text: '日期 甲 乙 丙 丁 己' }] }; assert.deepEqual(await found(open(t, notes([note(1, '金额 甲'), spread, note(2, '日期 乙')])), '金额 日期'), ['note 9', 'note 1', 'note 2'], '单看哪一段，它都不如另外两份');
	const twice = { id: 'note 9', title: 'Note 9', parts: [{ at: '一', text: '金额 甲 乙 丙 丁 戊' }, { at: '二', text: '金额 甲 乙 丙 丁 己' }] }; assert.deepEqual(await found(open(t, notes([note(1, '金额 甲'), twice, note(2, '日期 乙')])), '金额 日期'), ['note 2', 'note 1', 'note 9'], '同一个词说几遍，只算一遍；少见的词分量重');
	const uneven = { id: 'note 9', title: 'Note 9', parts: [{ at: '一', text: '金额 甲' }, { at: '二', text: `金额 ${'乙 '.repeat(40)}` }] }; assert.deepEqual(await found(open(t, notes([note(1, '金额 甲 乙'), uneven])), '金额'), ['note 9', 'note 1'], '一个词按说得最好的那一处算，不管先后');
});

test('一样的内容先进索引的不一定算主：算在来源靠前的那一份里；自己有编号的段落，写的是它自己的编号', async (t) => {
	const rows = [note(2, '同一句话')], memory = open(t, notes(rows)); await memory.sync(); rows.unshift(note(1, '同一句话')); assert.deepEqual((await memory.search('同一句话')).rows.map((row) => [row.id, row.parts.map((part) => part.also.map((one) => one.id))]), [['note 1', [['note 2']]]]);
	const chat = { id: 'chat', title: 'Chat', parts: [3, 7, 9].map((n) => ({ id: `chat ${n}`, at: 'human', text: '继续做' })) }, [row] = (await open(t, { name: 'chat', records: () => [chat] }).search('继续做')).rows; assert.equal(row.id, 'chat'); assert.deepEqual(row.parts, [{ id: 'chat 3', at: 'human', line: null, text: '继续做', time: NOW, dated: false, also: ['chat 7', 'chat 9'].map((id) => ({ id, time: NOW, dated: false })) }]);
});

test('说得出是哪一行的说哪一行，说不出的不乱说；抬头取第一段有内容的，不找的那几段不算；没有的都给空，不给 undefined', async (t) => {
	const text = '甲金额\n乙日期\n丙税率\n\n', at = async (part, find) => { const [row] = (await open(t, notes([{ id: 'note 1', title: 'N', parts: [part] }])).search(find)).rows; return [row.parts[0].at, row.parts[0].line]; };
	assert.deepEqual(await at({ at: 'T', line: 5, text }, '甲金额'), ['T, line 5', 5]); assert.deepEqual(await at({ at: 'T', line: 5, text }, '丙税率'), ['T, line 7', 7]); assert.deepEqual(await at({ at: 'T', text }, '丙税率'), ['T', null]); assert.deepEqual(await at({ line: 5, text }, '丙税率'), ['line 7', 7]);
	const embed = async (texts) => texts.map((one) => [Number(/税率|百分比/.test(one)), 0.1]), memory = open(t, notes([{ id: 'note 1', title: 'N', parts: [{ at: 'T', line: 5, text }] }]), { vectors: { embed } }); await memory.sync(); const { at: place, line } = (await memory.search('百分比')).close[0].parts[0]; assert.deepEqual([place, line], ['T, lines 5–7', 5], '意思相近的说不出是哪一行，给整段的范围，结尾的空行不算');
	const parts = [{ at: '空的', text: '' }, { at: '不找的', text: '抄来的', quiet: true }, { text: '正事' }, { at: '后面', text: '税率' }], [row] = (await open(t, notes([{ id: 'note 1', title: 'N', parts }])).search('税率')).rows; assert.deepEqual(row, { id: 'note 1', title: 'N', flag: null, time: NOW, dated: false, lead: { at: '', text: '正事' }, parts: [{ id: 'note 1', at: '后面', line: null, text: '税率', time: NOW, dated: false, also: [] }] });
	assert.deepEqual(split(' “金额”  "a b" 《规则》 金额 ” '), ['金额', 'a', 'b', '规则', '”']);
});
