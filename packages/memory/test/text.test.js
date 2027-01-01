/** 文字的处理，一项一项对。整体的测试太宽容：查询写错了，后面还有别的找法兜着，看不出来。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { around, cut, dense, joined, pairs, peak, places, plain, query, tidy, words } from '../lib/text.js';

/** 每一行：给什么 → 得到什么。 */
const table = (name, fn, rows) => test(name, () => { for (const [given, want] of rows) assert.deepEqual(Array.isArray(given) ? fn(...given) : fn(given), want, JSON.stringify(given)); });

table('编号比较之前先整理：全角半角、大小写、重音、多余的空白、首尾的标点都不算，# 留着', plain, [
	['「共识　2」。', '共识 2'], ['#5', '#5'], ['（#5）', '#5'], ['  Note   12  x ', 'note 12 x'], ['T1.', 't1'], ['Résumé', 'resume'], ['ｃｈａｔ ３', 'chat 3'], ['v0.6.9', 'v0.6.9'], ['“docs/a.md”', 'docs/a.md'], [null, ''], [undefined, ''], [5, '5'],
]);
table('空白都换成一个空格', tidy, [[' a \n\t b  c ', 'a b c'], [null, ''], [undefined, ''], [5, '5']]);
table('哪些文字不用空格分词', dense, [...'日あアー한ไກកမ'].map((one) => [one, true]).concat([...'a1é，д#'].map((one) => [one, false])));

table('拆成词：连着写的两个字两个字地拆，最后一个再单独算；驼峰拆开；写法统一', words, [
	['日期一律', ' 日期 期一 一律 律 '], ['日', ' 日 '], ['用json写', ' 用 json 写 '], ['がぎ', ' がぎ ぎ '], ['ภาษา', ' ภา าษ ษา า '], ['getHTTPServerXMLName', 'get http server xml name'], ['aBcDe', 'a bc de'], ['v2Final', 'v2 final'], ['user_id', 'user_id'], ['Résumé', 'resume'], ['ＡＢＣ１２', 'abc12'],
]);
table('驼峰写的词，另外不拆开再记一份，别的不记', joined, [['bestScore and httpServer', 'bestscore httpserver'], ['bestScore bestScore', 'bestscore'], ['éCole ÉcoleNormale', 'ecole ecolenormale'], ['ｂｅｓｔＳｃｏｒｅ', 'bestscore'], ['plain words', ''], ['ALL CAPS Only', ''], ['日期', '']]);
table('连着写的长词拆成两个字两个字的；只有两个字的、夹着别的文字的不拆', pairs, [['错误信息', ['错误', '误信', '信息']], ['记账本', ['记账', '账本']], ['哈哈哈哈', ['哈哈']], ['日期', []], ['日', []], ['错a误', []], ['错误a', []], ['abcd', []]]);

/** 不连写的文字，拆开找和不拆开找都算。 */
const loose = (parts, tail = '') => `({text} : "${parts}"${tail}) OR ({joined} : "${parts.replaceAll(' ', '')}"${tail})`;
table('写成全文索引的查询：连着写的按一串找，单独一个字往后还能接；英文去掉词尾，三个字母起往后能接；夹着数字的六个起才能接，T1 找不出 T10', query, [
	['日期', '{text} : "日期"'], ['日', '{text} : "日" *'], ['日期一律', '{text} : "日期 期一 一律"'], ['日期。', '{text} : "日期"'], ['세션을', '{text} : "세션 션을"'], ['ไม่มี', '{text} : "ไม ม่ ่ม มี"'],
	['用json', '{text} : "用 json" *'], ['json写', '{text} : "json 写" *'], ['导出csv', '{text} : "导出 出 csv" *'], ['第1行。', '{text} : "第 1 行" *'], ['v0.6.9版本', '{text} : "v0 6 9 版本"'],
	['T1', loose('t1')], ['12345', loose('12345')], ['123456', loose('123456', ' *')], ['3fa9c1', loose('3fa9c1', ' *')], ['a', loose('a')], ['is', loose('is')], ['the', loose('the', ' *')], ['user-id', loose('user id')],
	['review', loose('review', ' *')], ['reviews', loose('review', ' *')], ['merged', loose('merg', ' *')], ['merging', loose('merg', ' *')], ['matches', loose('match', ' *')], ['category', loose('categor', ' *')], ['categories', loose('categor', ' *')], ['seed', loose('seed', ' *')], ['string2s', loose('string2s', ' *')], ['bestScores', loose('best scor', ' *')],
	['，', null], ['', null], ['--', null],
]);

const at = (text, asked) => places(text, asked).map((row) => [row.word, row.at]);
table('每个词在原文的哪几处：写法不同也算，位置是原文里的', at, [
	[['aBc abc', ['abc', 'b']], [[0, 0], [1, 1], [0, 4], [1, 5]]], [['日期 Résumé 日期', ['日期', 'resume']], [[0, 0], [1, 3], [0, 10]]], [['bestScore best_score 和 best-score bestscore', ['bestScore']], [[0, 0], [0, 10], [0, 23], [0, 34]]], [['ﬁne ﬁle', ['file']], [[0, 4]]], [['👍👍 金额', ['金额']], [[0, 5]]],
	[['x reviews', ['review', 'x']], [[1, 0], [0, 2]]], [['The category', ['categories']], [[0, 4]]], [['as is', ['is']], [[0, 3]]], [['yes', ['yes']], [[0, 0]]], [['a，b，，c', ['，']], [[0, 1], [0, 3], [0, 4]]], [['，a', ['，']], [[0, 0]]], [['a..b...', ['..']], [[0, 1], [0, 4]]], [['T1s T1', ['T1s']], [[0, 0]]], [['什么都没有', ['zzz', '--']], []],
]);

const dots = (n) => '.'.repeat(n);
table('不同的词最多的那一段从哪里开始；一样多的取前面的；一个词都没有是 -1', peak, [[[`a ${dots(50)} a b`, ['a', 'b'], 10], 53], [[`a b ${dots(50)} a b`, ['a', 'b'], 10], 0], [['a a a a b', ['a', 'b'], 3], 6], [['a....b a.b', ['a', 'b'], 5], 5], [['a....b a.b', ['a', 'b'], 6], 0], [['a b a b c a', ['a', 'b', 'c'], 5], 4], [['zzz', ['a'], 10], -1]]);
table('截一段给人看：要找的词在里面，前面留四分之一；没截的不写省略号', around, [[['短的', ['的'], 10], '短的'], [['a\n\nb', ['b'], 10], 'a b'], [['0123456789', ['9'], 10], '0123456789'], [['0123456789A', ['A'], 10], '…123456789A'], [[`A${dots(30)}`, ['A'], 10], `A${dots(9)}…`], [[`${dots(30)}A${dots(30)}`, ['A'], 12], `…${dots(3)}A${dots(8)}…`], [[`${dots(30)}A`, ['A'], 12], `…${dots(11)}A`], [[`a ${dots(12)} b ${dots(10)} a b`, ['a', 'b'], 16], `…b ${dots(10)} a b`], [[`a ${dots(8)} b ${dots(10)} a b`, ['a', 'b'], 16], `a ${dots(8)} b ...…`], [['x'.repeat(30), ['没有'], 10], `${'x'.repeat(10)}…`], [[`${dots(30)}  A  ${dots(30)}`, ['A'], 4], '…A .…']]);

const ten = '1234567890', rows = (...parts) => parts.map(([from, to, ...lines]) => ({ text: lines.join('\n'), from, to }));
table('太长的切开：长一点点的不切；尽量在换行的地方切，后半块有空行就在空行切；一行太长的硬切；行号对得上', cut, [
	[['短', 30], rows([1, 1, '短'])], [['a\r\nb', 30], [{ text: 'a\r\nb', from: 1, to: 2 }]], [['a'.repeat(40), 30], rows([1, 1, 'a'.repeat(40)])], [['a'.repeat(41), 30], rows([1, 1, 'a'.repeat(30)], [1, 1, 'a'.repeat(11)])], [['a'.repeat(70), 30], rows([1, 1, 'a'.repeat(30)], [1, 1, 'a'.repeat(30)], [1, 1, 'a'.repeat(10)])],
	[[`${ten}\r\n`.repeat(5), 30], rows([1, 2, ten, ten], [3, 4, ten, ten], [5, 6, ten, ''])], [[[ten, ten, '', ten, ten].join('\n'), 30], rows([1, 2, ten, ten], [3, 5, '', ten, ten])], [[[ten, '', ten, ten, ten].join('\n'), 30], rows([1, 3, ten, '', ten], [4, 5, ten, ten])], [[[ten, '  ', '12345678', ten, ten].join('\n'), 30], rows([1, 3, ten, '  ', '12345678'], [4, 5, ten, ten])],
	[[['a'.repeat(14), 'b'.repeat(15), ten, ten].join('\n'), 30], rows([1, 2, 'a'.repeat(14), 'b'.repeat(15)], [3, 4, ten, ten])], [[[ten, ten, 'a'.repeat(14), 'b'.repeat(15)].join('\n'), 30], rows([1, 2, ten, ten], [3, 4, 'a'.repeat(14), 'b'.repeat(15)])], [[['123456', '123456', '', '123456', ten, ten].join('\n'), 30], rows([1, 4, '123456', '123456', '', '123456'], [5, 6, ten, ten])],
	[[[ten, ten, '', ten, 'z'.repeat(18), ten].join('\n'), 30], rows([1, 2, ten, ten], [3, 5, '', ten, 'z'.repeat(18)], [6, 6, ten])], [[[ten, ten, '', ten, 'z'.repeat(19)].join('\n'), 30], rows([1, 2, ten, ten], [3, 4, '', ten], [5, 5, 'z'.repeat(19)])],
	[[['12345678', '12345678', '1234567890', ten, ten].join('\n'), 30], rows([1, 3, '12345678', '12345678', ten], [4, 5, ten, ten])], [[['12345678901234567890', ten, 'y'.repeat(31), 'z'].join('\n'), 30], rows([1, 1, '12345678901234567890'], [2, 2, ten], [3, 3, 'y'.repeat(30)], [3, 4, 'y', 'z'])], [[['y'.repeat(30), 'z'.repeat(30)].join('\n'), 30], rows([1, 1, 'y'.repeat(30)], [2, 2, 'z'.repeat(30)])],
]);
test('一段大约 1500 字', () => { assert.equal(cut('a'.repeat(2000)).length, 1); assert.deepEqual(cut('a'.repeat(2001)).map((one) => one.text.length), [1500, 501]); });

test('长行包含补充平面字符：按完整字符切分，不丢字、不产生空块或死循环', () => {
	for (const text of ['😀'.repeat(2001), 'a'.repeat(1499) + '𠮷' + 'b'.repeat(720), 'abc😀'.repeat(640)]) {
		const rows = cut(text); assert.equal(rows.map(row=>row.text).join(''),text);
		for (const row of rows) { assert.ok(row.text.length > 0 && row.text.isWellFormed()); assert.ok([...row.text].length <= 1500); assert.deepEqual([row.from,row.to],[1,1]); }
	}
	assert.deepEqual(cut('文😀\n字😀\n𠮷😀\n末行',5).map(row=>[row.from,row.to]),[[1,2],[3,4]]);
});
