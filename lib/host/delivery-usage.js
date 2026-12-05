// Store only counters, timestamps and task references. The transcript stays with DSH.
export function sessionUsageReader() {
	const turns = [];
	let current;
	let seen = new Set();
	const finish = at => {
		if (current?.steps.length && Number.isFinite(at)) {
			turns.push({ at, taskId: current.ids.size === 1 ? [...current.ids][0] : null, taskRefCount: current.ids.size, steps: current.steps });
		}
		current = null;
	};
	return {
		turns,
		observe(event) {
			const data = event.data ?? {};
			if (event.type === 'session/end-seed' && data.inherited === true) {
				turns.length = 0;
				current = null;
				seen = new Set();
				return;
			}
			if (event.surfaceOp?.op === 'replace') return;
			if (event.type === 'turn/start') {
				current = { turn: data.turn, ids: new Set(), steps: [] };
				return;
			}
			if (!current || (data.turn != null && data.turn !== current.turn)) return;
			if (event.type === 'turn/end') return finish(event.time);
			if (event.type === 'tool/call' && data.name === 'team') {
				let args;
				try { args = typeof data.arguments === 'string' ? JSON.parse(data.arguments) : data.arguments; } catch { return; }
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
			if (event.type !== 'assistant/message' || !Number.isFinite(event.time)) return;
			const key = data.message?.id ?? event.seq;
			if (key != null && seen.has(key)) return;
			if (key != null) seen.add(key);
			const { inputTokens, outputTokens } = data.usage ?? {};
			const known = [inputTokens, outputTokens].every(n => Number.isSafeInteger(n) && n >= 0);
			current.steps.push({ at: event.time, input: known ? inputTokens : null, output: known ? outputTokens : null });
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
	return async (persistence, events) => {
		let snapshots;
		try { snapshots = await persistence.list(); } catch {
			return { turns: [], available: false, bound: projectSessionSet(events, []).bound, missing: null, read: 0, failed: 0 };
		}
		let cache = backends.get(persistence);
		if (!cache) backends.set(persistence, cache = new Map());
		const present = new Set(snapshots.map(s => s.header.id));
		for (const id of cache.keys()) if (!present.has(id)) cache.delete(id);
		const { stored, bound, missing } = projectSessionSet(events, snapshots);
		const turns = [];
		let read = 0;
		let failed = 0;
		for (const { header, revision } of stored) {
			const id = header.id;
			let entry = cache.get(id);
			if (!entry || revision == null || entry.revision !== revision) {
				const promise = readUsage(persistence, id);
				cache.set(id, entry = { revision, promise });
			}
			try {
				for (const turn of await entry.promise) turns.push(turn);
				read++;
			} catch {
				if (cache.get(id) === entry) cache.delete(id);
				failed++;
			}
		}
		return { turns, available: true, bound, missing, read, failed };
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
		return reader.turns;
	} finally {
		await handle.close();
	}
}
