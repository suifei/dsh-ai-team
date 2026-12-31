/** 把核心的状态投影成现有界面能读的任务卡和讨论。只读：界面上看到的都来自核心，不另存一份。 */
const STATUS = { planned: 'pending', open: 'pending', claimed: 'in_progress', changes_requested: 'in_progress', blocked: 'in_progress', in_review: 'pending_acceptance', merging: 'pending_acceptance', done: 'done', void: 'cancelled' };
export const taskId = (id) => `core_${id}`;
const SPEAKER = { system: '系统', qa: 'QA', pmo: 'PMO', handoff: '交接笔记' };

/** members：账本里的成员表，用名字对上编号。任务的编号和团队对话里说的一样：发布了是 #3，还在计划里是 #T4。 */
export function projectTasks(view, members, ownerId) {
	const ids = new Map(Object.values(members).map((member) => [member.name, member.id])), goals = new Map(view.goals.map((goal) => [goal.id, goal.text]));
	const tasks = {}, threads = {}, first = new Map();
	for (const [at, row] of view.tasks.entries()) {
		const number = row.number ?? row.id, id = taskId(row.id), status = STATUS[row.status], talk = row.comments;
		if (!first.has(row.goal)) first.set(row.goal, number);
		const assigneeId = ids.get(row.owner) ?? null, reviewerId = ids.get(row.reviewer) ?? null, last = talk.findLast((one) => one.role === 'qa' || one.role === 'system');
		const note = row.status === 'blocked' ? `卡住了：${talk.at(-1)?.text ?? ''}` : row.best && status === 'in_progress' ? `当前最佳成果：${row.best}` : null;
		tasks[id] = {
			id, number, order: at + 1, title: row.title, status, revision: 1 + talk.length, core: true,
			ownerId, accountableOwnerId: ownerId, assigneeId, reviewerId, blockedBy: row.deps.map(taskId), writeScopes: row.scope,
			goalPath: { firstNumber: first.get(row.goal), title: goals.get(row.goal) ?? row.goal },
			claimHistory: [], reviewRound: row.round, resultDefinition: [row.detail, `验收标准：${row.accept}`, ...row.checks.map((command) => `验收命令：${command}`), note].filter(Boolean).join('\n\n'),
			evidence: [], summary: status === 'pending_acceptance' || status === 'done' ? talk.findLast((one) => one.role === 'agent')?.text ?? null : null, humanExecuted: false, irreversible: false, qaRequired: true, qaChecklist: [], qaChecks: [], originRefs: [],
			createdAt: row.created, updatedAt: row.updated, acceptedAt: status === 'done' ? row.closed : null, cancelledAt: status === 'cancelled' ? row.closed : null,
			reviewTargetId: reviewerId, tombstone: false,
			lastReview: row.status === 'changes_requested' && last ? { round: row.round, verdict: 'changes_requested', note: last.text, reviewerId: null, at: last.at } : null,
		};
		if (talk.length > 0) {
			const entries = talk.slice(-200).map((one, n) => ({ seq: n + 1, id: `${id}_${n + 1}`, taskId: id, authorId: ids.get(one.member) ?? ownerId, body: one.role !== 'handoff' && (ids.has(one.member) || one.role === 'pmo') ? one.text : `【${SPEAKER[one.role] ?? one.member}】${one.text}`, at: one.at, mentions: [] }));
			threads[id] = { taskId: id, headSeq: entries.length, lastAuthorId: entries.at(-1).authorId, lastAt: entries.at(-1).at, entries };
		}
	}
	return { tasks, threads };
}
