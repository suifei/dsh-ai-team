/** 人类的主目录：合进主分支的内容要更新过来，人类自己的改动一个字都不能丢。git 被别的程序占着、中途断电，之后都要接着做完。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, openSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BASE, git, leaf, project, put, read, repo } from './kit.js';
import { Repo } from '../lib/repo.js';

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

test('人类改过、暂存过、删掉、自己新建的文件一律不碰，其余更新；文件名带方括号也不会误伤别的文件；再来一次什么都不变', async () => {
	const old = { ...BASE, 'a.txt': '旧\n', 'b.txt': '旧\n', 'c.txt': '旧\n', 'd.txt': '旧\n', 'gone.txt': '旧\n', 'gone2.txt': '旧\n', 'dir/x.txt': '旧\n', 'swap/y.txt': '旧\n', 'mixed/z.txt': '旧\n', '[i].txt': '旧\n', 'i.txt': '旧\n' };
	const root = repo(old), tree = new Repo(root, 'main'), from = await tree.head();
	const step = (files, drop = []) => async (dir) => { for (const file of drop) rmSync(join(dir, file), { recursive: true }); put(dir, files); return tree.commit(dir, '改动'); };
	const middle = await tree.temp(from, step({ 'a.txt': '中间\n' })), to = await tree.temp(middle, step({ 'a.txt': '新\n', 'b.txt': '新\n', 'c.txt': '新\n', 'd.txt': '新\n', '[i].txt': '新\n', 'new.txt': '新\n', 'same.txt': '新\n', 'fresh/n.txt': '新\n', swap: '变成文件了\n', mixed: '变成文件了\n' }, ['gone.txt', 'gone2.txt', 'dir', 'swap', 'mixed']));
	put(root, { 'b.txt': '人类改的\n', 'c.txt': '人类暂存的\n', 'gone2.txt': '人类改的\n', 'new.txt': '人类新建的\n', 'same.txt': '新\n', 'i.txt': '人类改的\n', 'mixed/own.txt': '人类放的\n' }); git(root, 'add', 'c.txt'); unlinkSync(join(root, 'd.txt'));
	assert.equal(await tree.advance(from, middle), true); assert.equal(await tree.advance(middle, to), true, '主目录还没更新，主分支又前进了一次'); assert.equal(await tree.advance(from, to), false, '主分支已经不在 from 上');
	const kept = await new Repo(root, 'main').catchUp(); assert.deepEqual(kept.sort(), ['b.txt', 'c.txt', 'd.txt', 'gone2.txt', 'mixed', 'new.txt'].sort());
	for (const [file, body] of Object.entries({ 'a.txt': '新\n', '[i].txt': '新\n', 'same.txt': '新\n', 'fresh/n.txt': '新\n', swap: '变成文件了\n', 'b.txt': '人类改的\n', 'c.txt': '人类暂存的\n', 'gone2.txt': '人类改的\n', 'new.txt': '人类新建的\n', 'i.txt': '人类改的\n', 'mixed/own.txt': '人类放的\n' })) assert.equal(read(root, file), body, file);
	for (const file of ['gone.txt', 'dir', 'd.txt']) assert.equal(existsSync(join(root, file)), false, file);
	const now = status(root); assert.deepEqual(now, [' D d.txt', ' D mixed', ' M b.txt', ' M i.txt', ' M new.txt', '?? gone2.txt', '?? mixed/own.txt', 'M  c.txt'].sort());
	assert.deepEqual(await tree.catchUp(), []); assert.deepEqual(status(root), now);
});

test('人类改过的文件挡住了要更新的路径：保持原样，其余照常更新，不会每次都重试', async () => {
	const root = repo({ ...BASE, swap: '旧\n', 'dir/x.txt': '旧\n', 'a.txt': '旧\n' }), tree = new Repo(root, 'main'), from = await tree.head();
	const to = await tree.temp(from, async (dir) => { rmSync(join(dir, 'swap')); rmSync(join(dir, 'dir'), { recursive: true }); put(dir, { 'swap/y.txt': '新\n', dir: '变成文件了\n', 'a.txt': '新\n' }); return tree.commit(dir, '改动'); });
	put(root, { swap: '人类改的\n', 'dir/x.txt': '人类改的\n' }); assert.equal(await tree.advance(from, to), true);
	assert.deepEqual((await tree.catchUp()).sort(), ['dir', 'dir/x.txt', 'swap', 'swap/y.txt']); assert.equal(read(root, 'swap'), '人类改的\n'); assert.equal(read(root, 'dir/x.txt'), '人类改的\n'); assert.equal(read(root, 'a.txt'), '新\n');
	assert.deepEqual(await tree.catchUp(), [], '已经处理完，不再重试');
});

test('只改了文件名的大小写：分不清大小写的磁盘上也不会把文件弄丢', async () => {
	const root = repo({ ...BASE, 'Foo.txt': '一样\n' }), tree = new Repo(root, 'main'), from = await tree.head();
	const to = await tree.temp(from, async (dir) => { rmSync(join(dir, 'Foo.txt')); put(dir, { 'foo.txt': '一样\n' }); git(dir, 'rm', '-q', '--cached', 'Foo.txt'); git(dir, 'add', 'foo.txt'); git(dir, '-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-qm', '改名'); return tree.head('HEAD').then(() => git(dir, 'rev-parse', 'HEAD')); });
	assert.deepEqual(git(root, 'diff', '--name-status', '--no-renames', from, to).split('\n'), ['D\tFoo.txt', 'A\tfoo.txt']); assert.equal(await tree.advance(from, to), true); assert.deepEqual(await tree.catchUp(), []);
	assert.equal(read(root, 'foo.txt'), '一样\n'); assert.deepEqual(status(root), []);
});

test('主分支没有被别人动过，却更新不了：说出原因，不能当成“别人动过”一直悄悄重来', async (t) => {
	const root = repo(), tree = new Repo(root, 'main'), from = await tree.head(), to = await tree.temp(from, async (dir) => { put(dir, { 'a.txt': '新\n' }); return tree.commit(dir, '改动'); });
	const lock = join(root, '.git/refs/heads/main.lock'), holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: [openSync(lock, 'w'), 'ignore', 'ignore'] }); t.after(() => holder.kill()); tree.patience = 300;
	await assert.rejects(tree.advance(from, to), /main\.lock/, '另一个进程正开着它'); unlinkSync(lock);
	assert.equal(await tree.advance(from, to), true); assert.deepEqual(await tree.catchUp(), []); assert.equal(read(root, 'a.txt'), '新\n'); assert.equal(await tree.advance(from, to), false);
});

test('人类切到了别的分支：不动他的文件；切回来以后照常更新', async () => {
	const root = repo({ ...BASE, 'a.txt': '旧\n' }), tree = new Repo(root, 'main'), from = await tree.head(), to = await tree.temp(from, async (dir) => { put(dir, { 'a.txt': '新\n' }); return tree.commit(dir, '改动'); });
	git(root, 'checkout', '-q', '-b', '人类的分支'); assert.equal(await tree.advance(from, to), true); assert.deepEqual(await tree.catchUp(), []); assert.equal(read(root, 'a.txt'), '旧\n');
	git(root, 'checkout', '-q', 'main'); assert.equal(read(root, 'a.txt'), '新\n'); assert.deepEqual(await tree.catchUp(), []); assert.deepEqual(status(root), []);
});

test('看主目录有没有改动时不占锁，也不写索引：人类同时在用 git，不会因为我们报错', async () => {
	const root = repo(), tree = new Repo(root, 'main'), index = join(root, '.git', 'index'), file = join(root, 'src/core.mjs');
	utimesSync(file, new Date(0), new Date(0)); const before = readFileSync(index); assert.deepEqual(await tree.dirty(), {}); assert.ok(before.equals(readFileSync(index)), '索引被重写了，说明占过锁');
	writeFileSync(lockOf(root), ''); appendFileSync(file, '// 改\n'); assert.deepEqual(Object.keys(await tree.dirty()), ['src/core.mjs'], '别人占着锁也看得了');
});
