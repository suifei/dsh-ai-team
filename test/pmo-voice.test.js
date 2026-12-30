import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLedger } from '../lib/ledger/writer.js';
import { TeamService } from '../lib/host/service.js';
import { createTeamTool } from '../lib/host/member-tools.js';
import { canDeliverWake, describeWake, missedLeadRequest, planWakes } from '../lib/host/waker.js';
import { planDispatch, planIdleStaffing, planTaskNudges } from '../lib/host/pmo.js';
import { fold, isTaskBlocked } from '../lib/ledger/fold.js';

// Core model: the PMO is the team's single voice to Human in the Main stream —
// it answers chat directly, announces the tasks it opens, and reports results
// back when a wave is done. Before this, members had no way to post to the Main
// stream at all, so "在吗" was forced into a Task and finished work never came
// back to the conversation (r08: Human only saw their own message).

const human = { kind: 'human', memberId: 'h1' };

async function withTeam(run) {
	const root = await mkdtemp(join(tmpdir(), 'ai-team-voice-'));
	const ledger = openLedger({ dir: join(root, 'ledger'), projectId: 'prj_v', fsync: false });
	const service = new TeamService({ ledger });
	try {
		await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'h1', name: 'Human', kind: 'human' } });
		await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'lead', name: '墨渊', kind: 'agent' } });
		await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'coder', name: '玄策', kind: 'agent' } });
		await service.dispatch({ type: 'member.bind', actor: human, payload: { memberId: 'lead', sessionId: 's-lead' } });
		await service.dispatch({ type: 'member.bind', actor: human, payload: { memberId: 'coder', sessionId: 's-coder' } });
		await service.dispatch({ type: 'project.create', actor: human, payload: { workspacePath: process.cwd(), name: 'V', ownerId: 'lead' } });
		const tool = createTeamTool({ getState: () => service.state, dispatch: (command) => service.dispatch(command) });
		const as = (sessionId) => ({ agent: { id: sessionId } });
		await run({ service, tool, as });
	} finally {
		ledger.close();
		await rm(root, { recursive: true, force: true });
	}
}

test('only the PMO speaks in the Main stream, as a milestone that never reads as a Human instruction', async () => {
	await withTeam(async ({ service, tool, as }) => {
		const said = await tool.execute({ action: 'say', body: '在的，有什么需要？' }, as('s-lead'));
		assert.equal(said.ok, true);
		const entry = service.state.stream.at(-1);
		assert.equal(entry.authorId, 'lead');
		assert.equal(entry.kind, 'milestone');
		assert.equal(entry.body, '在的，有什么需要？');

		const denied = await tool.execute({ action: 'say', body: '我也来说两句' }, as('s-coder'));
		assert.equal(denied.ok, false);
		assert.equal(denied.error.code, 'E_UNAUTHORIZED');

		// A PMO post must not wake the PMO as if Human had spoken.
		const plans = planWakes(service.state, { event: { type: 'stream/posted', payload: entry, seq: entry.seq } }, { agentId: 'lead' });
		assert.deepEqual(plans, []);
	});
});

test('主理人不能把建卡交给另一个自己，纠偏后由同一会话提交计划并回报真实卡号', async () => {
	await withTeam(async ({ service, tool, as }) => {
		const owner = as('s-lead');
		const { event } = await service.dispatch({ type: 'stream.post', projectId: 'prj_v', actor: human,
			payload: { body: '@墨渊，直接执行建卡动作' } });
		const [wake, ...others] = planWakes(service.state, { event });
		assert.equal(wake.memberId, 'lead');
		assert.deepEqual(others, []);
		assert.match(wake.prompt, /你就是.*墨渊.*lead/);
		assert.match(wake.prompt, /点名了 墨渊（你本人）/);
		assert.doesNotMatch(wake.prompt, /也直接收到了/);
		assert.match(wake.prompt, /明确.*建卡.*本回合/);
		const roster = await tool.execute({ action: 'members' }, owner);
		assert.equal(roster.selfId, 'lead');
		assert.equal(roster.ownerMemberId, roster.selfId);
		assert.equal((await tool.execute({ action: 'members' }, as('s-coder'))).selfId, 'coder');

		for (const body of [
			'再次复核仍是 active tasks=0；Human 已授权建卡，当前无需求或成员阻塞，只有建卡动作未执行。请现在提交 team plan，不要再发口头承诺。',
			'请立即在主理人会话调用 team plan，自建并提交 1–7 任务链。',
			'墨渊，请直接建卡并回报结果。',
			'请主理人亲自调用 team action=plan。',
			'当前不是权限、需求或成员问题，而是 team plan 尚未调用。请立即执行并在主对话回报实际 taskIds。',
			'请直接说明：是让你（墨渊，项目主理人/PMO）立即执行建卡动作——调用 team plan。不是让我（agent-2）代建。',
			'Human 已明确“墨渊，直接执行建卡动作”，无需再说明或询问；请你本人现在调用 team plan，提交已批准的步骤。',
			'当前唯一未完成动作是你尚未调用 team plan。请立即实际提交，避免继续口头回复。',
		]) {
			const said = await tool.execute({ action: 'say', body, parentEventId: event.id }, owner);
			assert.equal(said.ok, false, body);
			assert.equal(said.error.code, 'E_INVALID_STATE');
			assert.match(said.error.message, /墨渊.*action=plan.*taskIds/);
		}
		assert.equal(service.state.stream.length, 1);
		assert.deepEqual(Object.keys(service.state.tasks), []);
		const plan = await tool.execute({ action: 'plan', originRefs: [event.id],
			goals: [{ title: '完成调研', steps: [{ title: '收集资料', assigneeId: 'coder', resultDefinition: '附上出处' }] }] }, owner);
		assert.equal(plan.ok, true, JSON.stringify(plan));
		const taskIds = plan.tasks.map(task => task.id);
		assert.deepEqual(Object.keys(service.state.tasks), taskIds);
		assert.deepEqual(service.state.tasks[taskIds[0]].originRefs, [event.id]);
		const reply = await tool.execute({ action: 'say', body: '我已建卡，由玄策收集资料。', taskIds, parentEventId: event.id }, owner);
		assert.equal(reply.ok, true);
		assert.deepEqual(service.state.stream.at(-1).taskIds, taskIds);
		assert.equal(service.state.stream.at(-1).parentEventId, event.id);
	});
});

test('主理人省略来源时，首次分派前就能沿本回合唯一唤醒回执回查用户交办', async () => {
	await withTeam(async ({ service, as }) => {
		const post = body => service.dispatch({ type: 'stream.post', projectId: 'prj_v', actor: human, payload: { body } });
		const previous = await post('上次的问题');
		const { event } = await post('请按附件里的抽样标准核对两组结果');
		await service.recordWake('lead', { ok: true, reason: 'human_message', streamSeq: event.seq, messageId: 'request' });
		const events = [
			{ type: 'turn/start', data: { turn: 1 } },
			{ type: 'user/message', data: { id: 'old', source: { kind: 'agent-message' } } },
			{ type: 'turn/end', data: { turn: 1 } },
			{ type: 'turn/start', data: { turn: 2 } },
			{ type: 'user/message', data: { source: { kind:'agent-instructions', form:'instructions' } } },
			{ type: 'user/message', data: { id: 'request', source: { kind: 'agent-message' } } },
			{ type: 'user/message', data: { source: { kind: 'time-context' } } },
			...Array(130).fill({ type: 'step/end', data: { turn: 2 } }),
		];
		const owner = as('s-lead');
		owner.agent.session = { seq: events.length, snapshotEvents: (from, end) => events.slice(from, end) };
		const tool = createTeamTool({
			getState: () => service.state, getEvents: () => service.ledger.events, getTurn: () => 2,
			dispatch: command => service.dispatch(command),
		});
		const steps = ['甲组', '乙组'].map(title => ({ title, assigneeId: 'coder', resultDefinition: '提交抽样结果' }));
		const plan = await tool.execute({ action: 'plan', goals: [{ title: '抽样', steps }] }, owner);
		assert.equal(plan.ok, true, JSON.stringify(plan));
		const batch = service.ledger.events.at(-1);
		assert.equal(JSON.stringify(batch).includes(event.payload.body), false);
		const replay = fold(service.ledger.events);
		for (const task of plan.tasks) {
			assert.deepEqual(replay.tasks[task.id].originRefs, [event.id]);
			const history = await tool.execute({ action: 'history', taskId: task.id }, as('s-coder'));
			assert.ok(history.events.some(row => row.source && row.id === event.id));
			assert.ok(history.events.every(row => row.id !== previous.event.id));
			const sources = await tool.execute({ action: 'history', taskId:task.id, sourceOnly:true }, as('s-coder'));
			assert.deepEqual(sources.events.map(row => row.id), [event.id]);
			assert.equal(sources.events[0].text, event.payload.body);
		}
		const [wake] = planWakes(service.state, { event:batch });
		const prompt = describeWake(wake, service.state);
		assert.match(prompt, /expectedRevision=1/);
		assert.match(prompt, /history.*sourceOnly=true/);
		assert.ok(!prompt.includes(event.payload.body));
	});
});

test('在办卡补修使用原分工，关闭卡不让发帖人误等回执，重新验收后通知正在复核的下游', async () => {
	await withTeam(async ({ service, tool, as }) => {
		const send = (type, payload) => service.dispatch({type, payload, actor:human, projectId:'prj_v'});
		const lead = args => tool.execute(args, as('s-lead'));
		const worker = args => tool.execute(args, as('s-coder'));
		const { tasks:[first, audit] } = await lead({action:'plan', goals:[{title:'交付', steps:[
			{title:'生成候选', assigneeId:'coder', resultDefinition:'提交候选和测试结果', after:[]},
			{title:'独立核对', assigneeId:'lead', resultDefinition:'只读核对候选', after:[1]},
		]}]});
		const taskId = first.id;
		const wakes = () => planWakes(service.state, {event:service.ledger.events.at(-1)});
		const deliver = async revision => {
			const { task:submitted } = await worker({ action:'submit', taskId, expectedRevision:revision, summary:'完成', evidence:['proof.txt'] });
			await send('task.accept',{taskId, expectedRevision:submitted.revision, confirmed:true});
		};
		const claim = await worker({action:'claim', taskId, expectedRevision:1});
		await deliver(claim.task.revision);
		assert.ok((await lead({action:'claim',taskId:audit.id,expectedRevision:1})).ok);
		const posted = await lead({action:'reply', taskId, baseSeq:0, body:'@玄策 请补修'});
		assert.ok(posted.ok);
		assert.deepEqual(posted.wakeTargets, []);
		assert.match(posted.hint, /不会唤醒.*askHuman.*重开/);
		assert.deepEqual(wakes(), []);
		const {task:reopened} = await send('task.reopen', {taskId, expectedRevision:service.state.tasks[taskId].revision, reason:'补检遗漏的样本'});
		const [repair] = wakes();
		assert.deepEqual([repair.memberId,repair.reason], ['coder','task_reopened']);
		assert.match(describeWake(repair,service.state), /reopenReason/);
		assert.ok(isTaskBlocked(service.state, audit.id));
		const stale = await lead({action:'submit',taskId:audit.id,expectedRevision:service.state.tasks[audit.id].revision,
			summary:'旧版复核完毕',evidence:['old.txt']});
		assert.equal(stale.error.code,'E_TASK_BLOCKED');
		await deliver(reopened.revision);
		assert.equal(canDeliverWake(service.state,repair),false);
		const [resume] = wakes();
		assert.deepEqual([resume.reason,resume.taskId,resume.memberId], ['dependency_updated',audit.id,'lead']);
		assert.ok(canDeliverWake(service.state,resume));
		assert.equal(service.state.tasks[audit.id].status,'in_progress');
		await send('task.reopen',{taskId, expectedRevision:service.state.tasks[taskId].revision, reason:'再次补检'});
		assert.equal(canDeliverWake(service.state,resume),false);
	});
});

test('纯进度只留档，人工操作等待期间不互催，人员答复或提供回执后继续', async () => {
	await withTeam(async ({ service, tool, as }) => {
		const lead = args => tool.execute(args, as('s-lead'));
		const worker = args => tool.execute(args, as('s-coder'));
		let now = Date.now();
		service.now = () => ++now;
		const { tasks:[{id:taskId}] } = await lead({action:'plan', goals:[{title:'复核', steps:[
			{title:'复核结果',assigneeId:'coder',resultDefinition:'核对实际回执',after:[]},
		]}]});
		const wakes = () => planWakes(service.state, {event:service.ledger.events.at(-1)});
		const [first] = wakes();
		assert.match(describeWake(first,service.state), /expectedRevision=1/);
		await lead({action:'reply',taskId,baseSeq:0,body:'先核对输入来源'});
		assert.doesNotMatch(describeWake(first,service.state), /expectedRevision=1/);
		const claim = await worker({action:'claim',taskId,expectedRevision:1});
		assert.equal(claim.task.resultDefinition,'核对实际回执');
		const update = body => worker({action:'reply', taskId, body, baseSeq:service.state.threads[taskId].headSeq, progressOnly:true});
		assert.deepEqual((await update('已核对第一组输入')).wakeTargets, []);
		assert.deepEqual(wakes(), []);
		assert.equal(service.state.threads[taskId].entries.at(-1).body,'已核对第一组输入');
		for (const body of ['@墨渊 请核对', '无法读取', '卡住了', '下一步怎么做？']) {
			assert.deepEqual((await update(body)).wakeTargets,['lead']);
			assert.deepEqual(wakes().map(plan=>plan.memberId),['lead']);
		}
		const ask = title => lead({action:'askHuman', taskId, title, decisionType:'human', questions:['请提供回执']});
		const {item} = await ask('等待处理');
		const nudges = () => planTaskNudges(service.state.tasks[taskId], {state:service.state,now:now+4_000_000});
		const queued = {reason:'pmo_escalate',taskId,memberId:'lead'};
		assert.deepEqual(nudges(),[]);
		assert.equal(canDeliverWake(service.state,queued),false);
		const send = (type,payload) => service.dispatch({type,payload,actor:human,projectId:'prj_v'});
		await send('inbox.ack',{itemId:item.id,disposition:'read'});
		assert.deepEqual(nudges(),[]);
		await send('decision.answer',{itemId:item.id,answers:[{id:'q1',value:'已完成，请核对'}]});
		const answer = service.ledger.events.findLast(e=>e.type==='thread/posted');
		assert.deepEqual(planWakes(service.state,{event:answer}).map(p=>p.memberId),['lead','coder']);
		assert.ok(canDeliverWake(service.state,queued));
		await ask('需要新的回执');
		assert.deepEqual(nudges(),[]);
		await send('thread.post',{taskId,baseSeq:service.state.threads[taskId].headSeq,body:'已提供新回执'});
		assert.deepEqual(wakes().map(p=>p.memberId),['lead','coder']);
		assert.ok(nudges().includes('stall'));
	});
});

test('重试只补投明确未送达的当前消息，换指令、取消、换主理人或已恢复均不补投', async () => {
	await withTeam(async ({ service }) => {
		const id = 'prj_v';
		const send = (type,payload) => service.dispatch({projectId:id,actor:human,type,payload});
		const {task} = await send('task.create',{title:'核对',resultDefinition:'完成核对',assigneeId:'coder'});
		await send('member.fail',{memberId:'lead'});
		const {event} = await send('stream.post',{body:'沿用前面的输入'});
		const check = (state=service.state,events=service.ledger.events) => missedLeadRequest(state,events,id,'lead');
		await service.recordWake('lead',{ok:false, reason:'human_message',streamSeq:event.seq,error:'E_LEAD_UNAVAILABLE'});
		assert.equal(check(),undefined);
		await send('member.retry',{memberId:'lead'});
		assert.equal(check().streamSeq,event.seq);
		assert.equal(check({...service.state, projects:{[id]:{ownerMemberId:'coder'}}}),undefined);
		const uncertain = service.ledger.events.map(e=>e.type==='wake/failed' ? {...e,payload:{...e.payload,error:'TIMEOUT'}} : e);
		assert.equal(check(service.state,uncertain),undefined);
		const before = service.ledger.events.slice();
		await send('task.cancel',{taskId:task.id,expectedRevision:task.revision});
		assert.equal(check(),undefined);
		await send('stream.post',{body:'停止处理'});
		assert.equal(check(),undefined);
		const receipt = {type:'wake/delivered',seq:before.at(-1).seq+1,at:Date.now(),projectId:id,actor:{kind:'system'},
			payload:{memberId:'lead',reason:'member_retry',sessionId:'s-lead',streamSeq:event.seq}};
		const replay = fold([...before,receipt]);
		assert.equal(replay.stream.find(row=>row.seq===event.seq).delivery,'delivered');
		assert.equal(check(replay,before),undefined);
	});
});

test('计划不推测来源，保留显式引用并排除旧回合、混合消息、过期回执和协作项目', async () => {
	const start = { type: 'turn/start', data: { turn: 2 } };
	const message = { type: 'user/message', data: { id: 'request', source: { kind: 'agent-message' } } };
	for (const scenario of [
		{ originRefs: ['explicit'] }, { originRefs: [] }, { events: [start] },
		{ events: [start, message, { type: 'turn/end' }] },
		{ events: [start, message, { type: 'user/message', data: { id: 'other', source: { kind: 'agent-message' } } }] },
		{ events: [start, message, { type: 'user/message', data: { id: 'human', source: { kind: 'user' } } }] },
		{ turn: 3 }, { messageId: 'unrelated' }, { ok: false }, { newRequest: true }, { collaboration: true },
	]) await withTeam(async ({ service, tool, as }) => {
		const post = body => service.dispatch({ type: 'stream.post', projectId: 'prj_v', actor: human, payload: { body } });
		const { event } = await post('检查结果');
		await service.recordWake('lead', { ok: scenario.ok ?? true, reason: 'human_message',
			streamSeq: event.seq, messageId: scenario.messageId ?? 'request' });
		if (scenario.newRequest) await post('另有安排');
		service.collaboration = scenario.collaboration;
		const owner = as('s-lead');
		owner.turn = scenario.turn ?? 2;
		owner.agent.session = { snapshotEvents: () => scenario.events ?? [start, message] };
		const steps = [{ title: '检查', assigneeId: 'coder', resultDefinition: '有结论' }];
		const plan = await tool.execute({ action: 'plan', goals: [{ title: '测试', steps }], originRefs: scenario.originRefs }, owner);
		assert.equal(plan.ok, true, JSON.stringify(plan));
		assert.deepEqual(service.state.tasks[plan.tasks[0].id].originRefs, scenario.originRefs ?? [], JSON.stringify(scenario));
	});
});

test('排队期间更换主理人后，旧的主理人指令和普通成员提示都不能按原身份投递', async () => {
	await withTeam(async ({ service, tool, as }) => {
		const command = (type, payload) => service.dispatch({ type, payload, projectId: 'prj_v', actor: human });
		const first = await command('stream.post', { body: '@玄策 请调研' });
		const wakes = planWakes(service.state, first);
		assert.equal(wakes.length, 2);
		await command('project.owner.update', { ownerMemberId: 'coder' });
		for (const wake of wakes) assert.equal(canDeliverWake(service.state, wake), false);
		const second = await command('stream.post', { body: '直接建卡' });
		assert.match(planWakes(service.state, second)[0].prompt, /你就是.*玄策.*coder/);
		const roster = await tool.execute({ action: 'members' }, as('s-coder'));
		assert.equal(roster.ownerMemberId, 'coder');
	});
});

test('催办只拦主理人向自己派单，保留人工原话、点名回复、引用、进度说明和提问', async () => {
	await withTeam(async ({ service, tool, as }) => {
		const body = '请你本人现在调用 team plan，提交已批准的步骤。';
		const post = (actor, body) => service.dispatch({ type: 'stream.post', projectId: 'prj_v', actor, payload: { body } });
		await post(human, '@玄策 ' + body);
		assert.equal((await tool.execute({ action: 'say', body }, as('s-coder'))).ok, true);
		// 原生 send_message 经宿主转发时没有 team 工具的 sessionId。
		await assert.rejects(post({ kind: 'agent', memberId: 'lead' }, body), { code: 'E_INVALID_STATE' });
		const notify = await tool.execute({ action: 'notify', id: 'owner-post', body }, as('s-lead'));
		assert.equal(notify.error.code, 'E_INVALID_STATE');
		assert.equal(service.state.outbox?.['owner-post'], undefined);
		for (const text of [
			'建卡由我负责，您不用操作。', '你问的是谁调用 team plan？是我。', '你不用建卡，我已调用 team plan。',
			'由我（墨渊，项目主理人/PMO）执行建卡，用户不用操作。',
			'刚才说的“请你本人现在调用 team plan”有误。', '请确认是否允许我调用 team action=plan。',
			'team plan 尚未调用。请立即提交附件，我再整理计划。', '引用原话\n  > 请立即调用 team plan',
			'请立即执行验收并回报结果。', '未获授权，我暂不建卡。', '收到，我会沿用原卡。',
		]) assert.equal((await tool.execute({ action: 'say', body: text }, as('s-lead'))).ok, true, text);
		assert.deepEqual(Object.keys(service.state.tasks), []);
	});
});

test('执行清单期间允许重取原交办回执，追加指令不清空清单，收尾后再发送可开新清单', async () => {
	await withTeam(async ({service}) => {
		const command = (type, payload, correlationId) => service.dispatch({type, projectId:'prj_v', actor:human, payload, correlationId});
		const dispatch = key => command('stream.post', {body:'新任务：核验订单'}, key);
		const sent = await dispatch('quick-first');
		const plan = await command('project.plan', {goals:[{title:'订单',steps:[{title:'复核',assigneeId:'coder',resultDefinition:'完成核对'}]}]});
		assert.equal(service.bootstrap('prj_v').planOptions.active, true);
		assert.deepEqual(await dispatch('quick-first'), sent);
		const second=await dispatch('quick-second');
		assert.equal(second.event.payload.adjustPlan,true);
		assert.deepEqual(await dispatch('quick-second'),second);
		assert.equal(service.state.stream.length, 2);
		await command('stream.post', {body:'请补充中文样例'});
		assert.equal(service.state.goalPlanLocked, true);
		const [task] = plan.tasks;
		await command('task.cancel', {taskId:task.id, expectedRevision:task.revision, note:'本轮已结束'});
		assert.equal(service.bootstrap('prj_v').planOptions.active, false);
		await dispatch('quick-third');
		assert.equal(service.state.goalPlanLocked, false);
	});
});

test('加入待办整组排到清单后面，不能改原单，旧清单取消或正好结束时仍能开工',async()=>{
	for (const race of [false,true]) await withTeam(async({service,tool,as})=>{
		const send=(type,payload,correlationId)=>service.dispatch({type,projectId:'prj_v',actor:human,payload,correlationId});
		const step=(title,assigneeId)=>({title,assigneeId,resultDefinition:title});
		const {tasks:[base]}=await send('project.plan',{goals:[{title:'原单',steps:[step('设计','coder')]}]});
		const {event}=await send('stream.post',{body:'再核验',afterPlan:true},'quick-later');
		const args={action:'adjust',sourceSeq:event.seq,reason:'延后',goals:[{title:'验算',steps:[step('核对','lead'),step('汇报','coder')]}]};
		const cancel=()=>send('task.cancel',{taskId:base.id,expectedRevision:base.revision,note:'本轮结束'});
		if(race) await cancel();
		assert.equal((await tool.execute({...args,parallel:[{},{}]},as('s-lead'))).ok,false);
		const result=await tool.execute(args,as('s-lead'));
		assert.equal(result.ok,true,JSON.stringify(result));
		const [,a,b]=Object.values(service.state.tasks);
		assert.deepEqual(a.blockedBy,race?[]:[base.id]);
		assert.deepEqual(b.blockedBy,[a.id]);
		assert.equal(b.goalPath.firstNumber,a.number);
		assert.equal(a.goalPath.afterPlan,true);
		assert.deepEqual(a.originRefs,[event.id]);
		assert.equal(isTaskBlocked(service.state,a),!race);
		if(!race) await cancel();
		assert.equal(isTaskBlocked(service.state,a),false);
		assert.equal(isTaskBlocked(service.state,b),true);
	});
});

test('关闭 PMO 后，取消或删除最后一项前置只唤醒已约定的待办',async()=>{
	for (const action of ['task.cancel','task.delete']) await withTeam(async({service,tool,as})=>{
		const send=(type,payload,correlationId)=>service.dispatch({type,projectId:'prj_v',actor:human,payload,correlationId});
		await send('project.pmo.update',{pmoAuto:false});
		const step=(title,assigneeId)=>({title,assigneeId,resultDefinition:title});
		const {tasks:[first,last]}=await send('project.plan',{goals:[{title:'原单',steps:[step('设计','coder'),step('交付','lead')]}]});
		const {event}=await send('stream.post',{body:'排到清单后',afterPlan:true},'quick-queue');
		const result=await tool.execute({action:'adjust',sourceSeq:event.seq,reason:'延后',
			goals:[{title:'验算',steps:[step('核对','lead'),step('汇报','coder')]}]},as('s-lead'));
		assert.equal(result.ok,true,JSON.stringify(result));
		const queued=Object.values(service.state.tasks).find(t=>t.goalPath.afterPlan);
		const remove=task=>send(action,{taskId:task.id,expectedRevision:task.revision,reason:'结束原单'});
		const partial=await remove(first);
		assert.deepEqual(planWakes(service.state,partial),[]);
		const finished=await remove(last);
		assert.deepEqual(planWakes(service.state,finished).map(p=>[p.memberId,p.taskId,p.reason]),[['lead',queued.id,'task_assigned']]);
		await send('project.pmo.update',{pmoAuto:true});
		assert.deepEqual(planWakes(service.state,finished),[], '自动模式由 PMO 派发，避免重复');
	});
});

test('旧清单可补充缺少的写范围，不能缩小已有范围来绕过冲突',async()=>{
	await withTeam(async({service,tool,as})=>{
		const send=(type,payload,correlationId)=>service.dispatch({type,projectId:'prj_v',actor:human,payload,correlationId});
		const {tasks:[a,b]}=await send('project.plan',{goals:[{title:'分工',steps:[
			{title:'页面',resultDefinition:'样式',assigneeId:'lead',writeScopes:['ui']},
			{title:'接口',resultDefinition:'数据',assigneeId:'coder'}]}]});
		const {event}=await send('stream.post',{body:'并行'},'quick-scope');
		const edit=(first,second)=>tool.execute({action:'adjust',reason:'目录互斥',sourceSeq:event.seq,parallel:[
			{taskId:a.id,expectedRevision:a.revision,writeScopes:[first]},
			{taskId:b.id,expectedRevision:b.revision,writeScopes:[second]}]},as('s-lead'));
		assert.equal((await edit('ui/a','ui/b')).ok,false);
		assert.equal((await edit('ui','../api')).ok,false);
		assert.equal((await edit('ui','api')).ok,true);
		assert.deepEqual(service.state.tasks[b.id].writeScopes,['api']);
		assert.equal(isTaskBlocked(service.state,b.id),false);
	});
});

test('并行时阻止范围重叠、跨越中间依赖、重复执行人和验收门禁，失败不追加新目标',async()=>{
	for(const kind of ['overlap','skip','member','gate','empty','irreversible']){
		await withTeam(async({service,tool,as})=>{
			const step=(title,assigneeId,scope)=>({title,assigneeId,resultDefinition:title,writeScopes:scope?[scope]:[]});
			const args={projectId:'prj_v',actor:human};
			const plan=await service.dispatch({...args,type:'project.plan',payload:{goals:[{title:'新版本',steps:[
				{...step('基础','lead','src'),irreversible:kind==='irreversible',qaChecklist:kind==='gate'?['GATE']:[]},
				...(kind==='skip'?[step('依赖','lead','link')]:[]),
				step('界面',kind==='member'?'lead':'coder',kind==='empty'?null:kind==='overlap'?'src/ui':'ui')]}]}});
			const {event}=await service.dispatch({...args,type:'stream.post',payload:{body:'并行并补文档'},correlationId:'quick-test'});
			const result=await tool.execute({action:'adjust',sourceSeq:event.seq,reason:'测试',
				parallel:[plan.tasks[0],plan.tasks.at(-1)].map(t=>({taskId:t.id,expectedRevision:t.revision})),
				goals:[{title:'补文档',steps:[step('手册','lead','docs')]}]},as('s-lead'));
			assert.equal(result.ok,false,kind);
			assert.equal(Object.keys(service.state.tasks).length,plan.tasks.length);
			assert.equal(service.state.tasks[plan.tasks.at(-1).id].revision,plan.tasks.at(-1).revision);
		});
	}
});

test('调整原单保留前置与汇合，追加目标只落账一次，禁止过期或越权的调整', async () => {
	await withTeam(async ({service,tool,as})=>{
		const post=(type,payload,correlationId)=>service.dispatch({type,projectId:'prj_v',actor:human,payload,correlationId});
		const step=(title,assigneeId,scope)=>({title,assigneeId,resultDefinition:title,writeScopes:[scope]});
		const {tasks:[first,a,b,last]}=await post('project.plan',{goals:[{title:'导出',steps:[
			step('准备','lead','base'),step('界面','lead','ui'),step('数据','coder','core'),step('合验','lead','test')]}]});
		const {event}=await post('stream.post',{body:'并行并补文档'},'quick-add');
		const parallel=[a,b].map(t=>({taskId:t.id,expectedRevision:t.revision}));
		const args={action:'adjust',sourceSeq:event.seq,reason:'独立目录',parallel,goals:[{title:'补充',steps:[step('手册','coder','docs')]}]};
		assert.equal((await tool.execute(args,as('s-coder'))).ok,false);
		assert.equal((await tool.execute({...args,parallel:[parallel[0],{...parallel[1],expectedRevision:933}]},as('s-lead'))).ok,false);
		const result=await tool.execute(args,as('s-lead'));
		assert.equal(result.ok,true,JSON.stringify(result));
		assert.deepEqual(service.state.tasks[b.id].blockedBy,[first.id]);
		assert.deepEqual(new Set(service.state.tasks[last.id].blockedBy),new Set([a.id,b.id]));
		assert.equal((await tool.execute(args,as('s-lead'))).ok,false);
		assert.equal(Object.keys(service.state.tasks).length,5);
	});
});

test('开工整批列目标，验收前不越过焦点，返工与重放按原卡保留进度', async () => {
	await withTeam(async ({ service, tool, as }) => {
		const projectId = 'prj_v';
		const command = (type, payload) => service.dispatch({ type, projectId, actor: human, payload });
		const lead = args => tool.execute(args, as('s-lead'));
		const worker = args => tool.execute(args, as('s-coder'));
		const step = title => ({ title, assigneeId: 'coder', resultDefinition: '可核实的' + title });
		const plan = { action: 'plan', goals: [
			{ title: '抽样', steps: [step('列出处'), step('核数量')] },
			{ title: '复核', steps: [step('交报告')] },
		] };
		await command('project.pmo.update', { pmoAuto: false });
		await command('stream.post', { body: '先抽样再复核' });
		assert.equal((await lead({ action: 'create', ...step('绕过计划') })).error.code, 'E_INVALID_STATE');
		assert.equal((await worker(plan)).error.code, 'E_UNAUTHORIZED');
		const bad = structuredClone(plan);
		bad.goals[1].steps[0].assigneeId = 'missing';
		assert.equal((await lead(bad)).error.code, 'E_INVALID_ARGUMENT');
		assert.deepEqual(service.state.tasks, {});
		const before = service.ledger.events.length;
		const [result, retry] = await Promise.all([lead(plan), lead(plan)]);
		assert.equal(result.ok, true, JSON.stringify(result));
		assert.equal(retry.error.code, 'E_CONFLICT');
		assert.equal(service.ledger.events.length, before + 1);
		const [one, two, three] = result.tasks;
		assert.deepEqual(result.tasks.map(task => task.blockedBy), [[], [one.id], [two.id]]);
		const wakes = planWakes(service.state, { event: service.ledger.events.at(-1) });
		assert.ok(wakes.length && wakes.every(wake => wake.taskId === one.id));
		const progress = () => service.bootstrap(projectId).goalProgress;
		assert.equal(progress().focus, one.id);
		const pmoAdvice = { text: '核对原始样本。', why: '清单缺少出处。', revision: 1, basedOn: service.state.lastSeq };
		await service.recordWake('coder', { ok: false, taskId: one.id, reason: 'task_assigned', pmoAdvice });
		assert.equal(progress().goals[0].advice, undefined);
		await service.recordWake('coder', { ok: true, taskId: one.id, reason: 'task_assigned', pmoAdvice });
		assert.equal(fold(service.ledger.events).pmoAdvice.text, pmoAdvice.text);
		assert.equal(progress().goals[0].advice.why, pmoAdvice.why);
		assert.equal(progress().goals[1].blocker.detail, 2);
		assert.equal((await lead({ action: 'create', ...step('旁支') })).error.code, 'E_TASK_BLOCKED');
		assert.equal((await worker({ action: 'claim', taskId: two.id, expectedRevision: 1 })).error.code, 'E_TASK_BLOCKED');
		const idleTeam = { ...service.state, members: { ...service.state.members, spare: { id: 'spare', kind: 'agent', role: '开发' } } };
		assert.equal(planIdleStaffing(idleTeam, { now: Date.now(), inTurn: () => false }), null);
		for (const task of [one, two, three]) {
			const taskId = task.id;
			const claimed = await worker({ action: 'claim', taskId, expectedRevision: 1 });
			if (task === one) assert.equal(progress().goals[0].advice.text, pmoAdvice.text);
			const submit = expectedRevision => worker({ action: 'submit', taskId, expectedRevision, summary: '完成', evidence: ['proof.txt'] });
			let submitted = await submit(claimed.task.revision);
			assert.equal(progress().focus, taskId);
			if (task === one) {
				const changes = await command('task.request_changes', { taskId, expectedRevision: submitted.task.revision, note: '缺第一条出处' });
				assert.equal(progress().goals[0].blocker.detail, '缺第一条出处');
				assert.equal(progress().goals[0].advice, undefined);
				submitted = await submit(changes.task.revision);
			}
			await command('task.accept', { taskId, expectedRevision: submitted.task.revision });
			const event = { type: 'task/accepted', payload: { taskId }, seq: service.state.lastSeq };
			const next = planWakes(service.state, { event }).filter(wake => wake.reason === 'task_assigned');
			assert.deepEqual(next.map(wake => wake.taskId), progress().focus ? [progress().focus] : []);
			if (task === two) assert.equal(progress().completed, 1);
		}
		assert.equal(progress().focus, null);
		assert.equal(progress().completed, 2);
		assert.deepEqual(fold(service.ledger.events).tasks, service.state.tasks);
		assert.equal(fold(service.ledger.events).goalPlanLocked, true);
		await command('project.pmo.update', { pmoAuto: true });
		const event = { type: 'task/accepted', payload: { taskId: three.id }, seq: service.state.lastSeq };
		const report = planWakes(service.state, { event }).find(wake => wake.reason === 'wave_done');
		assert.match(report.prompt, /逐项汇报.*不要续开/);
		assert.equal((await service.pmoGate(projectId)).admitted, false);
		assert.equal((await lead(plan)).error.code, 'E_TASK_BLOCKED');
		assert.equal((await lead({ action: 'create', ...step('自发续开') })).error.code, 'E_TASK_BLOCKED');
		await command('stream.post', { body: '再抽一组' });
		assert.equal((await lead({ action: 'create', ...step('跳过第二轮清单') })).error.code, 'E_INVALID_STATE');
		assert.equal((await lead(plan)).ok, true);
		assert.equal(progress().goals.length, 4);
	});
});

test('主理人编排前发现唯一 QA 兼做执行，可改派执行人后保留原验收清单和依赖', async () => {
	await withTeam(async ({service, tool, as}) => {
		const send = (type, payload) => service.dispatch({type, projectId:'prj_v', actor:human, payload});
		await send('member.add', {id:'qa', name:'验收员', kind:'agent', duty:'qa'});
		await send('member.add', {id:'worker', name:'执行员', kind:'agent', duty:'executor'});
		const steps = [
			{title:'整理样例', assigneeId:'coder', resultDefinition:'交付样例', after:[]},
			{title:'独立复跑', assigneeId:'qa', resultDefinition:'交付复跑证据', after:[1], qaRequired:true, qaChecklist:['原门禁通过']},
			{title:'更新清单', assigneeId:'worker', resultDefinition:'链接复跑证据', after:[2]},
			{title:'确认发布', assigneeId:'qa', resultDefinition:'由用户查看证据并确认发布', after:[3], irreversible:true, qaRequired:true, qaChecklist:['核对交付证据']},
		];
		const plan = () => tool.execute({action:'plan', goals:[{title:'交付', steps}]}, as('s-lead'));
		const before = service.state.lastSeq;
		const rejected = await plan();
		assert.equal(rejected.error?.code, 'E_REVIEWER_NOT_ELIGIBLE', JSON.stringify(rejected));
		assert.deepEqual(rejected.error.details.reviewConflicts, [{step:2, title:'独立复跑', assigneeId:'qa'}]);
		assert.equal(service.state.lastSeq, before);
		assert.deepEqual(service.state.tasks, {});

		steps[1].assigneeId = 'worker';
		const planned = await plan();
		assert.equal(planned.ok, true, JSON.stringify(planned));
		const [, rerun, next] = planned.tasks;
		assert.equal(service.state.tasks[rerun.id].qaRequired, true);
		assert.deepEqual(service.state.tasks[rerun.id].qaChecklist, ['原门禁通过']);
		assert.ok(next.blockedBy.includes(rerun.id));
	});
});

test('配置了评审员可补位时，主理人直接编排 QA 复跑与验收依赖', async () => {
	await withTeam(async ({service, tool, as}) => {
		const send = (type, payload) => service.dispatch({type, projectId:'prj_v', actor:human, payload});
		await send('member.add', {id:'qa', name:'验收员', kind:'agent', duty:'qa'});
		await send('member.add', {id:'reviewer', name:'评审员', kind:'agent', role:'评审'});
		const result = await tool.execute({action:'plan', goals:[{title:'复验并交付', steps:[
			{title:'复跑', assigneeId:'qa',resultDefinition:'提交复跑证据',after:[],qaRequired:true,qaChecklist:['原门禁通过']},
			{title:'记录发布说明',assigneeId:'coder',resultDefinition:'引用复跑证据',after:[1]},
		]}]}, as('s-lead'));
		assert.equal(result.ok, true, JSON.stringify(result));
		assert.equal(service.state.tasks[result.tasks[0].id].assigneeId,'qa');
		assert.deepEqual(result.tasks[1].blockedBy,[result.tasks[0].id]);
	});
});

test('第二位独立 QA 正在运行时，Agent 仍可编排 QA 执行的步骤', async () => {
	await withTeam(async ({service, tool, as}) => {
		const send = (type, payload) => service.dispatch({type, projectId:'prj_v', actor:human, payload});
		await send('member.add', {id:'qa', name:'验收员', kind:'agent', duty:'qa'});
		await send('member.add', {id:'backup', name:'备份验收员', kind:'agent', duty:'qa'});
		await send('member.bind', {memberId:'backup', sessionId:'s-backup'});
		service.inTurn = sessionId => sessionId === 's-backup';
		const result = await tool.execute({action:'plan', goals:[{title:'交付', steps:[
			{title:'复跑', assigneeId:'qa', resultDefinition:'提交复跑证据', after:[], qaRequired:true, qaChecklist:['原门禁通过']},
		]}]}, as('s-lead'));
		assert.equal(result.ok, true, JSON.stringify(result));
	});
});

test('目标编排按全局序号并行开工，显式前置验收即解锁，省略前置汇合全部分支', async () => {
	await withTeam(async ({service, tool, as}) => {
		const command = (type, payload, actor = human) => service.dispatch({type, projectId:'prj_v', actor, payload});
		await command('member.add', {id:'writer', name:'文案', kind:'agent'});
		const step = (title, assigneeId, after) => ({title, assigneeId, after, writeScopes:[title], resultDefinition:'交付'+title});
		const before = service.ledger.events.length;
		const result = await tool.execute({action:'plan', goals:[
			{title:'开发', steps:[step('接口','coder'), step('文档','writer',[])]},
			{title:'验证', steps:[step('接口测试','lead',[1,1]), step('联调','coder'), step('交付','lead')]},
		]}, as('s-lead'));
		assert.equal(result.ok, true, JSON.stringify(result));
		assert.equal(service.ledger.events.length, before + 1);
		const [api, docs, check, integrate] = result.tasks;
		assert.deepEqual(result.tasks.map(task => task.blockedBy), [[], [], [api.id], [docs.id,check.id], [integrate.id]]);
		const wakes = planWakes(service.state, {event:service.ledger.events.at(-1)});
		assert.deepEqual(wakes.map(wake => wake.taskId), [api.id,docs.id]);
		const act = (action, task, memberId) => command('task.'+action, {
			taskId:task.id, expectedRevision:service.state.tasks[task.id].revision,
			summary:'提交', evidence:['result.md'], note:'验收',
		}, memberId ? {kind:'agent', memberId} : human);
		await Promise.all([act('claim',api,'coder'), act('claim',docs,'writer')]);
		await act('submit',api,'coder');
		await assert.rejects(act('claim',check,'lead'), {code:'E_TASK_BLOCKED'});
		await act('accept',api);
		await act('claim',check,'lead');
		assert.equal(service.state.tasks[docs.id].status, 'in_progress');
		await act('submit',check,'lead');
		await act('accept',check);
		await assert.rejects(act('claim',integrate,'coder'), {code:'E_TASK_BLOCKED'});
		await act('submit',docs,'writer');
		await act('accept',docs);
		await act('claim',integrate,'coder');
		assert.deepEqual(fold(service.ledger.events).tasks, service.state.tasks);
	});
});

test('编排拒绝非法前置且整批不落账，同人和写入冲突只等待实际相关的分支', async () => {
	await withTeam(async ({service}) => {
		const command = (type, payload) => service.dispatch({type, projectId:'prj_v', actor:human, payload});
		for (const id of ['web','api']) await command('member.add',{id,name:id,kind:'agent'});
		const step = (title, assigneeId, scope, after) => ({title, assigneeId, writeScopes:[scope], resultDefinition:title, after});
		const plan = steps => command('project.plan', {goals:[{title:'功能联调', steps}]});
		const one = step('准备接口','coder','src/api/**');
		const before = service.ledger.events.length;
		for (const invalid of [null, '1', 1, [0], [-1], [1.5], ['1'], [2], [1,3]]) {
			await assert.rejects(plan([one, step('页面','web','web/',invalid)]), {code:'E_INVALID_ARGUMENT'});
		}
		assert.equal(service.ledger.events.length, before);
		assert.deepEqual(service.state.tasks,{});
		const {tasks} = await plan([one, step('页面','web','web/',[]), step('补全接口','api','SRC/API/user.js',[]),
			step('更新说明','coder','README.md',[]), step('串联','lead','web/app.js',[3]),
			step('核对','lead','checks',[]), step('验收','coder','test')]);
		const [a,b,c,d,e,f] = tasks;
		assert.deepEqual(tasks.map(task=>task.blockedBy), [[],[],[a.id],[a.id],[b.id,c.id],[e.id],[d.id,f.id]]);
	});
});

test('编排先检查规模与在岗状态，提交过大的流程或失效预览不留半条路径', async t => {
	await withTeam(async ({service})=>{
		const command = (type,payload) => service.dispatch({type,projectId:'prj_v',actor:human,payload});
		const options = () => service.bootstrap('prj_v').planOptions;
		const plan = steps => command('project.plan',{goals:[{title:'可验收的目标',steps}]});
		const step = {title:'记录复现步骤',assigneeId:'coder',resultDefinition:'给出操作和预期结果'};
		const { limits, assignees } = options();
		assert.deepEqual(assignees,['lead','coder']);
		const seq = service.state.lastSeq;
		await assert.rejects(plan(Array(limits.steps+1).fill(step)), /拆分流程/);
		await assert.rejects(plan(Array.from({length:8},(_,i)=>({...step,title:'步骤'+i,resultDefinition:'验'.repeat(limits.result)}))), /拆分流程/);
		// 来源引用在请求里只出现一次，但会随每张卡落盘。整批超限时不应进入逐卡暂存。
		const create = t.mock.method(TeamService.prototype, 'createTask');
		const goals = [{ title:'复验', steps:[step,{...step,title:'验证修复'}] }];
		const originRefs = ['evt_' + 'a'.repeat(limits.bytes / 2)];
		await assert.rejects(command('project.plan',{goals,originRefs}), /拆分流程/);
		assert.equal(create.mock.callCount(),0);
		assert.deepEqual(service.state.tasks,{});
		assert.equal(service.state.lastSeq,seq);
		await command('member.fail',{memberId:'coder',reason:'模型不可用'});
		assert.deepEqual(options().assignees,['lead']);
		await assert.rejects(plan([{...step,assigneeId:'lead'},step]), /暂不可用/);
		assert.equal(service.state.lastSeq,seq+1);
		assert.deepEqual(service.state.tasks,{});
	});
});

test('工作台手动编排只唤醒当前执行人，跨成员返工复验后再交接，重放保持收尾', async () => {
	await withTeam(async ({ service, tool, as }) => {
		const projectId = 'prj_v';
		const command = (type, payload) => service.dispatch({ type, projectId, actor: human, payload });
		await command('member.add', { id: 'qa', name: '白砚', role: '验收', kind: 'agent' });
		await command('member.bind', { memberId: 'qa', sessionId: 's-qa' });
		const steps = ['复现注册失败', '修复并测试', '汇总结果'].map((title, i) => ({
			title, resultDefinition: title, assigneeId: i === 1 ? 'coder' : 'lead',
		}));
		const plan = () => command('project.plan', { goals: [{ title: '注册', steps }] });
		const { tasks } = await plan();
		const seq = service.state.lastSeq;
		await assert.rejects(plan, { code: 'E_CONFLICT' });
		assert.equal(service.state.lastSeq, seq);
		const progress = () => service.bootstrap(projectId).goalProgress;
		const wakes = (options, event = service.ledger.events.at(-1)) => planWakes(service.state, { event }, {}, options)
			.map(wake => [wake.reason, wake.memberId, wake.taskId]);
		const startup = () => wakes({}, { type: 'team/startup' });
		const dispatchable = () => Object.values(service.state.tasks).flatMap(task => {
			const member = planDispatch(task, service.state, { now: Date.now(), inTurn: () => false });
			return member ? [[task.id, member]] : [];
		});
		assert.deepEqual(wakes(), [['task_assigned', 'lead', tasks[0].id]]);
		for (const [i, { id: taskId, assigneeId }] of tasks.entries()) {
			assert.deepEqual(dispatchable(), [[taskId, assigneeId]]);
			const queued = (reason, memberId = assigneeId) => canDeliverWake(service.state, { reason, memberId, taskId });
			assert.equal(queued('task_created', 'lead'), false, 'discard duplicate pre-upgrade owner notices');
			if (i > 0) {
				const dispatch = { type: 'pmo/dispatch', payload: { taskId, completedId: tasks[i - 1].id } };
				assert.deepEqual(wakes({}, dispatch), [['pmo_dispatch', assigneeId, taskId]]);
			}
			const act = async (member, action, payload) => {
				const result = await tool.execute({
					action, taskId, expectedRevision: service.state.tasks[taskId].revision, ...payload,
				}, as('s-' + member));
				assert.equal(result.ok, true, result.error?.message);
			};
			const submit = async () => {
				await act(assigneeId, 'submit', { summary: steps[i].title, evidence: ['result.md'] });
				assert.deepEqual(dispatchable(), []);
				assert.equal(queued('startup_resume'), false);
				assert.deepEqual(wakes(), [['review_requested', 'qa', taskId]]);
				assert.deepEqual(startup(), wakes());
			};
			assert.deepEqual(startup(), [['startup_resume', assigneeId, taskId]]);
			await act(assigneeId, 'claim');
			assert.equal(queued('task_assigned'), false);
			assert.equal(queued('pmo_dispatch'), false);
			await submit();
			if (assigneeId === 'coder') {
				await act('qa', 'requestChanges', { note: '补回归用例' });
				assert.equal(queued('review_requested', 'qa'), false);
				assert.deepEqual(wakes(), [['changes_requested', 'coder', taskId]]);
				assert.deepEqual(dispatchable(), []);
				assert.equal(progress().focus, taskId);
				await submit();
				assert.equal(queued('changes_requested'), false);
			}
			await act('qa', 'accept', { note: '复核通过' });
			assert.equal(progress().focus, tasks[i + 1]?.id ?? null);
			const expected = i === tasks.length - 1 ? [['wave_done', 'lead', taskId]] : [];
			assert.deepEqual(wakes(), expected);
			assert.deepEqual(wakes({ reflect: true }), [['reflection_requested', assigneeId, taskId], ...expected]);
		}
		assert.deepEqual(dispatchable(), []);
		assert.equal(progress().completed, 1);
		assert.deepEqual(progress().goals[0].taskIds, tasks.map(task => task.id));
		const restored = fold(service.ledger.events);
		assert.equal(restored.tasks[tasks[1].id].reviewRound, 2);
		assert.deepEqual(planWakes(restored, { event: { type: 'team/startup' } }), []);
	});
});

test('say attaches only real task ids as cards', async () => {
	await withTeam(async ({ service, tool, as }) => {
		const created = await tool.execute({ action: 'create', title: '3 种排序', resultDefinition: 'node test.js 全部通过', ownerId: 'coder' }, as('s-lead'));
		const said = await tool.execute({ action: 'say', body: '已安排玄策实现', taskIds: [created.task.id, 'tsk_missing', created.task.id] }, as('s-lead'));
		assert.equal(said.ok, true);
		assert.deepEqual(service.state.stream.at(-1).taskIds, [created.task.id]);
	});
});

test('the last acceptance on the board wakes the PMO to report back; earlier ones do not', async () => {
	await withTeam(async ({ service, tool, as }) => {
		const first = await tool.execute({ action: 'create', title: 'A', resultDefinition: 'x', ownerId: 'coder' }, as('s-lead'));
		const second = await tool.execute({ action: 'create', title: 'B', resultDefinition: 'x', ownerId: 'coder' }, as('s-lead'));
		const finish = async (task) => {
			const claimed = await tool.execute({ action: 'claim', taskId: task.id, expectedRevision: task.revision }, as('s-coder'));
			const submitted = await tool.execute({ action: 'submit', taskId: task.id, expectedRevision: claimed.task.revision, summary: 'done', evidence: ['node test.js'] }, as('s-coder'));
			const accepted = await service.dispatch({ type: 'task.accept', actor: human, projectId: 'prj_v', payload: { taskId: task.id, expectedRevision: submitted.task.revision } });
			return planWakes(service.state, { event: { type: 'task/accepted', payload: { taskId: task.id }, seq: service.state.lastSeq }, task: accepted.task }, {});
		};
		const afterFirst = await finish(first.task);
		assert.equal(afterFirst.some((plan) => plan.reason === 'wave_done'), false, 'B is still open');
		const afterSecond = await finish(second.task);
		const report = afterSecond.find((plan) => plan.reason === 'wave_done');
		assert.equal(report?.memberId, 'lead');
		const prompt = describeWake(report, service.state);
		assert.match(prompt, /action=say/);
		// il2c 11-16：旧提示词「只汇报，不要在本回合续开新任务」+ wave_done 消耗新进展 = 看板空转 7 小时。
		// 自动推进开启时，汇报完在同一回合判断下一步（预算由建卡门禁把关）。
		assert.match(prompt, /同一回合里接着判断下一步/);
		assert.match(prompt, /不要把下一步推迟到某个时间点或等 Human 说「继续」/);
		assert.doesNotMatch(prompt, /不要在本回合续开新任务/);
		// 自动推进关闭：只汇报并写明建议，由 Human 决定。
		await service.dispatch({ type: 'project.pmo.update', actor: human, projectId: 'prj_v', payload: { projectId: 'prj_v', pmoAuto: false } });
		const replanned = planWakes(service.state, { event: { type: 'task/accepted', payload: { taskId: second.task.id }, seq: service.state.lastSeq } }, {});
		const manual = describeWake(replanned.find((plan) => plan.reason === 'wave_done'), service.state);
		assert.match(manual, /PMO 自动推进已关闭/);
		assert.doesNotMatch(manual, /同一回合里接着判断下一步/);
	});
});

test('a Human message no longer forces a Task: the PMO decides between answering and opening cards', async () => {
	await withTeam(async ({ service }) => {
		const posted = await service.dispatch({ type: 'stream.post', actor: human, payload: { body: '在吗' } });
		const plans = planWakes(service.state, { event: { type: 'stream/posted', payload: posted.entry, seq: posted.entry.seq } }, {});
		const wake = plans.find((plan) => plan.reason === 'human_message');
		assert.equal(wake.memberId, 'lead');
		const prompt = wake.prompt ?? describeWake(wake, service.state);
		assert.doesNotMatch(prompt, /必须.*创建至少一个 Task/);
		assert.match(prompt, /不建卡/);
		assert.match(prompt, /action=say/);
	});
});

test('a member Human @-mentioned answers that mention once in the Main stream, then the floor returns to the PMO (il2c 11-17 21:44)', async () => {
	// il2c 11-17 21:44：Human「@tony老师 hi」，tony 老师被直接叫醒，可 say 被拒，只能请墨渊代发。
	await withTeam(async ({ service, tool, as }) => {
		await service.dispatch({ type: 'stream.post', actor: human, projectId: 'prj_v', payload: { body: '@玄策 hi，进度如何？' } });
		const answered = await tool.execute({ action: 'say', body: '在推 #3，今晚交单。' }, as('s-coder'));
		assert.equal(answered.ok, true);
		assert.deepEqual([service.state.stream.at(-1).authorId, service.state.stream.at(-1).kind], ['coder', 'milestone']);
		const again = await tool.execute({ action: 'say', body: '再补一句' }, as('s-coder'));
		assert.equal(again.ok, false);
		assert.match(again.error.message, /@-mentioned/);
		// 下一次点名再换一次发言；没被点名的普通 Human 消息不给发言权。
		await service.dispatch({ type: 'stream.post', actor: human, projectId: 'prj_v', payload: { body: '大家辛苦' } });
		assert.equal((await tool.execute({ action: 'say', body: '不客气' }, as('s-coder'))).ok, false);
		await service.dispatch({ type: 'stream.post', actor: human, projectId: 'prj_v', payload: { body: '@玄策 再确认下' } });
		assert.equal((await tool.execute({ action: 'say', body: '确认，今晚交单。' }, as('s-coder'))).ok, true);
		assert.equal((await tool.execute({ action: 'say', body: '照常发言' }, as('s-lead'))).ok, true);
	});
});
