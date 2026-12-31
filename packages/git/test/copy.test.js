/** 一份工作目录里会碰到的事：各种冲突、收不进来的文件、跑坏了的命令、切到别的分支、退回和重来。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Repo } from '../index.js';
import { BASE, git, put, read, repo, status } from './kit.js';

const WINDOWS = process.platform === 'win32';
/** 一个仓库，里面开好一份。 */
async function start(files = BASE) { const root = repo(files), tree = new Repo(root, { main: 'main' }); await tree.cleanup(); const copy = await tree.open('a'); return { root, tree, copy, dir: copy.dir }; }
/** 主分支往前走一步。 */
async function ahead(tree, files, title = '主分支的改动') { const from = await tree.head(), to = await tree.temp(from, (one) => { put(one.dir, files); return one.commit(title); }); assert.equal(await tree.advance(from, to), true); await tree.catchUp(); return to; }

test('各种冲突：哪些有标记，哪些只能先留下一边、留的是哪边，说得清楚；合过以后不会再冒出来', async () => {
	const many = Array.from({ length: 30 }, (_, n) => `${n}\n`).join(''), { tree, copy, dir } = await start({ ...BASE, 'text.txt': '一\n', 'pic.bin': 'x\0y', 'gone-there.txt': '旧\n', 'gone-here.txt': '旧\n', 'moved.txt': many, 'same.txt': '旧\n', 'd/a.txt': '甲\n', 'd/b.txt': '乙\n' });
	put(dir, { 'text.txt': '这边\n', 'pic.bin': 'x\0这边', 'gone-there.txt': '这边改的\n', 'gone-here.txt': null, 'both.txt': '这边新建\n', 'moved.txt': null, 'here.txt': many, 'same.txt': '一样\n', 'd/c.txt': '丙\n' });
	await ahead(tree, { 'text.txt': '那边\n', 'pic.bin': 'x\0那边', 'gone-there.txt': null, 'gone-here.txt': '那边改的\n', 'both.txt': '那边新建\n', 'moved.txt': null, 'there.txt': many, 'same.txt': '一样\n', d: null, 'e/a.txt': '甲\n', 'e/b.txt': '乙\n' });
	const rows = Object.fromEntries((await copy.sync()).map((row) => [row.file, row.kind])); assert.deepEqual(rows, { 'text.txt': 'marked', 'both.txt': 'marked', 'pic.bin': 'both', 'gone-there.txt': 'deleted_there', 'gone-here.txt': 'deleted_here', 'moved.txt': 'moved', 'here.txt': 'moved', 'there.txt': 'moved', 'e/c.txt': 'moved' });
	assert.match(read(dir, 'text.txt'), /^<{7} HEAD\n这边\n={7}\n那边\n>{7} /); assert.equal(read(dir, 'pic.bin'), 'x\0这边'); assert.equal(read(dir, 'gone-there.txt'), '这边改的\n'); assert.equal(read(dir, 'gone-here.txt'), '那边改的\n'); assert.equal(read(dir, 'here.txt'), many); assert.equal(read(dir, 'there.txt'), many); assert.equal(read(dir, 'e/c.txt'), '丙\n');
	assert.deepEqual(status(dir), [], '合完就提交了'); assert.deepEqual((await copy.sync()).map((row) => row.file).sort(), ['both.txt', 'text.txt'], '标记还在的，再问还说；别的不再提');
	put(dir, { 'text.txt': '两边都要\n' }); assert.deepEqual((await copy.sync()).map((row) => row.file), ['both.txt']); put(dir, { 'both.txt': '定了\n' }); assert.deepEqual(await copy.sync(), []); assert.deepEqual(await copy.sync(), []);
});

test('试合并：有冲突就说是哪些，主分支不受影响；两边改得一样，不算冲突', async () => {
	const { tree, copy, dir } = await start(); put(dir, { 'a.txt': '这边\n' }); const mine = await copy.commit('这边'), now = await ahead(tree, { 'a.txt': '那边\n' });
	assert.deepEqual(await tree.temp(now, (one) => one.merge(mine, '合')), [{ file: 'a.txt', kind: 'marked' }]);
	const same = await ahead(tree, { 'a.txt': '这边\n' }); await tree.temp(same, async (one) => { assert.deepEqual(await one.merge(mine, '合'), []); assert.notEqual(await one.head(), same, '照样是一次合并'); });
	assert.equal(await tree.head(), same); assert.equal(await tree.contains(mine), false);
});

test('文件里本来就写着像冲突标记的文字：没有冲突就不算', async () => {
	const { tree, copy, dir } = await start({ ...BASE, 'guide.md': '<<<<<<< HEAD\n教程里的例子\n>>>>>>> 那边\n' }); put(dir, { 'guide.md': '<<<<<<< HEAD\n改了改\n>>>>>>> 那边\n' }); await ahead(tree, { 'a.txt': '那边\n' }); assert.deepEqual(await copy.sync(), []);
	put(dir, { 'long.txt': `${'<'.repeat(20)} 长的标记\n`, 'eol.txt': 'x\r\n<<<<<<< HEAD\r\n' }); assert.deepEqual(copy.markers(['guide.md', 'long.txt', 'eol.txt', 'a.txt', '没有这个文件']), ['guide.md', 'long.txt', 'eol.txt']);
});

test('目录里另有仓库：其余的照样存下来，说清是哪个收不进来；它的内容一个字都不丢，跑完命令也不丢', async () => {
	const { copy, dir } = await start(), nest = (name, commit) => { mkdirSync(join(dir, name), { recursive: true }); git(join(dir, name), 'init', '-q'); put(join(dir, name), { 'x.txt': '里面的\n' }); if (commit) { git(join(dir, name), 'add', '-A'); git(join(dir, name), '-c', 'user.name=a', '-c', 'user.email=a@b', 'commit', '-qm', 'x'); } };
	nest('有 提交的', true); nest("深/it's 空的", false); put(dir, { 'a.txt': '改了\n', 'new.txt': '新的\n' });
	const sha = await copy.commit('存'); assert.deepEqual(copy.left.sort((a, b) => a.file.localeCompare(b.file)), [{ file: '有 提交的/', why: 'repository' }, { file: "深/it's 空的/", why: 'repository' }].sort((a, b) => a.file.localeCompare(b.file)));
	assert.deepEqual(git(dir, 'diff', '--name-only', `${sha}~1`, sha).split('\n').sort(), ['a.txt', 'new.txt']); assert.doesNotMatch(git(dir, 'ls-files', '-s'), /^160000/m, '不能只记一个编号，里面的内容谁都拿不到');
	assert.deepEqual(await copy.contained(async () => { put(dir, { 'junk.txt': 'x', '深/垃圾.txt': 'x' }); }), ['junk.txt', '深/']); assert.deepEqual(await copy.contained(async () => {}), [], '原来就在的，不算是命令弄出来的'); for (const name of ['有 提交的', "深/it's 空的"]) assert.equal(read(dir, `${name}/x.txt`), '里面的\n'); assert.equal(existsSync(join(dir, 'junk.txt')), false);
	put(dir, { '有 提交的/.git': null, '深': null }); await copy.commit('去掉里面的 .git 以后'); assert.deepEqual(copy.left, []); assert.match(git(dir, 'ls-files'), /有 提交的\/x\.txt/);
	mkdirSync(join(dir, 'again')); git(join(dir, 'again'), 'init', '-q'); await copy.reset(sha); assert.deepEqual(readdirSync(dir).sort(), ['.git', '.gitignore', 'README.md', 'a.txt', 'new.txt', 'src'], '退回去就不留了');
});

test('没有权限读的文件：其余的照样存下来，说清是哪个', { skip: WINDOWS || process.getuid?.() === 0 ? '这里拦不住读' : false }, async () => {
	const { copy, dir } = await start(); put(dir, { '锁着 的.txt': '秘密\n', 'a.txt': '改了\n', 'src/core.js': '改了\n' }); for (const file of ['锁着 的.txt', 'src/core.js']) chmodSync(join(dir, file), 0);
	await copy.commit('存'); assert.deepEqual(copy.left.map((row) => [row.file, row.why]).sort(), [['src/core.js', 'unreadable'], ['锁着 的.txt', 'unreadable']]); assert.equal(git(dir, 'show', 'HEAD:a.txt'), '改了');
	assert.deepEqual(await copy.contained(async () => { put(dir, { junk: 'x' }); }), ['junk']); for (const file of ['锁着 的.txt', 'src/core.js']) chmodSync(join(dir, file), 0o644); assert.equal(read(dir, '锁着 的.txt'), '秘密\n'); await copy.commit('再存'); assert.deepEqual(copy.left, []); assert.equal(git(dir, 'show', 'HEAD:锁着 的.txt'), '秘密');
});

test('跑完命令退回原样：改过的、删掉的、新建的都算，依赖和缓存不动；命令出错，错误照样往外报，目录也照样退回', async () => {
	const { copy, dir } = await start(); put(dir, { 'a.txt': '没提交的\n', 'n/ew.txt': '新的\n', 'deps/old.js': '1' });
	const made = await copy.contained(async () => { put(dir, { 'a.txt': '乱\n', 'README.md': null, 'n/ew.txt': '乱\n', 'out/1/2.txt': 'x', '[a].txt': 'x', 'deps/new.js': '2' }); }); assert.deepEqual(made, ['README.md', '[a].txt', 'a.txt', 'n/ew.txt', 'out/']);
	assert.deepEqual([read(dir, 'a.txt'), read(dir, 'README.md'), read(dir, 'n/ew.txt'), read(dir, 'deps/new.js')], ['没提交的\n', BASE['README.md'], '新的\n', '2']); assert.equal(existsSync(join(dir, 'out')), false); assert.deepEqual(await copy.contained(async () => {}), []);
	await assert.rejects(copy.contained(async () => { put(dir, { 'a.txt': '乱\n', junk: 'x' }); throw new Error('命令起不来'); }), /命令起不来/); assert.equal(read(dir, 'a.txt'), '没提交的\n'); assert.equal(existsSync(join(dir, 'junk')), false);
});

test('命令把目录里的 .git 删了、换了：照样认得自己是谁；人类的目录、分支、暂存的内容一点都不受影响', async () => {
	for (const how of ['删掉', '另建一个', '写坏']) {
		const { root, tree, copy, dir } = await start(), head = await tree.head(); put(root, { 'a.txt': '人类改到一半\n', 'README.md': '人类暂存的\n', '新.txt': '人类新建的\n' }); git(root, 'add', 'README.md'); const before = status(root); put(dir, { 'a.txt': '干活的改的\n' });
		const spoil = async () => { put(dir, { '.git': null, junk: 'x' }); if (how === '另建一个') git(dir, 'init', '-q'); if (how === '写坏') put(dir, { '.git': '乱写\n' }); };
		assert.deepEqual(await copy.contained(spoil), ['junk']); assert.equal(read(dir, 'a.txt'), '干活的改的\n'); const sha = await copy.commit('照样存得下来'); await copy.reset(sha); await copy.sync(); await copy.restart(); await copy.reset(sha);
		assert.equal(git(root, 'rev-parse', 'work/a'), sha); assert.equal(await tree.head(), head); assert.deepEqual(status(root), before); assert.equal(read(root, 'a.txt'), '人类改到一半\n'); assert.equal(read(root, 'README.md'), '人类暂存的\n');
		await spoil(); const again = await new Repo(root, { main: 'main' }).open('a'); assert.equal(await again.head(), sha); assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'work/a', '再打开时修好，跑的程序也认得'); assert.equal(read(dir, 'a.txt'), '干活的改的\n');
	}
});

test('命令自己也用 git：它暂存的、提交的、合到一半的、切走的分支，跑完都退回去；人类和别人的分支不受影响', async () => {
	const { root, tree, copy, dir } = await start(), other = await tree.open('b'); put(other.dir, { 'b.txt': '乙的\n' }); const hers = await other.commit('乙'); put(dir, { 'a.txt': '存过的\n' }); await copy.commit('存过的'); put(dir, { 'a.txt': '改到一半\n', '新.txt': '新的\n' }); const want = [await copy.head(), await copy.tree()], before = [await tree.head(), status(root)];
	const it = (...args) => git(dir, '-c', 'user.name=脚本', '-c', 'user.email=x@example.com', ...args), ways = {
		'全部暂存，再藏起来': () => { it('add', '-A'); it('stash'); }, 只暂存一部分: () => { put(dir, { 'a.txt': '它改的\n' }); it('add', 'a.txt'); it('rm', '-q', '--cached', 'README.md'); }, 提交了: () => { put(dir, { 'a.txt': '它改的\n' }); it('commit', '-qam', '发布'); it('commit', '-q', '--allow-empty', '-m', '再来'); },
		开了新分支: () => { it('checkout', '-q', '-b', '发布用'); it('commit', '-q', '--allow-empty', '-m', '在新分支上'); }, 停在某个提交上: () => { it('checkout', '-q', '--detach', '-f', hers); }, 合到一半: () => { it('stash', '-u'); put(dir, { 'b.txt': '甲的\n' }); it('add', '-A'); it('commit', '-qm', '冲突'); assert.throws(() => it('merge', '-q', hers)); }, 把自己的分支删了: () => { it('checkout', '-q', '--orphan', '空的'); it('branch', '-D', 'work/a'); }, 索引写坏了: () => { writeFileSync(join(root, '.git/worktrees/work-a/index'), '坏的'); },
	};
	utimesSync(join(dir, 'README.md'), new Date(5000), new Date(5000)); await copy.tree();
	for (const [how, work] of Object.entries(ways)) {
		await copy.contained(async () => work()); if (how !== '合到一半' && !how.startsWith('停在')) assert.equal(statSync(join(dir, 'README.md')).mtimeMs, 5000, `${how}：没变过的文件不重写`); else { utimesSync(join(dir, 'README.md'), new Date(5000), new Date(5000)); await copy.tree(); } assert.deepEqual([await copy.head(), await copy.tree()], want, how); assert.equal(git(dir, 'rev-parse', '--abbrev-ref', 'HEAD'), 'work/a', how); assert.deepEqual([read(dir, 'a.txt'), read(dir, '新.txt'), read(dir, 'b.txt')], ['改到一半\n', '新的\n', null], how); assert.deepEqual([await tree.head(), status(root), await other.head()], [...before, hers], how);
	}
	const sha = await copy.commit('接着做'); assert.equal(git(root, 'log', '-1', '--format=%p', sha).split(' ').length, 1, '不是一次合并'); assert.equal(git(root, 'rev-parse', 'work/a'), sha);
	await tree.temp('main', async (one) => { const at = await one.head(); await one.contained(async () => { git(one.dir, 'checkout', '-q', '-b', '临时的'); git(one.dir, 'commit', '-q', '--allow-empty', '-m', 'x'); }); assert.equal(await one.head(), at, '用完就扔的目录也一样'); });
});

test('整个目录都被删了：报错，不会做到人类的仓库里去；再打开就从自己的分支重新取出来', async () => {
	const { root, tree, copy, dir } = await start(); put(dir, { 'a.txt': '存过的\n' }); const sha = await copy.commit('存过的'); put(root, { 'a.txt': '人类改到一半\n' }); const before = status(root); rmSync(dir, { recursive: true });
	for (const work of [() => copy.commit('x'), () => copy.reset(sha), () => copy.contained(async () => {}), () => copy.sync(), () => copy.changed(sha)]) await assert.rejects(work(), /work-a does not exist/); assert.deepEqual(status(root), before);
	const again = await tree.open('a'); assert.equal(await again.head(), sha); assert.equal(read(dir, 'a.txt'), '存过的\n');
});

test('没有改动就不提交；说明里有引号、换行、以 # 开头都行；先存一下不用写说明', async () => {
	const { copy, dir } = await start(), before = await copy.head(); assert.equal(await copy.commit('没有改动'), before); assert.equal(await copy.base(), before);
	put(dir, { 'a.txt': '1\n' }); await copy.commit('# 标题 "引号" $HOME `x`\n\n第二段'); assert.equal(git(dir, 'log', '-1', '--format=%B'), '# 标题 "引号" $HOME `x`\n\n第二段'); put(dir, { 'a.txt': '2\n' }); await copy.commit(); assert.equal(git(dir, 'log', '-1', '--format=%s'), 'work a: save work in progress');
	put(dir, { 'a.txt': BASE['a.txt'] }); const back = await copy.commit('改回去'); assert.notEqual(back, before); assert.equal(await copy.diff(), ''); assert.deepEqual(await copy.changed(before), []);
});

test('有人在这里切到了别的分支、主分支、某个提交：存下来的仍然进自己的分支，别人的分支一动不动', async () => {
	const { root, tree, copy, dir } = await start(), main = await tree.head(); git(root, 'checkout', '-q', '-b', '人类的'); put(dir, { 'a.txt': '第一步\n' }); const first = await copy.commit('第一步');
	for (const [at, text] of [['main', '在主分支上改的\n'], ['另一个', '在别的分支上改的\n']]) {
		git(dir, 'checkout', '-q', ...(at === 'main' ? [at] : ['-b', at, 'main'])); put(dir, { 'b.txt': text }); const sha = await copy.commit('存'); assert.equal(git(dir, 'symbolic-ref', '--short', 'HEAD'), 'work/a'); assert.equal(git(root, 'rev-parse', 'work/a'), sha); assert.equal(await tree.head(), main); assert.equal(git(root, 'rev-parse', at), main); assert.equal(git(dir, 'show', 'HEAD:b.txt'), text.trim());
	}
	git(dir, 'checkout', '-q', '--detach'); put(dir, { 'c.txt': '脚本自己提交的\n' }); git(dir, 'add', '-A'); git(dir, 'commit', '-qm', '脚本的提交'); const loose = git(dir, 'rev-parse', 'HEAD'); put(dir, { 'd.txt': '1\n' }); await copy.commit('接着'); assert.equal(git(dir, 'rev-parse', 'work/a~1'), loose, '没在分支上时提交的，也接了进来');
	git(dir, 'checkout', '-q', '--detach', first); assert.equal(await copy.commit('回到旧的看看'), git(root, 'rev-parse', 'work/a')); git(dir, 'checkout', '-q', '--orphan', 'x'); await copy.commit('连提交都没有的分支'); assert.equal(git(dir, 'symbolic-ref', '--short', 'HEAD'), 'work/a');
});

test('退回一部分：原来有的回到原样，没有的删掉，文件和目录互换过也行，别的不动', async () => {
	const { copy, dir } = await start({ ...BASE, x: '原来是文件\n', 'y/z.txt': '原来是目录\n', '[a].txt': '方括号\n', 'a[b].txt': '1\n' }), from = await copy.head();
	put(dir, { x: null, 'x/1.txt': '新\n', y: null }); writeFileSync(join(dir, 'y'), '新\n'); put(dir, { '[a].txt': '改\n', 'a.txt': '要留下的\n', '新 的.txt': '新\n', 'a[b].txt': null }); await copy.commit('都改了');
	const files = await copy.changed(from); assert.deepEqual(files, ['[a].txt', 'a.txt', 'a[b].txt', 'x', 'x/1.txt', 'y', 'y/z.txt', '新 的.txt']); await copy.restore(from, files.filter((file) => file !== 'a.txt'));
	assert.deepEqual(await copy.changed(from), ['a.txt']); assert.equal(read(dir, 'x'), '原来是文件\n'); assert.equal(read(dir, 'y/z.txt'), '原来是目录\n'); assert.equal(read(dir, '[a].txt'), '方括号\n'); assert.equal(existsSync(join(dir, '新 的.txt')), false); await copy.restore(from, []); assert.equal(read(dir, 'a.txt'), '要留下的\n');
	put(dir, Object.fromEntries(Array.from({ length: 450 }, (_, n) => [`many/${n}.txt`, 'x']))); await copy.restore(from, await copy.changed(from)); assert.deepEqual(await copy.changed(from), [], '几百个文件一起退');
});

test('刚新建、谁都还没看过的文件，也退得掉', async () => {
	const { copy, dir } = await start(), head = await copy.head(); put(dir, { 'x.txt': '新建的\n', 'y.txt': '新建的\n' }); await copy.restore(head, ['x.txt']); assert.deepEqual([existsSync(join(dir, 'x.txt')), read(dir, 'y.txt')], [false, '新建的\n']);
});

test('重来：内容和主分支一样，以前做过的还在历史里；没提交的也先存下来', async () => {
	const { tree, copy, dir } = await start(); put(dir, { 'a.txt': '第一次\n' }); const first = await copy.commit('第一次'); put(dir, { 'b.txt': '没提交的\n' }); const main = await ahead(tree, { 'README.md': '主分支新的\n' });
	await copy.restart(); assert.deepEqual(await copy.changed(main), []); assert.equal(existsSync(join(dir, 'b.txt')), false); assert.equal(await tree.contains(await copy.head()), false); for (const sha of [first, main]) git(dir, 'merge-base', '--is-ancestor', sha, 'HEAD'); assert.equal(git(dir, 'show', 'HEAD~1:b.txt'), '没提交的', '没提交的也找得回来');
	assert.equal(await copy.diff(), ''); assert.deepEqual(await copy.sync(), [], '再同步没有冲突'); assert.equal(git(dir, 'log', '-1', '--format=%s'), 'work a: start again from main');
});

test('编号一样内容就一样：和路过了哪些步骤无关，忽略名单里的不算', async () => {
	const { copy, dir } = await start(), empty = await copy.tree(); put(dir, { 'a.txt': '改\n' }); const one = await copy.tree(); assert.notEqual(one, empty); await copy.commit('存'); assert.equal(await copy.tree(), one); put(dir, { 'deps/x.js': '1' }); assert.equal(await copy.tree(), one); put(dir, { 'a.txt': BASE['a.txt'] }); assert.equal(await copy.tree(), empty);
});
