import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { pairedReviewer } from '../domain/policy.js';
import { isBoardIdle } from '../ledger/fold.js';
import { matchesMemberHeader, validMemberSession } from './member-messages.js';
import { teamCallArguments } from './delivery-usage.js';

const repair = 'changes_requested';
const review = 'review_requested';
const retained = new Set(['skill-catalog','ptc-mode']);
const reminders = new Set(['runtime-context','time-context',...retained]);
const marker = '上一轮执行记录已归档。使用本轮交办和新实测。';
const activations = new WeakMap();

// The first DSH message combines a task with the member's own instructions.
// Remember only the separately rendered profile and inline skills. Never
// extract policy by splitting a model-facing string on user-controlled text.
export function rememberActivation(runtime,memberId,{childId,messageId},profile) {
	if (!childId || !messageId || !profile || runtime.service.state.members[memberId]?.sessionId!==childId) return;
	if (!activations.has(runtime)) activations.set(runtime,new Map());
	activations.get(runtime).set(memberId,{childId,messageId,profile});
}

// Never shorten a conversation on the strength of a marker in user-provided text.
function eligible(runtime, scope, agent) {
	const { service, id } = runtime;
	const { state } = service;
	const { task, memberId } = scope;
	const project=state.projects[id], member=state.members[memberId];
	const session=agent.session;
	if (runtime.collaboration || runtime.participant || service.collaboration ||
		project?.status!=='active' || project.runState==='stopped' || project.pmoAuto===false ||
		project.autoReview===false || project.blueprint || member?.kind!=='agent' || member.routeStale ||
		member.sessionId!==agent.id || session.id!==agent.id || !validMemberSession(state,member) ||
		!matchesMemberHeader(session.header,agent.id,state.hostSessionId) || session.inheritedEventCount ||
		!task?.codeDelivery || !task.qaRequired || !task.deliveryBase || task.deliveryDepth!=='checked' ||
		!(task.reviewRound>0) || task.writeScopes?.length!==2 || !task.qaChecklist?.length || !task.resultDefinition ||
		task.tombstone || task.manualReview || task.irreversible || task.gitAttempt || task.handoff || task.humanExecuted ||
		task.blueprintRun || task.reopenReason || task.goalPath || state.tasks[task.id]!==task ||
		!isBoardIdle(state,task.id) || state.threads[task.id]?.headSeq || state.threads[task.id]?.entries?.length ||
		Object.values(state.inbox??{}).some(item=>item.type==='decision_required' &&
			[item.ref?.taskId,item.ref?.relatedTaskId].includes(task.id))) return;
	if (task.status==='in_progress' && task.assigneeId===memberId && task.lastReview?.verdict===repair) return repair;
	if (task.status==='pending_acceptance' && task.qaSuite && pairedReviewer(state,task)?.id===memberId) return review;
}

function handoff(messages,task,reason,parent) {
	if (!Array.isArray(messages)) return;
	const pending=messages.filter(m=>!reminders.has(m.source?.kind));
	const wake=pending[0];
	if (pending.length!==1 || !wake?.id || wake.source?.kind!=='agent-message' ||
		wake.source.senderSessionId!==parent || !Array.isArray(wake.content) ||
		!wake.content.every(part=>part.type==='text' && typeof part.text==='string')) return;
	const body=wake.content.map(p=>p.text).join('\n');
	const includes=text=>body.includes(text) || body.includes(JSON.stringify(text).slice(1,-1));
	if (!body.includes(reason===repair?'【独立退修上下文】':'【独立复验上下文】') ||
		!body.includes('Task id: '+task.id+'.') || !includes(task.resultDefinition) ||
		!task.qaChecklist.every(includes)) return;
	return wake;
}

function receipt(events,memberId,id) {
	return events.findLast(e=>e.type==='wake/delivered' && e.payload.memberId===memberId && e.payload.messageId===id)?.payload;
}

// Only the previous completed turn can be hidden. Never splice a tool pair,
// an earlier user turn, system instructions, dynamic permissions or a skill.
function spans(session,events,turn,scope,runtime,reason) {
	const start=events.findLast(e=>e.type==='turn/start');
	const end=events.findLast(e=>e.type==='turn/end');
	const prior=events.findLast(e=>e.type==='turn/start' && e.seq<start?.seq);
	if (!start || !end || !prior || start.data.turn!==turn || end.seq>=start.seq ||
		end.data.turn!==turn-1 || prior.data.turn!==turn-1 || end.data.reason?.kind!=='completed') return;
	const calls=new Set(), ids=new Set();
	const result=[];
	let span,origin,profile;
	for (const seq of session.surface.nodes) {
		const event=events[seq];
		if (!event || event.seq!==seq) return;
		const {type,data}=event;
		if (type==='system/message' || type==='developer/message' ||
			(type==='user/message' && retained.has(data.source?.kind))) {
			if (calls.size) return;
			span=null;
			continue;
		}
		if (event.surfaceOp?.op==='replace') {
			if (type!=='user/message' || data.source?.kind!=='ai-team' || data.content?.[0]?.text!==marker) return;
			span=null;
			continue;
		}
		if (seq<=prior.seq || seq>=end.seq || event.surfaceOp!=='append') return;
		if (type==='user/message') {
			if (data.source?.kind==='agent-message') {
				if (origin || !data.id || data.source.senderSessionId!==session.header.parentSession) return;
				origin=receipt(runtime.ledger.events,scope.memberId,data.id);
				if (origin?.taskId!==scope.task.id || !(reason===repair ?
					['task_assigned',repair].includes(origin.reason) : origin.reason===review)) return;
				if (!Array.isArray(data.content) || data.content.some(p=>p.type!=='text')) return;
				const initial=activations.get(runtime)?.get(scope.memberId);
				if (initial?.childId===session.id && initial.messageId===data.id) profile=initial.profile;
				// A cold restart or legacy activation can lack the trusted copy.
				// Preserve the entire previous turn in that case.
				else if (data.content[0]?.text?.startsWith('你是 ')) return;
			} else if (!reminders.has(data.source?.kind) && data.source?.kind!=='ai-team') return;
		} else if (type==='assistant/message') {
			if (calls.size || data.interrupted || !Array.isArray(data.message?.content)) return;
			for (const block of data.message.content) {
				if (block.type!=='tool-call') continue;
				if (!block.id || ids.has(block.id)) return;
				ids.add(block.id);
				calls.add(block.id);
			}
		} else if (type==='tool/result') {
			if (!calls.delete(data.message?.toolCallId)) return;
		} else return;
		if (!span) result.push(span=[]);
		span.push(seq);
	}
	if (!origin || calls.size) return;
	const terminal=events.findLast(e=>e.seq<end.seq && e.type==='tool/call');
	const args=teamCallArguments(terminal);
	if (!ids.has(terminal?.data.callId) || args?.taskId!==scope.task.id ||
		args.action!==(reason===repair?'submit':'requestChanges')) return;
	return {ranges:result,profile};
}

// DSH v4 derives the next request from surface nodes. One validated batch
// replaces only model-facing spans. The append-only transcript, usage records,
// formal QA receipts, inbox and per-session tool permissions stay intact.
export async function freshContext({agent,turn,step,signal,decision,scope,runtime,diag}) {
	if (step!==1 || turn<2 || signal?.aborted || decision?.kind!=='enter' || !runtime || !scope) return decision;
	const log=(ev,details={})=>{
		try { diag?.append?.({ev,sessionId:agent.id,taskId:scope.task.id,turn,...details}); } catch {}
	};
	try {
		const reason=eligible(runtime,scope,agent);
		if (!reason) return decision;
		const session=agent.session;
		const wake=handoff(decision.messages,scope.task,reason,session.header.parentSession);
		if (!wake) {
			log('context.fresh.skip',{reason:'input'});
			return decision;
		}
		if (typeof session.readEvents!=='function' || !Array.isArray(session.surface?.nodes) ||
			typeof session.append!=='function' || session.seq>4096) return decision;
		// Delivery and receipt persistence race on a cold session. Yield only
		// for an exact candidate, before taking the immutable history snapshot.
		if (!receipt(runtime.ledger.events,scope.memberId,wake.id)) await delay(32,undefined,{signal});
		const seq=session.seq;
		const events=await session.readEvents();
		if (signal?.aborted || seq!==session.seq || events.length!==seq || session!==agent.session ||
			agent.inbox?.nextStep?.length || agent.inbox?.nextTurn?.length || eligible(runtime,scope,agent)!==reason) return decision;
		const sent=receipt(runtime.ledger.events,scope.memberId,wake.id);
		if (sent?.reason!==reason || sent.taskId!==scope.task.id) {
			log('context.fresh.skip',{reason:'wake'});
			return decision;
		}
		const {ranges,profile}=spans(session,events,turn,scope,runtime,reason) ?? {};
		if (!ranges?.length) {
			log('context.fresh.skip',{reason:'history'});
			return decision;
		}
		session.append(ranges.map((sourceEventSeqs,index)=>['user/message',{
			id:randomUUID(), role:'user', source:{kind:'ai-team'},content:[{type:'text',text:marker},
				...(index===0 && profile ? [{type:'text',text:profile}] : [])],
		},{surfaceOp:{op:'replace',startSeq:sourceEventSeqs[0],endSeq:sourceEventSeqs.at(-1)},sourceEventSeqs}]));
		log('context.fresh',{reason,nodes:ranges.flat().length});
		return {...decision,startsRequestSeries:true};
	} catch {
		log('context.fresh.skip',{reason:'host'});
		return decision;
	}
}
