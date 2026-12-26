import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLedger } from '../lib/ledger/writer.js';
import { TeamService } from '../lib/host/service.js';
import { initialState, applyEvent, isTaskBlocked } from '../lib/ledger/fold.js';
import { createTask, claimTask, submitTask, releaseGateTask, requestChangesTask } from '../lib/domain/task.js';
import { dependenciesDone, gateReleased } from '../lib/domain/policy.js';

const human = { kind: 'human', memberId: 'mem_human' };

async function makeService(t) {
	const root = mkdtempSync(join(tmpdir(), 'aiteam-gate-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const workspace = join(root, 'ws');
	mkdirSync(workspace);
	const ledger = openLedger({ dir: join(root, 'ledger'), projectId: 'prj_gate', fsync: false });
	t.after(() => ledger.close?.());
	const service = new TeamService({ ledger });
	await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'mem_human', name: 'Human', kind: 'human' } });
	for (const id of ['dev1', 'dev2']) {
		await service.dispatch({ type: 'member.add', actor: human, payload: { id, name: id, kind: 'agent', role: '执行' } });
	}
	await service.dispatch({ type: 'project.create', actor: human, payload: { name: 'Gate', ownerId: 'mem_human', workspacePath: workspace } });
	return service;
}

test('gate release is a Human-only flow decision, not acceptance', () => {
	const actor = { kind: 'agent', memberId: 'a1' };
	const created = createTask({ title: 'A', resultDefinition: 'done', ownerId: 'a1', number: 1 });
	let task = claimTask(created.task, actor, {}).task;
	task = submitTask(task, actor, { summary: 'done', evidence: ['log'] }).task;
	const blockedTask = { ...created.task, id: 'succ', number: 2, blockedBy: [task.id] };
	const state = { [task.id]: task, [blockedTask.id]: blockedTask };

	assert.equal(gateReleased(task), false);
	assert.equal(dependenciesDone(blockedTask, state), false);
	assert.throws(() => releaseGateTask(task, actor, { reason: 'continue' }), { code: 'E_UNAUTHORIZED' });
	assert.throws(() => releaseGateTask(task, human, { reason: ' ' }), { code: 'E_INVALID_ARGUMENT' });

	const released = releaseGateTask(task, human, { reason: '测试环境当前无法验收，先让下游验证接口' }, { at: 123 });
	assert.equal(released.task.status, 'pending_acceptance');
	assert.equal(released.event.type, 'gate/released');
	assert.equal(gateReleased(released.task), true);
	assert.equal(dependenciesDone(blockedTask, { ...state, [task.id]: released.task }), true);
	assert.equal(dependenciesDone(blockedTask, { ...state, [task.id]: { ...released.task, status: 'in_progress' } }), false);

	const irreversible = { ...task, irreversible: true };
	assert.throws(() => releaseGateTask(irreversible, human, { reason: 'force' }), { code: 'E_IRREVERSIBLE_CONFIRM_REQUIRED' });
});

test('a release unblocks successors but does not accept the Task; a new submission clears it', async t => {
	const service = await makeService(t);
	await service.dispatch({
		type: 'task.create', actor: human, projectId: 'prj_gate',
		payload: { title: '前置', resultDefinition: '交付接口', ownerId: 'mem_human', assigneeId: 'dev1' },
	});
	const pred = Object.values(service.state.tasks)[0];
	await service.dispatch({
		type: 'task.create', actor: human, projectId: 'prj_gate',
		payload: { title: '后继', resultDefinition: '使用接口', ownerId: 'mem_human', assigneeId: 'dev2', blockedBy: [pred.id] },
	});
	const successor = Object.values(service.state.tasks).find(task => task.id !== pred.id);

	await service.dispatch({ type: 'task.claim', actor: { kind: 'agent', memberId: 'dev1' }, projectId: 'prj_gate', payload: { taskId: pred.id } });
	await service.dispatch({ type: 'task.submit', actor: { kind: 'agent', memberId: 'dev1' }, projectId: 'prj_gate', payload: { taskId: pred.id, summary: '完成', evidence: ['log'] } });
	await assert.rejects(
		() => service.dispatch({ type: 'task.claim', actor: { kind: 'agent', memberId: 'dev2' }, projectId: 'prj_gate', payload: { taskId: successor.id } }),
		{ code: 'E_TASK_BLOCKED' },
	);
	await assert.rejects(
		() => service.dispatch({ type: 'task.release_gate', actor: { kind: 'agent', memberId: 'dev1' }, projectId: 'prj_gate', payload: { taskId: pred.id, reason: '继续' } }),
		{ code: 'E_UNAUTHORIZED' },
	);
	await service.dispatch({
		type: 'task.release_gate', actor: human, projectId: 'prj_gate',
		payload: { taskId: pred.id, reason: '验收环境不可用，下游先继续，缺口由验收人继续补证' },
	});
	assert.equal(service.state.tasks[pred.id].status, 'pending_acceptance');
	assert.equal(service.state.tasks[pred.id].acceptedAt, null);
	assert.equal(isTaskBlocked(service.state, service.state.tasks[successor.id]), false);
	await service.dispatch({ type: 'task.claim', actor: { kind: 'agent', memberId: 'dev2' }, projectId: 'prj_gate', payload: { taskId: successor.id } });
	assert.equal(service.state.tasks[successor.id].status, 'in_progress');

	// A revised delivery is a new decision. The old release cannot unlock a fresh successor.
	await service.dispatch({ type: 'task.request_changes', actor: human, projectId: 'prj_gate', payload: { taskId: pred.id, note: '补一项证据' } });
	assert.equal(service.state.tasks[pred.id].gateRelease, null);
	await service.dispatch({ type: 'task.submit', actor: { kind: 'agent', memberId: 'dev1' }, projectId: 'prj_gate', payload: { taskId: pred.id, summary: '已补充', evidence: ['log2'] } });
	assert.equal(service.state.tasks[pred.id].status, 'pending_acceptance');
	assert.equal(service.state.tasks[pred.id].gateRelease, null);
	const blockedAgain = applyEvent(service.state, {
		type: 'task/created', projectId: 'prj_gate', seq: 99999,
		payload: { id: 'tsk_fresh', number: 99, title: '新后继', resultDefinition: '等新版本', ownerId: 'mem_human', blockedBy: [pred.id], revision: 1 },
	});
	assert.equal(isTaskBlocked(blockedAgain, blockedAgain.tasks.tsk_fresh), true);
	assert.equal(service.state.tasks[pred.id].acceptedAt, null);
});

test('the fold replays a gate release and blocking uses the same predicate', () => {
	let state = initialState();
	state = applyEvent(state, { seq: 1, type: 'task/created', projectId: 'p', at: 1, payload: { id: 'a', number: 1, title: 'A', resultDefinition: 'x', ownerId: 'h', status: 'pending_acceptance', revision: 2, blockedBy: [] } });
	state = applyEvent(state, { seq: 2, type: 'task/created', projectId: 'p', at: 2, payload: { id: 'b', number: 2, title: 'B', resultDefinition: 'x', ownerId: 'h', status: 'pending', revision: 1, blockedBy: ['a'] } });
	assert.equal(isTaskBlocked(state, state.tasks.b), true);
	state = applyEvent(state, { seq: 3, type: 'gate/released', projectId: 'p', at: 3, actor: human, payload: { taskId: 'a', revision: 3, sourceRevision: 2, reason: '等待环境' } });
	assert.equal(state.tasks.a.status, 'pending_acceptance');
	assert.equal(state.tasks.a.gateRelease.reason, '等待环境');
	assert.equal(isTaskBlocked(state, state.tasks.b), false);
});
