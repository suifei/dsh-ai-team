import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLedger } from '../lib/ledger/writer.js';
import { fold } from '../lib/ledger/fold.js';
import { TeamService } from '../lib/host/service.js';
import { createTeamTool } from '../lib/host/member-tools.js';
import { planWakes } from '../lib/host/waker.js';
import { boundedRepair, needsPlanning, repairDepth } from '../lib/host/plan-preflight.js';

const request = '请修复 src/parser.ts 的空行解析错误并测试';
const repair = () => [
	{ title: '复现错误', assigneeId: 'lead', resultDefinition: '记录空行输入和实际结果' },
	{ title: '修复 src/parser.ts', assigneeId: 'dev', resultDefinition: '空行解析为空数组',
		qaRequired: true, qaChecklist: ['保留原有接口'], writeScopes: ['src/parser.ts'] },
	{ title: '独立验收', assigneeId: 'qa', resultDefinition: '运行 npm test 并核对输出' },
	{ title: '汇报结果', assigneeId: 'lead', resultDefinition: '附通过数与复验命令' },
];
const goals = steps => [{ title: '解析器修复', steps }];

async function fixture(t, body = request, { workspace = true, attachments } = {}) {
	const root = await mkdtemp(join(tmpdir(), 'plan-preflight-'));
	const projectId = 'prj_preflight';
	const ledger = openLedger({ dir: join(root, 'ledger'), projectId, fsync: false });
	t.after(async () => { await ledger.close(); await rm(root, { recursive: true, force: true }); });
	const service = new TeamService({ ledger, autoDecompose: true });
	const send = (type, payload, memberId = 'human') => service.dispatch({
		type, payload, projectId, actor: { kind: memberId === 'human' ? 'human' : 'agent', memberId },
	});
	for (const [id, role] of [['human', '用户'], ['lead', '主理人'], ['dev', '编程'], ['qa', '验收']]) {
		await send('member.add', { id, role, name: id, kind: id === 'human' ? 'human' : 'agent' });
		if (id !== 'human') await send('member.bind', { memberId: id, sessionId: 's-' + id });
	}
	const workspacePath = await mkdtemp(join(root, 'workspace-'));
	await send('project.create', { name: 'P', ownerId: 'lead', workspacePath });
	if (!workspace) await rm(workspacePath, { recursive: true });
	const { event } = await send('stream.post', { body, attachments });
	const tool = createTeamTool({ getState: () => service.state, dispatch: command => service.dispatch(command) });
	const plan = (steps, refs = [event.id]) => tool.execute({ action: 'plan', originRefs: refs, goals: goals(steps) }, { agent: { id: 's-lead' } });
	return { service, ledger, send, event, plan, tool };
}

test('本回合主对话单一修复合成一张卡，沿用执行人、范围、原始交办和独立验收', async t => {
	const { service, ledger, send, event, tool } = await fixture(t);
	await service.recordWake('lead', { ok: true, reason: 'human_message', streamSeq: event.seq, messageId: 'request' });
	const owner = { turn: 2, agent: { id: 's-lead', session: { snapshotEvents: () => [
		{ type: 'turn/start', data: { turn: 2 } },
		{ type: 'user/message', data: { id: 'request', source: { kind: 'agent-message' } } },
	] } } };
	const before = ledger.events.length;
	const result = await tool.execute({ action: 'plan', goals: goals(repair()) }, owner);
	assert.equal(result.ok, true, JSON.stringify(result));
	assert.match(result.planNote, /一张卡/);
	assert.equal(ledger.events.length, before + 1);
	assert.equal(result.tasks.length, 1);
	const task = service.state.tasks[result.tasks[0].id];
	assert.equal(task.assigneeId, 'dev');
	assert.deepEqual(task.originRefs, [event.id]);
	assert.deepEqual(task.writeScopes, ['src/parser.ts']);
	assert.deepEqual(task.blockedBy, []);
	assert.equal(task.qaRequired, true);
	assert.ok(task.qaChecklist.includes('保留原有接口'));
	for (const step of repair()) assert.ok(task.resultDefinition.includes(step.resultDefinition));
	assert.deepEqual(fold(ledger.events).tasks, service.state.tasks);
	const wakes = () => planWakes(service.state, { event: ledger.events.at(-1) }).map(w => [w.memberId, w.reason]);
	assert.deepEqual(wakes(), [['dev', 'task_assigned']]);
	await send('task.claim', { taskId: task.id, expectedRevision: 1 }, 'dev');
	await send('task.submit', { taskId: task.id, expectedRevision: 2, summary: '已修复', evidence: ['npm test'] }, 'dev');
	assert.deepEqual(wakes(), [['qa', 'review_requested']]);
});

test('生产文件及同名回归测试可合并，禁止提交发布的约束保留，其他模块或执行人不合并', async t => {
	for (const [testPath, who, count] of [['test/parser.test.ts', 'dev', 1], ['src/parser.spec.ts', 'dev', 1],
		['test/other.test.ts', 'dev', 5], ['test/parser.test.md', 'dev', 5], ['test/parser.test.ts', 'qa', 5]]) {
		const { service, plan } = await fixture(t, request + '，补充 ' + testPath + '，不要提交或发布');
		const steps = repair();
		steps.splice(2, 0, { title: '补回归测试', assigneeId: who, writeScopes: [testPath], resultDefinition: '覆盖空行，不要提交或发布' });
		const result = await plan(steps);
		assert.equal(result.tasks?.length, count, JSON.stringify(result));
		if (count === 1) {
			const card = service.state.tasks[result.tasks[0].id];
			assert.deepEqual(card.writeScopes, ['src/parser.ts', testPath]);
			assert.match(card.resultDefinition, /不要提交或发布/);
			assert.equal(card.irreversible, false);
		}
	}
	const { plan } = await fixture(t, request + '，不要提交或发布');
	const steps = repair();
	steps[1].writeScopes.push('test/parser.test.ts');
	assert.equal((await plan(steps)).tasks.length, 1);
});

test('人工计划、显式拆分、独立产物、其他写入范围和不明来源不自动合并', async t => {
	for (const scenario of ['human', 'split', 'artifact', 'scope', 'stale', 'empty', 'busy', 'other', 'irreversible']) {
		const { service, plan, send, event } = await fixture(t, scenario === 'split' ? request + '，分开建卡' : request);
		const steps = repair();
		if (scenario === 'artifact') steps[0].resultDefinition = '生成独立报告文件';
		if (scenario === 'scope') steps[0].writeScopes = ['docs/'];
		if (scenario === 'stale') await send('stream.post', { body: '改为分四步' });
		if (scenario === 'busy') service.inTurn = id => id === 's-qa';
		if (scenario === 'other') steps[1].writeScopes = ['src/other.ts'];
		if (scenario === 'irreversible') steps[1].irreversible = true;
		const result = scenario === 'human' ? await send('project.plan', { goals: goals(steps), originRefs: [event.id] })
			: await plan(steps, scenario === 'empty' ? [] : undefined);
		assert.equal(result.tasks?.length, 4, scenario + JSON.stringify(result.error));
		assert.equal(result.planNote, undefined);
	}
});

test('开工缺失明确指定的输入或项目目录时一次报清解决路径，整批不落账', async t => {
	for (const [body, workspace, missing] of [['根据本条消息的附件提取表格', true, 'attachment'], [request, false, 'workspace']]) {
		const { ledger, plan, service } = await fixture(t, body, { workspace });
		const before = ledger.events.length;
		const result = await plan(repair());
		assert.equal(result.error.code, 'E_TASK_NOT_READY');
		assert.equal(result.error.details.missing, missing);
		assert.match(result.error.message, /askHuman.*decisionType=human/);
		assert.equal(ledger.events.length, before);
		assert.deepEqual(service.state.tasks, {});
	}
});

test('实际远端变更保留人工确认与操作回执，资料准备和只读核对正常开工', async t => {
	const { ledger, plan, service } = await fixture(t, '请推送到远端');
	const push = { title: '执行 git push 并返回回执', assigneeId: 'dev', resultDefinition: '更新远端分支' };
	const before = ledger.events.length;
	const blocked = await plan([push]);
	assert.equal(blocked.error.details.requires, 'irreversible');
	assert.match(blocked.error.message, /irreversible=true.*askHuman.*回执/);
	assert.equal(ledger.events.length, before);
	const approved = await plan([{ ...push, irreversible: true }]);
	assert.match(approved.planNote, /不得自行 git push/);
	const task = service.state.tasks[approved.tasks[0].id];
	assert.equal(task.irreversible, true);
	assert.match(task.resultDefinition, /askHuman.*decisionType=human/);
	const other = await fixture(t, '不要读取本次附件，只准备材料', { workspace: false });
	const local = await other.plan(['说明 git push 命令', '演练 npm publish --dry-run', '核对远端推送回执', '不要执行 git push', '如何执行 git push'].map(title =>
		({ title, assigneeId: 'dev', resultDefinition: '列出检查过程' })));
	assert.equal(local.tasks.length, 5);
	assert.equal(local.planNote, undefined);
});

test('主对话明确修复自动直派一张原卡，重放不重复，缺少可比基线须先取证', async t => {
	const {mkdir,writeFile}=await import('node:fs/promises');
	const body='请修复 src/parser.ts 的断行问题，只改 src/parser.ts 和 test/parser.test.ts，运行测试。不要提交或发布。';
	const {event,service,ledger}=await fixture(t,body);
	const root=service.state.projects[event.projectId].workspacePath;
	for(const path of ['src/parser.ts','test/parser.test.ts']) {
		await mkdir(join(root,path.split('/')[0]));
		await writeFile(join(root,path),'// fixture');
	}
	assert.deepEqual(await Promise.all([service.routeRepair(event),service.routeRepair(event)]),[true,false]);
	const tasks=Object.values(service.state.tasks);
	assert.equal(tasks.length,1);
	assert.equal(tasks[0].assigneeId,'dev');
	assert.equal(tasks[0].qaRequired,true);
	assert.equal(tasks[0].deliveryDepth,'checked');
	assert.equal(tasks[0].deliveryBase,undefined);
	assert.match(tasks[0].resultDefinition,/不要提交或发布/);
	assert.match(tasks[0].resultDefinition,/变更前文件清单/);
	assert.deepEqual(tasks[0].originRefs,[event.id]);
	assert.deepEqual(tasks[0].writeScopes,['src/parser.ts','test/parser.test.ts']);
	const wakes=planWakes(service.state,{event:ledger.events.at(-1)});
	assert.deepEqual(wakes.map(p=>p.memberId),['dev']);
	assert.deepEqual(fold(ledger.events).tasks,service.state.tasks);
});

test('协作深度取决于风险、行为、文件规模和可复跑的验证命令', () => {
	const repair = {target:'time.js',bytes:4096,payload:{writeScopes:['time.js','time.test.js']},
		body:'修复 time.js 的显示格式，只改该文件和 time.test.js，补回归并运行 node --test time.test.js。'};
	assert.equal(boundedRepair(repair),true);
	assert.equal(repairDepth(repair,true),'focused');
	assert.equal(repairDepth(repair,false),'checked');
	assert.equal(repairDepth({...repair,bytes:8193},true),'checked');
	for (const risk of ['并发','格式解析','异步重试','协议兼容性','跨行转义']) {
		assert.equal(repairDepth({...repair,body:repair.body+risk},true),'checked',risk);
	}
	for (const change of ['node --test other.test.js','node --test','node --test time.test.js，另跑 node --test unrelated.js']) {
		assert.equal(boundedRepair({...repair,body:repair.body.replace('node --test time.test.js',change)}),false);
	}
	for (const risk of ['修复鉴权','脱敏','数据迁移','生产环境','先审批','成员各自验收','src/auth.js','lib/permission-guard.js','reset password','payment.py']) {
		assert.equal(needsPlanning(risk),true,risk);
	}
});

test('涉及权限的单文件操作保留主理人原定分工，不能在预检阶段重新合成一张卡', async t => {
	const { plan } = await fixture(t, '修复 src/parser.ts 的权限检查，补测试');
	const steps = repair();
	const result = await plan(steps);
	assert.equal(result.tasks.length,steps.length);
	assert.equal(result.planNote,undefined);
});

test('只读询问、停机、显式指定、路径越界和缺少输入时不自动直派', async t => {
	const {writeFile,symlink}=await import('node:fs/promises');
	const {service,send,event}=await fixture(t);
	const root=service.state.projects[event.projectId].workspacePath;
	await writeFile(join(root,'parse.js'),'// fixture');
	if(process.platform!=='win32') await symlink(join(root,'parse.js'),join(root,'other.js'));
	for(const body of ['修复 parse.js 并测试是否会影响性能？','修复 missing.js 并测试','修复 ../parse.js 并测试',
		'修复 parse.js 并测试，先给方案','修复 parse.js 并测试，分两步完成','修复 other.js 并测试',
		'修复 parse.js 并测试，分别交给甲和乙','修复 parse.js 身份认证并测试','修复 parse.js 的登录令牌解析并测试',
		'修复 parse.js 并测试，然后 git push','修复 parse.js 并测试，交给开发二组','修复 parse.js 和 index.js 并测试']) {
		const {event}=await send('stream.post',{body});
		assert.equal(await service.routeRepair(event),false,body);
	}
	const {event:latest}=await send('stream.post',{body:'修复 parse.js 并测试'});
	service.inTurn=id=>id==='s-qa';
	assert.equal(await service.routeRepair(latest),false);
	service.inTurn=()=>false;
	await send('project.runState',{runState:'stopped'});
	assert.equal(await service.routeRepair(latest),false);
	assert.equal(await service.routeRepair((await send('stream.post',{body:'修复 parse.js 并测试'})).event),false);
});
