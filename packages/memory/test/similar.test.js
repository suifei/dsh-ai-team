/** 查重：要记一条新的规矩之前，看看是不是已经有了。只看字面，宁可多提醒一句，由人或者模型来定。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { note, notes, open } from './kit.js';
import { alike, sentences } from '../lib/similar.js';

const rule = (id, text, more = {}) => ({ id, title: id, parts: [{ at: 'Text', text, rule: true, ...more }] });
const hits = async (rows, text, more) => (await rows.similar(text, more)).map((row) => row.id);

test('分句：句号后面没有空格的英文点号不断开，文件名、版本号才不会被切碎；写明是第几行', () => {
	const texts = (text) => sentences(text).map((row) => row.text);
	assert.deepEqual(texts('放在 src/date.mjs。版本 1.2.3；Use a.mjs. Then stop! 完'), ['放在 src/date.mjs', '版本 1.2.3', 'Use a.mjs', 'Then stop', '完']); assert.deepEqual(texts('Done.'), ['Done']); assert.deepEqual(texts(' 。\n'), []); assert.deepEqual(texts('هل هذا صحيح؟ نعم।ठीक'), ['هل هذا صحيح', 'نعم', 'ठीक']);
	assert.deepEqual(sentences('# 规则\n\n- 一。二\n三'), [{ text: '# 规则', down: 0 }, { text: '- 一', down: 2 }, { text: '二', down: 2 }, { text: '三', down: 3 }]);
});

test('换了语序、多说几句，也认得出说过了，指出是哪一份第几行；不相干的不提', async (t) => {
	const memory = open(t, notes([rule('AGENTS.md', '# 项目规则\n\n- 所有给用户看的错误信息用中文，格式是“错误：原因”，退出码一律是 2。\n- 金额一律用整数分计算和保存，只在显示时换算成元。', { line: 1 }), rule('agreement 1', '日期写成 2026-12-31，不用斜杠')]));
	const [first, ...rest] = await memory.similar('错误信息统一用中文，格式是“错误：原因”，写到标准错误，退出码一律为 2。'); assert.deepEqual([first.id, first.at, first.line, rest], ['AGENTS.md', 'Text, line 3', 3, []]); assert.match(first.text, /^- 所有给用户看的错误信息用中文，格式是“错误：原因”，退出码一律是 2$/); assert.ok(first.score > 0.5 && first.score <= 1);
	assert.deepEqual(await hits(memory, '金额用整数分保存和计算，显示时换算成元，保留两位小数'), ['AGENTS.md']); assert.deepEqual(await hits(memory, '日期写成 2026-12-31'), ['agreement 1']);
	for (const other of ['列表按写入的先后排，最新的在最下面', '导出的文件用 UTF-8，开头不带 BOM', '测试放在 test 目录里']) assert.deepEqual(await hits(memory, other), [], other);
});

test('只和要照做的比；不要的几份不比；作废的从索引里撤掉，就不再提；太短的、空的不比', async (t) => {
	const text = '日期一律写成 2026-12-31，不用斜杠', rows = [rule('agreement 1', text), rule('agreement 2', text), { id: 'talk', title: 'Talk', parts: [{ text }] }], memory = open(t, notes(rows)); assert.deepEqual(await hits(memory, text), ['agreement 1', 'agreement 2']); assert.deepEqual(await hits(memory, text, { skip: ['agreement 1'] }), ['agreement 2']);
	rows[1].parts[0].rule = false; assert.deepEqual(await hits(memory, text), ['agreement 1']); for (const short of ['日期', '。', '', '   ', '一二']) assert.deepEqual(await hits(memory, short), [], short);
});

test('一条里说了几件事，每件都在别处说过，也算说过了；最像的排最前', async (t) => {
	const memory = open(t, notes([rule('docs/a.md', '金额保存成整数分'), rule('docs/b.md', '日期写成横线的样子'), rule('docs/c.md', '金额保存成整数分，日期写成横线的样子，别的都不管')])); assert.deepEqual((await hits(memory, '金额保存成整数分，日期写成横线的样子')), ['docs/c.md', 'docs/b.md', 'docs/a.md']);
	assert.deepEqual(await hits(open(t, notes([rule('docs/a.md', '金额保存成整数分'), rule('docs/b.md', '日期写成横线的样子')])), '金额保存成整数分，日期写成横线的样子'), ['docs/b.md', 'docs/a.md'], '分在两份里，合起来才说全');
});

test('英文、日文、韩文、混着写的，都分得出', async (t) => {
	for (const [text, same, other] of [['All amounts are stored as integer cents and converted only for display.', 'Store all amounts as integer cents; they are converted only for display.', 'Dates are written with dashes.'], ['エラーは必ず標準エラーに書き、終了コードは 2 にする', 'エラーは標準エラーに書き、終了コードは必ず 2 にする', '日付はハイフンで書く'], ['오류 메시지는 항상 표준 오류로 출력한다', '모든 오류 메시지는 항상 표준 오류로 출력한다', '날짜는 하이픈으로 쓴다'], ['bin/ledger.mjs 是唯一的入口，参数交给 src/cli.mjs', '唯一的入口是 bin/ledger.mjs，参数一律交给 src/cli.mjs 处理', 'src/format.mjs 只管输出的格式']]) {
		const memory = open(t, notes([rule('a', text), note(1, same)])); assert.deepEqual(await hits(memory, same), ['a'], same); assert.deepEqual(await hits(memory, other), [], other);
	}
});

test('怎么算像：相邻两个词一对，夹在中文里的英文算一个词；至少三对一样，占三成；短的一句全在里面，但是只占一小部分，不算', () => {
	const score = (text, said, near = 0.3) => alike(text, [{ text: said, line: 5 }], near).map((row) => [row.text, row.line, Number(row.score.toFixed(3))]);
	assert.deepEqual(score('结果文件用json写', '结果文件用xml写'), [['结果文件用xml写', 5, 0.667]], '六对里有四对一样'); assert.deepEqual(score('结果文件用json写', '不相干的。\n结果文件用json写！'), [['结果文件用json写！'.slice(0, -1), 6, 1]]);
	assert.deepEqual(score('甲乙丙丁', '甲乙丙丁'), [['甲乙丙丁', 5, 1]]); assert.deepEqual(score('甲乙丙', '甲乙丙'), [], '只有两对'); assert.deepEqual(score('一二三四五六七八九十百', '一二三四，不一样的几个字'), [['一二三四，不一样的几个字', 5, 0.3]], '十对里有三对，正好三成'); assert.deepEqual(score('一二三四五六七八九十百千', '一二三四，不一样的几个字'), [], '十一对里有三对');
	assert.deepEqual(score('一二三四五六七八九十百', '一二三四'), [['一二三四', 5, 0.3]]); assert.deepEqual(score('一二三四五六七八九十百千', '一二三四'), [], '那一句全在里面，但是只占要说的一小部分'); assert.deepEqual(alike('甲乙丙丁', [{ text: '甲乙丙丁', line: null }], 0.3)[0].line, null); assert.deepEqual(alike('', [{ text: '', line: 1 }], 0.3), []);
});
