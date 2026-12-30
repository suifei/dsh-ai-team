import { freeForWork, isEngineer } from '../domain/work-matching.js';
import { isReviewerMember } from '../domain/member-profile.js';
import { teamRoles } from '../domain/policy.js';
import { validMemberSession } from './member-messages.js';

// Count consecutive independent returns, not submissions or lifetime reviewRound.
// A new executor and a reopened task start a fresh attempt.
function previousReturn(events, task) {
	if (!task.reviewRound) return;
	for (let i = (events?.length ?? 0) - 1; i >= 0; i--) {
		const { type, payload, actor } = events[i];
		if (payload?.taskId !== task.id) continue;
		if (type === 'task/changes-requested' || type === 'review/changes-requested') {
			if (actor?.kind === 'agent' && payload.round === task.reviewRound) return payload;
			return;
		}
		if (['task/reopened', 'task/assigned', 'task/released', 'task/claimed', 'task/taken-over', 'task/reassigned',
			'task/handoff', 'task/accepted', 'review/accepted', 'review/human_self_accept'].includes(type)) return;
	}
}

// Keep test names, paths, measured values, expected values and error codes.
// The QA receipt's revision/sequence and log timestamps change on every run.
function finding(note) {
	return String(note ?? '')
		.replace(/^QA r\d+ #\d+ · /, '')
		.replace(/(^| · 观察 )\[?(?:\d{4}-\d\d-\d\d[T ])?\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)?\]?(?=\s)/gm, '$1')
		.replace(/\s+/g, ' ').trim();
}

export function consecutiveReturns(events, task, note) {
	const previous = previousReturn(events, task);
	// After a human has given direction the next cycle must stand on its own.
	if (!previous || previous.repeatedReturns >= 3) return 1;
	const key = finding(note);
	return key && key === finding(previous.note) ? (previous.repeatedReturns ?? 1) + 1 : 1;
}

export function reworkReview(events, task) {
	if (task.lastReview?.verdict !== 'changes_requested') return;
	const previous = previousReturn(events, task);
	if (previous?.repeatedReturns >= 2) return previous;
}

export function reworkDecision(inbox, task, review) {
	const stop=task.recovery?.stage==='stop' ? task.recovery : null;
	if (!stop && !(review?.repeatedReturns >= 3)) return;
	const source = 'repeat-review:' + (stop?.revision ?? review.revision);
	const answered = Object.values(inbox ?? {}).some(item =>
		item.ref?.source === source && item.ref.taskId === task.id && item.ref.memberId === task.assigneeId &&
		item.ref.humanOnly === true && item.state === 'resolved' && !item.decision?.auto &&
		Array.isArray(item.decision?.answers) && item.decision.answers.some(answer =>
			answer?.id === 'q1' && typeof answer.value === 'string' && answer.value.trim()));
	if (answered) return;
	if (stop) return {
		taskId:task.id,source,decisionType:'human',
		title:`任务 #${task.number} 已暂停自动退修（第 ${task.reviewRound} 轮）`,
		questions:[{text:recoveryText(stop)+' 请指定新的修复方向或接手人，或结束本卡。继续时仍须按原清单独立复验。'}],
	};
	return {
		taskId: task.id, source, decisionType: 'human',
		title: `任务 #${task.number} 连续三次因同一问题退回（第 ${review.round} 轮）`,
		questions: [{ text: '请查看本卡上一次退回的实测证据，明确下一步应验证的假设、修复方向或需补充的条件。答复后重新交付，仍须独立验收。' }],
	};
}


export function recoveryPaused(state,task) {
	return task?.recovery?.stage==='stop' && !!reworkDecision(state.inbox,task);
}

export function agentDiscussion(state,events,projectId,taskId) {
	const thread=state.threads?.[taskId];
	if (!thread?.headSeq && !thread?.entries?.length) return true;
	if (!thread.entries?.length || thread.entries.length!==thread.headSeq) return false;
	const posts=events.filter(e=>e.projectId===projectId && e.type==='thread/posted' && e.payload.taskId===taskId);
	return posts.length===thread.headSeq && thread.entries.every((entry,i)=>{
		const post=posts[i];
		return entry.seq===i+1 && entry.kind==='discussion' && entry.eventId && entry.eventId===post.id &&
			post.actor?.kind==='agent' && post.actor.memberId===entry.authorId && state.members[entry.authorId]?.kind==='agent';
	});
}

// Compare the immutable prefix only. Newly registered probes cannot turn
// a genuine fix into a regression. Never use the wording of a model verdict.
export function compareFailures(prior,failures,previousTotal) {
	if (!prior || !previousTotal) return;
	const old=Object.keys(prior).filter(k=>Number(k)<=previousTotal);
	const keys=Object.keys(failures);
	const previous=old.length;
	const resolved=old.filter(k=>!Object.hasOwn(failures,k)).length;
	const regressed=keys.filter(k=>Number(k)<=previousTotal && !Object.hasOwn(prior,k)).length;
	const changed=old.filter(k=>Object.hasOwn(failures,k) && prior[k]!==failures[k]).length;
	const added=keys.filter(k=>Number(k)>previousTotal).length;
	const remaining=previous-resolved+regressed;
	return {previous,remaining,resolved,regressed,changed,added,
		stalled:previous>0 && remaining>=previous,unchanged:previous>0 && !resolved && !regressed && !changed};
}

function replacement({state,events,task,payload,projectId,inTurn}) {
	const project=state.projects[projectId];
	if (!project?.workspacePath || project.status!=='active' || project.runState==='stopped' ||
		project.pmoAuto===false || project.autoReview===false || !task.deliveryBase || task.goalPath ||
		task.writeScopes?.length!==2 || !payload.qaSuite || !payload.qaRun?.failed ||
		task.reopenReason || task.humanExecuted || task.gitAttempt || task.handoff ||
		!agentDiscussion(state,events,projectId,task.id) ||
		Object.values(state.inbox??{}).some(i=>i.type==='decision_required' &&
			[i.ref?.taskId,i.ref?.relatedTaskId].includes(task.id))) return;
	const worker=state.members[task.assigneeId];
	if (!isEngineer(worker) || (worker.sessionId && inTurn?.(worker.sessionId))) return;
	const excluded=new Set([task.ownerId,task.assigneeId,task.reviewTargetId,payload.reviewerId,...(task.claimHistory??[])]);
	for (const e of events) if (e.payload?.taskId===task.id && ['task/changes-requested','review/changes-requested'].includes(e.type))
		excluded.add(e.payload.reviewerId??e.actor?.memberId);
	return teamRoles(state).developers.find(m=>!excluded.has(m.id) && isEngineer(m) && !isReviewerMember(m) &&
		!m.routeStale && (!m.projectId || m.projectId===projectId) && (!m.workspace || m.workspace===project.workspacePath) &&
		validMemberSession(state,m) && freeForWork(state,m,inTurn))?.id;
}

// One budget per card, not per assignee. Only a real answer permits
// another cycle. The host calls this after authenticating the QA receipt.
export function planRecovery(context) {
	const {task,payload}=context;
	if (!task.codeDelivery || !task.qaRequired || task.gitAttempt || task.blueprintRun ||
		task.handoff || task.irreversible || task.manualReview || task.humanExecuted) return;
	const prior=task.recovery?.stage==='stop' ? undefined : task.recovery;
	const attempts=(prior?.attempts??0)+1;
	const progress=payload.qaProgress;
	const stalled=progress ? progress.stalled : payload.repeatedReturns>=2;
	const base={attempts,revision:payload.revision,stage:'repair',
		...(progress && {progress}),...(prior?.switched && {switched:true})};
	if (attempts>=4) return {...base,stage:'stop',reason:'limit'};
	if (!stalled) return base;
	if (prior?.stage!=='diagnose' && !prior?.switched) return {...base,stage:'diagnose'};
	const executorId=!prior.switched && replacement(context);
	return executorId ? {...base,stage:'switch',executorId,switched:true} :
		{...base,stage:'stop',reason:prior.switched?'after-switch':'no-replacement'};
}

export function recoveryText(recovery) {
	const {stage,progress:p,reason}=recovery;
	const facts=p ? `原验收集失败 ${p.previous} → ${p.remaining}，修复 ${p.resolved} 项，新回归 ${p.regressed} 项，失败输出变化 ${p.changed} 项，新增用例失败 ${p.added} 项。` : '';
	if (stage==='stop') return facts+(reason==='limit'?'已到本轮四次退修上限。':
		reason==='after-switch'?'更换执行人后仍未减少原集失败。':'改变方案后仍无进展，当前没有能安全接手的独立工程师。');
	if (stage!=='diagnose' && stage!=='switch') return '';
	return facts+(p?.unchanged?'原集失败项和实际输出完全未变。先排查改动是否命中执行路径、断言是否被去重或兜底值掩盖。':
		'优先复现新回归，找出旧补丁改变的共同分支。')+
		'选一个失败输入和一个应通过的邻近对照，找出首个分歧。停止沿用上轮局部补丁，换一种实现并补能在旧版失败的测试。交单注明根因、方案变化和实测，不能删改原有用例。';
}
