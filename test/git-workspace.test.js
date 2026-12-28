import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitWorkspaceManager } from '../lib/host/git-workspace.js';
import { probeGitWorkspace } from '../lib/host/git-status.js';

function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), 'aiteam-git-worktree-'));
	const dataDir = mkdtempSync(join(tmpdir(), 'aiteam-git-data-'));
	t.after(() => { rmSync(root, { recursive: true, force: true }); rmSync(dataDir, { recursive: true, force: true }); });
	const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' });
	git(root, 'init', '-q');
	git(root, 'config', 'user.email', 'test@example.com');
	git(root, 'config', 'user.name', 'Test');
	writeFileSync(join(root, 'a.txt'), 'base\nline2\nline3\nline4\nline5\n');
	git(root, 'add', '--', 'a.txt');
	git(root, 'commit', '-qm', 'base');
	return { root, dataDir, git, manager: new GitWorkspaceManager({ workspacePath: root, dataDir, projectId: 'prj_test' }) };
}

test('prepares independent worktrees from an integration branch without changing the user checkout', async t => {
	const { root, dataDir, git, manager } = fixture(t);
	const userHead = git(root, 'rev-parse', 'HEAD').trim();
	const userBranch = git(root, 'branch', '--show-current').trim();
	const a = await manager.prepareAttempt({ taskNumber: 1 });
	const b = await manager.prepareAttempt({ taskNumber: 2 });
	assert.notEqual(a.worktree, b.worktree);
	assert.equal(git(root, 'branch', '--show-current').trim(), userBranch);
	assert.equal(git(root, 'rev-parse', 'HEAD').trim(), userHead);
	assert.equal(git(a.worktree, 'branch', '--show-current').trim(), a.branch);
	assert.equal(git(b.worktree, 'branch', '--show-current').trim(), b.branch);
	assert.equal((await manager.integrationReady()).head, userHead);
	assert.match(readFileSync(join(a.worktree, 'a.txt'), 'utf8'), /^base\r?\n/);
	assert.ok(a.worktree.startsWith(dataDir));
});

test('two tasks can edit the same file; snapshots freeze only their own trees and merge without touching the user tree', async t => {
	const { root, dataDir, git, manager } = fixture(t);
	const a = await manager.prepareAttempt({ taskNumber: 1 });
	const b = await manager.prepareAttempt({ taskNumber: 2 });
	writeFileSync(join(a.worktree, 'a.txt'), 'one\nline2\nline3\nline4\nline5\n');
	writeFileSync(join(a.worktree, 'only-a.txt'), 'a\n');
	writeFileSync(join(b.worktree, 'a.txt'), 'base\nline2\nline3\nline4\ntwo\n');
	writeFileSync(join(b.worktree, 'only-b.txt'), 'b\n');
	const snapA = await manager.snapshotAttempt(a, { taskNumber: 1 });
	const snapB = await manager.snapshotAttempt(b, { taskNumber: 2 });
	assert.equal(snapA.changed, true);
	assert.equal(snapB.changed, true);
	assert.notEqual(snapA.head, snapB.head);
	assert.equal(git(root, 'status', '--porcelain').trim(), '', 'user tree remains untouched');
	assert.equal(git(a.worktree, 'status', '--porcelain').trim(), '', 'submitted snapshot is clean');
	// A clean integration worktree can merge both commits; a same-line change
	// would leave the integration branch untouched for the queue to handle.
	const integration = manager.integrationWorktree();
	git(integration, 'merge', '--no-ff', '--no-edit', snapA.head);
	git(integration, 'merge', '--no-ff', '--no-edit', snapB.head);
	assert.match(readFileSync(join(integration, 'a.txt'), 'utf8'), /^one\r?\nline2\r?\nline3\r?\nline4\r?\ntwo\r?\n$/);
	assert.equal(existsSync(join(integration, 'only-a.txt')), true);
	assert.equal(existsSync(join(integration, 'only-b.txt')), true);
	assert.equal(git(root, 'rev-parse', 'HEAD').trim(), (await probeGitWorkspace(root)).head);
});

test('cleanup only removes team-owned worktrees', async t => {
	const { dataDir, manager } = fixture(t);
	const attempt = await manager.prepareAttempt({ taskNumber: 1 });
	await manager.removeWorktree(attempt.worktree);
	assert.equal(existsSync(attempt.worktree), false);
	const review = await manager.reviewWorktree(attempt.base);
	await manager.removeWorktree(review);
	assert.equal(existsSync(review), false);
	await assert.rejects(() => manager.removeWorktree(dataDir.replace(/git\/.*$/, '')), /outside the team data directory/);
});

test('accepted commits merge serially; a conflicting commit aborts only itself and leaves integration head intact', async t => {
	const { root, git, manager } = fixture(t);
	const first = await manager.prepareAttempt({ taskNumber: 1 });
	const second = await manager.prepareAttempt({ taskNumber: 2 });
	writeFileSync(join(first.worktree, 'a.txt'), 'first\n');
	writeFileSync(join(second.worktree, 'a.txt'), 'second\n');
	const one = await manager.snapshotAttempt(first, { taskNumber: 1 });
	const two = await manager.snapshotAttempt(second, { taskNumber: 2 });
	const merged = await manager.mergeIntoIntegration(one.head, { taskNumber: 1 });
	assert.equal(merged.merged, true);
	const afterFirst = await manager.branchHead(manager.integrationBranch);
	assert.equal(merged.head, afterFirst);
	await assert.rejects(() => manager.mergeIntoIntegration(two.head, { taskNumber: 2 }), error => {
		assert.equal(error.code, 'E_MERGE_CONFLICT');
		assert.ok(error.conflicts.includes('a.txt'));
		return true;
	});
	assert.equal(await manager.branchHead(manager.integrationBranch), afterFirst, 'conflicting task did not move integration');
	assert.equal(git(manager.integrationWorktree(), 'status', '--porcelain').trim(), '', 'aborted merge left a clean integration tree');
	assert.equal(git(root, 'rev-parse', 'HEAD').trim(), (await manager.currentHead()), 'user tree still untouched');
	const already = await manager.mergeIntoIntegration(one.head, { taskNumber: 1 });
	assert.equal(already.already, true, 'replaying acceptance is idempotent');
});

test('the declared integration check runs on the merged candidate and a failure does not move the branch', async t => {
	const { git, manager } = fixture(t);
	const attempt = await manager.prepareAttempt({ taskNumber: 3 });
	writeFileSync(join(attempt.worktree, 'checked.txt'), 'candidate\n');
	const snap = await manager.snapshotAttempt(attempt, { taskNumber: 3 });
	const before = await manager.branchHead(manager.integrationBranch);
	await assert.rejects(() => manager.mergeIntoIntegration(snap.head, { taskNumber: 3, check: 'node -e "process.exit(3)"' }), error => {
		assert.equal(error.code, 'E_INTEGRATION_CHECK');
		assert.match(error.message, /合入检查未通过：检查命令退出码 3/);
		assert.doesNotMatch(error.message, /process\.exit/);
		return true;
	});
	assert.equal(await manager.branchHead(manager.integrationBranch), before);
	assert.equal(git(manager.integrationWorktree(), 'status', '--porcelain').trim(), '', 'failed merged candidate was rolled back');
	const ok = await manager.mergeIntoIntegration(snap.head, { taskNumber: 3, check: 'node -e "process.exit(0)"' });
	assert.equal(ok.merged, true);
});

test('integration failures prefer nonempty stderr, fall back to bounded stdout and never echo the command', async t => {
	const { root, manager } = fixture(t);
	const fail = command => manager.runIntegrationCheck(root, `node -e "${command};process.exitCode=1" secret-argument`);
	await assert.rejects(fail("console.error('  ');console.log('x'.repeat(1200)+'\\x1b[31mproblem here\\x1b[0m')"), error => {
		assert.equal(error.code, 'E_INTEGRATION_CHECK');
		assert.ok(error.message.endsWith('problem here'));
		assert.equal(error.message.length, '合入检查未通过：'.length + 600);
		assert.doesNotMatch(error.message, /secret-argument|\x1b/);
		return true;
	});
	await assert.rejects(fail("console.log('unrelated');console.error('failed test')"), /合入检查未通过：failed test$/);
	await assert.rejects(fail(''), /合入检查未通过：检查命令退出码 1，没有输出。$/);
});
