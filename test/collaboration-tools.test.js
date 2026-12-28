import test from 'node:test';
import assert from 'node:assert/strict';
import {workspaceDenial,workspaceTool} from '../lib/host/collaboration-tools.js';

const projectId = 'prj_peer_ws_'+'a'.repeat(24);
const projectOf = id => id==='leader' || id==='worker' ? {projectId} : id==='main' ? {projectId:'prj_main'} : null;
const session = (id,header={})=>({id,session:{header}});

test('远程团队只用已绑定的工作区，首次唤醒、子会话和陈旧绑定都不能借用本机工具',async()=>{
	const blocked = (agent,name,action)=>workspaceDenial({agent,name,arguments:{action}},projectOf);
	const leader = session('leader',{cwd:'root/'+projectId});
	const worker = session('worker',{parentSession:'leader'});
	const unbound = session('waiting',{cwd:'root/'+projectId});
	const child = session('child',{parentSession:'leader'});
	const mismatch = session('worker',{cwd:'root/prj_peer_ws_'+'b'.repeat(24)});
	for (const agent of [leader,worker]) {
		assert.match(blocked(agent,'cua_run_code'),/不可操作本机/);
		assert.match(blocked(agent,'team','remove'),/不能用于/);
		assert.equal(blocked(agent,'team','tasks'),undefined);
		assert.equal(blocked(agent,'wenyuan_workspace'),undefined);
		assert.equal(blocked(agent,'wenyuan_submit_pr'),undefined);
	}
	for (const agent of [unbound,child,mismatch]) {
		assert.match(blocked(agent,'wenyuan_workspace'),/绑定/);
		assert.match(blocked(agent,'shell'),/绑定/);
	}
	assert.equal(blocked(session('main'),'shell'),undefined);
	const requests=[];
	const tool = workspaceTool({projectOf,collaboration:{workspaceFromTeam:async(...args)=>requests.push(args)}});
	for (const agent of [session('main'),unbound,child,mismatch]) {
		assert.equal((await tool.execute({op:'read',path:'file'},{agent})).ok,false);
	}
	assert.equal(requests.length,0);
	await tool.execute({op:'read',path:'file',length:123456},{agent:worker});
	await tool.execute({op:'write',path:'file',version:null,content:'abc'},{agent:leader});
	assert.deepEqual(requests[0],[projectId,'read',{op:'read',path:'file',length:65536}]);
	assert.equal(requests[1][0],projectId);
	assert.equal(requests[1][1],'write');
	assert.ok(requests[1][2].operationId);
});
