import { createHash } from 'node:crypto';
import { dependenciesDone, pairedReviewer, STALLED_MEMBER_STATUSES } from '../domain/policy.js';
import { ACCEPTANCE_ACTIVITY, waitingForHumanAction } from './pmo.js';
import { budgetHold } from './delivery-budget.js';
import { teamCallArguments } from './delivery-usage.js';
import { isBoardIdle } from '../ledger/fold.js';

// Soft limits for one attempt without a new delivery signal. They never
// authorize an operation or cancel a running tool.
export const coordinationLimits = Object.freeze({
	idleMs: 10 * 60_000, graceMs: 10 * 60_000, handoffs: 6, tokens: 1_000_000,
});

// Share the coverage dimensions before work starts. Each role still chooses
// its own data and expected results. Exercise repeated transitions up front.
export function reviewBoundaries(task) {
	const subject = task?.resultDefinition;
	if (!/(?:解析|转义|语法|标记|markdown|parse|tokeniz)/i.test(subject))
		return '从公开接口检查空值、临界值、异常输入和已有行为。';
	const transitions = /(?:嵌套|容器|跨行|段落|markdown|nested|multiline)/i.test(subject)
		? '含嵌套时，首轮用参数表覆盖容器 A、B 的 AA、AB、BA、ABA 和退出后正文，含缩进。跨行时对照显式续行、省略前缀仍延续、空行或新块中断。'
		: '';
	return '按原需求检查合法变体、引号、国际化字符、转义奇偶与未闭合。'+transitions+
		'成对检查区间内部及其前后有效内容，区间内的定界符不能改变外层状态。不同表示复用同组边界，兼顾误报和漏报。';
}

// A handoff is a change of recipient between consecutive delivered wakes
// on this task. Retries to the same person and failed deliveries don't count.
export function coordinationTotals(tasks, events, turns, now) {
	const totals = new Map();
	const recipients = new Map();
	for (const [id, task] of Object.entries(tasks)) {
		if (task.tombstone) continue;
		const end = task.status === 'done' ? task.acceptedAt ?? task.updatedAt :
			task.status === 'cancelled' ? task.updatedAt : now;
		totals.set(id, { elapsedMs: Math.max(0, (end ?? now) - (task.createdAt ?? now)),
			tokens: null, missingSteps: 0, handoffs: 0, submissions: 0, recoveries: 0 });
	}
	for (const { type, payload, at } of events) {
		const id = payload?.taskId;
		const row = totals.get(id);
		if (!row || at > now) continue;
		if (ACCEPTANCE_ACTIVITY.get(type) === 'submitted') row.submissions++;
		if (type !== 'wake/delivered' || !payload.memberId) continue;
		if (payload.reason === 'pmo_recover') row.recoveries++;
		if (recipients.has(id) && recipients.get(id) !== payload.memberId) row.handoffs++;
		recipients.set(id, payload.memberId);
	}
	for (const turn of turns) {
		const row = totals.get(turn.taskId);
		if (!row || turn.incomplete || turn.taskRefCount > 1 || turn.at > now) continue;
		for (const step of turn.steps) {
			if (step.at > now || step.at < tasks[turn.taskId].createdAt) continue;
			if (step.input == null || step.output == null) row.missingSteps += step.count ?? 1;
			else row.tokens = (row.tokens ?? 0) + (step.total ?? step.input + step.output + (step.cached ?? 0));
		}
	}
	return totals;
}

export function recoveryTarget(state, task) {
	if (!task || task.tombstone || task.blueprintRun || task.handoff || task.awaitingDecomposition
		|| !dependenciesDone(task, state.tasks) || waitingForHumanAction(state, task)) return;
	if (task.status === 'pending_acceptance' && !task.irreversible && !task.manualReview) return pairedReviewer(state, task)?.id;
	if (task.status === 'in_progress') return task.assigneeId;
}

// A recovery message can itself get only an acknowledgement. Keep the
// correction within that exact turn, without a second wake or a new assignee.
export function emptyReviewRecovery(runtime, task, memberId, received) {
	if (received?.size !== 1 || !runtime || runtime.collaboration || runtime.participant ||
		task?.status !== 'pending_acceptance' || !task.codeDelivery || !task.deliveryBase || task.gitAttempt) return;
	const state = runtime.service.state;
	const project = state.projects[runtime.id];
	if (project?.status !== 'active' || project.runState === 'stopped' || project.pmoAuto === false ||
		project.autoReview === false || state.tasks[task.id] !== task || recoveryTarget(state,task) !== memberId) return;
	const event = runtime.ledger.events.findLast(e => e.type === 'wake/delivered' && e.payload.memberId === memberId);
	const wake = event?.payload;
	if (wake?.reason !== 'pmo_recover' || wake.taskId !== task.id || wake.nudgeRevision !== task.revision ||
		!received.has(wake.messageId)) return;
	if (runtime.service.reviewRuns?.mode(task,memberId))
		return '本回合尚未执行工具。请用 team checkpoint 带 query="verify"，taskId='+task.id+'，expectedRevision='+task.revision+
			'，按回执检查失败差异和新增影响。按回执判定。缺少必要输入或预期争议无法解决时用 askHuman。';
	return '本回合只回复了文字，没有调用工具。请现在调用 team checkpoint，query="diff"，taskId='+task.id+
		'。按原清单独立复跑指定测试和整组探针，核对本版实际差异和新增影响。证据齐备后用真实 team 工具 accept 或 requestChanges，缺少必要输入或依据冲突时用 askHuman。';
}

// Keep a single original claim, bounded local patches and one unsuccessful
// preflight. Do not infer a submission attempt from assistant prose.
export function createClaimRecovery() {
	const turns=new Map();
	return function observe(id,event) {
		if (!id || !event) return;
		const {type,data={}}=event;
		if (type==='turn/start') {
			if (turns.size>=256) turns.delete(turns.keys().next().value);
			turns.set(id,{turn:data.turn,samples:[],calls:new Set(),jobs:new Set()});
			return;
		}
		const s=turns.get(id);
		if (!s) return;
		const drop=()=>{turns.delete(id);};
		if (event.surfaceOp?.op==='replace' || (data.turn!=null && data.turn!==s.turn)) return drop();
		if (type==='user/message') {
			if (['runtime-context','time-context','skill-catalog','ptc-mode'].includes(data.source?.kind)) return;
			if (s.messageId || data.source?.kind!=='agent-message' || !data.id) return drop();
			s.messageId=data.id;
			s.sender=data.source.senderSessionId;
		} else if (type==='assistant/message' || type==='assistant/attempt') {
			if (s.samples.length>=18 || !Number.isSafeInteger(event.seq)) return drop();
			s.samples.push(event.seq);
		} else if (type==='tool/call') {
			const a=teamCallArguments(event);
			if (!s.messageId || s.callId || !data.callId || s.calls.has(data.callId) || s.calls.size>=6 || a?.taskIds) return drop();
			s.calls.add(data.callId);
			s.callId=data.callId;
			if (!s.ok && a?.action==='claim' && a.taskId && a.expectedRevision===1) {
				s.taskId=a.taskId;
				s.action='claim';
			} else if (s.ok && s.scopes?.length===2 && data.name==='apply_patch') {
				try {
					const args=typeof data.arguments==='string'?JSON.parse(data.arguments):data.arguments;
					const paths=args.input.split('\n').filter(l=>l.startsWith('*** ') && l.includes(':'));
					if (!paths.length || paths.some(l=>!s.scopes.some(f=>l==='*** Update File: '+f))) return drop();
				} catch {return drop();}
				s.action='patch';
			} else if (s.ok && !s.failed && a?.action==='submit' && a.taskId===s.taskId && a.expectedRevision===2 &&
				s.scopes?.length===2 && a.artifacts?.length===2 && s.scopes.every(f=>a.artifacts.includes(f))) s.action='submit';
			else return drop();
		} else if (type==='job/settled') {
			if (!s.callId || s.action!=='submit' || s.jobs.size>=7 || data.kind!=='bash' || data.owner!==id ||
				data.status!=='completed' || data.cause!=='producer' || !data.producerReported || !Number.isSafeInteger(event.seq)) return drop();
			s.jobs.add(event.seq);
		} else if (type==='tool/result') {
			const result=data.message;
			if (!s.callId || result?.toolCallId!==s.callId || result.isError || result.content?.length!==1) return drop();
			delete s.callId;
			if (s.action==='patch') return;
			try {
				const r=JSON.parse(result.content[0].text);
				if (s.action==='claim') {
					if (r?.ok!==true || r.event!=='task/claimed' || r.task?.id!==s.taskId || r.task.revision!==2 ||
						r.task.status!=='in_progress') return drop();
					s.ok=true;
					if (Array.isArray(r.task.writeScopes)) s.scopes=r.task.writeScopes;
				} else {
					const e=r?.error,d=e?.details;
					if (r?.ok!==false || e?.code!=='E_INVALID_STATE' || !s.jobs.size ||
						!(e.message.startsWith('指定测试未全部通过，尚未交单。') && d?.failed===true && !d.pass && s.jobs.has(d.seq) ||
						e.message.startsWith('尚未交单。历史回归自查发现差异') && d?.failed>0 && d.rows?.length)) return drop();
					s.failed=true;
				}
			} catch { return drop(); }
		} else if (type==='turn/end') {
			drop();
			if (s.ok && !s.callId && (s.calls.size===1 || s.failed) && data.reason?.kind==='completed')
				return {id,taskId:s.taskId,messageId:s.messageId,sender:s.sender,turn:s.turn,samples:s.samples,
					...(s.failed && {precheck:true,scopes:s.scopes})};
		}
	};
}

// Accounting events can occur on either side of the claim. Only skip exact
// per-step receipts from the original implementation turn. Budget enforcement
// stays with the host and the same card and phase counters.
function originalAssignment(state,events,project,t,memberId,claim) {
	if (budgetHold(state,t) || state.hostSessionId!==claim.sender || !Number.isSafeInteger(claim.turn)) return false;
	if (claim.precheck && (!claim.samples.length || !state.hostSessionId || t.writeScopes?.length!==2 ||
		!t.writeScopes.every(f=>claim.scopes.includes(f)))) return false;
	let claimed=false, count=claim.samples.length;
	for (let i=events.length-1;i>=0;i--) {
		const {projectId,type,actor,payload:p}=events[i];
		if (projectId!=null && projectId!==project.id || p?.taskId!==t.id) return false;
		if (type==='delivery/budget-sample') {
			if (!count || actor?.kind!=='system' || actor.memberId!==memberId || p.memberId!==memberId ||
				p.turn!==claim.turn || p.cycle!=='initial' || p.supporting || p.phaseKey!=='build-0' ||
				p.seq!==claim.samples[count-1] || p.card?.steps!==count || p.phase?.steps!==count) return false;
			count--;
		} else if (type==='task/claimed' && !claimed) {
			if (p.assigneeId!==memberId || p.revision!==t.revision || actor?.kind!=='agent' || actor.memberId!==memberId) return false;
			claimed=true;
		} else return type==='wake/delivered' && claimed && count===0 && (!actor || actor.kind==='system') &&
			p.memberId===memberId && p.messageId===claim.messageId && p.reason==='task_assigned';
	}
	return false;
}

// A completed review turn is not an acceptance. Link its exact DSH inbox
// message to the delivered assignment, including when several cards share QA.
export function unfinishedAssignments(state, events, memberId, ids, claim) {
	const project = Object.values(state.projects ?? {})[0];
	if (!ids?.size || !project || project.blueprint || project.runState === 'stopped'
		|| project.status === 'archived' || project.pmoAuto === false) return [];
	if (claim && ids.size===1 && ids.has(claim.messageId)) {
		const t=state.tasks[claim.taskId], m=state.members[memberId];
		if (project.status!=='active' || !t?.codeDelivery || !t.deliveryBase || t.status!=='in_progress' || t.revision!==2 ||
			t.reviewRound || t.reopenReason || t.gitAttempt || t.irreversible || t.manualReview || t.humanExecuted ||
			!isBoardIdle(state,t.id) || state.threads?.[t.id]?.headSeq || state.threads?.[t.id]?.entries?.length ||
			recoveryTarget(state,t)!==memberId || m?.kind!=='agent' || m.sessionId!==claim.id || m.routeStale ||
			state.nudgeReceipts?.[t.id]?.[memberId]?.pmo_recover) return [];
		if (!originalAssignment(state,events,project,t,memberId,claim)) return [];
		return [{type:'pmo/recover',payload:{taskId:t.id,revision:t.revision,target:memberId,
			why:claim.precheck?'首次交单未通过自查，尚未送交 QA。沿用当前文件和已用预算，核对失败项，完成修复后直接 submit 复测。不要重复认领。':
				'首次回合只完成了认领。无需再次认领，沿用认领回执中的文件和原清单，直接实施修复和回归测试'}}];
	}
	const tasks = Object.values(state.tasks).filter(t => (t.status === 'pending_acceptance'
		|| (t.status === 'in_progress' && t.lastReview?.verdict === 'changes_requested' && !t.irreversible))
		&& recoveryTarget(state, t) === memberId && !state.nudgeReceipts?.[t.id]?.[memberId]?.pmo_recover);
	if (!tasks.length) return [];
	const pending = new Map(tasks.map(t => [t.id,t]));
	const out = [];
	for (let i = events.length - 1; i >= 0 && pending.size; i--) {
		const {type, payload, at} = events[i];
		const task = pending.get(payload?.taskId);
		if (!task) continue;
		if (type === 'task/submitted' || type === 'review/assigned' || at < task.updatedAt) {
			pending.delete(task.id);
		} else if (type === 'wake/delivered' && payload.memberId === memberId &&
			['review_requested', 'changes_requested', 'pmo_recover'].includes(payload.reason)) {
			pending.delete(task.id);
			const review = task.status === 'pending_acceptance';
			const expected = review ? 'review_requested' : 'changes_requested';
			if (payload.reason === expected && ids.has(payload.messageId)) {
				const why = review ? '验收回合已结束，本版仍未登记正式结论。请沿用已有复核结果，仅补缺失的核验与正式操作'
					: '退修回合已结束，原卡仍未重新交单。先检查上次退回的实测差异和已完成的修改';
				out.push({ type: 'pmo/recover', payload: { taskId: task.id, revision: task.revision,
					target: memberId, why } });
			}
		}
	}
	return out;
}

// Keep only the latest turn per bound member, and never keep a transcript,
// command or tool output. Without an exact delivery ID use the normal timer.
export function createRecoveryEvidence() {
	const sessions = new Map();
	const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
	function observe(id, event) {
		if (!id || event?.surfaceOp === 'replace' || event?.surfaceOp?.op === 'replace') return;
		const { type, data = {}, time } = event;
		if (type === 'turn/start') {
			sessions.delete(id);
			if (sessions.size >= 256) sessions.delete(sessions.keys().next().value);
			sessions.set(id, { turn: data.turn, calls: new Map(), failures: 0 });
			return;
		}
		const s = sessions.get(id);
		if (!s || s.end || (data.turn != null && data.turn !== s.turn)) return;
		const discard = () => sessions.delete(id);
		if (type === 'user/message') {
			if (s.messageId || data.source?.kind !== 'agent-message' || !data.id) return discard();
			s.messageId = data.id;
		} else if (type === 'assistant/message') {
			if (!s.messageId) return discard();
			s.answered = true;
		} else if (type === 'tool/call') {
			if (!s.messageId || !data.callId || !data.name || data.arguments == null ||
				s.calls.size >= 32 || s.calls.has(data.callId)) return discard();
			if (data.name === 'team') {
				const args = teamCallArguments(event);
				if (!args?.taskId || args.taskIds?.length || (s.taskId && s.taskId !== args.taskId)) return discard();
				s.taskId = args.taskId;
			}
			try { s.calls.set(data.callId, { team: data.name === 'team', key: fingerprint([data.name, data.arguments]) }); }
			catch { return discard(); }
		} else if (type === 'tool/result') {
			const message = data.message;
			const call = s.calls.get(message?.toolCallId);
			// Even one successful operation, or an ambiguous result, may be progress.
			if (!call || !message.content?.length) return discard();
			if (message.isError !== true) {
				// The team tool returns {ok:false,error} for a rejected action.
				if (!call.team || message.content.length !== 1) return discard();
				let result;
				try { result = JSON.parse(message.content[0].text); } catch { return discard(); }
				if (result?.ok !== false || !result.error?.code) return discard();
			}
			s.calls.set(message.toolCallId, null);
			let key;
			try { key = fingerprint([call.key, message.content]); } catch { return discard(); }
			if (s.failure && s.failure !== key) return discard();
			s.failure = key;
			s.failures++;
		} else if (type === 'turn/end') {
			if (data.reason?.kind !== 'completed' || !Number.isFinite(time) || !s.answered ||
				s.calls.size !== s.failures || s.failures === 1) return discard();
			s.end = time;
		}
	}
	function stalled(id, receipt, now) {
		const s = sessions.get(id);
		if (!s?.end || s.end < receipt.at || s.end > now || s.messageId !== receipt.payload.messageId ||
			(s.taskId && s.taskId !== receipt.payload.taskId)) return;
		return s.failures ? '恢复回合已结束，同一工具操作连续失败 ' + s.failures + ' 次，没有成功操作'
			: '恢复回合已结束，只有文字回复，没有工具操作或交付';
	}
	return { observe, stalled };
}

// Only a finished, unambiguous turn may contribute evidence. Acknowledgements,
// reminders and activity in another card's thread never move this clock.
export function planRecovery(state, task, events, turns, now, inTurn, evidence) {
	const target = recoveryTarget(state, task);
	const member = state.members?.[target];
	if (!target || member?.kind !== 'agent' || !task.updatedAt) return;
	const source = 'coordination:' + task.id + ':' + task.revision;
	const question = Object.values(state.inbox ?? {}).find(i => i.ref?.source === source && i.ref.taskId === task.id && i.ref.humanOnly);
	if (question) {
		// A reply does not change task.revision. Allow normal paced follow-up
		// after the answer has had time to take effect, without reopening it.
		if (['read', 'unread'].includes(question.state) || now - (question.ackedAt ?? question.createdAt) < coordinationLimits.graceMs)
			return { kind: 'wait' };
		return;
	}
	if (member.sessionId && inTurn(member.sessionId)) return { kind: 'wait' };
	const local = turns.filter(t => t.taskId === task.id && !(t.taskRefCount > 1) && !t.incomplete && t.at <= now && t.at >= task.updatedAt);
	let progressAt = Math.max(task.updatedAt, task.reviewDelegatedAt ?? 0);
	for (const t of local) if (t.editAt > progressAt && t.editAt <= t.at) progressAt = t.editAt;
	for (const entry of state.threads?.[task.id]?.entries ?? []) {
		if (entry.at > progressAt && entry.at <= now && state.members[entry.authorId]?.kind === 'human') progressAt = entry.at;
	}
	for (const item of Object.values(state.inbox ?? {})) {
		if ((item.ref?.taskId ?? item.ref?.relatedTaskId) === task.id && item.state === 'resolved' && !item.decision?.auto &&
			state.members[item.memberId]?.kind === 'human' && item.ackedAt > progressAt && item.ackedAt <= now) progressAt = item.ackedAt;
	}
	const recent = [];
	let receipt;
	for (let i = events.length - 1; i >= 0; i--) {
		const event = events[i];
		if (event.at < task.updatedAt) break;
		const p = event.payload;
		if (p?.taskId !== task.id || event.at > now) continue;
		if (event.type === 'review/assigned' && p.revision === task.revision && p.reviewTargetId === target) {
			progressAt = Math.max(progressAt, event.at);
			break;
		}
		if (p.reason === 'pmo_recover' && p.memberId === target && p.nudgeRevision === task.revision
			&& ['wake/delivered', 'wake/failed'].includes(event.type)) receipt ??= event;
		if (event.at >= progressAt && event.type === 'wake/delivered') recent.push(event);
	}
	const budget = coordinationTotals({ [task.id]: { ...task, createdAt: progressAt } }, recent, local, now).get(task.id);
	const idle = now - progressAt;
	const unavailable = STALLED_MEMBER_STATUSES.includes(member.status) || member.status === 'retired';
	const why = unavailable ? '当前成员不可用' : receipt?.type === 'wake/failed' ? '恢复消息未送达' :
		budget.handoffs >= coordinationLimits.handoffs ? '已交接 ' + budget.handoffs + ' 次' :
		budget.tokens >= coordinationLimits.tokens ? '已用 ' + budget.tokens + ' Token（含缓存）' :
		'已 ' + Math.floor(idle / 60_000) + ' 分钟没有新交付进展';
	if (!receipt && !unavailable) {
		if (idle < coordinationLimits.idleMs && budget.handoffs < coordinationLimits.handoffs
			&& budget.tokens < coordinationLimits.tokens) return { kind: 'wait' };
		return { kind: 'recover', target, why };
	}
	if (!unavailable && receipt?.type === 'wake/delivered') {
		const stalled = progressAt < receipt.at && evidence?.stalled(member.sessionId, receipt, now);
		if (stalled) return { kind: 'decision', target, why: stalled, source };
		if (now - Math.max(receipt.at, progressAt) < coordinationLimits.graceMs) return { kind: 'wait' };
	}
	return { kind: 'decision', target, why, source };
}
