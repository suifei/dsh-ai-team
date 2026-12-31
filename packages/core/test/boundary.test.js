/** 这个库和宿主无关：不引用自己以外的代码，不提任何宿主的名字。用到的几个库各自独立：核心只从它的别名（#intent、#git、#hub）取，它们不知道有核心，也互不知道。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const CORE = fileURLToPath(new URL('..', import.meta.url)), LIBRARIES = { '#intent': 'intent', '#git': 'git', '#hub': 'hub', '#memory': 'memory' }, home = (name) => resolve(CORE, '..', name), read = (home, file) => readFileSync(resolve(home, file), 'utf8');
const files = (home) => globSync(['index.{js,d.ts}', 'lib/**/*.js', 'deps/*.js', 'contract/*', 'examples/**/*.js', 'exam/**/*.js'], { cwd: home });
const imports = (source) => [...source.matchAll(/(?:^|\s)(?:import|export)[^'"`;]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|^import\s+['"]([^'"]+)['"]/gm)].map((row) => row[1] ?? row[2] ?? row[3]);
/** 引用了自己的文件、Node 自带的模块、写明的依赖以外的东西。 */
const strays = (home, allowed) => files(home).flatMap((file) => imports(read(home, file)).filter((name) => !name.startsWith('node:') && !allowed.includes(name) && !(name.startsWith('.') && resolve(home, dirname(file), name).startsWith(resolve(home) + sep))).map((name) => `${file} → ${name}`));

test('核心只引用自己的文件、Node 自带的模块、写明的依赖和几个库的别名；通向每个库的只有一处，以后换成依赖只改 package.json', () => {
	const { name, dependencies, imports: inner } = JSON.parse(read(CORE, 'package.json')), names = Object.values(LIBRARIES).sort(); assert.ok(files(CORE).length > 20);
	assert.deepEqual(inner, Object.fromEntries(Object.entries(LIBRARIES).map(([alias, at]) => [alias, `./deps/${at}.js`]))); assert.deepEqual(files(CORE).filter((file) => file.startsWith('deps')).map((file) => file.split(sep).join('/')).sort(), names.map((at) => `deps/${at}.js`));
	assert.deepEqual(strays(CORE, [name, `${name}/contract`, ...Object.keys(dependencies), ...Object.keys(LIBRARIES)]).map((row) => row.split(sep).join('/')).sort(), names.map((at) => `deps/${at}.js → ../../${at}/index.js`));
});

for (const at of Object.values(LIBRARIES)) test(`${at} 什么都不依赖：只有自己的文件和 Node 自带的模块`, () => { assert.ok(files(home(at)).length > 4); const { name, dependencies } = JSON.parse(read(home(at), 'package.json')); assert.deepEqual(strays(home(at), [name]), []); assert.equal(dependencies, undefined); });

test('核心自己不跑 git，也不写 SQL：能开进程的只有一处，跑的是项目自己的命令；数据库只有任务中心碰', () => {
	const using = (what) => files(CORE).filter((file) => /^(lib|deps|index)/.test(file) && what.test(read(CORE, file))).map((file) => file.split(sep).join('/')); assert.deepEqual(using(/child_process/), ['lib/proc.js']); assert.deepEqual(using(/node:sqlite|\bselect [\w*, ()]+ from \w+/), []);
});

test('每个库里都不提任何宿主的名字', () => {
	const found = [CORE, ...Object.values(LIBRARIES).map(home)].flatMap((home) => files(home).flatMap((file) => read(home, file).split('\n').flatMap((line, at) => /\bdsh\b|deepseek|cordis/i.test(line) ? [`${file}:${at + 1} ${line.trim().slice(0, 80)}`] : [])));
	assert.deepEqual(found, []);
});
