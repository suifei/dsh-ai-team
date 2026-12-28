import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLedger } from '../lib/ledger/writer.js';
import { fold, isBoardIdle } from '../lib/ledger/fold.js';
import { TeamService } from '../lib/host/service.js';
import { GitModeController } from '../lib/host/git-mode.js';
import { DEFAULT_INTEGRATION_CHECK, dependenciesDone, isWaitingForReviewAssignment, reviewAssignments } from '../lib/domain/policy.js';
import { taskCard } from '../lib/host/views.js';
import { planWakes } from '../lib/host/waker.js';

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
	assert.equal(service.bootstrap('prj_git').project.autoReview, true, 'legacy projects with checks retain automatic review');
	await service.dispatch({ type: 'task.create', actor: human, projectId: 'prj_git', payload: { title: '改文件', resultDefinition: '内容更新', ownerId: 'mem_human', assigneeId: 'dev' } });
	const taskId = Object.values(service.state.tasks)[0].id;
	const controller = new GitModeController({ projectId: 'prj_git', dataDir: data, workspacePath: workspace, service });
	const prepared = await controller.prepareAttempt(taskId, 'dev');
	assert.equal(prepared.attempt.memberId, 'dev');
	assert.equal(prepared.attempt.sessionId, null);
	await service.dispatch({ type:'project.git.update', actor:human, projectId:'prj_git', payload:{autoReview:false} });
	assert.equal(service.state.projects.prj_git.integrationCheck, 'node -e "process.exit(0)"');
	assert.equal(service.state.tasks[taskId].manualReview, undefined, 'switching off cannot change an existing worktree');
	assert.equal(fold(ledger.events).tasks[taskId].manualReview, undefined);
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
	assert.equal(completed.reviewTargetId, 'qa');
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

test('local Git review is opt-in without a check, remembers custom checks and pins human review until acceptance', async t => {
	const base = mkdtempSync(join(tmpdir(), 'aiteam-git-review-'));
	t.after(() => rmSync(base, { recursive: true, force: true }));
	const workspacePath = join(base, 'repo'), dataDir = join(base, 'data'), projectId = 'prj_review';
	mkdirSync(workspacePath);
	const git = (...args) => execFileSync('git', ['-C', workspacePath, ...args], { encoding:'utf8' });
	git('init','-q');
	writeFileSync(join(workspacePath,'a.txt'), 'base\n');
	git('add','.');
	git('-c','user.name=flynn','-c','user.email=test@example.invalid','commit','-qm','base');
	const ledger = openLedger({dir:dataDir, projectId, fsync:false});
	t.after(() => ledger.close?.());
	const service = new TeamService({ledger});
	const controller = new GitModeController({projectId, dataDir, workspacePath, service});
	const dispatch = (type, payload, actor=human) => service.dispatch({type, projectId, actor, payload, sessionId:'dev-session'});
	const configure = payload => dispatch('project.git.update', payload);
	const dev = {kind:'agent',memberId:'dev'}, qa = {kind:'agent',memberId:'qa'};
	await dispatch('member.add', {id:human.memberId,kind:'human',name:'Human'});
	for (const [id,role] of [['dev','执行'],['qa','验收'],['reviewer','评审']]) {
		await dispatch('member.add', {id,kind:'agent',name:id,role});
	}
	await dispatch('project.create', {name:'Review',ownerId:human.memberId,workspacePath});
	assert.equal(service.bootstrap(projectId).project.autoReview, false);
	assert.equal((await controller.readiness()).mode, 'shared');
	await assert.rejects(dispatch('project.git.update', {autoReview:true}, dev), {code:'E_UNAUTHORIZED'});
	for (const input of [{}, {autoReview:'true'}, {autoReview:true,integrationCheck:null}]) {
		await assert.rejects(configure(input), {code:'E_INVALID_ARGUMENT'});
	}
	service.collaboration = true;
	await assert.rejects(configure({autoReview:true}), {code:'E_INVALID_STATE'});
	service.collaboration = false;
	const enabled = await configure({autoReview:true});
	assert.equal(enabled.project.autoReview, true);
	assert.equal(enabled.project.integrationCheck, DEFAULT_INTEGRATION_CHECK);
	await configure({autoReview:false});
	const integrationCheck = 'git diff --cached --check && git rev-parse --verify HEAD';
	await configure({integrationCheck});
	assert.equal(service.bootstrap(projectId).projects[0].autoReview, false);
	assert.equal((await controller.readiness()).mode,'git');
	const {task:{id:taskId}} = await dispatch('task.create', {
		title:'更新文件',resultDefinition:'内容已更新',ownerId:human.memberId,assigneeId:'dev',qaRequired:true,qaChecklist:['文件内容'],
	});
	const {attempt} = await controller.prepareAttempt(taskId,'dev');
	assert.equal(service.state.tasks[taskId].manualReview, true);
	await configure({autoReview:true, integrationCheck:''});
	assert.equal(service.state.projects[projectId].integrationCheck, integrationCheck);
	await assert.rejects(configure({integrationCheck:''}),{code:'E_INVALID_STATE'});
	await dispatch('member.bind',{memberId:'dev',sessionId:'dev-session'});
	await dispatch('task.claim',{taskId},dev);
	writeFileSync(join(attempt.worktree,'a.txt'), 'changed\n');
	const submitted = await dispatch('task.submit',{taskId,summary:'文件已更新',evidence:['a.txt']},dev);
	const state = fold(ledger.events);
	assert.equal(state.projects[projectId].autoReview, true);
	assert.equal(state.tasks[taskId].manualReview, true);
	const card = service.bootstrap(projectId).tasks.find(task => task.id === taskId);
	assert.equal(card.manualReview, true);
	assert.equal(card.needsHumanQa, true);
	assert.equal(card.reviewQueued, false);
	assert.equal(card.reviewTargetId, null);
	assert.equal(isWaitingForReviewAssignment(state,state.tasks[taskId]), false);
	assert.equal(reviewAssignments(state).size, 0);
	assert.equal(planWakes(state,submitted).some(plan => plan.reason === 'review_requested'), false);
	const ownQa = {...state.tasks[taskId], assigneeId:'qa', claimHistory:['qa']};
	assert.equal(reviewAssignments(state,null,{submission:ownQa}).size, 0, 'the backup reviewer must not take manual work');
	const checks = [{item:'文件内容',passed:true}];
	for (const type of ['task.accept','task.request_changes']) {
		await assert.rejects(dispatch(type,{taskId,checks,note:'已核对'},qa),{code:'E_REVIEWER_NOT_ELIGIBLE'});
	}
	await assert.rejects(dispatch('task.release_gate',{taskId,reason:'提前放行'}),{code:'E_INVALID_STATE'});
	await assert.rejects(dispatch('task.accept',{taskId}),{code:'E_INVALID_STATE'});
	assert.equal(service.state.tasks[taskId].gitAttempt.state,'submitted');
	await dispatch('task.accept',{taskId,checks});
	await service.waitForGitIntegration();
	assert.equal(service.state.tasks[taskId].gitAttempt.state,'integrated');
	assert.equal(service.state.tasks[taskId].reviewerId,human.memberId);
	assert.equal(readFileSync(join(workspacePath,'a.txt'),'utf8').trim(),'base');

	// The next worktree follows the re-enabled switch. A real bad diff must fail even after independent QA.
	await configure({integrationCheck:''});
	assert.equal(service.state.projects[projectId].integrationCheck, DEFAULT_INTEGRATION_CHECK);
	const {task:{id:nextId}} = await dispatch('task.create', {
		title:'再次更新',resultDefinition:'提交修订',ownerId:human.memberId,assigneeId:'dev',qaRequired:true,qaChecklist:['文件内容'],
	});
	const next = await controller.prepareAttempt(nextId,'dev');
	assert.equal(next.task.manualReview, undefined);
	await dispatch('member.bind',{memberId:'dev',sessionId:'dev-session'});
	await dispatch('task.claim',{taskId:nextId},dev);
	writeFileSync(join(next.attempt.worktree,'a.txt'), 'trailing whitespace  \n');
	const review = await dispatch('task.submit',{taskId:nextId,summary:'提交新修订',evidence:['a.txt']},dev);
	assert.equal(review.task.reviewTargetId,'qa');
	assert.ok(planWakes(service.state,review).some(plan => plan.memberId === 'qa' && plan.reason === 'review_requested'));
	await assert.rejects(dispatch('task.accept',{taskId:nextId,checks},dev));
	await assert.rejects(dispatch('task.accept',{taskId:nextId},qa),{code:'E_INVALID_STATE'});
	await dispatch('task.accept',{taskId:nextId,checks},qa);
	await service.waitForGitIntegration();
	assert.equal(fold(ledger.events).tasks[nextId].gitAttempt.state,'integration_failed');
	assert.match(service.state.tasks[nextId].gitAttempt.integrationError,/合入检查未通过：a\.txt:1:/);
	assert.doesNotMatch(service.state.tasks[nextId].gitAttempt.integrationError,/\+trailing whitespace/);
	assert.equal(isBoardIdle(service.state),false);
	assert.equal(service.bootstrap(projectId).goalProgress.completed,0);
	assert.equal(service.bootstrap(projectId).goalProgress.focus,nextId);
	assert.equal(service.bootstrap(projectId).goalProgress.goals[0].blocker.kind,'integration');
	assert.equal(readFileSync(join(workspacePath,'a.txt'),'utf8').trim(),'base');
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
	assert.equal(service.bootstrap('prj_queue').goalProgress.goals[0].blocker.kind, 'integrating');
	const reopen = () => service.dispatch({ type: 'task.reopen', actor: human, projectId: 'prj_queue', payload: { taskId: first.id, reason: 'revise candidate' } });
	await assert.rejects(reopen, { code: 'E_INVALID_STATE' });
	await service.dispatch({ type: 'task.create', actor: human, projectId: 'prj_queue', payload: { title: 'after integration', resultDefinition: 'next', ownerId: 'mem_human', assigneeId: 'dev2', blockedBy: [first.id] } });
	assert.equal(dependenciesDone(Object.values(service.state.tasks).find(task => task.blockedBy?.includes(first.id)), service.state.tasks), false,
		'an accepted commit cannot unlock dependants before its integration check passes');
	await service.waitForGitIntegration();
	const failed = service.state.tasks[first.id];
	assert.equal(failed.gitAttempt.state, 'integration_failed');
	assert.match(failed.gitAttempt.integrationError, /合入检查未通过：检查命令退出码 3/);
	assert.equal(failed.status, 'done', 'quality acceptance is retained for the record');
	assert.equal(service.state.tasks[first.id].gitAttempt.integrationCommit, null);
	assert.equal(dependenciesDone(Object.values(service.state.tasks).find(task => task.blockedBy?.includes(first.id)), service.state.tasks), false);
	await reopen();
	assert.equal(service.state.tasks[first.id].status, 'in_progress');
});
