/** 库对外的样子：只有一个函数，没有依赖，浏览器里也能用；类型说明、README 里写的，和真的一样。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import * as library from '../index.js';

const read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), DTS = read('index.d.ts'), PACKAGE = JSON.parse(read('package.json'));

test('只导出一个函数；没有依赖，不用只有 Node 才有的东西；要发布的文件都在', () => {
	assert.deepEqual(Object.keys(library), ['decide']); assert.deepEqual([...new Set([...DTS.matchAll(/^export (?:declare )?(?:function|const|class) (\w+)/gm)].map((row) => row[1]))], ['decide']);
	for (const kind of ['dependencies', 'peerDependencies', 'optionalDependencies', 'devDependencies']) assert.equal(PACKAGE[kind], undefined, kind);
	for (const file of ['index.js', ...readdirSync(new URL('../lib/', import.meta.url)).map((name) => `lib/${name}`)]) {
		const code = read(file); for (const [, from] of code.matchAll(/^\s*(?:import|export)\b[^;]*?from '([^']+)'/gm)) assert.match(from, /^\.\.?\//, `${file} 引用了 ${from}`); assert.doesNotMatch(code, /\b(?:process|Buffer|require|__dirname|fetch|XMLHttpRequest|WebSocket)\b/, `${file}：不联网，不用 Node 才有的东西`);
	}
	for (const file of PACKAGE.files.filter((name) => !name.includes('*'))) assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file); assert.deepEqual(PACKAGE.exports['.'], { types: './index.d.ts', default: './index.js' });
});

test('结果里的每一项、交给模型的每一项，类型说明里都有；多写的也不行', async () => {
	const keys = (name) => [...new RegExp(`export interface ${name}\\b[^{]*\\{([\\s\\S]*?)\\n\\}`).exec(DTS)[1].matchAll(/^\t(\w+)\??:/gm)].map((row) => row[1]).sort(), question = { instructions: 'x', criteria: ['yes', 'no'], words: { yes: '@yes' } }; let asked;
	const answers = [library.decide('好', question), await library.decide('?', question, { llm: (request) => { asked = request; return { pick: 'no', probability: 1 }; } }), await library.decide('?', question, { llm: () => { throw new Error('x'); } })];
	assert.deepEqual([...new Set(answers.flatMap((answer) => Object.keys(answer)))].sort(), keys('Answer')); assert.deepEqual(Object.keys(asked).sort(), keys('Ask'));
	const meanings = [...DTS.matchAll(/'(@\w+)'(?= \||;)/g)].map((row) => row[1]); for (const one of meanings) library.decide('x', { criteria: ['a'], words: { a: one } }); assert.throws(() => library.decide('x', { criteria: ['a'], words: { a: '@x' } }), new RegExp(`${meanings.join(', ')}$`), '类型说明里的意思，和真正认的一样多');
	for (const one of meanings) assert.ok(read('README.md').includes(`| \`${one}\` |`), `README 的表里没有 ${one}`);
});

test('README 里写了结果的例子，跑出来就是那个结果；表里举的话都认得', () => {
	const blocks = [...read('README.md').matchAll(/```js\n([\s\S]*?)```/g)].map((row) => row[1]).filter((code) => code.includes('// →')); let checked = 0;
	const known = {}; for (const code of blocks) {
		const setup = [...code.matchAll(/^const (\w+) = ([\s\S]*?);\n(?=\n|const|$)/gm)]; for (const [, name, value] of setup) known[name] = new Function(`return (${value});`)();
		for (const [, call, want] of code.matchAll(/^(decide\(.*?\));\s*\/\/ → (\{.*\})$/gm)) { assert.deepEqual(new Function('decide', ...Object.keys(known), `return ${call};`)(library.decide, ...Object.values(known)), new Function(`return (${want});`)(), call); checked += 1; }
	}
	assert.equal(checked, [...read('README.md').matchAll(/\/\/ → /g)].length); assert.ok(checked >= 12);
	for (const [, meaning, said] of read('README.md').matchAll(/^\| `(@\w+)` \|[^|]*\| (.*) \|$/gm)) for (const text of said.split('、')) assert.equal(library.decide(text, { criteria: ['this', 'other'], words: { this: meaning } }).pick, 'this', `${meaning} ${text}`);
});
