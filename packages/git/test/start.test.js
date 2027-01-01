/** 能不能在这里干活：每一种不能的情况都说得清楚，拿不准就交给人类；建仓库不碰不该碰的。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, renameSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, parse, resolve } from 'node:path';
import { Repo } from '../index.js';
import { BASE, folder, git, put, read, repo, status } from './kit.js';

const WINDOWS = process.platform === 'win32', code = async (root, options) => { const probe = await Repo.inspect(root, options); assert.equal(probe.ready, false); assert.ok(probe.why.length > 10, probe.why); return probe.code; };
/** 换一套环境变量跑，跑完换回来。 */
async function under(env, work) { const old = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]])); Object.assign(process.env, env); try { return await work(); } finally { for (const [name, value] of Object.entries(old)) if (value === undefined) delete process.env[name]; else process.env[name] = value; } }
const NOBODY = { GIT_CONFIG_GLOBAL: join(folder(), 'none'), GIT_CONFIG_SYSTEM: join(folder(), 'none'), GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'user.useConfigOnly', GIT_CONFIG_VALUE_0: 'true', EMAIL: '' };

test('能用的：认得出主分支', async () => {
	assert.deepEqual(await Repo.inspect(repo()), { ready: true, main: 'main' }); assert.deepEqual(await Repo.inspect(repo(BASE, { branch: 'master' })), { ready: true, main: 'master' }); assert.deepEqual(await Repo.inspect(repo(BASE, { branch: '主线/一' })), { ready: true, main: '主线/一' }, '只有一个分支，就是它');
	const tagged = repo(); git(tagged, 'tag', 'main'); assert.deepEqual(await Repo.inspect(tagged, { list: true }), { ready: true, main: 'main', branches: ['main'] });
	const two = repo(BASE, { branch: 'develop' }); git(two, 'branch', 'feature'); const probe = await Repo.inspect(two); assert.equal(probe.code, 'no_main'); assert.deepEqual(probe.branches, ['develop', 'feature']); assert.deepEqual(await Repo.inspect(two, { main: 'develop' }), { ready: true, main: 'develop' });
	git(two, 'update-ref', 'refs/remotes/origin/develop', 'HEAD'); git(two, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop'); assert.deepEqual(await Repo.inspect(two), { ready: true, main: 'develop' }, '远端写明了默认分支'); git(two, 'branch', 'main'); git(two, 'branch', 'master'); assert.deepEqual(await Repo.inspect(two), { ready: true, main: 'develop' });
	const gone = await Repo.inspect(two, { main: 'trunk' }); assert.equal(gone.code, 'main_gone'); assert.match(gone.why, /trunk/); assert.deepEqual(gone.branches, ['develop', 'feature', 'main', 'master']);
	const own = repo(BASE, { branch: 'dev' }); git(own, 'branch', 'work/甲'); git(own, 'branch', 'issue/5'); assert.equal(await code(own), 'no_main'); assert.deepEqual(await Repo.inspect(own, { label: 'issue' }).then((row) => row.branches), ['dev', 'work/甲'], '自己建的分支不算');
	const fresh = repo(); git(fresh, 'checkout', '-q', '--orphan', '新的'); assert.deepEqual(await Repo.inspect(fresh), { ready: true, main: 'main' }, '开着一个还没有提交的分支，不等于仓库里没有提交');
});

test('不能用的：目录不在、不是仓库、没有提交、开在别人仓库的子目录里、主分支在别处开着、git 不肯用', async () => {
	const none = folder(); assert.equal(await code(join(none, '没有')), 'no_folder'); put(none, { file: '1' }); assert.equal(await code(join(none, 'file')), 'no_folder'); assert.equal(await code(none), 'no_repo'); git(none, 'init', '-q'); assert.equal(await code(none), 'no_commit');
	const root = repo(); mkdirSync(join(root, 'sub')); const sub = await Repo.inspect(join(root, 'sub')); assert.equal(sub.code, 'not_top'); assert.ok(sub.why.includes(sub.top)); assert.ok(existsSync(join(sub.top, 'README.md')));
	git(root, 'checkout', '-q', '-b', '手头的'); const other = join(folder(), '另开的'); git(root, 'worktree', 'add', '-q', other, 'main'); const away = await Repo.inspect(root); assert.equal(away.code, 'main_elsewhere'); assert.ok(away.at.endsWith('另开的')); assert.deepEqual(await Repo.inspect(other), { ready: true, main: 'main' }, '在那边开就行'); assert.deepEqual(await Repo.inspect(root, { main: '手头的' }), { ready: true, main: '手头的' }, '或者换一个主分支'); renameSync(other, `${other}-没了`); assert.deepEqual(await Repo.inspect(root), { ready: true, main: 'main' }, '那边的目录已经没了，不算');
	const broken = folder(); put(broken, { '.git': 'gitdir: /nowhere/.git/worktrees/x\n' }); assert.equal(await code(broken), 'unusable', '仓库坏了，不能说成没有仓库，再建一个'); const bare = folder(); git(bare, 'init', '-q', '--bare'); assert.equal(await code(bare), 'unusable');
	await under({ GIT_TEST_ASSUME_DIFFERENT_OWNER: '1' }, async () => { const probe = await Repo.inspect(repo()); assert.equal(probe.code, 'unusable', '是别的用户建的，git 不肯用'); assert.match(probe.why, /safe\.directory/, '怎么办，git 自己说得很清楚'); });
	assert.equal(await code(parse(resolve('.')).root), 'too_wide'); if (!existsSync(join(homedir(), '.git'))) assert.equal(await code(homedir()), 'too_wide');
	await under({ PATH: folder(), Path: folder() }, async () => { assert.equal(await code(root), 'no_git'); }); await under(NOBODY, async () => { const bald = folder(); assert.equal(await code(bald), 'no_identity', '先设好身份，才建得了仓库'); await assert.rejects(Repo.create(bald), /ident|email|name/i); assert.deepEqual(readdirSync(bald), [], '建不成就什么都别留下'); });
});

test('路径里有链接、大小写写得不一样、有空格和引号：认得出是同一个目录', async (t) => {
	const root = repo(), at = join(folder(), "带 空格's 目录"); renameSync(root, at); assert.deepEqual(await Repo.inspect(at), { ready: true, main: 'main' }); const tree = new Repo(at, { main: 'main' }); await tree.cleanup(); const copy = await tree.open('a'); put(copy.dir, { 'a.txt': '1\n' }); await copy.commit('1'); await tree.close('a'); assert.deepEqual(status(at), []);
	try { symlinkSync(at, `${at}-链接`, 'junction'); } catch { t.diagnostic('这里建不了链接'); return; }
	assert.deepEqual(await Repo.inspect(`${at}-链接`), { ready: true, main: 'main' }); const linked = new Repo(`${at}-链接`, { main: 'main' }); await linked.cleanup(); const two = await linked.open('b'); put(two.dir, { 'b.txt': '1\n' }); await two.commit('1'); assert.deepEqual((await new Repo(at, { main: 'main' })).copies(), ['b']); assert.equal(await (await new Repo(at, { main: 'main' }).open('b')).head(), await two.head(), '从哪条路径进来都是同一份'); await linked.close('b'); assert.equal(git(at, 'worktree', 'list').split('\n').length, 1);
	const upper = at.toUpperCase(); if (existsSync(upper)) assert.deepEqual(await Repo.inspect(upper), { ready: true, main: 'main' });
});

test('建仓库：先看会收哪些文件，看的时候什么都不写；建好以后自己的目录不会混进去', async () => {
	const root = folder(); put(root, { '密钥.env': 'x', 'a.js': '1', 'deps/x.js': '1', '.workbench/hub.db': 'x', '.gitignore': 'deps/' }); mkdirSync(join(root, '里面的仓库')); git(join(root, '里面的仓库'), 'init', '-q'); put(root, { '里面的仓库/x': '1' });
	if (!WINDOWS) chmodSync(root, 0o555); try { assert.deepEqual((await Repo.preview(root)).sort(), ['.gitignore', 'a.js', '密钥.env']); } finally { if (!WINDOWS) chmodSync(root, 0o755); } assert.equal(existsSync(join(root, '.git')), false, '只是看看，还没有建');
	await under({ GIT_CONFIG_COUNT: '2', GIT_CONFIG_KEY_0: 'user.name', GIT_CONFIG_VALUE_0: '李四', GIT_CONFIG_KEY_1: 'user.email', GIT_CONFIG_VALUE_1: 'li@example.com' }, async () => {
		await Repo.create(root); assert.deepEqual(git(root, 'ls-files').split('\n').sort(), ['.gitignore', 'a.js', '密钥.env']); assert.equal(read(root, '.gitignore'), 'deps/\n.workbench/\n', '原来最后一行没有换行，也不会连在一起'); assert.equal(git(root, 'log', '--format=%an %s'), '李四 Initial commit'); assert.deepEqual(await Repo.inspect(root), { ready: true, main: 'main' });
		put(root, { 'half.txt': '没写完\n' }); await Repo.create(root); assert.deepEqual(status(root).filter((row) => !row.includes('仓库')), ['?? half.txt'], '已经有提交了，什么都不动'); git(root, 'checkout', '-q', '--orphan', '新的'); await Repo.create(root); assert.equal(git(root, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main', '开着一个空分支也不动');
		const mine = folder(); git(mine, 'init', '-q', '-b', 'trunk'); put(mine, { x: '1' }); await Repo.create(mine); assert.deepEqual(await Repo.inspect(mine), { ready: true, main: 'trunk' }, '人类自己起的名字照用'); const named = folder(); put(named, { '.gitignore': '/.team/\n' }); await Repo.create(named, { home: 'team', main: '主线' }); assert.equal(git(named, 'symbolic-ref', '--short', 'HEAD'), '主线'); assert.equal(read(named, '.gitignore'), '/.team/\n', '已经写了的不重复写');
		const empty = folder(); await Repo.create(empty); assert.deepEqual(await Repo.inspect(empty), { ready: true, main: 'main' }, '空目录也建得成');
	});
});

test('名字：能当文件名、能当分支名的才收，在哪个系统上都行', async () => {
	const tree = new Repo(repo(), { main: 'main', home: 'team', label: '任务' }); for (const name of [1, 'a', 'login-页面_2.0', '甲乙', 'über', '한국어', 'a.b']) assert.ok(tree.path(name).endsWith(`任务-${name}`), name);
	for (const name of ['', '.', '..', '../x', 'a/b', 'a\\b', '-x', '.x', 'x.', 'a..b', 'x.lock', 'X.LOCK', 'a b', 'a\nb', 'a:b', 'a*', '~', 'con', 'NUL', 'com1.txt', '\u0000', null, undefined, {}, ['a']]) assert.throws(() => tree.path(name), TypeError, JSON.stringify(name));
	assert.throws(() => new Repo(tree.root, { main: 'main', home: '../外面' }), TypeError); assert.throws(() => new Repo(tree.root, { main: 'main', label: 'a/b' }), TypeError); await assert.rejects(Repo.inspect(tree.root, { label: '-x' }), TypeError);
	const copy = await tree.open('甲乙'); assert.ok(copy.dir.endsWith(join('.team', 'wt', '任务-甲乙'))); assert.equal(git(tree.root, 'branch', '--list', '任务/*').trim().replace(/^\+ /, ''), '任务/甲乙'); await tree.keep('甲乙', '1-1', await copy.head()); assert.equal(git(tree.root, 'for-each-ref', '--format=%(refname)', 'refs/team/'), 'refs/team/任务-甲乙/1-1'); await assert.rejects(tree.keep('甲乙', 'a/../b', 'HEAD'), TypeError); await tree.close('甲乙'); assert.equal(git(tree.root, 'for-each-ref', '--format=%(refname)'), 'refs/heads/main');
});

test('已有空仓库：首次提交不能盖掉部分暂存内容，不能带入强制暂存的内部文件', async () => {
	for (const file of ['draft', '.workbench/private']) {
		const root = folder(); git(root, 'init', '-q', '-b', 'main'); put(root, { [file]: 'staged' }); git(root, 'add', '-f', file);
		if (file === 'draft') put(root, { draft: 'edited' });
		const index = git(root, 'ls-files', '-s'); await assert.rejects(Repo.create(root), /index|staged/);
		assert.equal(git(root, 'ls-files', '-s'), index); assert.equal(git(root, 'show', `:${file}`), 'staged'); assert.equal(read(root, '.gitignore'), null);
	}
});

test('建仓前同名文件内容改变、上次没列出的文件出现，旧清单失效；不把 .gitignore 写到链接之外', async t => {
	const root = folder(); put(root, { x:'one' }); const expected = await Repo.preview(root, { fingerprints:true }); put(root, { x:'two' });
	await assert.rejects(Repo.create(root, { expected }), /changed/); assert.equal(existsSync(join(root,'.git')), false);
	put(root, { x:'one', more:'other' }); await assert.rejects(Repo.create(root, { expected }), /changed/);
	const outside = folder(); put(outside,{ other:'private' }); try { symlinkSync(join(outside,'other'),join(root,'.gitignore')); } catch { t.diagnostic('没有创建文件链接的权限'); return; }
	await assert.rejects(Repo.create(root), /symbolic link/); assert.equal(read(outside,'other'),'private');
});
