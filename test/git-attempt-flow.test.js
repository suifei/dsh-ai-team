import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLedger } from '../lib/ledger/writer.js';
import { fold } from '../lib/ledger/fold.js';
import { TeamService } from '../lib/host/service.js';
import { GitModeController } from '../lib/host/git-mode.js';
import { dependenciesDone } from '../lib/domain/policy.js';
import { taskCard } from '../lib/host/views.js';

const human = { kind: 'human', memberId: 'mem_human' };

test('a Git task is prepared before claim; only its worktree session can claim, and submit freezes a commit outside the user tree', async (t) => {
	const base = mkdtempSync(join(tmpdir(), 'aiteam-git-flow-'));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const workspace = join(base, 'repo');
	const data = join(base, 'data');
	mkdirSync(workspace); mkdirSync(data);
	const git = (...args) => execFileSync('git', ['-C', workspace, ...args], { encoding: 'utf8' });
	git('init', '-q'); git('config', 'user.email', 't@example.com'); git('config', 'user.name', 'T');
	writeFileSync(join(workspace, 'a.txt'), 'base\n');
	git('add', '.'); git('commit', '-qm', 'base');
	const userHead = git('rev-parse', 'HEAD').trim();
	const ledger = openLedger({ dir: data, projectId: 'prj_git', fsync: false });
	t.after(() => ledger.close?.());
	const service = new TeamService({ ledger });
	await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'mem_human', name: 'Human', kind: 'human' } });
	for (const [id, role] of [['dev', '执行'], ['qa', '验收']]) {
		await service.dispatch({ type: 'member.add', actor: human, payload: { id, name: id, kind: 'agent', role } });
	}
	await service.dispatch({ type: 'project.create', actor: human, payload: { name: 'Git', ownerId: 'mem_human', workspacePath: workspace } });
	await service.dispatch({ type: 'project.git.update', actor: human, projectId: 'prj_git', payload: { integrationCheck: 'node -e "process.exit(0)"' } });
	// Older project snapshots had no integrationCheck. The event must patch
	// them, and a cold fold of the same ledger must produce the same value.
	assert.equal(service.state.projects.prj_git.integrationCheck, 'node -e "process.exit(0)"');
	assert.equal(fold(ledger.events).projects.prj_git.integrationCheck, 'node -e "process.exit(0)"');
	await service.dispatch({ type: 'task.create', actor: human, projectId: 'prj_git', payload: { title: '改文件', resultDefinition: '内容更新', ownerId: 'mem_human', assigneeId: 'dev' } });
	const taskId = Object.values(service.state.tasks)[0].id;
	const controller = new GitModeController({ projectId: 'prj_git', dataDir: data, workspacePath: workspace, service });
	const prepared = await controller.prepareAttempt(taskId, 'dev');
	assert.equal(prepared.attempt.memberId, 'dev');
	assert.equal(prepared.attempt.sessionId, null);
	assert.equal(readFileSync(join(workspace, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'base\n');

	const claim = (sessionId) => service.dispatch({ type: 'task.claim', actor: { kind: 'agent', memberId: 'dev' }, projectId: 'prj_git', sessionId, payload: { taskId } });
	await assert.rejects(() => claim('old-project-session'), { code: 'E_CONFLICT' });
	await service.dispatch({ type: 'member.bind', actor: human, projectId: 'prj_git', payload: { memberId: 'dev', sessionId: 'dev-worktree-session' } });
	assert.equal(service.state.tasks[taskId].gitAttempt.sessionId, 'dev-worktree-session');
	await claim('dev-worktree-session');
	assert.equal(service.state.tasks[taskId].status, 'in_progress');

	const worktree = service.state.tasks[taskId].gitAttempt.worktree;
	writeFileSync(join(worktree, 'a.txt'), 'changed in task\n');
	await service.dispatch({
		type: 'task.submit', actor: { kind: 'agent', memberId: 'dev' }, projectId: 'prj_git', sessionId: 'dev-worktree-session',
		payload: { taskId, summary: '已更新 a.txt', evidence: ['任务工作树中的修改'] },
	});
	const completed = service.state.tasks[taskId];
	assert.equal(completed.status, 'pending_acceptance');
	assert.match(completed.gitAttempt.commit, /^[0-9a-f]{40,64}$/);
	assert.equal(git('rev-parse', 'HEAD').trim(), userHead, 'the user HEAD was never moved');
	assert.equal(readFileSync(join(workspace, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'base\n', 'the user file was never edited');
	assert.equal(git('show', `${completed.gitAttempt.commit}:a.txt`).replace(/\r\n/g, '\n'), 'changed in task\n');

	await service.dispatch({ type: 'task.release_gate', actor: human, projectId: 'prj_git', payload: { taskId, reason: '验收暂时缺人，先让后继继续' } });
	assert.equal(service.state.tasks[taskId].status, 'pending_acceptance', 'release is not an acceptance');
	assert.equal(service.state.tasks[taskId].gitAttempt.state, 'queued', 'the command returns before the integration check runs');
	await service.waitForGitIntegration();
	assert.equal(service.state.tasks[taskId].gitAttempt.state, 'integrated');
	assert.equal(taskCard(service.state,service.state.tasks[taskId]).gitIntegration.commit,completed.gitAttempt.commit);
	assert.equal(readFileSync(join(controller.manager.integrationWorktree(), 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'changed in task\n');
	assert.notEqual(git('branch', '--list', completed.gitAttempt.branch).trim(), '', 'a gate-released Task keeps its branch until final acceptance');
	await service.dispatch({ type: 'task.accept', actor: human, projectId: 'prj_git', payload: { taskId, note: '已核对冻结的提交' } });
	assert.equal(service.state.tasks[taskId].status, 'done');
	await service.waitForGitIntegration();
	assert.equal(service.state.tasks[taskId].gitAttempt.state, 'integrated');
	assert.equal(readFileSync(join(controller.manager.integrationWorktree(), 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'changed in task\n');
	assert.equal(readFileSync(join(workspace, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'base\n', 'acceptance updates only the team integration tree');
	assert.equal(git('branch', '--list', completed.gitAttempt.branch).trim(), '', 'final acceptance deletes the merged task branch');
});

test('legacy/shared tasks still claim normally and no Git attempt is fabricated', async (t) => {
	const base = mkdtempSync(join(tmpdir(), 'aiteam-git-shared-'));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const workspace = join(base, 'ws'); mkdirSync(workspace);
	const ledger = openLedger({ dir: join(base, 'data'), projectId: 'prj_shared', fsync: false });
	t.after(() => ledger.close?.());
	const service = new TeamService({ ledger });
	await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'mem_human', name: 'Human', kind: 'human' } });
	await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'dev', name: 'dev', kind: 'agent', role: '执行' } });
	await service.dispatch({ type: 'project.create', actor: human, payload: { name: 'Shared', ownerId: 'mem_human', workspacePath: workspace } });
	await service.dispatch({ type: 'task.create', actor: human, projectId: 'prj_shared', payload: { title: '普通', resultDefinition: '好', ownerId: 'mem_human', assigneeId: 'dev' } });
	const taskId = Object.values(service.state.tasks)[0].id;
	await service.dispatch({ type: 'member.bind', actor: human, projectId: 'prj_shared', payload: { memberId: 'dev', sessionId: 'legacy-session' } });
	await service.dispatch({ type: 'task.claim', actor: { kind: 'agent', memberId: 'dev' }, projectId: 'prj_shared', sessionId: 'legacy-session', payload: { taskId } });
	assert.equal(service.state.tasks[taskId].status, 'in_progress');
	assert.equal(service.state.tasks[taskId].gitAttempt, undefined);
});

test('a human can preview and create a local repository baseline without committing ignored secrets', async (t) => {
	const base = mkdtempSync(join(tmpdir(), 'aiteam-git-init-'));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const workspace = join(base, 'ws'); mkdirSync(workspace);
	writeFileSync(join(workspace, 'app.js'), 'export {};\n');
	writeFileSync(join(workspace, '.gitignore'), 'secret.env\n');
	writeFileSync(join(workspace, 'secret.env'), 'TOKEN=do-not-commit\n');
	const ledger = openLedger({ dir: join(base, 'data'), projectId: 'prj_init', fsync: false });
	t.after(() => ledger.close?.());
	const service = new TeamService({ ledger });
	await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'mem_human', name: 'Human', kind: 'human' } });
	await service.dispatch({ type: 'project.create', actor: human, payload: { name: 'Init', ownerId: 'mem_human', workspacePath: workspace } });
	await assert.rejects(() => service.dispatch({ type: 'project.git.init', actor: { kind: 'agent', memberId: 'dev' }, projectId: 'prj_init', payload: {} }), { code: 'E_UNAUTHORIZED' });
	const preview = await service.dispatch({ type: 'project.git.init', actor: human, projectId: 'prj_init', payload: {} });
	assert.equal(preview.preview.count, 2);
	assert.equal(existsSync(join(workspace, '.git')), false, 'preview does not create a repository');
	await assert.rejects(() => service.dispatch({ type: 'project.git.init', actor: human, projectId: 'prj_init', payload: { token: 'stale' } }), { code: 'E_CONFLICT' });
	const made = await service.dispatch({ type: 'project.git.init', actor: human, projectId: 'prj_init', payload: { token: preview.preview.token } });
	assert.equal(made.ok, true);
	assert.match(made.head, /^[0-9a-f]{40,64}$/);
	const tracked = execFileSync('git', ['-C', workspace, 'ls-files'], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean).sort();
	assert.deepEqual(tracked, ['.gitignore', 'app.js']);
});

test('integration checking runs outside the command lock; a failed candidate leaves the Task accepted but blocks dependants', async (t) => {
	const base = mkdtempSync(join(tmpdir(), 'aiteam-git-queue-'));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const workspace = join(base, 'repo'); mkdirSync(workspace);
	const git = (...args) => execFileSync('git', ['-C', workspace, ...args], { encoding: 'utf8' });
	git('init', '-q'); git('config', 'user.email', 't@example.com'); git('config', 'user.name', 'T');
	writeFileSync(join(workspace, 'a.txt'), 'base\n'); git('add', '.'); git('commit', '-qm', 'base');
	const ledger = openLedger({ dir: join(base, 'data'), projectId: 'prj_queue', fsync: false });
	t.after(() => ledger.close?.());
	const service = new TeamService({ ledger });
	await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'mem_human', name: 'Human', kind: 'human' } });
	for (const id of ['dev', 'dev2']) await service.dispatch({ type: 'member.add', actor: human, payload: { id, name: id, kind: 'agent', role: '执行' } });
	await service.dispatch({ type: 'project.create', actor: human, payload: { name: 'Queue', ownerId: 'mem_human', workspacePath: workspace } });
	await service.dispatch({ type: 'project.git.update', actor: human, projectId: 'prj_queue', payload: { integrationCheck: 'node -e "setTimeout(()=>process.exit(3),250)"' } });
	await service.dispatch({ type: 'task.create', actor: human, projectId: 'prj_queue', payload: { title: 'slow fail', resultDefinition: 'works', ownerId: 'mem_human', assigneeId: 'dev' } });
	const first = Object.values(service.state.tasks).find(task => task.assigneeId === 'dev');
	const controller = new GitModeController({ projectId: 'prj_queue', dataDir: join(base, 'data'), workspacePath: workspace, service });
	await controller.prepareAttempt(first.id, 'dev');
	await service.dispatch({ type: 'member.bind', actor: human, projectId: 'prj_queue', payload: { memberId: 'dev', sessionId: 'dev-s' } });
	await service.dispatch({ type: 'task.claim', actor: { kind: 'agent', memberId: 'dev' }, projectId: 'prj_queue', sessionId: 'dev-s', payload: { taskId: first.id } });
	writeFileSync(join(service.state.tasks[first.id].gitAttempt.worktree, 'a.txt'), 'candidate\n');
	await service.dispatch({ type: 'task.submit', actor: { kind: 'agent', memberId: 'dev' }, projectId: 'prj_queue', sessionId: 'dev-s', payload: { taskId: first.id, summary: 'done', evidence: ['log'] } });
	await service.dispatch({ type: 'task.accept', actor: human, projectId: 'prj_queue', payload: { taskId: first.id, note: 'accepted, integration will verify' } });
	assert.equal(service.state.tasks[first.id].status, 'done');
	assert.equal(service.state.tasks[first.id].gitAttempt.state, 'queued');
	await service.dispatch({ type: 'task.create', actor: human, projectId: 'prj_queue', payload: { title: 'after integration', resultDefinition: 'next', ownerId: 'mem_human', assigneeId: 'dev2', blockedBy: [first.id] } });
	assert.equal(dependenciesDone(Object.values(service.state.tasks).find(task => task.blockedBy?.includes(first.id)), service.state.tasks), false,
		'an accepted commit cannot unlock dependants before its integration check passes');
	await service.waitForGitIntegration();
	const failed = service.state.tasks[first.id];
	assert.equal(failed.gitAttempt.state, 'integration_failed');
	assert.match(failed.gitAttempt.integrationError, /合入检查未通过/);
	assert.equal(failed.status, 'done', 'quality acceptance is retained for the record');
	assert.equal(service.state.tasks[first.id].gitAttempt.integrationCommit, null);
	assert.equal(dependenciesDone(Object.values(service.state.tasks).find(task => task.blockedBy?.includes(first.id)), service.state.tasks), false);
});
