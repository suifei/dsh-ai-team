/**
 * Read-only Git capability check for parallel task workspaces.
 *
 * A directory called `.git` is not enough: worktrees need a real repository
 * root, a committed baseline and a clean source tree. This probe never commits,
 * stashes or switches the user's branch. The caller must keep shared-directory
 * execution when the result is not ready.
 */

import { execFile } from 'node:child_process';
import { realpath, stat } from 'node:fs/promises';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

async function defaultGit(cwd, args, { timeout = 10_000 } = {}) {
	return await execFileAsync('git', ['-C', cwd, '--no-pager', '--no-optional-locks', ...args], {
		windowsHide: true,
		timeout,
		maxBuffer: 2 * 1024 * 1024,
	});
}

const fail = (reason, message, extra = {}) => ({ ready: false, reason, message, ...extra });

/**
 * @param {string} workspacePath
 * @param {{git?: (cwd:string,args:string[])=>Promise<{stdout?:string}>, exists?: (path:string)=>Promise<boolean>, baselineOnly?: boolean}} options
 */
export async function probeGitWorkspace(workspacePath, options = {}) {
	const path = typeof workspacePath === 'string' ? workspacePath.trim() : '';
	if (path === '') return fail('no_workspace', '项目还没有工作目录');
	try {
		const exists = options.exists ? await options.exists(path) : (await stat(path)).isDirectory();
		if (!exists) return fail('no_workspace', '项目工作目录不存在或不是目录');
	} catch {
		return fail('no_workspace', '项目工作目录不存在或无法读取');
	}
	const git = options.git ?? defaultGit;
	let top;
	try {
		top = String((await git(path, ['rev-parse', '--show-toplevel'])).stdout ?? '').trim();
	} catch (error) {
		const missing = error?.code === 'ENOENT';
		return fail(missing ? 'git_missing' : 'not_repository',
			missing ? '没有找到可执行的 Git，无法创建隔离工作树' : '项目目录不是 Git 工作区');
	}
	if (top === '') return fail('not_repository', '项目目录不是 Git 工作区');
	let realTop;
	let realWorkspace;
	try {
		[realTop, realWorkspace] = await Promise.all([realpath(top), realpath(path)]);
	} catch {
		return fail('unreadable', 'Git 仓库路径无法读取');
	}
	if (realTop !== realWorkspace) return fail('not_repository_root', '当前目录是仓库的子目录或由上级仓库管理，请选择仓库根目录');
	let head;
	try {
		head = String((await git(path, ['rev-parse', '--verify', 'HEAD^{commit}'])).stdout ?? '').trim();
	} catch {
		return fail('no_commit', '仓库还没有可用的提交，无法建立并行工作的基线');
	}
	if (!/^[0-9a-f]{40,64}$/i.test(head)) return fail('no_commit', '仓库的 HEAD 没有指向有效提交');
	let status;
	try {
		status = String((await git(path, ['status', '--porcelain=v1', '--untracked-files=normal'])).stdout ?? '');
	} catch {
		return fail('unreadable', '无法读取 Git 工作区状态');
	}
	if (status.trim() !== '' && options.committedOnly !== head) {
		return fail('dirty', '工作区还有未提交的改动或未忽略的文件；请先处理成明确基线，插件不会替你提交', {
			head,
			changes: status.split(/\r?\n/).filter(Boolean).length,
		});
	}
	if (options.baselineOnly) return { ready: true, reason: 'baseline', root: realTop, head };
	// --write-tree needs two commits with common history. Running it against
	// HEAD twice is read-only and proves both worktrees and the merge engine are
	// available before any member is moved.
	try {
		await git(path, ['merge-tree', '--write-tree', head, head], { timeout: 20_000 });
	} catch (error) {
		return fail('unsupported_git', '这份 Git 不支持不触碰工作区的合并预检；请升级 Git 后再启用并行', {
			head,
			detail: String(error?.stderr ?? error?.message ?? '').slice(0, 300),
		});
	}
	return { ready: true, reason: 'ready', root: realTop, head };
}

export const GIT_READINESS_MESSAGES = Object.freeze({
	no_workspace: '项目还没有可用的工作目录',
	git_missing: '没有找到可执行的 Git',
	not_repository: '项目不是 Git 仓库',
	not_repository_root: '项目不是 Git 仓库根目录',
	no_commit: '仓库还没有可用于并行的提交',
	dirty: '工作区有未提交改动，不能把当前文件误当基线',
	unsupported_git: 'Git 版本不支持安全的工作树合并预检',
	unreadable: '无法读取仓库状态',
});
