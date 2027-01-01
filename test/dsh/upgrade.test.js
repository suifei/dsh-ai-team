/** 旧版本留下的是真账本。接管不得把已完成、已删除的任务重新派发，也不能把旧会话当成还在跑。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ProjectRuntime } from '../../lib/host/project-runtime.js';
import { createCoreHost } from '../../lib/dsh/host.js';
import { earlierTasks, previousBoard } from '../../lib/dsh/earlier.js';
import { after, git, put, repo } from '../../packages/core/test/kit.js';

async function old(t, { status = 'done', stopped = false, archived = false } = {}) {
	const home = mkdtempSync(join(tmpdir(), 'upgrade-')), root = repo(), id = 'prj_main'; after(t, () => rmSync(home, { recursive: true, force: true }));
	const runtime = await ProjectRuntime.open({ rootDir: home, projectId: id, workspacePath: root }), { ledger, service } = runtime;
	after(t, () => runtime.close()); const append = (type, payload) => ledger.append({ projectId: id, type, payload, actor: { kind: 'human', memberId: 'mem_human' } });
	await append('task/created', { taskId: 'old', number: 5, title: '书签导出', description: '需要 CSV', resultDefinition: '保留表头', assigneeId: 'mem_maker', status, summary: '已经导出', evidence: ['demo.csv'] });
	await append('thread/posted', { taskId: 'old', body: '双引号还要检查', seq: 1 });
	await append('task/created', { taskId: 'gone', number: 7, title: '不显示', tombstone: true });
	if (stopped) await append('project/run-state', { runState: 'stopped' }); if (archived) await append('project/archived', { archived: true });
	const host = createCoreHost({ service: () => undefined, diag: { append() {} }, home, dshHome: home, held: () => true }); after(t, () => host.closeAll());
	ledger.onEvent = (event) => host.observe(runtime, event); await host.ensure(runtime);
	return { root, service, host, runtime, append, project: host.get(id) };
}

test('旧项目已完成、暂停、归档：不写入；人类再次交办时才接管', async (t) => {
	for (const choice of [{}, { stopped: true, status: 'in_progress' }, { archived: true, status: 'pending' }]) {
		const { root, service, project, append } = await old(t, choice); assert.equal(existsSync(join(root, '.ai-team')), false); assert.equal(service.state.stream.length, 0);
		if (choice.stopped) { assert.equal(service.state.projects.prj_main.runState, 'stopped'); await append('project/run-state', { runState: 'running' }); }
		else if (!choice.archived) await append('stream/posted', { kind: 'human_message', body: '增加筛选' });
		if (!choice.archived) { await project.rest(); assert.equal(project.ready, true); assert.deepEqual(project.view().queue.map(row=>row.text), choice.stopped ? [] : ['增加筛选']); }
	}
});
test('旧项目有任务没完：不占用成员，不冒充正在做；讨论、要求、证据都可查；新计划写入后，历史仍在', async (t) => {
	const { service, runtime, project } = await old(t, { status: 'pending_acceptance' });
	assert.equal(project.ready, true); assert.equal(project.sessions().length, 0); assert.equal(project.view().waiting.length, 1);
	const item = service.state.tasks.old; assert.deepEqual([item.status, item.work.state, item.assigneeId], ['pending', 'left', null]);
	const rows = earlierTasks(runtime); assert.equal(rows.length, 1); assert.equal(rows[0].number, 5); assert.equal(rows[0].state, 'open');
	for (const word of ['需要 CSV', '保留表头', '已经导出', 'demo.csv', '双引号还要检查']) assert.ok(rows[0].text.includes(word), word);
	assert.equal(previousBoard(runtime.ledger.state.tasks, true).old.status, 'cancelled'); assert.equal(runtime.ledger.state.tasks.old.status, 'pending_acceptance');
});
test('开工前问题在主对话和收件箱中指向同一条，新的清单替代旧的，旧按钮失效', async (t) => {
	const { root, service, host, runtime, project } = await old(t); put(root, { 'draft.md': 'before' }); await project.open();
	const item = Object.values(service.state.inbox).find(row=>row.ref?.core === 'setup'); assert.ok(item); assert.deepEqual(item.ref.questions[0].options, ['提交','直接开工']);
	assert.equal(host.answer(runtime, item.id, '提交'), '提交'); put(root, { 'draft.md': 'after' }); await project.say('提交'); assert.equal(host.answer(runtime, item.id, '提交'), null);
	assert.equal(git(root,'rev-list','--count','HEAD'),'1'); await project.say('直接开工'); assert.equal(project.ready, true); assert.equal(project.view().waiting.length, 0);
});
