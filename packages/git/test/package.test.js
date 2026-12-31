/** 库对外的样子：只有一个类，没有依赖；类型说明、README 里写的，和真的一样。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as library from '../index.js';
import { git, put, read as readIn, repo, status } from './kit.js';

const { Repo } = library, read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), DTS = read('index.d.ts'), README = read('README.md'), PACKAGE = JSON.parse(read('package.json'));
const codes = (text) => [...new Set([...text.matchAll(/'((?:no|too|not|main)_\w+|unusable)'/g)].map((row) => row[1]))].sort();

test('只导出一个类；没有依赖；要发布的文件都在', () => {
	assert.deepEqual(Object.keys(library), ['Repo']); assert.deepEqual([...DTS.matchAll(/^export (?:declare )?(?:function|const|class) (\w+)/gm)].map((row) => row[1]), ['Repo']);
	for (const kind of ['dependencies', 'peerDependencies', 'optionalDependencies', 'devDependencies']) assert.equal(PACKAGE[kind], undefined, kind);
	for (const file of ['index.js', ...readdirSync(new URL('../lib/', import.meta.url)).map((name) => `lib/${name}`)]) for (const [, from] of read(file).matchAll(/^\s*(?:import|export)\b[^;]*?from '([^']+)'/gm)) assert.match(from, /^(?:\.\.?\/|node:)/, `${file} 引用了 ${from}`);
	for (const file of PACKAGE.files.filter((name) => !name.includes('*'))) assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file); assert.deepEqual(PACKAGE.exports['.'], { types: './index.d.ts', default: './index.js' });
});

test('类型说明里的方法、字段、代号，和真的一样多', async () => {
	const members = (kind) => { const body = new RegExp(`^export ${kind}\\b[^{]*\\{([\\s\\S]*?)\\n\\}`, 'm').exec(DTS)[1]; return [...body.matchAll(/^\t(static |readonly )?(\w+)(?:<[^>]*>)?(\??[(:])/gm)].map((row) => ({ name: row[2], fixed: row[1]?.trim() === 'static', method: row[3] === '(' })).filter((row) => row.name !== 'constructor'); };
	const root = repo(), tree = new Repo(root, { main: 'main' }); await tree.cleanup(); const copy = await tree.open('a'), real = (one) => [...Object.getOwnPropertyNames(Object.getPrototypeOf(one)).filter((name) => name !== 'constructor'), ...Object.keys(one)].sort(), ours = ['recover'];      // recover 只给 Repo 自己用
	assert.deepEqual(members('class Repo').filter((row) => !row.fixed).map((row) => row.name).sort(), real(tree)); assert.deepEqual(members('interface Copy').map((row) => row.name).sort(), real(copy).filter((name) => !ours.includes(name)));
	assert.deepEqual(members('class Repo').filter((row) => row.fixed).map((row) => row.name).sort(), Object.getOwnPropertyNames(Repo).filter((name) => typeof Repo[name] === 'function').sort());
	assert.deepEqual(codes(read('lib/start.js')), codes(/code: ([^;]+);/.exec(DTS)[1])); const table = [...README.matchAll(/^\| `(\w+)`(?:、`(\w+)`)? \|/gm)].flatMap((row) => row.slice(1).filter(Boolean)); for (const code of codes(DTS)) assert.ok(table.includes(code), `README 的表里没有 ${code}`);
	const kinds = [...new Set([...read('lib/copy.js').matchAll(/'(marked|both|deleted_there|deleted_here|moved)'/g)].map((row) => row[1]))].sort(); assert.deepEqual([.../kind: ([^}]+)\}/.exec(DTS)[1].matchAll(/'(\w+)'/g)].map((row) => row[1]).sort(), kinds); for (const kind of kinds) assert.ok(table.includes(kind), `README 的表里没有 ${kind}`);
	for (const [, name] of README.matchAll(/`(?:repo|copy)\.(\w+)/g)) assert.ok(name in tree || name in copy, `README 里的 ${name} 没有`);
});

test('README 里的例子，照抄就能跑', async () => {
	const blocks = [...README.matchAll(/```js\n([\s\S]*?)```/g)].map((row) => row[1]), AsyncFunction = (async () => {}).constructor, root = repo(); put(root, { 'README.md': '# 示例\n主人改到一半\n' });
	await new AsyncFunction('Repo', 'root', 'join', 'writeFile', blocks[0].replace(/^import .*\n/, ''))(Repo, root, join, writeFile); assert.equal(readIn(root, 'login.js'), 'export const login = () => true;\n'); assert.deepEqual(status(root), [' M README.md']); assert.equal(git(root, 'log', '-1', '--format=%s'), '合并登录');
	const tree = new Repo(root, { main: 'main' }), copy = await tree.open('b'); put(copy.dir, { 'a.txt': '这边\n', 'logo.png': Buffer.from([0, 1, 2]) }); await copy.commit('这边');
	const to = await tree.temp('main', (one) => { put(one.dir, { 'a.txt': '那边\n', 'logo.png': Buffer.from([0, 1, 3]) }); return one.commit('那边'); }); assert.equal(await tree.advance(await tree.head(), to), true);
	const [, want] = /await copy\.sync\(\);\s*\/\/ → (.*)$/m.exec(blocks[1]); assert.deepEqual(await copy.sync(), new Function(`return ${want};`)()); await new AsyncFunction('repo', `${blocks[2]}; if (files.size !== 6 || readme !== '# 示例\\n说明\\n' || changed !== Date.parse(process.env.GIT_COMMITTER_DATE)) throw new Error(files.size + readme + changed);`)(tree); assert.equal(blocks.length, 3, '多写的例子也要跑');
});
