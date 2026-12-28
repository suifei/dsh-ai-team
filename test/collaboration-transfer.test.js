import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CollaborationCenter } from '../lib/host/collaboration.js';
import { CollaborationPeer } from '../lib/host/collaboration-peer.js';
import { TRANSFER_CHUNK } from '../lib/host/collaboration-git.js';
import { publicTransport } from '../lib/host/collaboration-public.js';
import { discardBaseline, fetchBaseline, serveBaseline, uploadDelivery } from '../lib/host/collaboration-transfer.js';
import { GitWorkspaceManager } from '../lib/host/git-workspace.js';
import { ProjectRuntime } from '../lib/host/project-runtime.js';

async function repo(rootDir, projectId) {
	const workspacePath = join(rootDir,projectId);
	const git = new GitWorkspaceManager({workspacePath, dataDir:join(rootDir, projectId+'-data'), projectId});
	await mkdir(workspacePath);
	await git.run(workspacePath,['init','-q','--initial-branch=main']);
	return git;
}

async function commit(git, message, cwd = git.workspacePath) {
	await git.run(cwd,['add','-A']);
	await git.run(cwd,['-c','user.name=flynn','-c','user.email=flynn@localhost','commit','-qm',message]);
	return git.currentHead(cwd);
}

async function binary(file, count) {
	for (let i=0; i<count; i++) await appendFile(file,randomBytes(1024*1024));
}

test('LAN requires a pinned identity, transfers one shallow version, resumes both directions and reuses verified objects', async t => {
	const rootDir = await mkdtemp(join(tmpdir(),'wenyuan-transfer-'));
	let runtime, center;
	t.after(async () => {
		await center?.stop();
		runtime?.close();
		await rm(rootDir,{ recursive:true,force:true,maxRetries:5 });
	});
	const source = await repo(rootDir,'prj_server');
	const removed = join(source.workspacePath,'removed.txt');
	await writeFile(removed,'not part of this version');
	const parent = await commit(source,'private history');
	await rm(removed);
	await binary(join(source.workspacePath,'fixture.bin'),33);
	const base = await commit(source,'published baseline');
	runtime = await ProjectRuntime.open({rootDir,projectId:'prj_server',workspacePath:source.workspacePath,collaboration:true});
	center = new CollaborationCenter(runtime);
	await center.start('127.0.0.1',0);
	const peer = new CollaborationPeer({dataDir:rootDir});
	const { code, fingerprint } = center.invite();
	const address = center.url;
	await assert.rejects(peer.run('join',{address,code}),{status:409});
	await assert.rejects(peer.run('join',{address,code:code+'.other'}),{status:409});
	const { id } = await peer.run('join',{address,code:code+'.'+fingerprint});
	await center.approve({id});
	const { credential } = (await peer.load()).centers[runtime.id];
	const headers = {authorization:'Bearer '+credential};
	assert.equal((await fetch(address+'/v1/baseline?commit='+base,{headers})).status,404);
	const identity = await (await fetch(address+'/v1/identity?nonce='+randomBytes(32).toString('hex'))).json();
	const send = publicTransport(address,identity.ohttp);
	const call = async (path, {method,body,binary,signal}={}) => {
		const response = await send(path,{method,headers,signal,body:Buffer.isBuffer(body)?body:JSON.stringify(body)});
		if (!response.ok) throw Object.assign(new Error(await response.text()),{status:response.status});
		return binary ? Buffer.from(await response.arrayBuffer()) : response.json();
	};
	const recipient = await repo(rootDir,'prj_peer');
	const events = [];
	const options = {centerId:runtime.id,credential,dataDir:rootDir,commit:base,call,progress:e=>events.push(e)};
	await assert.rejects(fetchBaseline({...options,commit:parent}),{status:409});
	const controller = new AbortController();
	await assert.rejects(fetchBaseline({...options,signal:controller.signal,progress:e=>{
		if (e.received) controller.abort();
	}}),{name:'AbortError'});
	await fetchBaseline({...options,git:recipient});
	assert.ok(events[0].total > 32*1024*1024);
	assert.equal(events[0].reused,TRANSFER_CHUNK);
	const run = (...args) => recipient.run(recipient.workspacePath,args);
	assert.equal((await run('rev-list','--count',base)).stdout.trim(),'1');
	await assert.rejects(run('cat-file','-e',parent));
	assert.equal((await run('rev-parse',base+'^{tree}')).stdout.trim(),
		(await source.run(source.workspacePath,['rev-parse',base+'^{tree}'])).stdout.trim());
	await fetchBaseline({...options,call:(path,opts)=>{
		assert.match(path,/probe=1/);
		return call(path,opts);
	}});
	assert.equal(events.at(-1).phase,'cached');
	const manager = runtime.service.gitWorkspaceFor(runtime.id);
	const worktree = manager.integrationWorktree();
	await writeFile(join(worktree,'added.txt'),'added');
	const next = await commit(manager,'new upstream',worktree);
	await fetchBaseline({...options,git:recipient,commit:next});
	assert.ok(events.at(-1).total < 1024*1024, 'unchanged large file must not be retransferred');
	assert.equal((await run('rev-list','--count',next)).stdout.trim(),'1');
	const task = await center.create({title:'add binary',body:'add result.bin',scope:['result.bin']});
	const claim = await call('/v1/issues/'+task.id+'/claim',{method:'POST',body:{}});
	assert.equal(claim.base,next);
	await run('checkout','-q','-b','local',next);
	await binary(join(recipient.workspacePath,'result.bin'),3);
	const head = await commit(recipient,'deliver binary');
	const delivery = {git:recipient,call,taskId:claim.id,attemptId:claim.attemptId,commit:head,base:next,revision:claim.revision,
		verification:'checked',progress:e=>events.push(e)};
	await assert.rejects(uploadDelivery({...delivery,call:async(path,opts)=>{
		const result = await call(path,opts);
		if (opts.method==='POST') throw new Error('lost block receipt');
		return result;
	}}),/lost block receipt/);
	events.length=0;
	await assert.rejects(uploadDelivery({...delivery,call:async(path,opts)=>{
		const result = await call(path,opts);
		if (path.endsWith('/submit')) throw new Error('lost submission receipt');
		return result;
	}}),/lost submission receipt/);
	assert.equal(events[0].reused,TRANSFER_CHUNK);
	assert.ok(events[0].total < 4*1024*1024,'send only the new files');
	const issue = await uploadDelivery({...delivery,call:(path,opts)=>{
		assert.notEqual(opts.method,'POST','a delivered PR must not upload twice');
		return call(path,opts);
	}});
	assert.equal(issue.pr.commit,head);
	assert.equal(issue.status,'pending_acceptance');
	assert.equal(await source.currentHead(),base,'the center does not switch or modify the user checkout');
	await center.revoke(id);
	await assert.rejects(fetchBaseline(options),{status:401});
});

test('cleanup keeps current and undo generations, resumes reset, skips active transfers and never follows junctions', async t=>{
	const rootDir = await mkdtemp(join(tmpdir(),'wenyuan-undo-'));
	let runtime, center;
	t.after(async () => {
		await center?.stop();
		runtime?.close();
		await rm(rootDir,{recursive:true,force:true,maxRetries:5});
	});
	const git=await repo(rootDir,'prj_undo');
	await writeFile(join(git.workspacePath,'baseline.txt'),'baseline');
	const base=await commit(git,'base');
	runtime=await ProjectRuntime.open({rootDir,projectId:'prj_undo',workspacePath:git.workspacePath,collaboration:true});
	center=new CollaborationCenter(runtime);
	await center.start('127.0.0.1',0);
	const peer=new CollaborationPeer({dataDir:rootDir});
	const {code,fingerprint}=center.invite();
	const {id,centerId}=await peer.run('join',{address:center.url,code:code+'.'+fingerprint});
	await center.approve({id});
	const dir=join(rootDir,'collaboration-cache');
	const published=join(runtime.service.gitWorkspaceFor(runtime.id).dataDir,'git','published');
	await mkdir(published,{recursive:true});
	const old=join(published,'a'.repeat(40)+'-.pack');
	const receipt=join(published,'d'.repeat(64)+'-'+base+'.seen');
	const other=join(published,'keep-me');
	const fresh=join(published,'b'.repeat(40)+'-.pack');
	for (const path of [old,other,fresh,receipt]) await writeFile(path,'test');
	for (const path of [old,other,receipt]) await utimes(path,1,1);
	const first=(await peer.run('initialize')).workspace;
	await assert.rejects(readFile(old),{code:'ENOENT'});
	assert.equal((await readFile(other,'utf8')),'test');
	assert.equal((await readFile(fresh,'utf8')),'test');
	assert.equal((await readFile(receipt,'utf8')),'test');
	const initial=(await readdir(dir))[0];
	const state=await peer.load();
	const credential=state.centers[centerId].credential;
	peer.transfer={signal:new AbortController().signal};
	await assert.rejects(peer.warm(state,centerId,async()=>{throw new Error('interrupted');},base,true),/interrupted/);
	const pending=(await peer.load()).centers[centerId].pendingReset;
	assert.ok(pending);
	const second=(await peer.run('reset')).workspace;
	assert.equal(second.generation,pending);
	assert.equal((await readdir(dir)).length,2);
	await peer.run('reset');
	assert.equal((await readdir(dir)).length,2);
	assert.ok(!(await readdir(dir)).includes(initial));
	assert.deepEqual((await peer.run('undo')).workspace,second);
	assert.equal((await readdir(dir)).length,1);
	assert.equal(first.head,second.head);
	const started=Promise.withResolvers(), resume=Promise.withResolvers();
	const inflight=fetchBaseline({dataDir:rootDir,centerId,credential:credential+pending,commit:base,call:async route=>{
		started.resolve();
		await resume.promise;
		return serveBaseline(git,new URL(route,'http://local').searchParams,'member');
	}});
	await started.promise;
	const retire=peer.run('undo');
	assert.equal((await readdir(dir)).length,1);
	resume.resolve();
	assert.equal(await inflight,base);
	assert.equal((await retire).workspace,null);
	assert.equal((await readdir(dir)).length,0);
	// Deliberately simulate a directory junction pointing outside the cache.
	const external=join(rootDir,'unrelated');
	await mkdir(external);
	await writeFile(join(external,'.managed'),initial);
	await writeFile(join(external,'keep.txt'),'kept');
	await symlink(external,join(dir,initial),process.platform==='win32'?'junction':'dir');
	await discardBaseline(rootDir,centerId,{credential},'');
	await assert.rejects(fetchBaseline({dataDir:rootDir,centerId,credential,commit:base,call:()=>assert.fail()}),{status:409});
	assert.deepEqual((await readdir(external)).sort(),['.managed','keep.txt']);
	assert.equal(await readFile(join(external,'keep.txt'),'utf8'),'kept');
});
