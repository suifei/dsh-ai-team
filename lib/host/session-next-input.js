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

function humanText(event) {
	if (event.type!=='user/message' || event.data.source?.kind!=='user') return undefined;
	return (event.data.content??[]).map(block=>{
		if (block.type==='text') return block.text;
		return ['image','file','audio','video','attachment'].includes(block.type)?'['+block.type+']':'';
	}).filter(Boolean).join('\n').trim();
}

// Read only visible dialogue. DSH also stores system context as user/message
// and private reasoning and tool calls alongside the assistant's public text.
export function sessionDialogue(events,opening=false) {
	const lastTurn = events.findLast(e => e.type === 'turn/end' || e.type === 'turn/start');
	let outcome=lastTurn?.type==='turn/start'?'in_progress':lastTurn?.data.reason?.kind??'unknown';
	if (!opening && (lastTurn?.type!=='turn/end' || outcome!=='completed')) return null;
	const conversation = [];
	const recentExchanges=[];
	let activeTurn, pending;
	let selection;
	let ended=false;
	for (const event of events) {
		if (event.type==='turn/start' || event.type==='turn/end') {
			activeTurn=event.type==='turn/start'?event.data.turn:undefined;
			pending=undefined;
		}
		if (event===lastTurn) ended=true;
		const input=humanText(event);
		const user=input!==undefined;
		const assistant = event.type === 'assistant/message';
		if (!user && !assistant) continue;
		if (assistant && activeTurn!=null && event.data.turn!=null && event.data.turn!==activeTurn) continue;
		if (ended && !opening) return null;
		if (ended && lastTurn.type==='turn/end') outcome='unconfirmed';
		const message = user ? event.data : event.data.message;
		const toolCall = assistant && message?.content?.some(block => block.type === 'tool-call');
		const body=input ?? (toolCall && !opening ? '' : message?.content?.filter(b=>b.type==='text').map(b=>b.text).join('\n').trim());
		if (user) {
			pending=input?{human:{seq:event.seq,text:input},report:null,turn:event.data.turn??activeTurn}:undefined;
			if (pending) {
				recentExchanges.push(pending);
				if (recentExchanges.length>3) recentExchanges.shift();
			}
		} else if (pending && !toolCall && body && (pending.turn==null || pending.turn===event.data.turn)) {
			pending.turn=event.data.turn;
			pending.report={seq:event.seq,text:body};
		}
		if (assistant) selection = message?.source;
		// A new user submission (attachments included) invalidates the previous answer.
		conversation.push({kind:user ? 'human_message' : 'milestone', body:body ?? '', seq:event.seq, turn:event.data.turn});
	}
	const tail=conversation.at(-1);
	if (!tail) return null;
	const visible=conversation.filter(e=>e.body);
	if (!opening && (tail.kind!=='milestone' || tail.turn!==lastTurn.data.turn)) return null;
	const anchor=opening?visible.at(-1):tail;
	if (!anchor?.body) return null;
	const recent=visible.filter(e=>e.kind==='human_message');
	if (anchor.kind==='milestone') recent.push(anchor);
	return {anchor,conversation:recent,recentExchanges,selection,outcome,tasks:reportedTasks(events,anchor),title:events.findLast(e=>e.type==='session/title')?.data?.title};
}

function openingDraft({anchor,conversation,tasks,title},historyReview) {
	const humans=conversation.filter(e=>e.kind==='human_message');
	const request=humans.at(-1)?.body;
	const zh=/\p{Script=Han}/u.test([request,title,anchor.body].filter(Boolean).join(' '));
	const review=tasks.findLast(t=>t.status===TASK_STATUS.PENDING_ACCEPTANCE);
	if(historyReview?.objective && humans.length) {
		const objective=historyReview.objective;
		const evidence=historyReview.goalEvidence;
		return zh?`接着推进「${objective}」。按我之前的要求「${evidence}」，请把已确定的部分和仍缺的验收证据列清楚。`:
			`Continue toward “${objective}”. Given my requirement “${evidence}”, identify what is settled and what evidence is still needed for acceptance.`;
	}
	if (review && humans.length<2) {
		const item=Number.isInteger(review.number)?'#'+review.number:review.title;
		return zh?`先核对任务 ${item}「${review.title}」现在是否仍待验收，再把提交证据和验收要求逐项对照，列出还需要我确认的部分。`:
			`Check whether task ${item} (“${review.title}”) is still awaiting review. Compare its submission with the acceptance criteria and show what needs my decision.`;
	}
	const subject=String(title || (request?.length<=220 ? request : '') || anchor.body).replace(/\s+/gu,' ').trim();
	const topic=Array.from(subject).slice(0,72).join('')+(Array.from(subject).length>72?'…':'');
	if (anchor.kind==='human_message') {
		const requests=[...new Set([historyReview?.phases[0]?.goal||humans[0]?.body,request])].filter(Boolean)
			.map(s=>Array.from(s.trim()).slice(0,140).join('')).join(zh?'」随后「':'”, then “');
		return zh?`请接着处理我的请求「${requests}」。从已有信息能确定什么，还需要核实哪一点？`:
			`Follow up on my request “${requests}”. What can you establish so far, and what still needs checking?`;
	}
	const lastParagraph=anchor.body.trim().split(/\n\s*\n/u).at(-1).replace(/\s+/gu,' ').trim();
	const chars=Array.from(lastParagraph);
	const progress=chars.length>140?'…'+chars.slice(-140).join(''):lastParagraph;
	if (humans.length>=2) {
		const earlier=Array.from(historyReview?.phases[0]?.goal||humans[0].body).slice(0,140).join('');
		const latest=Array.from(request).slice(-140).join('');
		return zh?`我此前提到「${earlier}」，随后补充「${latest}」。请对照上次汇报的「${progress}」，指出仍缺哪项证据，以及怎样核实。`:
			`My earlier request ended with “${earlier}”, followed by “${latest}”. Given the report “${progress}”, which piece of evidence is still missing and how can we verify it?`;
	}
	return zh?`接着看「${topic}」。上次的记录提到「${progress}」。先核对这项进展有哪些证据，再指出哪一步还需要我决定。`:
		`Revisit “${topic}”. The last update said “${progress}”. Which evidence supports that update, and what, if anything, still needs my decision?`;
}

export function createSessionSuggester({persistence,llm,defaultModel,stop,log,now=Date.now}) {
	const recent = new Map();
	const reviewCaches=new Map();
	return async function suggest(sessionId,opening=false) {
		const store = persistence();
		const meta = await store?.stat(sessionId);
		if (!meta) return {text:null,retryAfterMs:500};
		const handle = await store.open(sessionId,'read');
		let history, turnStillOpen;
		try {
			let offset = Math.max(0,(meta.eventCount ?? 0)-128);
			let {events} = await handle.read(offset);
			const pages=[events];
			let inputCount=events.filter(humanText).length;
			while (offset) {
				const start = Math.max(0, offset-128);
				const page=(await handle.read(start,offset-start)).events;
				pages.push(inputCount>=3?page.filter(e=>e.type==='session/title'||humanText(e)):page);
				inputCount+=page.filter(humanText).length;
				offset = start;
			}
			if (pages.length>1) events=pages.reverse().flat();
			history = sessionDialogue(events,opening);
			turnStillOpen = !history && events.findLast(e=>e.type==='turn/start' || e.type==='turn/end')?.type==='turn/start';
		} finally { await handle.close(); }
		if (!history) return turnStillOpen ? {text:null,retryAfterMs:500} : {text:null};
		const {anchor,conversation,selection,tasks,outcome} = history;
		const key=(opening?'open:':'turn:')+sessionId;
		const cached = recent.get(key);
		if (cached?.seq === anchor.seq && cached.outcome===outcome && now()<cached.expires) return cached.result;
		if (opening) log({ev:'next.input.open',sessionId,seq:anchor.seq,outcome,humanCount:conversation.filter(e=>e.kind==='human_message').length});
		const route = selection?.provider && selection.model ? selection : defaultModel?.();
		const hasRoute = route?.provider && route.model;
		const entry={seq:anchor.seq,outcome,expires:Infinity};
		let reason;
		const signal = stop;
		let review;
		const cacheKey=JSON.stringify([sessionId,route?.provider,route?.model]);
		if (!reviewCaches.has(cacheKey)) {
			reviewCaches.set(cacheKey,new Map());
			if(reviewCaches.size>32)reviewCaches.delete(reviewCaches.keys().next().value);
		}
		const input={llm:hasRoute ? llm?.() : null,selection:hasRoute ? {provider:route.provider,model:route.model} : null,anchor,conversation,
			recentExchanges:history.recentExchanges,reviewCache:reviewCaches.get(cacheKey),onReview:value=>{review=value;},
			onDecision:value=>{reason=value;},opening,tasks,outcome,
			directory:meta.header.cwd,goal:opening?history.title:undefined,signal,corrections:conversation.filter(e=>e.kind==='human_message')
				.map(e=>correctionRule(e.body)).filter(Boolean)};
		const result = predictConversation(input).catch(error=>{
			if (signal?.aborted || !/no configured model|unknown model|model not found/i.test(error.message)) throw error;
			const fallback=defaultModel?.();
			if (!fallback?.model || fallback.provider!==route?.provider || fallback.model===route.model) throw error;
			log({ev:'next.input.model-fallback',sessionId,seq:anchor.seq});
			return predictConversation({...input,selection:{provider:fallback.provider,model:fallback.model}});
		})
			.then(text=>{
				const retryable=!text && ['invalid-assessment','ungrounded-draft','model-unavailable'].includes(reason);
				if (!text) entry.expires=now()+(retryable?500:30000);
				log({ev:text?'next.input.ready':opening?'next.input.local':'next.input.silent',sessionId,seq:anchor.seq,reason,opening});
				if (opening && !text) return {text:openingDraft(history,review),seq:anchor.seq,source:'local',reason,review};
				return retryable ? {text,seq:anchor.seq,retryAfterMs:500} : {text,seq:anchor.seq,review};
			}).catch(error=>{
				if (recent.get(key)?.result===result) recent.delete(key);
				log({ev:'next.input.fail',sessionId,seq:anchor.seq,error:error.message});
				if (opening && !stop?.aborted) return {text:openingDraft(history,review),seq:anchor.seq,source:'local',review};
				throw error;
			});
		entry.result=result;
		recent.set(key,entry);
		if (recent.size>128) recent.delete(recent.keys().next().value);
		return result;
	};
}
