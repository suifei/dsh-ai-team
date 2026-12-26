import test from 'node:test';
import assert from 'node:assert/strict';
import { activeAttemptWorkspace, memberWorkspace } from '../lib/host/workspace-target.js';

const runtime = {
	id: 'p',
	service: { state: {
		projects: { p: { workspacePath: 'C:/work/project' } },
		tasks: {
			a: { id: 'a', status: 'in_progress', gitAttempt: { memberId: 'a1', worktree: 'C:/data/attempt-a' } },
			b: { id: 'b', status: 'pending_acceptance', gitAttempt: { memberId: 'a1', worktree: 'C:/data/attempt-b' } },
			c: { id: 'c', status: 'done', gitAttempt: { memberId: 'a1', worktree: 'C:/data/attempt-c' } },
		},
	} },
};

test('the active task worktree replaces the shared project directory for its member', () => {
	assert.equal(activeAttemptWorkspace({ id: 'a1' }, runtime), 'C:/data/attempt-a');
	assert.equal(memberWorkspace({ id: 'a1' }, runtime), 'C:/data/attempt-a');
});

test('other idle members and completed attempts fall back to the project, never to a stale worktree', () => {
	const idle = { ...runtime, service: { state: { ...runtime.service.state, tasks: {
		c: runtime.service.state.tasks.c,
	} } } };
	assert.equal(activeAttemptWorkspace({ id: 'a1' }, idle), '');
	assert.equal(memberWorkspace({ id: 'a1' }, idle), 'C:/work/project');
	assert.equal(memberWorkspace({ id: 'qa' }, runtime), 'C:/work/project');
});

test('an explicit legacy member workspace remains a fallback but never overrides a live task worktree', () => {
	assert.equal(memberWorkspace({ id: 'a1', workspace: 'C:/legacy' }, runtime), 'C:/data/attempt-a');
	assert.equal(memberWorkspace({ id: 'other', workspace: 'C:/legacy' }, runtime), 'C:/legacy');
});
