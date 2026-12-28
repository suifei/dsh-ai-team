import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CollaborationCenter } from '../lib/host/collaboration.js';
import { exportCommit, LocalTransfer } from '../lib/host/collaboration-git.js';
import { publicTransport } from '../lib/host/collaboration-public.js';
import { GitWorkspaceManager } from '../lib/host/git-workspace.js';
import { HUMAN_ID, ProjectRuntime } from '../lib/host/project-runtime.js';
import { releaseTask } from '../lib/domain/task.js';

const owner = {kind:'human',memberId:HUMAN_ID};
const token = () => randomBytes(32).toString('hex');

async function hub(t, remote = false) {
	const rootDir = await mkdtemp(join(tmpdir(),'wenyuan-leave-'));
	const workspacePath = join(rootDir,'repo');
	const projectId = 'prj_center';
	await mkdir(workspacePath);
	const git = new GitWorkspaceManager({workspacePath,dataDir:rootDir,projectId});
	await git.run(workspacePath,['init','-q','--initial-branch=main']);
	async function commit(text) {
		await writeFile(join(workspacePath,'item.txt'),text+'\n');
		await git.run(workspacePath,['add','item.txt']);
		await git.run(workspacePath,['-c','user.name=flynn','-c','user.email=flynn@localhost','commit','-qm',text]);
		return git.currentHead();
	}
	await commit('base');
	const runtime = await ProjectRuntime.open({rootDir,workspacePath,projectId,collaboration:true});
	const events = [];
	const center = new CollaborationCenter(runtime,{append:event=>events.push(event)});
	t.after(async()=>{
		await center.stop();
		runtime.close();
		await rm(rootDir,{recursive:true,force:true});
	});
	if (remote) center.enableWorkspace();
	await center.start('127.0.0.1',0);
	const identity = await (await fetch(center.url+'/v1/identity?nonce='+token())).json();
	const send = publicTransport(center.url,identity.ohttp);
	const request = (path,credential,body) => send(path,{
		method:body === undefined && path !== '/v1/leave' ? 'GET' : 'POST',
		headers:credential ? {authorization:'Bearer '+credential} : {},
		body:body === undefined ? undefined : JSON.stringify(body),
	});
	async function pair(approve = true) {
		const credential = token();
		const {code} = center.invite();
		const joined = await request('/v1/join',null,{code,name:'参与端',credential});
		assert.equal(joined.status,200);
		const {id,projectName} = await joined.json();
		assert.equal(projectName,center.service.state.projects[projectId].name);
		if (approve) await center.approve({id});
		const device = await (await request('/v1/device',credential)).json();
		assert.equal(device.id,id);
		return {...device,credential,actor:{kind:'agent',memberId:device.memberId}};
	}
	let number = 0;
	async function claim(device,type = 'report') {
		const task = await center.create({type,title:'待办 '+(++number),body:'检查结果'});
		return center.claim(task.id,device.actor);
	}
	return {center,events,request,pair,claim,git,commit,rootDir};
}

test('远程认领只读写自己的草稿，重送保存和交付不重复，合入后原目录不变',async t=>{
	const {center,request,pair,claim,git} = await hub(t,true);
	const peer = await pair(), other = await pair();
	const task = await claim(peer,'code');
	const issuePath = '/v1/issues/'+task.id;
	const input = {taskId:task.id,attemptId:task.attemptId,revision:task.revision,path:'item.txt'};
	const read = {...input,op:'read'};
	const get = device=>request('/v1/workspace/read',device.credential,read);
	assert.equal(task.workspaceMode,'remote');
	assert.equal((await get(other)).status,403);
	const {head,version,content} = await (await get(peer)).json();
	assert.equal(content,'base\n');
	const save = {...input,op:'write',head,version,content:'new\n',operationId:token()};
	const write = ()=>request('/v1/workspace/write',peer.credential,save);
	const draft = await (await write()).json();
	assert.ok(draft.head && draft.head!==head);
	assert.equal((await (await write()).json()).head,draft.head);
	const submit = ()=>request(issuePath+'/submit',peer.credential,{...input,head:draft.head,summary:'交付'});
	const record = center.recordReview.bind(center);
	center.recordReview = ()=>{ throw new Error('模拟检查写入失败'); };
	assert.ok((await submit()).status>=400);
	assert.equal(center.task(task.id).status,'in_progress');
	center.recordReview = record;
	const pr = await (await submit()).json();
	assert.equal(pr.status,'pending_acceptance');
	assert.equal((await (await submit()).json()).revision,pr.revision);
	assert.equal((await write()).status,403);
	const target = {commit:pr.pr.commit,attemptId:pr.attemptId,revision:pr.revision};
	await center.review(task.id,{...target,decision:'approve'},owner);
	await center.merge(task.id,target);
	assert.equal(center.task(task.id).gitAttempt.state,'integrated');
	assert.equal((await git.run(git.workspacePath,['show',await center.refreshHead()+':item.txt'])).stdout.trim(),'new');
	assert.equal(await git.currentHead(),head);
	assert.equal((await get(peer)).status,409);
});

test('远程认领须核对最新上游，冻结时发生新保存不得交付旧稿',async t=>{
	const {center,git,commit,pair,request} = await hub(t,true);
	const peer=await pair();
	const issue=await center.create({type:'code',title:'核对草稿',body:'以最新稿为准'});
	const old=center.integrationHead;
	const latest=await commit('shared');
	await git.run(git.workspacePath,['update-ref','refs/heads/'+git.integrationBranch,latest,old]);
	await assert.rejects(center.claim(issue.id,peer.actor,{base:old}),{status:409});
	assert.equal(center.task(issue.id).status,'pending');
	const task=await center.claim(issue.id,peer.actor);
	assert.equal(task.base,latest);
	const ids={taskId:task.id,attemptId:task.attemptId,revision:task.revision};
	const save=async(path,head)=>{
		const result=await request('/v1/workspace/write',peer.credential,{...ids,op:'write',operationId:token(),
			path,head,version:null,content:'sample\n'});
		assert.equal(result.status,200);
		return (await result.json()).head;
	};
	const draft=await save('a.txt',latest);
	const perform=center.checkDelivery.bind(center);
	let next;
	center.checkDelivery=async(...args)=>{
		center.checkDelivery=perform;
		next=await save('b.txt',draft);
		return perform(...args);
	};
	const submit=head=>request('/v1/issues/'+task.id+'/submit',peer.credential,{...ids,head});
	assert.equal((await submit(draft)).status,409);
	assert.ok(next && draft!==next);
	assert.equal(center.task(issue.id).status,'in_progress');
	const pr=await (await submit(next)).json();
	assert.equal(pr.pr.draftHead,next);
});

test('远程保存已到写入队列时撤销设备，旧操作不能移动草稿或写回执', {timeout:30000},async t=>{
	const {center,request,pair,claim,git} = await hub(t,true);
	const peer = await pair();
	const task = await claim(peer,'code');
	const {branch} = center.task(task.id).gitAttempt;
	const queued = Promise.withResolvers(), resume = Promise.withResolvers();
	const exclusive = center.exclusive.bind(center);
	center.exclusive = callback=>{
		center.exclusive = exclusive;
		queued.resolve();
		return resume.promise.then(()=>exclusive(callback));
	};
	const pending = request('/v1/workspace/write',peer.credential,{
		taskId:task.id,attemptId:task.attemptId,head:task.base,op:'write',
		operationId:token(),path:'extra.txt',content:'new',version:null,
	});
	try {
		await Promise.race([queued.promise,pending.then(r=>assert.fail('保存意外返回 '+r.status))]);
		await center.revoke(peer.id);
	} finally { resume.resolve(); }
	assert.equal((await pending).status,401);
	assert.equal((await git.run(git.workspacePath,['rev-parse',branch])).stdout.trim(),task.base);
	assert.equal((await git.run(git.workspacePath,['for-each-ref','--format=%(refname)','refs/dsh-ai-team/receipt/'+task.attemptId+'/'])).stdout.trim(),'');
	assert.equal(center.task(task.id).status,'pending');
});

test('待批设备可以撤回自己的申请，失效凭据不能查询项目或撤销其他设备',async t=>{
	const {center,request,pair} = await hub(t);
	const peer = await pair(false);
	const other = await pair();
	assert.equal(peer.approved,false);
	assert.equal(peer.projectName,center.service.state.projects[center.runtime.id].name);
	assert.equal(peer.expiresAt,null);
	assert.equal((await request('/v1/leave',null,{id:other.id})).status,401);
	const left = await request('/v1/leave',peer.credential,{id:other.id});
	assert.equal(left.status,200);
	assert.deepEqual(await left.json(),{left:true,released:0});
	await assert.rejects(center.approve({id:peer.id}),{status:404});
	assert.equal((await request('/v1/device',other.credential)).status,200);
	center.db.prepare('UPDATE collab_devices SET expires_at = ? WHERE id = ?').run(Date.now()-1,other.id);
	for (const [device,code] of [[peer,'DEVICE_REVOKED'],[other,'DEVICE_EXPIRED']]) {
		const retry = await request('/v1/join',null,{code:center.invite().code,name:'重新加入',credential:device.credential});
		assert.equal(retry.status,401);
		for (const path of ['/v1/device','/v1/issues','/v1/leave']) {
			const response = await request(path,device.credential,path==='/v1/leave' ? {} : undefined);
			assert.equal(response.status,401);
			assert.equal((await response.json()).error.code,code);
		}
	}
});

test('撤销时已经在读取的任务列表和排队中的认领都必须复验凭据',async t=>{
	const {center,request,pair} = await hub(t);
	const peer = await pair();
	const task = await center.create({title:'申请后读取',body:'内部任务'});
	const started = Promise.withResolvers();
	const finish = Promise.withResolvers();
	const refresh = center.refreshHead.bind(center);
	center.refreshHead = async () => {
		started.resolve();
		await finish.promise;
		return refresh();
	};
	const reading = request('/v1/issues',peer.credential);
	await Promise.race([started.promise,reading.then(()=>assert.fail('任务读取被提前结束'))]);
	// 让移除先排队，随后旧凭据通过认领的首轮校验，再放行两次写入。
	const unblock = Promise.withResolvers();
	const queued = Promise.withResolvers();
	const enqueue = center.exclusive.bind(center);
	enqueue(()=>unblock.promise);
	const revoke = center.revoke(peer.id);
	center.exclusive = action => { queued.resolve(); return enqueue(action); };
	const claiming = request('/v1/issues/'+task.id+'/claim',peer.credential,{});
	await Promise.race([queued.promise,claiming]);
	unblock.resolve();
	await revoke;
	finish.resolve();
	assert.equal((await reading).status,401);
	assert.equal((await claiming).status,401);
	assert.equal(center.task(task.id).assigneeId,null);
});

test('撤销后归还中断，重复退出及中枢重启能补收原设备任务，保留有效设备任务',async t=>{
	const {center,request,pair,claim} = await hub(t);
	const peer = await pair();
	const task = await claim(peer);
	const sibling = await claim(peer);
	const active = await claim(await pair());
	const release = center.returnIssue;
	center.returnIssue = async id => {
		if (id === task.id) throw new Error('模拟归还中断');
		return release.call(center,id);
	};
	try {
		assert.equal((await request('/v1/leave',peer.credential)).status,500);
	} finally {
		center.returnIssue = release;
	}
	assert.equal(center.task(sibling.id).status,'pending');
	assert.equal((await request('/v1/device',peer.credential)).status,401);
	assert.equal((await request('/v1/leave',peer.credential,{})).status,401);
	assert.equal(center.task(task.id).status,'pending');
	const stale = await pair();
	const orphan = await claim(stale);
	const expired = await pair();
	const timedOut = await claim(expired);
	await center.stop();
	center.db.prepare('UPDATE collab_devices SET revoked_at = ? WHERE id = ?').run(Date.now(),stale.id);
	center.db.prepare('UPDATE collab_devices SET expires_at = ? WHERE id = ?').run(Date.now()-1,expired.id);
	await center.start('127.0.0.1',0);
	assert.equal(center.task(orphan.id).status,'pending');
	assert.equal(center.task(timedOut.id).status,'pending');
	assert.equal(center.task(active.id).assigneeId,active.assigneeId);
});

test('离线退出补送时授权已过期，立即归还任务且不恢复访问权',async t=>{
	const {center,request,pair,claim} = await hub(t);
	const peer = await pair();
	const other = await pair();
	const task = await claim(peer);
	center.db.prepare('UPDATE collab_devices SET expires_at = ? WHERE id = ?').run(Date.now()-1,peer.id);
	const reply = await request('/v1/leave',peer.credential,{});
	assert.equal(reply.status,401);
	assert.equal((await reply.json()).error.code,'DEVICE_EXPIRED');
	assert.equal(center.task(task.id).status,'pending');
	assert.equal((await request('/v1/issues',peer.credential)).status,401);
	assert.equal((await center.claim(task.id,other.actor)).assigneeId,other.memberId);
});

test('准备工作树后认领中断，退出清除预留且不扩大普通任务或参与者权限',async t=>{
	const {center,request,pair} = await hub(t);
	const peer = await pair();
	const other = await pair();
	const task = await center.create({type:'code',title:'准备后中断',body:'检查改动'});
	const interrupted = t.mock.method(center.service,'recordGitAttemptSession',async()=>{throw Error('认领中断');});
	await assert.rejects(center.claim(task.id,peer.actor),/认领中断/);
	interrupted.mock.restore();
	const reserved = center.task(task.id);
	assert.equal(reserved.status,'pending');
	assert.equal(reserved.gitAttempt.state,'prepared');
	assert.throws(()=>releaseTask(reserved,peer.actor),{code:'E_INVALID_STATE'});
	assert.equal((await request('/v1/issues/'+task.id+'/return',peer.credential,{})).status,409);
	assert.equal((await request('/v1/leave',peer.credential,{})).status,200);
	assert.equal(center.task(task.id).gitAttempt,null);
	assert.equal(center.task(task.id).assigneeId,null);
	assert.deepEqual(center.task(task.id).claimHistory,[]);
	await assert.rejects(stat(reserved.gitAttempt.worktree),{code:'ENOENT'});
	assert.equal((await center.claim(task.id,other.actor)).assigneeId,other.memberId);
});

test('并发退出只归还本设备未交任务，重加后旧凭据和旧移除请求均不影响新领取',async t=>{
	const {center,request,pair,claim,events} = await hub(t);
	const peer = await pair();
	const other = await pair();
	const code = await claim(peer,'code');
	const report = await claim(peer);
	const theirs = await claim(other);
	const worktree = center.task(code.id).gitAttempt.worktree;
	const replies = await Promise.all([1,2].map(()=>request('/v1/leave',peer.credential,{})));
	assert.deepEqual(replies.map(res=>res.status).sort(),[200,401]);
	assert.deepEqual(await replies.find(res=>res.ok).json(),{left:true,released:2});
	for (const issue of [code,report]) {
		const task = center.task(issue.id);
		assert.equal(task.status,'pending');
		assert.equal(task.assigneeId,null);
		assert.equal(center.issue(task).attemptId,null);
		assert.deepEqual(task.claimHistory,[peer.memberId]);
	}
	await assert.rejects(stat(worktree),{code:'ENOENT'});
	assert.equal(center.task(theirs.id).assigneeId,other.memberId);
	const replacement = await pair();
	const next = await center.claim(code.id,replacement.actor);
	assert.notEqual(next.attemptId,code.attemptId);
	assert.notEqual(next.assigneeId,peer.memberId);
	assert.equal((await request('/v1/leave',peer.credential,{id:replacement.id})).status,401);
	await center.revoke(peer.id);
	assert.equal(center.task(code.id).assigneeId,replacement.memberId);
	assert.equal((await request('/v1/device',replacement.credential)).status,200);
	assert.ok(events.some(e=>e.released===2 && e.memberId===peer.memberId));
	assert.ok(!JSON.stringify(events).includes(peer.credential));
});

test('维护者移除设备同样归还未交任务，已交、退修、原生 PR 和合入记录均保留',async t=>{
	const {center,pair,claim,git,commit,rootDir} = await hub(t);
	const peer = await pair();
	const pending = await claim(peer);
	const report = await claim(peer);
	const sent = await center.submitReport(report.id,{...report,body:'完成',evidence:['第 1 页']},peer.actor);
	await center.review(sent.id,{...sent,decision:'changes',note:'请补充测量依据'},owner);
	const native = await claim(peer,'code');
	// 原平台回执导致退修时任务也会显示为进行中，不能自动关闭或退回。
	await center.service.ledger.append({type:'task/upstream-synced',projectId:center.runtime.id,actor:{kind:'system'},at:Date.now(),
		payload:{taskId:native.id,attemptId:native.attemptId,revision:native.revision+1,base:native.base,summary:'PR 7',
			native:{head:native.base,number:7,state:'open',behind:true,url:'https://example.test/pr/7'}}});
	const submitted = [];
	for (const action of ['review','changes','merge']) {
		const task = await claim(peer,'code');
		const head = await commit(action);
		const file = join(rootDir,action+'.bundle');
		await exportCommit(git,head,task.base,file);
		const pr = await center.submit(task.id,new LocalTransfer(file),{...task,commit:head},peer.actor);
		const target = {commit:head,attemptId:pr.attemptId,revision:pr.revision};
		if (action==='changes') await center.review(task.id,{...target,decision:'changes',note:'请复验'},owner);
		if (action==='merge') {
			await center.review(task.id,{...target,decision:'approve'},owner);
			await center.merge(task.id,target);
		}
		submitted.push(task);
	}
	const preserved = [report,native,...submitted].map(item=>structuredClone(center.issue(center.task(item.id))));
	assert.deepEqual(preserved.map(issue=>issue.status),['in_progress','in_progress','pending_acceptance','in_progress','done']);
	await center.revoke(peer.id);
	assert.equal(center.task(pending.id).status,'pending');
	for (const prior of preserved) assert.deepEqual(center.issue(center.task(prior.id)),prior);
	assert.equal(center.snapshot().people.find(row=>row.id===peer.memberId).delivered,1);
});
