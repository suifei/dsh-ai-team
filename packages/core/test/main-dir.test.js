/** 人类的主目录：git 被别的程序占着、中途断电，任务照样往下走，主目录之后自己跟上。怎么更新、怎么不碰人类的改动，是 git 库的事，它自己有测试。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { git, leaf, project, put, read } from './kit.js';

const FILES = { 'src/a.mjs': 'export const a = 1;\n', 'src/core.mjs': 'export const LIMIT = 20;\n' };
const lockOf = (root) => join(root, '.git', 'index.lock'), status = (root) => git(root, '--no-optional-locks', 'status', '--porcelain', '--branch', '-uall').split('\n').filter((row) => !row.startsWith('## ')).sort();      // 第一行放分支名，免得开头的空格被去掉
const upToDate = (p) => { for (const [file, body] of Object.entries(FILES)) assert.equal(read(p.root, file), body, `主目录里的 ${file} 还是旧的`); assert.deepEqual(status(p.root), []); };

test('合并时编辑器正占着 git 的锁：等它放开就接着做，不报错，不用等下一轮，主目录跟着更新', async (t) => {
	const p = await project({ leaves: [leaf('a', FILES)], autostart: false }), { repo: tree } = p.engine.kit, advance = tree.advance.bind(tree); t.after(p.close);
	tree.advance = async (...args) => { writeFileSync(lockOf(p.root), ''); setTimeout(() => unlinkSync(lockOf(p.root)), 1200); return advance(...args); };
	p.engine.start(); await p.until(() => p.notices('delivered').length === 1);
	upToDate(p); assert.deepEqual(p.logs.filter((row) => /fail/.test(row.ev)), []); assert.equal(p.notices('stale').length, 0);
});

test('锁一直不放（上次 git 异常退出留下的）：任务照样算合并完成，只告诉人类一次；锁没了，主目录自己跟上', async (t) => {
	const p = await project({ leaves: [leaf('a', FILES)], autostart: false, config: { poll_seconds: 0.2 } }); t.after(p.close); p.engine.kit.repo.patience = 100;
	writeFileSync(lockOf(p.root), ''); p.engine.start(); await p.until(() => p.notices('delivered').length === 1 && p.notices('stale').length === 1);
	assert.equal(read(p.root, 'src/a.mjs'), null); assert.match(p.notices('stale')[0].text, /主目录.*index\.lock/s); await new Promise((resolve) => setTimeout(resolve, 900));
	assert.equal(p.notices('stale').length, 1, '只说一次'); assert.equal(p.notices('kept').length, 0, '不是人类改的，不能说成人类改的'); assert.deepEqual(Object.keys(await p.engine.kit.repo.dirty()), [], '也不能当成人类放的文件去问 PMO');
	unlinkSync(lockOf(p.root)); await p.until(() => read(p.root, 'src/a.mjs') !== null && status(p.root).length === 0); upToDate(p);
});

test('主分支刚前进就断电：重启后主目录接着更新，期间人类改的文件不动', async (t) => {
	const p = await project({ leaves: [leaf('a', { ...FILES, 'src/b.mjs': 'export const b = 1;\n' })], autostart: false }); t.after(() => p.close()); p.engine.kit.repo.catchUp = async () => { throw new Error('断电'); };
	p.engine.start(); await p.until(() => p.main('src/a.mjs') !== null); await p.engine.stop(); assert.equal(read(p.root, 'src/a.mjs'), null, '这时主目录还是旧的');
	put(p.root, { 'src/b.mjs': 'export const b = 99; // 人类写的\n' }); await p.reopen(); await p.until(() => p.notices('delivered').length === 1 && read(p.root, 'src/a.mjs') !== null);
	for (const [file, body] of Object.entries(FILES)) assert.equal(read(p.root, file), body); assert.match(read(p.root, 'src/b.mjs'), /人类写的/); assert.deepEqual(status(p.root), [' M src/b.mjs']);
	assert.match(p.notices('kept')[0].text, /src\/b\.mjs/);
});
