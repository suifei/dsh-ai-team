import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLedger } from '../lib/ledger/writer.js';
import { TeamService } from '../lib/host/service.js';
import { createTeamTool } from '../lib/host/member-tools.js';
import { GitModeController } from '../lib/host/git-mode.js';

const human = { kind: 'human', memberId: 'mem_human' };

test('the PMO can propose a local Git baseline, but creation needs the Human decision and then readiness is automatic', async (t) => {
	const base = mkdtempSync(join(tmpdir(), 'aiteam-pmo-git-'));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const workspace = join(base, 'ws'); mkdirSync(workspace);
	writeFileSync(join(workspace, 'app.js'), 'export {};\n');
	writeFileSync(join(workspace, '.gitignore'), 'secret.env\n');
	writeFileSync(join(workspace, 'secret.env'), 'TOKEN=no\n');
	const ledger = openLedger({ dir: join(base, 'data'), projectId: 'prj_pmo', fsync: false });
	t.after(() => ledger.close?.());
	const service = new TeamService({ ledger });
	await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'mem_human', name: 'Human', kind: 'human' } });
	await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'pmo', name: '主理人', kind: 'agent', role: '主理人' } });
	await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'dev', name: '执行', kind: 'agent', role: '执行' } });
	await service.dispatch({ type: 'project.create', actor: human, payload: { name: 'PMO Git', ownerId: 'pmo', workspacePath: workspace } });
	await service.dispatch({ type: 'member.bind', actor: human, projectId: 'prj_pmo', payload: { memberId: 'pmo', sessionId: 's-pmo' } });
	const tool = createTeamTool({ getState: () => service.state, dispatch: command => service.dispatch(command) });
	const exec = { agent: { id: 's-pmo' } };
	const check = 'node -e "process.exit(0)"';
	const proposed = await tool.execute({ action: 'gitBaseline', integrationCheck: check }, exec);
	assert.equal(proposed.ok, true, JSON.stringify(proposed));
	assert.deepEqual(service.bootstrap('prj_pmo').quadrants.q1.inboxIds, [proposed.item.id]);
	assert.deepEqual(await service.autoAnswerDecisions('prj_pmo'), [], 'PMO cannot authorize its own Git baseline');
	assert.equal(service.state.inbox[proposed.item.id].state, 'unread');
	assert.equal(proposed.preview.count, 2);
	assert.equal(existsSync(join(workspace, '.git')), false, 'proposal uses a temporary preview and creates no repository');
	const waiting = await tool.execute({ action: 'gitBaseline', decisionId: proposed.item.id }, exec);
	assert.equal(waiting.ok, false, 'no repository may be created before the Human decision');
	await service.dispatch({
		type: 'decision.answer', actor: human, projectId: 'prj_pmo',
		payload: { itemId: proposed.item.id, answers: [{ id: 'confirm', value: '确认创建' }] },
	});
	const made = await tool.execute({ action: 'gitBaseline', decisionId: proposed.item.id }, exec);
	assert.equal(made.ok, true, JSON.stringify(made));
	assert.equal(existsSync(join(workspace, '.git')), true);
	assert.equal(service.state.projects.prj_pmo.integrationCheck, check);
	const controller = new GitModeController({ projectId: 'prj_pmo', dataDir: join(base, 'data'), workspacePath: workspace, service });
	const ready = await controller.readiness();
	assert.equal(ready.mode, 'git', 'after the PMO-confirmed baseline the project is ready for automatic worktree execution');
	await service.dispatch({ type: 'task.create', actor: human, projectId: 'prj_pmo', payload: { title: '使用工作树', resultDefinition: '完成', ownerId: 'pmo', assigneeId: 'dev' } });
	const taskId = Object.values(service.state.tasks)[0].id;
	const prepared = await controller.prepareAttempt(taskId, 'dev');
	assert.equal(prepared.attempt.memberId, 'dev');
	assert.equal(prepared.attempt.worktree.startsWith(base), true);
});
