/** 人类自己的目录：合进主分支的内容要更新过来，人类自己的改动一个字都不能丢。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, chmodSync, closeSync, existsSync, ftruncateSync, openSync, readdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Repo } from '../index.js';
import { BASE, git, put, read, repo, script, status } from './kit.js';

const WINDOWS = process.platform === 'win32';
/** 名字里有制表符、星号、引号的文件，Windows 上建不出来。 */
const TAB = WINDOWS ? '带 空格 制表.md' : '带 空格\t制表.md', STAR = WINDOWS ? '[a]' : '[a]*', QUOTE = WINDOWS ? '带 空格 引号.txt' : '带 空格 "引号".txt';
const lockOf = (root) => join(root, '.git', 'index.lock');
async function open(files) { const root = repo(files), tree = new Repo(root, { main: 'main' }); await tree.cleanup(); return { root, tree, from: await tree.head() }; }
/** 从某个提交往前走一步，返回新的提交。主分支先不动。 */
const next = (tree, from, files, drop = []) => tree.temp(from, (copy) => { for (const file of drop) rmSync(join(copy.dir, file), { recursive: true }); put(copy.dir, files); return copy.commit('改动'); });

test('人类改过、暂存过、删掉、自己新建的文件一律不碰，其余更新；文件名带方括号也不会误伤别的文件；再来一次什么都不变', async () => {
	const { root, tree, from } = await open({ ...BASE, 'a.txt': '旧\n', 'b.txt': '旧\n', 'c.txt': '旧\n', 'd.txt': '旧\n', 'gone.txt': '旧\n', 'gone2.txt': '旧\n', 'dir/x.txt': '旧\n', 'swap/y.txt': '旧\n', 'mixed/z.txt': '旧\n', '[i].txt': '旧\n', 'i.txt': '旧\n' });
	const middle = await next(tree, from, { 'a.txt': '中间\n' }), to = await next(tree, middle, { 'a.txt': '新\n', 'b.txt': '新\n', 'c.txt': '新\n', 'd.txt': '新\n', '[i].txt': '新\n', 'new.txt': '新\n', 'same.txt': '新\n', 'fresh/n.txt': '新\n', swap: '变成文件了\n', mixed: '变成文件了\n' }, ['gone.txt', 'gone2.txt', 'dir', 'swap', 'mixed']);
	put(root, { 'b.txt': '人类改的\n', 'c.txt': '人类暂存的\n', 'gone2.txt': '人类改的\n', 'new.txt': '人类新建的\n', 'same.txt': '新\n', 'i.txt': '人类改的\n', 'mixed/own.txt': '人类放的\n' }); git(root, 'add', 'c.txt'); unlinkSync(join(root, 'd.txt'));
	assert.equal(await tree.advance(from, middle), true); assert.equal(await tree.advance(middle, to), true, '这边还没更新，主分支又前进了一次'); assert.equal(await tree.advance(from, to), false, '主分支已经不在 from 上');
	assert.deepEqual(Object.keys(await tree.dirty()).sort(), ['b.txt', 'c.txt', 'd.txt', 'gone2.txt', 'i.txt', 'mixed/own.txt', 'new.txt'], '还没更新的旧文件，不能算成人类改的');
	const kept = await new Repo(root, { main: 'main' }).catchUp(); assert.deepEqual(kept.sort(), ['b.txt', 'c.txt', 'd.txt', 'gone2.txt', 'mixed', 'new.txt'].sort());
	for (const [file, body] of Object.entries({ 'a.txt': '新\n', '[i].txt': '新\n', 'same.txt': '新\n', 'fresh/n.txt': '新\n', swap: '变成文件了\n', 'b.txt': '人类改的\n', 'c.txt': '人类暂存的\n', 'gone2.txt': '人类改的\n', 'new.txt': '人类新建的\n', 'i.txt': '人类改的\n', 'mixed/own.txt': '人类放的\n' })) assert.equal(read(root, file), body, file);
	for (const file of ['gone.txt', 'dir', 'd.txt']) assert.equal(existsSync(join(root, file)), false, file);
	const now = status(root); assert.deepEqual(now, [' D d.txt', ' D mixed', ' M b.txt', ' M i.txt', ' M new.txt', '?? gone2.txt', '?? mixed/own.txt', 'M  c.txt'].sort()); assert.deepEqual(await tree.catchUp(), []); assert.deepEqual(status(root), now);
});

test('人类改过的文件挡住了要更新的路径：保持原样，其余照常更新，不会每次都重试', async () => {
	const { root, tree, from } = await open({ ...BASE, swap: '旧\n', 'dir/x.txt': '旧\n', 'a.txt': '旧\n' }), to = await next(tree, from, { 'swap/y.txt': '新\n', dir: '变成文件了\n', 'a.txt': '新\n' }, ['swap', 'dir']);
	put(root, { swap: '人类改的\n', 'dir/x.txt': '人类改的\n' }); assert.equal(await tree.advance(from, to), true);
	assert.deepEqual((await tree.catchUp()).sort(), ['dir', 'dir/x.txt', 'swap', 'swap/y.txt']); assert.equal(read(root, 'swap'), '人类改的\n'); assert.equal(read(root, 'dir/x.txt'), '人类改的\n'); assert.equal(read(root, 'a.txt'), '新\n'); assert.deepEqual(await tree.catchUp(), [], '已经处理完，不再重试');
});

test('只改了文件名的大小写：分不清大小写的磁盘上也不会把文件弄丢', async () => {
	const { root, tree, from } = await open({ ...BASE, 'Foo.txt': '一样\n' });
	const to = await tree.temp(from, async (copy) => { rmSync(join(copy.dir, 'Foo.txt')); put(copy.dir, { 'foo.txt': '一样\n' }); git(copy.dir, 'rm', '-q', '--cached', 'Foo.txt'); git(copy.dir, 'add', 'foo.txt'); git(copy.dir, 'commit', '-qm', '改名'); return copy.head(); });
	assert.deepEqual(git(root, 'diff', '--name-status', '--no-renames', from, to).split('\n'), ['D\tFoo.txt', 'A\tfoo.txt']); assert.equal(await tree.advance(from, to), true); assert.deepEqual(await tree.catchUp(), []); assert.equal(read(root, 'foo.txt'), '一样\n'); assert.deepEqual(status(root), []);
});

test('人类切到了别的分支：不动他的文件；切回来以后照常更新', async () => {
	const { root, tree, from } = await open({ ...BASE, 'a.txt': '旧\n' }), to = await next(tree, from, { 'a.txt': '新\n' });
	git(root, 'checkout', '-q', '-b', '人类的分支'); assert.equal(await tree.advance(from, to), true); assert.deepEqual(await tree.catchUp(), []); assert.equal(read(root, 'a.txt'), '旧\n');
	git(root, 'checkout', '-q', 'main'); assert.equal(read(root, 'a.txt'), '新\n'); assert.deepEqual(await tree.catchUp(), []); assert.deepEqual(status(root), []);
	const more = await next(tree, to, { 'a.txt': '更新\n' }); assert.equal(await tree.advance(to, more), true); git(root, 'checkout', '-q', '--detach', to); assert.deepEqual(await tree.catchUp(), []); assert.equal(read(root, 'a.txt'), '新\n', '停在某个提交上看，也不动'); git(root, 'checkout', '-q', '-f', 'main'); assert.deepEqual(await tree.catchUp(), []); assert.deepEqual([read(root, 'a.txt'), status(root)], ['更新\n', []]);
});

test('把人类没提交的收进主分支：改过、暂存过、删掉、新建的都算，忽略的和自己放东西的目录不算；别人刚合进来的不会被退回去', async () => {
	const { root, tree, from } = await open({ ...BASE, 'a.txt': '旧\n', 'b.txt': '旧\n', 'gone.txt': '旧\n' }), to = await next(tree, from, { 'a.txt': '别人的\n' }); assert.equal(await tree.advance(from, to), true);
	put(root, { 'b.txt': '人类改的\n', 'staged.txt': '暂存的\n', '新的/[n].txt': '新建的\n', 'deps/x.js': '忽略的\n', '.workbench/config.yaml': '自己的\n', 'gone.txt': null, '里面/的/.keep': '' }); git(root, 'add', 'staged.txt'); git(join(root, '里面'), 'init', '-q'); assert.equal(await tree.here(), 'main');
	const { sha, left } = await tree.take('人类的'); assert.equal(sha, await tree.head()); assert.deepEqual(left, [{ file: '里面/', why: 'repository' }]); assert.equal(git(root, 'rev-parse', `${sha}^`), to); assert.equal(git(root, 'log', '-1', '--format=%an %s'), '张三 人类的');
	assert.deepEqual(git(root, 'show', '--format=', '--name-status', '--no-renames', sha).split('\n').sort(), ['A\tstaged.txt', 'A\t新的/[n].txt', 'D\tgone.txt', 'M\tb.txt']); assert.deepEqual(await tree.read(['a.txt', 'b.txt']), ['别人的\n', '人类改的\n']); assert.equal(read(root, 'a.txt'), '别人的\n', '顺便跟上了主分支'); assert.deepEqual(await tree.take('没有了'), { sha: null, left });
});

test('开着别的分支、停在某个提交上、合并做到一半：不收，什么都不动', async () => {
	const { root, tree } = await open(), before = () => [git(root, 'for-each-ref'), git(root, 'ls-files', '-s'), status(root)], still = async (rule) => { const was = before(); await assert.rejects(tree.take('不行'), rule); assert.deepEqual(before(), was); };
	put(root, { 'a.txt': '人类的\n' }); git(root, 'checkout', '-q', '-b', '手头/的'); assert.equal(await tree.here(), '手头/的'); await still(/the branch 手头\/的 open, not main/); git(root, 'commit', '-qam', '手头的'); git(root, 'checkout', '-q', '--detach'); assert.equal(await tree.here(), null); await still(/no branch open/);
	git(root, 'checkout', '-q', 'main'); put(root, { 'a.txt': '另一种\n' }); git(root, 'commit', '-qam', '另一种'); assert.throws(() => git(root, 'merge', '-q', '手头/的')); assert.match(read(root, 'a.txt'), /<{7}/); await still(/in the middle of a merge/); git(root, 'merge', '--abort'); assert.deepEqual(await tree.take('没有了'), { sha: null, left: [] });
	git(root, 'tag', 'main'); assert.equal(await tree.here(), 'main', '有个标签也叫 main');
});

test('看有没有改动时不占锁，也不写索引：人类同时在用 git，不会因为我们报错', async () => {
	const { root, tree } = await open(), index = join(root, '.git', 'index'), file = join(root, 'src/core.js');
	utimesSync(file, new Date(0), new Date(0)); const before = readFileSync(index); assert.deepEqual(await tree.dirty(), {}); assert.ok(before.equals(readFileSync(index)), '索引被重写了，说明占过锁');
	writeFileSync(lockOf(root), ''); appendFileSync(file, '// 改\n'); assert.deepEqual(Object.keys(await tree.dirty()), ['src/core.js'], '别人占着锁也看得了');
});

test('指纹：内容变了才变；删掉的、新建的、名字奇怪的都有；特别大的不整个读进来', async () => {
	const { root, tree } = await open(); put(root, { 'a.txt': '改\n', [QUOTE]: '1\n', 'README.md': null, '.workbench/x': '自己的' }); const one = await tree.dirty(); assert.deepEqual(Object.keys(one).sort(), ['README.md', 'a.txt', QUOTE].sort()); assert.equal(one['README.md'], 'deleted'); assert.match(one['a.txt'], /^[0-9a-f]{40}$/);
	utimesSync(join(root, 'a.txt'), new Date(0), new Date(0)); assert.deepEqual(await tree.dirty(), one, '只是时间变了，内容没变'); put(root, { 'a.txt': '再改\n' }); assert.notEqual((await tree.dirty())['a.txt'], one['a.txt']);
	const big = openSync(join(root, 'big.bin'), 'w'); ftruncateSync(big, 3 * 2 ** 30); closeSync(big); const mark = (await tree.dirty())['big.bin']; assert.match(mark, /^3221225472 /); assert.equal((await tree.dirty())['big.bin'], mark); utimesSync(join(root, 'big.bin'), new Date(5000), new Date(5000)); assert.notEqual((await tree.dirty())['big.bin'], mark); rmSync(join(root, 'big.bin'));
});

test('人类只取了一部分目录：照样更新他有的，没取的不写出来，也不当成他删的；干活的人那里是全的，全都存得下来', async () => {
	const { root, tree } = await open({ ...BASE, 'in/a.txt': '旧\n', 'out/b.txt': '旧\n', 'out/c.txt': '旧\n' }), from = await tree.head(); git(root, 'sparse-checkout', 'set', 'in', 'src'); assert.equal(existsSync(join(root, 'out')), false);
	const copy = await tree.open('a'); assert.equal(read(copy.dir, 'out/b.txt'), '旧\n'); put(copy.dir, { 'in/a.txt': '新\n', 'out/b.txt': '新\n', 'out/c.txt': null, 'out/new.txt': '新\n' }); const to = await copy.commit('改动'); assert.deepEqual(await tree.touched(to), ['in/a.txt', 'out/b.txt', 'out/c.txt', 'out/new.txt']); assert.equal(git(copy.dir, 'status', '--porcelain'), '', '干活的人自己看也是干净的');
	put(root, { 'src/core.js': '人类改的\n' }); assert.equal(await tree.advance(from, to), true); assert.deepEqual(await tree.catchUp(), []); assert.equal(read(root, 'in/a.txt'), '新\n'); assert.equal(existsSync(join(root, 'out')), false); assert.deepEqual(status(root), [' M src/core.js']);
	git(root, 'update-index', '--skip-worktree', 'a.txt'); put(root, { 'a.txt': '人类自己机器上的\n' }); const more = await next(tree, to, { 'a.txt': '新\n' }); assert.equal(await tree.advance(to, more), true); assert.deepEqual(await tree.catchUp(), ['a.txt'], '让 git 别管的文件，改过就不动，说一声'); assert.equal(read(root, 'a.txt'), '人类自己机器上的\n');
});

test('正在更新的那一小会儿，人类又存了一次：算他的，不盖掉；换行符、可执行、链接，和 git 自己写出来的一样', async () => {
	const { root, tree } = await open({ ...BASE, 'run.sh': '#!/bin/sh\n', 'b.txt': '旧\n', 'late.txt': '旧\n' }), from = await tree.head(), tool = script(join(root, '.git', 'late.sh'), `#!/bin/sh\ncat\n[ -f '${root.replaceAll('\\', '/')}/.git/go' ] && printf '人类刚存的' > '${root.replaceAll('\\', '/')}/late.txt'\nexit 0\n`);
	git(root, 'config', 'filter.late.smudge', `sh '${tool.replaceAll('\\', '/')}'`); const to = await tree.temp(from, async (copy) => { put(copy.dir, { 'b.txt': '新\n', 'late.txt': '新\n', '.gitattributes': 'late.txt filter=late\n*.bat text eol=crlf\n', 'start.bat': 'echo 1\necho 2\n' }); if (!WINDOWS) { chmodSync(join(copy.dir, 'run.sh'), 0o755); symlinkSync('b.txt', join(copy.dir, 'link')); } return copy.commit('改动'); });
	put(root, { '.git/go': '1' }); assert.equal(await tree.advance(from, to), true); assert.deepEqual(await tree.catchUp(), ['late.txt']); assert.equal(read(root, 'late.txt'), '人类刚存的'); assert.equal(read(root, 'b.txt'), '新\n'); assert.equal(read(root, 'start.bat'), 'echo 1\r\necho 2\r\n', '规矩和文件是同一次提交里来的，也照新的规矩写');
	if (!WINDOWS) { assert.equal(readlinkSync(join(root, 'link')), 'b.txt'); assert.ok(statSync(join(root, 'run.sh')).mode & 0o100); } assert.deepEqual(status(root), [' M late.txt']); assert.deepEqual(readdirSync(join(root, '.workbench/tmp')), []);
	assert.equal(git(root, 'diff-files', '--name-only'), 'late.txt', '不用重新比内容，也知道别的没变');
});

/** 随便改：人类和主分支各改各的，次数、时机、改法都随机。 */
const seeds = (process.env.SEEDS ?? '1,2,3').split(',').map(Number);
for (const seed of seeds) test(`随便改 ${seed}：人类动过的一个字不差，没动过的和主分支一样`, async () => {
	let state = seed * 7919; const r = (n) => { state = (state * 1103515245 + 12345) % 2147483648; return Math.floor(state / 2147483648 * n); }, names = ['a.txt', 'b.txt', 'd/a.txt', 'd/b.txt', 'd/e/c.txt', '[a].txt', 'x y.txt', '中.txt'], files = Object.fromEntries(names.slice(0, 6).map((name) => [name, `${name} 0\n`]));
	const { root, tree } = await open(files), mine = new Map(), staged = new Set(), textAt = (sha, name) => git(root, 'ls-tree', '-r', '--name-only', '-z', sha).split('\0').includes(name) ? `${git(root, 'show', `${sha}:${name}`)}\n` : null; let main = await tree.head(), shown = main;      // shown：人类的目录现在显示的是哪个提交
	for (let n = 1; n <= 12; n += 1) {
		if (r(3) > 0) {                                                       // 主分支前进一步
			const change = {}; for (let k = 0; k <= r(3); k += 1) { const name = names[r(names.length)]; change[name] = r(4) === 0 ? null : `${name} 主分支 ${n}\n`; }
			const to = await next(tree, main, change); assert.equal(await tree.advance(main, to), true); main = to;
		}
		for (let k = 0; k < r(3); k += 1) {                                   // 人类改几个文件：改、删、改了再暂存、改回去
			const name = names[r(names.length)], how = r(4), now = textAt(shown, name);
			if (how === 0) { if (existsSync(join(root, name))) { rmSync(join(root, name)); if (now === null && !staged.has(name)) mine.delete(name); else mine.set(name, null); } }      // 删掉自己新建的，等于没动过
			else if (how === 1 && now !== null && shown === main) { put(root, { [name]: now }); git(root, '--literal-pathspecs', 'reset', '-q', '--', name); mine.delete(name); staged.delete(name); }
			else { put(root, { [name]: `${name} 人类 ${n}\n` }); if (how === 2) { git(root, '--literal-pathspecs', 'add', '--', name); staged.add(name); } mine.set(name, `${name} 人类 ${n}\n`); }
		}
		const before = Object.fromEntries(names.map((name) => [name, read(root, name)])); if (r(3) === 0) continue;       // 有时候几步攒在一起才跟上
		const kept = await (r(2) ? tree : new Repo(root, { main: 'main' })).catchUp(); shown = main;
		for (const name of names) { const now = read(root, name), want = textAt(main, name); if (mine.has(name)) assert.equal(now, before[name], `第 ${n} 步：人类动过的 ${name}`); else assert.equal(now, want, `第 ${n} 步：没动过的 ${name}`); }
		for (const name of kept) assert.ok(mine.has(name), `第 ${n} 步：${name} 不是人类动过的`); const left = status(root).map((row) => row.slice(3).replace(/^"|"$/g, '')); for (const name of left) assert.ok(mine.has(name), `第 ${n} 步：${name} 显示成改过了\n${status(root).join('\n')}`);
		for (const [name, text] of mine) if (text === textAt(main, name) && !staged.has(name)) mine.delete(name);      // 两边改得一样了（都删了），就没有谁动过这回事了
	}
});

test('文件最后一次改动是什么时候：分支上改的，合并进来的那一刻才算；很多文件一次问完；名字奇怪的不会认错；用户自己的设置不影响', async () => {
	const odd = [TAB, `${STAR}.md`, 'a.md'], lots = Array.from({ length: 450 }, (_, n) => `很长的目录名字/${n}/${'x'.repeat(60)}.md`), { root, tree, from } = await open({ ...BASE, ...Object.fromEntries([...odd, ...lots].map((name) => [name, `${name}\n`])) }), start = Date.parse(process.env.GIT_COMMITTER_DATE), day = (n) => Date.UTC(2026, 2, n, 1, 2, 3);
	const on = async (n, work) => { const was = process.env.GIT_COMMITTER_DATE; process.env.GIT_COMMITTER_DATE = new Date(day(n)).toISOString(); try { return await work(); } finally { process.env.GIT_COMMITTER_DATE = was; } };
	const side = await on(1, () => next(tree, from, { 'a.txt': '分支上改的\n', '新 文件.md': '1\n', [lots[449]]: '2\n' })), here = await on(2, () => next(tree, from, { [`${STAR}.md`]: '2\n', 'src/moved.js': BASE['src/core.js'] }, ['src/core.js'])), to = await on(5, () => tree.temp(here, async (copy) => { assert.deepEqual(await copy.merge(side, '合并'), []); return copy.head(); })); assert.equal(await tree.advance(from, to), true);
	const want = { 'a.txt': day(5), '新 文件.md': day(5), [lots[449]]: day(5), [`${STAR}.md`]: day(2), 'a.md': start, 'src/core.js': day(2), 'src/moved.js': day(2), 'README.md': start, 没有: null, [TAB]: start, [lots[0]]: start }, names = Object.keys(want); assert.deepEqual(await tree.dates([...names, ...names]), [...Object.values(want), ...Object.values(want)]); assert.deepEqual(await tree.dates([]), []);
	assert.equal((await tree.dates(lots)).filter((time) => time === start).length, 449); assert.deepEqual((await tree.dates([...names, ...lots])).slice(0, names.length), Object.values(want), '问得多，是把历史从头看一遍，答的要一样'); await assert.rejects(tree.dates(lots, '没有这个'), /bad revision|unknown revision/i); assert.deepEqual(await tree.dates(['a.txt', '新 文件.md', 'src/core.js'], here), [start, null, day(2)], '那个提交为止'); assert.deepEqual((await tree.log({ merges: true, most: 2 })).map(({ title, time }) => [title, time]), [['合并', day(5)], ['改动', day(2)]]);
	for (const [name, value] of Object.entries({ 'log.diffMerges': 'combined', 'log.follow': 'true', 'log.date': 'relative', 'diff.renames': 'copies', 'diff.noprefix': 'true', 'color.ui': 'always', 'log.decorate': 'full' })) git(root, 'config', name, value); for (const name of names) assert.deepEqual(await tree.dates([name]), [want[name]], name); assert.deepEqual(await tree.dates(names), Object.values(want)); await assert.rejects(tree.dates(['a.txt'], '没有这个'), /bad revision|unknown revision/i);
});

test('读提交里的文件：很多、很大、二进制的、空的、名字奇怪的，内容一个字节不差', async () => {
	const files = { 'empty.txt': '', [TAB]: '# 一\n没有换行结尾', [`${STAR}.txt`]: '方括号\r\n回车\r\n', 'big.txt': '很长的一行\n'.repeat(200_000), ...Object.fromEntries(Array.from({ length: 450 }, (_, n) => [`很长的目录名字/再来一层/${n}/${'x'.repeat(60)}.md`, `第 ${n} 个\n`])) }, { root, tree } = await open({ ...BASE, ...files });
	put(root, { 'bin.dat': Buffer.from([0, 255, 10, 13, 0]) }); git(root, 'add', 'bin.dat'); git(root, 'update-index', '--add', '--cacheinfo', `160000,${await tree.head()},子模块`); git(root, 'commit', '-qm', '再加'); const now = await tree.files(); assert.equal(now.has('子模块'), false); assert.equal(now.size, Object.keys(files).length + 5);
	const names = [...Object.keys(files), '子模块', '很长的目录名字', '没有']; assert.deepEqual(await tree.read(names), [...Object.values(files), null, null, null]); assert.deepEqual(await tree.read([]), []); assert.equal((await tree.read(['bin.dat']))[0].length, 5); await assert.rejects(tree.files('没有这个'), /not a tree|Not a valid object/i);
	const more = await next(tree, await tree.head(), { 'empty.txt': '有了\n' }), then = await tree.files(more); assert.deepEqual([...then].filter(([file, id]) => now.get(file) !== id).map(([file]) => file), ['empty.txt']); assert.deepEqual(await tree.read(['empty.txt'], more), ['有了\n']);
});

test('接管时同一文件有暂存版和工作版，或者自己的目录已被强制暂存：拒绝整批提交，不丢暂存版', async () => {
	for (const privateFile of [false, true]) {
		const { root, tree, from } = await open(), file = privateFile ? '.workbench/config.yaml' : 'a.txt';
		put(root, { [file]: 'already staged\n' }); git(root, 'add', '-f', '--', file); if (!privateFile) put(root, { [file]: 'newer\n' });
		const index = git(root, 'ls-files', '-s'); await assert.rejects(tree.take('not safe'), /staged|index/); assert.equal(await tree.head(), from); assert.equal(git(root, 'ls-files', '-s'), index);
	}
});

test('只允许提交这次确认过的改动：文件清单、内容或基线变化都要重新预览', async () => {
	const {root,tree,from}=await open(); put(root, { draft:'one' }); const preview={ from, files:await tree.dirty() };
	for(const edit of [{draft:'two'},{draft:'one',more:'secret'}]) {
		put(root,edit); await assert.rejects(tree.take('old',preview), /changed/); assert.equal(await tree.head(),from); assert.equal(git(root,'diff','--cached','--name-only'),'');
	}
	put(root,{more:null}); git(root,'commit','--allow-empty','-qm','new'); await assert.rejects(tree.take('old',preview),/changed/);
});
