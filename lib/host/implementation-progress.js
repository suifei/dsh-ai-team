import { isBoardIdle } from '../ledger/fold.js';
import { pairedReviewer, teamRoles } from '../domain/policy.js';
import { freeForWork, isEngineer } from '../domain/work-matching.js';
import { isReviewerMember } from '../domain/member-profile.js';
import { validMemberSession } from './member-messages.js';
import { inspectRepairScope } from './repair-scope.js';

// A long model call alone says nothing about the quality of an unfinished
// patch. Only inspect a bounded local job whose initial tree we can verify.
export function inspectionScope({runtime,task,member},usage) {
	const {state}=runtime.service;
	const project=state.projects[runtime.id];
	if (task.status!=='in_progress' || task.assigneeId!==member.id || !task.deliveryBase ||
		task.deliveryDepth!=='checked' || task.writeScopes?.length!==2 || usage.limits.tier!=='checked' || usage.limits.stage!=='build' ||
		task.reviewRound || task.goalPath || task.reopenedAt || task.planAdjustment || !task.qaRequired ||
		!project.workspacePath || project.pmoAuto===false || project.autoReview===false ||
		!isEngineer(member) || !isBoardIdle(state,task.id)) return;
	return project.workspacePath;
}

export async function inspectImplementation(root,task) {
	const result=await inspectRepairScope(root,task.deliveryBase,task.writeScopes,0);
	if (!result.ok) return {status:'unverifiable',changed:null};
	const changed=result.changed.length;
	return {changed,status:['unchanged','partial','both'][changed]};
}

export function inspectionHint(status) {
	switch (status) {
		case 'unchanged': return '截至上次检查尚无文件改动。已有新补丁则直接验证，否则停止重复探索，按已确认规则同时补最小实现和回归。';
		case 'partial': return '上次检查仅一份文件有变更。保留已有成果，核对另一份文件，补齐实现与回归。';
		case 'both': return '两份文件已有变更。核对完整性后立即 team submit 运行全量自查，独立验收仍须通过。';
		case 'unverifiable': return '未能确认工作区范围。先核对基线与改动，保留已有成果，勿覆盖范围外文件。';
	}
}

// Never switch by name, or make an analyst or the independent reviewer the
// author. Re-evaluate after cancellation, under the assignment lock.
export function availableReplacement({runtime,task,member},usage,now,deadline) {
	const {state,inTurn}=runtime.service;
	const root=inspectionScope({runtime,task,member},usage);
	if (!root || deadline-now<60000 || usage.limits.submission || !usage.phase.steps || usage.phase.missing ||
		usage.limits.phase.steps-usage.phase.steps<3 || usage.limits.phase.tokens-usage.phase.tokens<45000 ||
		state.threads?.[task.id]?.headSeq || state.threads?.[task.id]?.entries?.length ||
		Object.values(state.inbox??{}).some(i=>i.requiresDecision && [i.ref?.taskId,i.ref?.relatedTaskId].includes(task.id)) ||
		runtime.ledger.events.some(e=>e.type==='task/assigned' && e.payload.taskId===task.id && e.payload.progressRecovery)) return;
	const exclude=new Set([task.ownerId,member.id,task.reviewTargetId,...(task.claimHistory??[])]);
	const candidates=teamRoles(state).developers.filter(m=>!exclude.has(m.id) && isEngineer(m) && !isReviewerMember(m) &&
		m.sessionId!==member.sessionId && !m.routeStale && (!m.projectId || m.projectId===runtime.id) &&
		(!m.workspace || m.workspace===root) && validMemberSession(state,m) && freeForWork(state,m,inTurn) &&
		pairedReviewer(state,{...task,assigneeId:m.id}));
	// A tied choice of specialists needs a lead's judgment.
	return candidates.length===1 ? candidates[0] : undefined;
}
