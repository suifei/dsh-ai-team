/** 这个库和宿主无关：不引用自己以外的代码，不提任何宿主的名字。人类的话是什么意思归意图库管，核心只从 #intent 取，那个库也不知道有核心。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const CORE = fileURLToPath(new URL('..', import.meta.url)), INTENT = resolve(CORE, '../intent'), read = (home, file) => readFileSync(resolve(home, file), 'utf8');
const files = (home) => globSync(['index.{js,d.ts}', 'lib/**/*.js', 'contract/*', 'examples/**/*.js', 'exam/**/*.js'], { cwd: home });
const imports = (source) => [...source.matchAll(/(?:^|\s)(?:import|export)[^'"`;]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|^import\s+['"]([^'"]+)['"]/gm)].map((row) => row[1] ?? row[2] ?? row[3]);
/** 引用了自己的文件、Node 自带的模块、写明的依赖以外的东西。 */
const strays = (home, allowed) => files(home).flatMap((file) => imports(read(home, file)).filter((name) => !name.startsWith('node:') && !allowed.includes(name) && !(name.startsWith('.') && resolve(home, dirname(file), name).startsWith(resolve(home) + sep))).map((name) => `${file} → ${name}`));

test('核心只引用自己的文件、Node 自带的模块、写明的依赖和 #intent；通向意图库的只有一处，以后换成依赖只改 package.json', () => {
	const { name, dependencies, imports: inner } = JSON.parse(read(CORE, 'package.json')); assert.ok(files(CORE).length > 20); assert.deepEqual(inner, { '#intent': './lib/intent.js' });
	assert.deepEqual(strays(CORE, [name, `${name}/contract`, ...Object.keys(dependencies), '#intent']), ['lib/intent.js → ../../intent/index.js']);
});

test('意图库什么都不依赖：只有自己的文件', () => { assert.ok(files(INTENT).length > 5); const { name, dependencies } = JSON.parse(read(INTENT, 'package.json')); assert.deepEqual(strays(INTENT, [name]), []); assert.equal(dependencies, undefined); });

test('两个库里都不提任何宿主的名字', () => {
	const found = [CORE, INTENT].flatMap((home) => files(home).flatMap((file) => read(home, file).split('\n').flatMap((line, at) => /\bdsh\b|deepseek|cordis/i.test(line) ? [`${file}:${at + 1} ${line.trim().slice(0, 80)}`] : [])));
	assert.deepEqual(found, []);
});
