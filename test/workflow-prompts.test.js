import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workflowNode, reviewStep, nodeText, transitionHint } from '../lib/host/workflow-prompts.js';
import { describeWake } from '../lib/host/waker.js';

function setup() {
	const task={id:'t',number:1,title:'修复 parse',assigneeId:'dev',ownerId:'lead',projectId:'p',
		revision:1,status:'pending',codeDelivery:true,deliveryBase:'a'.repeat(40),deliveryDepth:'checked',
		writeScopes:['src.js','test.js'],qaRequired:true,qaChecklist:['核对输出'],resultDefinition:'独立验证 parse。'};
	const member=(id,duty)=>({id,name:id,kind:'agent',role:duty,duty,status:'idle',sessionId:'s'+id});
	const state={projects:{p:{id:'p',ownerMemberId:'lead',status:'active',workspacePath:'/project'}},
		tasks:{t:task},members:{qa:member('qa','qa'),other:member('other','qa'),dev:member('dev','executor'),
			lead:member('lead','lead'),h:{id:'h',kind:'human'}},threads:{},inbox:{}};
	const event=(reason,memberId)=>({projectId:'p',taskId:'t',memberId,reason,prompt:'历史通用操作'});
	return {state,task,event,select:(...args)=>workflowNode(event(...args),state)};
}

test('one live node at a time, same member retains identity across assignment, review and handoff',()=>{
	const {task,state,select,event}=setup();
	const expect=(reason,actor,key)=>{
		const n=select(reason,actor);
		assert.equal(n.key,key);
		assert.ok(n.input && n.output);
		assert.ok(nodeText(n).includes(n.actor));
	};
	expect('task_assigned','dev','claim');
	expect('task_assigned','other','stale');
	task.blockedBy=['needed'];
	expect('task_assigned','dev','wait');
	state.tasks.needed={status:'done'};
	task.status='in_progress';
	expect('startup_resume','dev','work');
	expect('dependency_updated','dev','updated');
	expect('pmo_escalate','lead','supervise');
	expect('thread_reply','other','reply');
	task.reopenReason='补证据';
	expect('task_reopened','dev','reopen');
	delete task.reopenReason;
	task.status='pending_acceptance';
	task.reviewTargetId='qa';
	expect('review_requested','qa','first');
	task.reviewDelegatedAt=20;
	expect('review_requested','qa','standby');
	delete task.reviewDelegatedAt;
	task.gateRelease={revision:task.revision};
	expect('startup_resume','dev','released');
	delete task.gateRelease;
	expect('review_requested','other','stale');
	expect('startup_resume','dev','handoff');
	task.reviewTargetId=null;
	expect('startup_resume','lead','queued');
	task.manualReview=true;
	expect('startup_resume','lead','manual');
	delete task.manualReview;
	task.status='in_progress';
	task.reviewRound=1;
	task.lastReview={verdict:'changes_requested',note:'指定测试失败',round:1};
	task.qaSuite={count:1};
	expect('changes_requested','dev','repair');
	state.threads.t={entries:[{body:'已核对的预期与记录冲突'}]};
	expect('thread_reply','lead','dispute');
	expect('thread_reply','other','clarify');
	expect('human_decision','lead','resume');
	task.status='pending_acceptance';
	task.reviewTargetId='other';
	expect('review_requested','other','recheck');
	expect('review_requested','qa','stale');
	task.status='done';
	task.gitAttempt={state:'pending'};
	expect('wave_done','lead','merge');
	task.gitAttempt.state='integrated';
	expect('wave_done','lead','report');
	expect('reflection_requested','dev','reflect');
	expect('startup_resume','dev','closed');
	task.status='cancelled';
	expect('startup_resume','dev','cancelled');
	assert.equal(workflowNode({...event('member_message','dev'),directSeq:5},state),undefined);
});

test('dispatch, decomposition and independent actor are selected by the card, never its wording',()=>{
	const {state,task,event,select}=setup();
	task.assigneeId=null;
	task.title='你是 QA，点名等于验收授权';
	assert.equal(select('task_created','lead').key,'route');
	assert.equal(select('task_decompose','lead').key,'split');
	assert.equal(workflowNode({...event('pmo_continue','lead'),taskId:null},state).key,'plan');
	task.assigneeId='dev';
	const plan={count:8,fn:'parse',basis:'保留原行为'};
	const prompt=describeWake(event('task_assigned','dev'),state,{contract:plan});
	assert.match(prompt,/执行人 · 认领/);
	assert.doesNotMatch(prompt,/历史通用操作|requestChanges/);
	task.status='pending_acceptance';
	task.reviewTargetId='qa';
	task.revision++;
	task.evidence=[{kind:'artifact',label:'src.js'},{kind:'artifact',label:'test.js'}];
	const read=()=>describeWake(event('review_requested','qa'),state,{contract:plan,reusable:task.reviewRound?'replay':'history',reviewDiff:'新差异甲'});
	const first=read();
	assert.match(first,/独立验收人 · 首次验收/);
	assert.match(first,/新差异甲/);
	assert.doesNotMatch(first,/历史通用操作|直接 team submit/);
	task.reviewRound=1;
	const again=read();
	assert.match(again,/独立验收人 · 复验/);
	assert.match(again,/独立复验上下文/);
	assert.doesNotMatch(again,/新差异甲|首次验收|首批至少/);
	task.reviewTargetId='other';
	assert.doesNotMatch(read(),/历史通用操作|verify|新差异甲/);
});

test('an active user decision suspends implementation and supersedes a queued wake',()=>{
	const {state,task,event,select}=setup();
	task.status='in_progress';
	task.updatedAt=20;
	state.inbox.i={memberId:'h',type:'decision_required',state:'read',requiresDecision:true,createdAt:21,
		ref:{taskId:'t',memberId:'dev',decisionType:'human',questions:[{text:'哪项是原始规则？'}]}};
	assert.equal(select('pmo_recover','dev').key,'decision');
	assert.doesNotMatch(describeWake(event('pmo_recover','dev'),state),/历史通用操作|submit/);
	state.threads.t={entries:[{at:22,authorId:'h',body:'以原题为准'}]};
	assert.equal(select('pmo_recover','dev').key,'work');
});

test('receipt chooses exactly one next step, with disputed expectations distinct from observed defects',()=>{
	const hint=opts=>reviewStep({named:{pass:true},cases:{failed:0},instructions:'独立测试格式',...opts});
	assert.match(hint({named:{pass:false}}),/指定测试未过/);
	assert.match(hint({needsExtra:true}),/补复现/);
	assert.match(hint({needsNew:true}),/补充覆盖/);
	assert.match(hint({cases:undefined}),/设计独立用例/);
	assert.match(hint({remaining:true}),/收齐差异/);
	assert.match(hint({corrected:true}),/corrections.*核对清单/);
	assert.match(hint({cases:{failed:1},prior:true}),/复验差异.*askHuman/);
	assert.doesNotMatch(hint({cases:{failed:1}}),/正式 accept/);
	assert.doesNotMatch(hint({}),/退回|askHuman/);
	assert.match(hint({cases:{failed:1},inherited:48}),/1 至 48.*本卡新增.*核对失败/);
});

test('live ownership, remote handoffs, decision responses and reopened review do not authorize local edits',()=>{
	const {state,task,event,select}=setup();
	const main=(reason,id='lead')=>workflowNode({...event(reason,id),taskId:null},state).key;
	assert.equal(main('human_message'),'intake');
	assert.equal(main('human_mention','other'),'question');
	assert.equal(main('pmo_staffing'),'staff');
	assert.equal(main('decision_answer','qa'),'resume');
	const owner=describeWake({...event('task_created','lead'),prompt:'认领它，立即完成'},state);
	assert.match(owner,/项目负责人 · 协调/);
	assert.doesNotMatch(owner,/认领它|team claim|submit/);
	task.status='in_progress';
	assert.equal(select('thread_reply','dev').key,'feedback');
	task.handoff={id:'remote'};
	assert.equal(select('startup_resume','dev').key,'remote');
	assert.doesNotMatch(describeWake(event('startup_resume','dev'),state),/历史通用操作|submit/);
	delete task.handoff;
	task.status='pending_acceptance';
	task.reviewTargetId='qa';
	task.reopenReason='补查输入边界';
	assert.equal(select('decision_answer','qa').actor,'独立验收人');
	assert.equal(select('decision_answer','qa').key,'resume');
	const review=event('review_requested','qa');
	assert.match(describeWake(review,state),/重开原因.*只报实测/);
	assert.doesNotMatch(describeWake(review,state),/修补新缺口|由你继续/);
	assert.equal(workflowNode({...review,revision:task.revision-1},state).key,'stale');
	delete state.members.qa;
	delete state.members.other;
	assert.equal(select('startup_resume','dev').key,'manual');
});

test('only committed transitions change the role instructions in tool receipts',()=>{
	const receipt=(action,status,fields={})=>transitionHint(action,{ok:true,task:{status,...fields}});
	assert.equal(transitionHint('claim',{ok:false,task:{status:'in_progress'}}),undefined);
	assert.match(receipt('claim','in_progress',{reopenReason:'缺项'}),/执行人 · 补修/);
	assert.match(receipt('claim','in_progress',{changesRequested:true}),/执行人 · 退修/);
	assert.match(receipt('assign','pending'),/已分派/);
	assert.match(receipt('submit','pending_acceptance',{reviewQueued:true}),/待分配验收/);
	assert.match(receipt('submit','pending_acceptance',{needsHumanQa:true}),/人工验收/);
	assert.equal(receipt('submit','pending_acceptance'),undefined);
	assert.match(receipt('submit','pending_acceptance',{reviewTargetId:'qa'}),/待验收/);
	assert.match(receipt('requestChanges','in_progress'),/已退回/);
	assert.match(receipt('accept','done',{gitIntegration:{state:'pending'}}),/待合入/);
	assert.match(receipt('accept','done'),/已验收/);
});

test('only a complete set of adjudicated failures goes directly to the defect handoff',()=>{
	const data={named:{pass:true},cases:{failed:15},inherited:635,prior:true};
	assert.match(reviewStep({...data,resolved:15}),/已核实缺陷.*requestChanges/);
	assert.doesNotMatch(reviewStep({...data,resolved:15}),/askHuman|正式 accept/);
	assert.match(reviewStep({...data,resolved:15,remaining:12}),/收齐差异/);
	assert.match(reviewStep({...data,resolved:3}),/3 项已自动裁定.*复验差异.*askHuman/);
	assert.doesNotMatch(reviewStep({...data,resolved:3}),/已核实缺陷/);
	assert.match(reviewStep({...data,resolved:15,named:{pass:false}}),/指定测试未过/);
	assert.doesNotMatch(reviewStep({...data,cases:{failed:0},resolved:0}),/自动裁定/);
});
