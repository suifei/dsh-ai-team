import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { workspaceFile } from '../lib/host/attachment-routes.js';
import { repairView } from '../lib/host/repair-view.js';
import { describeWake } from '../lib/host/waker.js';

async function fixture(t, large=false) {
	const root=mkdtempSync(join(tmpdir(),'team repair view '));
	t.after(()=>rmSync(root,{recursive:true,force:true}));
	const git=(...args)=>execFileSync('git',args,{cwd:root,encoding:'utf8'}).trim();
	const write=(path,body)=>writeFileSync(join(root,path),body);
	const paths=['calc.mjs','calc.test.mjs'];
	const before='// unrelated-top\n'+'// outside\n'.repeat(150);
	const after='// outside\n'.repeat(150)+'// unrelated-bottom\n';
	for (const name of paths) write(name,before+'// obsolete\n'+after);
	git('init','-q');
	git('add','.');
	git('-c','user.email=dev@example.org','-c','user.name=Dev','-c','commit.gpgsign=false','commit','-qm','base');
	write(paths[0],before+'export function calc(n) {\n'+(large?'// padding\n'.repeat(2000):'')+'\treturn n+1;\n}\n'+after);
	write(paths[1],before+'check(calc(0),1);\n'+after);
	const evidence=await Promise.all(paths.map(async label=>({kind:'artifact',label,
		ref:'sha256:'+(await workspaceFile(root,label)).sha256})));
	const task={id:'t',projectId:'p',title:'修复 calc',assigneeId:'dev',reviewerId:'qa',
		status:'in_progress',revision:6,submittedRevision:5,reviewRound:2,
		codeDelivery:true,deliveryBase:git('rev-parse','HEAD'),deliveryDepth:'checked',writeScopes:paths,evidence,
		resultDefinition:'只改 calc.mjs 和 calc.test.mjs，运行 node --test calc.test.mjs。',qaRequired:true,
		qaChecklist:['独立核验'],qaSuite:{count:1},lastReview:{verdict:'changes_requested',round:2,reviewerId:'qa',note:'应返回 6'}};
	const state={projects:{p:{status:'active',workspacePath:root}},tasks:{t:task},threads:{},hostSessionId:'host',
		members:{dev:{id:'dev',kind:'agent',role:'编程',sessionId:'dev-session',status:'idle'},
			qa:{id:'qa',kind:'agent',role:'QA',sessionId:'qa-session',status:'running'}}};
	const runtime={id:'p',service:{state}};
	const view=()=>repairView(runtime,task,'dev');
	const wake=repairView=>describeWake({reason:'changes_requested',taskId:'t',memberId:'dev',projectId:'p'},
		state,{repairView,reworkCases:{args:{0:[]},rows:[{group:0,input:5,expected:6}]}});
	return {state,task,runtime,view,wake,write};
}

test('退修只携带当前两份交付的改动片段、真实行号和失败样本，保留原要求',async t=>{
	const {state,task,view,wake}=await fixture(t);
	const original=structuredClone(state);
	const snippets=await view();
	assert.ok(snippets);
	assert.deepEqual(state,original);
	const text=wake(snippets);
	assert.match(text,/【本版代码片段】/);
	assert.match(text,/calc\.mjs L147–159/);
	assert.match(text,/export function calc\(n\) \{\n\treturn n\+1;/);
	assert.match(text,/check\(calc\(0\),1\)/);
	assert.match(text,/"input":5,"expected":6/);
	assert.ok(text.includes(task.resultDefinition));
	assert.doesNotMatch(text,/obsolete|unrelated-|team repair view|dev-session/);
	state.members.dev.sessionId='rebound';
	assert.doesNotMatch(wake(snippets),/【本版代码片段】|return n\+1/);
});

test('超长改动只放两端的完整行，标明范围',async t=>{
	const {view}=await fixture(t,true);
	const {text}=await view();
	assert.ok(text.length<11000);
	assert.equal(text.match(/calc\.mjs L/g).length,2);
	assert.ok(text.includes('export function calc(n)') && text.includes('return n+1'));
});

test('错误角色、过期任务、会话变更、越界或摘要不匹配时不附加源码',async t=>{
	const {runtime,state,task,write,view,wake}=await fixture(t);
	assert.equal(await repairView(runtime,task,'qa'),undefined);
	assert.equal(await repairView(runtime,{...task},'dev'),undefined);
	state.members.dev.role='设计师';
	assert.equal(await view(),undefined);
	state.members.dev.role='编程';
	state.members.dev.projectId='elsewhere';
	assert.equal(await view(),undefined);
	state.members.dev.projectId='p';
	state.members.dev.workspace='/elsewhere';
	assert.equal(await view(),undefined);
	delete state.members.dev.workspace;
	const pending=view();
	state.members.dev.sessionId='rebound';
	assert.equal(await pending,undefined);
	write('other.txt','private\n');
	assert.equal(await view(),undefined);
	rmSync(join(state.projects.p.workspacePath,'other.txt'));
	write('calc.test.mjs','private\n');
	assert.equal(await view(),undefined);
	assert.doesNotMatch(wake(await view()),/private|return n\+1|【本版代码片段】/);
});
