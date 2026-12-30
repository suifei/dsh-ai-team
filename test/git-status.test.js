import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { probeGitWorkspace } from '../lib/host/git-status.js';

function repo(t) {
	const root = mkdtempSync(join(tmpdir(), 'aiteam-git-status-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const git = (...args) => execFileSync('git', ['-C', root, ...args], { stdio: 'pipe' });
	git('init', '-q');
	git('config', 'user.email', 'test@example.com');
	git('config', 'user.name', 'Test');
	writeFileSync(join(root, 'a.txt'), 'one\n');
	git('add', '--', 'a.txt');
	git('commit', '-qm', 'base');
	return { root, git };
}

test('the background probe never takes the index lock away from the user', async (t) => {
	const { root } = repo(t), index = join(root, '.git', 'index');
	utimesSync(join(root, 'a.txt'), new Date(0), new Date(0));
	const before = readFileSync(index);
	assert.equal((await probeGitWorkspace(root)).ready, true);
	assert.ok(before.equals(readFileSync(index)), 'status refreshed the index, so it held the lock');
});

test('a clean committed repository is a usable baseline; probes do not change HEAD or status', async (t) => {
	const { root, git } = repo(t);
	const before = git('rev-parse', 'HEAD').toString().trim();
	const result = await probeGitWorkspace(root);
	assert.equal(result.ready, true);
	assert.equal(result.root, await realpath(root));
	assert.equal(result.head, before);
	assert.equal(git('rev-parse', 'HEAD').toString().trim(), before);
	assert.equal(git('status', '--porcelain').toString(), '');
});

test('a missing commit, dirty files, subdirectory and missing executable stay in shared mode with a reason', async (t) => {
	const root = mkdtempSync(join(tmpdir(), 'aiteam-git-empty-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	execFileSync('git', ['-C', root, 'init', '-q']);
	assert.equal((await probeGitWorkspace(root)).reason, 'no_commit');

	const { root: work } = repo(t);
	writeFileSync(join(work, 'a.txt'), 'changed\n');
	const dirty = await probeGitWorkspace(work);
	assert.equal(dirty.ready, false);
	assert.equal(dirty.reason, 'dirty');

	writeFileSync(join(work, 'b.txt'), 'untracked\n');
	assert.equal((await probeGitWorkspace(work)).reason, 'dirty');

	const nested = join(work, 'src');
	mkdirSync(nested);
	assert.equal((await probeGitWorkspace(nested)).reason, 'not_repository_root');

	const missing = await probeGitWorkspace(work, { git: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); } });
	assert.equal(missing.ready, false);
	assert.equal(missing.reason, 'git_missing');
});

test('an older or broken merge-tree is reported explicitly rather than assumed to work', async (t) => {
	const { root } = repo(t);
	const result = await probeGitWorkspace(root, {
		git: async (cwd, args) => {
			if (args[0] === 'merge-tree') throw Object.assign(new Error('bad option'), { stderr: 'unknown option' });
			return { stdout: execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8' }) };
		},
	});
	assert.equal(result.ready, false);
	assert.equal(result.reason, 'unsupported_git');
});
