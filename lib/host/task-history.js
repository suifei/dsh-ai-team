import { draftChanges } from '../ledger/fold.js';
import { evidenceRef } from './views.js';
import { ACCEPTANCE_ACTIVITY } from './pmo.js';

/** Preserve the task and ledger identities even for transactions containing several tasks. */
export function taskHistory(events, state, taskId) {
	const task = state.tasks?.[taskId];
	if (!task || task.tombstone) return null;
	const origins = new Set(task.originRefs ?? []);
	const sharedOrigins = new Map();
	for (const [id, other] of Object.entries(state.tasks)) {
		if (other.tombstone || id === taskId) continue;
		for (const ref of other.originRefs ?? []) {
			if (!origins.has(ref)) continue;
			if (!sharedOrigins.has(ref)) sharedOrigins.set(ref, []);
			sharedOrigins.get(ref).push(id);
		}
	}
	const references = new Map();
	const rows = [];
	let lastSubmission;
	for (const event of events) {
		for (const change of draftChanges(event) ?? [event]) {
			const p = change.payload ?? {};
			const itemId = p.itemId ?? p.decisionId;
			const id = p.taskId ?? p.task?.id ?? p.ref?.taskId ?? state.inbox?.[itemId]?.ref?.taskId ?? p.id;
			const evidence = (Array.isArray(p.evidence) ? p.evidence : []).map(evidenceRef);
			if (p.resultRef && typeof p.resultRef === 'string') evidence.push({ label: p.resultRef, ref: p.resultRef });
			if(change.type==='task/submitted' && id===taskId) {
				p.evidence?.forEach((item,index)=>{
					if(item?.kind==='artifact' && item.block?.type==='file') evidence[index].url='/ai-team/api/attachments/content?'+new URLSearchParams({project:event.projectId,task:taskId,seq:event.seq,index});
				});
			}
			if (state.tasks[id] && !state.tasks[id].tombstone) {
				for (const item of evidence) {
					if (!item.ref) continue;
					if (!references.has(item.ref)) references.set(item.ref, new Set());
					references.get(item.ref).add(id);
				}
			}
			const related = new Set(Array.isArray(p.taskIds) ? p.taskIds : []);
			for (const other of sharedOrigins.get(event.id) ?? []) related.add(other);
			if (state.tasks[id]) related.add(id);
			for (const dep of p.blockedBy ?? []) related.add(dep);
			if (id !== taskId && !related.has(taskId) && !origins.has(event.id)) continue;
			if(change.type==='stream/posted') (p.attachments??[]).forEach((block,index)=>evidence.push({
				label:block.attachment?.name??block.type,ref:block.attachment?.attachmentId??'',
				url:'/ai-team/api/attachments/content?'+new URLSearchParams({project:event.projectId,seq:event.seq,index})
			}));
			if (change.type === 'task/submitted' && id === taskId) lastSubmission = event.id;
			const decision = id === taskId && ['accepted','returned'].includes(ACCEPTANCE_ACTIVITY.get(change.type));
			rows.push({ id: event.id, seq: event.seq, type: change.type, at: event.at, actor: event.actor,
				author: state.members?.[event.actor?.memberId]?.name ?? null,
				revision: p.revision ?? null, source: origins.has(event.id), submissionId:p.submissionId ?? (decision ? lastSubmission : null) ?? null,
				submissionInferred:Boolean(decision && !p.submissionId && lastSubmission),
				relatedTasks:[...related].filter(id=>id!==taskId && state.tasks[id] && !state.tasks[id].tombstone),
				text: p.note ?? p.summary ?? p.body ?? p.title ?? p.ref?.title ?? p.reason ?? '',
				...(Array.isArray(p.refs) && p.refs.length ? {refs:p.refs} : {}),
				...(p.verification ? {verification:p.verification} : {}),
				...(p.ref?.questions ? {questions:p.ref.questions} : {}),
				...(p.decision ? {decision:p.decision} : {}),
				evidence });
		}
	}
	for (const row of rows) for (const item of row.evidence) {
		item.taskIds = item.ref ? [...(references.get(item.ref) ?? [])] : [];
	}
	return rows;
}
