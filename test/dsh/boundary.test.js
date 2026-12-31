/** 插件是核心的一个宿主适配。核心以后单独发布，插件只改 package.json 里 #core 指向哪里，所以代码只能从 #core 这一个入口取。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';

test('插件只从 #core 取核心的东西，不绕进它的内部文件', () => {
	const files = globSync(['index.js', 'client.js', 'lib/**/*.js']), inside = files.filter((file) => /(?:from|import)\s*\(?\s*['"][^'"]*packages\/core/.test(readFileSync(file, 'utf8')));
	assert.deepEqual(inside, []); assert.ok(files.some((file) => readFileSync(file, 'utf8').includes("from '#core'")));
	const { imports, files: shipped } = JSON.parse(readFileSync('package.json', 'utf8'));
	assert.deepEqual(imports, { '#core': './packages/core/index.js' }); assert.ok(shipped.includes('packages/core/index.js') && shipped.includes('packages/core/lib/**/*.js'), '安装包里要带上核心'); for (const file of ['package.json', 'index.js', 'lib/**/*.js']) assert.ok(shipped.includes(`packages/intent/${file}`), '核心用到的意图库也要带上');
});
