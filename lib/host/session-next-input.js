import { correctionRule, predictConversation } from './next-input.js';
import { TASK_STATUS } from '../ledger/fold.js';

// Only expose task fields returned by this turn's own team calls. They describe
// the board at the time of the report, not the present state of a reopened task.
function reportedTasks(events,anchor) {
	const calls=new Set(),tasks=new Map();
	for (const {type,data} of events) {
		if (data?.turn!==anchor.turn) continue;
		if (type==='tool/call' && data.name==='team' && data.callId) calls.add(data.callId);
		if (type!=='tool/result' || !calls.has(data.message?.toolCallId)) continue;
		for (const block of data.message.content??[]) {
			if (block.type!=='text') continue;
			let result;
			try { result=JSON.parse(block.text); } catch { continue; }
			if (result?.ok!==true) continue;
			for (const t of (Array.isArray(result.tasks)?result.tasks:[result.task])) {
				if (typeof t?.id!=='string' || !t.id || typeof t.title!=='string' || typeof t.status!=='string') continue;
				if (!anchor.body.includes(t.id) && !(t.title && anchor.body.includes(t.title))) continue;
				tasks.set(t.id,{number:t.number,title:t.title.slice(0,200),status:t.status.slice(0,64),
					resultDefinition:typeof t.resultDefinition==='string'?t.resultDefinition.slice(0,500):undefined});
			}
		}
	}
	return [...tasks.values()].slice(-8);
}

// Read only visible dialogue. DSH also stores system context as user/message
// and private reasoning and tool calls alongside the assistant's public text.
export function sessionDialogue(events,opening=false) {
	const lastTurn = events.findLast(e => e.type === 'turn/end' || e.type === 'turn/start');
	let outcome=lastTurn?.type==='turn/start'?'in_progress':lastTurn?.data.reason?.kind??'unknown';
	if (!opening && (lastTurn?.type!=='turn/end' || outcome!=='completed')) return null;
	const conversation = [];
	let selection;
	let ended=false;
	for (const event of events) {
		if (event===lastTurn) ended=true;
		const user = event.type === 'user/message' && event.data.source?.kind === 'user';
		const assistant = event.type === 'assistant/message';
		if (!user && !assistant) continue;
		if (ended && !opening) return null;
		if (ended && lastTurn.type==='turn/end') outcome='unconfirmed';
		const message = user ? event.data : event.data.message;
		const toolCall = assistant && message?.content?.some(block => block.type === 'tool-call');
		const body = toolCall && !opening ? '' : message?.content?.map(block=>{
			if (block.type==='text') return block.text;
			if (opening && user && ['image','file','audio','video','attachment'].includes(block.type)) return '['+block.type+']';
			return '';
		}).filter(Boolean).join('\n').trim();
		if (assistant) selection = message?.source;
		// A new user submission (attachments included) invalidates the previous answer.
		conversation.push({kind:user ? 'human_message' : 'milestone', body:body ?? '', seq:event.seq, turn:event.data.turn});
	}
	const tail=conversation.at(-1);
	if (!tail) return null;
	const visible=conversation.filter(e=>e.body);
	const request=visible.findLast(e=>e.kind==='human_message');
	if (!opening && (tail.kind!=='milestone' || tail.turn!==lastTurn.data.turn)) return null;
	const anchor=opening?visible.at(-1):tail;
	if (!anchor?.body) return null;
	const recent=visible.slice(-6);
	if (request && !recent.includes(request)) recent[0]=request;
	return {anchor,conversation:recent,selection,outcome,tasks:reportedTasks(events,anchor),title:events.findLast(e=>e.type==='session/title')?.data?.title};
}

function openingDraft({anchor,conversation,tasks,title}) {
	const request=conversation.findLast(e=>e.kind==='human_message')?.body;
	const zh=/\p{Script=Han}/u.test([request,title,anchor.body].filter(Boolean).join(' '));
	const review=tasks.findLast(t=>t.status===TASK_STATUS.PENDING_ACCEPTANCE);
	if (review) {
		const item=Number.isInteger(review.number)?'#'+review.number:review.title;
		return zh?`先核对任务 ${item}「${review.title}」现在是否仍待验收，再把提交证据和验收要求逐项对照，列出还需要我确认的部分。`:
			`Check whether task ${item} (“${review.title}”) is still awaiting review. Compare its submission with the acceptance criteria and show what needs my decision.`;
	}
	const subject=String(title || (request?.length<=220 ? request : '') || anchor.body).replace(/\s+/gu,' ').trim();
	const topic=Array.from(subject).slice(0,72).join('')+(Array.from(subject).length>72?'…':'');
	if (anchor.kind==='human_message') return zh?`请先回答「${topic}」。可以从现有材料确定什么？如果还缺关键信息，先问我最影响判断的那一项。`:
		`Start with my request “${topic}”. What can you answer from the material already here? If a decision depends on missing information, ask me for the most important detail.`;
	const lastParagraph=anchor.body.trim().split(/\n\s*\n/u).at(-1).replace(/\s+/gu,' ').trim();
	const chars=Array.from(lastParagraph);
	const progress=chars.length>140?'…'+chars.slice(-140).join(''):lastParagraph;
	return zh?`接着看「${topic}」。上次的记录提到「${progress}」。先核对这项进展有哪些证据，再指出哪一步还需要我决定。`:
		`Revisit “${topic}”. The last update said “${progress}”. Which evidence supports that update, and what, if anything, still needs my decision?`;
}

export function createSessionSuggester({persistence,llm,defaultModel,stop,log,now=Date.now}) {
	const recent = new Map();
	return async function suggest(sessionId,opening=false,quick=false) {
		const store = persistence();
		const meta = await store?.stat(sessionId);
		if (!meta) return {text:null,retryAfterMs:500};
		const handle = await store.open(sessionId,'read');
		let history, turnStillOpen;
		try {
			let offset = Math.max(0,(meta.eventCount ?? 0)-128);
			let {events} = await handle.read(offset);
			while (offset && !events.some(e=>e.type==='user/message' && e.data.source?.kind==='user')) {
				const start = Math.max(0, offset-128);
				events = (await handle.read(start,offset-start)).events.concat(events);
				offset = start;
			}
			history = sessionDialogue(events,opening);
			turnStillOpen = !history && events.findLast(e=>e.type==='turn/start' || e.type==='turn/end')?.type==='turn/start';
		} finally { await handle.close(); }
		if (!history) return turnStillOpen ? {text:null,retryAfterMs:500} : {text:null};
		const {anchor,conversation,selection,tasks,outcome} = history;
		const key=(opening?'open:':'turn:')+sessionId;
		const cached = recent.get(key);
		if (opening && quick) {
			if (cached?.seq===anchor.seq && cached.value?.text && now()<cached.expires) return cached.value;
			log({ev:'next.input.open',sessionId,seq:anchor.seq,outcome});
			return {text:openingDraft(history),seq:anchor.seq,refine:true};
		}
		if (cached?.seq === anchor.seq && now()<cached.expires) return cached.result;
		const route = selection?.provider && selection.model ? selection : defaultModel();
		const hasRoute = route?.provider && route.model;
		const entry={seq:anchor.seq,expires:Infinity};
		let reason;
		const signal = AbortSignal.any([stop,AbortSignal.timeout(120000)]);
		const input={llm:hasRoute ? llm() : null,selection:hasRoute ? {provider:route.provider,model:route.model} : null,anchor,conversation,
			onDecision:value=>{reason=value;},opening,tasks,outcome,
			directory:meta.header.cwd,goal:opening?history.title:undefined,signal,corrections:conversation.filter(e=>e.kind==='human_message')
				.map(e=>correctionRule(e.body)).filter(Boolean)};
		const result = predictConversation(input).catch(error=>{
			if (signal.aborted || !/no configured model|unknown model|model not found/i.test(error.message)) throw error;
			const fallback=defaultModel();
			if (!fallback?.model || fallback.provider!==route?.provider || fallback.model===route.model) throw error;
			log({ev:'next.input.model-fallback',sessionId,seq:anchor.seq});
			return predictConversation({...input,selection:{provider:fallback.provider,model:fallback.model}});
		})
			.then(text=>{
				const retryable=!text && ['invalid-assessment','ungrounded-draft','model-unavailable'].includes(reason);
				if (!text) entry.expires=now()+(retryable?500:30000);
				log({ev:text?'next.input.ready':'next.input.silent',sessionId,seq:anchor.seq,reason,opening});
				entry.value=retryable ? {text,seq:anchor.seq,retryAfterMs:500} : {text,seq:anchor.seq};
				return entry.value;
			}).catch(error=>{
				if (recent.get(key)?.result===result) recent.delete(key);
				log({ev:'next.input.fail',sessionId,seq:anchor.seq,error:error.message});
				throw error;
			});
		entry.result=result;
		recent.set(key,entry);
		if (recent.size>128) recent.delete(recent.keys().next().value);
		return result;
	};
}
