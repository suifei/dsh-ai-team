/** 还没有开始干活的时候：这个目录能不能用，怎么把它建成仓库。 */
import { existsSync, lstatSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { markOf } from './folder.js';
import { Git } from './git.js';

const HOME = '.workbench', LABEL = 'work';
/** 名字要能当文件名，也能当分支名，在哪个系统上都行：Windows 上有几个名字是设备，建不出文件。 */
export function valid(name, what) {
	const text = typeof name === 'number' ? String(name) : name; if (typeof text === 'string' && /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.-]*$/u.test(text) && !/\.\.|\.lock$|\.$|^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(text)) return text;
	throw new TypeError(`${what} must consist of letters, digits, “_”, “-” and “.”, and work as a file name on every system: ${JSON.stringify(name)}`);
}
/** home：自己的东西放在项目里的哪个目录。label：每份工作目录、每个分支的名字前面都带上它，认得出是自己建的。 */
export const settings = ({ home = HOME, label = LABEL } = {}) => ({ home: `.${valid(home.replace(/^\./, ''), 'home')}`, label: valid(label, 'label') });
export const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** 目录真正的路径：链接、大小写都按磁盘上的来，和 git 说的才对得上。 */
export const real = (path) => { try { return realpathSync.native(path); } catch { return null; } };

/** 在忽略规则里加一行。@returns 写了没有：已经有这一行的不用 */
export async function ignore(dir, home, name = '.gitignore') {
	const file = join(dir, name);
	if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`Cannot write through a symbolic link: ${file}`);
	const text = existsSync(file) ? await readFile(file, 'utf8') : '';
	if (new RegExp(`^/?${escaped(home)}/?\\s*$`, 'm').test(text)) return false;
	await mkdir(dirname(file), { recursive: true });
	await writeFile(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}${home}/\n`);
	return true;
}

/** @returns {Promise<{ ready: true, main: string, branches?: string[] } | { ready: false, code: string, why: string, top?: string, branches?: string[], at?: string }>} */
export async function inspect(root, { main: known, list = false, ...options } = {}) {
	const { label } = settings(options), git = new Git(), no = (code, why, more = {}) => ({ ready: false, code, why, ...more });
	if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) return no('no_folder', `The folder ${root} does not exist`);
	// 三个只读检查互不依赖。用实际命令的启动结果判断有没有 git，不另起进程问版本。
	const [top, author, committer] = await Promise.all([
		git.run(root, ['rev-parse', '--show-toplevel'], { ok: false }),
		git.is(root, 'var', 'GIT_AUTHOR_IDENT'), git.is(root, 'var', 'GIT_COMMITTER_IDENT'),
	]);
	if (top.code === -1 && top.stderr === 'git is not installed') return no('no_git', 'git is not installed');
	const at = real(root);
	if (top.code !== 0) {
		if (!/^fatal: not a git repository \(/m.test(top.stderr)) return no('unusable', `git cannot use this repository: ${top.stderr.replace(/^fatal: /, '').trim()}`);      // 仓库明明在，git 不肯用：坏了，或者是别的用户建的。不能再建一个
		if ([real(homedir()), dirname(at)].includes(at)) return no('too_wide', `${root} is too much for one repository`);      // 整个用户目录、整个磁盘不能建成仓库
	}
	if (!author || !committer) return no('no_identity', 'git does not know who commits: user.name and user.email are not set');
	if (top.code !== 0) return no('no_repo', `${root} is not a git repository`);
	const branches = (await git.out(root, 'for-each-ref', '--format=%(refname:strip=2)', 'refs/heads')).split('\n').filter((name) => name && !name.startsWith(`${label}/`));
	if (branches.length === 0 && !await git.is(root, 'rev-parse', '-q', '--verify', 'HEAD')) return no('no_commit', 'The repository has no commits yet');
	if (real(top.stdout.trim()) !== at) return no('not_top', `${root} is inside another repository, ${top.stdout.trim()}`, { top: top.stdout.trim() });
	if (known && !branches.includes(known)) return no('main_gone', `There is no branch ${known}`, { branches });
	const main = known || (branches.length === 1 ? branches[0] : await mainOf(git, root, branches)); if (main === null) return no('no_main', 'It is not clear which branch is the main branch', { branches });
	const elsewhere = await openIn(git, root, main);                                  // 主分支在那边开着，从这边更新，那边的文件就全成了旧的
	return elsewhere ? no('main_elsewhere', `The branch ${main} is open in another folder, ${elsewhere}`, { main, at: elsewhere, branches }) : { ready: true, main, ...(list ? { branches } : {}) };
}
/** 主分支 = git 的默认分支。识别不出来返回 null，由调用方去问人类。 */
async function mainOf(git, root, branches) {
	const remote = (await git.run(root, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], { ok: false })).stdout.trim();
	if (remote) { const name = remote.slice(remote.indexOf('/') + 1); if (branches.includes(name)) return name; }
	const named = branches.filter((name) => name === 'main' || name === 'master');
	return named.length === 1 ? named[0] : null;
}
/** 这个分支是不是在别的目录里开着：人类自己也会给一个仓库开几个目录。 */
async function openIn(git, root, branch) {
	for (const block of (await git.out(root, 'worktree', 'list', '--porcelain')).split('\n\n')) {
		const dir = real(/^worktree (.+)$/m.exec(block)?.[1]);
		if (dir && dir !== real(root) && block.split('\n').includes(`branch refs/heads/${branch}`)) return dir;
	}
	return null;
}

/** 建仓库以前，先看首次提交会有哪些文件。什么都不写进项目：临时仓库放在系统的临时目录。 */
export async function preview(root, options) {
	const { home } = settings(options), git = new Git(), probe = mkdtempSync(join(tmpdir(), 'git-preview-'));
	try {
		await git.run(root, ['init', '-q', '--bare', probe]);
		const files = (await git.list(root, `--git-dir=${probe}`, `--work-tree=${root}`, 'ls-files', '-z', '-o', '--exclude-standard', '-x', `/${home}/`)).filter((file) => !file.endsWith('/'));      // 里面另有仓库的目录收不进来
		return options?.fingerprints ? Object.fromEntries(files.map((file) => [file, markOf(join(root, file))])) : files;
	} finally { rmSync(probe, { recursive: true, force: true }); }
}

/** 建仓库，把现有的文件提交一次。已经有提交的，什么都不动：从问到答隔了多久都有可能，这中间人类自己建好了，他没提交的东西不能替他提交。 */
export async function create(root, { main = 'main', expected, ...options } = {}) {
	const { home } = settings(options), git = new Git({}, { top: root });
	if ((await git.run(root, ['for-each-ref', '--count=1'], { ok: false })).stdout !== '') return;
	if (expected && !isDeepStrictEqual(expected, await preview(root, { ...options, fingerprints: true }))) throw new Error('The files have changed. Review them again');
	await git.run(root, ['var', 'GIT_COMMITTER_IDENT']);                                // 提交不了的话，先别建
	if (!await git.is(root, 'rev-parse', '--git-dir')) { await git.run(root, ['init', '-q']); await git.run(root, ['symbolic-ref', 'HEAD', `refs/heads/${main}`]); }
	// 空仓库也可能有暂存内容，预览里看不见那个版本。不能用工作目录覆盖它。
	if ((await git.list(root, 'ls-files', '-z')).length) throw new Error('The index already contains staged files. Make the first commit yourself');
	const ref = await git.out(root, 'symbolic-ref', 'HEAD');
	await ignore(root, home);
	if (!expected) { await git.add(root, home); await git.run(root, ['commit', '-q', '-m', 'Initial commit']); return; }
	await saveReviewed(git, root, ref, null, { ...expected, '.gitignore': markOf(join(root, '.gitignore')) }, 'Initial commit');
}

/** 只暂存清单内的路径。冻结树后再核对该提交实际改动的文件，最后按原分支和基线原子推进。 */
export async function saveReviewed(git, root, ref, from, files, message) {
	const entries = Object.entries(files), changed = () => { throw new Error('The files or branch have changed. Review them again'); };
	const matches = () => entries.every(([file, expected]) => expected === markOf(join(root, file)));
	if (!matches()) changed();
	const deleted = new Set(from ? await git.list(root, 'diff', '--cached', '--no-renames', '--name-only', '--diff-filter=D', '-z', from) : []);
	const names = entries.filter(([file, mark]) => mark !== 'other' && mark !== 'unreadable' && !(mark === 'deleted' && deleted.has(file))).map(([file]) => file);
	if (names.length) await git.run(root, ['--literal-pathspecs', 'add', '-A', '--pathspec-from-file=-', '--pathspec-file-nul'], { input: names.map(file => `${file}\0`).join('') });
	const tree = await git.out(root, 'write-tree');
	if (from && tree === await git.out(root, 'rev-parse', `${from}^{tree}`)) return null;
	const sha = await git.out(root, 'commit-tree', tree, ...(from ? ['-p', from] : []), '-m', message);
	const actual = await git.list(root, 'diff-tree', '--root', '--no-commit-id', '--no-renames', '--name-only', '-r', '-z', sha);
	if (actual.some(file => !Object.hasOwn(files, file)) || !matches() || ref !== await git.out(root, 'symbolic-ref', 'HEAD')) changed();
	await git.run(root, ['update-ref', '-m', message, ref, sha, from ?? '0'.repeat(sha.length)]);
	return sha;
}
