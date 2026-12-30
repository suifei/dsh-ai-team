import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectRepairScope } from '../lib/host/repair-scope.js';

const files = ['lib/fix.js', 'test/fix.test.js'];
function fixture(t) {
	const root = mkdtempSync(join(tmpdir(), 'aiteam-repair-scope-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
	const write = (path, content) => writeFileSync(join(root, path), content);
	git('init', '-q');
	git('config', 'user.email', 'test@example.org');
	git('config', 'user.name', 'Test');
	git('config', 'commit.gpgsign', 'false');
	mkdirSync(join(root, 'lib'));
	mkdirSync(join(root, 'test'));
	for (const path of [...files, 'private.txt']) write(path, 'base\n');
	write('.gitattributes', '*.js diff=custom\n');
	git('add', '.');
	git('commit', '-qm', 'baseline');
	const base = git('rev-parse', 'HEAD');
	const inspect = () => inspectRepairScope(root, base, files);
	return { root, git, write, base, inspect };
}

function rejected(result) {
	assert.equal(result.ok, false);
	assert.match(result.reason, /\p{Script=Han}/u);
	assert.doesNotMatch(JSON.stringify(result), /private|secret|aiteam-repair-scope|fix\.js/);
	assert.deepEqual(Object.keys(result).sort(), ['ok', 'reason']);
}

test('clean baseline and net edits are reported without refreshing the index or using external drivers', async t => {
	const { root, git, write, inspect } = fixture(t);
	assert.deepEqual(await inspect(), { ok: true, changed: [] });
	git('config', 'diff.external', 'missing-external-diff');
	git('config', 'diff.custom.textconv', 'missing-textconv');
	write(files[0], 'source\n');
	git('add', files[0]);
	write(files[1], 'test\n');
	const index = join(root, '.git', 'index');
	const before = readFileSync(index);
	const result = await inspect();
	assert.deepEqual(result.changed, files);
	assert.match(result.diff, /\+source\n/);
	assert.match(result.diff, /\+test\n/);
	assert.deepEqual(readFileSync(index), before);
	write(files[0], 'base\n');
	const undone = await inspect();
	assert.deepEqual(undone.changed, [files[1]]);
	assert.doesNotMatch(undone.diff, /source/);
});

test('rejects a subdirectory, ambiguous paths, malformed baselines and moved HEAD', async t => {
	const { root, git, base, inspect } = fixture(t);
	rejected(await inspectRepairScope(join(root, 'lib'), base, files));
	for (const paths of [[files[0]], [files[0], files[0]], [files[0], 'test/*'], ['lib/../private.txt', files[1]],
		['lib', files[1]], ['lib/fix.js', 'test/missing.js'], ['lib/fix.js', ':!private.txt']]) {
		rejected(await inspectRepairScope(root, base, paths));
	}
	for (const value of ['HEAD', base.slice(0, 8), '0'.repeat(41), '0'.repeat(64)]) {
		rejected(await inspectRepairScope(root, value, files));
	}
	git('commit', '--allow-empty', '-qm', 'advanced');
	rejected(await inspect());
});

test('rejects untracked, staged and hidden out-of-scope changes without leaking their names or contents', async t => {
	const { git, write, inspect } = fixture(t);
	write(files[0], 'source\n');
	write('test/private-new.txt', 'secret\n');
	git('config', 'status.showUntrackedFiles', 'no');
	rejected(await inspect());
	git('add', 'test/private-new.txt');
	rejected(await inspect());
	git('rm', '-q', '-f', 'test/private-new.txt');
	write('private.txt', 'secret\n');
	rejected(await inspect());
	git('add', 'private.txt');
	rejected(await inspect());
	git('restore', '--staged', 'private.txt');
	git('update-index', '--assume-unchanged', 'private.txt');
	rejected(await inspect());
});

test('rejects deletion, rename and files added after the baseline, including within the named pair', async t => {
	const { root, git, base, inspect } = fixture(t);
	renameSync(join(root, files[0]), join(root, 'lib/new.js'));
	rejected(await inspect());
	git('add', '-A');
	rejected(await inspect());
	rejected(await inspectRepairScope(root, base, ['lib/new.js', files[1]]));
	git('restore', '--staged', '--worktree', '.');
	rmSync(join(root, files[1]));
	rejected(await inspect());
});

test('rejects mode changes in the index even when the worktree mode is restored', async t => {
	const { git, inspect } = fixture(t);
	git('update-index', '--chmod=+x', files[0]);
	rejected(await inspect());
});

test('rejects executable changes and symlinks even when Git mode checks are disabled', { skip: process.platform === 'win32' }, async t => {
	const { root, git, inspect } = fixture(t);
	git('config', 'core.filemode', 'false');
	const path = join(root, files[0]);
	chmodSync(path, 0o755);
	rejected(await inspect());
	rmSync(path);
	symlinkSync('../private.txt', path);
	rejected(await inspect());
	git('add', files[0]);
	rejected(await inspect());
});

test('omits the entire combined diff over the limit while preserving the actual file list', async t => {
	const { write, inspect } = fixture(t);
	write(files[0], 'a'.repeat(3100));
	for (const length of [3100, 50_000]) {
		write(files[1], 'b'.repeat(length));
		assert.deepEqual(await inspect(), { ok: true, changed: files });
	}
});
