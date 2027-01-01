/** 测试用的小工具：建仓库、放文件，和一整套活。 */
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { Repo } from '../index.js';

process.env.GIT_TEST_FSYNC ??= '0';                                     // git 自己的测试也这样关：每次都等落盘，慢好几倍。落没落盘另有测试看
for (const who of ['AUTHOR', 'COMMITTER']) process.env[`GIT_${who}_DATE`] ??= '2026-01-02T03:04:05Z';      // 时间固定，同样的内容就是同一个提交编号
/** 测试里改过权限的，先改回来才删得掉。 */
const unlock = (dir) => { chmodSync(dir, 0o700); for (const entry of readdirSync(dir, { withFileTypes: true })) if (entry.isDirectory()) unlock(join(dir, entry.name)); else if (entry.isFile()) chmodSync(join(dir, entry.name), 0o600); };
const roots = []; process.on('exit', () => { for (const root of roots) for (const before of [() => {}, unlock]) try { before(root); rmSync(root, { recursive: true, force: true }); break; } catch { /* 还是删不掉，就留在系统的临时目录里 */ } });

export const folder = (name = 'git-') => { const dir = mkdtempSync(join(tmpdir(), name)); roots.push(dir); return dir; };
process.env.GIT_CONFIG_NOSYSTEM ??= '1';                                // 这台机器上的 git 设置不算数：换行符怎么转、谁提交，各台机器都不一样
if (!process.env.GIT_CONFIG_GLOBAL) { process.env.GIT_CONFIG_GLOBAL = join(folder(), 'gitconfig'); writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[user]\n\tname = 张三\n\temail = zhang@example.com\n'); }
/** 内容是 null 就是删掉。 */
export const put = (root, files) => { for (const [file, body] of Object.entries(files)) { const path = join(root, file); if (body === null) rmSync(path, { recursive: true, force: true }); else { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); } } };
export const read = (root, file) => existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : null;
/** 整个文件夹复制一份。不用 cpSync：Node 22 在 Windows 上复制不了中文名字的。 */
export function copyAll(from, to) {
	mkdirSync(to, { recursive: true });
	for (const entry of readdirSync(from, { withFileTypes: true })) { const [one, two] = [join(from, entry.name), join(to, entry.name)]; if (entry.isDirectory()) copyAll(one, two); else if (entry.isSymbolicLink()) symlinkSync(readlinkSync(one), two); else copyFileSync(one, two); }
}
/** 测试自己用的 git：不管环境变量里写了什么，也不触发钩子，免得和库触发的混在一起。 */
const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_(?!TEST_|AUTHOR_|COMMITTER_|CONFIG_)/.test(name)));
export const git = (root, ...args) => execFileSync('git', ['-c', 'core.quotepath=false', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { cwd: root, env: CLEAN, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd();
export const status = (root) => git(root, '--no-optional-locks', 'status', '--porcelain', '-uall').split('\n').filter(Boolean).sort();
/** 放一个可以执行的脚本。 */
export const script = (path, text) => { put(dirname(path), { [path.slice(dirname(path).length + 1)]: text }); chmodSync(path, 0o755); return path; };

export const BASE = { 'README.md': '# 示例\n说明\n', 'a.txt': '一\n二\n三\n', 'src/core.js': 'export const LIMIT = 10;\n', '.gitignore': 'deps/\n' };
export function repo(files = BASE, { branch = 'main', init = [] } = {}) {
	const root = folder(); git(root, 'init', '-q', ...init, '-b', branch); git(root, 'config', 'user.name', '张三'); git(root, 'config', 'user.email', 'zhang@example.com');
	put(root, files); git(root, 'add', '-A'); git(root, 'commit', '-qm', '开始'); return root;
}

/**
 * 一整套活：甲和乙同时改，乙先合进主分支，甲同步时有冲突，改好再合；人类的目录里还有没提交的内容；最后都收拾干净。
 * 每一步之前叫一声 before(这一步的名字)。返回看得见的全部结果：换一种条件再跑，应当一模一样。
 */
export async function story(root, { before = () => {}, ...options } = {}) {
	const repo = new Repo(root, { main: 'main', ...options }), seen = {}, step = async (name, work) => { await before(name, repo); const value = await work(); seen[name] = value === undefined ? null : value; return value; };
	const merge = async (sha, title) => { const from = await repo.head(), to = await repo.temp(from, async (trial) => { const bad = await trial.merge(sha, title); return bad.length > 0 ? bad : trial.head(); }); return typeof to === 'string' ? repo.advance(from, to) : to; };
	put(root, { 'README.md': '# 示例\n人类改到一半\n', '随手记.txt': '人类的\n' });
	await step('收拾', () => repo.cleanup()); await step('忽略', async () => (await repo.ignore()) !== null); await step('跟上一', () => repo.catchUp());
	const under = (copy) => copy.dir.slice(root.length).replaceAll(sep, '/'), [one, two] = [await step('开甲', async () => under(await repo.open('甲'))), await step('开乙', async () => under(await repo.open('乙')))].map((dir) => join(root, dir)), a = await repo.open('甲'), b = await repo.open('乙');
	put(one, { 'a.txt': '一\n甲\n三\n', '甲 的/新 文件.md': '# 甲\n' }); put(two, { 'a.txt': '一\n乙\n三\n', 'src/core.js': null, 'src/b.js': '1\n' });
	await step('甲跑命令', () => a.contained(async () => { put(one, { 'a.txt': '弄乱\n', 'out/x.log': 'x', 'deps/d.js': 'd' }); }));
	const first = await b.base(), hers = await step('乙提交', () => b.commit('乙做完了')); await step('留底', () => repo.keep('乙', '1-1', hers)); await step('合乙', () => merge(hers, '合并乙')); await step('跟上二', () => repo.catchUp());
	const his = await step('甲提交', () => a.commit('甲做完了')); await step('甲合不进去', () => merge(his, '合并甲')); await step('甲同步', () => a.sync()); await step('标记', () => a.markers(['a.txt', 'src/core.js']));
	put(one, { 'a.txt': '一\n甲和乙\n三\n', 'src/extra.js': '多余的\n' }); await step('甲改了', () => a.changed(his)); await step('退回一部分', () => a.restore(his, ['src/extra.js', 'src/b.js'])); await step('甲的内容', () => a.tree()); await step('甲的改动', () => a.diff());
	const better = await step('甲改好', () => a.commit('解决冲突')); await step('甲碰过', () => repo.touched(better)); await step('甲从哪来', async () => await repo.base(better) === await repo.head()); await step('合甲', () => merge(better, '合并甲')); await step('跟上三', () => repo.catchUp());
	await step('甲重来', () => a.restart()); await step('重来的内容', async () => git(one, 'ls-files', '-s')); await step('退到最好', () => a.reset(better)); await step('退到的内容', async () => git(one, 'status', '--porcelain'));
	await step('记录', () => repo.log()); await step('大步', () => repo.log({ from: first, merges: true, most: 5 })); await step('差别', () => repo.diff(first, better)); await step('几行', () => repo.diff(first, better, { stat: true }));
	await step('有哪些文件', async () => [...await repo.files()]); await step('当初有哪些', async () => [...(await repo.files(first)).keys()]); await step('内容', () => repo.read(['甲 的/新 文件.md', '没有.md', 'a.txt', 'a.txt', '甲 的'])); await step('当初的内容', () => repo.read(['a.txt'], first)); await step('什么时候改的', () => repo.dates(['a.txt', '甲 的/新 文件.md', '没有.md'])); await step('没提交的', async () => Object.keys(await repo.dirty()));
	await step('还开着', () => repo.copies().sort()); await step('关乙', () => repo.close('乙')); await step('关甲', () => repo.close('甲', { keep: true })); await step('关完', () => repo.copies());
	const then = { 主分支: git(root, 'log', '--format=%H %an %s', 'main'), 人类的目录: status(root), 文件: git(root, 'ls-tree', '-r', '--name-only', 'main'), 人类的内容: [read(root, 'README.md'), read(root, '随手记.txt')] };
	await step('开着哪个', () => repo.here()); await step('收下', () => repo.take('收下人类的')); await step('再收一次', () => repo.take('没有了')); await step('收下以后', () => repo.read(['README.md', '随手记.txt'])); await step('收下的记录', () => repo.log({ most: 1 }));
	return { ...seen, ...then, 收干净了: status(root), 引用: git(root, 'for-each-ref', '--format=%(refname)'), 登记着的目录: git(root, 'worktree', 'list').split('\n').length };
}
