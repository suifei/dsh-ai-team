const reasons = new Set(['thread_reply', 'changes_requested', 'review_requested', 'pmo_dispatch']);

export function isTaskNotice(plan) {
	return Boolean(plan.taskId && reasons.has(plan.reason));
}

// A tool call establishes an attempted action on a card. Several notifications
// can precede the same call. Neither is proof that the notification caused it.
export function taskNoticeActivity(events, actionsBySession = new Map()) {
	const actions = new Map();
	for (const [sessionId, calls] of actionsBySession) {
		const byCard = new Map();
		for (const call of calls) {
			if (!byCard.has(call.taskId)) byCard.set(call.taskId, []);
			byCard.get(call.taskId).push(call);
		}
		for (const list of byCard.values()) list.sort((a, b) => a.at - b.at);
		actions.set(sessionId, byCard);
	}
	const bindings = new Map();
	const rows = [];
	for (const event of events) {
		const p = event.payload;
		if (event.type === 'member/session-bound') bindings.set(p.memberId, p.sessionId);
		if (event.type !== 'wake/delivered' || !isTaskNotice(p)) continue;
		const sample = p.notice;
		const sessionId = sample ? sample.sessionId : bindings.get(p.memberId);
		const byCard = actions.get(sessionId);
		const at = sample?.at ?? event.at;
		const list = byCard?.get(p.taskId) ?? [];
		let lo = 0;
		let hi = list.length;
		while (lo < hi) {
			const mid = Math.floor((lo + hi) / 2);
			if (list[mid].at <= at) lo = mid + 1;
			else hi = mid;
		}
		const call = list[lo];
		rows.push({
			seq: event.seq, memberId: p.memberId, taskId: p.taskId, reason: p.reason, at, deliveredAt: event.at,
			inTurn: sample?.inTurn ?? null, lastTaskId: sample?.lastTaskId ?? null, assignedTaskId: sample?.assignedTaskId ?? null,
			dependenciesDone: sample?.dependenciesDone ?? null, unblockedBy: sample?.unblockedBy ?? null,
			sessionAvailable: Boolean(byCard), firstAction: call ? { at: call.at, action: call.action } : null,
		});
	}
	return rows;
}

export function noticeWindow(rows, start, end, tasks) {
	const recent = [];
	let total = 0, crossCard = 0, knownFocus = 0, withAction = 0, missingSession = 0;
	for (let i = rows.length - 1; i >= 0; i--) {
		const row = rows[i];
		if (row.deliveredAt <= start || row.deliveredAt > end) continue;
		total++;
		if (row.lastTaskId && row.inTurn) {
			knownFocus++;
			if (row.lastTaskId !== row.taskId) crossCard++;
		}
		if (!row.sessionAvailable) missingSession++;
		const firstAction = row.firstAction?.at <= end ? row.firstAction : null;
		if (firstAction) withAction++;
		if (recent.length < 20) recent.push({
			...row, firstAction, number: tasks[row.taskId]?.number,
			lastTaskNumber: tasks[row.lastTaskId]?.number, unblockedNumber: tasks[row.unblockedBy]?.number,
		});
	}
	return { total, crossCard, knownFocus, withAction, missingSession, recent };
}
