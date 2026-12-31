/** 上次没收拾完的、没人要的、搬过家的：锁、建到一半的目录、坏了的索引、记着老地方的账。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, closeSync, constants, existsSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { basename, join } from 'node:path';
import { Repo } from '../index.js';
import { BASE, copyAll, folder, git, put, read, repo, script, status } from './kit.js';

/* 自动测试用的机器都是刚开机的，“五分钟以前”在那里就是开机以前，锁会按另一条规则直接清掉。这里说好它已经开了很久 */
os.uptime = () => 30 * 24 * 3600; syncBuiltinESMExports();
const WINDOWS = process.platform === 'win32', MINUTE = 60_000, ago = (file, ms) => { const at = new Date(Date.now() - ms); utimesSync(file, at, at); };
async function start(options = {}) { const root = repo(), cleared = [], tree = new Repo(root, { main: 'main', patience: 300, cleared: (row) => cleared.push(row), ...options }); await tree.cleanup(); const copy = await tree.open('a'); return { root, tree, copy, dir: copy.dir, cleared, book: join(root, '.git/worktrees/work-a') }; }
/** 一直有人开着这个文件。Windows 上看的是打开的方式，不看是谁开的：Node 平常那样打开，别人照样删得掉；git 建锁的时候不许别人删，这里也一样，所以要独占着打开。 */
const ALONE = 0x10000000;
function hold(t, file) {
	if (WINDOWS) { let fd = openSync(file, constants.O_RDWR | constants.O_CREAT | ALONE); const free = async () => { if (fd !== null) closeSync(fd); fd = null; }; t.after(free); return free; }
	const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: [openSync(file, 'w'), 'ignore', 'ignore'] }); t.after(() => child.kill()); return () => new Promise((resolve) => { child.once('close', resolve); child.kill(); });
}

test('自己目录里的锁：没有人占着的，等够了就清掉，说一声；有进程占着的不碰，说得出是哪把锁', async (t) => {
	const { root, tree, copy, dir, cleared, book } = await start(), lock = join(book, 'index.lock'); writeFileSync(lock, ''); put(dir, { 'a.txt': '1\n' }); const before = Date.now(); await copy.commit('清掉再提交'); assert.ok(Date.now() - before >= 250, '刚留下的先等一等，万一有人正在用'); assert.equal(cleared.length, 1); assert.ok(cleared[0].lock.endsWith('index.lock') && cleared[0].age >= 300);
	const release = hold(t, lock); put(dir, { 'a.txt': '2\n' }); await assert.rejects(copy.commit('占着'), (error) => /index\.lock/.test(error.message) && error.lock.endsWith('index.lock')); ago(lock, 5 * MINUTE); await assert.rejects(copy.commit('占得再久也不碰'), /index\.lock/); assert.ok(existsSync(lock)); await release(); await copy.commit('放开了'); assert.equal(cleared.length, 2);
	const main = join(root, '.git/refs/heads/main.lock'), from = await tree.head(), to = await tree.temp(from, (one) => { put(one.dir, { 'b.txt': '1\n' }); return one.commit('改动'); }), let_go = hold(t, main); await assert.rejects(tree.advance(from, to), (error) => /main\.lock/.test(error.message) && error.lock.endsWith('main.lock'), '更新不了要说出原因，不能当成“别人动过”'); await let_go(); assert.equal(await tree.advance(from, to), true); assert.deepEqual(await tree.catchUp(), []); assert.equal(read(root, 'b.txt'), '1\n');
});

test('人类目录里的索引锁：编辑器开着写提交说明，会一直占着，查不出来，所以不碰；关机以前留下的才清', async () => {
	const { root, tree, cleared } = await start(), lock = join(root, '.git/index.lock'), from = await tree.head(), to = await tree.temp(from, (one) => { put(one.dir, { 'a.txt': '新\n' }); return one.commit('改动'); }); writeFileSync(lock, ''); ago(lock, 5 * MINUTE);
	assert.equal(await tree.advance(from, to), true, '主分支照样前进'); await assert.rejects(tree.catchUp(), (error) => error.lock.endsWith('index.lock')); assert.ok(existsSync(lock)); assert.deepEqual(await tree.dirty(), {}, '没跟上的旧文件不算人类改的'); assert.equal(read(root, 'a.txt'), BASE['a.txt']);
	utimesSync(lock, new Date(0), new Date(0)); assert.deepEqual(await tree.catchUp(), []); assert.equal(read(root, 'a.txt'), '新\n'); assert.deepEqual([cleared.length, status(root)], [1, []]);
	writeFileSync(lock, ''); setTimeout(() => unlinkSync(lock), 150); const more = await tree.temp(to, (one) => { put(one.dir, { 'a.txt': '更新\n' }); return one.commit('改动'); }); assert.equal(await tree.advance(to, more), true); assert.deepEqual(await tree.catchUp(), []); assert.equal(read(root, 'a.txt'), '更新\n', '人类用完就放开的，等一下就行'); assert.equal(cleared.length, 1);
});

test('这台机器查不出锁有没有人占着：过很久才清；正查着，锁换成了别人的，不清', { skip: WINDOWS ? 'Windows 不用查，占着的删不掉' : false }, async (t) => {
	const { copy, dir, cleared, book } = await start(), lock = join(book, 'index.lock'), bin = folder(), path = process.env.PATH; t.after(() => { process.env.PATH = path; }); symlinkSync(execFileSync('which', ['git'], { encoding: 'utf8' }).trim(), join(bin, 'git')); symlinkSync('/bin/sh', join(bin, 'sh')); process.env.PATH = bin;
	writeFileSync(lock, ''); ago(lock, 5 * MINUTE); put(dir, { 'a.txt': '1\n' }); await assert.rejects(copy.commit('查不出来'), /index\.lock/); assert.equal(cleared.length, 0); ago(lock, 11 * MINUTE); await copy.commit('放了这么久'); assert.equal(cleared.length, 1);
	writeFileSync(lock, ''); ago(lock, 5 * MINUTE); script(join(bin, 'lsof'), `#!/bin/sh\necho 别人的 > '${lock}.new'\n/bin/mv '${lock}.new' '${lock}'\necho $PPID\n`); put(dir, { 'a.txt': '2\n' }); await assert.rejects(copy.commit('换了主人'), /index\.lock/); assert.equal(readFileSync(lock, 'utf8'), '别人的\n'); assert.equal(cleared.length, 1);
});

test('建到一半断电：文件不全的重新建，不会把没写出来的当成删掉；索引坏了、没了，重新认一遍，改到一半的都在', async () => {
	for (const how of ['没建完', '没建完，还没记下是哪个目录', '索引坏了', '索引没了', '索引是空的']) {
		const { root, tree, dir, copy, book } = await start(), index = join(book, 'index'); put(dir, { 'a.txt': '存过的\n' }); const sha = await copy.commit('存过的'); put(dir, { 'README.md': '改到一半\n', '新.txt': '新的\n' });
		if (how.startsWith('没建完')) { put(dir, { 'src/core.js': null, 'README.md': null }); writeFileSync(join(book, 'locked'), 'initializing'); unlinkSync(index); if (how.includes('还没记下')) { unlinkSync(join(book, 'gitdir')); rmSync(join(dir, '.git')); } } else if (how === '索引没了') unlinkSync(index); else writeFileSync(index, how === '索引坏了' ? 'x'.repeat(200) : '');
		const again = new Repo(root, { main: 'main' }); await again.cleanup(); const copied = await again.open('a'); assert.equal(await copied.head(), sha, how); assert.deepEqual(await copied.changed(sha), how.startsWith('没建完') ? [] : ['README.md', '新.txt'], how); assert.equal(read(dir, 'src/core.js'), BASE['src/core.js']); assert.equal(git(root, 'worktree', 'list').split('\n').length, 2); assert.equal(existsSync(join(book, 'locked')), false); await tree.close('a'); assert.equal(git(root, 'worktree', 'list').split('\n').length, 1, how);
	}
});

test('退到一半、重来到一半断电：再打开时接着退完，不会把半新半旧的当成是人改的；只写了半句的记录不算数', async () => {
	for (const how of ['退回', '退回一部分', '记了半句']) {
		const { root, copy, dir, book } = await start(), from = await copy.head(); put(dir, { 'a.txt': '新\n', 'README.md': '新\n', '多的.txt': '1\n' }); const sha = await copy.commit('新的'); put(dir, { 'a.txt': BASE['a.txt'], '写到一半.txt': 'x' });
		writeFileSync(join(book, 'doing'), JSON.stringify(how === '退回一部分' ? { restore: [from, ['README.md', '多的.txt', '写到一半.txt']] } : { reset: from }).slice(0, how === '记了半句' ? 12 : undefined)); const again = await new Repo(root, { main: 'main' }).open('a');
		assert.deepEqual([await again.head(), await again.changed(from)], how === '退回' ? [from, []] : how === '记了半句' ? [sha, ['README.md', '写到一半.txt', '多的.txt']] : [sha, []], how); assert.equal(existsSync(join(book, 'doing')), false);
	}
});

test('项目整个搬了家、改了名：改到一半的都在，接着做；老地方的账不会一直留着', async () => {
	const { root, tree, copy, dir } = await start(); put(dir, { 'a.txt': '存过的\n' }); const sha = await copy.commit('存过的'); put(dir, { 'b.txt': '没提交的\n' }); await tree.temp('main', async (one) => { copyAll(join(root, '.git/worktrees/r'), join(root, '.git/worktrees/r9')); return one.head(); });
	const now = join(folder(), '搬到 这里'); renameSync(root, now); const moved = new Repo(now, { main: 'main' }); await moved.cleanup(); assert.deepEqual(moved.copies(), ['a']); const again = await moved.open('a'); assert.equal(await again.head(), sha); assert.equal(read(again.dir, 'b.txt'), '没提交的\n'); const more = await again.commit('接着做'); assert.equal(git(now, 'rev-parse', 'work/a'), more);
	assert.equal(git(again.dir, 'status', '--porcelain'), '', '跑的程序在里面用 git 也行'); assert.deepEqual(readdirSync(join(now, '.git/worktrees')), ['work-a']); await moved.close('a'); assert.equal(git(now, 'worktree', 'list').split('\n').length, 1);
	const gone = await start(), last = join(folder(), 'x'); rmSync(join(gone.root, '.workbench'), { recursive: true }); renameSync(gone.root, last); const fresh = new Repo(last, { main: 'main' }); await fresh.cleanup(); assert.equal(read((await fresh.open('a')).dir, 'a.txt'), BASE['a.txt'], '搬家前把自己的目录删了，也能重新开');
});

test('项目整个复制了一份：两份各做各的，谁也不会提交到对方那里去', async () => {
	const { root, tree, copy, dir } = await start(); put(dir, { 'a.txt': '复制以前\n' }); const sha = await copy.commit('复制以前'), twin = join(folder(), '复制的'); copyAll(root, twin);
	const other = new Repo(twin, { main: 'main' }); await other.cleanup(); const hers = await other.open('a'); put(hers.dir, { 'a.txt': '复制的那份\n' }); const two = await hers.commit('在复制的那份里'); assert.equal(git(root, 'rev-parse', 'work/a'), sha, '原来那份没有动'); assert.equal(git(twin, 'rev-parse', 'work/a'), two); assert.equal(read(dir, 'a.txt'), '复制以前\n');
	put(dir, { 'a.txt': '原来的那份\n' }); const one = await copy.commit('在原来的那份里'); assert.equal(git(root, 'rev-parse', 'work/a'), one); assert.equal(git(twin, 'rev-parse', 'work/a'), two); await other.close('a'); assert.equal(await (await tree.open('a')).head(), one); assert.equal(read(dir, 'a.txt'), '原来的那份\n', '那边收拾了，这边还在');
});

test('收拾：上次的临时目录都清掉；人类自己开的目录一个不碰，哪怕它在移动硬盘上、暂时没接上', async () => {
	const { root, tree } = await start(), away = join(folder(), '移动硬盘'), near = join(folder(), '人类的'); git(root, 'worktree', 'add', '-q', '-b', 'x', away); git(root, 'worktree', 'add', '-q', '-b', 'y', near); renameSync(away, `${away}-拔了`);
	let half; await tree.temp('main', async (one) => { half = `${one.dir}-留着`; copyAll(one.dir, half); copyAll(join(root, '.git/worktrees/r'), join(root, '.git/worktrees/r7')); writeFileSync(join(root, '.git/worktrees/r7/gitdir'), join(half, '.git')); put(join(root, '.git/worktrees/r8'), { locked: 'initializing' }); assert.ok(existsSync(half)); mkdirSync(join(root, '.workbench/tmp/w-旧/r'), { recursive: true }); });
	put(join(root, '.workbench/tmp/w-旧'), { 'r/x.txt': '1', 'shut/y.txt': '1' }); if (!WINDOWS) chmodSync(join(root, '.workbench/tmp/w-旧/shut'), 0o500); await tree.cleanup(); assert.deepEqual(readdirSync(join(root, '.workbench/tmp')), [], '不让写的目录也删得掉'); assert.deepEqual(readdirSync(join(root, '.git/worktrees')).sort(), ['work-a', '人类的', '移动硬盘'].sort());
	renameSync(`${away}-拔了`, away); assert.equal(git(away, 'rev-parse', '--abbrev-ref', 'HEAD'), 'x', '接回来还能用'); assert.deepEqual(status(root), []);
});

test('删分支删到一半断电：分支没了，锁还在，下次开始用之前收走；刚留下的、有进程占着的、别人的分支上的，都不碰', async (t) => {
	const { root, tree, cleared } = await start(), heads = join(root, '.git/refs/heads'), left = join(heads, 'work/没了.lock'), others = ['feature.lock', 'workers/x.lock'].map((name) => join(heads, name)); put(heads, { 'feature.lock': '', 'workers/x.lock': '', 'work/没了.lock': '' }); for (const file of [left, ...others]) ago(file, 5 * MINUTE);
	await tree.cleanup(); assert.deepEqual([existsSync(left), ...others.map((file) => existsSync(file))], [false, true, true]); assert.deepEqual(cleared.map((row) => basename(row.lock)), ['没了.lock']); for (const file of others) unlinkSync(file); assert.equal(git(root, 'fsck', '--no-dangling'), '');
	writeFileSync(left, ''); await tree.cleanup(); assert.ok(existsSync(left), '刚留下的，主人可能还在'); const release = hold(t, left); ago(left, 5 * MINUTE); await tree.cleanup(); assert.ok(existsSync(left), '有进程占着'); await release(); ago(left, 5 * MINUTE); await tree.cleanup(); assert.equal(existsSync(left), false); assert.equal(cleared.length, 2);
	await tree.close('a'); rmSync(join(heads, 'work'), { recursive: true, force: true }); await tree.cleanup(); git(root, 'branch', 'work'); await tree.cleanup();
});

test('同一份打开几次都是同一个，同时打开也只建一次；另一处正在里面跑命令，再打开不会把它的现场收拾掉', async () => {
	const root = repo(), tree = new Repo(root, { main: 'main' }); await tree.cleanup(); const [one, two] = await Promise.all([tree.open('a'), tree.open('a')]); assert.equal(one, two); assert.equal(await tree.open('a'), one); assert.equal(git(root, 'worktree', 'list').split('\n').length, 2);
	let seen; const files = await one.contained(async () => { put(one.dir, { 'a.txt': '跑到一半\n', out: '1' }); assert.equal(await tree.open('a'), one); seen = [read(one.dir, 'a.txt'), read(one.dir, 'out')]; }); assert.deepEqual([seen, files], [['跑到一半\n', '1'], ['a.txt', 'out']]); assert.equal(read(one.dir, 'a.txt'), BASE['a.txt']);
	assert.equal(await tree.close('a'), true); const again = await tree.open('a'); assert.notEqual(again, one, '关过再开，是新的一份'); assert.equal(await again.head(), await tree.head()); await assert.rejects(tree.open('../x'), TypeError);
});

test('自己的目录被人删了一部分、全删了：用之前补上；关一份没有的，什么都不会坏', async () => {
	const { root, tree } = await start(); rmSync(join(root, '.workbench'), { recursive: true }); assert.deepEqual(tree.copies(), []); assert.equal(await tree.temp('main', (one) => one.head()), await tree.head()); const copy = await tree.open('a'); assert.equal(read(copy.dir, 'a.txt'), BASE['a.txt']); assert.equal(await tree.close('没有这份'), true); assert.equal(await tree.close('a'), true); assert.equal(await tree.close('a'), true, '再关一次也行'); await tree.close('a', { keep: true });
});

test('收走时没存下来的先存；存不下来就报错，目录留着，不会一起删掉', async () => {
	const { root, tree, dir, book } = await start(); put(dir, { 'b.txt': '没提交的\n' }); writeFileSync(join(root, '.git/refs/heads/work/a.lock'), ''); chmodSync(join(root, '.git/refs/heads/work/a.lock'), 0o444); mkdirSync(join(book, 'HEAD.lock')); await assert.rejects(tree.close('a', { keep: true }), /HEAD\.lock/); assert.equal(read(dir, 'b.txt'), '没提交的\n'); assert.deepEqual(tree.copies(), ['a']);
	rmSync(join(book, 'HEAD.lock'), { recursive: true }); assert.equal(await tree.close('a', { keep: true }), true); assert.equal(git(root, 'show', 'work/a:b.txt'), '没提交的'); assert.equal(git(root, 'log', '-1', '--format=%s', 'work/a'), 'work a: closed, save work in progress'); assert.deepEqual(tree.copies(), []); const again = await tree.open('a'); assert.equal(read(again.dir, 'b.txt'), '没提交的\n', '再打开，内容还在'); await tree.close('a'); assert.equal(git(root, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main');
});

test('删不掉的目录（别的用户建的）：说一声没删干净，别的照样收拾好，不会每次都卡在这里', { skip: WINDOWS ? '用 macOS 的办法模拟' : process.platform !== 'darwin' ? '要有删不掉的文件才试得了' : false }, async () => {
	const { root, tree, dir } = await start(); put(dir, { 'deps/x.js': '1' }); execFileSync('chflags', ['uchg', join(dir, 'deps/x.js')]);
	try { assert.equal(await tree.close('a'), false); assert.equal(git(root, 'worktree', 'list').split('\n').length, 1); assert.equal(git(root, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main'); assert.equal(await tree.temp('main', async (one) => { put(one.dir, { x: '1' }); execFileSync('chflags', ['uchg', join(one.dir, 'x')]); return '做完了'; }), '做完了'); const stuck = readdirSync(join(root, '.workbench/tmp')); assert.equal(stuck.length, 1); await tree.cleanup(); assert.deepEqual(readdirSync(join(root, '.workbench/tmp')), stuck, '清不掉也打得开'); } finally { execFileSync('chflags', ['-R', 'nouchg', root]); }
	assert.equal(await tree.close('a'), true); assert.deepEqual(tree.copies(), []);
});

test('存下来的真的写到了盘上：提交、索引、分支都等落盘才算完；人类自己的 git 设置没有被改', async (t) => {
	const { root, copy, dir } = await start(), log = join(folder(), 'trace'), old = process.env.GIT_TEST_FSYNC; delete process.env.GIT_TEST_FSYNC; process.env.GIT_TRACE2_EVENT = log; t.after(() => { process.env.GIT_TEST_FSYNC = old; delete process.env.GIT_TRACE2_EVENT; });
	const flushed = async (work) => { writeFileSync(log, ''); await work(); const rows = readFileSync(log, 'utf8').split('\n').filter(Boolean).map((row) => JSON.parse(row)); return rows.filter((row) => row.event === 'counter' && row.category === 'fsync' && row.name === 'hardware-flush').reduce((sum, row) => sum + row.count, 0); };
	put(dir, { 'a.txt': '1\n' }); const all = await flushed(() => copy.commit('1')); assert.ok(all >= 3, `暂存、提交、分支各要落一次盘，实际 ${all} 次`); assert.doesNotMatch(git(root, 'config', '--local', '--list'), /fsync|gc\.|maintenance|hookspath|longpaths/i);
});
