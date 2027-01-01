/** 只读旧账本。原来的结论、编号和讨论都留在原处，不把旧任务伪装成刚派出去的新任务。 */
import { awaitingIntegration } from '../domain/policy.js';
import { archivedThreadEntries } from '../ledger/fold.js';

export const unfinished = (task) => !task.tombstone && (['pending', 'in_progress', 'pending_acceptance'].includes(task.status) || awaitingIntegration(task));
const line = (label, value) => value && (!Array.isArray(value) || value.length) ? `${label}: ${typeof value === 'string' ? value : JSON.stringify(value)}` : '';

export function earlierTasks({ ledger }) {
	const { tasks, members, threads } = ledger.state;
	return Object.values(tasks ?? {}).filter((task) => !task.tombstone && Number.isSafeInteger(task.number) && task.number > 0).sort((a, b) => a.number - b.number).map((task) => {
		const thread = threads?.[task.id], tail = thread?.entries ?? [], start = tail[0]?.seq ?? 1;
		const entries = start > 1 ? [...archivedThreadEntries(ledger.events, task.id, 0, start - 1), ...tail] : tail;
		const attempt = task.gitAttempt, state = unfinished(task) ? 'open' : task.status === 'done' ? 'done' : 'cancelled';
		const text = [line('Goal', task.goalPath?.title), line('Request', task.description), line('Acceptance criteria', task.resultDefinition), line('Checks', task.qaChecklist),
			line('Progress', task.summary), line('Evidence', task.evidence), line('Review', task.lastReview), line('Review checks', task.qaChecks), line('Cancellation', task.cancelReason),
			line('Earlier branch', attempt?.branch), line('Commit', attempt?.commit), line('Integration', attempt?.state), line('Worktree', attempt?.worktree),
			...entries.map((row) => line(members?.[row.authorId]?.name ?? row.authorId ?? 'Discussion', row.body))].filter(Boolean).join('\n');
		return { number: task.number, title: task.title, state, text, time: Math.max(task.updatedAt ?? 0, thread?.lastAt ?? 0) || null };
	});
}

/** 负责人交出新计划之前，提醒人类这些事还没人接。之后只在任务中心保留旧记录。 */
export function previousBoard(tasks, planned) {
	return Object.fromEntries(Object.entries(tasks ?? {}).map(([id, task]) => {
		if (!unfinished(task)) return [id, task];
		return [id, { ...task, status: planned ? 'cancelled' : 'pending', assigneeId: null, reviewTargetId: null,
			work: { state: planned ? 'earlier' : 'left', detail: task.description ?? '', accept: task.resultDefinition ?? '', checks: task.qaChecklist ?? [] } }];
	}));
}
