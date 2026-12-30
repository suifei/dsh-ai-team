import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createDeliveryToolScope, createTeamTool} from '../lib/host/member-tools.js';
import {describeWake} from '../lib/host/waker.js';

function fixture() {
	const task={id:'t',number:1,projectId:'p',status:'pending',title:'修复 parse',revision:1,
		assigneeId:'dev',ownerId:'lead',codeDelivery:true,deliveryBase:'a'.repeat(40),deliveryDepth:'checked',
		writeScopes:['code.js','spec.js'],qaRequired:true,qaChecklist:['核对边界'],resultDefinition:'核对 parse。'};
	const agent=(id,duty)=>({id,name:id,kind:'agent',duty,status:'running',sessionId:'s'+id});
	const state={hostSessionId:'host',projects:{p:{id:'p',status:'active',ownerMemberId:'lead'}},
		members:{dev:agent('dev','executor'),qa:agent('qa','qa')},tasks:{t:task},threads:{},inbox:{}};
	const plan={file:'code.js',test:'spec.js',fn:'parse',count:20};
	return {task,state,plan};
}

test('预留成员只在宿主明确启用且未绑定时提前收起工具，不变更绑定或越权替换会话',()=>{
	const {state,task}=fixture();
	const masks=createDeliveryToolScope();
	let active=0;
	const agent={id:'next',ctx:{tools:{restrict(){active++;return ()=>active--;}}}};
	const begin=early=>masks.begin(agent,state,task,'dev',early);
	begin(true);
	assert.equal(active,0);
	delete state.members.dev.sessionId;
	begin();
	assert.equal(active,0);
	begin(true);
	assert.equal(active,1);
	assert.equal(state.members.dev.sessionId,undefined);
	masks.dispose();
	assert.equal(active,0);
	state.members.dev.kind='human';
	begin(true);
	assert.equal(active,0);
});

test('认领提供当前源码位置和测试锚点，超长文件标明省略，基线不符不提供旧源码',async t=>{
	const {state,task,plan}=fixture();
	const root=await mkdtemp(join(tmpdir(),'claim-inputs-'));
	t.after(()=>rm(root,{force:true,recursive:true}));
	state.projects.p.workspacePath=root;
	const file='// context\n'.repeat(910)+'export function parse(x) {return x;}\n';
	const spec='// context\n'.repeat(300)+'test("parse",()=>{\n  parse(4);\n});\ntest("other",()=>{});';
	await writeFile(join(root,plan.file),file);
	await writeFile(join(root,plan.test),spec);
	const base={name:plan.file,sha256:createHash('sha256').update(file).digest('hex')};
	const tool=createTeamTool({getState:()=>state,dispatch:async()=>{task.status='in_progress';return {task};},
		getDelivery:()=>({baseline:()=>base}),getReviewRuns:()=>({contract:()=>plan})});
	const claim=()=>tool.execute({action:'claim',taskId:task.id,expectedRevision:task.revision},{agent:{id:'sdev'}});
	const got=await claim();
	assert.equal(got.ok,true);
	assert.equal(got.inputs[0].targetLine,911);
	assert.equal(got.inputs[0].partial,true);
	assert.equal(got.inputs[0].text,file.split('\n').slice(got.inputs[0].line-1).join('\n'));
	assert.match(got.inputs[1].sample.text,/parse\(4\)/);
	assert.doesNotMatch(got.inputs[1].sample.text,/other/);
	await writeFile(join(root,plan.file),'changed');
	assert.equal((await claim()).inputs,undefined);
});

test('已交给本轮独立验收人的差异仅省略重复展示，实际执行与失败证据、手动刷新、版本变化不受影响',async()=>{
	const {state,task,plan}=fixture();
	Object.assign(task,{status:'pending_acceptance',reviewTargetId:'qa',evidence:task.writeScopes.map(label=>({label,kind:'artifact'}))});
	const wake={reason:'review_requested',taskId:'t',memberId:'qa',projectId:'p'};
	const diff='+ export function parse(x) {return 4;}\n';
	const prompt=describeWake(wake,state,{contract:plan,reusable:'history',reviewDiff:diff});
	assert.match(prompt,/不重复加载 skill/);
	assert.match(prompt,/无需重读/);
	const message={id:'m',source:{kind:'agent-message',senderSessionId:'host'},content:[{type:'text',text:prompt}]};
	const session={surface:{nodes:[1]},snapshotEvents:()=>[{seq:0,type:'turn/start',data:{turn:1}},{seq:1,type:'user/message',data:message}]};
	let executions=0;
	const result={ok:true,hint:'核对失败',failures:[{index:5}],scope:{ok:true,changed:task.writeScopes,diff}};
	const tool=createTeamTool({getState:()=>state,getEvents:()=>[{type:'wake/delivered',payload:{...wake,messageId:'m'}}],
		getReviewRuns:()=>({execute:()=>{executions++;return result;}})});
	async function verify(refresh=false){
		const args={action:'checkpoint',taskId:'t',query:'verify',expectedRevision:1,refresh};
		const got=await tool.execute(args,{agent:{id:'sqa',session},turn:1});
		assert.equal(got.scope.diff,result.scope.diff);
		return JSON.parse(tool.output.render(args,got)[0].text);
	}
	const compact=await verify();
	assert.equal(compact.scope.diff,undefined);
	message.content.unshift({type:'text',text:'Agent lead sent a message: '});
	assert.equal((await verify()).scope.diff,undefined);
	assert.deepEqual(compact.failures,result.failures);
	assert.deepEqual(compact.scope.changed,task.writeScopes);
	assert.equal((await verify(true)).scope.diff,diff);
	result.scope.diff=diff+'+ change';
	assert.equal((await verify()).scope.diff,result.scope.diff);
	result.scope.diff=diff;
	message.source.senderSessionId='other';
	assert.equal((await verify()).scope.diff,diff);
	message.source.senderSessionId='host';
	session.surface.nodes=[];
	assert.equal((await verify()).scope.diff,diff);
	assert.equal(executions,6);
});

import {compactRepeatedRead,deliveryLimits,budgetStatus} from '../lib/host/delivery-budget.js';

test('复杂度区分小卡、退修及多依赖卡，独立验收切换阶段但不重置整单用量',()=>{
	const {task}=fixture();
	task.deliveryDepth='focused';
	const small=deliveryLimits(task);
	const repair=deliveryLimits({...task,reviewRound:1});
	assert.equal(small.tier,'focused');
	assert.equal(repair.tier,'checked');
	for (const extra of [{blockedBy:['other']},{writeScopes:['x','y','z']},{qaChecklist:Array(5).fill('test')}]){
		const large=deliveryLimits({...task,...extra});
		assert.equal(large.tier,'extended');
		for (const key of ['ms','tokens','steps']) {
			assert.ok(small.phase[key]<repair.phase[key] && repair.phase[key]<large.phase[key]);
			assert.ok(small.card[key]<repair.card[key] && repair.card[key]<large.card[key]);
		}
	}
	const limits=deliveryLimits({...task,reviewRound:1,status:'pending_acceptance'});
	assert.equal(limits.stage,'review');
	assert.deepEqual(limits.card,repair.card);
	const usage={limits,card:{at:0,tokens:0,steps:0},phase:{at:limits.card.ms-1,tokens:0,steps:0}};
	assert.equal(budgetStatus(usage,limits.card.ms).reason,'card-time');
	assert.equal(budgetStatus(usage,limits.card.ms-1).deadline,limits.card.ms);
});

test('同一轮仅折叠仍可见、范围和内容完全一致的大段读取，保留原事件与工具配对',()=>{
	const {task}=fixture();
	function read({oldVisible=true,change=false,offset=0,edit=false,isError=false,path='code.js',afterEnd=false}={}) {
		const events=[{type:'turn/start',seq:0,data:{turn:2}}],nodes=[],added=[];
		const body='sample text\n'.repeat(80);
		for (const id of ['one','two']){
			const args={path,offset:id==='one'?0:offset};
			events.push({type:'tool/call',seq:events.length,data:{name:'read',callId:id,arguments:JSON.stringify(args)}});
			const content=[{type:'text',text:body+(change&&id==='two'?'!':'')}];
			if (id==='two' || oldVisible) nodes.push(events.length);
			events.push({type:'tool/result',seq:events.length,surfaceOp:'append',data:{message:{toolCallId:id,isError,content}}});
			if (edit && id==='one') events.push({type:'tool/call',seq:events.length,data:{name:'edit'}});
		}
		if (afterEnd) events.push({type:'turn/end',seq:events.length,data:{turn:2}});
		const session={seq:events.length,surface:{nodes},snapshotEvents:()=>events,append:rows=>added.push(...rows)};
		assert.equal(compactRepeatedRead(session,1,task),undefined);
		const hit=compactRepeatedRead(session,2,task);
		assert.equal(added.length,hit?1:0);
		if (hit){
			const [[type,data,intent]]=added;
			assert.equal(type,'tool/result');
			assert.equal(data.message.toolCallId,'two');
			assert.deepEqual(intent.surfaceOp,{op:'replace',startSeq:4,endSeq:4});
			assert.equal(events[4].data.message.content[0].text,body);
			assert.match(data.message.content[0].text,/完全一致/);
		}
		return hit;
	}
	assert.deepEqual(read(),{first:2,duplicate:4});
	for (const arg of [{oldVisible:false},{change:true},{offset:1},{edit:true},{isError:true},{path:'unknown'},{afterEnd:true}])
		assert.equal(read(arg),undefined);
});
