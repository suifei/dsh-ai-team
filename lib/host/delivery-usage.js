// Store only counters, timestamps and task references. The transcript stays with DSH.
export function teamCallArguments(event) {
	if (event?.type !== 'tool/call' || event.surfaceOp?.op === 'replace' || event.data?.name !== 'team') return null;
	const args = event.data.arguments;
	try { return typeof args === 'string' ? JSON.parse(args) : args; } catch { return null; }
}

// Identical accounting for live budgets and retrospective reports, including
// provider retries. A missing receipt counts as a step, never as free usage.
export function measuredStep(event) {
	const data=event.data??{};
	const attempt=event.type==='assistant/attempt';
	if ((!attempt && event.type !== 'assistant/message') || !Number.isFinite(event.time)) return;
	if (event.surfaceOp==='replace' || event.surfaceOp?.op==='replace') return;
	const stream=attempt && Array.isArray(data.stream) ? data.stream : undefined;
	const usage=data.usage ?? stream?.findLast(part=>part?.chunk?.usage)?.chunk.usage;
	const {inputTokens,outputTokens,cacheReadTokens,cacheWriteTokens,totalTokens}=usage??{};
	const known=[inputTokens,outputTokens].every(n=>Number.isSafeInteger(n) && n>=0);
	const count=n=>Number.isSafeInteger(n) && n>=0 ? n : 0;
	const cached=count(cacheReadTokens);
	const total=known ? (count(totalTokens) || inputTokens+outputTokens+cached+count(cacheWriteTokens)) : null;
	const timeout=!known && stream?.some(part=>part?.chunk?.reason?.failure?.code==='TIMEOUT');
	return {at:event.time,input:known?inputTokens:null,output:known?outputTokens:null,cached,total,...(timeout && {timeout:true})};
}

export function sessionUsageReader() {
	const turns = [];
	const taskActions = [];
	let current;
	let seen = new Set();
	// A crash may leave no turn/end. Keep settled receipts in the project
	// total but defer attribution until all task references are known.
	function flushIncomplete() {
		if (current?.steps.length) turns.push({
			at: current.steps.at(-1).at, taskId: null, taskRefCount: 0, incomplete: true, steps: current.steps,
		});
		current = null;
	}
	const finish = at => {
		if (current?.steps.length && Number.isFinite(at)) {
			turns.push({ at, taskId: current.ids.size === 1 ? [...current.ids][0] : null, taskRefCount: current.ids.size,
				...(current.editAt && current.ids.size === 1 ? {editAt:current.editAt} : {}),
				...(current.ids.size > 1 ? {taskIds:[...current.ids]} : {}), steps: current.steps });
		}
		current = null;
	};
	return {
		turns,
		taskActions,
		flushIncomplete,
		observe(event) {
			const data = event.data ?? {};
			if (event.type === 'session/end-seed' && data.inherited === true) {
				turns.length = 0;
				taskActions.length = 0;
				current = null;
				seen = new Set();
				return;
			}
			if (event.surfaceOp==='replace' || event.surfaceOp?.op === 'replace') return;
			if (event.type === 'turn/start') {
				flushIncomplete();
				current = { turn: data.turn, ids: new Set(), edits: new Set(), steps: [] };
				return;
			}
			if (!current || (data.turn != null && data.turn !== current.turn)) return;
			if (event.type === 'turn/end') return finish(event.time);
			if (event.type === 'tool/call' && data.callId && ['apply_patch', 'write', 'edit', 'multi_edit'].includes(data.name)) {
				current.edits.add(data.callId);
			}
			if (event.type === 'tool/result' && current.edits.delete(data.message?.toolCallId)
				&& !data.message.isError && Number.isFinite(event.time)) current.editAt = event.time;
			if (event.type === 'tool/call' && data.name === 'team') {
				const args = teamCallArguments(event);
				if (typeof args?.taskId === 'string' && typeof args.action === 'string' && Number.isFinite(event.time)) {
					taskActions.push({ taskId: args.taskId, action: args.action, at: event.time });
				}
				for (const id of [args?.taskId, ...(Array.isArray(args?.taskIds) ? args.taskIds : [])]) {
					if (typeof id === 'string' && id) current.ids.add(id);
				}
			}
			if (event.type === 'user/message') {
				const text = typeof data.content === 'string' ? data.content : (Array.isArray(data.content) ? data.content : []).map(part => part?.text ?? '').join('\n');
				if (text.includes('【Task 边界】')) {
					for (const match of text.matchAll(/Task id: (tsk_[a-zA-Z0-9_-]+)/g)) current.ids.add(match[1]);
				}
			}
			const step=measuredStep(event);
			if (!step) return;
			const key = data.message?.id ?? event.seq;
			if (key != null && seen.has(key)) return;
			if (key != null) seen.add(key);
			// Failed/aborted attempts have their own stream, not a second copy of a successful message.
			// Usage snapshots are cumulative. Missing receipts must stay visible, including timeouts.
			current.steps.push(step);
		},
	};
}

export function projectSessionSet(events, snapshots) {
	const bound = new Set();
	for (const event of events) {
		if (['member/session-bound', 'team/host-bound'].includes(event.type) && typeof event.payload?.sessionId === 'string') bound.add(event.payload.sessionId);
	}
	const selected = new Set(bound);
	let before;
	do {
		before = selected.size;
		for (const { header } of snapshots) {
			if (selected.has(header.parentSession)) selected.add(header.id);
		}
	} while (before !== selected.size);
	const stored = snapshots.filter(s => selected.has(s.header.id));
	const available = new Set(stored.map(s => s.header.id));
	return { stored, bound: bound.size, missing: [...bound].filter(id => !available.has(id)).length };
}

// Revisions are opaque and local to one persistence backend. Read only on demand.
export function createDeliveryUsageCache() {
	const backends = new WeakMap();
	return async (persistence, events, sessionIds) => {
		let snapshots;
		const partial = sessionIds && typeof persistence.stat === 'function';
		try {
			// A periodic check of idle members must not enumerate every project
			// and every personal DSH session or evict other members' snapshots.
			snapshots = partial ? (await Promise.all([...sessionIds].map(async id => {
				try { return await persistence.stat(id); } catch { return null; }
			}))).filter(entry => entry?.header?.id) : await persistence.list();
		} catch {
			return { turns: [], available: false, bound: projectSessionSet(events, []).bound, missing: null, read: 0, failed: 0 };
		}
		let cache = backends.get(persistence);
		if (!cache) backends.set(persistence, cache = new Map());
		if (!partial) {
			const present = new Set(snapshots.map(s => s.header.id));
			for (const id of cache.keys()) if (!present.has(id)) cache.delete(id);
		}
		const { stored, bound, missing } = projectSessionSet(events, snapshots);
		const turns = [];
		const actionsBySession = new Map();
		let read = 0;
		let failed = 0;
		for (const { header, revision } of stored) {
			const id = header.id;
			if (sessionIds && !sessionIds.has(id)) continue;
			let entry = cache.get(id);
			if (!entry || revision == null || entry.revision !== revision) {
				const promise = readUsage(persistence, id);
				cache.set(id, entry = { revision, promise });
			}
			try {
				const snapshot = await entry.promise;
				for (const turn of snapshot.turns) turns.push({...turn,sessionId:id});
				actionsBySession.set(id, snapshot.taskActions);
				read++;
			} catch {
				if (cache.get(id) === entry) cache.delete(id);
				failed++;
			}
		}
		return { turns, actionsBySession, available: true, bound, missing, read, failed };
	};
}

async function readUsage(persistence, id) {
	const handle = await persistence.open(id, 'read');
	try {
		const reader = sessionUsageReader();
		let offset = handle.inheritedEventCount ?? 0;
		while (true) {
			const { events } = await handle.read(offset, 512);
			for (const event of events) reader.observe(event);
			if (events.length < 512) break;
			offset += events.length;
		}
		reader.flushIncomplete();
		return { turns: reader.turns, taskActions: reader.taskActions };
	} finally {
		await handle.close();
	}
}
