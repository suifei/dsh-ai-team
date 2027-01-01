/** 把核心的状态投影成现有界面能读的任务卡、讨论和收件箱。只读：界面上看到的都来自核心，不另存一份。 */
const STATUS = { planned: 'pending', open: 'pending', claimed: 'in_progress', changes_requested: 'in_progress', blocked: 'in_progress', in_review: 'pending_acceptance', merging: 'pending_acceptance', done: 'done', void: 'cancelled' };
export const taskId = (id) => `core_${id}`, noticeId = (id) => `core_${id}`;
/** 界面里的编号 → 计划里的编号。不是核心的任务，返回 null。 */
export const leafOf = (id) => typeof id === 'string' && id.startsWith('core_') ? id.slice(5) : null;
const SPEAKER = { system: '系统', qa: 'QA', pmo: 'PMO', handoff: '交接笔记' };

/**
 * 对话按处理的先后排：一句话轮到了才进来，排在上一句的回复后面，它自己的回复跟在它后面。还没轮到的不在对话里，另外列出来。
 * PMO 一次答一句，所以上一句的回复写出来，就是轮到下一句的时候：看每条回复答的是哪几句（answers），先后就都有了。
 * stream：账本里的对话，按时间排；queue：核心里还没答完的；waiting：还在等人类回答的提案和提问，标在说它的那一句上。talking：负责人手上有没有一句，现在再说的要排队。
 */
export function conversation(stream, queue, waiting = []) {
	const asks = new Map(waiting.map(({ id, kind, proposal, options }) => [id, { ask: { id: noticeId(id), kind, ...(options ? { options } : {}), ...(proposal ? { proposal } : {}) } }]));
	const open = new Map(queue.filter((row) => row.ref).map((row) => [row.ref, row])), replies = stream.filter((row) => row.answers), answered = new Map();
	for (const { seq, answers } of replies) for (const id of answers) if (!answered.has(id)) answered.set(id, seq);
	const place = (row) => { const end = answered.get(row.id) ?? (open.has(row.id) ? Infinity : 0); return Math.max(row.seq, replies.findLast((one) => one.seq < end)?.seq ?? 0); };
	const lines = stream.filter((row) => open.get(row.id)?.state !== 'waiting').map((row) => ({ row, at: row.kind === 'human_message' ? place(row) : row.seq, asked: row.kind === 'human_message' }));
	lines.sort((a, b) => a.at - b.at || a.asked - b.asked || a.row.seq - b.row.seq);
	const said = new Map(stream.map((row) => [row.id, row]));
	return {
		talking: queue.some((row) => row.state !== 'waiting'),
		stream: lines.map(({ row }) => open.has(row.id) ? { ...row, turn: open.get(row.id).state } : asks.has(row.notice) ? { ...row, ...asks.get(row.notice) } : row),
		queue: queue.filter((row) => row.state === 'waiting').map(({ id, ref, text, at }) => { const from = said.get(ref); return { id, messageId: ref, body: from?.body ?? text, attachments: from?.attachments ?? [], seq: from?.seq ?? null, projectId: from?.projectId ?? null, at }; }),
	};
}

/** members：账本里的成员表，用名字对上编号。任务的编号和团队对话里说的一样：发布了是 #3，还在计划里是 #T4。 */
export function projectTasks(view, members, ownerId) {
	const ids = new Map(Object.values(members).map((member) => [member.name, member.id])), goals = new Map(view.goals.map((goal) => [goal.id, goal.text]));
	const tasks = {}, threads = {}, first = new Map();
	for (const [at, row] of view.tasks.entries()) {
		const number = row.number ?? row.id, id = taskId(row.id), status = STATUS[row.status], talk = row.comments, said = (step) => talk.findLast((one) => one.step === step)?.text ?? null;
		if (!first.has(row.goal)) first.set(row.goal, number);
		const assigneeId = ids.get(row.owner) ?? null, reviewerId = ids.get(row.reviewer ?? row.approved) ?? null, handed = status === 'pending_acceptance' || status === 'done', back = talk.findLast((one) => one.step === 'returned');
		// 凭什么算做完：QA 审过以后写的、检查的结果、合进去的提交
		const evidence = status === 'done' ? [said('approved'), row.best, row.commit && { label: '主分支上的提交', ref: row.commit }].filter(Boolean) : [];
		tasks[id] = {
			id, number, order: at + 1, title: row.title, status, revision: row.updated ?? 0, core: true,
			ownerId, accountableOwnerId: ownerId, assigneeId, reviewerId, blockedBy: row.deps.map(taskId), writeScopes: row.scope,
			goalPath: { id: row.goal, firstNumber: first.get(row.goal), title: goals.get(row.goal) ?? row.goal },
			claimHistory: [], claimedAt: row.claimed, reviewRound: row.round + (handed ? 1 : 0), resultDefinition: [row.detail, `验收标准：${row.accept}`, ...row.checks.map((command) => `验收命令：${command}`)].filter(Boolean).join('\n\n'),
			work: { state: row.status, kind: row.kind, meant: status === 'pending' ? row.who : null, tries: row.tries, returns: row.round, best: status === 'in_progress' ? row.best : null, stuck: row.stuck, detail: row.detail, accept: row.accept, checks: row.checks },
			evidence, ...(row.commit ? { gitAttempt: { state: 'integrated', commit: row.commit } } : row.status === 'merging' ? { gitAttempt: { state: 'queued' } } : {}), summary: handed ? said('submitted') : null, humanExecuted: false, irreversible: false, qaRequired: true, qaChecklist: [], qaChecks: [], originRefs: [],
			createdAt: row.created, updatedAt: row.updated, acceptedAt: status === 'done' ? row.closed : null, cancelledAt: status === 'cancelled' ? row.closed : null,
			reviewTargetId: reviewerId, tombstone: false,
			lastReview: row.status === 'changes_requested' && back ? { round: row.round, verdict: 'changes_requested', note: back.text, reviewerId: ids.get(back.member) ?? null, at: back.at } : null,
		};
		if (talk.length > 0) {
			const entries = talk.slice(-200).map((one, n) => ({ seq: n + 1, id: `${id}_${n + 1}`, taskId: id, authorId: ids.get(one.member) ?? ownerId, body: one.role !== 'handoff' && (ids.has(one.member) || one.role === 'pmo') ? one.text : `【${SPEAKER[one.role] ?? one.member}】${one.text}`, at: one.at, mentions: [] }));
			threads[id] = { taskId: id, headSeq: entries.length, lastAuthorId: entries.at(-1).authorId, lastAt: entries.at(-1).at, entries };
		}
	}
	return { tasks, threads };
}

const CLIP = 80;
export const brief = (text) => { const line = text.trim().split('\n')[0]; return line.length > CLIP ? `${line.slice(0, CLIP)}…` : line; };
const TITLE = { setup: ({ text }) => brief(text), proposal: ({ proposal }) => `方案等你确认（提案 #${proposal}）`, question: ({ text }) => brief(text), stalled: ({ text }) => brief(text) };
/** 同意提案时点的那一项。 */
export const CONFIRM = '确认';

/** 等着人类的，放进收件箱。回答了就没有了，不留记录：对话里都有。 */
export function inboxOf(view, humanId) {
	const tasks = new Map(view.tasks.filter((row) => row.number !== null).map((row) => [row.number, taskId(row.id)]));
	return Object.fromEntries(view.waiting.map((row) => { const id = noticeId(row.id); return [id, {
		id, memberId: humanId, type: 'decision_required', requiresDecision: true, state: 'unread', createdAt: row.at, updatedAt: row.at,
		ref: { core: row.kind, humanOnly: true, title: TITLE[row.kind](row), ...(row.proposal ? { proposal: row.proposal } : {}), ...(row.issue ? { taskId: tasks.get(row.issue) } : {}), questions: [{ id: 'reply', text: row.text, ...(row.proposal ? { options: [CONFIRM] } : row.options?.length ? { options: row.options } : {}) }] },
	}]; }));
}

/** 人类在收件箱里、在按钮上回答的，写成他在对话里会说的话：写明答的是哪一件，负责人不用猜，也不会当成同意了别的。 */
export function answerText({ kind, proposal, issue, text, options }, answer) {
	if (kind === 'setup' || (kind === 'question' && options?.includes(answer))) return answer;
	if (kind === 'proposal') return answer === CONFIRM || answer.startsWith(`${CONFIRM}\n`) ? `确认提案 #${proposal}${answer.slice(CONFIRM.length)}` : `关于提案 #${proposal}：${answer}`;
	return issue ? `关于任务 #${issue}：${answer}` : `关于“${brief(text)}”：${answer}`;
}
