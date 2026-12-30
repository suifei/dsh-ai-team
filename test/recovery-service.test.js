import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLedger } from '../lib/ledger/writer.js';
import { TeamService } from '../lib/host/service.js';
import { canDeliverWake, describeWake, planWakes } from '../lib/host/waker.js';
import { createTeamTool } from '../lib/host/member-tools.js';
import { compareFailures, planRecovery, recoveryPaused } from '../lib/host/rework.js';
import { createDeliveryBudget, budgetHold, extendBudget } from '../lib/host/delivery-budget.js';
import { waitingForHumanAction } from '../lib/host/pmo.js';

const projectId='prj_recovery';
const files=['math.mjs','math.test.mjs'];
const seal={digest:'a'.repeat(64),count:1};
const checks=[{item:'独立核对边界',passed:true}];
const namedOutput=['tests 1','pass 1','fail 0','skipped 0','cancelled 0','todo 0'].map(s=>'# '+s).join('\n');

async function fixture(t,spares=[],changed=2) {
	const dir=mkdtempSync(join(tmpdir(),'dsh-recovery-'));
	let service, seq=0;
	t.after(async()=>{
		await service?.ledger.close();
		rmSync(dir,{recursive:true,force:true});
	});
	const root=join(dir,'work');
	mkdirSync(root);
	const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
	const write=(file,body)=>writeFileSync(join(root,file),body);
	git('init','-q');
	write(files[0],'export function double(x) {return x;}\n');
	write(files[1],'// initial\n');
	git('add',...files);
	git('-c','user.name=Test','-c','user.email=test@example.org','-c','commit.gpgsign=false','commit','-qm','base');
	const deliveryBase=git('rev-parse','HEAD');
	const restart=async()=>{
		await service?.ledger.close();
		service=new TeamService({ledger:openLedger({dir:join(dir,'ledger'),projectId,fsync:false})});
		service.attachmentStore=()=>({saveFile:async({name,data})=>({attachmentId:name,name,bytes:data.length})});
		// This recovery fixture has no inherited history. Its simulated QA
		// receipt is added immediately before the ledger append.
		service.reviewRuns={
			requirePreflight() {},
			async commit(task,reviewer,event,append) {
				assert.equal(reviewer.id,'qa');
				assert.equal(event.type,'task/changes-requested');
				event.payload.qaSuite=seal;
				event.payload.qaRun={revision:task.revision,testSeq:seq-1,seq,total:4,failed:1};
				if(task.qaSuite) event.payload.qaProgress=compareFailures({3:'x'},{3:'x'},4);
				return append();
			},
		};
	};
	await restart();
	const human={kind:'human',memberId:'h'};
	const send=(type,payload,memberId)=>service.dispatch({
		type,payload,projectId,actor:memberId?{kind:'agent',memberId}:human,
	});
	for(const [id,role] of [['h','用户'],['lead','主理人'],['dev','工程师'],['qa','验收'],['biz','业务分析师'],...spares.map(id=>[id,'工程师'])]){
		await send('member.add',{id,name:id,role,kind:id==='h'?'human':'agent'});
		if(id!=='h') await send('member.bind',{memberId:id,sessionId:'s-'+id});
	}
	await send('project.create',{name:'退修接手',ownerId:'lead',workspacePath:root});
	await service.bindHostSession('s-host',projectId);
	const {task:{id}}=await service.createTask({projectId,actor:human},{
		title:'修复 double',resultDefinition:'返回两倍，运行 node --test math.test.mjs。',
		qaRequired:true,qaChecklist:checks.map(c=>c.item),writeScopes:files,assigneeId:'dev',
	},{directTarget:files[0],deliveryDepth:'checked',deliveryBase});
	const task=()=>service.state.tasks[id];
	const act=(name,who,data={})=>send('task.'+name,{taskId:id,expectedRevision:task().revision,...data},who);
	await act('claim','dev');
	const implement=(count=2)=>{
		if (count>0) write(files[0],'export function double(x) {return x===3 ? 7 : x*2;}\n');
		if (count>1) write(files[1],"import {double} from './math.mjs'; import {strictEqual} from 'node:assert'; strictEqual(double(1),2);\n");
	};
	implement(changed);
	const named=who=>service.delivery.qaResult(task(),'s-'+who,{seq:++seq,exit:0,output:namedOutput},files[1]);
	const submit=async(who=task().assigneeId)=>{
		named(who);
		return act('submit',who,{summary:'修正实现并保留回归',artifacts:files});
	};
	const reject=async()=>{
		assert.equal(task().reviewTargetId,'qa');
		named('qa');
		const output='DSH_QA 3 fail actual=7';
		service.delivery.qaResult(task(),'s-qa',{seq:++seq,exit:1,output});
		return act('request_changes','qa',{note:'第 '+(task().reviewRound+1)+' 次独立复验仍未通过',
			reproduction:{expected:'6',actual:'7',output}});
	};
	const cycle=async stage=>{
		await submit();
		const result=await reject();
		assert.equal(task().recovery?.stage,stage);
		assert.deepEqual(task().qaSuite,seal);
		assert.deepEqual(task().writeScopes,files);
		assert.equal(task().deliveryBase,deliveryBase);
		return result;
	};
	const tool=createTeamTool({getState:()=>service.state, dispatch:c=>service.dispatch(c),
		getDelivery:()=>service.delivery, getReviewRuns:()=>service.reviewRuns});
	const memberAct=(who,action,extra={})=>tool.execute({action,taskId:id,expectedRevision:task().revision,...extra},
		{agent:{id:'s-'+who},signal:new AbortController().signal});
	return {task,act,send,submit,reject,cycle,restart,memberAct,implement,write,
		get state(){return service.state;},get service(){return service;}};
}

test('同样的实测失败即使退修意见变化也会诊断并换人，后任须重新认领且仍由独立 QA 复验',async t=>{
	const f=await fixture(t,['next','third']);
	await f.cycle('repair');
	await f.restart();
	await f.cycle('diagnose');
	assert.equal(f.task().recovery.progress.unchanged,true);
	const {event}=await f.cycle('switch');
	await f.restart();
	const next=f.task().assigneeId;
	assert.ok(['next','third'].includes(next));
	assert.equal(f.task().status,'pending');
	assert.equal(f.task().ownerId,'lead');
	assert.deepEqual(f.task().claimHistory,['dev']);
	const wakes=planWakes(f.state,{event});
	assert.deepEqual(wakes.map(w=>[w.reason,w.memberId]),[['task_assigned',next]]);
	assert.match(describeWake(wakes[0],f.state),/claim.*接手/);
	await assert.rejects(f.act('claim','dev'));
	await assert.rejects(f.submit(next));
	const sample={rows:[{index:3,input:3,expected:6,actual:'7'}]};
	f.service.reviewRuns.reworkCases=(task,who)=>{
		assert.equal(task.status,'in_progress');
		assert.equal(who,next);
		assert.equal(task.assigneeId,who);
		return sample;
	};
	const claim=await f.memberAct(next,'claim');
	assert.equal(claim.ok,true,claim.error?.message);
	assert.deepEqual(claim.repair,sample);
	assert.equal(canDeliverWake(f.state,wakes[0]),false);
	assert.deepEqual(f.task().claimHistory,['dev',next]);
	assert.deepEqual(f.task().qaSuite,seal);
	await assert.rejects(f.submit('dev'));
	await f.submit();
	assert.equal(f.task().status,'pending_acceptance');
	assert.equal(f.task().reviewTargetId,'qa');
	for (const who of ['dev',next]) await assert.rejects(f.act('accept',who,{checks}));
	await f.reject();
	assert.equal(f.task().recovery.stage,'stop');
	assert.equal(f.task().recovery.attempts,4);
	assert.equal(f.task().assigneeId,next);
	assert.equal(recoveryPaused(f.state,f.task()),true);
});

test('没有可用接手人时硬停止，重启及并发交单只留一个人工决策，答复后仍须原清单复验',async t=>{
	const f=await fixture(t);
	await f.cycle('repair');
	await f.cycle('diagnose');
	const {event}=await f.cycle('stop');
	const revision=f.task().revision;
	assert.equal(f.task().recovery.reason,'no-replacement');
	assert.equal(f.task().assigneeId,'dev');
	assert.deepEqual(planWakes(f.state,{event}),[]);
	assert.equal(recoveryPaused(f.state,f.task()),true);
	const [item]=Object.values(f.state.inbox);
	assert.equal(item.ref.humanOnly,true);
	assert.equal(item.ref.source,'repeat-review:'+revision);
	assert.deepEqual(await f.service.autoAnswerDecisions(),[]);
	await f.send('inbox.ack',{itemId:item.id,disposition:'read'});
	await f.restart();
	for(const reason of ['pmo_recover','startup_resume','changes_requested','thread_reply'])
		assert.equal(canDeliverWake(f.state,{memberId:'dev',taskId:f.task().id,projectId,reason}),false);
	await assert.rejects(f.act('release','dev'));
	let calls=0;
	f.service.reviewRuns.submitTest=f.service.reviewRuns.preview=()=>{calls++};
	const blocked=await f.memberAct('dev','submit',{summary:'再次提交',artifacts:files});
	assert.equal(blocked.escalated,true);
	assert.equal(blocked.itemId,item.id);
	assert.equal(calls,0);
	const results=await Promise.all([f.submit(),f.submit()]);
	assert.ok(results.every(r=>r.escalated && r.item.id===item.id));
	assert.equal(f.task().revision,revision);
	assert.equal(f.task().status,'in_progress');
	assert.equal(Object.keys(f.state.inbox).length,1);
	await f.send('decision.answer',{itemId:item.id,answers:[{id:'q1',value:'检查错误分支并重新验证'}]});
	await f.restart();
	assert.equal(recoveryPaused(f.state,f.task()),false);
	await f.submit();
	assert.equal(f.task().status,'pending_acceptance');
	assert.equal(f.task().reviewTargetId,'qa');
	assert.deepEqual(f.task().qaSuite,seal);
	await assert.rejects(f.act('accept','dev',{checks}));
	await f.reject();
	assert.equal(f.task().recovery.attempts,1);
	assert.equal(f.task().recovery.stage,'diagnose');
});

test('停止事件之后的收件箱写入若中断，重启巡检补齐唯一且不可自动作答的决策',async t=>{
	const f=await fixture(t);
	await f.cycle('repair');
	await f.cycle('diagnose');
	await f.submit();
	f.service.requestDecision=async()=>{throw new Error('simulated interruption')};
	await assert.rejects(f.reject(),/simulated interruption/);
	assert.equal(f.task().recovery.stage,'stop');
	await f.restart();
	assert.equal(Object.keys(f.state.inbox).length,0);
	assert.ok(recoveryPaused(f.state,f.task()));
	await Promise.all([f.service.autoAnswerDecisions(),f.service.autoAnswerDecisions()]);
	const items=Object.values(f.state.inbox);
	assert.equal(items.length,1);
	assert.equal(items[0].ref.humanOnly,true);
	assert.equal(items[0].state,'unread');
});

test('比较原验收集的实际输出，新题不挤占老题，输出改变或等量回归不算净进展',()=>{
	const before={1:'a',3:'b',257:'c'};
	assert.equal(compareFailures(null,before,257),undefined);
	const unchanged=compareFailures(before,{...before,258:'new'},257);
	assert.deepEqual(unchanged,{previous:3,remaining:3,resolved:0,regressed:0,changed:0,added:1,stalled:true,unchanged:true});
	assert.deepEqual(compareFailures(before,{1:'x',2:'y',257:'c'},257),
		{previous:3,remaining:3,resolved:1,regressed:1,changed:1,added:0,stalled:true,unchanged:false});
	const better=compareFailures(before,{3:'b',258:'new',259:'more'},257);
	assert.equal(better.stalled,false);
	assert.equal(better.resolved,2);
	assert.equal(better.added,2);
	const task={codeDelivery:true,qaRequired:true,recovery:{stage:'diagnose',attempts:2}};
	const payload={qaProgress:better,revision:7};
	assert.equal(planRecovery({task,payload}).stage,'repair');
	task.recovery.attempts=3;
	assert.equal(planRecovery({task,payload}).reason,'limit');
});

test('候补忙碌、权限范围不同、会话冲突、曾验收过本卡或用户已介入时停止，不调非工程岗位顶替',async t=>{
	const f=await fixture(t,['next']);
	await f.cycle('repair');
	await f.cycle('diagnose');
	await f.submit();
	const task=f.task(), state=structuredClone(f.state);
	const payload={revision:task.revision+1,qaProgress:compareFailures({3:'x'},{3:'x'},4),
		qaRun:{failed:1,total:4},qaSuite:seal,reviewerId:'qa'};
	const context={state,projectId,task,payload,events:[],inTurn:()=>false};
	const next=state.members.next;
	assert.equal(planRecovery(context).executorId,'next');
	assert.equal(planRecovery({...context,inTurn:id=>id===next.sessionId}).stage,'stop');
	for (const patch of [{status:'retired'},{sessionId:state.members.dev.sessionId},{routeStale:true},
		{workspace:'/another-project'},{projectId:'other'},{duty:'qa'},{role:'业务分析师'}]) {
		state.members.next={...next,...patch};
		assert.equal(planRecovery(context).stage,'stop');
	}
	state.members.next=next;
	assert.equal(planRecovery({...context,events:[{type:'task/changes-requested',payload:{taskId:task.id,reviewerId:'next'}}]}).stage,'stop');
	state.threads[task.id]={headSeq:1,entries:[{seq:1,authorId:'h',kind:'discussion',eventId:'e'}]};
	assert.equal(planRecovery({...context,events:[{id:'e',type:'thread/posted',projectId,
		payload:{taskId:task.id},actor:{kind:'human',memberId:'h'}}]}).stage,'stop');
});

async function budgetFixture(t,{spares,changed,probeDelays}={}) {
	const f=await fixture(t,spares,changed);
	let now=Date.now(), turn=0, seq=0;
	const clock=probeDelays?Date.now:()=>now;
	const runtimeForAgent=()=>({id:projectId,service:f.service,ledger:f.service.ledger});
	const budget=createDeliveryBudget({runtimeForAgent,clock,probeDelays});
	t.after(()=>budget.dispose());
	async function start(memberId='dev',{senderSessionId='s-host',delivered=true,plan,defer=false}={}) {
		const n=++turn, id='s-'+memberId, messageId='wake-'+n;
		const session={id,header:{id,origin:'subagent',parentSession:'s-host'}};
		const context={agent:{id,session},turn:n,step:1,signal:new AbortController().signal};
		const emit=(type,data={},extra={})=>budget.observe(session,{type,time:clock(),seq:++seq,data:{turn:n,...data},...extra});
		const step=(tokens,key='msg-'+seq)=>emit('assistant/message',{
			message:{id:key},usage:{inputTokens:tokens-1,outputTokens:1},
		});
		const next=(messages=[])=>budget.beforeStep(context,{kind:'enter',messages});
		await f.service.recordWake(memberId,{ok:delivered,taskId:f.task().id,messageId,
			reason:memberId==='qa'?'review_requested':'task_assigned',...plan,planKey:plan?.key},projectId);
		emit('turn/start');
		const wake={id:messageId,source:{kind:'agent-message',senderSessionId}}; if (!defer) emit('user/message',wake);
		return {context,emit,step,next,wake};
	}
	const samples=()=>f.service.ledger.events.filter(e=>e.type==='delivery/budget-sample').map(e=>e.payload);
	const hold=()=>budgetHold(f.state,f.task());
	async function resume(memberId) {
		const itemId=hold().id;
		await f.send('decision.answer',{itemId,answers:[{id:'q1',value:extendBudget}],note:'核对三倍边界'});
		await f.restart();
		assert.equal(hold(),undefined);
		const events=f.service.ledger.events;
		const wake=event=>planWakes(f.state,{event},{},{projectId});
		const plans=wake(events.at(-1));
		assert.deepEqual(plans.map(p=>[p.memberId,p.taskId,p.reason,p.decisionId]),
			[[memberId,f.task().id,'decision_answer',itemId]]);
		assert.deepEqual(events.filter(e=>e.type==='thread/posted' && e.actor.kind==='human').flatMap(wake),[]);
		const [plan]=plans;
		const prompt=describeWake(plan,f.state);
		assert.match(prompt,/核对三倍边界/);
		assert.match(prompt,memberId==='qa'?/独立复验/:/从未完成处继续/);
		const resumed=await start(memberId,{plan});
		assert.equal(canDeliverWake(f.state,plan),false);
		return resumed;
	}
	return {f,start,budget,samples,resume,advance:ms=>{now+=ms;},hold};
}

test('预算累计重试及缓存用量，去重回放并只提醒一次，超限后重启也须人工明确追加',async t=>{
	const {f,start,hold,samples,resume}=await budgetFixture(t);
	const dev=await start();
	dev.step(100000,'first');
	dev.step(100000,'first');
	dev.emit('assistant/message',{usage:{inputTokens:200000,outputTokens:1}},{surfaceOp:{op:'replace'}});
	assert.deepEqual(await dev.next(),{kind:'enter',messages:[]});
	dev.emit('assistant/attempt',{stream:[{chunk:{usage:{inputTokens:2,outputTokens:1}}},
		{chunk:{usage:{inputTokens:19000,cacheReadTokens:70000,outputTokens:1000}}}]});
	const warning=await dev.next();
	assert.equal(warning.kind,'enter');
	assert.match(warning.messages[0].content[0].text,/停止重复探索/);
	assert.deepEqual((await dev.next()).messages,[]);
	assert.deepEqual(samples().map(s=>s.card.tokens),[100000,190000]);
	dev.step(70000);
	const actions=await Promise.all([dev.next(),dev.next()]);
	assert.ok(actions.every(a=>a.kind==='reject'));
	const item=hold();
	assert.equal(item.ref.humanOnly,true);
	assert.equal(item.ref.deliveryBudget.reason,'phase-tokens');
	assert.equal(item.ref.deliveryBudget.phase.steps,3);
	assert.equal(Object.keys(f.state.inbox).length,1);
	assert.deepEqual(await f.service.autoAnswerDecisions(),[]);
	await f.send('inbox.ack',{itemId:item.id,disposition:'read'});
	await f.restart();
	assert.equal(hold().id,item.id);
	assert.equal(waitingForHumanAction(f.state,f.task()),true);
	for (const reason of ['pmo_recover','startup_resume','thread_reply'])
		assert.equal(canDeliverWake(f.state,{memberId:'dev',taskId:f.task().id,projectId,reason}),false);
	await assert.rejects(f.submit(),/预算/);
	assert.equal((await f.memberAct('dev','submit',{summary:'绕过暂停',artifacts:files})).error.code,'E_BLOCKED');
	const answer={itemId:item.id,answers:[{id:'q1',value:extendBudget}]};
	await assert.rejects(f.send('decision.answer',answer,'dev'));
	await assert.rejects(f.send('decision.answer',{itemId:item.id,answers:[{id:'q1',value:'收到'}]}));
	await assert.rejects(f.send('inbox.ack',{itemId:item.id,disposition:'dismiss'}));
	await assert.rejects(f.send('inbox.ack',{itemId:item.id,disposition:'done',decision:answer}));
	const resumed=await resume('dev');
	resumed.step(1000);
	assert.deepEqual(await resumed.next(),{kind:'enter',messages:[]});
	assert.equal(samples().at(-1).card.tokens,1000);
	assert.equal(samples().at(-1).cycle,item.id);
	await f.submit();
	assert.equal(f.task().reviewTargetId,'qa');
	await assert.rejects(f.act('accept','dev',{checks}));
});

test('验收和退修各自计阶段预算，整卡跨成员、轮次及重启累计，超限不可放宽 QA',async t=>{
	const {f,start,samples,hold,resume}=await budgetFixture(t);
	const dev=await start();
	dev.step(200000);
	await dev.next();
	await f.submit();
	const qa=await start('qa');
	qa.step(130000);
	assert.match((await qa.next()).messages[0].content[0].text,/证据不足不能通过/);
	assert.equal(samples().at(-1).phase.tokens,130000);
	assert.equal(samples().at(-1).card.tokens,330000);
	await f.reject();
	await f.restart();
	const repair=await start();
	repair.step(210000);
	assert.equal((await repair.next()).kind,'enter');
	assert.equal(samples().at(-1).phase.tokens,210000);
	await f.submit();
	const retry=await start('qa');
	retry.step(60000);
	assert.equal((await retry.next()).kind,'reject');
	assert.equal(hold().ref.deliveryBudget.reason,'card-tokens');
	assert.equal(hold().ref.deliveryBudget.phase.tokens,60000);
	assert.equal(hold().ref.deliveryBudget.card.tokens,600000);
	await assert.rejects(f.act('accept','qa',{checks}),/预算/);
	assert.equal(f.task().status,'pending_acceptance');
	assert.deepEqual(f.task().qaSuite,seal);
	const resumed=await resume('qa');
	resumed.step(100);
	assert.equal((await resumed.next()).kind,'enter');
	assert.equal(samples().at(-1).card.tokens,100);
	assert.equal(samples().at(-1).limits.stage,'review');
	assert.equal(f.task().status,'pending_acceptance');
	assert.deepEqual(f.task().qaSuite,seal);
});

test('预算回执单次写入失败也先暂停，不能把未记录用量当作可用额度',async t=>{
	const {f,start,samples,hold}=await budgetFixture(t);
	const dev=await start();
	const {ledger}=f.service;
	const append=ledger.append.bind(ledger);
	ledger.append=async event=>{
		if(event.type==='delivery/budget-sample') {
			ledger.append=append;
			throw new Error('simulated interrupted receipt');
		}
		return append(event);
	};
	dev.step(100);
	assert.equal((await dev.next()).kind,'reject');
	assert.deepEqual(samples(),[]);
	assert.equal(hold().ref.deliveryBudget.reason,'record');
	await f.restart();
	assert.equal(hold().ref.humanOnly,true);
});

test('提供方缺失用量时仍按步骤停机，重启和新回合不重置次数',async t=>{
	const {start,f,hold}=await budgetFixture(t);
	const dev=await start();
	for(let i=0;i<11;i++) dev.emit('assistant/attempt');
	assert.equal((await dev.next()).kind,'enter');
	await f.restart();
	const resumed=await start();
	resumed.emit('assistant/message');
	assert.equal((await resumed.next()).kind,'reject');
	const receipt=hold().ref.deliveryBudget;
	assert.equal(receipt.reason,'phase-steps');
	assert.equal(receipt.phase.missing,12);
	assert.equal(receipt.phase.tokens,0);
});

test('非交付成员、未送达、伪造来源、混合人类消息和多卡回合均不归账或终止',async t=>{
	const {start,hold,samples}=await budgetFixture(t);
	for (const dev of [await start('biz'),await start('qa')]) {
		dev.step(800000);
		assert.equal((await dev.next()).kind,'enter');
	}
	for(const options of [{delivered:false},{senderSessionId:'s-lead'},{mixed:true},{many:true}]) {
		const dev=await start('dev',options);
		if(options.mixed) dev.emit('user/message',{source:{kind:'user'},content:'人工附言'});
		if(options.many) dev.emit('tool/call',{name:'team',arguments:{taskIds:['tsk_other']}});
		dev.step(800000);
		assert.equal((await dev.next()).kind,'enter');
	}
	assert.deepEqual(samples(),[]);
	assert.equal(hold(),undefined);
});

test('推理超时只取消当前受管请求，保留收件箱；有新消息或已结束的推理不受影响',async t=>{
	const {start,advance,budget,hold}=await budgetFixture(t);
	const calls=[];
	for (const guard of ['inbox','finish','active']) {
		const {context}=await start();
		const cancelled=Promise.withResolvers();
		context.agent.cancel=(...args)=>{calls.push(args);cancelled.resolve();};
		advance(240001);
		budget.request(context);
		if (guard==='inbox') context.agent.inbox={nextTurn:[{role:'user'}]};
		if (guard==='finish') budget.finish(context);
		if (guard!=='active') {
			await new Promise(resolve=>setTimeout(resolve,10));
			assert.equal(hold(),undefined);
			assert.equal(calls.length,0);
			continue;
		}
		let timer;
		try {
			await Promise.race([cancelled.promise,new Promise((_,reject)=>{
				timer=setTimeout(()=>reject(new Error('未收到预算超时取消')),3000);
			})]);
		} finally {clearTimeout(timer);}
	}
	assert.equal(calls.length,1);
	assert.equal(calls[0][0].kind,'hook');
	assert.deepEqual(calls[0][1],{keepInbox:true});
	assert.equal(hold().ref.deliveryBudget.reason,'phase-time');
});

const probeDelays=[10,40];
async function progressFixture(t,{spares=['next'],changed=0,unknown=false,tokens=2300}={}) {
	const fixture=await budgetFixture(t,{spares,changed,probeDelays});
	const {f,start,budget}=fixture;
	if (unknown) f.write('outside.txt','unrelated private text');
	const dev=await start();
	if (tokens!==null) dev.step(tokens);
	assert.equal((await dev.next()).kind,'enter');
	const calls=[];
	const controller=new AbortController();
	dev.context.signal=controller.signal;
	dev.context.agent.cancel=(cause,options)=>{
		calls.push([cause,options]);
		controller.abort(cause);
	};
	const inspections=()=>f.service.ledger.events.filter(e=>e.type==='delivery/progress-inspected');
	const assignments=()=>f.service.ledger.events.filter(e=>e.type==='task/assigned' && e.payload.progressRecovery);
	const waitForChecks=async(cancel=false)=>{
		await t.waitFor(()=>{
			assert.equal(inspections().length,2);
			if (cancel) assert.equal(calls.length,1);
		},{interval:10,timeout:5000});
	};
	budget.request(dev.context);
	return {...fixture,calls,dev,inspections,assignments,waitForChecks};
}

test('两次间隔检查均无产出才取消，原回合结束后再交接，新人重新认领，预算与独立验收不重置',async t=>{
	const {f,budget,dev,calls,inspections,assignments,waitForChecks,start,samples,hold}=await progressFixture(t);
	const before=f.task();
	await waitForChecks(true);
	assert.deepEqual(inspections().map(e=>[e.payload.status,e.payload.changed]),[['unchanged',0],['unchanged',0]]);
	const [first,second]=inspections();
	assert.ok(second.at-first.at>=probeDelays[1]-probeDelays[0]);
	const [[cause,options]]=calls;
	assert.equal(cause.kind,'hook');
	assert.equal(typeof cause.reason,'string');
	assert.deepEqual(options,{keepInbox:true});
	assert.deepEqual(assignments(),[]);
	assert.equal(f.task().assigneeId,'dev');
	budget.finish(dev.context);
	// DSH persists a fresh AgentCancelCause nested in TurnEndReason.aborted.
	await dev.emit('turn/end',{reason:{kind:'aborted',reason:{...cause}}});
	assert.equal(assignments().length,1);
	const [event]=assignments();
	assert.equal(event.payload.releasedBy,'dev');
	assert.equal(event.payload.assigneeId,'next');
	assert.equal(event.payload.progressRecovery,true);
	await f.restart();
	assert.equal(f.task().status,'pending');
	assert.equal(f.task().revision,before.revision+1);
	assert.equal(f.task().assigneeId,'next');
	assert.equal(f.task().deliveryBase,before.deliveryBase);
	assert.deepEqual(f.task().writeScopes,files);
	const plans=planWakes(f.state,{event});
	assert.deepEqual(plans.map(w=>[w.reason,w.memberId]),[['task_assigned','next']]);
	assert.match(describeWake(plans[0],f.state),/阶段交接.*预算沿用.*独立 QA/);
	await assert.rejects(f.act('claim','dev'));
	await f.act('claim','next');
	const next=await start('next');
	next.step(1700);
	assert.equal((await next.next()).kind,'enter');
	const [original,resumed]=samples();
	for (const scope of ['phase','card']) {
		assert.equal(resumed[scope].at,original[scope].at);
		assert.equal(resumed[scope].tokens,4000);
		assert.equal(resumed[scope].steps,2);
	}
	assert.equal(hold(),undefined);
	f.implement();
	await f.submit();
	assert.equal(f.task().reviewTargetId,'qa');
	assert.deepEqual(f.task().claimHistory,['dev','next']);
});

test('保护已有改动和无法核实的工作区，无可用工程师时不误派给 QA 或业务分析师',async t=>{
	for (const [status,changed,options,name] of [
		['partial',1,{changed:1}],['both',2,{changed:2}],['unverifiable',null,{unknown:true}],
		['unchanged',0,{spares:[]},'无空闲工程师'],
		['unchanged',0,{spares:['next','third']},'候选人并列'],
		['unchanged',0,{tokens:220000},'余量不足以换人'],
		['unchanged',0,{tokens:null},'尚无计量回执时可查成果，不得换人重置预算'],
	]) await t.test(name??status,async t=>{
		const {f,dev,budget,inspections,waitForChecks,calls,assignments,hold}=await progressFixture(t,options);
		await waitForChecks();
		assert.deepEqual(inspections().map(e=>[e.payload.status,e.payload.changed]),[[status,changed],[status,changed]]);
		assert.doesNotMatch(JSON.stringify(inspections()),/unrelated private text|export function double/);
		assert.deepEqual(calls,[]);
		assert.deepEqual(assignments(),[]);
		assert.equal(f.task().assigneeId,'dev');
		assert.equal(hold(),undefined);
		budget.finish(dev.context);
		const hint=(await dev.next()).messages[0].content[0].text;
		assert.match(hint,({partial:/保留已有成果/,both:/team submit/,unverifiable:/核对基线/,unchanged:/停止重复探索/})[status]);
		assert.deepEqual((await dev.next()).messages,[]);
	});
});

test('推理已结束或有新消息时停用检查，取消后有新成果或非 hook 结束时不再交接',async t=>{
	for (const guard of ['finish','inbox','patch','late-inbox','completed','user','other-hook']) await t.test(guard,async t=>{
		const {f,budget,dev,waitForChecks,calls,assignments,inspections}=await progressFixture(t);
		if (guard==='finish' || guard==='inbox') {
			if (guard==='finish') budget.finish(dev.context);
			else dev.context.agent.inbox={nextTurn:[{role:'user'}]};
			await new Promise(resolve=>setTimeout(resolve,probeDelays[1]+50));
			assert.deepEqual(inspections(),[]);
			assert.deepEqual(calls,[]);
		} else {
			await waitForChecks(true);
			if (guard==='patch') f.implement();
			if (guard==='late-inbox') dev.context.agent.inbox={nextStep:[{role:'user'}]};
			const cause=guard==='user'?{kind:'user'}:guard==='other-hook'?{kind:'hook',reason:'其它插件'}:calls[0][0];
			await dev.emit('turn/end',{reason:guard==='completed'?{kind:'completed'}:{kind:'aborted',reason:cause}});
		}
		assert.deepEqual(assignments(),[]);
		assert.equal(f.task().assigneeId,'dev');
		assert.equal(f.task().status,'in_progress');
	});
});

test('单卡讨论计入整卡额度，支持者的并发消息不占用独立 QA 的阶段额度',async t=>{
	const {start,f,samples,hold}=await budgetFixture(t);
	await f.submit();
	const qa=await start('qa');
	const dev=await start('dev',{plan:{reason:'thread_reply'}});
	const lead=await start('lead',{plan:{reason:'thread_reply'}});
	qa.step(60000);
	dev.step(300000);
	lead.step(250000);
	assert.equal((await dev.next()).kind,'enter');
	assert.equal((await lead.next()).kind,'enter');
	assert.equal((await qa.next()).kind,'reject');
	assert.deepEqual(samples().map(s=>s.card.tokens),[60000,360000,610000]);
	assert.equal(hold().ref.deliveryBudget.phase.tokens,60000);
	assert.equal(hold().ref.memberId,'qa');
});

test('进程重启后，首步已投递的单卡消息不能越过整单时间上限',async t=>{
	const {start,advance,hold,f}=await budgetFixture(t);
	const initial=await start();
	initial.step(1000);
	await initial.next();
	await f.restart();
	advance(540001);
	const second=await start('dev',{defer:true});
	assert.equal((await second.next([second.wake,{source:{kind:'user'}}])).kind,'enter');
	assert.equal((await second.next([second.wake])).kind,'reject');
	assert.equal(hold().ref.deliveryBudget.reason,'card-time');
});

test('同一原卡的 PMO 补派不重置或绕过预算，来源不同、无回执、其它消息仍隔离',async t=>{
	const {f,start,hold,samples}=await budgetFixture(t);
	const twice=async(dev,id,reason='pmo_dispatch',senderSessionId='s-host')=>{
		const msg={id,source:{kind:'agent-message',senderSessionId}};
		if(reason) await f.service.recordWake('dev',{ok:true,taskId:f.task().id,messageId:id,reason,planKey:id},projectId);
		const action=await dev.next([msg]);
		if(action.kind==='enter')dev.emit('user/message',msg);
		return action.kind;
	};
	for (const [id,reason,parent] of [['missing',null],['other','thread_reply'],['unauthorized','pmo_dispatch','s-other']]) {
		const dev=await start();
		assert.equal(await twice(dev,id,reason,parent),'enter');
		dev.step(470000);
		assert.equal((await dev.next()).kind,'enter');
	}
	assert.deepEqual(samples(),[]);
	const dev=await start();
	dev.step(90000);
	assert.equal(await twice(dev,'late-nudge'),'enter');
	dev.step(170001);
	assert.equal(await twice(dev,'one-more'),'reject');
	assert.deepEqual(samples().map(s=>s.phase.tokens),[90000,260001]);
	assert.equal(hold().ref.deliveryBudget.reason,'phase-tokens');
	assert.equal(hold().ref.deliveryBudget.phase.steps,2);
});

test('首交收尾只凭当前版本的真实自查激活，跨回合保留整卡额度和独立验收时间',async t=>{
	const {f,start,advance,hold,samples}=await budgetFixture(t);
	const dev=await start();
	dev.step(90000);
	await dev.next();
	assert.equal(samples().at(-1).limits.phase.ms,240000);
	f.service.delivery.entry(f.task(),'s-dev').preview={failed:true};
	advance(210000);
	const handoff=await dev.next();
	assert.match(handoff.messages[0].content[0].text,/进入交单收尾/);
	dev.step(190000);
	advance(35000);
	assert.equal((await dev.next()).kind,'enter');
	const usage=samples().at(-1);
	assert.equal(usage.limits.phase.ms,360000);
	assert.deepEqual(usage.limits.review,{ms:150000,tokens:170000,steps:8});
	assert.deepEqual(usage.limits.card,{ms:540000,tokens:600000,steps:28});
	assert.equal(hold(),undefined);
	await f.restart();
	const resumed=await start();
	assert.equal((await resumed.next()).kind,'enter');
	await f.submit();
	const qa=await start('qa');
	qa.step(90000);
	assert.equal((await qa.next()).kind,'enter');
	assert.deepEqual(samples().at(-1).limits.phase,usage.limits.review);
	assert.equal(samples().at(-1).card.tokens,370000);
});

test('修复不得占用复验保底，超限只归档一次且重启保留回执，不产生交单或验收',async t=>{
	const {f,start,hold}=await budgetFixture(t);
	const dev=await start();
	dev.step(245000);
	await dev.next();
	await f.submit();
	const qa=await start('qa');
	qa.step(155000);
	await qa.next();
	await f.reject();
	let calls=0;
	const repair=await start();
	f.service.reviewRuns.snapshot=async (task,{agent,stage,reason,cycle})=>{
		calls++;
		assert.equal(agent.id,'s-dev');
		assert.equal(reason,'reserve-tokens');
		assert.equal(stage,'build');
		assert.equal(cycle,'initial');
		assert.ok(hold());
		return {status:'verified',message:'候选已保存，仍需复验。'};
	};
	repair.step(155000);
	const next=await Promise.all([repair.next(),repair.next()]);
	assert.deepEqual(next.map(step=>step.kind),['reject','reject']);
	for(let i=0;i<80 && !hold()?.ref.deliveryBudget.candidate;i++) await new Promise(resolve=>setTimeout(resolve,5));
	assert.equal(calls,1);
	assert.equal(hold().ref.deliveryBudget.candidate.status,'verified');
	assert.equal(hold().ref.deliveryBudget.reason,'reserve-tokens');
	await f.restart();
	assert.match(hold().ref.questions[0].text,/候选已保存/);
	assert.equal(f.task().status,'in_progress');
	assert.equal(f.task().reviewRound,1);
	await assert.rejects(f.submit(),/预算/);
});

test('模型自报已测试不能换取交单额度，存档异常不会解除暂停',async t=>{
	const {start,hold,f}=await budgetFixture(t);
	const dev=await start();
	f.service.reviewRuns.snapshot=async()=>{throw Error('private diagnostic');};
	dev.emit('tool/call',{name:'team',arguments:{action:'submit',taskId:f.task().id}});
	dev.step(260000);
	assert.equal((await dev.next()).kind,'reject');
	for(let i=0;i<80 && !hold()?.ref.deliveryBudget.candidate;i++) await new Promise(resolve=>setTimeout(resolve,5));
	assert.equal(hold().ref.deliveryBudget.candidate.status,'unavailable');
	assert.doesNotMatch(JSON.stringify(hold()),/private diagnostic/);
	assert.equal(hold().ref.deliveryBudget.reason,'phase-tokens');
});

test('本人本卡请求人工裁决成功后结束当前推理，不能拦截在途消息或已答复的回合',async t=>{
	const {f,start,hold}=await budgetFixture(t);
	await f.submit();
	const qa=await start('qa');
	const ask={source:'team',taskId:f.task().id,title:'需要核对规则',decisionType:'human',
		questions:[{id:'q1',text:'请明确允许的边界。'}]};
	const call=()=>qa.emit('tool/call',{name:'team',arguments:{action:'askHuman',...ask},callId:'q'});
	const response=value=>qa.emit('tool/result',{message:{toolCallId:'q',content:[{text:JSON.stringify(value)}]}});
	qa.step(1000);
	call();
	response({ok:true,item:{id:'nonexistent'}});
	assert.equal((await qa.next()).kind,'enter');
	const {item}=await f.service.requestDecision({projectId,actor:{kind:'agent',memberId:'qa'}},ask);
	call();
	response({ok:false,item});
	assert.equal((await qa.next()).kind,'enter');
	call();
	response({ok:true,item});
	qa.context.agent.inbox={nextTurn:[{}]};
	assert.equal((await qa.next()).kind,'enter');
	qa.context.agent.inbox={};
	assert.equal((await qa.next()).kind,'reject');
	assert.equal(hold(),undefined);
	assert.equal(f.task().status,'pending_acceptance');
	await f.send('decision.answer',{itemId:item.id,answers:[{id:'q1',value:'需要保留'}]});
	assert.equal((await qa.next()).kind,'enter');
});

test('首交自查失败，最后一条消息超出收尾额度且没有下一步，回合结束仍暂停并只保存一次',async t=>{
	const {f,start,hold,samples,advance}=await budgetFixture(t);
	const dev=await start();
	let saved=0;
	f.service.reviewRuns.snapshot=async(task,{agent,reason,stage,cycle})=>{
		assert.equal(agent,dev.context.agent);
		assert.equal(task.id,f.task().id);
		assert.deepEqual([reason,stage,cycle],['phase-tokens','build','initial']);
		++saved;
		return {status:'verified',message:'已保留候选，仍须独立复验。'};
	};
	dev.step(230000);
	await dev.next();
	dev.emit('tool/call',{name:'team',arguments:{action:'submit',taskId:f.task().id}});
	f.service.delivery.entry(f.task(),'s-dev').preview={failed:true};
	dev.step(150001,'last');
	dev.step(150001,'last');
	const finish=()=>dev.emit('turn/end',{reason:{kind:'completed'}});
	const ended=finish();
	advance(540001); // receipt latency is not inference time
	await Promise.all([ended,finish()]);
	assert.deepEqual(samples().map(s=>s.phase.tokens),[230000,380001]);
	assert.equal(hold().ref.deliveryBudget.reason,'phase-tokens');
	assert.equal(hold().ref.deliveryBudget.limits.phase.tokens,380000);
	assert.equal(hold().ref.deliveryBudget.phase.steps,2);
	assert.equal(Object.keys(f.state.inbox).length,1);
	for (let i=0;i<80 && !hold()?.ref.deliveryBudget.candidate;i++) await new Promise(resolve=>setTimeout(resolve,5));
	assert.equal(saved,1);
	assert.equal(hold().ref.deliveryBudget.candidate.status,'verified');
	await f.restart();
	assert.equal(hold().ref.deliveryBudget.reason,'phase-tokens');
	assert.equal(f.task().status,'in_progress');
	await assert.rejects(f.submit(),/预算/);
});

test('末步结算按已完成的原任务和原阶段生效，正常交单、退回和新回合不受旧回合影响',async t=>{
	const {f,start,hold,samples}=await budgetFixture(t);
	const dev=await start();
	dev.step(260001);
	await f.submit();
	await dev.emit('turn/end',{reason:{kind:'completed'}});
	assert.equal(hold(),undefined);
	const qa=await start('qa');
	qa.step(170001);
	await f.reject();
	await qa.emit('turn/end',{reason:{kind:'completed'}});
	assert.equal(hold(),undefined);
	const repair=await start();
	repair.step(170001);
	const old=repair.emit('turn/end',{reason:{kind:'completed'}});
	repair.emit('turn/start',{turn:repair.context.turn+1});
	await old;
	assert.equal(hold(),undefined);
	assert.equal(samples().at(-1).card.tokens,600003);
});

test('末步完成后只按结束时刻检查超时，不把账本写入等待算作本轮耗时',async t=>{
	const {start,hold,advance}=await budgetFixture(t);
	const dev=await start();
	dev.step(3000);
	advance(239999);
	const ended=dev.emit('turn/end',{reason:{kind:'completed'}});
	advance(5);
	await ended;
	assert.equal(hold(),undefined);
	const again=await start();
	again.step(1);
	await again.emit('turn/end',{reason:{kind:'completed'}});
	assert.equal(hold().ref.deliveryBudget.reason,'phase-time');
});

test('取消、错误、无用量回合及末步后混入别卡或人工消息不自动暂停',async t=>{
	const {start,hold,budget}=await budgetFixture(t);
	for (const guard of ['error','interrupted','none','other','user','inbox','empty']) {
		const dev=await start();
		budget.request(dev.context);
		budget.finish(dev.context);
		if (guard!=='empty') dev.step(400000);
		if (guard==='other') dev.emit('tool/call',{name:'team',arguments:{taskId:'other'}});
		if (guard==='user') dev.emit('user/message',{source:{kind:'user'}});
		if (guard==='inbox') dev.context.agent.inbox={nextTurn:[{role:'user'}]};
		const kind=['error','interrupted'].includes(guard)?guard:'completed';
		await dev.emit('turn/end',guard==='none'?{}:{reason:{kind}});
		assert.equal(hold(),undefined,guard);
	}
});

test('验收末步超限，已有本卡待决或本回合收到人工答复时不追加预算问题',async t=>{
	const {f,start,hold}=await budgetFixture(t);
	await f.submit();
	const ask={source:'team',taskId:f.task().id,title:'核对独立预期',decisionType:'human',
		questions:[{id:'q1',text:'请明确允许的边界。'}]};
	const qa=await start('qa');
	qa.step(170001);
	const {item}=await f.service.requestDecision({projectId,actor:{kind:'agent',memberId:'qa'}},ask);
	await qa.emit('turn/end',{reason:{kind:'completed'}});
	assert.equal(hold(),undefined);
	const second=await start('qa');
	second.step(1);
	await f.send('decision.answer',{itemId:item.id,answers:[{id:'q1',value:'保留'}]});
	await second.emit('turn/end',{reason:{kind:'completed'}});
	assert.equal(hold(),undefined);
	const fresh=await start('qa');
	fresh.step(1);
	await fresh.emit('turn/end',{reason:{kind:'completed'}});
	assert.equal(hold().ref.deliveryBudget.reason,'phase-tokens');
	assert.equal(hold().ref.deliveryBudget.limits.stage,'review');
});

test('首交失败后成员在额度内结束且无后续回合，原截止时间仍能触发暂停，不自动消费新步骤',async t=>{
	const {f,start,hold,samples,advance}=await budgetFixture(t);
	const dev=await start();
	f.service.delivery.entry(f.task(),'s-dev').firstDiagnosis=true;
	dev.step(372954);
	await dev.next();
	assert.equal(samples().at(-1).limits.phase.ms,360000);
	advance(359970);
	await dev.emit('turn/end',{reason:{kind:'completed'}});
	assert.equal(hold(),undefined);
	advance(40);
	for (let i=0;i<80 && !hold();i++) await new Promise(resolve=>setTimeout(resolve,5));
	assert.equal(hold().ref.deliveryBudget.reason,'phase-time');
	assert.equal(samples().length,1);
});

test('新的执行回合撤销旧回合的自查超时检查',async t=>{
	const {f,start,hold,advance}=await budgetFixture(t);
	const dev=await start();
	f.service.delivery.entry(f.task(),'s-dev').preview={failed:true};
	dev.step(120000);
	await dev.next();
	advance(359970);
	await dev.emit('turn/end',{reason:{kind:'completed'}});
	dev.emit('turn/start',{turn:dev.context.turn+1});
	advance(40);
	await new Promise(resolve=>setTimeout(resolve,70));
	assert.equal(hold(),undefined);
});
