/** 一整套活，随时可能断在中途。每一步都先看现在是什么样再决定做什么，所以再跑一遍就能接上。顺便查：该在的都在，不该有的没有。 */
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Repo } from '../index.js';
import { git, put, read } from './kit.js';

export const HUMAN = { 'README.md': '# 示例\n人类改到一半\n', '随手记.txt': '人类的\n' }, DONE = '一\n甲和乙\n三\n';
export async function work(root) {
	const repo = new Repo(root, { main: 'main', patience: 2000 }); await repo.cleanup(); await repo.ignore(); await repo.catchUp();
	const merge = async (sha, title) => { for (;;) { const from = await repo.head(), to = await repo.temp(from, async (trial) => { const bad = await trial.merge(sha, title); assert.deepEqual(bad, []); return trial.head(); }); if (await repo.advance(from, to)) break; } await repo.catchUp(); };
	const merged = async () => (await repo.log({ merges: true })).map((row) => row.title);
	const say = (file, text) => { if (read(root, `.workbench/${file}`) === null) put(root, { [`.workbench/${file}`]: text }); }, said = (file) => read(root, `.workbench/${file}`);

	// 甲改了两个文件，没提交；跑一条会弄乱目录的命令；乙同时改了同一行，先合进去。做成了的提交记下来，断在哪都认得
	if (!(await merged()).includes('合并甲')) {
		const a = await repo.open('甲'), dir = a.dir; let sha = said('甲做成了');
		assert.equal(existsSync(join(dir, 'junk')), false, '命令跑到一半断电，它留下的不能当成人写的'); assert.notEqual(read(dir, 'a.txt'), '弄乱\n'); assert.notEqual(read(dir, 'README.md'), null, '文件不能少');
		if (!sha) {
			if (said('甲写了')) { assert.equal(read(dir, '甲 的.txt'), '甲\n', '写过没提交的也还在'); assert.match(read(dir, 'a.txt'), /甲/); } else { put(dir, { 'a.txt': '一\n甲\n三\n', '甲 的.txt': '甲\n' }); say('甲写了', '1'); }
			await a.contained(async () => { put(dir, { 'a.txt': '弄乱\n', 'README.md': null, junk: 'x', 'deps/d.js': 'd' }); });
			if (!(await merged()).includes('合并乙')) { const b = await repo.open('乙'); put(b.dir, { 'a.txt': '一\n乙\n三\n', 'src/core.js': null, 'src/b.js': '1\n' }); const hers = await b.commit('乙做完了'); await repo.keep('乙', '1-1', hers); await merge(hers, '合并乙'); }
			const left = await a.sync(), marked = /^<{7}/m.test(read(dir, 'a.txt')); assert.equal(left.some((row) => row.file === 'a.txt' && row.kind === 'marked'), marked, `文件里${marked ? '有' : '没有'}标记，说的是 ${JSON.stringify(left)}`);
			if (marked) put(dir, { 'a.txt': DONE }); assert.equal(read(dir, 'a.txt'), DONE, '解决过的不能又变回去'); assert.equal(read(dir, 'src/b.js'), '1\n'); sha = await a.commit('解决冲突'); say('甲做成了', sha);
		}
		if (!said('重来过')) { await a.restart(); say('重来过', '1'); } await a.reset(sha); assert.equal(read(dir, 'a.txt'), DONE); await merge(sha, '合并甲');
	}
	for (const name of repo.copies()) await repo.close(name, { keep: name === '甲' });

	const took = (await merged()).includes('收下'), files = git(root, 'ls-tree', '-r', '--name-only', 'main').split('\n').sort(), mine = ['.gitignore', 'README.md', 'a.txt', 'src/b.js', '甲 的.txt']; assert.deepEqual(files, [...mine, ...(took ? ['随手记.txt'] : [])].sort()); assert.equal(git(root, 'show', 'main:a.txt'), DONE.trimEnd());
	assert.deepEqual((await merged()).filter((title) => title.startsWith('合并')), ['合并甲', '合并乙'], '各合并一次'); for (const [file, text] of Object.entries(HUMAN)) assert.equal(read(root, file), text, `人类的 ${file}`); assert.equal(read(root, 'a.txt'), DONE, '人类的目录跟上了');
	if (!took) assert.deepEqual(Object.keys(await repo.dirty()).sort(), ['README.md', '随手记.txt']); assert.equal(git(root, 'worktree', 'list').split('\n').length, 1); assert.deepEqual(repo.copies(), []);

	// 最后，人类同意把他手上的也收进来
	await repo.take('收下'); assert.equal(git(root, 'status', '--porcelain', '-uall'), ''); assert.equal((await merged()).filter((title) => title === '收下').length, 1, '只收一次'); for (const [file, text] of Object.entries(HUMAN)) assert.deepEqual([read(root, file), await repo.read([file])], [text, [text]], file);
}
