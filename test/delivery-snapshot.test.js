import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReviewRuns } from '../lib/host/review-runs.js';
import { deliveryBook } from '../lib/host/delivery-progress.js';
import { installRegressionSeed } from '../lib/host/regression-store.js';
import { workspaceFile } from '../lib/host/attachment-routes.js';

const skip=process.platform!=='darwin'||!existsSync('/usr/bin/sandbox-exec');
async function fixture(t) {
	const dir=mkdtempSync(join(tmpdir(),'delivery-snapshot-'));
	t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const root=join(dir,'work');
	mkdirSync(root);
	const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
	const files=['src.mjs','src.test.mjs'];
	const write=(path,text)=>writeFileSync(join(root,path),text);
	write(files[0],'export function double(x) { return 0; }');
	write(files[1],'// initial');
	git('init','-q');
	git('add','.');
	git('-c','user.name=Test','-c','user.email=test@example.org','-c','commit.gpgsign=false','commit','-qm','base');
	const task={id:'t',title:'修复 double',resultDefinition:'修复 double，运行 node --test src.test.mjs。',
		qaChecklist:['独立验证'],status:'in_progress',revision:2,reviewRound:0,
		deliveryBase:git('rev-parse','HEAD'),deliveryDepth:'checked',codeDelivery:true,writeScopes:files,
		qaRequired:true,assigneeId:'dev'};
	const qa={id:'qa',sessionId:'review',kind:'agent',status:'running',duty:'qa',role:'QA'};
	const dev={id:'dev',sessionId:'coder',kind:'agent',status:'running',role:'工程师'};
	const hold={taskId:'t',humanOnly:true,deliveryBudget:{revision:2,reason:'phase-time',cycle:'initial'}};
	const state={projects:{p:{status:'active',workspacePath:root}},hostSessionId:'host',
		tasks:{t:task},threads:{},members:{qa,dev},inbox:{pause:{ref:hold,state:'unread'}}};
	const service={state,delivery:deliveryBook()};
	const runtime={dir,id:'p',service};
	await service.delivery.remember(task,root,files[0]);
	const target={file:files[0],test:files[1],fn:'double'};
	const suites=[{fn:'double',args:[],cases:[[1,2],[2,4],[3,6],[4,8]]}];
	installRegressionSeed({dir,id:'p',root,task,target,suites});
	write(files[0],'export function double(x) { return 2*x; }\n');
	write(files[1],`import test from 'node:test';
import {strict as assert} from 'node:assert';
import {writeFileSync} from 'node:fs';
import {double} from './src.mjs';
test('double',()=>{
	assert.equal(double(1),2);
	assert.throws(()=>writeFileSync('workspace-mutation','denied'));
});`);
	const agentOf=id=>({id,session:{id,header:{id,origin:'subagent',parentSession:'host',cwd:root}}});
	const permissions={sandbox:'danger-full-access',approval:'never'};
	const permissionPresets={resolve:()=>permissions};
	const sandboxPolicy={overrideOf:()=>permissions.sandbox};
	const shell={available:()=>true,run:()=>assert.fail('must not fake a tool step')};
	const runs=createReviewRuns({runtime,shell,permissionPresets,sandboxPolicy});
	const options={stage:'build',cycle:'initial',reason:'phase-time',agent:agentOf('coder')};
	const snapshot=()=>runs.snapshot(task,options);
	return {snapshot,runs,permissions,options,task,qa,service,agentOf,state,root,write,shell,dir,hold};
}

test('超限保存可按摘要恢复的私有候选，指定与历史测试均复跑，不给交单或验收回执',{skip},async t=>{
	const {snapshot,root,dir,task,runs,service}=await fixture(t);
	const result=await snapshot();
	assert.equal(result.status,'verified',result.message);
	assert.deepEqual(result.counts,{namedPassed:1,namedFailed:0,regressionTotal:4,regressionFailed:0});
	assert.equal(task.status,'in_progress');
	assert.equal(service.delivery.entry(task,'coder').latest,undefined);
	assert.equal(runs.seal(task),undefined);
	const path=join(dir,result.file);
	assert.equal(statSync(path).mode & 0o077,0);
	const bytes=readFileSync(path);
	assert.equal(createHash('sha256').update(bytes).digest('hex'),result.digest);
	for (const {name,base64,sha256} of JSON.parse(bytes).files) {
		assert.deepEqual(Buffer.from(base64,'base64'),readFileSync(join(root,name)));
		assert.equal((await workspaceFile(root,name)).sha256,sha256);
	}
	assert.equal(existsSync(join(root,'workspace-mutation')),false);
	assert.equal((await snapshot()).file,result.file);
	assert.equal(readdirSync(dir).filter(p=>p.startsWith('candidate-')).length,1);
});

test('指定测试或历史用例失败时保留版本和两组结果，不回显代码',{skip},async t=>{
	const {snapshot,write,dir}=await fixture(t);
	write('src.mjs','export function double(x){ return x===3 ? -1 : 2*x; } // private source');
	const wrong=await snapshot();
	assert.equal(wrong.status,'failed');
	assert.equal(wrong.counts.namedFailed,0);
	assert.equal(wrong.counts.regressionFailed,1);
	write('src.test.mjs','throw Error("private source")');
	const both=await snapshot();
	assert.equal(both.status,'failed');
	assert.equal(both.counts.namedFailed,1);
	assert.equal(both.counts.regressionFailed,1);
	assert.notEqual(wrong.file,both.file);
	assert.ok(existsSync(join(dir,wrong.file)));
	assert.doesNotMatch(JSON.stringify(both),/private source/);
});

test('执行环境不可用时仍能保存已绑定的双文件候选，绝不运行命令',async t=>{
	const {snapshot,shell,dir}=await fixture(t);
	shell.available=()=>false;
	const held=await snapshot();
	assert.equal(held.status,'saved');
	assert.ok(existsSync(join(dir,held.file)));
	assert.equal(held.counts,undefined);
});

test('权限不明不执行，跨工作区、陈旧暂停、越界修改不能生成可信检查结果',{skip},async t=>{
	const {snapshot,write,permissions,hold,options,dir,root}=await fixture(t);
	permissions.approval='ask';
	assert.equal((await snapshot()).status,'saved');
	permissions.approval='never';
	options.agent.session.header.cwd=dir;
	assert.equal((await snapshot()).status,'saved');
	options.agent.session.header.cwd=root;
	hold.deliveryBudget.cycle='another';
	assert.equal((await snapshot()).status,'unavailable');
	hold.deliveryBudget.cycle='initial';
	write('other.mjs','// unrelated');
	assert.equal((await snapshot()).status,'unavailable');
});

test('验收暂停核对原交单指纹，复验通过也不签收，修改文件后不沿用',{skip},async t=>{
	const {snapshot,runs,options,task,qa,root,write,agentOf}=await fixture(t);
	options.stage='review';
	options.agent=agentOf('review');
	task.status='pending_acceptance';
	task.reviewTargetId=qa.id;
	task.evidence=await Promise.all(task.writeScopes.map(async label=>({
		label,kind:'artifact',ref:'sha256:'+(await workspaceFile(root,label)).sha256})));
	assert.equal((await snapshot()).status,'verified');
	assert.throws(()=>runs.require(task,qa),/verify/);
	write('src.mjs','export function double(x){return x*2;}');
	assert.equal((await snapshot()).status,'saved');
});

test('首次自查后只有可核实的代理讨论，预算暂停可保存副本，不借此执行或放行',{skip},async t=>{
	const {service,state,snapshot,runs,task}=await fixture(t);
	state.threads.t={headSeq:1,entries:[{seq:1,kind:'discussion',eventId:'e',authorId:'dev'}]};
	assert.equal((await snapshot()).status,'unavailable');
	const event={projectId:'p',type:'thread/posted',id:'e',actor:{kind:'agent',memberId:'dev'},payload:{taskId:'t'}};
	service.ledger={events:[event]};
	const copy=await snapshot();
	assert.equal(copy.status,'saved');
	assert.ok(copy.digest);
	assert.equal(copy.counts,undefined);
	assert.equal(runs.seal(task),undefined);
	assert.equal(service.delivery.entry(task,'coder').latest,undefined);
	event.actor.kind='human';
	assert.equal((await snapshot()).status,'unavailable');
});
