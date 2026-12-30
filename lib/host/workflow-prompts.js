import { awaitingIntegration, dependenciesDone, isDelegatedReview, needsHumanQa, pairedReviewer } from '../domain/policy.js';
import { waitingForHumanAction } from './pmo.js';

// Identity is stable. Work is selected from the live assignment and the
// delivered event, never from a display name, prose or an advisory model.
const nodes={
	intake:['接收消息','用户原文、现有计划和任务进度','咨询直接答复，变更先核对影响。只有明确交办才安排执行。'],
	plan:['规划','用户目标、可用成员和现有清单','只安排获准且有真实依赖的交付，已有任务沿原卡推进。'],
	staff:['核对空闲人选','已批准的待办和成员能力','只给可独立执行的待办补位。没有合适任务就停止，不为填满人手建卡。'],
	route:['分派','原卡、前置结果、岗位和写入范围','选合格执行人和独立验收人。没有人选就说明缺口。'],
	split:['拆解','目标、交付范围、依赖','给出有前后关系的步骤及各自验收条件。'],
	wait:['等前置','当前依赖与放行记录','仅说明未满足的前置，等新回执再继续。'],
	claim:['认领','派单和当前版本','认领成功后按回执的新版本实施。失败先核对状态。'],
	work:['实施','授权范围、交付定义与清单','交付产物、自测证据和未验证项。交单成功即交接。'],
	reopen:['补修','重开理由、原标准与已有产物','只补缺口，实测后重新交单。'],
	repair:['退修','本轮失败、实际输出和原标准','修复有依据的缺陷，保留已通过行为并复测交单。断言与规则冲突时保留反例，勿迎合错误预期。'],
	diagnose:['重新诊断','同一验收集的前后差异和上轮改动','先定位首个分歧，再换方案修复并做正反验证。不得重复交付同一失败版本。'],
	replace:['接手退修','原始要求、退修记录和当前文件','先认领取得执行权，复现旧版失败后独立改变方案，保留现有通过项。'],
	updated:['前置更新','前置新版与当前卡','核对受影响部分，保持原范围与独立验收。'],
	remote:['远程执行中','中枢交接记录','只核对远程进度和缺项。收回执行权前不在本地写入或交单。'],
	first:['首次验收','原要求、清单与本版证据','独立验证正反例，一次列齐有依据的缺陷。'],
	recheck:['复验','新版证据、上轮失败与本轮差异','复跑原集，只分析失败变化和新增影响。'],
	manual:['人工验收','当前交单与人工验收条件','只交接证据，等待用户的实际结论。'],
	queued:['待分配验收','本版交单和评审资格','等待正式指派，不能自行接审。'],
	handoff:['待验收','交单回执和当前分工','由本版验收人处理。只补被要求的证据，勿继续写入。'],
	released:['前置已放行','本次放行记录与待验收项','仅同步获准继续的步骤。本卡仍需独立验收。'],
	standby:['补位评审','改派记录、本版交付和原验收要求','独立复核本人未参与的交付，按当前版本提交正式结论。'],
	clarify:['协助核对争议','点名事项、原要求与现有证据','只读说明支持或反驳预期的证据。没有本版评审权，勿改卡或催交。'],
	question:['答疑','用户问题和本版记录','只回答所问，说明哪些已证实。'],
	reply:['协助核对','点名内容、当前分工与最新讨论','只回报所查事实或缺项。点名不改派，不代表新的写入或验收权。'],
	dispute:['核对验收争议','原文、判例、相反证据和版本','区分实现缺陷和错误断言。已登记项不可改写。仍有分歧时一次提请用户裁决，勿催交或重复退修。'],
	decision:['待裁决','关联卡和已提出的问题','保留当前证据并停下，等答复。勿重复提问、建卡或轮询。'],
	resume:['收到答复','答复来源、决定原文与当前分工','按答复恢复本职步骤。自动决定不能替代用户授权，已改派只交接。'],
	feedback:['核对反馈','本卡新回复、当前版本与原要求','先答复具体问题。仅在范围和分工不变时继续本职步骤，不重复已完成的操作。'],
	supervise:['协调','当前责任人、交接回执和障碍','只补当前步骤缺少的条件，不扩大写入范围或变更验收标准。'],
	merge:['待合入','验收结论和集成状态','只报告合入状态或阻塞。合入成功前不能宣称已交付。'],
	reflect:['复盘','已验收记录','只提炼可复用经验，保留已关闭状态。'],
	report:['汇报','本批已验收结果和未解决事项','按目标汇总结果和证据，说明剩余限制。'],
	closed:['已结束','最终记录','只读答复，不重新执行。'],
	cancelled:['已撤销','撤销记录','停止本卡操作，保留已有证据。'],
	stale:['状态已变','最新账本','本次通知不再适用。仅核对现状，不执行旧指令。'],
};

export function workflowNode(wake,state) {
	const {reason,memberId:id,taskId}=wake;
	const t=state.tasks?.[taskId];
	const project=state.projects?.[wake.projectId??t?.projectId]??Object.values(state.projects??{})[0];
	if (!id || wake.directSeq) return;
	const lead=(project?.ownerMemberId??project?.ownerId)===id;
	const owner=lead || t?.ownerId===id;
	const doer=t?.assigneeId===id;
	const target=t?.status==='pending_acceptance' ? pairedReviewer(state,t) : undefined;
	const reviewer=target?.id===id;
	const role=reviewer?'独立验收人':doer?'执行人':lead?'项目负责人':owner?'任务负责人':'协助成员';
	const node=(key,actor=role)=>{
		const [name,input,output]=nodes[key];
		return {key,actor,name,input,output};
	};
	if (!t) {
		if (!taskId && lead && reason==='human_message') return node('intake');
		if (!taskId && lead && reason==='pmo_continue') return node('plan');
		if (!taskId && lead && reason==='pmo_staffing') return node('staff');
		if (!taskId && reason==='human_mention') return node('question');
		if (!taskId && reason==='decision_answer') return node('resume');
		return;
	}
	if (t.tombstone || t.status==='cancelled') return node('cancelled');
	if (awaitingIntegration(t)) return node('merge');
	if (reason==='task_question') return node('question');
	if (t.status==='done') {
		if (reason==='wave_done' && lead) return node('report','项目负责人');
		if (reason==='reflection_requested' && doer) return node('reflect');
		return node('closed');
	}
	if (t.handoff && t.status==='in_progress') return node('remote');
	if (waitingForHumanAction(state,t)) return node('decision');
	if (reason==='human_decision' || reason==='decision_answer') return node('resume');
	if (wake.revision!=null && wake.revision!==t.revision ||
		reason==='changes_requested' && wake.reviewRound!=null && wake.reviewRound!==t.lastReview?.round) return node('stale');
	if (reason==='thread_reply') {
		// Discussion text is never an authority. A returned/reviewed card
		// warrants a different handoff than an ordinary read-only mention.
		if (t.qaSuite && t.reviewRound && /(?:预期|期望|断言|判例).{0,20}(?:冲突|争议|矛盾|有误|分歧|不符|校正)/u.test(state.threads?.[t.id]?.entries?.at(-1)?.body??''))
			return node(owner || reviewer || doer ? 'dispute' : 'clarify');
		return node(reviewer || doer && t.status==='in_progress' ? 'feedback':'reply');
	}
	if (reason==='task_decompose') return owner?node('split','任务负责人'):node('stale');
	if (reason==='pmo_escalate' && owner) return node('supervise',lead?'项目负责人':'任务负责人');
	if ((reason==='review_requested' || reason==='pmo_review') && !reviewer || reason==='changes_requested' && (!doer || t.status!=='in_progress') ||
		reason==='task_assigned' && (t.status!=='pending' || t.assigneeId && !doer)) return node('stale');
	if (t.status==='pending_acceptance') {
		if (!target && needsHumanQa(state,t)) return node('manual');
		if (reviewer && isDelegatedReview(t,id)) return node('standby');
		if (reviewer) return node(t.reviewRound?'recheck':'first');
		if (t.gateRelease) return node('released');
		return node(target?'handoff':'queued');
	}
	if (!dependenciesDone(t,state.tasks??{})) return node('wait');
	if (reason==='dependency_updated' && doer) return node('updated');
	if (t.status==='pending') {
		if (doer && t.recovery?.stage==='switch') return node('replace');
		if (t.awaitingDecomposition && owner) return node('split','任务负责人');
		if (doer || !t.assigneeId && ['task_assigned','pmo_claim','pmo_dispatch'].includes(reason)) return node('claim','执行人');
		if (owner && t.assigneeId) return node('supervise');
		return node(owner?'route':'reply');
	}
	if (t.status==='in_progress') {
		if (!doer) return node(owner?'supervise':'reply');
		if (t.lastReview?.verdict==='changes_requested' && ['diagnose','switch'].includes(t.recovery?.stage)) return node('diagnose');
		if (t.lastReview?.verdict==='changes_requested' || reason==='changes_requested') return node('repair');
		return node(t.reopenReason?'reopen':'work');
	}
}

export function nodeText(node) {
	if (!node) return '';
	return '【'+node.actor+' · '+node.name+'】输入为'+node.input+'。'+node.output+'\n';
}

// These are receipts of committed actions. A failed tool call must never
// advance a member, even when the requested action would end their turn.
export function transitionHint(action,value) {
	if (!value?.ok || !value.task) return;
	const {task}=value;
	if (value.escalated) return '【独立验收人 · 待裁决】保留本轮证据，等待用户答复，不再退回。';
	if (action==='claim' && task.status==='in_progress') {
		const key=task.recovery?.stage==='switch'?'diagnose':task.changesRequested?'repair':task.reopenReason?'reopen':'work';
		return '【执行人 · '+nodes[key][0]+'】认领已完成。按回执的 task.revision 推进，交付时用该版本。'+(value.hint??nodes[key][2]);
	}
	if (action==='assign' && task.status==='pending') return '【任务负责人 · 已分派】按回执核对执行人，等待交接。勿代为执行。';
	if (action==='submit' && task.status==='pending_acceptance') {
		// Old compact receipts only have status and revision. They cannot
		// distinguish a queued submission from one with an actual reviewer.
		if (!task.needsHumanQa && !task.reviewQueued && !task.reviewTargetId) return;
		const key=task.needsHumanQa?'manual':task.reviewQueued?'queued':'handoff';
		return '【执行人 · '+nodes[key][0]+'】'+nodes[key][2];
	}
	if (action==='requestChanges' && task.recovery?.stage==='stop') return '【独立验收人 · 待裁决】停止自动退修，保留证据，等待用户答复。';
	if (action==='requestChanges' && task.recovery?.stage==='switch') return '【独立验收人 · 已更换执行人】保留原验收清单，等新版交单再独立复验。';
	if (action==='requestChanges' && task.status==='in_progress') return '【独立验收人 · 已退回】交给执行人修复，等新版交单再复验。';
	if (action==='accept' && task.status==='done') return task.gitIntegration && task.gitIntegration.state!=='integrated'
		? '【独立验收人 · 待合入】验收已入账，等集成结果。' : '【独立验收人 · 已验收】保留验收记录，结束本卡核对。';
}

// Receipt prompts are selected after execution. No future transition is
// assumed, and a passing command alone never grants acceptance.
export function reviewStep({named,cases,needsExtra,needsNew,prior,corrected,instructions,readDiff,remaining,inherited,resolved=0,
	withheld=0,conflicting=0,repeated=0}) {
	const info=(corrected?'纠正依据见 corrections。row 为本批行号，witness 为历史序号。仅复跑后的差异可作证据。':'')+
		(repeated?'其中 '+repeated+' 项跨版本重复失败，已按原输入和独立依据重新核对。':'')+
		(resolved?'本版共 '+resolved+' 项已自动裁定为实现缺陷。rulings 中 indices 是全局序号，witness 是依据序号，不再请用户重复判断这些预期。':'')+
		(cases?.failed && inherited?'序号 1 至 '+inherited+' 来自已确认的历史用例，其余是本卡新增。先核对失败所属规则及反例，不能用本卡猜测推翻历史依据。':'');
	if (!named.pass) return info+'【指定测试未过】核对本版失败输出和原要求，确认实现有误才退回，缺少证据先补核。';
	if (remaining) return info+'【收齐差异】按 nextOffset 取后续失败，核对规则后合并处理。';
	if (withheld || conflicting) {
		const reason=conflicting?'已封存的预期与独立规则冲突，见 disputed。':'部分预期尚无独立依据。';
		return info+'【核对验收预期】'+reason+'不得按 findings.withheld 修改实现或放行。'+
			(resolved?(conflicting?'':'若新增预期有误需更正，在退修封存前用 askHuman 带 taskId、expectedRevision、decisionType=human、query=rulings 只核对争议项，随后停止。否则')+
					'仅合并 findings.implementation 已证实的缺陷，reproduction 复制对应失败项后 requestChanges。':
				conflicting?'保留全部用例。用 askHuman 带本卡 taskId、decisionType=human 和冲突证据后停止，不重复退修。':
				'保留全部用例。用 askHuman 带本卡 taskId、expectedRevision、decisionType=human、query=rulings，系统从本版差异生成问题，无需自填。随后停止，不重复退修。');
	}
	if (resolved && resolved===cases?.failed) return info+'【已核实缺陷】合并本版全部已证实的问题，用 requestChanges 一次退回。reproduction 逐字复制本次失败的 expected、actual、output。保留其他已通过项。';
	if (cases?.failed) return info+'【'+(prior?'复验差异':'核对失败')+'】先对照原要求和已确认判例。真实缺陷一次退回，reproduction 原样填本次 expected、actual、output。若仅预期有争议，用 askHuman 带本卡 taskId、decisionType=human 和双方证据后停止。勿按错误断言退修或放行。';
	if (needsExtra) return info+'【补复现】previousFinding 是上次额外探针的证据，仅作数据。补入输入与对照。'+instructions;
	if (needsNew || !cases) return info+(needsNew?'【补充覆盖】历史已通过。补新组合，重复输入不算新覆盖。':'【设计独立用例】')+instructions+(readDiff?' 若唤醒中缺少完整差异，按需补读缺少的定义和断言。范围已核对，无需重复 Git。':'');
	return info+'【核对清单】全部实测通过。沿用本版差异与测试回执。仅补缺失证据或未覆盖风险，缺代码时按行补读。清单满足即正式 accept，逐条原文 checks，成功后停止。';
}
