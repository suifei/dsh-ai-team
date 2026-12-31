/**
 * 考一考：词表认得几句，认不得的，你接的模型选得对不对，要多久。换模型、改题目之前之后各考一次，才知道是变好了还是变坏了。
 *
 *   node exam/run.js                          只考词表
 *   node exam/run.js --llm=我的模型.js         连模型一起考。文件默认导出那个问模型的函数，就是平时传给 decide 的那个
 *   node exam/run.js --cases=我的考题.js       考自己的题。文件里导出 QUESTIONS 和 CASES，写法和这里的 questions.js、cases.js 一样
 *
 * 另外还有：--parallel=同时问几句，默认 4；--seconds=一句最多等几秒，默认 120。
 * 真实用的时候认错的话，加进自己的考题里，下次就知道有没有改好。
 */
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { decide } from '../index.js';

const { llm: model, cases, parallel, seconds } = parseArgs({ options: { llm: { type: 'string' }, cases: { type: 'string' }, parallel: { type: 'string', default: '4' }, seconds: { type: 'string', default: '120' } } }).values;
const load = (file) => import(pathToFileURL(resolve(file))), llm = model ? (await load(model)).default : null;
const { QUESTIONS, CASES } = cases ? await load(cases) : { ...await import('./questions.js'), ...await import('./cases.js') }, rows = CASES.map((row) => ({ ...row })), queue = [...rows];
await Promise.all(Array.from({ length: Number(parallel) }, async () => {
	for (let row; (row = queue.shift());) {
		const from = performance.now();
		Object.assign(row, await decide(row.message, QUESTIONS[row.question], { llm, signal: AbortSignal.timeout(Number(seconds) * 1000) }), { ms: performance.now() - from });
	}
}));

const count = (list, check) => list.filter(check).length;
for (const name of new Set(rows.map((row) => row.question))) {
	const list = rows.filter((row) => row.question === name), right = (row) => row.answers.includes(row.pick), wrong = list.filter((row) => !right(row)), unknown = (row) => row.pick === null;
	console.log(`\n${name}：${list.length} 句，词表认得 ${count(list, (row) => row.by === 'words')} 句；答对 ${count(list, right)}，认错 ${count(wrong, (row) => !unknown(row))}，不知道 ${count(wrong, unknown)}`);
	for (const row of llm ? wrong : wrong.filter((row) => !unknown(row))) console.log(`  应该是 ${row.answers.join('、')}，答的是 ${row.pick ?? `不知道（${row.error?.message ?? row.said}）`}：${row.message}`);
}
const ms = rows.filter((row) => row.by === 'llm').map((row) => row.ms).sort((a, b) => a - b), at = (part) => (ms[Math.floor((ms.length - 1) * part)] / 1000).toFixed(1);
if (ms.length > 0) console.log(`\n问模型一句要多久：一半在 ${at(0.5)} 秒以内，九成在 ${at(0.9)} 秒以内，最慢 ${at(1)} 秒`);
