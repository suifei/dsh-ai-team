import { inspectionScope, inspectImplementation, inspectionHint, availableReplacement } from './implementation-progress.js';
import { randomUUID } from 'node:crypto';
import { pairedReviewer, isLeadMember } from '../domain/policy.js';
import { validMemberSession, matchesMemberHeader } from './member-messages.js';
import { measuredStep, teamCallArguments } from './delivery-usage.js';

// Seconds, raw tokens (including cache reads), model steps. The last
// dimension bounds retries even if a provider never returns usage.
const tiers={
	focused:{build:[120,140000,9],review:[90,100000,6],card:[300,320000,22]},
	checked:{build:[240,260000,12],review:[150,170000,8],card:[540,600000,28]},
	extended:{build:[420,480000,18],review:[240,280000,12],card:[960,1080000,44]},
};
export function deliveryLimits(task) {
	const size=task.writeScopes?.length??0;
	const expanded=size>2 || !size || task.qaChecklist?.length>4 || task.blockedBy?.length ||
		(task.resultDefinition?.length??0)>750;
	const simple=task.deliveryDepth==='focused' && task.deliveryBase && !task.reviewRound &&
		!task.reopenedAt && !task.planAdjustment && !(task.claimHistory?.length>1);
	const tier=expanded?'extended':simple?'focused':'checked';
	const stage=task.status==='pending_acceptance'?'review':'build';
	const limits=([sec,tokens,steps])=>({ms:sec*1000,tokens,steps});
	return {tier,stage,phase:limits(tiers[tier][stage]),card:limits(tiers[tier].card)};
}

export const extendBudget='继续本卡，追加一轮预算';
const prefix='delivery-budget:';
const acknowledged=item=>item.state==='resolved' && !item.decision?.auto &&
	item.decision?.answers?.some(a=>a.id==='q1' && a.value===extendBudget);

export function budgetHold(state,task) {
	if (!task || task.tombstone || !['pending','in_progress','pending_acceptance'].includes(task.status)) return;
	return Object.values(state.inbox??{}).find(item=>item.ref?.taskId===task.id &&
		item.ref.deliveryBudget?.revision===task.revision && item.ref.humanOnly &&
		!acknowledged(item));
}

function authorization(state,task) {
	const answer=Object.values(state.inbox??{}).findLast(item=>item.ref?.taskId===task.id &&
		item.ref.deliveryBudget && item.ref.humanOnly && acknowledged(item));
	return answer?.id??'initial';
}

function counter(at) {return {at,tokens:0,steps:0,missing:0};}
function add(counter,step) {
	return {...counter,tokens:counter.tokens+(step.total??0),steps:counter.steps+1,
		missing:counter.missing+Number(step.total==null)};
}

export function budgetStatus(usage,now) {
	let pressure=0,reason;
	let deadline=Infinity;
	for (const key of ['card','phase','reserve']) {
		const used=usage[key==='reserve'?'card':key], limit=usage.limits[key];
		if (!limit) continue;
		deadline=Math.min(deadline,used.at+limit.ms);
		for (const [name,ratio] of [['time',(now-used.at)/limit.ms],['tokens',used.tokens/limit.tokens],['steps',used.steps/limit.steps]]) {
			pressure=Math.max(pressure,ratio);
			if (ratio>=1) reason??=key+'-'+name;
		}
	}
	return {reason,pressure,deadline};
}

// Only a real, scoped submission check can use the shared slack in the
// card. A team tool invocation or a spoken "ready" does not qualify.
function reserveSubmission(runtime,task,member,prior,limits,phaseKey) {
	if (limits.stage!=='build' || limits.tier!=='checked' || !task.deliveryBase ||
		!task.qaRequired || task.writeScopes?.length!==2 || task.assigneeId!==member.id) return;
	const previous=prior?.phaseKey===phaseKey && prior?.limits?.submission;
	if (task.reviewRound) {
		if (!task.qaSuite) return;
		// Repeated repairs share the card. Protect a bounded recheck at
		// the end even when a full new review window no longer fits.
		limits.review={ms:40000,tokens:45000,steps:2};
	} else {
		const entry=runtime.service.delivery?.entry?.(task,member.sessionId);
		if (!previous && !entry?.preview?.failed && !entry?.firstDiagnosis) return;
		// 240 s implementation + 120 s for a verified handoff. A full
		// 150 s reviewer phase plus 30 s of card slack still fits.
		limits.submission={...limits.phase};
		limits.phase={ms:360000,tokens:380000,steps:18};
		limits.review={...deliveryLimits({...task,status:'pending_acceptance'}).phase};
	}
	limits.reserve=Object.fromEntries(['ms','tokens','steps'].map(k=>[k,limits.card[k]-limits.review[k]]));
}

function usageFor({runtime,task,cycle,member},at) {
	const limits=deliveryLimits(task);
	const phaseKey=limits.stage+'-'+(task.reviewRound??0);
	const prior=runtime.ledger.events.findLast(e=>e.type==='delivery/budget-sample' && e.actor.kind==='system' &&
		e.payload.taskId===task.id && e.payload.cycle===cycle)?.payload;
	reserveSubmission(runtime,task,member,prior,limits,phaseKey);
	return {taskId:task.id,cycle,phaseKey,limits,card:prior?.card??counter(at),
		phase:prior?.phaseKey===phaseKey?prior.phase:counter(at)};
}

function question(task,usage,now,reason) {
	const {phase,card,limits}=usage;
	const stage=limits.stage==='review'?'独立验收':task.reviewRound?'退修':'首次交单';
	const describe=(c,l)=>Math.ceil((now-c.at)/1000)+'/'+l.ms/1000+' 秒，'+c.tokens+'/'+l.tokens+
		' Token，'+c.steps+'/'+l.steps+' 步'+(c.missing?'（缺 '+c.missing+' 步用量）':'');
	const cause=reason==='record'?'用量回执写入失败':reason?.startsWith('reserve-')?'已到独立复验预留线':'达到预算';
	return {taskId:task.id,source:prefix+usage.cycle,decisionType:'human',
		title:'任务 #'+task.number+' 的'+stage+cause+'，已暂停',
		deliveryBudget:{...usage,revision:task.revision,reason,pausedAt:now},
		questions:[{id:'q1',options:[extendBudget],text:(reason==='record'?'本次用量无法确认，以下只列已记录值。':'')+stage+'已用 '+describe(phase,limits.phase)+
			'。本轮整单已用 '+describe(card,limits.card)+'。已保留工作区和验收记录。继续仍需完整独立验收。'+
			'需要继续请选择追加预算，补充方向可写在备注中。需要停止请直接取消任务。'}]};
}

const passive=new Set(['runtime-context','time-context','skill-catalog','ptc-mode','model-selection','ai-team']);
const contextOnly=m=>passive.has(m.source?.kind) ||
	(m.source?.kind==='agent-instructions' && m.source.form==='instructions');

// A late PMO nudge can arrive between claim and first submit. Validate
// every delivery against the original assignment before treating the
// combined wake as the same card. No user text or cross-card mixing.
function recordWake(t,d) {
	if (d.source?.kind!=='agent-message' || !d.id || !d.source.senderSessionId) t.mixed=true;
	else if (!t.messageId) { t.messageId=d.id; t.parent=d.source.senderSessionId; }
	else if (t.parent!==d.source.senderSessionId || t.messageId===d.id || t.dispatchIds?.includes(d.id) ||
		t.dispatchIds?.length>=3) t.mixed=true;
	else (t.dispatchIds??=[]).push(d.id);
}

// End only the asking member's current turn. Never suppress a reply,
// a different card, a failed tool call or a later decision-answer wake.
function awaitingAnswer(t,{task,runtime,member},agent) {
	if (!t.decision || agent.inbox?.nextStep?.length || agent.inbox?.nextTurn?.length) return false;
	const {state}=runtime.service;
	const item=state.inbox[t.decision];
	return item?.type==='decision_required' && item.requiresDecision && item.ref?.humanOnly &&
		item.ref.source==='team' && item.ref.memberId===member.id && item.ref.taskId===task.id &&
		state.members[item.memberId]?.kind==='human' && ['unread','read'].includes(item.state) &&
		item.createdAt>=task.updatedAt && !state.threads?.[task.id]?.entries?.some(e=>
			e.at>item.createdAt && e.authorId===item.memberId);
}

// A final assistant message may coincide with a human handoff. Do not put
// a second question in front of an outstanding decision or its fresh reply.
function humanHandoff(t,{runtime,task}) {
	if (t.agent?.inbox?.nextStep?.length || t.agent?.inbox?.nextTurn?.length) return true;
	const {state}=runtime.service;
	const related=item=>(item?.ref?.taskId??item?.ref?.relatedTaskId)===task.id &&
		item.requiresDecision && state.members[item.memberId]?.kind==='human';
	if (Object.values(state.inbox??{}).some(item=>related(item) && ['unread','read'].includes(item.state) &&
		item.createdAt>=task.updatedAt)) return true;
	const events=runtime.ledger.events;
	for (let i=events.length-1;i>=0;i--) {
		const e=events[i];
		if (t.startSeq!=null ? e.seq<=t.startSeq : e.at<t.start) break;
		if (e.projectId!==runtime.id || e.actor?.kind!=='human') continue;
		if (e.type==='thread/posted' && e.payload.taskId===task.id ||
			e.type==='inbox/acked' && e.payload.state==='resolved' && related(state.inbox[e.payload.itemId])) return true;
	}
	return false;
}

// Only a delivered, single-card parent wake can own a turn. A typed task ID
// in a user's prompt, a live session or the last tool call is not sufficient.
function resolveTurn(t,runtime,accounting=false) {
	if (!t?.messageId || t.mixed || !runtime || runtime.participant || runtime.collaboration || runtime.service.collaboration) return;
	const {state}=runtime.service;
	const project=state.projects[runtime.id];
	if (!project || project.status!=='active' || project.runState==='stopped' || project.blueprint ||
		t.parent!==state.hostSessionId || !matchesMemberHeader(t.header,t.id,t.parent)) return;
	const receipt=runtime.ledger.events.findLast(e=>e.type==='wake/delivered' && e.payload.messageId===t.messageId &&
		e.projectId===runtime.id)?.payload;
	if (t.dispatchIds?.length) {
		if (!['task_assigned','pmo_dispatch'].includes(receipt?.reason)) return;
		for (const id of t.dispatchIds) {
			const extra=runtime.ledger.events.findLast(e=>e.type==='wake/delivered' && e.payload.messageId===id &&
				e.projectId===runtime.id)?.payload;
			if (!extra || extra.error || extra.memberId!==receipt.memberId || extra.taskId!==receipt.taskId ||
				!['task_assigned','pmo_dispatch'].includes(extra.reason)) return;
		}
	}
	const member=state.members[receipt?.memberId], task=state.tasks[receipt?.taskId];
	if (receipt?.error || !member || member.sessionId!==t.id || member.kind!=='agent' ||
		!validMemberSession(state,member) ||
		!task?.codeDelivery || task.tombstone || task.irreversible || task.blueprintRun || task.handoff ||
		task.gitAttempt || task.humanExecuted || task.manualReview || t.otherIds.some(id=>id!==task.id)) return;
	const owner=task.status==='pending_acceptance'?pairedReviewer(state,task)?.id:
		['pending','in_progress'].includes(task.status)?task.assigneeId:null;
	// A QA question can wake the lead and the developer simultaneously.
	// Bill attributable replies to the card, never to the reviewer's phase.
	const supporting=owner!==member.id || isLeadMember(member,state);
	if (supporting && !(accounting && owner && receipt.reason==='thread_reply')) return;
	return {runtime,task,member,supporting,cycle:authorization(state,task)};
}

// Only identical, successful local file reads, while both tool responses
// remain on this turn's visible surface. Never replay a read from disk or
// replace a system, user, reviewer or writing tool message.
export function compactRepeatedRead(session,turn,task) {
	if (!session?.snapshotEvents || !session.append || !Array.isArray(session.surface?.nodes) ||
		!Number.isSafeInteger(session.seq) || !task.writeScopes?.length) return;
	const events=session.snapshotEvents(Math.max(0,session.seq-160),session.seq);
	const start=events.findLastIndex(e=>e.type==='turn/start');
	if (start<0 || events[start].data.turn!==turn) return;
	const visible=new Set(session.surface.nodes);
	const calls=new Map(),reads=new Map();
	let replacement;
	for (const e of events.slice(start+1)) {
		const d=e.data;
		if (e.type==='turn/end') return;
		if (e.type==='tool/call') {
			replacement=null;
			if (d.name!=='read') {calls.clear();reads.clear();continue;}
			let args;
			try {args=typeof d.arguments==='string'?JSON.parse(d.arguments):d.arguments;} catch {return;}
			const path=args?.path??args?.file_path;
			if (d.callId && task.writeScopes.includes(path)) calls.set(d.callId,JSON.stringify(args));
		}
		if (e.type!=='tool/result' || !visible.has(e.seq) || e.surfaceOp!=='append') continue;
		const m=d.message,key=calls.get(m?.toolCallId);
		if (!key || m.isError || m.content?.length!==1 || m.content[0]?.type!=='text') continue;
		const text=m.content[0].text;
		if (typeof text!=='string' || text.length<512) continue;
		const prior=reads.get(key);
		if (prior?.text===text) replacement={e,prior};
		else reads.set(key,{seq:e.seq,text});
	}
	if (!replacement) return;
	const {e,prior}=replacement;
	const content=[{type:'text',text:'本次读取与本轮先前的同一文件、同一范围结果完全一致，请复用前文。'}];
	session.append([['tool/result',{...e.data,message:{...e.data.message,content}},
		{surfaceOp:{op:'replace',startSeq:e.seq,endSeq:e.seq},sourceEventSeqs:[e.seq]}]]);
	return {first:prior.seq,duplicate:e.seq};
}

export function createDeliveryBudget({runtimeForAgent,diag,clock=Date.now,probeDelays=[75000,120000]}) {
	const turns=new Map();
	const queues=new WeakMap();
	const log=(ev,t,extra={})=>diag?.append?.({ev,sessionId:t.id,...extra});
	const resolve=t=>turns.get(t.id)===t?resolveTurn(t,runtimeForAgent(t.id)):undefined;
	function clear(t) {
		if (t?.idleTimer) clearTimeout(t.idleTimer);
		if (t?.probe) clearTimeout(t.probe);
		if (t?.timer) clearTimeout(t.timer);
		if (t) t.timer=null;
	}
	function forget(id) {
		clear(turns.get(id));
		turns.delete(id);
	}
	// Release the task lock and cancel any in-flight inference before
	// starting local checks. The durable hold exists even if they fail.
	async function saveOnPause(binding,item,agent) {
		const {runtime,task}=binding;
		const hold=item.ref.deliveryBudget;
		const snapshot=runtime.service.reviewRuns?.snapshot;
		if (!snapshot || task.status==='pending') return;
		let result;
		try {
			result=await snapshot(task,{reason:hold.reason,cycle:hold.cycle,stage:hold.limits.stage,agent});
		} catch {
			result={status:'unavailable',message:'候选保存或验证未完成，仍需完整复验。'};
		}
		if (!result?.message) return;
		await runtime.service.runExclusive(async()=>{
			if (budgetHold(runtime.service.state,runtime.service.state.tasks[task.id])?.id!==item.id) return;
			await runtime.ledger.append({type:'delivery/candidate-checked',projectId:runtime.id,at:clock(),
				actor:{kind:'system'},payload:{itemId:item.id,taskId:task.id,cycle:hold.cycle,revision:hold.revision,result}});
		});
	}
	function observe(session,e) {
		if (!session?.id || !e || e.surfaceOp?.op==='replace' || e.surfaceOp==='replace') return;
		const id=session.id, d=e.data??{};
		if (e.type==='turn/start') {
			forget(id);
			if (session.header?.origin==='subagent') turns.set(id,{id,header:session.header,turn:d.turn,start:clock(),
				startSeq:runtimeForAgent(id)?.service.state.lastSeq,
				seen:new Set(),otherIds:[]});
			return;
		}
		const t=turns.get(id);
		if (!t || t.endedAt!=null || (d.turn!=null && d.turn!==t.turn)) return;
		if (e.type==='turn/end') {
			clear(t);
			if (t.swap && d.reason?.kind==='aborted' && d.reason.reason?.kind==='hook' &&
				d.reason.reason.reason===t.swap.reason) {
				t.endedAt=clock();
				return transfer(t).catch(error=>log('delivery.transfer.fail',t,{message:error.message}))
					.finally(()=>{if (turns.get(id)===t && !t.idleTimer) forget(id);});
			}
			if (d.reason?.kind!=='completed' || !t.last) return forget(id);
			t.endedAt=clock();
			return settle(t).catch(error=>log('budget.settle.fail',t,{message:error.message}))
				.finally(()=>{if (turns.get(id)===t && !t.idleTimer) forget(id);});
		}
		if (e.type==='user/message' && !contextOnly(d)) recordWake(t,d);
		if (e.type==='tool/call') {
			t.lastRead=d.name==='read';
			const args=teamCallArguments(e);
			if (args?.action==='askHuman' && args.decisionType==='human' && args.taskId && d.callId)
				t.questionCall=d.callId;
			if (args?.taskId) t.otherIds.push(args.taskId);
			if (Array.isArray(args?.taskIds)) t.otherIds.push(...args.taskIds);
		}
		if (e.type==='tool/result' && t.questionCall && d.message?.toolCallId===t.questionCall) {
			t.questionCall=null;
			try {
				const response=JSON.parse(d.message.content[0].text);
				if (response.ok===true && typeof response.item?.id==='string') t.decision=response.item.id;
			} catch { /* No confirmed receipt. */ }
		}
		const step=measuredStep(e);
		if (!step) return;
		clear(t);
		const key=d.message?.id??e.seq;
		if (key==null || t.seen.has(key)) return;
		t.seen.add(key);
		const binding=resolveTurn(t,runtimeForAgent(t.id),true);
		t.last=binding?.supporting?undefined:binding;
		if (!binding) return;
		const {runtime,member,supporting}=binding;
		// Serialize receipts, without awaiting the ledger on the host event
		// stack. A pre-step always joins the write before admitting more work.
		const pending=queues.get(runtime.ledger)??Promise.resolve();
		t.pending=pending.then(async()=>{
			const previous=usageFor(binding,t.start);
			const usage={...previous,card:add(previous.card,step),phase:supporting?previous.phase:add(previous.phase,step)};
			await runtime.ledger.append({type:'delivery/budget-sample',projectId:runtime.id,at:step.at,
				actor:{kind:'system',memberId:member.id},payload:{...usage,memberId:member.id,turn:t.turn,seq:e.seq,
					...(supporting && {supporting:true})}});
		}).catch(error=>{t.failed=true;log('budget.record.fail',t,{message:error.message});});
		queues.set(runtime.ledger,t.pending);
	}

	// No pre-step follows a terminal assistant message. Join the receipt
	// queue, then use the same exclusive pause and snapshot as a live step.
	// Freeze elapsed time at turn/end so ledger latency cannot spend budget.
	async function settle(t,interrupted=false) {
		const binding=t.last;
		await queues.get(binding.runtime.ledger);
		if (resolve(t)?.task!==binding.task) return;
		const usage=usageFor(binding,t.start);
		const {reason,deadline}=budgetStatus(usage,t.endedAt);
		if (reason || t.failed) return pause(t,binding,reason??'record',t.agent);
		// An engineer can stop after a failed preflight without another turn.
		// Keep the existing deadline, never start a model or extend the budget.
		// A new turn, a reassignment or a human handoff invalidates this watch.
		const {runtime,task}=binding;
		if ((!interrupted && !usage.limits.submission) || task.reviewRound || task.status!=='in_progress' ||
			humanHandoff(t,binding) || budgetHold(runtime.service.state,task)) return;
		const record=runtime.service.delivery?.entry?.(task,t.id);
		if (!interrupted && !record?.firstDiagnosis && !record?.preview?.failed) return;
		t.idleTimer=setTimeout(async()=>{
			try {
				if (resolve(t)?.task!==task || humanHandoff(t,binding)) return;
				t.endedAt=clock();
				const status=budgetStatus(usageFor(binding,t.start),t.endedAt);
				if (status.reason) await pause(t,binding,status.reason,t.agent);
			} catch(error) { log('budget.idle.fail',t,{message:error.message}); }
			finally { if (turns.get(t.id)===t) forget(t.id); }
		},Math.max(1,deadline-clock()+1));
		t.idleTimer.unref?.();
	}

	async function pause(t,binding,reason,agent,incoming) {
		const {runtime,task,member,cycle}=binding;
		let created;
		const held=await runtime.service.runExclusive(async()=>{
			if (turns.get(t.id)!==t || t.mixed) return false;
			const live=incoming?resolveTurn(incoming,runtimeForAgent(t.id)):resolve(t);
			if (!live || live.task!==task || live.cycle!==cycle) return false;
			if (budgetHold(runtime.service.state,task)) return true;
			if (t.endedAt!=null && humanHandoff(t,live)) return false;
			const usage=usageFor(live,t.start);
			const now=t.endedAt??clock();
			if (!t.failed && !budgetStatus(usage,now).reason) return false;
			const {item,duplicate}=await runtime.service.requestDecision({actor:{kind:'system',memberId:member.id},projectId:runtime.id},
				question(task,usage,now,reason));
			if (!duplicate) created=item;
			log('budget.paused',t,{taskId:task.id,itemId:item.id,reason});
			return true;
		});
		if (created) setImmediate(()=>saveOnPause(binding,created,agent)
			.catch(error=>log('budget.snapshot.fail',t,{message:error.message})));
		return held;
	}

	async function beforeStep({agent,turn,signal},decision) {
		const t=turns.get(agent?.id);
		if (!t || t.endedAt!=null || t.turn!==turn || signal?.aborted || decision?.kind!=='enter' || !Array.isArray(decision.messages)) return decision;
		t.agent=agent;
		// Before the first step, DSH has not appended the incoming message
		// yet. Check the actual receipt before admitting a resumed turn.
		const incoming=decision.messages.filter(m=>!contextOnly(m));
		if (incoming.length) {
			const preview={...t,dispatchIds:[...(t.dispatchIds??[])]};
			for (const wake of incoming) recordWake(preview,wake);
			await t.pending;
			if (turns.get(t.id)!==t || signal?.aborted) return decision;
			const binding=resolveTurn(preview,runtimeForAgent(t.id));
			if (!binding) return decision;
			if (budgetHold(binding.runtime.service.state,binding.task)) return {kind:'reject'};
			const {reason}=budgetStatus(usageFor(binding,t.start),clock());
			if (!reason && !t.failed) return decision;
			if (await pause(t,binding,reason??'record',agent,preview)) return {kind:'reject'};
			return decision;
		}
		await t.pending;
		const binding=resolve(t);
		if (!binding || signal?.aborted) return decision;
		const {task,runtime}=binding;
		await queues.get(runtime.ledger);
		if (resolve(t)?.task!==task || signal?.aborted) return decision;
		if (budgetHold(runtime.service.state,task)) return {kind:'reject'};
		if (t.lastRead) {
			t.lastRead=false;
			try {
				const match=compactRepeatedRead(agent.session,turn,task);
				if (match) log('delivery.read.reused',t,{taskId:task.id,...match});
			} catch (error) {log('delivery.read.skip',t,{message:error.message});}
		}
		const usage=usageFor(binding,t.start);
		const {reason,pressure}=budgetStatus(usage,clock());
		if (reason || t.failed) {
			if (await pause(t,binding,reason??'record',agent)) return {kind:'reject'};
		} else if (awaitingAnswer(t,binding,agent)) {
			log('budget.awaiting-human',t,{taskId:task.id,itemId:t.decision});
			return {kind:'reject'};
		} else if (usage.limits.submission && !t.submitting &&
			budgetStatus({...usage,limits:{...usage.limits,phase:usage.limits.submission}},clock()).pressure>=0.7) {
			t.submitting=true;
			t.warned=true;
			const left=Math.ceil((budgetStatus(usage,clock()).deadline-clock())/1000);
			return {...decision,messages:[...decision.messages,{role:'user',source:{kind:'ai-team'},
				id:randomUUID(),content:[{type:'text',text:'[插件运行反馈] 进入交单收尾，最多剩 '+left+
					' 秒。停止重复探索。只按实测失败修正共同根因，保留全部有效断言。改完立即 team submit，系统复跑。不得绕过独立验收。'}]}]};
		} else if (t.progressHint && t.progressHint.task===task) {
			const text=inspectionHint(t.progressHint.status);
			t.progressHint=null;
			return {...decision,messages:[...decision.messages,{role:'user',source:{kind:'ai-team'},
				id:randomUUID(),content:[{type:'text',text:'[插件阶段检查] '+text}]}]};
		} else if (pressure>=0.7 && !t.warned) {
			t.warned=true;
			const text=usage.limits.stage==='review'?'先核对已有差异与实测回执，仅对缺口补查。证据不足不能通过。':
				'停止重复探索。只核对缺失的代码段与失败样本，集中验证一个根因，修复后交单。';
			log('budget.near',t,{taskId:task.id});
			return {...decision,messages:[...decision.messages,{role:'user',source:{kind:'ai-team'},
				id:randomUUID(),content:[{type:'text',text:'[插件运行反馈] 已用当前预算的七成以上。'+text}]}]};
		}
		return decision;
	}

	// Anchor both probes to the accounted phase. Another model step cannot
	// restart the clock, and finishing a request disarms its probe.
	function scheduleInspection(t,binding,usage,token,signal) {
		const {task,member,runtime,cycle}=binding;
		const root=inspectionScope(binding,usage);
		if (!root || humanHandoff(t,binding) || t.swap) return;
		const prior=runtime.ledger.events.filter(e=>e.type==='delivery/progress-inspected' &&
			e.actor.kind==='system' && e.payload.taskId===task.id && e.payload.revision===task.revision &&
			e.payload.cycle===cycle && e.payload.memberId===member.id);
		if (prior.length>=2) return;
		const last=prior.at(-1);
		const due=last ? last.at+probeDelays[1]-probeDelays[0] : usage.phase.at+probeDelays[0];
		const valid=()=>t.timer===token && !signal?.aborted && resolve(t)?.task===task &&
			resolve(t)?.cycle===cycle && !humanHandoff(t,binding) && !budgetHold(runtime.service.state,task) &&
			inspectionScope(binding,usage)===root;
		t.probe=setTimeout(async()=>{
			try {
				await t.pending;
				if (!valid()) return;
				const result=await inspectImplementation(root,task);
				if (!valid()) return;
				const now=clock();
				await runtime.ledger.append({type:'delivery/progress-inspected',projectId:runtime.id,at:now,
					actor:{kind:'system'},payload:{taskId:task.id,cycle,revision:task.revision,memberId:member.id,
						turn:t.turn,phaseKey:usage.phaseKey,elapsedMs:now-usage.phase.at,...result}});
				if (!valid()) return;
				t.progressHint={task,status:result.status};
				log('delivery.inspected',t,{taskId:task.id,...result});
				if (!last) return scheduleInspection(t,binding,usage,token,signal);
				if (last.payload.status!=='unchanged' || result.status!=='unchanged' || !t.agent?.cancel ||
					now<due || t.failed) return;
				const used=usageFor(binding,t.start);
				const spare=availableReplacement(binding,used,clock(),budgetStatus(used,clock()).deadline);
				if (!spare || !valid()) return;
				t.swap={binding,root,id:spare.id,reason:'本卡两次阶段检查无改动，等待交接。'+randomUUID()};
				try {
					t.agent.cancel({kind:'hook',reason:t.swap.reason},{keepInbox:true});
				} catch (error) { t.swap=null; throw error; }
			} catch(error) { log('delivery.inspection.fail',t,{message:error.message}); }
		},Math.max(1,due-clock()));
		t.probe.unref?.();
	}

	async function transfer(t) {
		const {binding,root,id}=t.swap;
		const {task,member,runtime,cycle}=binding;
		await new Promise(done=>setImmediate(done));
		await queues.get(runtime.ledger);
		const eligible=()=>{
			const live=resolve(t);
			if (live?.task!==task || live.cycle!==cycle || runtime.service.inTurn?.(t.id) ||
				humanHandoff(t,binding) || budgetHold(runtime.service.state,task) || t.failed) return false;
			const used=usageFor(live,t.start);
			const status=budgetStatus(used,clock());
			return !status.reason && inspectionScope(live,used)===root &&
				availableReplacement(live,used,clock(),status.deadline)?.id===id;
		};
		const moved=await runtime.service.runExclusive(async()=>{
			if (!eligible() || (await inspectImplementation(root,task)).status!=='unchanged' || !eligible()) return false;
			await runtime.ledger.append({type:'task/assigned',projectId:runtime.id,actor:{kind:'system'},at:clock(),
				payload:{taskId:task.id,revision:task.revision+1,assigneeId:id,releasedBy:member.id,
					by:'system',progressRecovery:true,reason:'两次阶段检查无改动，原执行回合已结束，按原预算重新认领。'}});
			return true;
		});
		if (!moved && resolve(t)?.task===task && !humanHandoff(t,binding)) {
			t.last=binding;
			t.endedAt=clock();
			await settle(t,true);
		}
	}

	// The timer is armed only during inference. Never abort a write, a
	// verification command, a new turn, or a combined human/team inbox.
	function request({agent,turn,step,signal}) {
		const t=turns.get(agent?.id);
		if (!t || t.endedAt!=null || t.turn!==turn || signal?.aborted || !t.messageId || t.mixed) return;
		t.agent=agent;
		clear(t);
		const arm=(retry=false)=>{
			const binding=resolve(t);
			if (!binding) {
				if (step===1 && !retry) t.timer=setTimeout(()=>arm(true),250);
				return;
			}
			const {task,runtime}=binding;
			const usage=usageFor(binding,t.start);
			const status=budgetStatus(usage,clock());
			const wait=status.reason || budgetHold(runtime.service.state,task)?0:Math.max(0,status.deadline-clock());
			t.timer=setTimeout(async()=>{
				const valid=()=>t.timer===token && !signal?.aborted && !agent.inbox?.nextStep?.length &&
					!agent.inbox?.nextTurn?.length && resolve(t)?.task===task;
				if (!valid()) return;
				try {
					await t.pending;
					if (!valid()) return;
					const reason=budgetStatus(usageFor(binding,t.start),clock()).reason;
					if (!reason && !budgetHold(runtime.service.state,task)) return;
					if (await pause(t,binding,reason,agent) && valid())
						agent.cancel?.({kind:'hook',reason:'本卡预算用尽，等待人工决策。'},{keepInbox:true});
				} catch (error) {log('budget.timeout.fail',t,{message:error.message});}
			},wait);
			const token=t.timer;
			token.unref?.();
			if (wait>0) scheduleInspection(t,binding,usage,token,signal);
		};
		arm();
	}
	function finish({agent,turn}) {
		const t=turns.get(agent?.id);
		if (t && t.turn===turn && t.endedAt==null) clear(t);
	}
	return {observe,request,finish,beforeStep,forget,dispose(){for (const id of turns.keys()) forget(id);}};
}
