/** 这个库和宿主无关：不引用自己以外的代码，不提任何宿主的名字。插件只从库的入口取东西，不绕进内部文件。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('..', import.meta.url)), files = globSync(['index.js', 'lib/**/*.js'], { cwd: HERE }), text = (file) => readFileSync(resolve(HERE, file), 'utf8');
const imports = (source) => [...source.matchAll(/(?:^|\s)(?:import|export)[^'"`;]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|^import\s+['"]([^'"]+)['"]/gm)].map((row) => row[1] ?? row[2] ?? row[3]);

test('库只引用自己的文件、Node 自带的模块和写在 package.json 里的依赖', () => {
	const { dependencies } = JSON.parse(text('package.json')), outside = [];
	assert.ok(files.length > 10);
	for (const file of files) for (const name of imports(text(file))) {
		if (name.startsWith('node:') || Object.hasOwn(dependencies, name)) continue;
		if (!name.startsWith('.') || !resolve(HERE, dirname(file), name).startsWith(resolve(HERE) + sep)) outside.push(`${file} → ${name}`);
	}
	assert.deepEqual(outside, []);
});

test('库里不提任何宿主的名字', () => {
	const found = files.flatMap((file) => text(file).split('\n').flatMap((line, at) => /\bdsh\b|deepseek|cordis/i.test(line) ? [`${file}:${at + 1} ${line.trim().slice(0, 80)}`] : []));
	assert.deepEqual(found, []);
});
