/** Where a member's execution tools should work right now. */

/** The active task-scoped worktree, if this member owns one. */
export function activeAttemptWorkspace(member, runtime) {
	const id = member?.id;
	if (typeof id !== 'string') return '';
	const task = Object.values(runtime?.service?.state?.tasks ?? {}).find(entry =>
		['pending', 'in_progress', 'pending_acceptance'].includes(entry.status)
		&& entry.gitAttempt?.memberId === id
		&& typeof entry.gitAttempt.worktree === 'string' && entry.gitAttempt.worktree !== '');
	return task?.gitAttempt.worktree ?? '';
}

/**
 * Keep an explicit legacy member.workspace taking precedence only when there
 * is no task-scoped worktree. The project directory is the shared fallback.
 */
export function memberWorkspace(member, runtime) {
	const workspacePath = runtime?.service?.state?.projects?.[runtime.id]?.workspacePath;
	return activeAttemptWorkspace(member, runtime) || member?.workspace || (typeof workspacePath === 'string' ? workspacePath.trim() : '');
}
