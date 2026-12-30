import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitModeController } from '../lib/host/git-mode.js';
import { createProgressTracker } from '../lib/host/delivery-progress.js';
import { TeamService } from '../lib/host/service.js';
import { openLedger } from '../lib/ledger/writer.js';

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), 'aiteam-git-mode-ws-'));
	const dataDir = mkdtempSync(join(tmpdir(), 'aiteam-git-mode-data-'));
	t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(dataDir, { recursive: true, force: true }); });
	const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
	git(root, 'init', '-q'); git(root, 'config', 'user.email', 't@example.com'); git(root, 'config', 'user.name', 'T');
	writeFileSync(join(root, 'a.txt'), 'base\n');
	git(root, 'add', '.'); git(root, 'commit', '-qm', 'base');
	const tasks = {
		t1: { id: 't1', number: 1, title: 'one', status: 'pending', assigneeId: 'a1', revision: 1, blockedBy: [] },
	};
	const service = {
		state: { tasks, projects: { prj_x: { integrationCheck: 'true' } } },
		async prepareGitAttempt({ taskId, memberId, attempt }) {
			const task = this.state.tasks[taskId];
			if (task.gitAttempt) throw new Error('already');
			task.gitAttempt = { ...attempt, id: attempt.id, memberId, sessionId: null };
			task.assigneeId = memberId;
			return task;
		},
	};
	return { root, dataDir, git, service, controller: new GitModeController({ projectId: 'prj_x', dataDir, workspacePath: root, service }) };
}

test('clean repository with no shared work switches to Git and reserves a worktree for the chosen member', async t => {
	const { root, dataDir, service, controller, git } = fixture(t);
	const before = git(root, 'status', '--porcelain').trim();
	const ready = await controller.readiness();
	assert.equal(ready.mode, 'git');
	const result = await controller.prepareAttempt('t1', 'a1');
	assert.equal(result.attempt.memberId, 'a1');
	assert.equal(result.attempt.worktree.startsWith(dataDir), true);
	assert.equal(result.task.assigneeId, 'a1');
	assert.equal(git(root, 'status', '--porcelain').trim(), before);
	assert.equal(service.state.tasks.t1.gitAttempt.branch.startsWith('dsh-ai-team/prj_x/task-1-'), true);
	service.state.members = { a1:{ id:'a1', sessionId:'current' } };
	result.attempt.sessionId = 'old';
	assert.equal(controller.deliveryRoot('t1', 'a1', 'current'), undefined);
	result.attempt.sessionId = 'current';
	result.attempt.worktree = root;
	assert.equal(controller.deliveryRoot('t1', 'a1', 'current'), undefined, 'the shared repository cannot stand in for the allocated checkout');
});

test('no Git leaves execution in shared mode; dirty/active shared work is reported instead of half-enabling', async t => {
	const { root, dataDir, service, controller } = fixture(t);
	rmSync(join(root, '.git'), { recursive: true, force: true });
	assert.equal((await controller.readiness()).mode, 'shared');
	assert.equal(await controller.prepareAttempt('t1', 'a1'), null);
	assert.equal(service.state.tasks.t1.gitAttempt, undefined);

	const other = fixture(t);
	Object.assign(other.service.state.tasks.t1, { status: 'in_progress' });
	const switching = await other.controller.readiness();
	assert.equal(switching.mode, 'switching');
	assert.equal(switching.reason, 'waiting_active');
	assert.deepEqual(switching.waitingTaskIds, ['t1']);
});

test('two plan deliveries racing for one Task leave exactly one registered attempt and clean up the loser', async t => {
	const { service, controller, dataDir } = fixture(t);
	const [a, b] = await Promise.all([controller.prepareAttempt('t1', 'a1'), controller.prepareAttempt('t1', 'a1')]);
	assert.ok(a.attempt);
	assert.ok(b.attempt);
	assert.equal(service.state.tasks.t1.gitAttempt.id, a.attempt.id);
	assert.equal(a.attempt.id, b.attempt.id);
	const worktrees = await controller.manager.listWorktrees();
	assert.equal(worktrees.filter(row => row.branch?.includes('/task-1-')).length, 1, 'the losing allocation is removed');
	assert.equal(worktrees.some(row => row.worktree === undefined), false);
});

test('review uses a detached checkout of the submitted commit, isolated from later edits in the author worktree', async t => {
	const { service, controller, git } = fixture(t);
	const { attempt } = await controller.prepareAttempt('t1', 'a1');
	writeFileSync(join(attempt.worktree, 'a.txt'), 'submitted\n');
	const snapshot = await controller.manager.snapshotAttempt(attempt, { taskNumber: 1 });
	Object.assign(service.state.tasks.t1, {
		status: 'pending_acceptance', gitAttempt: { ...attempt, commit: snapshot.head },
	});
	const review = await controller.prepareReviewWorktree('t1', 'qa');
	const again = await controller.prepareReviewWorktree('t1', 'qa');
	assert.equal(again.path, review.path, 'the review checkout is reused for the same commit and reviewer');
	assert.notEqual(review.path, attempt.worktree);
	service.state.tasks.recovered = {status:'pending_acceptance', handoff:{delivery:{commit:snapshot.head}}};
	const returned=await controller.prepareReviewWorktree('recovered','qa');
	assert.notEqual(returned.path,review.path);
	assert.equal(git(returned.path,'rev-parse','HEAD').trim(),snapshot.head);
	assert.equal(git(review.path, 'rev-parse', 'HEAD').trim(), snapshot.head);
	assert.throws(() => git(review.path, 'symbolic-ref', '-q', 'HEAD'), 'review is detached, not on a moving branch');
	writeFileSync(join(attempt.worktree, 'a.txt'), 'changed after submission\n');
	assert.equal(readFileSync(join(review.path, 'a.txt'), 'utf8').replace(/\r\n/g, '\n'), 'submitted\n');
});

test('direct delivery recognizes only the bound author worktree and its assigned independent review checkout', async t => {
	const { root, dataDir, git } = fixture(t);
	writeFileSync(join(root, 'a.js'), 'module.exports = 1;\n');
	writeFileSync(join(root, 'a.test.js'), "require('node:assert/strict').equal(require('./a.js'), 2);\n");
	git(root, 'add', '.');
	git(root, 'commit', '-qm', 'test fixture');
	const projectId = 'prj_direct_git';
	const ledger = openLedger({ dir:dataDir, projectId, fsync:false });
	t.after(() => ledger.close());
	const service = new TeamService({ ledger, autoDecompose:true });
	const controller = new GitModeController({ projectId, dataDir, workspacePath:root, service });
	const send = (type, payload, memberId = 'h') => service.dispatch({
		type, payload, projectId, actor:{ kind:memberId === 'h' ? 'human' : 'agent', memberId },
		...(memberId === 'h' ? {} : { sessionId:'s-' + memberId }),
	});
	for (const [id, role] of [['h','用户'], ['lead','主理人'], ['dev','编程'], ['qa','验收']]) {
		await send('member.add', { id, role, name:id, kind:id === 'h' ? 'human' : 'agent' });
	}
	await send('project.create', { name:'Git', workspacePath:root, ownerId:'lead' });
	await send('project.git.update', { autoReview:true });
	const item = '保持接口';
	const { task } = await send('task.create', {
		title:'修复 a.js 的边界错误，补测试', resultDefinition:'运行 node --test', qaRequired:true, qaChecklist:[item],
	});
	assert.equal(task.codeDelivery, true);
	const taskId = task.id;
	const current = () => service.state.tasks[taskId];
	const boundRoot = member => controller.deliveryRoot(taskId, member, 's-' + member);
	const record = (memberId, cwd, text) => {
		const tracker = createProgressTracker();
		const scope = { task:current(), book:service.delivery, memberId, root:boundRoot(memberId) };
		const session = 's-' + memberId;
		let seq = 0;
		const emit = (type, data) => tracker.observe(session, { type, data, seq:++seq }, scope);
		emit('turn/start', { turn:1 });
		emit('tool/call', { name:'pwsh', callId:'c', arguments:{ command:'node --test' } });
		emit('job/settled', { owner:session, toolCall:{ callId:'c' }, kind:'pwsh', detail:'exit code: 0' });
		emit('tool/result', { meta:{ cwd }, message:{ toolCallId:'c', content:[{ type:'text', text }] } });
	};
	const env = { ...process.env };
	delete env.NODE_TEST_CONTEXT; // Run the fixture's tests in a separate test runner.
	const testOutput = cwd => execFileSync(process.execPath, ['--test'], { cwd, encoding:'utf8', env });
	const { attempt } = await controller.prepareAttempt(taskId, 'dev');
	assert.equal(boundRoot('dev'), undefined);
	await send('member.bind', { memberId:'dev', sessionId:'s-dev' });
	await send('task.claim', { taskId, expectedRevision:current().revision }, 'dev');
	assert.equal(boundRoot('dev'), realpathSync(attempt.worktree));
	assert.equal(controller.deliveryRoot(taskId, 'dev', 'old-session'), undefined);
	writeFileSync(join(attempt.worktree, 'a.js'), 'module.exports = 2;\n');
	const authorRun = testOutput(attempt.worktree);
	record('dev', root, authorRun);
	assert.throws(() => service.delivery.requireTest(current(), 's-dev'), /独立执行/);
	record('dev', attempt.worktree, authorRun);
	await send('task.submit', { taskId, expectedRevision:current().revision, summary:'完成', evidence:['测试通过'] }, 'dev');
	assert.equal(current().reviewTargetId, 'qa');
	assert.equal(boundRoot('dev'), undefined);
	await send('member.bind', { memberId:'qa', sessionId:'s-qa' });
	assert.equal(boundRoot('qa'), undefined);
	const review = await controller.prepareReviewWorktree(taskId, 'qa');
	assert.equal(boundRoot('qa'), realpathSync(review.path));
	const accept = () => send('task.accept', { taskId, expectedRevision:current().revision, checks:[{ item, passed:true }] }, 'qa');
	record('qa', attempt.worktree, authorRun);
	record('qa', root, authorRun);
	await assert.rejects(accept(), /独立执行/);
	record('qa', review.path, testOutput(review.path));
	await accept();
	await service.waitForGitIntegration();
	assert.equal(current().gitAttempt.state, 'integrated');
	assert.equal(boundRoot('qa'), undefined);
	assert.equal(readFileSync(join(root, 'a.js'), 'utf8').trim(), 'module.exports = 1;');
});
