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

test('定时跟进与旧决策：只写过主对话、核心未接住时不能签收；重试沿用同一条消息，入队一次', async t => {
	for (const reason of ['scheduled_followup','decision_answer']) {
		const { host, project, runtime } = await old(t), { ledger } = runtime, key=`${reason}:prj_main:one`, plan={ key, reason, memberId:'mem_lead', ...(reason==='scheduled_followup' ? {timerId:'one'} : {decisionId:'one'}) };
		await project.open(); const posted=await ledger.append({type:'stream/posted',actor:{kind:'human',memberId:'mem_human'},projectId:runtime.id,correlationId:key,payload:{kind:'human_message',authorId:'mem_human',body:'原定跟进',coreFollowup:true}});
		const say=project.say.bind(project), receipts=()=>ledger.events.filter(r=>r.type==='wake/delivered'&&r.payload.planKey===key);
		project.say=async()=> 'failed'; await host.due(runtime,plan); assert.equal(receipts().length,0);
		project.say=say; await host.due(runtime,plan); await host.due(runtime,plan); assert.equal(receipts().length,1);
		assert.deepEqual(project.view().queue.map(r=>[r.text,r.ref]),[['原定跟进',posted.id]]);
	}
});

test('人类发言刚入账本、尚未入核心队列时断电：重启按事件编号补入，已答过或已撤回的不重发', async t => {
	const { runtime, project, host } = await old(t), { ledger } = runtime; await project.open();
	const post = (body) => ledger.append({type:'stream/posted',actor:{kind:'human',memberId:'mem_human'},projectId:runtime.id,payload:{kind:'human_message',authorId:'mem_human',coreInput:'live',body}});
	const first = await post('相同的要求'); await project.rest(); assert.equal(project.view().queue.length,1);
	assert.equal(await host.withdraw(runtime,project.view().queue[0].id),true);
	ledger.onEvent=null;
	const second=await post('相同的要求'); const third=await post('保留这个顺序'); assert.notEqual(first.id,second.id);
	for(let n=0;n<2;n++) {
		await host.close(runtime.id); await host.ensure(runtime);
		const next=host.get(runtime.id); await next.rest(); assert.deepEqual(next.view().queue.map(row=>row.ref),[second.id,third.id]);
	}
});
