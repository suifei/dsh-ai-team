import test from 'node:test';
import assert from 'node:assert/strict';
import { availableEngineer, directRepair, preflightPlan } from '../lib/host/plan-preflight.js';
import { canStaffTask, planDispatch, planIdleStaffing, planStaffingAdvice } from '../lib/host/pmo.js';
import { reviewAssignments, teamRoles } from '../lib/domain/policy.js';
import { fileURLToPath } from 'node:url';
import { applyEvent, initialState } from '../lib/ledger/fold.js';
import { TeamService } from '../lib/host/service.js';
import { canDeliverWake, planWakes } from '../lib/host/waker.js';

const options = { now: 60 * 60_000, inTurn: () => false };
const file = 'lib/host/pmo.js';
const member = (id, role, createdAt) => ({
	id, name: id, role, createdAt, status: 'running', kind: 'agent', sessionId: 's-' + id,
});
const card = (id, number, title, extra) => ({
	id, number, title, status: 'pending', revision: 1, ownerId: 'lead', assigneeId: null,
	updatedAt: 1, blockedBy: [], claimHistory: [], writeScopes: [], ...extra,
});
function team(...tasks) {
	return {
		projects: { p: { id: 'p', status: 'active', ownerMemberId: 'lead',
			workspacePath: fileURLToPath(new URL('../', import.meta.url)) } },
		members: {
			lead: member('lead','主理人',0), ux: member('ux','UX 设计',1), biz: member('biz','业务',2),
			dev: member('dev','编程',3), qa: member('qa','验收',4),
		},
		tasks: Object.fromEntries(tasks.map(task => [task.id,task])),
	};
}

function commands() {
	const state = { ...initialState(), ...team(), humanMemberId: 'human' };
	state.members.human = { id:'human', kind:'human', status:'idle' };
	const ledger = {
		projectId:'p', state, events:[],
		async append(draft) {
			const event = { ...draft, seq:this.events.length+1, projectId:'p' };
			this.state = applyEvent(this.state,event);
			this.events.push(event);
			return event;
		},
	};
	const service = new TeamService({ledger});
	const send = (type, payload, memberId = 'human') => service.dispatch({type, payload, projectId:'p',
		actor:{kind:memberId === 'human' ? 'human' : 'agent',memberId}});
	const create = (patch = {}, actor) => send('task.create',{title:'修复 parser.js 并测试',
		resultDefinition:'运行回归测试',qaRequired:true,qaChecklist:['核对测试'],...patch},actor);
	return {send, create, service, ledger};
}

test('无人、多人同等合适或独立 QA 忙时不能通过补派绕过直派条件，旧投递重新核对角色',async()=>{
	for (const blocked of ['none','tie','busy-qa']) {
		const {service, create, ledger} = commands();
		if (blocked === 'none') delete service.state.members.dev;
		if (blocked === 'tie') service.state.members.other = member('other','开发',5);
		service.inTurn = id => blocked === 'busy-qa' && id === 's-qa';
		const {task} = await create();
		assert.equal(task.assigneeId,null);
		const state = service.state;
		const [wake] = planWakes(state,{event:ledger.events.at(-1)});
		assert.equal(wake.memberId,'lead');
		assert.match(wake.prompt,/待分配/);
		assert.equal(planDispatch(task,state,options),null);
		assert.equal(planIdleStaffing(state,{...options,inTurn:service.inTurn}),null);
		assert.equal(canDeliverWake(state,{reason:'pmo_dispatch',taskId:task.id,memberId:'lead'}),false);
		assert.equal(canDeliverWake(state,{reason:'pmo_claim',taskId:task.id,memberId:'biz'}),false);
		state.members.qa.status = 'retired';
		assert.equal(canDeliverWake(state,{reason:'pmo_claim',taskId:task.id,memberId:'dev'}),false);
	}
	const {service,create} = commands();
	service.state.members.second = member('second','开发',5);
	service.inTurn = id => id === 's-dev';
	assert.equal((await create()).task.assigneeId,'second');
});

test('主理人派发、改派及成员自领均拦明确错岗，用户指定和复合岗位仍受尊重',async()=>{
	const {send,create,service} = commands();
	await assert.rejects(create({assigneeId:'ux'},'lead'), /需要编程岗位/);
	await assert.rejects(create({title:'独立验收',assigneeId:'dev',qaRequired:false},'lead'), /需要独立验收岗位/);
	service.inTurn = id => id === 's-dev';
	const {task} = await create();
	const change = {taskId:task.id,expectedRevision:1};
	await assert.rejects(send('task.assign',{...change,assigneeId:'biz'},'lead'), /需要编程岗位/);
	await assert.rejects(send('task.claim',change,'ux'), /需要编程岗位/);
	assert.equal(service.state.tasks[task.id].revision,1);
	await send('task.assign',{...change,assigneeId:'ux'});
	await send('task.claim',{...change,expectedRevision:2},'ux');
	assert.equal(service.state.tasks[task.id].assigneeId,'ux');
	service.state.members.combo = member('combo','设计兼前端开发',5);
	assert.equal((await create({title:'修复 layout.js 并测试',assigneeId:'combo'},'lead')).task.assigneeId,'combo');
});

test('三张错序专业卡按岗位匹配，原先按入队顺序派发会全部错配', () => {
	const tasks = [card('code',1,'修复解析器',{ writeScopes: [file] }),
		card('design',2,'交互设计'), card('market',3,'市场调研')];
	const state = team(...tasks);
	const expected = { code: 'dev', design: 'ux', market: 'biz' };
	const previous = teamRoles(state).developers.map((m,i) => ({ memberId: m.id, taskId: tasks[i].id }));
	const wrong = claims => claims.filter(c => c.memberId !== expected[c.taskId]).length;
	assert.equal(wrong(previous), 3);
	const {claims} = planIdleStaffing(state, options);
	assert.equal(claims.length, 3);
	assert.equal(wrong(claims), 0);
	assert.deepEqual(claims.map(c => c.taskId), tasks.map(t => t.id));
	assert.equal(state.tasks.code.assigneeId, null);
});

test('程序员在忙、停摆或尚未就绪时保留待办，不让其他岗位、主理人或旧队列补领', () => {
	const code = card('code',1,'修改 src/app.js 并回归');
	for (const status of ['running', 'provisioning', 'failed', 'unavailable', 'retired']) {
		const state = team(code);
		state.members.dev.status = status;
		const busy = { ...options, inTurn: id => status === 'running' && id === 's-dev' };
		assert.equal(planIdleStaffing(state,busy), null);
		assert.equal(planDispatch(code,state,busy), null);
		for (const id of ['ux','biz','qa','lead']) assert.equal(canStaffTask(state,code,id), false);
		const [advice] = planStaffingAdvice(state,busy);
		assert.deepEqual(advice.taskIds, ['code']);
		assert.match(advice.title, /编程/);
	}
	const state = team(code);
	assert.equal(canStaffTask(state,code,'dev'), true);
	state.members.dev.role = '商务';
	assert.equal(canStaffTask(state,code,'dev'), false);
});

test('待办不占错人的名额，不重复改派指定工作，通用卡给可空出的成员', () => {
	const manual = card('manual',1,'修改 src/panel.js',{ assigneeId: 'ux' });
	const state = team(manual,card('ordinary',2,'搜集资料'),card('code',3,'修改 app.js'));
	state.members.biz.createdAt = 8;
	assert.equal(planDispatch(manual,state,options), 'ux');
	assert.deepEqual(planIdleStaffing(state,options).claims, [
		{memberId:'biz',taskId:'ordinary'}, {memberId:'dev',taskId:'code'},
	]);
	state.members.dev.status = 'failed';
	assert.deepEqual(planIdleStaffing(state,options).claims, [{memberId:'biz',taskId:'ordinary'}]);
});

test('直派先排除忙碌与占用，再看专业匹配。歧义、无工程师或没有空闲 QA 时回主理人', () => {
	const state = team();
	const request = { kind:'human_message', body:'修复 lib/host/pmo.js 的空行问题并测试' };
	const direct = inTurn => directRepair(state,state.projects.p,request,inTurn)?.payload.assigneeId;
	state.members.other = member('other','前端工程师',5);
	assert.equal(direct(options.inTurn), undefined);
	assert.equal(direct(id => id === 's-other'), 'dev');
	assert.equal(availableEngineer(state,options.inTurn,'ui/view.tsx').id,'other');
	state.tasks.busy = card('busy',1,'已有任务',{assigneeId:'other',status:'in_progress'});
	assert.equal(direct(options.inTurn), 'dev');
	state.tasks.busy.status = 'pending_acceptance';
	state.tasks.busy.reviewTargetId = 'qa';
	assert.equal(direct(options.inTurn), undefined);
	delete state.tasks.busy;
	delete state.members.other;
	assert.equal(direct(id => id === 's-qa'), undefined);
	state.members.dev.duty = 'qa';
	assert.equal(direct(options.inTurn), undefined);
});

test('主理人的编程或独立验收分工不匹配时明确退回计划，不自行换人或用工程师代验', () => {
	const state = team();
	function check(title,assigneeId) {
		const commands = [{ payload: { title, assigneeId, resultDefinition: '提供证据' } }];
		return preflightPlan({state,project:state.projects.p,projectId:'p',events:[],commands});
	}
	for (const id of ['biz','ux','qa']) assert.throws(() => check('修复 src/module.js',id),
		error => error.details?.requires === 'engineering' && error.details.memberId === id);
	assert.throws(() => check('独立验收','dev'), /独立验收/);
	assert.equal(check('独立验收','qa').commands.length,1);
	assert.equal(check('只读评估修改 src/module.js 的影响','ux').commands.length,1);
	const review = card('review',1,'独立验收');
	state.tasks.review = review;
	assert.equal(planIdleStaffing(state,options),null);
	const submission = card('other',2,'修复 app.js',{assigneeId:'dev',qaRequired:true});
	assert.equal(reviewAssignments(state,id=>id==='s-qa',{submission}).size,0);
});
