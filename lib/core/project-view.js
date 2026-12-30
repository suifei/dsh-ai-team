/** 把任务中心的状态投影成现有界面能读的任务卡和讨论。只读：界面上看到的都来自任务库，不另存一份。 */
import { describe } from './score.js';

const STATUS = { open: 'pending', claimed: 'in_progress', changes_requested: 'in_progress', blocked: 'in_progress', in_review: 'pending_acceptance', merging: 'pending_acceptance' };
export const taskId = (leaf) => `core_${leaf}`;

/** members：账本里的成员表，用名字对上编号。 */
export function projectTasks(hub, members, ownerId) {
	const ids = new Map(Object.values(members).map((member) => [member.name, member.id])), goals = hub.all('select * from goals order by id');
	const tasks = {}, threads = {};
	let number = 0;
	const first = new Map();
	for (const leaf of hub.all('select * from wbs order by seq')) {
		number += 1;
		if (!first.has(leaf.goal)) first.set(leaf.goal, number);
		const issue = hub.issueOf(leaf.id), id = taskId(leaf.id), talk = issue ? hub.talk(issue.id) : [];
		const status = leaf.state === 'done' ? 'done' : leaf.state === 'void' ? 'cancelled' : issue ? STATUS[issue.status] : 'pending';
		const assigneeId = ids.get(issue?.owner) ?? null, reviewerId = ids.get(issue?.reviewer) ?? null, last = talk.findLast((row) => row.who === 'QA' || row.who === '系统');
		const note = issue?.status === 'blocked' ? `卡住了：${talk.at(-1)?.body ?? ''}` : issue?.best_score && status === 'in_progress' ? `当前最佳成果：${describe(issue.best_score)}` : null;
		tasks[id] = {
			id, number, title: issue?.title ?? leaf.title, status, revision: 1 + talk.length, core: true,
			ownerId, accountableOwnerId: ownerId, assigneeId, reviewerId, blockedBy: leaf.deps.map(taskId), writeScopes: issue?.scope ?? leaf.scope,
			goalPath: { firstNumber: first.get(leaf.goal), title: goals.find((goal) => goal.id === leaf.goal)?.text ?? leaf.goal },
			claimHistory: [], reviewRound: issue?.round ?? 0, resultDefinition: [issue?.detail ?? leaf.detail, `验收标准：${issue?.accept ?? leaf.accept}`, ...(issue?.checks ?? leaf.checks).map((command) => `验收命令：${command}`), note].filter(Boolean).join('\n\n'),
			evidence: [], summary: status === 'pending_acceptance' || status === 'done' ? talk.findLast((row) => ids.has(row.who))?.body ?? null : null, humanExecuted: false, irreversible: false, qaRequired: true, qaChecklist: [], qaChecks: [], originRefs: [],
			createdAt: issue?.created_at ?? null, updatedAt: issue?.updated_at ?? null, acceptedAt: status === 'done' ? issue.closed_at : null, cancelledAt: status === 'cancelled' ? issue?.closed_at ?? null : null,
			reviewTargetId: reviewerId, tombstone: false,
			lastReview: issue?.status === 'changes_requested' && last ? { round: issue.round, verdict: 'changes_requested', note: last.body, reviewerId: null, at: last.at } : null,
		};
		if (talk.length > 0) {
			const entries = talk.slice(-200).map((row, at) => ({ seq: at + 1, id: `${id}_${at + 1}`, taskId: id, authorId: ids.get(row.member ?? row.who) ?? ownerId, body: ids.has(row.member ?? row.who) || row.who === 'PMO' ? row.body : `【${row.who}】${row.body}`, at: row.at, mentions: [] }));
			threads[id] = { taskId: id, headSeq: entries.length, lastAuthorId: entries.at(-1).authorId, lastAt: entries.at(-1).at, entries };
		}
	}
	return { tasks, threads };
}
