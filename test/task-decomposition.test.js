import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLedger } from '../lib/ledger/writer.js';
import { TeamService } from '../lib/host/service.js';
import { ProjectRuntime } from '../lib/host/project-runtime.js';
import { createTeamTool } from '../lib/host/member-tools.js';
import { canDeliverWake, describeWake, planWakes } from '../lib/host/waker.js';
import { planDispatch } from '../lib/host/pmo.js';
import { fold, TASK_DECOMPOSED_EVENT } from '../lib/ledger/fold.js';

const human = { kind: 'human', memberId: 'h1' };

async function withTeam({ autoDecompose = true } = {}, run) {
	const root = await mkdtemp(join(tmpdir(), 'ai-team-decompose-'));
	const ledger = openLedger({ dir: join(root, 'ledger'), projectId: 'prj_d', fsync: false });
	const service = new TeamService({ ledger, autoDecompose });
	try {
		await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'h1', name: 'Human', kind: 'human' } });
		for (const id of ['lead', 'coder']) await service.dispatch({ type: 'member.add', actor: human, payload: { id, name: id, kind: 'agent' } });
		await service.dispatch({ type: 'member.bind', actor: human, payload: { memberId: 'lead', sessionId: 's-lead' } });
		await service.dispatch({ type: 'member.bind', actor: human, payload: { memberId: 'coder', sessionId: 's-coder' } });
		await service.dispatch({ type: 'project.create', actor: human, payload: { workspacePath: process.cwd(), name: 'Decompose', ownerId: 'lead', pmoAuto: false } });
		const tool = createTeamTool({ getState: () => service.state, dispatch: command => service.dispatch(command) });
		const as = id => ({ agent: { id } });
		const command = (type, payload, actor = human) => service.dispatch({ type, projectId: 'prj_d', actor, payload });
		await run({ ledger, service, tool, as, command });
	} finally {
		ledger.close();
		await rm(root, { recursive: true, force: true });
	}
}

const step = (title, assigneeId, after) => ({
	title, assigneeId, resultDefinition: '验收：' + title,
	...(after === undefined ? {} : { after }),
});

test('a standalone task waits for the owner to replace it atomically with one connected workflow', async () => {
	await withTeam({}, async ({ ledger, service, tool, as, command }) => {
		const original = (await command('task.create', {
			title: '整理导出交付', resultDefinition: '交付可复核的导出结果', assigneeId: 'coder',
		})).task;
		assert.equal(original.awaitingDecomposition, true);
		assert.equal(service.bootstrap('prj_d').tasks.find(task => task.id === original.id).awaitingDecomposition, true);
		assert.equal(planDispatch(service.state.tasks[original.id], service.state, { inTurn: () => false, now: Date.now() }), null);
		const createdWake = planWakes(service.state, { event: ledger.events.at(-1) });
		assert.deepEqual(createdWake.map(wake => [wake.memberId, wake.taskId, wake.reason]), [['lead', original.id, 'task_decompose']]);
		assert.equal(canDeliverWake(service.state, createdWake[0]), true);
		assert.match(describeWake(createdWake[0], service.state), /team action=decompose/);

		const lead = args => tool.execute(args, as('s-lead'));
		const worker = args => tool.execute(args, as('s-coder'));
		assert.equal((await worker({ action: 'claim', taskId: original.id, expectedRevision: 1 })).error.code, 'E_INVALID_STATE');
		assert.equal((await lead({ action: 'claim', taskId: original.id, expectedRevision: 1 })).error.code, 'E_INVALID_STATE');
		assert.equal((await worker({ action: 'decompose', taskId: original.id, expectedRevision: 1, goals: [] })).error.code, 'E_UNAUTHORIZED');

		const before = ledger.events.length;
		const single = await lead({ action: 'decompose', taskId: original.id, expectedRevision: 1, goals: [{ title: original.title, steps: [step('实现导出', 'coder', [])] }] });
		assert.equal(single.error.code, 'E_INVALID_ARGUMENT');
		const parallel = await lead({ action: 'decompose', taskId: original.id, expectedRevision: 1, goals: [{ title: original.title, steps: [step('写实现', 'coder', []), step('写说明', 'lead', [])] }] });
		assert.equal(parallel.error.code, 'E_INVALID_ARGUMENT');
		assert.equal(ledger.events.length, before);
		assert.notEqual(service.state.tasks[original.id].tombstone, true);
		assert.equal(service.state.tasks[original.id].status, 'pending');

		const goals = [{ title: original.title, steps: [step('实现导出', 'coder', []), step('复验导出', 'lead', [1])] }];
		const result = await lead({ action: 'decompose', taskId: original.id, expectedRevision: 1, goals });
		assert.equal(result.ok, true, JSON.stringify(result));
		assert.equal(result.replacedTaskId, original.id);
		assert.equal(result.tasks.length, 2);
		assert.deepEqual(result.tasks.map(task => task.blockedBy), [[], [result.tasks[0].id]]);
		assert.equal(ledger.events.length, before + 1);
		const event = ledger.events.at(-1);
		assert.equal(event.type, TASK_DECOMPOSED_EVENT);
		assert.deepEqual(event.payload.changes.map(change => change.type), ['task/created', 'task/created', 'task/deleted']);
		assert.equal(service.state.tasks[original.id].tombstone, true);
		const data = service.bootstrap('prj_d');
		assert.deepEqual(data.tasks.map(task => task.id), result.tasks.map(task => task.id));
		assert.deepEqual(data.tasks.map(task => task.goalPath.decomposedFrom), [
			{ taskId: original.id, number: original.number, title: original.title },
			{ taskId: original.id, number: original.number, title: original.title },
		]);
		assert.deepEqual(data.goalProgress.goals[0].taskIds, result.tasks.map(task => task.id));
		assert.deepEqual(fold(ledger.events).tasks, service.state.tasks);
		assert.deepEqual(planWakes(service.state, { event }).map(wake => [wake.reason, wake.memberId, wake.taskId]), [
			['task_assigned', 'coder', result.tasks[0].id],
		]);
		assert.equal((await worker({ action: 'claim', taskId: result.tasks[0].id, expectedRevision: 1 })).ok, true);
		assert.equal((await lead({ action: 'decompose', taskId: original.id, expectedRevision: 1, goals })).error.code, 'E_NOT_FOUND');
	});
});

test('a pending standalone task created before automatic planning can be manually decomposed without rewriting other tasks', async () => {
	await withTeam({ autoDecompose: false }, async ({ ledger, service, command }) => {
		const legacy = (await command('task.create', { title: '旧独立任务', resultDefinition: '完成旧任务', assigneeId: 'coder' })).task;
		const done = (await command('task.create', { title: '历史任务', resultDefinition: '仅保留历史' })).task;
		await command('task.claim', { taskId: done.id, expectedRevision: done.revision }, { kind: 'agent', memberId: 'lead' });
		await command('task.submit', { taskId: done.id, expectedRevision: 2, summary: '已经完成', evidence: ['done.txt'] }, { kind: 'agent', memberId: 'lead' });
		await command('task.accept', { taskId: done.id, expectedRevision: 3 });
		assert.equal(legacy.awaitingDecomposition, undefined);
		assert.equal(service.state.tasks[done.id].status, 'done');
		const oldSnapshot = structuredClone(service.state.tasks[done.id]);
		const goals = [{ title: legacy.title, steps: [step('旧任务调研', 'lead', []), step('旧任务交付', 'coder', [1])] }];
		const result = await command('task.decompose', { taskId: legacy.id, expectedRevision: legacy.revision, goals });
		assert.equal(result.tasks.length, 2);
		assert.equal(service.state.tasks[legacy.id].tombstone, true);
		assert.deepEqual(service.bootstrap('prj_d').tasks.map(task => task.id), [done.id, ...result.tasks.map(task => task.id)]);
		assert.deepEqual(service.state.tasks[done.id], oldSnapshot);
		assert.equal(ledger.events.at(-1).payload.changes.length, 3);
	});
});

test('ProjectRuntime forwards the auto-decompose setting and exposes the waiting flag to the workbench', async () => {
	const root = await mkdtemp(join(tmpdir(), 'ai-team-decompose-wire-'));
	let runtime;
	try {
		runtime = await ProjectRuntime.open({ rootDir: join(root, 'ai-team'), projectId: 'prj_wire', workspacePath: root, autoDecompose: true });
		const { task } = await runtime.service.dispatch({
			type: 'task.create', actor: { kind: 'human', memberId: 'mem_human' }, projectId: 'prj_wire',
			payload: { title: '独立改进', resultDefinition: '交付改进' },
		});
		assert.equal(task.awaitingDecomposition, true);
		assert.equal(runtime.service.bootstrap('prj_wire').tasks.find(card => card.id === task.id).awaitingDecomposition, true);
		const wake = planWakes(runtime.service.state, { event: runtime.ledger.events.at(-1) })
			.find(plan => plan.reason === 'task_decompose');
		assert.equal(wake?.taskId, task.id);
		assert.equal(runtime.service.state.members[wake.memberId].kind, 'agent');
		assert.equal(canDeliverWake(runtime.service.state, wake), true);
	} finally {
		runtime?.close();
		await rm(root, { recursive: true, force: true });
	}
});
