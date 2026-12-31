/** 核心的任务在看板上是什么样子。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { projectTasks } from '../../lib/dsh/project-view.js';
import { goalProgress } from '../../lib/host/views.js';

test('任务的编号和团队说的一样：发布了用任务中心的编号，还在计划里用计划里的；先后仍照计划', () => {
	const row = (id, number, goal, status) => ({ id, number, goal, status, deps: [], title: id, detail: '', accept: '', checks: [], scope: [], owner: null, reviewer: null, approved: null, round: 0, tries: 0, best: null, stuck: null, commit: null, created: 1, claimed: null, updated: 1, closed: null, comments: [] });
	const { tasks } = projectTasks({ goals: [{ id: 'G1', text: '一' }, { id: 'G2', text: '二' }], tasks: [row('T1', 1, 'G1', 'done'), row('T2', null, 'G1', 'planned'), row('T3', 2, 'G2', 'claimed'), row('T4', null, 'G2', 'planned')] }, {}, 'pmo');
	assert.deepEqual(Object.values(tasks).map((task) => task.number), [1, 'T2', 2, 'T4']);
	const shuffled = [3, 0, 2, 1].map((at) => Object.values(tasks)[at]), { goals } = goalProgress({ tasks, members: {}, stream: [] }, { createdAt: 0 }, shuffled);
	assert.deepEqual(goals.map(({ title, taskIds, currentId }) => [title, taskIds, currentId]), [['一', ['core_T1', 'core_T2'], 'core_T2'], ['二', ['core_T3', 'core_T4'], 'core_T3']]);
});
