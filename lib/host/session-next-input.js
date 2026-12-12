import { correctionRule, predictConversation } from './next-input.js';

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
export function sessionDialogue(events) {
	const lastTurn = events.findLast(e => e.type === 'turn/end' || e.type === 'turn/start');
	if (lastTurn?.type !== 'turn/end' || lastTurn.data.reason?.kind !== 'completed') return null;
	const conversation = [];
	let selection;
	for (const event of events) {
		const user = event.type === 'user/message' && event.data.source?.kind === 'user';
		const assistant = event.type === 'assistant/message';
		if (!user && !assistant) continue;
		const message = user ? event.data : event.data.message;
		const toolCall = assistant && message?.content?.some(block => block.type === 'tool-call');
		const body = toolCall ? '' : message?.content?.filter(block => block.type === 'text').map(block => block.text).join('\n').trim();
		if (assistant) selection = message?.source;
		// A new user submission (attachments included) invalidates the previous answer.
		conversation.push({kind:user ? 'human_message' : 'milestone', body:body ?? '', seq:event.seq, turn:event.data.turn});
	}
	const anchor = conversation.at(-1);
	if (!anchor?.body || anchor.kind !== 'milestone' || anchor.turn !== lastTurn.data.turn) return null;
	const visible=conversation.filter(e=>e.kind==='human_message' || e.body);
	const recent=visible.slice(-6);
	const request=visible.findLast(e=>e.kind==='human_message');
	if (request && !recent.includes(request)) recent[0]=request;
	return {anchor,conversation:recent,selection,tasks:reportedTasks(events,anchor)};
}

export function createSessionSuggester({persistence,llm,defaultModel,stop,log,now=Date.now}) {
	const recent = new Map();
	return async function suggest(sessionId,opening=false) {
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
			history = sessionDialogue(events);
			turnStillOpen = !history && events.findLast(e=>e.type==='turn/start' || e.type==='turn/end')?.type==='turn/start';
		} finally { await handle.close(); }
		if (!history) return turnStillOpen ? {text:null,retryAfterMs:500} : {text:null};
		const {anchor,conversation,selection,tasks} = history;
		const key=(opening?'open:':'turn:')+sessionId;
		const cached = recent.get(key);
		if (cached?.seq === anchor.seq && now()<cached.expires) return cached.result;
		const route = selection?.provider && selection.model ? selection : defaultModel();
		const hasRoute = route?.provider && route.model;
		const entry={seq:anchor.seq,expires:Infinity};
		let reason;
		const signal = AbortSignal.any([stop,AbortSignal.timeout(120000)]);
		const input={llm:hasRoute ? llm() : null,selection:hasRoute ? {provider:route.provider,model:route.model} : null,anchor,conversation,
			onDecision:value=>{reason=value;},opening,tasks,
			directory:meta.header.cwd,signal,corrections:conversation.filter(e=>e.kind==='human_message')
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
				return retryable ? {text,seq:anchor.seq,retryAfterMs:500} : {text,seq:anchor.seq};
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
