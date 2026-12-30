import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { workspaceFile } from '../lib/host/attachment-routes.js';
import { deliveryBook } from '../lib/host/delivery-progress.js';
import { createReviewRuns } from '../lib/host/review-runs.js';
import { installRegressionSeed, regressionKey } from '../lib/host/regression-store.js';
import { createTeamTool } from '../lib/host/member-tools.js';
import { TeamService } from '../lib/host/service.js';
import { describeWake } from '../lib/host/waker.js';

async function fixture(t,{
	files=['src.mjs','src.test.mjs'], fn='double',
	base='export function double(x) { return 0; }\n',
	testCode="import {double} from './src.mjs'; import {strictEqual} from 'node:assert'; strictEqual(double(1),2);",
	submission='export function double(x) { return x===3 ? 7 : x*2; }\n',
}={}) {
	const dir=mkdtempSync(join(tmpdir(),'team-review-runs-'));
	t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const root=join(dir,'work');
	mkdirSync(root);
	const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
	const write=(path,text)=>writeFileSync(join(root,path),text);
	for (const file of files) mkdirSync(dirname(join(root,file)),{recursive:true});
	const source='export function double(x) { return x * 2; }\n';
	write(files[0],base);
	write(files[1],'// base');
	git('init','-q');
	git('add','.');
	git('-c','user.name=Test','-c','user.email=test@example.org','-c','commit.gpgsign=false','commit','-qm','base');
	const task={id:'t',title:'修复 '+fn,resultDefinition:'修复 '+fn+'，运行 node --test '+files[1]+'。',
		qaChecklist:['独立验证'],status:'pending_acceptance',revision:3,reviewRound:0,
		deliveryBase:git('rev-parse','HEAD'),deliveryDepth:'checked',codeDelivery:true,writeScopes:files,
		qaRequired:true,reviewTargetId:'qa',assigneeId:'dev'};
	const qa={id:'qa',sessionId:'s',kind:'agent',status:'running',duty:'qa',role:'QA'};
	const state={projects:{p:{status:'active',workspacePath:root}},tasks:{t:task},threads:{},members:{qa}};
	const service={state,delivery:deliveryBook()};
	const runtime={dir,id:'p',service};
	await service.delivery.remember(task,root,files[0]);
	const submit=async text=>{
		write(files[0],text);
		write(files[1],testCode);
		task.evidence=await Promise.all(files.map(async label=>({kind:'artifact',label,ref:'sha256:'+(await workspaceFile(root,label)).sha256})));
	};
	await submit(submission);
	const calls=[];
	const shell={run:async(exec,{command,root})=>{
		calls.push(command);
		assert.match(command,/deny network\*/);
		assert.match(command,/deny file-write\*/);
		const result=spawnSync('/bin/sh',['-c',command],{encoding:'utf8',cwd:root});
		return {seq:calls.length,output:result.stdout,exit:result.status};
	}};
	let runs;
	const restart=()=>runs=createReviewRuns({runtime,shell});
	const exec={agent:{id:'s'},signal:new AbortController().signal};
	const invoke=(query,body,rev=task.revision)=>runs.execute(exec,{query,body,expectedRevision:rev,taskId:'t'},'qa');
	const body=JSON.stringify({fn:'double',args:[],cases:[[1,2],[2,4],[3,6],[4,8]]});
	return {root,dir,task,service,body,submit,source,exec,runs:restart(),restart,invoke,qa,calls,shell};
}

test('独立用例随退修全量复跑，重启丢弃旧回执，追加用例不会替换旧集',async t=>{
	const {task,service,runs,restart,invoke,qa,body,source,submit,calls}=await fixture(t);
	if (process.platform!=='darwin') return assert.equal(runs.mode(task,'qa'),undefined);
	assert.equal(runs.mode(task,'qa'),'initial');
	qa.routeStale=true;
	assert.equal(runs.mode(task,'qa'),undefined);
	qa.sessionId=null;
	assert.equal(runs.mode(task,'qa'),'initial');
	qa.sessionId='s';
	qa.routeStale=false;
	const prompt=describeWake({reason:'review_requested',taskId:'t',memberId:'qa',projectId:'p'},service.state,{reusable:'initial'});
	assert.match(JSON.stringify(prompt),/verify/);
	const checked=await invoke('verify');
	assert.deepEqual(JSON.parse(JSON.stringify(checked)),checked);
	assert.equal(checked.named.pass,true);
	assert.throws(()=>runs.require(task,qa),/cases/);
	const first=await invoke('cases',body);
	assert.equal(first.cases.failed,1);
	assert.equal(first.failures[0].index,3);
	assert.deepEqual((await invoke('failures')).failures,first.failures);
	assert.match(service.delivery.review(task,'s',first.failures[0]),/退出码 1/);
	assert.throws(()=>runs.require(task,qa),/失败/);
	task.qaSuite=runs.seal(task);
	task.revision+=2;
	task.reviewRound++;
	await submit(source);
	const again=restart();
	assert.equal(again.mode(task,'qa'),'replay');
	assert.throws(()=>again.require(task,qa),/verify/);
	const next=await invoke('verify');
	assert.deepEqual(next.delta,{resolved:[3],newFailures:[],changed:[]});
	const returned={...task,status:'in_progress',revision:task.revision+1,qaSuite:again.seal(task),
		lastReview:{verdict:'changes_requested',note:'额外探针发现新的问题'}};
	assert.deepEqual(again.reworkCases(returned,'dev'),{keep:{args:{0:[]},rows:[{index:3,group:0,input:3,expected:6}]}});
	assert.equal(again.reworkCases(returned,'qa'),undefined);
	assert.equal(next.cases.total,4);
	assert.equal(next.cases.failed,0);
	assert.deepEqual(next.changes.map(x=>x.file),['src.mjs']);
	assert.ok(!next.scope);
	again.require(task,qa);
	assert.throws(()=>again.require(task,{...qa,sessionId:'other'}),/verify/);
	const more=await invoke('cases',JSON.stringify({fn:'double',args:[],cases:[[5,10]]}));
	assert.equal(more.cases.total,5);
	assert.equal(calls.length,5);
	again.require(task,qa);
	await assert.rejects(invoke('cases',JSON.stringify({fn:'double',args:[],cases:[[5,11]]})),/矛盾/);
	assert.throws(()=>again.require(task,qa),/verify/);
	service.state.threads.t={headSeq:20};
	assert.deepEqual((await invoke('verify')).changes,next.changes);
	const event={type:'task/accepted',payload:{}};
	await again.commit(task,qa,event,async()=>{
		await assert.rejects(invoke('verify'),/变化/);
	});
	assert.equal(event.payload.qaRun.total,5);
	assert.equal(event.payload.qaRun.failed,0);
});

function provision({dir,root,task,service,body}) {
	const target={file:'src.mjs',test:'src.test.mjs',fn:'double'};
	installRegressionSeed({id:'p',dir,root,task,target,suites:[JSON.parse(body)],basis:'两倍，包含负数'});
	service.state.members.dev={id:'dev',kind:'agent',sessionId:'dev-session',status:'running',role:'工程师'};
}

test('初次激活时可用同范围规则，失效会话、旁观者及讨论中不得取得规则或发起自测',async t=>{
	const f=await fixture(t);
	const {runs,task,service,calls}=f;
	provision(f);
	const dev=service.state.members.dev;
	task.status='pending';
	dev.routeStale=true;
	assert.equal(runs.contract(task,'dev'),undefined);
	delete dev.sessionId;
	if (process.platform!=='darwin') return assert.equal(runs.contract(task,'dev'),undefined);
	const plan=runs.contract(task,'dev');
	assert.equal(plan.count,4);
	assert.equal(plan.basis,'两倍，包含负数');
	assert.equal(plan.suites,undefined);
	assert.equal(plan.references,undefined);
	assert.equal(runs.contract(task,'other'),undefined);
	const prompt=describeWake({memberId:'dev',reason:'task_assigned',taskId:'t',projectId:'p'},service.state,{contract:plan});
	assert.match(prompt,/两倍，包含负数/);
	assert.match(prompt,/直接 team submit/);
	assert.doesNotMatch(prompt,/按清单单独运行指定测试/);
	service.state.threads.t={headSeq:3};
	assert.equal(runs.contract(task,'dev'),undefined);
	assert.equal(calls.length,0);
});

test('工程师按交单版本自动自测，复用须两文件完全相同，测试失败或并发更改不发通过证明',async t=>{
	const f=await fixture(t);
	const {runs,task,service,calls,shell,source,root,submit}=f;
	provision(f);
	task.status='in_progress';
	const args={expectedRevision:task.revision,taskId:'t',artifacts:task.writeScopes};
	const exec={agent:{id:'dev-session'},signal:new AbortController().signal};
	const check=()=>runs.submitTest(exec,args,'dev');
	assert.equal(await runs.submitTest(exec,{...args,artifacts:['other']},'dev'),undefined);
	assert.equal(await runs.submitTest(exec,args,'qa'),undefined);
	assert.equal(await runs.submitTest(f.exec,args,'dev'),undefined);
	assert.equal(calls.length,0);
	if (process.platform!=='darwin') return assert.equal(await check(),undefined);
	assert.equal((await check()).pass,true);
	assert.equal((await check()).pass,true);
	assert.equal(calls.length,1);
	assert.match(calls[0],/node --test src\.test\.mjs$/);
	assert.throws(()=>service.delivery.requireTest(task,'s'),/node --test/);
	await submit('export function double(x) { return 9; }');
	const blocked=await check();
	assert.equal(blocked.failed,true);
	assert.equal(blocked.history.total,4);
	assert.equal(blocked.history.failed,4);
	assert.equal(blocked.history.rows[0].actual,'9');
	assert.equal((await check()).history,undefined);
	assert.throws(()=>service.delivery.requireTest(task,'dev-session'),/未通过/);
	await submit(source);
	const original=shell.run;
	shell.run=async (...a)=>{
		const result=await original(...a);
		writeFileSync(join(root,task.writeScopes[0]),source+'// changed');
		return result;
	};
	await assert.rejects(check(),/变化/);
	assert.throws(()=>service.delivery.requireTest(task,'dev-session'),/未通过/);
});

test('同次 verify 合并新旧集，独立跑两个命令，改写旧期望必须作废上一次通过回执',async t=>{
	const f=await fixture(t);
	const {runs,task,invoke,source,submit,calls,qa,service}=f;
	provision(f);
	if (process.platform!=='darwin') return assert.equal(runs.mode(task,'qa'),undefined);
	await submit(source);
	const diff=await runs.reviewDiff(task,'qa');
	assert.match(diff,/return x \* 2/);
	assert.equal(await runs.reviewDiff(task,'dev'),undefined);
	const plan=runs.contract(task,'qa');
	assert.deepEqual(plan.references,[{args:[],cases:[[1,2],[2,4],[3,6],[4,8]]}]);
	const prompt=describeWake({memberId:'qa',reason:'review_requested',taskId:'t',projectId:'p'},service.state,
		{contract:plan,reviewDiff:diff,reusable:'history'});
	assert.match(prompt,/同项目已核实/);
	assert.match(prompt,/已核实的历史判例节选/);
	assert.match(prompt,/这一次 verify/);
	const verified=await invoke('verify',JSON.stringify({fn:'double',args:[],cases:[[0,0],[-4,-8]]}));
	assert.equal(verified.inherited,4);
	assert.equal(verified.cases.total,6);
	assert.equal(verified.cases.failed,0);
	assert.equal(calls.length,2);
	assert.match(runs.seal(task).basisDigest,/^[a-f0-9]{64}$/);
	runs.require(task,qa);
	await assert.rejects(invoke('verify',JSON.stringify({fn:'double',args:[],cases:[[-4,4]]})),/矛盾/);
	assert.throws(()=>runs.require(task,qa),/verify/);
});

test('QA 新增独立用例后才追加换行对照，旧集全绿仍能拦下 CRLF 回归，重启不重复追加',async t=>{
	const target={file:'lib/domain/rich-message.js',test:'test/rich-message.test.js',fn:'findMentions'};
	const {dir,root,task,runs,qa,restart,invoke,submit}=await fixture(t,{
		files:[target.file,target.test],fn:target.fn,
		base:'export function findMentions(){return []}',
		submission:'export function findMentions(s){return s.includes("\\r") ? ["a","b"] : ["b"]}',
		testCode:"import {findMentions} from '../lib/domain/rich-message.js'; import {deepStrictEqual} from 'node:assert'; deepStrictEqual(findMentions('@乙'),['b']);",
	});
	if (process.platform!=='darwin') return assert.equal(runs.mode(task,'qa'),undefined);
	const members=[{kind:'agent',id:'a',name:'甲'},{kind:'agent',id:'b',name:'乙'}];
	const suite=(...inputs)=>({fn:target.fn,args:[members],cases:inputs.map(text=>[text,['b']])});
	const old=suite('@乙','@乙 @乙','正文 @乙','> `@甲\n> 例` @乙');
	installRegressionSeed({dir,id:'p',root,task,target,suites:[old],ruleSet:'dsh-mentions-v1'});
	assert.equal((await invoke('verify',JSON.stringify(old))).cases.total,4);
	assert.throws(()=>runs.require(task,qa),/cases/);
	const result=await invoke('cases',JSON.stringify(suite('@乙 正文')));
	assert.equal(result.cases.total,6);
	assert.deepEqual(result.failures.map(r=>r.index),[6]);
	assert.equal(result.rulings[0].witness,4);
	assert.throws(()=>runs.require(task,qa),/失败/);
	task.qaSuite=runs.seal(task);
	task.revision+=2;
	task.reviewRound++;
	await submit('export function findMentions(){return ["b"]}');
	const restored=restart();
	const again=await invoke('verify');
	assert.equal(again.cases.total,6);
	assert.equal(again.cases.failed,0);
	restored.require(task,qa);
});

test('点名缺陷从自查到退修和重启后均有判例，历史来源丢失时不能仅凭旧回执裁决',async t=>{
	const target={file:'lib/domain/rich-message.js',test:'test/rich-message.test.js',fn:'findMentions'};
	const {dir,root,task,service,runs,qa,restart,invoke}=await fixture(t,{
		files:[target.file,target.test],fn:target.fn,
		base:'export function findMentions() { return []; }\n',
		submission:'export function findMentions() { return ["a","b"]; }\n',
		testCode:"import {findMentions} from '../lib/domain/rich-message.js'; import {deepStrictEqual} from 'node:assert'; deepStrictEqual(findMentions('@甲 @乙'),['a','b']);",
	});
	if (process.platform!=='darwin') return assert.equal(runs.mode(task,'qa'),undefined);
	const members=[{id:'a',kind:'agent',name:'甲'},{id:'b',kind:'agent',name:'乙'}];
	const suite=cases=>({fn:target.fn,args:[members],cases});
	const history=suite([['客户@甲。公司 @乙',['b']],['@甲 @乙',['a','b']],['@甲 @乙 @乙',['a','b']],['@甲 @乙 @甲',['a','b']]]);
	installRegressionSeed({dir,id:'p',root,task,target,suites:[history],ruleSet:'dsh-mentions-v1'});
	service.state.members.dev={id:'dev',kind:'agent',sessionId:'coder',status:'running',role:'工程师'};
	task.status='in_progress';
	const args={taskId:task.id,expectedRevision:task.revision,artifacts:task.writeScopes};
	const exec={agent:{id:'coder'},signal:new AbortController().signal};
	assert.match(runs.contract(task,'dev').guidance,/IANA/);
	assert.equal(runs.contract(task,'dev').references,undefined);
	assert.equal((await runs.submitTest(exec,args,'dev')).pass,true);
	const preview=await runs.preview(exec,args,'dev');
	assert.deepEqual(preview.rulings.map(r=>r.indices),[[1]]);
	task.status='pending_acceptance';
	task.revision++;
	const first=await invoke('verify',JSON.stringify(suite([['用户@甲。招聘 @乙',['a','b']]])));
	assert.equal(first.corrections.count,1);
	assert.equal(first.cases.failed,2);
	assert.deepEqual(first.rulings.map(r=>[r.witness,r.indices]),[[1,[1]],[1,[5]]]);
	assert.match(first.hint,/已核实缺陷.*requestChanges/);
	assert.throws(()=>runs.require(task,qa),/失败/);
	task.qaSuite=runs.seal(task);
	const returned={...task,status:'in_progress',revision:task.revision+1,reviewRound:1,lastReview:{verdict:'changes_requested'}};
	assert.deepEqual(runs.reworkCases(returned,'dev').rulings,first.rulings);
	task.revision+=2;
	task.reviewRound++;
	restart();
	assert.deepEqual((await invoke('verify')).rulings,first.rulings);
	rmSync(join(dir,readdirSync(dir).find(name=>name.startsWith('qa-seed-'))));
	const again=restart();
	await assert.rejects(invoke('verify'),/已登记的独立用例不可用/);
	assert.throws(()=>again.require(task,qa),/verify/);
});

async function disputedFixture(t,decisions) {
	const target={file:'lib/domain/rich-message.js',test:'test/rich-message.test.js',fn:'findMentions'};
	const f=await fixture(t,{
		files:[target.file,target.test],fn:target.fn,
		base:'export function findMentions(text,people) { return []; }\n',
		submission:'export function findMentions(text,people) { return ["a","b"]; }\n',
		testCode:"import {findMentions} from '../lib/domain/rich-message.js'; import {deepStrictEqual} from 'node:assert'; deepStrictEqual(findMentions('@松 @柏'),['a','b']);",
	});
	const {dir,root,task,service}=f;
	const members=[{id:'a',kind:'agent',name:'松'},{id:'b',kind:'agent',name:'柏'}];
	const suite=(...cases)=>({fn:target.fn,args:[members],cases});
	const history=suite(['私有样本 @松 @柏',['a','b']],['@松 @柏',['a','b']],['@松 @松 @柏',['a','b']],['@松 @柏 @松',['a','b']]);
	const options={dir,id:'p',root,task,target,suites:[history],ruleSet:'dsh-mentions-v1'};
	installRegressionSeed({...options,decisions});
	service.state.members.dev={id:'dev',kind:'agent',sessionId:'coder',status:'running',role:'工程师'};
	Object.assign(task,{status:'pending',claimHistory:[],blockedBy:[]});
	return {...f,members,suite,options};
}

test('指定测试和规则检查同时失败时完整返回 JSON，执行人可读取本版失败，不给旧页或 QA 访问权',async t=>{
	if (process.platform!=='darwin') return;
	const {task,runs,service,root,calls}=await disputedFixture(t,{'at-mail':0});
	task.status='in_progress';
	writeFileSync(join(root,task.writeScopes[1]),"import {strictEqual} from 'node:assert'; strictEqual(0,1);");
	const tool=createTeamTool({getState:()=>service.state,getDelivery:()=>service.delivery,
		getReviewRuns:()=>runs,dispatch(){assert.fail('自查失败不应交单');}});
	const exec=(args,session='coder')=>tool.execute({taskId:task.id,expectedRevision:task.revision,...args},
		{agent:{id:session},projectId:'p',signal:new AbortController().signal});
	const result=await exec({action:'submit',summary:'保留原断言并验证邮箱',artifacts:task.writeScopes});
	assert.deepEqual(JSON.parse(JSON.stringify(result)),result);
	assert.equal(result.ok,false);
	const {history}=result.error.details;
	assert.equal(history.failed,1);
	assert.match(history.rulings[0].rule,/受信规则/);
	assert.ok(!Object.hasOwn(history.rulings[0],'witness'));
	const count=calls.length;
	const request={action:'checkpoint',query:'failures'};
	const page=await exec(request);
	assert.deepEqual(page.rows.map(r=>r.index),[5]);
	assert.equal(page.query,history.query);
	assert.deepEqual(await exec({...request,query:page.query}),page);
	assert.equal((await exec(request,'s')).ok,false);
	assert.equal((await exec({...request,expectedRevision:0})).ok,false);
	assert.equal((await exec({...request,offset:1})).ok,false);
	writeFileSync(join(root,task.writeScopes[0]),'export function findMentions() {return [];}');
	assert.equal((await exec(request)).ok,false);
	assert.equal(calls.length,count);
});

test('开工前人工逐例裁决和规则相悖时拒绝认领，反馈核实路径，不输出私有内容',async t=>{
	const {root,task,service,runs,members,options,calls}=await disputedFixture(t,{'at-mail':0});
	const key=regressionKey('p',root,task,options.target);
	const item={state:'resolved',memberId:'owner',ref:{humanOnly:true,taskId:'old',qaRuling:{key}}};
	const row={index:5,argv:['@松@private.example @柏',members],expected:['a','b']};
	const ack={type:'inbox/acked',projectId:'p',actor:{kind:'human',memberId:'owner'},
		payload:{itemId:'inbox',state:'resolved',qaRulings:{key,taskId:'old',rows:[row]}}};
	service.state.inbox={inbox:item};
	service.ledger={events:[ack],state:service.state,append:()=>assert.fail('冲突时不得认领')};
	const host=new TeamService({ledger:service.ledger});
	host.reviewRuns=runs;
	await assert.rejects(host.applyTaskCommand({projectId:'p',actor:{kind:'agent',memberId:'dev'},
		payload:{expectedRevision:task.revision}},'claim',task),error=>{
		assert.match(error.message,/冲突.*askHuman.*核对/);
		assert.doesNotMatch(error.message,/private|松|柏/);
		return true;
	});
	assert.equal(task.status,'pending');
	assert.deepEqual(calls,[]);
	row.expected=['b'];
	await runs.requireRules(task);
	if (process.platform==='darwin') {
		const {ruleStatus}=runs.contract(task,'dev');
		assert.match(ruleStatus,/已确认.*不唤醒.*1 条人工裁决.*未决/);
		assert.doesNotMatch(ruleStatus,/private|松|柏/);
	}
});

test('明确选项经开工和 QA 提示传达，误设预期先校正再实测，重启或更换种子后不能冒用回执',async t=>{
	const {dir,task,service,runs,suite,options,invoke,restart,qa}=await disputedFixture(t,{'han-label':0,quotes:0,'at-mail':0});
	await runs.requireRules(task);
	if (process.platform!=='darwin') return assert.equal(runs.mode(task,'dev'),undefined);
	const contract=runs.contract(task,'dev');
	const wake=describeWake({reason:'task_assigned',taskId:'t',memberId:'dev',projectId:'p'},service.state,{contract});
	assert.match(JSON.stringify(wake),/验收规则核对.*不唤醒.*独立盲测/);
	assert.doesNotMatch(JSON.stringify(wake),/私有样本|@松|@柏|未决范围/);
	task.status='pending_acceptance';
	assert.equal(runs.contract(task,'qa').ruleStatus,contract.ruleStatus);
	const probe=suite(['@松@host.example @柏',['a','b']]);
	const result=await invoke('verify',JSON.stringify(probe));
	assert.equal(result.corrections.count,1);
	assert.deepEqual(result.corrections.items[0].expected,['b']);
	assert.deepEqual(JSON.parse(JSON.stringify(result)),result);
	assert.equal(result.cases.total,8);
	assert.equal(result.cases.failed,4);
	assert.equal(result.validation.verified,1);
	assert.deepEqual(result.rulings.flatMap(r=>r.indices).sort(),[5,6,7,8]);
	assert.match(result.rulings.find(r=>r.indices.includes(8)).rule,/受信规则.*不唤醒/);
	assert.match(result.hint,/已核实缺陷/);
	assert.throws(()=>runs.require(task,qa),/失败/);
	task.qaSuite=runs.seal(task);
	assert.match(task.qaSuite.basisDigest,/^[a-f0-9]{64}$/);
	const restored=restart();
	assert.deepEqual((await invoke('verify')).rulings,result.rulings);
	rmSync(join(dir,readdirSync(dir).find(name=>name.startsWith('qa-seed-'))));
	installRegressionSeed({...options,decisions:{'at-mail':1}});
	assert.throws(()=>restored.require(task,qa),/受信验收规则已变化/);
	await assert.rejects(invoke('verify'),/受信验收规则已变化/);
});

test('开工时没有答案保留未决，不将 QA 猜测当作强制退修条件，也不允许带失败通过',async t=>{
	const {task,runs,invoke,qa,suite}=await disputedFixture(t);
	await runs.requireRules(task);
	if (process.platform!=='darwin') return assert.equal(runs.mode(task,'dev'),undefined);
	assert.match(runs.contract(task,'dev').ruleStatus,/未决范围.*不猜预期/);
	task.status='pending_acceptance';
	const result=await invoke('verify',JSON.stringify(suite(['@松@host.example @柏',['b']])));
	assert.equal(result.corrections,undefined);
	assert.equal(result.validation.unconfirmed,1);
	assert.equal(result.cases.failed,1);
	assert.ok(!result.rulings?.length);
	assert.match(result.hint,/askHuman/);
	assert.throws(()=>runs.require(task,qa),/失败/);
});

test('分页失败样本保留实参组和尾部实参，大批失败不吞掉超出首页的输入',async t=>{
	const {runs,task,invoke,qa}=await fixture(t);
	if (process.platform!=='darwin') return assert.equal(runs.mode(task,'qa'),undefined);
	await invoke('verify');
	const cases=Array.from({length:15},(_,i)=>[i+10,0,'tail-'+i]);
	const first=await invoke('cases',JSON.stringify({fn:'double',args:[7],cases}));
	assert.equal(first.nextOffset,12);
	assert.match(first.hint,/收齐差异/);
	assert.doesNotMatch(first.more,/一次退回/);
	const next=await runs.execute({agent:{id:'s'}},{taskId:task.id,expectedRevision:task.revision,query:'failures',offset:first.nextOffset},'qa');
	assert.match(next.hint,/核对失败.*askHuman/);
	assert.deepEqual(next.fixedArgsByGroup,{0:[7]});
	assert.deepEqual(next.caseGroups.map(g=>g.tail),[['tail-12'],['tail-13'],['tail-14']]);
	assert.equal(next.failures.length,3);
	assert.throws(()=>runs.require(task,qa),/失败/);
	const returned={...task,status:'in_progress',revision:task.revision+1,qaSuite:runs.seal(task),
		lastReview:{verdict:'changes_requested'}};
	// A display page is not a handoff limit. When all samples fit the
	// repair budget include the later failures without a second lookup.
	assert.deepEqual(runs.reworkCases(returned,'dev').rows.map(r=>r.index),Array.from({length:15},(_,i)=>i+1));
});

test('已存满 256 例仍能追加。跨批保留全局序号、真实失败证据，后批回执不完整则不能验收',async t=>{
	const f=await fixture(t);
	const {task,runs,invoke,service,calls,qa,shell,submit,source,restart}=f;
	if (process.platform!=='darwin') return assert.equal(runs.mode(task,'qa'),undefined);
	const suite={fn:'double',args:[],cases:Array.from({length:256},(_,i)=>[i+10,(i+10)*2])};
	provision({...f,body:JSON.stringify(suite)});
	const extra=JSON.stringify({...suite,cases:[[3,6],[-1,-2]]});
	const first=await invoke('verify',extra);
	assert.equal(calls.length,3);
	assert.deepEqual(first.cases.batchSeqs,[2,3]);
	assert.equal(first.inherited,256);
	assert.equal(first.cases.total,258);
	assert.equal(first.failures[0].index,257);
	assert.match(first.failures[0].output,/^DSH_QA 1 fail/);
	assert.match(service.delivery.review(task,qa.sessionId,first.failures[0]),/#3 /);
	assert.throws(()=>runs.require(task,qa),/失败/);
	task.qaSuite=runs.seal(task);
	task.revision+=2;
	task.reviewRound++;
	await submit(source);
	const next=restart();
	const good=await invoke('verify');
	assert.equal(good.cases.total,258);
	assert.deepEqual(good.delta.resolved,[257]);
	next.require(task,qa);
	const real=shell.run;
	shell.run=async(...args)=>{
		const run=await real(...args);
		return run.seq===9?{...run,output:run.output.slice(0,20)}:run;
	};
	await assert.rejects(invoke('verify'),/不完整/);
	assert.throws(()=>next.require(task,qa),/verify/);
});

test('原样重交复用失败，改动版每次都要通过历史回归，退修自查不透露 QA 本单的新用例',async t=>{
	const f=await fixture(t);
	const {task,runs,calls,invoke,submit}=f;
	provision(f);
	task.status='in_progress';
	if (process.platform!=='darwin') return assert.equal(runs.contract(task,'dev'),undefined);
	const exec={agent:{id:'dev-session'},signal:new AbortController().signal};
	const check=async()=>{
		const args={taskId:task.id,artifacts:task.writeScopes,expectedRevision:task.revision};
		assert.equal((await runs.submitTest(exec,args,'dev')).pass,true);
		return runs.preview(exec,args,'dev');
	};
	assert.equal((await check()).rows[0].index,3);
	assert.equal((await check()).unchanged,true);
	await assert.rejects(runs.requirePreflight(task,exec.agent.id),/回归/);
	assert.equal(calls.length,2);
	await submit('export function double(x){return x===4?5:2*x;}');
	const retry=await check();
	assert.equal(retry.rows[0].index,4);
	assert.deepEqual(retry.progress,{previous:1,remaining:1,resolved:1,regressed:1,changed:0,added:0,stalled:true,unchanged:false});
	assert.equal(task.recovery,undefined);
	await submit('export function double(x){return x===2?5:2*x;}');
	assert.equal((await check()).rows[0].index,2);
	await assert.rejects(runs.requirePreflight(task,exec.agent.id),/回归/);
	await submit(f.source);
	assert.equal(await check(),undefined);
	assert.deepEqual(Object.keys(await runs.requirePreflight(task,exec.agent.id)),task.writeScopes);
	await assert.rejects(runs.requirePreflight(task,'another-session'),/回归/);
	task.revision++;
	task.status='pending_acceptance';
	const qa=await invoke('verify',JSON.stringify({fn:'double',args:[],cases:[[73951,147902]]}));
	assert.equal(qa.cases.total,5);
	task.qaSuite=runs.seal(task);
	task.lastReview={verdict:'changes_requested'};
	task.revision++;
	task.reviewRound=1;
	task.status='in_progress';
	await submit('export function double(x){return x===73951?1:2*x;}');
	assert.equal(await check(),undefined);
	assert.match(calls.at(-1),/DSH_QA/);
	const data=JSON.parse(Buffer.from(calls.at(-1).match(/Buffer.from\('([^']+)'/)[1],'base64'));
	assert.deepEqual(data.suites,[JSON.parse(f.body)]);
});

test('可核实的代理讨论后退修仍拦截原样失败，人工消息和不完整记录不能打开自查',async t=>{
	const f=await fixture(t);
	const {runs,service,task,invoke,submit,calls}=f;
	provision(f);
	if (process.platform!=='darwin') return assert.equal(runs.mode(task,'qa'),undefined);
	const verified=await invoke('verify',JSON.stringify({fn:'double',args:[],cases:[[3928,7856]]}));
	assert.equal(verified.cases.failed,1);
	task.qaSuite=runs.seal(task);
	task.lastReview={verdict:'changes_requested'};
	task.revision++;
	task.reviewRound=1;
	task.status='in_progress';
	const post={id:'e',projectId:'p',type:'thread/posted',actor:{kind:'agent',memberId:'dev'},payload:{taskId:'t'}};
	const thread=service.state.threads.t={headSeq:1,entries:[{seq:1,authorId:'dev',kind:'discussion',eventId:'e'}]};
	const args={taskId:task.id,artifacts:task.writeScopes,expectedRevision:task.revision};
	const exec={agent:{id:'dev-session'},signal:new AbortController().signal};
	const test=()=>runs.submitTest(exec,args,'dev');
	assert.equal(await test(),undefined);
	service.ledger={events:[post]};
	post.actor.kind='human';
	assert.equal(await test(),undefined);
	post.actor.kind='agent';
	thread.headSeq=2;
	assert.equal(await test(),undefined);
	thread.headSeq=1;
	post.actor.memberId='qa';
	assert.equal(await test(),undefined);
	post.actor.memberId='dev';
	await submit('export function double(x){return x===3?7:2*x;}');
	assert.equal((await test()).pass,true);
	const preview=await runs.preview(exec,args,'dev');
	assert.equal(preview.unchanged,true);
	assert.equal(preview.total,4);
	assert.equal(preview.rows[0].index,3);
	const data=JSON.parse(Buffer.from(calls.at(-1).match(/Buffer.from\('([^']+)'/)[1],'base64'));
	assert.deepEqual(data.suites,[JSON.parse(f.body)]);
	assert.equal((await runs.preview(exec,args,'dev')).unchanged,true);
	await assert.rejects(runs.requirePreflight(task,exec.agent.id),/回归/);
});

test('换人认领跨两个版本仍能取得失败样本，自查不含私有探针，重启后 QA 必须全量重跑',async t=>{
	const f=await fixture(t);
	const {runs,task,service,invoke,restart,qa,source,submit}=f;
	provision(f);
	if (process.platform!=='darwin') return assert.equal(runs.mode(task,'qa'),undefined);
	const first=await invoke('verify',JSON.stringify({fn:'double',args:[],cases:[[73951,147902]]}));
	assert.equal(first.cases.failed,1);
	task.qaSuite=runs.seal(task);
	task.status='in_progress';
	task.lastReview={verdict:'changes_requested'};
	task.reviewRound=3;
	task.submittedRevision=task.revision;
	task.revision+=2;
	task.recovery={stage:'switch',executorId:'next',revision:task.revision-1};
	task.assigneeId='next';
	service.state.members.next={...service.state.members.dev,id:'next',sessionId:'next-session'};
	assert.equal(runs.reworkCases(task,'dev'),undefined);
	assert.deepEqual(runs.reworkCases(task,'next').rows.map(r=>r.index),[3]);
	const args={taskId:task.id,artifacts:task.writeScopes,expectedRevision:task.revision};
	const exec={agent:{id:'next-session'},signal:new AbortController().signal};
	assert.equal((await runs.submitTest(exec,args,'next')).pass,true);
	const preview=await runs.preview(exec,args,'next');
	assert.equal(preview.total,4);
	assert.equal(preview.unchanged,true);
	await submit(source);
	task.status='pending_acceptance';
	task.revision++;
	delete task.lastReview;
	const restored=restart();
	assert.throws(()=>restored.require(task,qa),/verify/);
	const final=await invoke('verify');
	assert.equal(final.cases.total,5);
	assert.equal(final.cases.failed,0);
	restored.require(task,qa);
});

test('额外探针发现的问题在交单清空 lastReview 后仍需加入独立回归，重复旧例不算',async t=>{
	const {task,runs,restart,invoke,qa,body,source,submit,service}=await fixture(t);
	if (process.platform!=='darwin') return assert.equal(runs.mode(task,'qa'),undefined);
	await submit(source);
	await invoke('verify');
	const first=await invoke('cases',body);
	task.qaSuite=runs.seal(task);
	const note='QA r3 #91 · 退出码 1 · 额外实测 -3 未得到 -6';
	service.ledger={events:[{projectId:'p',type:'task/changes-requested',payload:{
		taskId:'t',note,round:1,qaSuite:task.qaSuite,qaRun:{revision:3,testSeq:first.named.seq,...first.cases},
	}}]};
	task.revision=5;
	task.reviewRound=1;
	task.lastReview=null;
	const again=restart();
	const checked=await invoke('verify');
	assert.equal(checked.previousFinding,note);
	assert.equal(checked.cases.failed,0);
	assert.throws(()=>again.require(task,qa),/额外探针/);
	await invoke('cases',body);
	assert.throws(()=>again.require(task,qa),/额外探针/);
	const later={...task,status:'in_progress',revision:6,reviewRound:2,lastReview:{verdict:'changes_requested',note:'另一项失败'}};
	assert.equal(again.reworkCases(later,'dev').previousFinding,note);
	const extra=await invoke('cases',JSON.stringify({fn:'double',args:[],cases:[[-3,-6]]}));
	assert.equal(extra.cases.total,5);
	assert.equal(extra.previousFinding,undefined);
	again.require(task,qa);
});

test('验收范围、身份、并发及过期版本受控，登记丢失不退化为只查指定测试',async t=>{
	const {task,service,runs,invoke,qa,body,calls,shell,dir}=await fixture(t);
	assert.equal(runs.mode(task,'dev'),undefined);
	task.manualReview=true;
	assert.equal(runs.mode(task,'qa'),undefined);
	delete task.manualReview;
	await assert.rejects(invoke('verify',null,2));
	assert.equal(calls.length,0);
	if (process.platform!=='darwin') return;
	await assert.rejects(invoke('cases',body),/verify/);
	const pending=invoke('verify');
	await assert.rejects(invoke('verify'),/一次复跑/);
	await pending;
	await assert.rejects(invoke('cases',body.replace('double','other')));
	const run=shell.run;
	shell.run=async()=>({seq:55,output:'',exit:0});
	await assert.rejects(invoke('cases',body));
	assert.throws(()=>runs.require(task,qa),/verify/);
	shell.run=run;
	await invoke('verify');
	await invoke('cases',body);
	task.qaSuite=runs.seal(task);
	assert.ok(task.qaSuite);
	shell.run=async(_exec,{signal})=>{
		service.state.members.qa.sessionId='other';
		runs.observe();
		assert.ok(signal.aborted);
		return {seq:90,exit:0,output:'untrusted'};
	};
	await assert.rejects(invoke('verify'),/变化/);
	qa.sessionId='s';
	assert.throws(()=>runs.require(task,qa),/verify/);
	rmSync(join(dir,readdirSync(dir).find(x=>x.startsWith('qa-'))));
	assert.throws(()=>runs.require(task,qa),/不可用/);
});

test('独立指定测试不可接受零用例、缺摘要、跳过、未完成或失败',()=>{
	const task={id:'t',revision:3},book=deliveryBook();
	const output='# tests 2\n# pass 2\n# fail 0\n# skipped 0\n# cancelled 0\n# todo 0\n';
	const check=(output,exit=0)=>book.qaResult(task,'s',{seq:1,exit,output},'src.test.mjs').pass;
	assert.ok(check(output));
	for (const key of ['fail','skipped','cancelled','todo']) assert.ok(!check(output.replace(key+' 0',key+' 1')));
	assert.ok(!check(output.replaceAll('2','0')));
	assert.ok(!check(output.slice(0,20)));
	assert.ok(!check(output,1));
});

test('较大的 QA 差异随阶段额度整份交付，过长、角色不符或文件已变均不展示片段',async t=>{
	const f=await fixture(t);
	const {runs,task,source,root,submit}=f;
	provision(f);
	if(process.platform!=='darwin') return assert.equal(await runs.reviewDiff(task,'qa'),undefined);
	const body=source+'\n// '+'x'.repeat(13500)+' END\n';
	await submit(body);
	const diff=await runs.reviewDiff(task,'qa');
	assert.ok(diff.length>12000);
	assert.match(diff,/ END\n/);
	assert.equal(await runs.reviewDiff(task,'dev'),undefined);
	writeFileSync(join(root,task.writeScopes[0]),source);
	assert.equal(await runs.reviewDiff(task,'qa'),undefined);
	await submit(source+'\n// '+'x'.repeat(21000)+'\n');
	assert.equal(await runs.reviewDiff(task,'qa'),undefined);
});

test('不明预期不向工程师派发。混合失败只允许按可核实项退回，跨版本仍须完整复验',async t=>{
	const target={file:'lib/domain/rich-message.js',test:'test/rich-message.test.js',fn:'findMentions'};
	const {dir,root,task,service,runs,qa,restart,invoke,submit}=await fixture(t,{
		files:[target.file,target.test],fn:target.fn,
		base:'export function findMentions(){return []}',
		submission:'export function findMentions(){return ["a","b"]}',
		testCode:"import {findMentions} from '../lib/domain/rich-message.js'; import {deepStrictEqual} from 'node:assert'; deepStrictEqual(findMentions('@甲 @乙'),['a','b']);",
	});
	if (process.platform!=='darwin') return assert.equal(runs.mode(task,'qa'),undefined);
	const members=[{kind:'agent',id:'a',name:'甲'},{kind:'agent',id:'b',name:'乙'}];
	const batch=cases=>({fn:target.fn,args:[members],cases});
	const seed=batch([['客户@甲。公司 @乙',['b']],['@甲 @乙',['a','b']],['@甲 @乙 @甲',['a','b']],['@甲 @乙 @乙',['a','b']]]);
	installRegressionSeed({dir,id:'p',root,task,target,suites:[seed],ruleSet:'dsh-mentions-v1'});
	const first=await invoke('verify',JSON.stringify(batch([['用户@甲。移动 @乙',['a','b']],['某人@乙？',['b']]])));
	assert.deepEqual(first.validation,{verified:1,conflicting:0,unconfirmed:1});
	assert.deepEqual(first.findings.implementation,[1,5]);
	assert.deepEqual(first.findings.withheld,[6]);
	assert.match(first.hint,/封存前.*query=rulings/);
	assert.deepEqual(runs.ruling(task,'qa',task.revision).qaRuling.editable,['case6']);
	const request=(store,f)=>store.commit(task,qa,{type:'task/changes-requested',
		payload:{note:service.delivery.review(task,'s',f)}},async()=>true,f);
	const disputed=first.failures.at(-1);
	first.findings.withheld.length=0;
	await assert.rejects(request(runs,disputed),/不能用作退修/);
	assert.equal(await request(runs,first.failures[0]),true);
	task.qaSuite=runs.seal(task);
	const returned={...task,status:'in_progress',revision:task.revision+1,reviewRound:1,lastReview:{verdict:'changes_requested'}};
	assert.deepEqual(runs.reworkCases(returned,'dev').rows.map(x=>x.index),[1,5]);
	task.revision+=2;
	task.reviewRound++;
	await submit('export function findMentions(s){return s.includes("。") ? ["b"] : ["a","b"]}');
	const fresh=restart();
	const next=await invoke('verify');
	assert.equal(next.cases.failed,1);
	assert.deepEqual(next.findings,{implementation:[],withheld:[6],expectationError:[],repeated:[6]});
	assert.match(next.hint,/askHuman/);
	await assert.rejects(request(fresh,next.failures[0]),/不能用作退修/);
	assert.throws(()=>fresh.require(task,qa),/仍有失败/);
});

test('九批历史的末批失败、截断与中途改写均不能交单，QA 另加盲测并重跑九批',async t=>{
	if (process.platform!=='darwin') return;
	const f=await fixture(t,{submission:'export function double(x){return x===2304?0:2*x;}'});
	const {dir,root,task,service,runs,calls,invoke,qa,submit,shell}=f;
	const target={file:'src.mjs',test:'src.test.mjs',fn:'double'};
	const suites=Array.from({length:9},(_,i)=>({fn:'double',args:[],cases:Array.from({length:256},(_,j)=>{
		const x=i*256+j+1;
		return [x,2*x];
	})}));
	installRegressionSeed({id:'p',dir,root,task,target,suites,batched:true});
	task.status='in_progress';
	const sessionId='dev-session';
	service.state.members.dev={id:'dev',kind:'agent',sessionId,status:'running',role:'工程师'};
	const exec={agent:{id:sessionId},signal:new AbortController().signal};
	const args={taskId:task.id,artifacts:task.writeScopes,expectedRevision:task.revision};
	const check=async()=>{
		assert.equal((await runs.submitTest(exec,args,'dev')).pass,true);
		return runs.preview(exec,args,'dev');
	};
	const issue=await check();
	assert.equal(issue.total,2304);
	assert.deepEqual(issue.rows.map(r=>r.index),[2304]);
	assert.equal(calls.length,10);
	await assert.rejects(runs.requirePreflight(task,sessionId),/回归/);
	await submit(f.source);
	assert.equal(await check(),undefined);
	assert.ok(await runs.requirePreflight(task,sessionId));
	const run=shell.run;
	shell.run=async(...a)=>({...await run(...a),output:''});
	await assert.rejects(check(),/不完整/);
	await assert.rejects(runs.requirePreflight(task,sessionId),/回归/);
	shell.run=async(...a)=>{
		const result=await run(...a);
		if (a[1].command.includes('DSH_QA')) writeFileSync(join(root,'src.test.mjs'),'// changed');
		return result;
	};
	await assert.rejects(check(),/版本/);
	await assert.rejects(runs.requirePreflight(task,sessionId),/回归/);
	shell.run=run;
	await submit(f.source);
	assert.equal(await check(),undefined);
	assert.ok(await runs.requirePreflight(task,sessionId));
	task.status='pending_acceptance';
	task.revision++;
	const known=await invoke('verify',JSON.stringify(suites[0]));
	assert.equal(known.cases.total,2304);
	assert.throws(()=>runs.require(task,qa),/独立用例/);
	const fresh=await invoke('cases',JSON.stringify({fn:'double',args:[],cases:[[-9,-18],[-5,-10],[-3,-6],[0,0]]}));
	assert.equal(fresh.cases.total,2308);
	assert.equal(fresh.cases.batchSeqs.length,10);
	runs.require(task,qa);
});

test('工程师按原因和页码复查本版失败，不能跨人、跨重启、跨文件版本或取得通过项',async t=>{
	if (process.platform!=='darwin') return;
	const f=await fixture(t,{submission:'export function double(x) { if (x>20) throw Error(); return x===1?2:0; }'});
	const {runs,task,calls,source,service,submit,restart}=f;
	const cases=Array.from({length:38},(_,i)=>[i+1,(i+1)*2]);
	provision({...f,body:JSON.stringify({fn:'double',cases,args:[]})});
	task.status='in_progress';
	const exec={agent:{id:'dev-session'},signal:new AbortController().signal};
	const args={taskId:'t',expectedRevision:task.revision,artifacts:task.writeScopes};
	const read=(query,offset=0)=>runs.regressions(exec,{...args,query,offset},'dev');
	assert.equal((await runs.submitTest(exec,args,'dev')).pass,true);
	const result=await runs.preview(exec,args,'dev');
	assert.equal(result.failed,37);
	assert.deepEqual(result.patterns.map(g=>g.count),[19,18]);
	const indexed=result.patterns.map(p=>p.query);
	result.patterns[0].query='mutated';
	const seen=[];
	const before=calls.length;
	for (const query of indexed) {
		let offset=0;
		do {
			const page=await read(query,offset);
			assert.ok(page.rows.length<=12);
			assert.equal(page.query,query);
			assert.equal(page.offset,offset);
			for (const row of page.rows) {
				assert.equal(row.actual,row.input>20?'[throws]':'0');
				assert.equal(row.expected,row.input*2);
				assert.deepEqual(page.args[row.group],[]);
				seen.push(row.index);
			}
			const first=page.rows[0].input;
			page.rows[0].input='mutated';
			assert.equal((await read(query,offset)).rows[0].input,first);
			offset=page.nextOffset;
		} while (offset!==undefined);
	}
	assert.deepEqual(seen,Array.from({length:37},(_,i)=>i+2));
	assert.equal((await read(result.query,36)).rows[0].index,38);
	for (const offset of [-1,37,1.5]) await assert.rejects(read(result.query,offset),/页码/);
	await assert.rejects(read(result.query+':200'),/自查组/);
	const request={...args,query:result.query};
	await assert.rejects(runs.regressions(exec,request,'qa'),/自查/);
	await assert.rejects(runs.regressions(f.exec,request,'dev'),/自查/);
	await assert.rejects(runs.regressions(exec,{...request,expectedRevision:0},'dev'),/自查/);
	await assert.rejects(runs.requirePreflight(task,'dev-session'),/回归/);
	assert.equal(calls.length,before);
	await assert.rejects(restart().regressions(exec,request,'dev'),/自查/);
	await submit(source);
	await assert.rejects(read(result.query),/自查/);
	assert.equal((await runs.submitTest(exec,args,'dev')).pass,true);
	assert.equal(await runs.preview(exec,args,'dev'),undefined);
	await assert.rejects(read(result.query),/自查/);
});

test('指定测试首次断言失败附带的历史诊断也能按需读取，下一轮不能沿用旧页',async t=>{
	if (process.platform!=='darwin') return;
	const f=await fixture(t,{submission:'export function double(x){return 9;}'});
	provision(f);
	const {task,runs}=f;
	task.status='in_progress';
	const exec={agent:{id:'dev-session'},signal:new AbortController().signal};
	const args={taskId:'t',expectedRevision:task.revision,artifacts:task.writeScopes};
	const first=await runs.submitTest(exec,args,'dev');
	assert.equal(first.failed,true);
	const query=first.history.patterns[0].query;
	const read=()=>runs.regressions(exec,{...args,query},'dev');
	assert.deepEqual((await read()).rows.map(row=>row.actual),['9','9','9','9']);
	const second=await runs.submitTest(exec,args,'dev');
	assert.equal(second.failed,true);
	assert.equal(second.history,undefined);
	await assert.rejects(read(),/自查/);
});

test('QA 登记前按开工签名和实际转义检查整批，错误不执行、不封存，修正后可独立复验',async t=>{
	if (process.platform!=='darwin') return;
	const target={file:'lib/domain/rich-message.js',test:'test/rich-message.test.js',fn:'findMentions'};
	const {dir,root,task,runs,qa,invoke,calls,restart}=await fixture(t,{
		files:[target.file,target.test],fn:target.fn,
		base:'export function findMentions(body, members, { leadingOnly = false } = {}) { return []; }',
		// Deliberately no destructuring in the candidate. The check must read
		// the original signature, and never infer a type from the candidate.
		submission:`export function findMentions(text, members, opts) {
			if (opts?.leadingOnly) text=text.split(' ')[0];
			return members.filter(m=>text.includes('@'+m.name)).map(m=>m.id);
		}`,
		testCode:"import {findMentions} from '../lib/domain/rich-message.js'; import {deepStrictEqual} from 'node:assert'; deepStrictEqual(findMentions('@乙',[{id:'b',name:'乙'}]),['b']);",
	});
	const members=[{kind:'agent',id:'a',name:'甲'},{kind:'agent',id:'b',name:'乙'}];
	const batch=cases=>({fn:target.fn,args:[members],cases});
	const seed=batch([['@甲',['a']],['@乙',['b']],['@甲 @乙',['a','b']],['正文',[]]]);
	installRegressionSeed({dir,id:'p',root,task,target,suites:[seed]});
	const literal=String.raw`\u005c@甲 \\@乙`;
	const wrong=JSON.stringify(batch([['@乙 正文',['b']],[literal,['b']],['@甲 说明 @乙',['a'],true]]));
	const corrected=JSON.stringify(batch([['@乙 正文',['b']],[literal,['a','b']],['@甲 说明 @乙',['a'],{leadingOnly:true}]]));
	await assert.rejects(invoke('verify',wrong),/第 2 行.*二次解码.*第 3 行.*leadingOnly/);
	assert.equal(calls.length,0);
	assert.equal(runs.seal(task),undefined);
	assert.throws(()=>runs.require(task,qa),/verify/);
	const checked=await invoke('verify',corrected);
	assert.equal(checked.cases.failed,0);
	assert.equal(checked.cases.total,7);
	runs.require(task,qa);
	const sealed=runs.seal(task);
	const previousCalls=calls.length;
	await assert.rejects(invoke('cases',wrong),/未登记/);
	assert.equal(calls.length,previousCalls);
	assert.deepEqual(runs.seal(task),sealed);
	assert.throws(()=>runs.require(task,qa),/verify/);
	const restored=restart();
	const replay=await invoke('verify');
	assert.equal(replay.cases.failed,0);
	assert.equal(replay.cases.total,7);
	assert.deepEqual(restored.seal(task),sealed);
	restored.require(task,qa);
});

test('独立争议从真实失败生成，人工答复后仍须核验，下一卡只复用明确确认的完整实参',async t=>{
	if (process.platform!=='darwin') return;
	const {TeamService}=await import('../lib/host/service.js');
	const {regressionSuites}=await import('../lib/host/regression-store.js');
	const target={file:'lib/domain/rich-message.js',test:'test/rich-message.test.js',fn:'findMentions'};
	const {dir,root,task,service,runs,qa,restart,invoke}=await fixture(t,{
		files:[target.file,target.test],fn:target.fn,base:'export function findMentions(){return []}',
		submission:'export function findMentions(){return ["a","b"]}',
		testCode:"import {findMentions} from '../lib/domain/rich-message.js'; import {deepStrictEqual} from 'node:assert'; deepStrictEqual(findMentions('@甲 @乙'),['a','b']);",
	});
	const members=[{kind:'agent',id:'a',name:'甲'},{kind:'agent',id:'b',name:'乙'}];
	const batch=cases=>({fn:target.fn,args:[members],cases});
	const seed=batch(['@甲 @乙','@甲 @乙 @甲','@甲 @乙 @乙','@甲 @乙！'].map(x=>[x,['a','b']]));
	installRegressionSeed({dir,id:'p',root,task,target,suites:[seed],ruleSet:'dsh-mentions-v1'});
	const events=[],inbox=service.state.inbox={};
	Object.assign(service,{now:Date.now,humanId:()=>'user',reviewRuns:runs,ledger:{events,async append(e){
		events.push(structuredClone(e));
		const p=e.payload;
		if (e.type==='inbox/item-created') inbox[p.itemId]=structuredClone(p);
		else if (e.type==='inbox/acked') Object.assign(inbox[p.itemId],{state:p.state,decision:p.decision});
		else assert.fail('私有验收命题不得发入任务讨论');
	}}});
	const cmd={actor:{kind:'agent',memberId:'qa'},sessionId:'s',projectId:'p'};
	const payload={qaRuling:true,taskId:'t',expectedRevision:task.revision,questions:['伪造的要求']};
	const ask=()=>TeamService.prototype.requestDecision.call(service,cmd,payload);
	await assert.rejects(ask(),/verify/);
	const first=await invoke('verify',JSON.stringify(batch([['某人@乙？',['b']],['其人@乙？',['b']]])));
	assert.deepEqual(first.findings.withheld,[5,6]);
	assert.match(first.hint,/query=rulings/);
	const {item}=await ask();
	assert.equal(item.ref.humanOnly,true);
	assert.match(item.ref.questions[0].text,/某人/);
	assert.deepEqual(item.ref.qaRuling.editable,['case5','case6']);
	await assert.rejects(TeamService.prototype.ack.call(service,{projectId:'p',actor:{kind:'human',memberId:'user'}},
		{itemId:item.id,disposition:'done',decision:null}),/正式决策/);
	assert.equal((await ask()).duplicate,true);
	const answer=(value,kind='human')=>TeamService.prototype.answerDecision.call(service,{projectId:'p',actor:{kind,memberId:'user'}},
		{itemId:item.id,answers:[{id:'case5',value},{id:'case6',value:'暂不确认'}]});
	await assert.rejects(answer('确认登记预期并复用','agent'));
	await assert.rejects(answer('我猜应该可以'));
	const store=service.reviewRuns=restart();
	const reply=await answer('更正并复用 ["a","b"]');
	assert.equal(reply.entry,null);
	assert.ok(events.at(-1).payload.answerWakeKey);
	assert.throws(()=>store.require(task,qa),/verify/);
	const again=await invoke('verify');
	assert.deepEqual(again.findings.withheld,[6]);
	assert.equal(again.cases.failed,1);
	assert.throws(()=>store.require(task,qa),/仍有失败/);
	await assert.rejects(ask(),/不重复询问/);
	const history=changes=>regressionSuites({dir,id:'p',service},{...task,...changes},root,target);
	assert.deepEqual(history({}),[seed]);
	assert.deepEqual(history({id:'next'}),[seed,batch([['某人@乙？',['a','b']]])]);
	assert.deepEqual(history({id:'next',qaChecklist:['更换要求']}),[]);
});

test('没有历史回归的任务在首次交单和 QA 之间重启，仍然必须做独立用例',async t=>{
	if (process.platform!=='darwin') return;
	const {service,task,runs,qa,restart,invoke,body}=await fixture(t);
	task.status='in_progress';
	service.state.members.dev={kind:'agent',role:'工程师',status:'running',sessionId:'s2',id:'dev'};
	await runs.requirePreflight(task,'s2');
	task.status='pending_acceptance';
	task.revision++;
	service.delivery=deliveryBook();
	const fresh=restart();
	assert.equal(fresh.mode(task,'qa'),'initial');
	assert.throws(()=>fresh.require(task,qa),/verify/);
	const named=await invoke('verify');
	assert.equal(named.named.pass,true);
	assert.throws(()=>fresh.require(task,qa),/cases/);
	assert.equal((await invoke('cases',body)).cases.failed,1);
	assert.throws(()=>fresh.require(task,qa),/仍有失败/);
});

test('自查 744→927 立即停止原方案，降至 786 仍看最低版。新方案必须重跑全量并取得本版回执',async t=>{
	if (process.platform!=='darwin') return;
	const f=await fixture(t,{submission:'export function double(x){return x<=744?0:2*x;}'});
	const {task,dir,root,service,runs,calls,submit,source}=f;
	const target={file:'src.mjs',test:'src.test.mjs',fn:'double'};
	const suites=Array.from({length:4},(_,i)=>({fn:'double',args:[],cases:Array.from({length:250},(_,j)=>{
		const x=i*250+j+1;
		return [x,2*x];
	})}));
	installRegressionSeed({id:'p',dir,root,task,target,suites,batched:true});
	task.status='in_progress';
	const sessionId='dev-session';
	service.state.members.dev={id:'dev',kind:'agent',sessionId,status:'running',role:'工程师'};
	const exec={agent:{id:sessionId},signal:new AbortController().signal};
	const args={taskId:'t',expectedRevision:task.revision,artifacts:task.writeScopes};
	const run=async summary=>{
		const req={...args,summary};
		const test=await runs.submitTest(exec,req,'dev');
		return test.failed?test.history:runs.preview(exec,req,'dev');
	};
	const first=await run();
	assert.equal(first.failed,744);
	const version=(await workspaceFile(root,target.file)).sha256;
	await submit('export function double(x){return x>1 && x<=928?0:2*x;}');
	const second=await run();
	assert.equal(second.failed,927);
	assert.equal(second.progress.previous,744);
	assert.equal(second.strategy.reason,'regressed');
	assert.equal(second.strategy.bestSource,version);
	assert.equal(second.strategy.regressed,184);
	assert.equal(second.strategy.focus.example,745);
	const page=await runs.regressions(exec,{...args,...second.strategy.focus},'dev');
	assert.equal(page.rows[0].index,745);
	const before=calls.length;
	assert.equal((await run()).unchanged,true);
	await submit('export function double(x){return x>1 && x<=787?0:2*x;}');
	await assert.rejects(run('已修好'),/换方案/);
	await assert.rejects(run('根因：具体原因。新方案：改用什么方法'),/换方案/);
	assert.equal(calls.length,before);
	const plan='根因：区间分支计算错误。新方案：去掉特殊处理改为统一运算。';
	const third=await run(plan);
	assert.equal(third.failed,786);
	assert.equal(third.progress.stalled,false);
	assert.equal(third.strategy.reason,'stalled');
	assert.equal(third.strategy.bestFailed,744);
	assert.equal(third.strategy.stalls,2);
	await assert.rejects(runs.requirePreflight(task,sessionId),/历史回归/);
	await submit(source);
	await assert.rejects(run(plan),/换方案/);
	assert.equal(calls.length,before+5);
	assert.equal(await run('根因：旧实现仍会跳过区间。新方案：每个输入都乘二。'),undefined);
	assert.equal(calls.length,before+10);
	assert.ok(await runs.requirePreflight(task,sessionId));
	assert.equal(task.status,'in_progress');
	assert.equal(task.reviewRound,0);
});

test('正常迁移的单条失败可继续定位，连续两个版本未改善的失败组须重诊。换会话不沿用旧回执',async t=>{
	if (process.platform!=='darwin') return;
	const f=await fixture(t,{submission:'export function double(x){return x===1?2:0;}'});
	const {task,service,runs,submit}=f;
	provision(f);
	task.status='in_progress';
	const args={taskId:'t',expectedRevision:task.revision,artifacts:task.writeScopes};
	const exec={agent:{id:'dev-session'},signal:new AbortController().signal};
	const run=async()=>{
		assert.equal((await runs.submitTest(exec,args,'dev')).pass,true);
		return runs.preview(exec,args,'dev');
	};
	assert.equal((await run()).failed,3);
	await submit('export function double(x){return x===1?2:7;}');
	assert.equal((await run()).strategy,undefined);
	await submit('export function double(x){return x===1?2:9;}');
	assert.equal((await run()).strategy.reason,'stalled');
	await submit(f.source);
	await assert.rejects(run(),/换方案/);
	service.state.members.dev.sessionId=exec.agent.id='replaced';
	await assert.rejects(runs.requirePreflight(task,'replaced'),/历史回归/);
	assert.equal(await run(),undefined);
	assert.ok(await runs.requirePreflight(task,'replaced'));
});
