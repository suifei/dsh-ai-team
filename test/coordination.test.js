import test from 'node:test';
import assert from 'node:assert/strict';
import { planRecovery, coordinationLimits, unfinishedAssignments, createRecoveryEvidence, createClaimRecovery } from '../lib/host/coordination.js';
import { canDeliverWake, planWakes } from '../lib/host/waker.js';
import { planTaskNudges } from '../lib/host/pmo.js';
import { createDeliveryUsageCache, sessionUsageReader } from '../lib/host/delivery-usage.js';
import { reminderReceiptPatch } from '../lib/domain/task-reminder.js';

const start = 12000000;
const due = start + coordinationLimits.idleMs;
const now = due + coordinationLimits.graceMs;
test('巡检仅读取指定成员会话，沿用交付面板缓存，不枚举私人会话', async () => {
	const usage = createDeliveryUsageCache();
	const meta = id => ({header:{id},revision:'one'});
	const reads = [];
	const snapshots = ['dev','qa','personal'].map(meta);
	const events = ['dev','qa'].map(sessionId=>({type:'member/session-bound',payload:{sessionId}}));
	const reader = {
		list:async()=>{reads.push('list');return snapshots;},
		stat:async id=>{reads.push('stat '+id);return meta(id);},
		open:async id=>{reads.push('open '+id);return {read:async()=>({events:[]}),close(){}};},
	};
	await usage(reader,events);
	await usage(reader,events,new Set(['qa']));
	await usage(reader,events);
	assert.deepEqual(reads,['list','open dev','open qa','stat qa','list']);
});
function fixture() {
	const task = { id:'tsk_x', number:2, title:'修复', status:'in_progress', revision:3, updatedAt:start, assigneeId:'dev', ownerId:'lead' };
	const members = Object.fromEntries(['dev','qa','lead'].map(id=>[id,{id,kind:'agent',status:'idle',sessionId:'s-'+id}]));
	members.qa.role = '验收';
	members.user = {id:'user',kind:'human'};
	const state = { projects:{p:{id:'p',ownerMemberId:'lead'}}, tasks:{tsk_x:task}, members, inbox:{}, threads:{} };
	const plan = (at=due, events=[], turns=[], busy=false) => planRecovery(state, task, events, turns, at, () => busy);
	return { task, state, plan };
}
const wake = (memberId,at,reason='thread_reply')=>({type:'wake/delivered',at,
	payload:{taskId:'tsk_x',memberId,reason,nudgeRevision:3}});
const recover = wake('dev',due,'pmo_recover');

test('首次只认领就结束，原交办、同一成员会话和唯一成功回执可触发一次即时续跑',()=>{
	const {state,task}=fixture();
	state.projects.p.status='active';
	Object.assign(task,{codeDelivery:true,deliveryBase:'a'.repeat(40),revision:2});
	const taskId=task.id;
	const input={type:'user/message',data:{id:'delivery',source:{kind:'agent-message'}}};
	const call={type:'tool/call',data:{name:'team',callId:'claim',arguments:{action:'claim',taskId,expectedRevision:1}}};
	const result={type:'tool/result',data:{message:{toolCallId:'claim',content:[{text:JSON.stringify({
		ok:true,event:'task/claimed',task:{id:taskId,revision:2,status:'in_progress'}})}]}}};
	const track=(extra=[],kind='completed')=>{
		const observe=createClaimRecovery();
		for (const e of [{type:'turn/start',data:{turn:1}},input,{type:'user/message',data:{source:{kind:'time-context'}}},
			call,result,...extra]) observe('s-dev',e);
		return observe('s-dev',{type:'turn/end',data:{turn:1,reason:{kind}}});
	};
	const claim=track();
	assert.equal(track([call]),undefined);
	assert.equal(track([{type:'tool/call',data:{name:'apply_patch'}}]),undefined);
	assert.equal(track([input]),undefined);
	assert.equal(track([{type:'user/message',data:{source:{kind:'human'}}}]),undefined);
	assert.equal(track([],'error'),undefined);
	const delivery=wake('dev',start-1,'task_assigned');
	delivery.payload.messageId='delivery';
	const claimed={type:'task/claimed',at:start,actor:{kind:'agent',memberId:'dev'},payload:{taskId,assigneeId:'dev',revision:2}};
	const events=[delivery,claimed];
	const check=(e=events,c=claim)=>unfinishedAssignments(state,e,'dev',new Set(['delivery']),c);
	const [event]=check();
	assert.equal(event.payload.target,'dev');
	const [plan]=planWakes(state,{event});
	assert.equal(plan.reason,'pmo_recover');
	assert.equal(canDeliverWake(state,plan),true);
	assert.deepEqual(check([...events,recover]),[]);
	assert.deepEqual(check([...events,{type:'member/retry-requested'}]),[]);
	assert.deepEqual(check(events,{...claim,id:'former-session'}),[]);
	assert.deepEqual(check(events,{...claim,messageId:'other'}),[]);
	for (const change of [{irreversible:true},{status:'done'},{revision:3},{gitAttempt:{}},{deliveryBase:null}]) {
		const original={...task};
		Object.assign(task,change);
		assert.deepEqual(check(),[]);
		for(const key of Object.keys(change)) task[key]=original[key];
	}
	state.threads[taskId]={headSeq:1};
	assert.deepEqual(check(),[]);
});

test('QA 只口头报通过、退修只复现就结束，按本轮收件记录精准恢复一次', () => {
	const {state,task}=fixture();
	for (const [status,memberId,reason] of [['pending_acceptance','qa','review_requested'], ['in_progress','dev','changes_requested']]) {
		Object.assign(task,{status,reviewTargetId:'qa',lastReview:{verdict:'changes_requested'}});
		const delivery=wake(memberId,start+1,reason);
		delivery.payload.messageId='review-42';
		const check=(events=[delivery],id='review-42')=>unfinishedAssignments(state,events,memberId,new Set([id]));
		assert.equal(check([], 'review-42').length,0);
		assert.equal(check([delivery],'unrelated').length,0);
		const [reminder]=check();
		assert.equal(reminder.payload.target,memberId);
		assert.equal(reminder.payload.taskId,task.id);
		assert.equal(planWakes(state,{event:reminder})[0].reason,'pmo_recover');
		assert.equal(check([delivery,wake(memberId,start+2,'pmo_recover')]).length,0);
		assert.equal(check([delivery,{type:'task/submitted',at:start+2,payload:{taskId:task.id}}]).length,0);
		task.status='done';
		assert.equal(check().length,0);
	}
});

test('聊天、确认与催办不延长恢复时钟，重启后只认本卡本版回执，旧队列不越权', () => {
	const {state,task,plan} = fixture();
	state.threads.tsk_x={entries:[{authorId:'dev',at:due-10,body:'收到'}]};
	assert.equal(plan(due-1).kind,'wait');
	assert.equal(plan(due,[],[],true).kind,'wait');
	const recovery=plan(due,[wake('dev',due-1)]);
	assert.equal(recovery.kind,'recover');
	const event={type:'pmo/recover',payload:{taskId:task.id,revision:3,...recovery}};
	const [message]=planWakes(state,{event});
	assert.equal(message.memberId,'dev');
	assert.equal(message.nudgeRevision,3);
	assert.match(message.prompt,/submit/);
	Object.assign(state,reminderReceiptPatch(state,recover));
	assert.equal(canDeliverWake(state,message,now),false);
	assert.equal(plan(now-1,[recover]).kind,'wait');
	assert.equal(plan(now,[recover]).kind,'decision');
	assert.equal(plan(due,[{...recover,type:'wake/failed'}]).kind,'decision');
	task.revision++;
	assert.equal(plan(now,[recover]).kind,'recover');
	assert.equal(canDeliverWake(state,message,now),false);
	assert.equal(planWakes(state,{event}).length,0);
});

test('单卡、成功的编辑才推迟巡检，跨卡和失败操作不能延长等待', () => {
	const {plan}=fixture();
	const edit = (error=false,shared=false) => {
		const reader=sessionUsageReader();
		function add(type,data,time=due-100) {reader.observe({type,data,time});}
		add('turn/start',{turn:1});
		add('tool/call',{name:'team',arguments:{taskId:'tsk_x',...(shared?{taskIds:['tsk_y']}:{})}});
		add('assistant/message',{usage:{inputTokens:100,outputTokens:50}});
		add('tool/call',{name:'apply_patch',callId:'c'});
		add('tool/result',{message:{toolCallId:'c',isError:error}},due-50);
		add('turn/end',{},due-10);
		return reader.turns;
	};
	assert.equal(plan(due,[],edit()).kind,'wait');
	assert.equal(plan(due,[],edit(true)).kind,'recover');
	assert.equal(plan(due,[],edit(false,true)).kind,'recover');
	assert.equal(plan(due+coordinationLimits.idleMs,[],edit()).kind,'recover');
});

test('软预算只计成功交接与有实测用量的单卡步骤，不中断工作，不重算缓存', () => {
	const {plan}=fixture();
	const list=Array.from({length:7},(_,i)=>wake(i%2?'lead':'dev',start+i+1));
	assert.match(plan(start+10,list).why,/交接 6 次/);
	list[2].type='wake/failed';
	assert.equal(plan(start+10,list).kind,'wait');
	const turn={taskId:'tsk_x',taskRefCount:1,at:start+10,steps:[{at:start+8,input:1,output:2,total:999999,cached:999996}]};
	assert.equal(plan(start+11,[],[turn]).kind,'wait');
	turn.steps[0].total++;
	assert.match(plan(start+11,[],[turn]).why,/1000000 Token/);
	assert.equal(plan(start+11,[],[turn],true).kind,'wait');
	assert.equal(plan(start+11,[],[{...turn,incomplete:true}]).kind,'wait');
	assert.equal(plan(start+11,[],[{...turn,taskRefCount:2}]).kind,'wait');
});

test('阻塞、人工验收和交接有各自的处理路径，QA 获得任务时重新起算', () => {
	const {state,task,plan}=fixture();
	task.blockedBy=['other'];
	assert.equal(plan(),undefined);
	task.blockedBy=[];
	task.handoff={};
	assert.equal(plan(),undefined);
	delete task.handoff;
	task.status='pending_acceptance';
	task.reviewTargetId='qa';
	const assignment={type:'review/assigned',at:due,payload:{taskId:task.id,revision:3,reviewTargetId:'qa'}};
	assert.equal(plan(due+5,[assignment]).kind,'wait');
	assert.equal(plan(now,[assignment]).target,'qa');
	const [message]=planWakes(state,{event:{type:'pmo/recover',payload:{taskId:task.id,revision:3,...plan(now,[assignment])}}});
	assert.match(message.prompt,/独立复核/);
	state.inbox.qa={type:'decision_required',requiresDecision:true,memberId:'user',state:'unread',createdAt:due,
		ref:{humanOnly:true,taskId:task.id,memberId:'qa',questions:[{id:'q1',text:'请提供凭据'}]}};
	assert.equal(plan(now,[assignment]),undefined);
	assert.deepEqual(planTaskNudges(task,{state,now}),[]);
	assert.equal(canDeliverWake(state,message),false);
	state.inbox={};
	task.manualReview=true;
	assert.equal(plan(now),undefined);
});

test('一次人工通知有终态，答复后回到常规节流而不重复提问', () => {
	const {state,task,plan}=fixture();
	state.members.dev.status='failed';
	const decision=plan(start+1);
	assert.equal(decision.kind,'decision');
	state.members.dev.status='idle';
	state.inbox.alert={ref:{source:decision.source,humanOnly:true,taskId:task.id},state:'unread',createdAt:now};
	assert.equal(plan(now+1,[recover]).kind,'wait');
	Object.assign(state.inbox.alert,{state:'resolved',ackedAt:now+1});
	assert.equal(plan(now+2,[recover]).kind,'wait');
	assert.equal(plan(now+1+coordinationLimits.graceMs,[recover]),undefined);
	task.revision++;
	assert.equal(plan(now+1+coordinationLimits.graceMs,[recover]).kind,'recover');
});

function recoveryTurn({ reviewer = false, attempts = [], end = 'completed', extra = false } = {}) {
	const { state, task } = fixture();
	const target = reviewer ? 'qa' : 'dev';
	if (reviewer) Object.assign(task, { status:'pending_acceptance', reviewTargetId:'qa' });
	const session = state.members[target].sessionId;
	const event = wake(target, due, 'pmo_recover');
	event.payload.messageId = 'recovery-3';
	Object.assign(state, reminderReceiptPatch(state,event));
	const evidence = createRecoveryEvidence();
	let time = due;
	const emit = (type,data) => evidence.observe(session,{type,data:{turn:7,...data},time:++time});
	emit('turn/start');
	emit('user/message',{source:{kind:'agent-message'}, id:event.payload.messageId});
	if (extra) emit('user/message',{source:{kind:'user'}, id:'user-question'});
	emit('assistant/message',{message:{content:[{type:'text',text:'收到'}]}});
	for (const [index, result] of attempts.entries()) {
		const callId = 'c'+index;
		emit('tool/call',{name:'bash',callId,arguments:{command:result==='different'?'second':'private-operation'}});
		if (result !== 'pending') emit('tool/result',{message:{toolCallId:callId,isError:result!=='success',
			content:[{type:'text',text:result==='other-error'?'other':'private-error'}]}});
	}
	if (end) emit('turn/end',{reason:{kind:end}});
	const inspect = ({ at = due+60_000, busy = false, turns = [], legacy = false } = {}) =>
		planRecovery(state,task,[event],turns,at,()=>busy,legacy?undefined:evidence);
	return { state, task, event, emit, inspect, target };
}

test('恢复后空答或相同操作连续失败，下一轮巡检直接走原决策分支，不重派', () => {
	for (const reviewer of [false,true]) for (const attempts of [[],['failed','failed']]) {
		const {inspect,state,task,target} = recoveryTurn({reviewer,attempts});
		assert.equal(inspect({legacy:true,at:now-1}).kind,'wait');
		assert.equal(inspect({legacy:true,at:now}).kind,'decision');
		const plan = inspect();
		assert.equal(plan.kind,'decision');
		assert.equal(plan.target,target);
		assert.equal(plan.source,'coordination:tsk_x:3');
		assert.match(plan.why, attempts.length ? /连续失败 2 次/ : /只有文字回复/);
		assert.doesNotMatch(plan.why,/private/);
		assert.deepEqual(inspect(),plan);
		state.inbox.pending={ref:{taskId:task.id,source:plan.source,humanOnly:true},state:'unread',createdAt:due+60000};
		assert.equal(inspect({at:now+60000}).kind,'wait');
	}
});

test('未完成、被中断、操作有进展或失败不相同的回合均不提前判停滞', () => {
	for (const options of [
		{end:null}, {end:'error'}, {end:'cancelled'}, {extra:true},
		{attempts:['pending']}, {attempts:['failed']}, {attempts:['failed','different']},
		{attempts:['failed','other-error']}, {attempts:['failed','failed','success']},
	]) assert.equal(recoveryTurn(options).inspect().kind,'wait',JSON.stringify(options));
	const { inspect, emit } = recoveryTurn();
	assert.equal(inspect({at:due}).kind,'wait');
	assert.equal(inspect({at:now+60000,busy:true}).kind,'wait');
	emit('turn/start',{turn:8});
	assert.equal(inspect().kind,'wait');
});

test('严格绑定本版恢复消息和会话，后续真实编辑、用户答复均重新计时', () => {
	for (const change of [
		p => { p.event.payload.messageId='different'; },
		p => { p.event.payload.messageId=null; },
		p => { p.state.members.dev.sessionId='changed'; },
		p => { p.state.threads[p.task.id]={entries:[{authorId:'user',at:due+30_000}]}; },
		p => { p.state.inbox.answered={ref:{taskId:p.task.id},memberId:'user',state:'resolved',ackedAt:due+30_000}; },
	]) {
		const p = recoveryTurn();
		change(p);
		assert.equal(p.inspect().kind,'wait');
	}
	const p = recoveryTurn();
	assert.equal(p.inspect({at:now,turns:[{taskId:p.task.id,sessionId:'s-dev',taskRefCount:1,at:due+30_000,
		editAt:due+28_000,steps:[]}]}).kind,'wait');
	p.task.revision++;
	p.task.updatedAt=due+10;
	assert.equal(p.inspect().kind,'wait');
	p.task.status='done';
	assert.equal(p.inspect(),undefined);
});

test('团队工具拒绝需核对 taskId 和两份独立失败回执，不能把别卡错误归给恢复卡', () => {
	for (const mode of ['same','other','replayed','success','mixed']) {
		const {emit,inspect,task} = recoveryTurn({end:null});
		for (const i of [1,2]) {
			const callId = mode === 'replayed' ? 'first' : String(i);
			const args = {action:'submit',taskId:mode === 'other' ? 'tsk_y' : task.id};
			if (mode === 'mixed') args.taskIds = ['tsk_y'];
			emit('tool/call',{name:'team',callId,arguments:JSON.stringify(args)});
			const result = mode === 'success' ? {ok:true} : {ok:false,error:{code:'E_INVALID_STATE'}};
			emit('tool/result',{message:{toolCallId:callId,isError:false,content:[{type:'text',text:JSON.stringify(result)}]}});
		}
		emit('turn/end',{reason:{kind:'completed'}});
		assert.equal(inspect().kind,mode==='same'?'decision':'wait',mode);
	}
});

test('首次交单自查未过后只补一次恢复，逐步核对预算回执，不能接管混合消息或重授额度',()=>{
	const {state,task}=fixture();
	state.hostSessionId='host';
	state.projects.p.status='active';
	const taskId=task.id,memberId='dev',messageId='original',id='s-dev';
	const scopes=['src.js','src.test.js'];
	Object.assign(task,{revision:2,codeDelivery:true,deliveryBase:'a'.repeat(40),writeScopes:scopes});
	const sample=steps=>({type:'delivery/budget-sample',projectId:'p',actor:{kind:'system',memberId},
		payload:{taskId,memberId,seq:steps*10,turn:1,cycle:'initial',phaseKey:'build-0',card:{steps},phase:{steps}}});
	const delivery=wake(memberId,start,'task_assigned');
	delivery.payload.messageId=messageId;
	const claimed={type:'task/claimed',actor:{kind:'agent',memberId},payload:{taskId,revision:2,assigneeId:memberId}};
	const ledger=[delivery,sample(1),claimed,sample(2),sample(3),sample(4),sample(5)];
	const input={type:'user/message',data:{id:messageId,source:{kind:'agent-message',senderSessionId:'host'}}};
	const step=n=>({type:'assistant/message',seq:n*10,data:{turn:1}});
	const call=(callId,body,name='team')=>({type:'tool/call',data:{name,callId,arguments:JSON.stringify(body)}});
	const reply=(toolCallId,body)=>({type:'tool/result',data:{message:{toolCallId,isError:false,content:[{text:JSON.stringify(body)}]}}});
	const patch=key=>[call(key,{input:'*** Begin Patch\n*** Update File: src.js\n@@\n-x\n+y\n*** End Patch'},'apply_patch'),reply(key,'OK')];
	const startTurn=[{type:'turn/start',data:{turn:1}},input,step(1),call('take',{action:'claim',taskId,expectedRevision:1}),
		reply('take',{ok:true,event:'task/claimed',task:{id:taskId,status:'in_progress',revision:2,writeScopes:scopes}})];
	const submit={action:'submit',taskId,expectedRevision:2,artifacts:scopes};
	const job={type:'job/settled',seq:31,data:{kind:'bash',owner:id,status:'completed',cause:'producer',producerReported:true}};
	const failed={ok:false,error:{code:'E_INVALID_STATE',message:'指定测试未全部通过，尚未交单。',details:{failed:true,pass:false,seq:31}}};
	const finish=(result=failed,attempt=submit)=>[...startTurn,step(2),...patch('edit'),step(3),call('send',attempt),job,reply('send',result),
		step(4),...patch('repair'),step(5)];
	const track=events=>{
		const observe=createClaimRecovery();
		for (const event of events) observe(id,event);
		return observe(id,{type:'turn/end',data:{turn:1,reason:{kind:'completed'}}});
	};
	const check=(events=ledger,turn=finish())=>unfinishedAssignments(state,events,memberId,new Set([messageId]),track(turn));
	const [reminder]=check();
	assert.match(reminder.payload.why,/自查/);
	assert.equal(planWakes(state,{event:reminder})[0].reason,'pmo_recover');
	assert.match(check(ledger.slice(0,4),[...startTurn,step(2)])[0].payload.why,/认领/);
	assert.equal(check(ledger,finish({ok:false,error:{code:'E_INVALID_STATE',message:'尚未交单。历史回归自查发现差异',details:{failed:1,rows:[{}]}}})).length,1);
	for (const body of [{...submit,taskId:'other'},{...submit,expectedRevision:1},{...submit,artifacts:['src.js','other.js']}])
		assert.deepEqual(check(ledger,finish(failed,body)),[]);
	for (const turn of [finish({ok:true}),finish({ok:false,error:{code:'E_INVALID_STATE'}}),[...finish(),input],
		[...finish(),{type:'user/message',data:{source:{kind:'human'}}}],finish().filter(e=>e!==job),
		[...finish(),call('again',submit)],finish().filter(e=>e.seq!==40)]) assert.deepEqual(check(ledger,turn),[]);
	for (const patch of [{turn:2},{taskId:'other'},{cycle:'renewed'},{phaseKey:'review-0'},{memberId:'qa'},{supporting:true},{seq:49}]) {
		const last=sample(5);
		Object.assign(last.payload,patch);
		assert.deepEqual(check([...ledger.slice(0,-1),last]),[]);
	}
	assert.deepEqual(check([...ledger,recover]),[]);
	assert.deepEqual(check(ledger.slice(0,-1)),[]);
	state.inbox.block={ref:{taskId,humanOnly:true,deliveryBudget:{revision:2}}};
	assert.deepEqual(check(),[]);
	delete state.inbox.block;
	state.nudgeReceipts={[taskId]:{dev:{pmo_recover:{revision:2}}}};
	assert.deepEqual(check(),[]);
});
