/** 发布出去的包里不缺文件：从入口开始，一路引用到的每个文件都在打包清单里。新拆出来一个库，忘了写进清单，装好以后才会发现打不开。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url)), json = (file) => JSON.parse(readFileSync(file, 'utf8')), PACKAGE = json(join(ROOT, 'package.json')), name = (file) => relative(ROOT, file).split(sep).join('/');
const imports = (source) => [...source.matchAll(/(?:^|[\s;}])(?:import|export)[^'"`;()]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|(?:^|\n)import\s+['"]([^'"]+)['"]|new URL\(\s*['"](\.{1,2}\/[^'"]+\.js)['"],\s*import\.meta\.url/g)].map((row) => row[1] ?? row[2] ?? row[3] ?? row[4]);
/** 这个文件归哪个 package.json 管。#别名 在那里面找。 */
const owner = (file) => { for (let at = dirname(file); ; at = dirname(at)) if (existsSync(join(at, 'package.json'))) return at; };

test('入口引用到的每个文件都在打包清单里，用到的别名都有去处，用到的别的包都写成了依赖', () => {
	const packed = new Set(['package.json', ...PACKAGE.files.flatMap((pattern) => globSync(pattern, { cwd: ROOT })).map((file) => file.split(sep).join('/'))]), seen = new Set(), missing = [], known = new Set([...Object.keys(PACKAGE.dependencies ?? {}), ...Object.keys(PACKAGE.peerDependencies ?? {}), ...Object.keys(PACKAGE.optionalDependencies ?? {})]);
	const need = (file, from) => { if (!packed.has(name(file))) missing.push(`${name(file)}（${name(from)} 要用）`); };
	const walk = (file) => {
		if (seen.has(file)) return; seen.add(file);
		for (const spec of imports(readFileSync(file, 'utf8'))) {
			if (spec.startsWith('node:')) continue;
			if (spec.startsWith('.') || spec.startsWith('#')) {
				const home = owner(file), to = spec.startsWith('.') ? join(dirname(file), spec) : join(home, json(join(home, 'package.json')).imports?.[spec] ?? `没有这个别名 ${spec}`);
				need(to, file); if (spec.startsWith('#')) need(join(home, 'package.json'), file); if (existsSync(to) && to.endsWith('.js')) { need(join(owner(to), 'package.json'), file); walk(to); }
			} else { const [scope, rest] = spec.split('/'), bare = spec.startsWith('@') ? `${scope}/${rest}` : scope; if (!known.has(bare)) missing.push(`${bare} 没有写成依赖（${name(file)} 要用）`); }
		}
	};
	walk(join(ROOT, 'index.js')); assert.deepEqual([...new Set(missing)], []); assert.ok(seen.size > 60, `只走到 ${seen.size} 个文件`);
	for (const library of ['core', 'git', 'hub', 'intent', 'memory']) assert.ok([...seen].some((file) => name(file).startsWith(`packages/${library}/lib/`)), `没有走到 ${library}`);
});
