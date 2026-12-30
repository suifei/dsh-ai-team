import { ERRORS, fail } from '../domain/errors.js';

const invalid = (message) => fail(ERRORS.INVALID_ARGUMENT, message);
const denied = () => fail(ERRORS.UNAUTHORIZED, '当前成员无权执行此操作');

function bounded(value, max, field) {
	if (typeof value !== 'string' || !value.trim() || value.trim().length > max) invalid(`${field} 需要 1 至 ${max} 个字符`);
	return value.trim();
}

function keyOf(id) {
	if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(id) || id in Object.prototype) invalid('id 需要 1 至 80 个字母、数字、点、横线或下划线');
	return id;
}

function own(row, actor) {
	if (actor.kind !== 'human' && row.authorId !== actor.memberId) denied();
}

function same(row, fields) {
	return Object.entries(fields).every(([key, value]) => row[key] === value);
}

export const ALWAYS_ON_COMMANDS = new Set(['timer.schedule', 'timer.cancel', 'memory.save', 'memory.forget', 'notification.queue', 'notification.cancel']);

export function alwaysOnCommand(service, command, payload) {
	const { state } = service;
	const { actor, projectId, type } = command;
	const project = state.projects[projectId];
	if (!project) fail(ERRORS.NOT_FOUND, '找不到项目');
	if (project.status === 'archived') fail(ERRORS.INVALID_STATE, '项目已归档');
	const id = keyOf(payload.id);
	const authorId = actor.memberId ?? service.humanId();
	const human = actor.kind === 'human';
	if (!human && project.runState === 'stopped' && ['timer.schedule', 'notification.queue'].includes(type)) fail(ERRORS.INVALID_STATE, '项目已停止');
	const write = (event, row) => service.append(command, event, row);
	const existing = (row) => ({ result: row });
	const missing = () => fail(ERRORS.NOT_FOUND, '找不到记录');
	const conflict = () => fail(ERRORS.CONFLICT, '该 id 已用于其他内容');
	if (type.startsWith('timer.')) {
		const row = state.timers?.[id];
		if (type === 'timer.cancel') {
			if (!row) missing();
			own(row, actor);
			if (row.status === 'cancelled' || row.status === 'done') return existing(row);
			return write('timer/saved', { ...row, status: 'cancelled', pendingKey: null, nextDueAt: null });
		}
		const memberId = payload.memberId ?? authorId;
		if (!human && (memberId !== authorId || payload.intervalMinutes != null)) denied();
		const target = state.members[memberId];
		if (target?.kind !== 'agent' || ['retired', 'failed'].includes(target.status)) invalid('跟进需要可用的团队成员');
		const dueAt = Date.parse(payload.dueAt);
		if (typeof payload.dueAt !== 'string' || !/(Z|[+-]\d\d:\d\d)$/i.test(payload.dueAt) || !Number.isFinite(dueAt)) invalid('dueAt 需要带时区的 ISO 时间');
		const intervalMinutes = payload.intervalMinutes ?? null;
		if (intervalMinutes !== null && (!Number.isSafeInteger(intervalMinutes) || intervalMinutes < 1 || intervalMinutes > 525600)) invalid('周期间隔为 1 至 525600 分钟');
		const fields = { id, memberId, authorId, body: bounded(payload.body, 2000, 'body'), dueAt, intervalMinutes };
		if (row) return same(row, fields) ? existing(row) : conflict();
		return write('timer/saved', { ...fields, nextDueAt: dueAt, pendingKey: null, status: 'scheduled' });
	}
	if (type.startsWith('memory.')) {
		const row = state.memory?.[id];
		if (row) own(row, actor);
		if (type === 'memory.forget' && !row) missing();
		const revision = row?.revision ?? 0;
		if ((payload.expectedRevision ?? 0) !== revision) fail(ERRORS.REVISION, '记忆已更新，请重新读取');
		if (type === 'memory.forget') return write('memory/forgotten', { id, revision });
		const category = payload.category ?? 'progress';
		if (!['instruction', 'preference', 'progress', 'reference'].includes(category)) invalid('未知记忆类型');
		if (!human && (['instruction', 'preference'].includes(category) || row?.authorKind === 'human')) denied();
		const body = bounded(payload.body, category === 'instruction' ? 500 : 2000, 'body');
		if (category === 'instruction' && row?.category !== category && Object.values(state.memory ?? {}).filter((m) => m.category === category).length >= 8) fail(ERRORS.LIMIT, '常驻指令最多 8 条，请先整理已有指令');
		const previousRevision = row?.revision ?? state.forgottenMemoryRevisions?.[id] ?? 0;
		return write('memory/saved', { id, category, body, authorId, authorKind: actor.kind, revision: previousRevision + 1, updatedAt: service.now() });
	}
	const row = state.outbox?.[id];
	if (type === 'notification.cancel') {
		if (!row) missing();
		own(row, actor);
		if (row.status !== 'pending') return existing(row);
		return write('notification/saved', { ...row, status: 'cancelled' });
	}
	if (!human && project.ownerMemberId !== authorId) denied();
	const fields = { id, authorId, body: bounded(payload.body, 2000, 'body') };
	if (row) return same(row, fields) ? existing(row) : conflict();
	return write('notification/saved', { ...fields, status: 'pending', queuedAt: service.now() });
}

// A linked task already notifies its owner and assignee through thread/posted.
export function decisionReplyFields(state, item, projectId) {
	const requester = item.ref?.memberId;
	if (state.projects[projectId]?.blueprint || state.members[requester]?.kind !== 'agent') return {};
	const task = state.tasks[item.ref.taskId];
	// Budget holds still block thread delivery while the answer is being posted.
	// Resume once, from the durable acknowledgement, including after a restart.
	if (!item.ref.qaRuling && !item.ref.deliveryBudget && task && [task.ownerId, task.assigneeId].includes(requester) && !task.tombstone && !['done', 'cancelled'].includes(task.status)) return {};
	return { answerWakeKey: `decision_answer:${projectId}:${item.id}` };
}

export function decisionReplyPlan(state, item, projectId) {
	const key = state.pendingDecisionReplies?.[item?.id];
	if (!key || item?.state !== 'resolved' || !item.decision?.body) return null;
	const memberId = item.ref?.memberId;
	const member = state.members[memberId];
	if (member?.kind !== 'agent' || ['failed', 'retired'].includes(member.status)) return null;
	const task = state.tasks[item.ref.taskId];
	if (item.ref.qaRuling && (!task || task.tombstone || task.status!=='pending_acceptance' ||
		task.revision!==item.ref.qaRuling.revision)) return null;
	if (item.ref.deliveryBudget && (!task || task.tombstone || task.revision!==item.ref.deliveryBudget.revision ||
		!['pending','in_progress','pending_acceptance'].includes(task.status))) return null;
	const taskId = task && !task.tombstone && !['done', 'cancelled'].includes(task.status) ? task.id : null;
	return { memberId, projectId, taskId, decisionId: item.id, key, reason: 'decision_answer' };
}

// Each append commits both sides of its transition. Transport runs after the ledger lock is released.
export function collectDueWork(service, projectId) {
	return service.runExclusive(async () => {
		const project = service.state.projects[projectId];
		if (!project || project.status === 'archived' || project.runState === 'stopped') return [];
		const now = service.now();
		const command = { actor: { kind: 'system' }, projectId };
		const plans = [];
		for (const id of Object.keys(service.state.pendingDecisionReplies ?? {})) {
			const plan = decisionReplyPlan(service.state, service.state.inbox[id], projectId);
			if (plan) plans.push(plan);
		}
		for (let timer of Object.values(service.state.timers ?? {})) {
			if (timer.status !== 'scheduled') continue;
			const target = service.state.members[timer.memberId];
			if (!target || target.status === 'retired') {
				await service.append(command, 'timer/saved', { ...timer, status: 'cancelled', nextDueAt: null, pendingKey: null });
				continue;
			}
			if (target.status === 'failed') continue;
			if (!timer.pendingKey) {
				if (timer.nextDueAt === null || timer.nextDueAt > now) continue;
				const period = timer.intervalMinutes * 60000;
				const due = period ? timer.nextDueAt + Math.floor((now - timer.nextDueAt) / period) * period : timer.nextDueAt;
				timer = { ...timer, pendingKey: `timer:${projectId}:${timer.id}:${due}`, nextDueAt: period ? due + period : null };
				await service.append(command, 'timer/saved', timer);
			}
			plans.push({
				key: timer.pendingKey, timerId: timer.id, projectId, memberId: timer.memberId, reason: 'scheduled_followup',
				prompt: `定时跟进 ${timer.pendingKey}。先读取当前进展及已交付结果，再判断本轮需要做什么。\n${timer.body}`,
			});
		}
		// Limit the number of messages the project posts on a single tick.
		const pending = Object.values(service.state.outbox ?? {})
			.filter((row) => row.status === 'pending')
			.sort((left, right) => left.queuedSeq - right.queuedSeq);
		for (const row of pending.slice(0, 3)) {
			if (row.authorId !== service.humanId() && (row.authorId !== project.ownerMemberId || service.state.members[row.authorId]?.status === 'retired')) {
				await service.append(command, 'notification/saved', { ...row, status: 'cancelled' });
				continue;
			}
			await service.append(command, 'stream/posted', { kind: 'milestone', authorId: row.authorId, body: row.body, notificationId: row.id });
		}
		return plans;
	});
}

export function memoryContext(state) {
	const rows = Object.values(state.memory ?? {});
	if (!rows.length) return '';
	const instructions = rows.filter((r) => r.category === 'instruction').map((r) => r.body);
	const index = rows.filter((r) => r.category !== 'instruction').sort((a,b) => b.updatedAt - a.updatedAt).slice(0, 12).map((r) => r.id);
	return [instructions.length && '项目长期指令\n' + instructions.join('\n'), index.length && '项目记忆（team recall 按 id 或关键词查阅） ' + index.join(', ')].filter(Boolean).join('\n') + '\n';
}
