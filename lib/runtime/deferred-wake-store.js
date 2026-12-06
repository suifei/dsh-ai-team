import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// The project runtime owns the ledger writer lock for this directory.
export function deferredWakeStore(dir) {
	const file = join(dir, 'deferred-wakes.json');
	return {
		read() {
			let raw;
			try {
				raw = readFileSync(file, 'utf8');
			} catch (error) {
				if (error.code === 'ENOENT') return [];
				throw error;
			}
			const snapshot = JSON.parse(raw);
			if (snapshot.version !== 1 || !Array.isArray(snapshot.entries)) throw new Error('unsupported deferred wake snapshot');
			for (const entry of snapshot.entries) {
				if (!['capacity', 'stale-tree', 'inbox'].includes(entry.kind) || typeof entry.memberId !== 'string' ||
					entry.plan?.memberId !== entry.memberId || typeof entry.plan.key !== 'string' ||
					!Number.isFinite(entry.dueAt) || !Number.isFinite(entry.queuedAt) ||
					!Number.isSafeInteger(entry.tries) || entry.tries < 0 || !Number.isSafeInteger(entry.attempts) || entry.attempts < 0) {
					throw new Error('invalid deferred wake snapshot');
				}
			}
			return snapshot.entries;
		},
		write(entries) {
			writeFileSync(file + '.tmp', JSON.stringify({ version: 1, entries }), { mode: 0o600, flush: true });
			renameSync(file + '.tmp', file);
		},
	};
}
