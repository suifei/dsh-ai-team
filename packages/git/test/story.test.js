/** 一整套活，换着条件跑：每一步的结果都要和平常一模一样，连提交编号都一样。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { folder, git, read, repo, script, story } from './kit.js';

const plain = story(repo()), same = async (seen) => { const want = await plain; for (const [name, value] of Object.entries(want)) assert.deepEqual(seen[name], value, name); };
/** 编号的算法不一样时，只比内容。 */
const noIds = (seen) => JSON.parse(JSON.stringify(seen).replace(/(?<![0-9a-f])(?:[0-9a-f]{64}|[0-9a-f]{40}|[0-9a-f]{7})(?![0-9a-f])/g, 'x'));

test('平常跑一遍', async () => {
	const seen = await plain;
	assert.deepEqual([seen.开甲, seen.开乙], ['/.workbench/wt/work-甲', '/.workbench/wt/work-乙']); assert.deepEqual(seen.甲跑命令, ['a.txt', 'out/'], '跑命令动过的都列出来，忽略名单里的不算');
	assert.deepEqual([seen.合乙, seen.合甲], [true, true]); assert.deepEqual([seen.甲合不进去, seen.甲同步, seen.标记], [[{ file: 'a.txt', kind: 'marked' }], [{ file: 'a.txt', kind: 'marked' }], ['a.txt']]);
	assert.deepEqual(seen.甲改了, ['a.txt', 'src/b.js', 'src/core.js', 'src/extra.js']); assert.deepEqual(seen.甲碰过, ['a.txt', 'src/b.js', '甲 的/新 文件.md']); assert.match(seen.甲的改动, /^-乙\n\+甲和乙$/m); assert.equal(seen.退到的内容, '');
	assert.deepEqual(seen.大步.map((row) => row.title), ['合并甲', '合并乙']); assert.equal(seen.记录[0].title, '合并甲'); assert.ok(seen.记录[0].sha.startsWith(seen.记录[0].short)); assert.match(seen.差别, /^\+甲和乙$/m); assert.match(seen.几行, /3 files changed/);
	assert.deepEqual(seen.有哪些文件.map(([file]) => file), ['.gitignore', 'README.md', 'a.txt', '甲 的/新 文件.md']); for (const [, id] of seen.有哪些文件) assert.match(id, /^[0-9a-f]{40}$/); assert.deepEqual(seen.当初有哪些, ['.gitignore', 'README.md', 'a.txt', 'src/core.js']);
	assert.deepEqual([seen.内容, seen.当初的内容], [['# 甲\n', null, '一\n甲和乙\n三\n', '一\n甲和乙\n三\n', null], ['一\n二\n三\n']]); assert.deepEqual([seen.跟上一, seen.跟上二, seen.跟上三], [[], [], []]); assert.deepEqual([seen.还开着, seen.关完, seen.登记着的目录], [['乙', '甲'], [], 1]);
	assert.deepEqual(seen.人类的目录, [' M README.md', '?? 随手记.txt'], '主目录跟上了主分支，人类改到一半的还在'); assert.deepEqual(seen.没提交的, ['README.md', '随手记.txt']); assert.deepEqual(seen.人类的内容, ['# 示例\n人类改到一半\n', '人类的\n']); assert.equal(seen.文件, '.gitignore\nREADME.md\na.txt\n甲 的/新 文件.md');
	assert.equal(seen.开着哪个, 'main'); assert.deepEqual([seen.收下.sha, seen.收下.left, seen.再收一次, seen.收干净了], [seen.收下的记录[0].sha, [], { sha: null, left: [] }, []]); assert.deepEqual(seen.收下以后, seen.人类的内容, '按现在的样子进了主分支'); assert.equal(seen.收下的记录[0].title, '收下人类的');
	assert.equal(seen.引用, 'refs/heads/main\nrefs/heads/work/甲', '收走的不留痕迹，要留的留着分支'); assert.match(seen.主分支, /张三 合并甲/, '用的是用户自己的身份');
});

test('用户自己的设置再怎么改，结果都一样；他的钩子、签名、外部工具一样都没有触发', async () => {
	const root = repo(), hooks = folder(), ran = join(hooks, 'ran'), no = (name) => script(join(hooks, name), `#!/bin/sh\necho "$0 $*" >> '${ran}'\nexit 1\n`); for (const name of ['pre-commit', 'commit-msg', 'prepare-commit-msg', 'pre-merge-commit', 'post-checkout', 'post-merge', 'reference-transaction', 'post-index-change', 'tool']) no(name);
	for (const [name, value] of Object.entries({ 'core.hooksPath': hooks, 'commit.gpgSign': true, 'gpg.program': join(hooks, 'tool'), 'merge.ff': 'only', 'merge.verifySignatures': true, 'merge.conflictStyle': 'zdiff3', 'rerere.enabled': true, 'rerere.autoUpdate': true, 'submodule.recurse': true, 'core.autocrlf': 'input', 'core.safecrlf': true, 'log.showSignature': true, 'log.decorate': 'full', 'commit.cleanup': 'strip', 'commit.verbose': true, 'commit.template': join(hooks, 'none'), 'grep.column': true, 'grep.patternType': 'perl', 'diff.external': join(hooks, 'tool'), 'diff.renames': 'copies', 'diff.relative': true, 'color.ui': 'always', 'color.diff': 'always', 'color.grep': 'always', 'core.quotePath': true, 'core.fsmonitor': join(hooks, 'tool'), 'core.editor': join(hooks, 'tool'), 'core.pager': join(hooks, 'tool'), 'branch.autoSetupMerge': 'always', 'gc.auto': 1, 'maintenance.auto': true, 'status.showUntrackedFiles': 'no', 'status.relativePaths': true, 'status.branch': true, 'core.preloadIndex': false, 'core.untrackedCache': true, 'core.splitIndex': true, 'index.version': 4, 'worktree.useRelativePaths': true, 'worktree.guessRemote': true })) git(root, 'config', name, String(value));
	const env = { GIT_DIR: '/nowhere', GIT_WORK_TREE: '/nowhere', GIT_INDEX_FILE: '/nowhere', GIT_OBJECT_DIRECTORY: '/nowhere', GIT_NAMESPACE: 'x', GIT_EXTERNAL_DIFF: join(hooks, 'tool'), GIT_EDITOR: join(hooks, 'tool'), LANG: 'zh_CN.UTF-8', LC_ALL: 'zh_CN.UTF-8', LANGUAGE: 'zh_CN' };
	const child = await new Promise((resolve) => { import('node:child_process').then(({ execFile }) => execFile(process.execPath, ['--input-type=module', '-e', `import { story } from ${JSON.stringify(new URL('kit.js', import.meta.url).href)}; for (const [name, value] of Object.entries(${JSON.stringify(env)})) process.env[name] = value; const { Repo } = await import(${JSON.stringify(new URL('../index.js', import.meta.url).href)}); const seen = await story(${JSON.stringify(root)}, { look: false }); console.log(JSON.stringify(seen));`], { maxBuffer: 1e8 }, (error, stdout, stderr) => resolve({ error, stdout, stderr }))); });
	assert.equal(child.error, null, child.stderr); assert.equal(read(hooks, 'ran'), null, '一个都不能跑');
	const seen = JSON.parse(child.stdout), want = await plain; for (const [name, value] of Object.entries(want)) assert.deepEqual(seen[name], value, name);
});

test('人类用的就是 git worktree 开出来的目录，仓库在别处', async () => {
	const bare = join(folder(), '仓库.git'), root = join(folder(), '目录'); git(repo(), 'clone', '-q', '--bare', '.', bare); git(bare, 'worktree', 'add', '-q', root, 'main'); git(bare, 'config', 'user.name', '张三'); git(bare, 'config', 'user.email', 'zhang@example.com');
	const seen = await story(root), want = await plain; for (const [name, value] of Object.entries(want)) assert.deepEqual(seen[name], name === '登记着的目录' ? value + 1 : value, name); assert.equal(existsSync(join(bare, 'worktrees', '目录')), true, '人类自己的不会一起收走');
});

test('Windows 上 git 默认把换行存成 \\n、写出来是 \\r\\n：结果还是一样，不会把没动过的文件当成改过', async () => {
	const root = repo(); git(root, 'config', 'core.autocrlf', 'true'); git(root, 'rm', '-rq', '--cached', '.'); git(root, 'reset', '-q', '--hard'); assert.match(read(root, 'a.txt'), /\r\n/); await same(JSON.parse(JSON.stringify(await story(root)).replaceAll('\\r\\n', '\\n')));
});

test('主分支和标签同名；分支名里有斜杠', async () => {
	const root = repo(); git(root, 'tag', 'main'); git(root, 'commit', '-q', '--allow-empty', '-m', '再来'); git(root, 'tag', '-f', 'main', 'refs/heads/main~1'); await story(root).then((seen) => { assert.equal(seen.合甲, true); assert.equal(seen.关完.length, 0); assert.deepEqual(seen.人类的目录, [' M README.md', '?? 随手记.txt']); });
});

test('新的存储格式：编号用 sha256，引用用 reftable，也一样', async () => {
	const seen = await story(repo(undefined, { init: ['--object-format=sha256', '--ref-format=reftable'] })); assert.deepEqual(noIds(seen), noIds(await plain));
});

/** 会有锁的地方，全列出来：甲、乙各自的，和大家共用的。 */
const locksOf = (root) => [...['index', 'HEAD', 'config', 'packed-refs', 'refs/heads/main', 'refs/heads/work/甲', 'refs/heads/work/乙', 'refs/workbench/shown', 'ORIG_HEAD'].map((name) => join(root, '.git', `${name}.lock`)), ...['work-甲', 'work-乙'].flatMap((name) => ['index', 'HEAD', 'ORIG_HEAD'].map((file) => join(root, '.git/worktrees', name, `${file}.lock`)))];
const lay = (file, at) => { try { writeFileSync(file, ''); if (at) utimesSync(file, at, at); return true; } catch { return false; } };      // 那个目录还没有，就没有这把锁

test('每一步之前，所有的锁都是断电时留下的：全都自己清掉，照样做完', async () => {
	const root = repo(), cleared = new Set(); let laid = 0; for (const name of ['packedRefsTimeout', 'filesRefLockTimeout']) git(root, 'config', `core.${name}`, '20');      // git 自己也会先等一等，这里不用等那么久
	const seen = await story(root, { cleared: ({ lock: file, age }) => { cleared.add(file.replaceAll('\\', '/').split('/.git/')[1]); assert.ok(age > 1e9); }, before: () => { for (const file of locksOf(root)) laid += lay(file, new Date(0)) ? 1 : 0; } });
	for (const file of locksOf(root)) if (existsSync(file)) unlinkSync(file);
	await same(seen); assert.ok(laid > 300, `放过 ${laid} 把`); for (const name of ['index', 'HEAD', 'packed-refs', 'refs/heads/main', 'refs/workbench/shown', 'worktrees/work-甲/index', 'worktrees/work-乙/HEAD']) assert.ok(cleared.has(`${name}.lock`), `${name}：清过的有 ${[...cleared].join('、')}`);
});

test('每一步之前，锁都正被别的程序占着，过一会儿才放：等一等，照样做完，一把都不清', async () => {
	const root = repo(), cleared = []; await same(await story(root, { cleared: (row) => cleared.push(row), before: () => { const mine = locksOf(root).filter((file) => !existsSync(file) && lay(file)); setTimeout(() => { for (const file of mine) if (existsSync(file)) unlinkSync(file); }, 150); } }));
	assert.deepEqual(cleared, []);
});
