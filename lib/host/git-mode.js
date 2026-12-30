/**
 * Per-project decision between shared-directory and Git worktree execution.
 * Readiness is derived from the actual repository and unfinished shared work;
 * there is no manually persisted mode that can disagree with reality.
 */

import { realpathSync } from 'node:fs';
import { join, relative } from 'node:path';
import { pairedReviewer } from '../domain/policy.js';
import { GitWorkspaceManager } from './git-workspace.js';
import { probeGitWorkspace } from './git-status.js';

const ACTIVE = new Set(['in_progress', 'pending_acceptance']);

function reviewName(taskId, commit, reviewerId) {
	const safe = value => String(value).replace(/[^A-Za-z0-9._-]/g, '_');
	return `${safe(taskId)}-${commit.slice(0, 12)}-${safe(reviewerId)}`;
}

export class GitModeController {
	constructor({ projectId, dataDir, workspacePath, service, git, diag = null, enabled = true }) {
		this.projectId = projectId;
		this.dataDir = dataDir;
		this.workspacePath = workspacePath;
		this.service = service;
		this.diag = diag;
		this.enabled = enabled;
		this.manager = workspacePath
			? new GitWorkspaceManager({ workspacePath, dataDir, projectId, ...(git ? { git } : {}) })
			: null;
		this.git = git;
		this.last = null;
		this.serial = Promise.resolve();
	}

	async readiness() {
		if (!this.enabled) {
			this.last = { mode: 'shared', ready: false, reason: 'experimental_disabled',
				message: 'Git 并行执行尚未启用：完整合入与验收流程仍在开发中' };
			return this.last;
		}
		const probe = await probeGitWorkspace(this.workspacePath, this.git ? { git: this.git } : {});
		const gitStarted = Object.values(this.service.state.tasks ?? {}).some(task => task.gitAttempt);
		if (!probe.ready) {
			this.last = probe.reason === 'experimental_disabled' || !gitStarted
				? { mode: 'shared', ready: false, ...probe }
				: { ...probe, mode: 'paused', ready: false, message: probe.message + '；已建立 Git 任务的项目不会悄悄退回共享写入' };
			return this.last;
		}
		if (String(this.service.state.projects?.[this.projectId]?.integrationCheck ?? '').trim() === '') {
			this.last = {
				...probe, mode: gitStarted ? 'paused' : 'shared', ready: false, reason: 'check_missing',
				message: '请先为项目设置合入检查命令，未设置时继续使用共享目录模式',
			};
			return this.last;
		}
		const activeShared = Object.values(this.service.state.tasks ?? {}).filter(task =>
			task.tombstone !== true && ACTIVE.has(task.status) && !task.gitAttempt && !task.handoff);
		if (activeShared.length > 0) {
			this.last = {
				...probe,
				mode: 'switching', ready: false, reason: 'waiting_active',
				waitingTaskIds: activeShared.map(task => task.id),
				message: 'Git 已可用，但仍有在共享目录执行或待验收的任务；收尾后才切换，避免混合写入。',
			};
			return this.last;
		}
		this.last = { ...probe, mode: 'git', ready: true };
		return this.last;
	}

	/** Prepare the member's worktree before waking the session that will claim it. */
	prepareAttempt(taskId, memberId) {
		const run = this.serial.then(() => this.#prepareAttempt(taskId, memberId));
		this.serial = run.then(() => undefined, () => undefined);
		return run;
	}

	async #prepareAttempt(taskId, memberId) {
		let task = this.service.state.tasks?.[taskId];
		if (!task || task.tombstone === true) return null;
		if (task.gitAttempt) return task.gitAttempt.memberId === memberId ? { task, attempt: task.gitAttempt } : null;
		if (task.status !== 'pending' || task.assigneeId !== null && task.assigneeId !== memberId) return null;
		if (!this.manager) return null;
		const ready = await this.readiness();
		if (ready.mode !== 'git') return null;
		let worktree;
		try {
			worktree = await this.manager.prepareAttempt({ taskNumber: task.number });
			const updated = await this.service.prepareGitAttempt({
				projectId: this.projectId, taskId, memberId,
				attempt: { ...worktree, createdAt: Date.now() },
			});
			return { task: updated, attempt: updated?.gitAttempt ?? null };
		} catch (error) {
			if (worktree?.worktree) await this.manager.removeWorktree(worktree.worktree).catch(() => {});
			// A concurrent plan may have won the race. Reuse its attempt instead of
			// treating the loser as a runtime failure.
			task = this.service.state.tasks?.[taskId];
			if (task?.gitAttempt?.memberId === memberId) return { task, attempt: task.gitAttempt };
			this.diag?.append?.({ ev: 'git.attempt.prepare.fail', projectId: this.projectId, taskId, memberId, message: error?.message ?? String(error) });
			this.last = { ...(this.last ?? {}), mode: 'paused', ready: false, reason: 'prepare_failed', message: error?.message ?? String(error) };
			return null;
		}
	}

	// Derive the expected root from the live assignment, never from a shell
	// receipt. The progress tracker compares each receipt's own cwd to this root.
	deliveryRoot(taskId, memberId, sessionId) {
		const state = this.service.state;
		const task = state.tasks?.[taskId];
		if (!task || task.tombstone || !sessionId || state.members?.[memberId]?.sessionId !== sessionId) return;
		const attempt = task.gitAttempt;
		let subpath;
		if (task.status === 'pending_acceptance') {
			const commit = attempt?.commit ?? task.handoff?.delivery?.commit;
			if (!/^[0-9a-f]{40,64}$/i.test(commit) || pairedReviewer(state, task)?.id !== memberId) return;
			subpath = join('git', 'reviews', reviewName(taskId, commit, memberId));
		} else {
			if (!['pending', 'in_progress'].includes(task.status) || task.assigneeId !== memberId ||
				attempt?.memberId !== memberId || attempt.sessionId !== sessionId || !attempt.worktree ||
				!/^att_[a-zA-Z0-9_-]+$/.test(attempt.id)) return;
			subpath = join('git', 'attempts', attempt.id);
			if (relative(join(this.dataDir, subpath), attempt.worktree)) return;
		}
		try {
			const expected = join(realpathSync(this.dataDir), subpath);
			if (!relative(expected, realpathSync(expected))) return expected;
		} catch { /* Missing or moved worktrees cannot provide evidence. */ }
	}

	/** Deterministic detached checkout at the exact submitted commit. */
	async prepareReviewWorktree(taskId, reviewerId) {
		const task = this.service.state.tasks?.[taskId];
		const commit = task?.gitAttempt?.commit ?? task?.handoff?.delivery?.commit;
		if (!commit || task.status !== 'pending_acceptance') return null;
		if (!this.manager) return null;
		const path = `${this.dataDir.replaceAll('\\', '/')}/git/reviews/${reviewName(taskId, commit, reviewerId)}`;
		await this.manager.reviewWorktree(commit, path);
		return { path, commit };
	}
}
