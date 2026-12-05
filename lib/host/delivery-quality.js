import { ACCEPTANCE_ACTIVITY } from './pmo.js';

const WEEK = 7 * 24 * 60 * 60 * 1000;

function median(values) {
	if (!values.length) return null;
	values.sort((a, b) => a - b);
	return (values[Math.floor((values.length - 1) / 2)] + values[Math.floor(values.length / 2)]) / 2;
}

function qualityWindow(tasks, events, turns, start, end) {
	const inWindow = at => at > start && at <= end;
	const open = new Map();
	const first = new Map();
	const attempts = [];
	const accepted = new Map();
	const submissions = new Map();
	const returns = new Map();
	for (const event of events) {
		if (event.at > end) continue;
		const id = event.payload?.taskId;
		if (!id) continue;
		const kind = ACCEPTANCE_ACTIVITY.get(event.type);
		if (kind === 'submitted') {
			submissions.set(id, (submissions.get(id) ?? 0) + 1);
			const attempt = { submitted: event.at, decision: null };
			open.set(id, attempt);
			if (!first.has(id)) first.set(id, attempt);
			if (inWindow(event.at)) attempts.push(attempt);
		} else if (kind) {
			const attempt = open.get(id);
			if (attempt && event.at >= attempt.submitted) {
				attempt.decision = kind;
				attempt.reviewed = event.at;
			}
			open.delete(id);
			if (kind === 'returned') returns.set(id, (returns.get(id) ?? 0) + 1);
			if (kind === 'accepted' && inWindow(event.at)) {
				const wait = first.get(id);
				accepted.set(id, {
					id, number: tasks[id]?.number ?? null, title: tasks[id]?.title ?? id, acceptedAt: event.at,
					firstWaitMs: wait?.reviewed == null ? null : wait.reviewed - wait.submitted,
					submissions: submissions.get(id) ?? 0, returns: returns.get(id) ?? 0,
					input: null, output: null, steps: 0, missingSteps: 0,
				});
			}
		} else if (['task/reopened', 'task/cancelled', 'task/deleted'].includes(event.type)) {
			if (open.has(id)) open.get(id).decision = 'withdrawn';
			open.delete(id);
		}
	}
	let unassignedSteps = 0;
	let observedSteps = 0;
	for (const turn of turns) {
		if (turn.at > end) continue;
		const row = accepted.get(turn.taskId);
		for (const step of turn.steps) {
			if (inWindow(step.at) && step.input !== null) {
				observedSteps++;
				if (!turn.taskId || !Object.hasOwn(tasks, turn.taskId)) unassignedSteps++;
			}
			if (!row || step.at > row.acceptedAt || step.at < (tasks[row.id]?.createdAt ?? 0)) continue;
			if (step.input === null) { row.missingSteps++; continue; }
			row.input = (row.input ?? 0) + step.input;
			row.output = (row.output ?? 0) + step.output;
			row.steps++;
		}
	}
	const rows = [...accepted.values()].sort((a, b) => b.acceptedAt - a.acceptedAt);
	const covered = rows.filter(row => row.steps > 0);
	const firstSubmissions = [...first.values()].filter(attempt => inWindow(attempt.submitted));
	const waits = firstSubmissions.filter(attempt => attempt.reviewed != null).map(attempt => attempt.reviewed - attempt.submitted);
	const returned = attempts.filter(attempt => attempt.decision === 'returned').length;
	return {
		start: Number.isFinite(start) ? start : null, end, accepted: rows.length, covered: covered.length,
		inputPerTask: covered.length ? covered.reduce((n, row) => n + row.input, 0) / covered.length : null,
		outputPerTask: covered.length ? covered.reduce((n, row) => n + row.output, 0) / covered.length : null,
		firstWaitMs: median(waits), firstReviewed: waits.length, firstSubmitted: firstSubmissions.length,
		submitted: attempts.length, returned, pending: attempts.filter(attempt => !attempt.decision).length,
		reworkRate: attempts.length ? returned / attempts.length : null, unassignedSteps, observedSteps, rows,
	};
}

export function deliveryQuality(tasks, events, usage, now = Date.now()) {
	const { turns, ...sessions } = usage;
	return {
		asOf: now, sessions,
		week: qualityWindow(tasks, events, turns, now - WEEK, now),
		previous: qualityWindow(tasks, events, turns, now - 2 * WEEK, now - WEEK),
		lifetime: qualityWindow(tasks, events, turns, -Infinity, now),
	};
}
