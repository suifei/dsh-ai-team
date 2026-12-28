/**
 * Git-backed task workspaces.
 *
 * This is deliberately a small adapter, not another version control system.
 * Git owns commits and merges; the plugin owns the team integration branch,
 * task worktrees and the policy for when a commit may enter that branch.
 * No function here checks out a branch in, writes to, or pushes from the
 * user's original working tree.
 */

import { exec, execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify, stripVTControlCharacters } from 'node:util';
import { DEFAULT_INTEGRATION_CHECK } from '../domain/policy.js';
import { isCommit } from './collaboration-git.js';

const execFileAsync = promisify(execFile);
const execAsync = promisify(exec);

function integrationCheckFailure(error, check) {
	if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') return '检查输出超过 4 MiB，请减少日志输出。';
	if (error.killed) return '检查超时，已终止。';
	// Git 的 --check 写 stdout，stderr 通常为空。不要退回 error.message，它会回显完整命令和参数。
	for (const stream of [error.stderr, error.stdout]) {
		let output = stripVTControlCharacters(String(stream ?? '')).replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
		// 只保留文件、行号和原因，避免把源码写到账本。
		if (check.trim() === DEFAULT_INTEGRATION_CHECK) output = output.replace(/^\+.*$/gm, '');
		output = output.trim();
		if (output) return output.slice(-600).replace(/^[\udc00-\udfff]/, '');
	}
	return Number.isInteger(error.code) ? `检查命令退出码 ${error.code}，没有输出。` : '无法运行检查命令，请核对命令和运行环境。';
}

async function defaultGit(cwd, args, { timeout = 60_000, env, signal } = {}) {
	return await execFileAsync('git', ['-C', cwd, '--no-pager', ...args], {
		windowsHide: true,
		timeout, env, signal,
		maxBuffer: 8 * 1024 * 1024,
	});
}

export function teamIntegrationBranch(projectId) {
	return `dsh-ai-team/${projectId}/integration`;
}

export function taskBranch(projectId, taskNumber, attemptId) {
	return `dsh-ai-team/${projectId}/task-${taskNumber}-${attemptId.slice(-8)}`;
}

async function previewBaselineFiles(workspacePath, dataDir) {
	const temp = join(dataDir, 'git', `init-preview-${randomUUID().replaceAll('-', '')}`);
	await mkdir(dirname(temp), { recursive: true });
	try {
		await execFileAsync('git', ['init', '--bare', '-q', temp], { windowsHide: true });
		await execFileAsync('git', ['--git-dir', temp, '--work-tree', workspacePath, 'add', '-A'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
		const raw = String((await execFileAsync('git', ['--git-dir', temp, '--work-tree', workspacePath, 'ls-files', '-z'], { windowsHide: true })).stdout ?? '');
		const tree = (await execFileAsync('git',['--git-dir',temp,'write-tree'],{windowsHide:true})).stdout.trim();
		return {files:raw.split('\0').filter(Boolean),token:createHash('sha256').update(tree).digest('hex')};
	} finally {
		await rm(temp, { recursive: true, force: true }).catch(() => {});
	}
}

/** Preview a local repository baseline without creating `.git` in the project. */
export async function previewGitBaseline({ workspacePath, dataDir }) {
	const {files,token} = await previewBaselineFiles(workspacePath, dataDir);
	return { count: files.length, sample: files.slice(0, 40), token };
}

/** Human-confirmed local repository creation. No remote is configured. */
export async function initializeGitBaseline({ workspacePath, dataDir, token }) {
	const {files,token:actual} = await previewBaselineFiles(workspacePath, dataDir);
	if (actual !== token) {
		const error = new Error('项目文件在确认后发生了变化，请重新预览后再创建本地仓库');
		error.code = 'E_CONFLICT';
		throw error;
	}
	const gitDir = join(workspacePath, '.git');
	if (existsSync(gitDir)) throw new Error('项目已经有 .git，未改写现有仓库');
	await execFileAsync('git', ['-C', workspacePath, 'init', '-q'], { windowsHide: true });
	try {
		await execFileAsync('git', ['-C', workspacePath, 'add', '-A'], { windowsHide: true, maxBuffer: 8 * 1024 * 1024 });
		const tree = (await execFileAsync('git',['-C',workspacePath,'write-tree'],{windowsHide:true})).stdout.trim();
		if (createHash('sha256').update(tree).digest('hex') !== token) throw new Error('项目内容发生变化，请重新预览');
		await execFileAsync('git', ['-C', workspacePath, '-c', 'user.name=DSH AI Team', '-c', 'user.email=ai-team@localhost',
			'-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-q', '-m', 'Initial baseline for AI Team'], { windowsHide: true });
		const head = String((await execFileAsync('git', ['-C', workspacePath, 'rev-parse', 'HEAD'], { windowsHide: true })).stdout ?? '').trim();
		return { head, count: files.length };
	} catch (error) {
		await rm(gitDir, { recursive: true, force: true }).catch(() => {});
		throw error;
	}
}

export class GitWorkspaceManager {
	constructor({ workspacePath, dataDir, projectId, git = defaultGit }) {
		if (!workspacePath || !dataDir || !projectId) throw new Error('workspacePath, dataDir and projectId are required');
		this.workspacePath = workspacePath;
		this.dataDir = dataDir;
		this.projectId = projectId;
		this.git = git;
		this.integrationBranch = teamIntegrationBranch(projectId);
		this.integrationPath = join(dataDir, 'git', 'integration');
	}

	async run(cwd, args, options) {
		return await this.git(cwd, args, options);
	}

	async currentHead(cwd = this.workspacePath) {
		return String((await this.run(cwd, ['rev-parse', '--verify', 'HEAD^{commit}'])).stdout ?? '').trim();
	}

	async branchHead(ref) {
		return String((await this.run(this.workspacePath, ['rev-parse', '--verify', `refs/heads/${ref}^{commit}`])).stdout ?? '').trim();
	}

	async integrationReady() {
		try {
			const head = await this.branchHead(this.integrationBranch);
			return head === '' ? null : { branch: this.integrationBranch, head };
		} catch {
			return null;
		}
	}

	/**
	 * Create the team's integration branch from the user's current baseline,
	 * without checking it out in the user's tree. Safe to call repeatedly.
	 */
	async ensureIntegration(initialCommit) {
		const existing = await this.integrationReady();
		if (existing !== null) {
			if (initialCommit && existing.head !== initialCommit) throw new Error('集成分支已存在，请重新核对版本');
			return existing;
		}
		const base = initialCommit ?? await this.currentHead();
		// update-ref refuses to overwrite a branch that appeared while this call
		// was racing; a concurrent teammate will simply observe its result.
		await this.run(this.workspacePath, ['update-ref', `refs/heads/${this.integrationBranch}`, base, '0'.repeat(base.length)]);
		await mkdir(dirname(this.integrationPath), { recursive: true });
		if (!existsSync(this.integrationPath)) {
			await this.run(this.workspacePath, ['worktree', 'add', this.integrationPath, this.integrationBranch]);
		}
		return { branch: this.integrationBranch, head: base };
	}

	integrationWorktree() {
		return this.integrationPath;
	}

	/**
	 * Allocate a fresh branch/worktree from the current integration head.
	 * @returns {Promise<{id:string,branch:string,worktree:string,base:string}>}
	 */
	async prepareAttempt({ taskNumber, number, attemptId = `att_${randomUUID().replaceAll('-', '')}` }) {
		const integration = await this.ensureIntegration();
		const n = taskNumber ?? number;
		const branch = taskBranch(this.projectId, n ?? 'x', attemptId);
		const worktree = join(this.dataDir, 'git', 'attempts', attemptId);
		await mkdir(dirname(worktree), { recursive: true });
		try {
			await this.run(this.workspacePath, ['worktree', 'add', '-b', branch, worktree, integration.head]);
		} catch (error) {
			// Leave no half-registered worktree. `remove --force` is harmless if
			// add failed before registration and cannot touch the user's tree.
			await this.run(this.workspacePath, ['worktree', 'remove', '--force', worktree]).catch(() => {});
			await rm(worktree, { recursive: true, force: true }).catch(() => {});
			throw error;
		}
		return { id: attemptId, branch, worktree, base: integration.head };
	}

	/** Freeze a submitted task as a commit without touching the user's checkout. */
	async snapshotAttempt(attempt, { taskNumber, summary = '' } = {}) {
		if (!attempt?.worktree) throw new Error('attempt has no worktree');
		let head = await this.currentHead(attempt.worktree);
		const status = String((await this.run(attempt.worktree, ['status', '--porcelain=v1', '--untracked-files=normal'])).stdout ?? '').trim();
		if (status !== '') {
			await this.run(attempt.worktree, ['add', '-A']);
			const staged = await this.run(attempt.worktree, ['diff', '--cached', '--quiet']).then(() => false, error => error?.code === 1);
			if (staged) {
				const message = `task #${taskNumber ?? '?'}: ${String(summary).replace(/\s+/g, ' ').slice(0, 100) || 'delivery'}`;
				await this.run(attempt.worktree, [
					'-c', 'user.name=DSH AI Team', '-c', 'user.email=ai-team@localhost',
					'-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', message,
				]);
				head = await this.currentHead(attempt.worktree);
			}
		}
		return { head, changed: head !== attempt.base };
	}

	/** Materialize an immutable review checkout for a submitted commit. */
	async reviewWorktree(commit, path = join(this.dataDir, 'git', 'reviews', randomUUID().replaceAll('-', ''))) {
		await mkdir(dirname(path), { recursive: true });
		if (existsSync(path)) {
			try {
				const head = String((await this.run(path, ['rev-parse', '--verify', 'HEAD^{commit}'])).stdout ?? '').trim();
				if (head === commit) return path;
			} catch { /* stale or incomplete checkout: recreate it */ }
			await this.removeWorktree(path);
		}
		await this.run(this.workspacePath, ['worktree', 'add', '--detach', path, commit]);
		return path;
	}

	async removeWorktree(path) {
		if (!path) return;
		const absolute = path.replaceAll('\\', '/');
		const expectedPrefix = this.dataDir.replaceAll('\\', '/').replace(/\/+$/, '') + '/git/';
		if (!absolute.startsWith(expectedPrefix)) throw new Error('refusing to remove a worktree outside the team data directory');
		await this.run(this.workspacePath, ['worktree', 'remove', '--force', path]).catch(async () => {
			await rm(path, { recursive: true, force: true });
			await this.run(this.workspacePath, ['worktree', 'prune']).catch(() => {});
		});
	}

	async listWorktrees() {
		const raw = String((await this.run(this.workspacePath, ['worktree', 'list', '--porcelain'])).stdout ?? '');
		return raw.split(/\r?\n\r?\n/).filter(Boolean).map(block => {
			const row = {};
			for (const line of block.split(/\r?\n/)) {
				const at = line.indexOf(' ');
				if (at < 0) row[line.trim()] = true;
				else row[line.slice(0, at).trim()] = line.slice(at + 1).trim();
			}
			return row;
		});
	}

	async integrationContains(commit) {
		try {
			await this.run(this.workspacePath, ['merge-base', '--is-ancestor', commit, 'refs/heads/'+this.integrationBranch]);
			return true;
		} catch {
			return false;
		}
	}

	// Validate the recorded destination again at acceptance. A team delivery
	// lives in its own worktree; a shared checkout must still be clean.
	async containsDelivery(delivery) {
		if (!isCommit(delivery?.commit)) return false;
		const {commit,branch}=delivery;
		try {
			if (branch!==undefined) {
				if (branch!==this.integrationBranch) return false;
				const {stdout}=await this.run(this.integrationWorktree(),['symbolic-ref','--quiet','HEAD']);
				return stdout.trim()==='refs/heads/'+branch && await this.integrationContains(commit);
			}
			await this.run(this.workspacePath,['merge-base','--is-ancestor',commit,'HEAD']);
			const {stdout}=await this.run(this.workspacePath,['status','--porcelain=v1','--untracked-files=normal','--ignore-submodules=none']);
			return stdout==='';
		} catch {
			return false;
		}
	}

	async runIntegrationCheck(worktree, check, timeoutMs = 300_000) {
		if (!check?.trim()) return;
		try {
			await execAsync(check, { cwd: worktree, timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 });
		} catch (error) {
			const failed = new Error(`合入检查未通过：${integrationCheckFailure(error, check)}`);
			failed.code = 'E_INTEGRATION_CHECK';
			failed.timedOut = error?.killed === true;
			throw failed;
		}
	}

	/**
	 * Serialize an accepted commit into the team integration branch. Callers
	 * hold the team command lock, so only one merge is in flight. A conflict
	 * aborts before moving the branch and never touches the user's checkout.
	 */
	async mergeIntoIntegration(commit, { taskNumber, check = '', timeoutMs = 300_000, expectedBase } = {}) {
		await this.ensureIntegration();
		if (await this.integrationContains(commit)) {
			return { merged: true, already: true, head: await this.branchHead(this.integrationBranch) };
		}
		const worktree = this.integrationWorktree();
		const dirty = String((await this.run(worktree, ['status', '--porcelain=v1', '--untracked-files=no'])).stdout ?? '').trim();
		if (dirty !== '') throw new Error('team integration worktree has uncommitted changes');
		const before = await this.branchHead(this.integrationBranch);
		if (expectedBase && before !== expectedBase) throw new Error('上游已更新，请同步最新版、复验并重新交付');
		try {
			await this.run(worktree, [
				'-c', 'user.name=DSH AI Team', '-c', 'user.email=ai-team@localhost', '-c', 'commit.gpgsign=false',
				'merge', '--no-ff', '--no-commit', commit,
			]);
			await this.runIntegrationCheck(worktree, check, timeoutMs);
			if (expectedBase && (await this.branchHead(this.integrationBranch) !== expectedBase ||
				(await this.run(worktree, ['write-tree'])).stdout.trim() !==
				(await this.run(worktree, ['rev-parse', commit + '^{tree}'])).stdout.trim())) {
				throw new Error('集成分支或待提交内容已变化，请重新复核');
			}
			await this.run(worktree, [
				'-c', 'user.name=DSH AI Team', '-c', 'user.email=ai-team@localhost', '-c', 'commit.gpgsign=false',
				'commit', '--no-verify', '-m', `task #${taskNumber ?? '?'}: accept into team integration`,
			]);
		} catch (error) {
			let conflicts = [];
			try {
				conflicts = String((await this.run(worktree, ['diff', '--name-only', '--diff-filter=U', '-z'])).stdout ?? '').split('\0').filter(Boolean);
			} catch { /* best-effort report */ }
			await this.run(worktree, ['merge', '--abort']).catch(() => {});
			const conflictError = new Error(error.code === 'E_INTEGRATION_CHECK' ? error.message : conflicts.length
				? `合入冲突：${conflicts.slice(0, 6).join('、')}${conflicts.length > 6 ? ` 等 ${conflicts.length} 个文件` : ''}`
				: `无法合入提交：${(error?.stderr?.trim() || error?.stdout?.trim() || error?.message || 'Git 未返回原因').slice(0, 300)}`);
			conflictError.code = error.code === 'E_INTEGRATION_CHECK' ? error.code
				: conflicts.length ? 'E_MERGE_CONFLICT' : 'E_MERGE_FAILED';
			conflictError.conflicts = conflicts;
			throw conflictError;
		}
		await this.run(worktree, ['reset', '--hard', 'HEAD']).catch(() => {});
		await this.run(worktree, ['clean', '-fd']).catch(() => {});
		const head = await this.branchHead(this.integrationBranch);
		if (head === before) throw new Error('integration merge did not advance the team branch');
		return { merged: true, already: false, head, previous: before };
	}

	async rollbackIntegration(previous, merged) {
		if (!previous || !merged) return;
		const current = await this.branchHead(this.integrationBranch);
		if (current !== merged) return;
		await this.run(this.integrationWorktree(), ['reset', '--hard', previous]);
	}

	/**
	 * Once a Task is finally accepted and its commit is an ancestor of the team
	 * integration branch, detach its worktree and delete the task branch. The
	 * directory remains usable by a live session, while no finished task leaves
	 * an unmerged branch behind.
	 */
	async finalizeAttempt(attempt) {
		if (!attempt?.branch) return { branchDeleted: false };
		try {
			await this.run(this.workspacePath, ['merge-base', '--is-ancestor', attempt.branch, this.integrationBranch]);
		} catch {
			return { branchDeleted: false };
		}
		if (attempt.worktree && existsSync(attempt.worktree)) {
			await this.run(attempt.worktree, ['checkout', '--detach', '-q']).catch(() => {});
		}
		try {
			// `-d` compares against the user's currently checked-out branch, not
			// the team integration branch; ancestry was verified above, so delete
			// the merged task ref without requiring the user to merge first.
			await this.run(this.workspacePath, ['branch', '-D', attempt.branch]);
			return { branchDeleted: true };
		} catch (error) {
			return { branchDeleted: false, error: String(error?.stderr ?? error?.message ?? error).slice(0, 300) };
		}
	}
}
