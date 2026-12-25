import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLedger } from '../lib/ledger/writer.js';
import { applyEvent } from '../lib/ledger/fold.js';
import { TeamService } from '../lib/host/service.js';

const PROJECT_ID = 'prj_test';
const human = { kind: 'human', memberId: 'h1' };
const a1 = { kind: 'agent', memberId: 'a1' };
const a2 = { kind: 'agent', memberId: 'a2' };

async function setupProject(t) {
	const dir = mkdtempSync(join(tmpdir(), 'ai-team-skill-remove-'));
	t.after(() => rmSync(dir, { recursive: true, force: true }));
	const ledger = openLedger({ dir, projectId: PROJECT_ID, fsync: false });
	const service = new TeamService({ ledger });
	for (const [id, name, kind] of [['h1', '你', 'human'], ['a1', '墨渊', 'agent'], ['a2', '青岚', 'agent']]) {
		await service.dispatch({ type: 'member.add', actor: human, projectId: PROJECT_ID, payload: { id, name, kind } });
	}
	await service.dispatch({
		type: 'project.create', actor: human, projectId: PROJECT_ID,
		payload: { name: 'P', goal: '验证技能移除', workspacePath: process.cwd(), ownerId: 'a1' },
	});
	return { dir, ledger, service };
}

const remove = (service, actor, memberId, name) => service.dispatch({
	type: 'member.skill.remove', actor, projectId: PROJECT_ID, payload: { memberId, name },
});

test('member.skill.remove is Human-only, idempotent, append-only and removes duplicates completely', async (t) => {
	const { dir, ledger, service } = await setupProject(t);
	try {
		await service.dispatch({ type: 'member.skill', actor: human, projectId: PROJECT_ID, payload: { memberId: 'a1', name: 'archify' } });
		await service.dispatch({ type: 'member.skill', actor: human, projectId: PROJECT_ID, payload: { memberId: 'a1', name: 'archify' } });
		await service.dispatch({ type: 'member.skill', actor: human, projectId: PROJECT_ID, payload: { memberId: 'a1', name: 'nuwa-skill' } });
		await service.dispatch({ type: 'member.skill', actor: human, projectId: PROJECT_ID, payload: { memberId: 'a2', name: 'archify' } });
		assert.deepEqual(service.state.members.a1.skills, ['archify', 'nuwa-skill'], 'old add events still replay and deduplicate');
		const beforeRejected = ledger.head.seq;

		for (const actor of [a1, a2]) {
			await assert.rejects(() => remove(service, actor, 'a1', 'archify'), { code: 'E_UNAUTHORIZED' });
		}
		await assert.rejects(() => remove(service, human, 'missing', 'archify'), { code: 'E_NOT_FOUND' });
		await assert.rejects(() => remove(service, human, 'h1', 'archify'), { code: 'E_NOT_FOUND' });
		await assert.rejects(() => remove(service, human, 'a1', ''), { code: 'E_INVALID_ARGUMENT' });
		await assert.rejects(() => remove(service, human, 'a1', '   '), { code: 'E_INVALID_ARGUMENT' });
		await assert.rejects(() => remove(service, human, 'a1', null), { code: 'E_INVALID_ARGUMENT' });
		assert.equal(ledger.head.seq, beforeRejected, 'rejected removals append nothing');
		assert.deepEqual(service.state.members.a1.skills, ['archify', 'nuwa-skill']);

		const noSuchSkill = await remove(service, human, 'a1', 'not-installed');
		assert.equal(noSuchSkill.removed, false);
		assert.equal(ledger.head.seq, beforeRejected, 'idempotent removal appends nothing when the skill is not assigned');
		assert.deepEqual(service.state.members.a1.skills, ['archify', 'nuwa-skill']);

		const removed = await remove(service, human, 'a1', ' archify ');
		assert.equal(removed.removed, true);
		assert.deepEqual(removed.member.skills, ['nuwa-skill']);
		assert.deepEqual(service.state.members.a1.skills, ['nuwa-skill']);
		assert.deepEqual(service.state.members.a2.skills, ['archify'], 'other members keep their own assignment');
		assert.equal(ledger.head.seq, beforeRejected + 1);
		const event = ledger.events.at(-1);
		assert.equal(event.type, 'member/skill-removed');
		assert.equal(event.payload.memberId, 'a1');
		assert.equal(event.payload.name, 'archify');
		assert.equal(event.payload.removedBy, 'h1');
		assert.equal(event.payload.removedCount, 1);
		assert.equal(event.actor.kind, 'human');

		const again = await remove(service, human, 'a1', 'archify');
		assert.equal(again.removed, false);
		assert.equal(ledger.head.seq, beforeRejected + 1);

		await service.dispatch({ type: 'member.skill', actor: human, projectId: PROJECT_ID, payload: { memberId: 'a1', name: 'archify' } });
		assert.deepEqual(service.state.members.a1.skills, ['nuwa-skill', 'archify'], 'a removed skill can be added again');
		await remove(service, human, 'a1', 'archify');
		assert.deepEqual(service.state.members.a1.skills, ['nuwa-skill']);
		const persisted = ledger.events.filter(({ type }) => type === 'member/skill-removed').map(({ payload: { name } }) => name);
		assert.deepEqual(persisted, ['archify', 'archify']);
		const headBeforeReopen = ledger.head.seq;
		ledger.close();

		const reopened = openLedger({ dir, projectId: PROJECT_ID, fsync: false });
		try {
			assert.deepEqual(reopened.state.members.a1.skills, ['nuwa-skill'], 'remove replays from disk through the append-only ledger');
			assert.deepEqual(reopened.state.members.a2.skills, ['archify']);
			assert.equal(reopened.head.seq, headBeforeReopen, 'replaying a valid hash chain retains every event');
		} finally {
			reopened.close();
		}
	} finally {
		try { ledger.close(); } catch { /* already closed by the reopen check */ }
	}
});

test('skill removal reduces legacy duplicated skills to a clean list and ignores malformed legacy events', async (t) => {
	const { ledger, service } = await setupProject(t);
	try {
		const realState = service.state;
		const legacy = structuredClone(realState);
		legacy.members.a1.skills = ['archify', 'nuwa-skill', 'archify', 'archify'];
		const event = (payload) => ({ type: 'member/skill-removed', seq: realState.lastSeq + 1, at: Date.now(), actor: human, payload });
		const afterRemove = applyEvent(legacy, event({ memberId: 'a1', name: 'archify' }));
		assert.deepEqual(afterRemove.members.a1.skills, ['nuwa-skill']);
		assert.deepEqual(legacy.members.a1.skills, ['archify', 'nuwa-skill', 'archify', 'archify'], 'fold stays pure');
		const missingMember = applyEvent(legacy, event({ memberId: 'gone', name: 'archify' }));
		assert.equal(missingMember.members.a1, legacy.members.a1);
		const blankName = applyEvent(legacy, event({ memberId: 'a1', name: ' ' }));
		assert.deepEqual(blankName.members.a1.skills, legacy.members.a1.skills);
		assert.equal(ledger.events.some(({ type }) => type === 'member/skill-removed'), false);
	} finally {
		ledger.close();
	}
});
