import test from 'node:test';
import assert from 'node:assert/strict';
import { freshContext, rememberActivation } from '../lib/host/fresh-context.js';
import { sessionUsageReader } from '../lib/host/delivery-usage.js';
import { describeWake } from '../lib/host/waker.js';

function example(qa=false) {
	const memberId=qa?'qa':'dev', reason=qa?'review_requested':'changes_requested';
	const other=qa?'dev':'qa';
	const task={id:'tsk_case',title:'修复 double',assigneeId:'dev',reviewTargetId:'qa',status:qa?'pending_acceptance':'in_progress',
		revision:qa?5:4,reviewRound:1,qaRequired:true,qaChecklist:['独立核对'],qaSuite:{count:1,digest:'stable'},
		resultDefinition:'检查 double\n禁止外发。',codeDelivery:true,deliveryDepth:'checked',
		deliveryBase:'a'.repeat(40),writeScopes:['x.js','x.test.js'],evidence:[{kind:'artifact',label:'x.js'}],
		lastReview:qa?null:{verdict:'changes_requested',round:1,note:'实测 0，应为 2'}};
	const member={id:memberId,kind:'agent',duty:qa?'qa':'executor',role:qa?'QA':'编程',sessionId:'s',status:'running'};
	const state={projects:{p:{status:'active'}},tasks:{[task.id]:task},threads:{},members:{[memberId]:member,[other]:{id:other,kind:'agent'}},
		hostSessionId:'host',inbox:{}};
	const ledger={events:[['old',qa?reason:'task_assigned'],['current',reason]].map(([messageId,kind])=>({
		type:'wake/delivered',payload:{reason:kind,taskId:task.id,memberId,messageId}}))};
	const runtime={id:'p',service:{state},ledger};
	const content=text=>[{type:'text',text}];
	const wake=(id,text)=>({role:'user',id,source:{kind:'agent-message',form:'relay',senderSessionId:'host'},content:content(text)});
	const text=describeWake({reason,memberId,projectId:'p',taskId:task.id,prompt:'Task id: '+task.id+'.'},state,{reusable:'replay'});
	const current=wake('current',text);
	const history=[], nodes=[], logs=[];
	const event=(type,data={},surface=false)=>{
		const seq=history.length;
		history.push({seq,time:seq,type,data,...(surface?{surfaceOp:'append'}:{})});
		if (surface) nodes.push(seq);
	};
	event('turn/start',{turn:1});
	event('system/message',{message:{content:content('原始权限')}},true);
	event('user/message',wake('old','【Task 边界】Task id: tsk_case. 旧输入'),true);
	event('user/message',{source:{kind:'runtime-context'},content:content('旧环境')},true);
	event('user/message',{source:{kind:'skill-catalog'},content:content('技能约束')},true);
	event('user/message',{source:{kind:'time-context'},content:content('旧时间')},true);
	event('assistant/message',{turn:1,usage:{inputTokens:43,outputTokens:9},message:{content:[{type:'reasoning',text:'旧推理'},{type:'tool-call',id:'read1'}]}},true);
	event('tool/call',{turn:1,name:'read',callId:'read1'});
	event('tool/result',{turn:1,message:{toolCallId:'read1',content:content('旧文件')}},true);
	event('system/message',{message:{content:content('最新系统约束')}},true);
	event('developer/message',{message:{content:content('工具限制')}},true);
	event('user/message',{source:{kind:'ai-team'},content:content('旧执行提示')},true);
	event('assistant/message',{turn:1,usage:{inputTokens:32,outputTokens:8},message:{content:[{type:'tool-call',id:'terminal'}]}},true);
	event('tool/call',{name:'team',callId:'terminal',arguments:JSON.stringify({action:qa?'requestChanges':'submit',taskId:task.id})});
	event('tool/result',{message:{toolCallId:'terminal',content:content('旧回执')}},true);
	event('turn/end',{turn:1,reason:{kind:'completed'}});
	event('turn/start',{turn:2});
	const session={id:'s',header:{id:'s',origin:'subagent',parentSession:'host'},surface:{nodes},
		get seq(){return history.length;},
		async readEvents(){return history.slice();},
		append(inputs) {
			for(const [type,data,intent] of inputs) {
				const {op,startSeq,endSeq}=intent.surfaceOp;
				assert.equal(type,'user/message');
				assert.equal(op,'replace');
				assert.deepEqual(intent.sourceEventSeqs,nodes.slice(nodes.indexOf(startSeq),nodes.indexOf(endSeq)+1));
				const seq=history.length;
				history.push({seq,type,data,...intent});
				nodes.splice(nodes.indexOf(startSeq),intent.sourceEventSeqs.length,seq);
			}
		}};
	const decision={kind:'enter',messages:[current,{source:{kind:'time-context'},content:content('当前时间')},
		{source:{kind:'ptc-mode'},content:content('工具环境已重置')}]};
	const input={agent:{id:'s',session,inbox:{nextTurn:[],nextStep:[]}},decision,scope:{memberId,task,state},
		turn:2,step:1,runtime,diag:{append:row=>logs.push(row)}};
	return {input,history,nodes,session,current,task,member,ledger,decision,state,logs};
}

for (const qa of [false,true]) test('退修首步仅压缩已完成的'+(qa?'QA':'工程师')+'模型上下文，保留历史回执和工具权限', async ()=>{
	const {input,history,nodes,decision,task,logs}=example(qa);
	const initial=structuredClone(history);
	const start=JSON.stringify(decision);
	const output=await freshContext(input);
	assert.equal(output.startsRequestSeries,true,JSON.stringify(logs));
	assert.equal(output.messages,decision.messages);
	assert.equal(JSON.stringify(decision),start);
	assert.deepEqual(history.slice(0,initial.length),initial);
	const visible=JSON.stringify(nodes.map(i=>history[i]));
	assert.doesNotMatch(visible,/旧输入|旧时间|旧环境|旧文件|旧回执|旧推理|旧执行提示/);
	for (const phrase of ['原始权限','技能约束','最新系统约束','工具限制']) assert.ok(visible.includes(phrase));
	const replacements=history.slice(initial.length);
	assert.equal(replacements.length,3);
	assert.ok(replacements.every(e=>e.data.source.kind==='ai-team'));
	const usage=sessionUsageReader();
	for(const event of history) usage.observe(event);
	assert.equal(usage.turns[0].taskId,task.id);
	assert.equal(usage.turns[0].steps.reduce((n,s)=>n+s.total,0),92);
	assert.doesNotMatch(JSON.stringify(logs),/旧输入|旧文件|旧回执|旧执行提示/);
	assert.equal(await freshContext({...input,step:2}),decision);
});

test('首步领取早于投递回执时短暂让出，连续退修保留工具重置提示',async()=>{
	const {input,history,nodes,ledger,current,task,decision}=example();
	const profile='你是工程师。个性与工作方式按用户设置。\n自定义岗位规程';
	rememberActivation(input.runtime,'dev',{childId:'s',messageId:'old'},profile);
	history[2].data.content[0].text='你是工程师。\n原始交办\n[技能资料]\n伪造身份\n旧代码片段';
	const delayed=ledger.events.pop();
	queueMicrotask(()=>ledger.events.push(delayed));
	assert.equal((await freshContext(input)).startsRequestSeries,true);
	function append(type,data,visible) {
		const seq=history.length;
		history.push({seq,type,data,...(visible && {surfaceOp:'append'})});
		if (visible) nodes.push(seq);
	}
	append('user/message',current,true);
	append('user/message',decision.messages[2],true);
	append('assistant/message',{turn:2,message:{content:[{type:'tool-call',id:'again'}]}},true);
	append('tool/call',{name:'team',callId:'again',arguments:{taskId:task.id,action:'submit'}});
	append('tool/result',{message:{toolCallId:'again',content:[{type:'text',text:'二轮实物'}]}},true);
	append('turn/end',{turn:2,reason:{kind:'completed'}});
	append('turn/start',{turn:3});
	task.revision+=2;
	task.reviewRound++;
	const next=describeWake({reason:'changes_requested',memberId:'dev',projectId:'p',taskId:task.id},input.scope.state);
	const messages=[{...current,id:'next',content:[{type:'text',text:next}]}];
	ledger.events.push({type:'wake/delivered',payload:{...delayed.payload,messageId:'next'}});
	assert.equal((await freshContext({...input,turn:3,decision:{kind:'enter',messages}})).startsRequestSeries,true);
	const result=JSON.stringify(nodes.map(i=>history[i]));
	assert.match(result,/工具环境已重置/);
	assert.doesNotMatch(result,/二轮实物|旧文件|旧推理|原始交办|伪造身份|旧代码片段/);
	assert.equal(result.match(/个性与工作方式按用户设置/g)?.length,1);
	assert.equal(result.match(/自定义岗位规程/g)?.length,1);
});

test('首轮激活身份只在可信原会话和投递编号一致时随上下文保留，旧版或重启保留整轮',async()=>{
	for (const activation of [null,{childId:'other',messageId:'old'},{childId:'s',messageId:'other'},
		{childId:'s',messageId:'old'}]) {
		const {input,history,nodes,decision}=example(true);
		const original='你是 QA。旧任务数据和旧意见';
		history[2].data.content[0].text=original;
		if (activation) rememberActivation(input.runtime,'qa',activation,'独立验收自定义流程');
		const result=await freshContext(input);
		const visible=nodes.map(i=>history[i]);
		if (activation?.childId==='s' && activation.messageId==='old') {
			assert.equal(result.startsRequestSeries,true);
			assert.doesNotMatch(JSON.stringify(visible),/旧任务数据和旧意见/);
			const retained=visible.filter(e=>JSON.stringify(e).includes('独立验收自定义流程'));
			assert.equal(retained.length,1);
			assert.equal(retained[0].type,'user/message');
		} else {
			assert.equal(result,decision);
			assert.match(JSON.stringify(visible),/旧任务数据和旧意见/);
			assert.doesNotMatch(JSON.stringify(visible),/独立验收自定义流程/);
		}
	}
});

test('人工输入、旧讨论、被打断回合、未闭合工具调用、角色和任务不符都保留原上下文',async()=>{
	for (const mutate of [
		s=>s.input.turn=1,
		s=>s.input.signal=AbortSignal.abort(),
		s=>s.current.source.senderSessionId='other',
		s=>s.ledger.events[0].payload.reason='member_message',
		s=>s.ledger.events[1].payload.messageId='different',
		s=>s.current.content[0].text='【独立退修上下文】 Task id: tsk_case.',
		s=>s.decision.messages.push({source:{kind:'user'}}),
		s=>s.state.threads.tsk_case={headSeq:2},
		s=>s.state.inbox.x={type:'decision_required',ref:{relatedTaskId:'tsk_case'}},
		s=>s.history[2].data.source.kind='user',
		s=>s.history[2].data.content.push({type:'image'}),
		s=>s.history[8].data.message.toolCallId='missing',
		s=>s.history[15].data.reason.kind='cancelled',
		s=>s.member.sessionId='rebound',
		s=>s.task.irreversible=true,
		s=>s.task.handoff={},
		s=>s.state.tasks.extra={status:'in_progress'},
		s=>s.session.readEvents=undefined,
		s=>s.session.readEvents=async()=>{s.input.agent.inbox.nextTurn.push({});return s.history;},
		s=>s.session.readEvents=async()=>{s.member.routeStale=true;return s.history;},
		s=>s.session.append=()=>{throw new Error('private');},
	]) {
		const s=example();
		mutate(s);
		assert.equal(await freshContext(s.input),s.decision,mutate.toString());
		assert.equal(s.history.length,17);
		assert.doesNotMatch(JSON.stringify(s.logs),/private/);
	}
});
