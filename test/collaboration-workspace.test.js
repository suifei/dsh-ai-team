import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitWorkspaceManager } from '../lib/host/git-workspace.js';
import { finalizeRemote, prepareRemote, remoteCandidate, workspaceRead, workspaceWrite } from '../lib/host/collaboration-workspace.js';

async function setup(t) {
	const dir=mkdtempSync(join(tmpdir(),'wenyuan-drafts-'));
	t.after(()=>rmSync(dir,{recursive:true,force:true,maxRetries:3}));
	const repo=join(dir,'repo'), dataDir=join(dir,'data');
	mkdirSync(join(repo,'文档'),{recursive:true});
	const write=(name,value)=>writeFileSync(join(repo,name),value);
	const cmd=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',stdio:'pipe'}).trim();
	cmd('init','-q');
	cmd('config','user.name','flynn');
	cmd('config','user.email','flynn@localhost');
	cmd('config','core.autocrlf','false');
	write('文档/甲.md','正文 A\n正文 B\n');
	write('cover.txt','cover\n');
	write('.env','SECRET');
	write('asset.bin',Buffer.alloc(1024*1024,1));
	cmd('add','-f','.');
	const link=cmd('rev-parse',':cover.txt');
	cmd('update-index','--add','--cacheinfo','120000,'+link+',link');
	cmd('commit','-qm','baseline');
	const manager=()=>new GitWorkspaceManager({workspacePath:repo,dataDir,projectId:'prj'});
	const git=manager(), base=await git.currentHead();
	const attempt=await prepareRemote(git,{id:'att_1',base});
	const read=input=>workspaceRead(git,attempt,input);
	const save=(input,opts)=>workspaceWrite(git,attempt,input,opts);
	const update=(name,content)=>{
		write(name,content);
		cmd('add','--',name);
		cmd('commit','-qm','shared update');
		return cmd('rev-parse','HEAD');
	};
	return {dir,repo,git,manager,attempt,base,read,save,write,cmd,update};
}

test('remote workspace reads ordinary Git objects only, with no checkout, no secrets and bounded UTF-8 slices',async t=>{
	const {git,base,attempt,read,save,write,cmd}=await setup(t);
	write('cover.txt','private edits');
	assert.equal(attempt.worktree,undefined);
	assert.equal(attempt.branch,'refs/dsh-ai-team/workspace/att_1');
	const listing=await read({op:'list'});
	assert.deepEqual(listing.entries.map(e=>e.path),['asset.bin','cover.txt','文档']);
	assert.equal((await read({op:'list',path:'文档'})).entries[0].path,'文档/甲.md');
	const part=await read({op:'read',path:'文档/甲.md',length:5});
	assert.equal(part.content,'正');
	assert.equal(part.nextOffset,3);
	assert.equal((await read({op:'read',path:'文档/甲.md',offset:part.nextOffset})).content,'文 A\n正文 B\n');
	assert.equal((await read({op:'read',path:'cover.txt'})).content,'cover\n');
	assert.equal((await read({op:'read',path:'asset.bin',encoding:'base64',offset:200,length:8})).content,Buffer.alloc(8,1).toString('base64'));
	assert.deepEqual((await read({op:'search',query:'SECRET'})).matches,[]);
	assert.equal((await read({op:'search',query:'正文 B'})).matches[0].line,2);
	assert.equal((await read({op:'batch',paths:['cover.txt','文档/甲.md']})).items[1].version,part.version);
	assert.deepEqual(await workspaceRead(git,{mode:'readonly',base},{op:'list'}),listing);
	for (const path of ['.env','.git-credentials','..','x/../y','x/.git/config','.Git/config','a:stream','a//b','link','link/f','CON.txt','Cover.txt','x\\y','/root','a\u200b','a/e\u0301']) {
		await assert.rejects(read({op:'read',path}),{status:403});
		await assert.rejects(save({op:'write',version:null,path,head:base,content:'no',operationId:'op1'}),{status:403});
	}
	assert.equal(cmd('rev-parse',attempt.branch),base);
	assert.equal(cmd('worktree','list','--porcelain').match(/^worktree /gm).length,1);
});

test('同一版本只解析一次目录，草稿修改不污染同基线的其他认领，失败的查询可重试',async t=>{
	const {git,base,read,save,cmd}=await setup(t);
	const other=await prepareRemote(git,{id:'att_other',base});
	const original=git.run.bind(git);
	let loads=0;
	git.run=async (cwd,args,options)=>{
		if (args.includes('ls-tree') && ++loads===1) throw new Error('短暂不可用');
		return original(cwd,args,options);
	};
	const input={op:'read',path:'文档/甲.md'};
	await assert.rejects(read(input),/短暂不可用/);
	const [file]=await Promise.all([read(input),workspaceRead(git,other,input)]);
	assert.equal(loads,3);
	await save({op:'write',path:input.path,head:base,version:file.version,operationId:'edit1',content:'改后\n'});
	assert.equal((await workspaceRead(git,other,input)).content,file.content);
	assert.equal((await read(input)).content,'改后\n');
	cmd('update-ref','refs/heads/'+git.integrationBranch,base);
	const next=await prepareRemote(git,{id:'att_check',base,verifyIntegration:true});
	cmd('update-ref','refs/heads/'+git.integrationBranch,(await read(input)).head);
	await assert.rejects(prepareRemote(git,{id:'att_stale',base,verifyIntegration:true}));
	assert.equal(cmd('rev-parse',next.branch),base);
	assert.equal(cmd('for-each-ref','--format=%(refname)','refs/dsh-ai-team/workspace/att_stale'),'');
});

test('save, idempotent receipt after restart, batch move, targeted undo and clean one-parent candidate',async t=>{
	const {git,manager,attempt,base,read,save,write,cmd,repo}=await setup(t);
	write('cover.txt','uncommitted');
	const first=await read({op:'read',path:'文档/甲.md'});
	const input={op:'patch',head:base,version:first.version,path:first.path,oldText:'正文 B',newText:'已修改',operationId:'edit'};
	const saved=await save(input);
	assert.deepEqual(await workspaceRead(manager(),attempt,{op:'receipt',operationId:'edit'}),saved);
	assert.deepEqual(await save(input),saved);
	await assert.rejects(save({...input,newText:'changed'}),{status:409});
	assert.match((await read({op:'diff'})).diff,/已修改/);
	const batch=await save({op:'batch',head:saved.head,operationId:'two',changes:[
		{op:'move',path:first.path,to:'新建/目录/b.md',version:saved.version},
		{op:'write',path:'index.md',version:null,content:'page'}
	]});
	assert.equal((await read({op:'read',path:'新建/目录/b.md'})).content,'正文 A\n已修改\n');
	assert.equal((await read({op:'read',path:'index.md'})).content,'page');
	const third=await save({op:'write',head:batch.head,path:'new.txt',version:null,content:'unrelated',operationId:'third'});
	const undo=await save({op:'undo',head:third.head,undoOperationId:'two',operationId:'undo'});
	assert.equal((await read({op:'read',path:first.path})).content,'正文 A\n已修改\n');
	assert.equal((await read({op:'read',path:'new.txt'})).content,'unrelated');
	await assert.rejects(read({op:'read',path:'index.md'}),{status:404});
	const candidate=await remoteCandidate(git,attempt,{head:undo.head,base});
	assert.equal(cmd('rev-parse',candidate.commit+'^'),base);
	assert.equal(cmd('rev-list','--count',base+'..'+candidate.commit),'1');
	assert.equal(cmd('rev-parse',candidate.commit+'^{tree}'),cmd('rev-parse',undo.head+'^{tree}'));
	assert.equal(readFileSync(join(repo,'cover.txt'),'utf8'),'uncommitted');
	assert.equal(cmd('rev-parse','HEAD'),base);
});

test('concurrent edits replay unrelated files only, task scope, guard failure and atomic rejection',async t=>{
	const {base,read,save}=await setup(t);
	const a={op:'write',head:base,version:null,path:'文档/new.md',content:'new',operationId:'a'};
	const b={...a,path:'文档/b.md',operationId:'b'};
	await assert.rejects(save(a,{writeScopes:['other']}),{status:403});
	await assert.rejects(save(a,{guard(){throw new Error('revoked');}}),/revoked/);
	await assert.rejects(save({op:'batch',head:base,operationId:'bad',changes:[a,{...b,path:'.env'}]}),{status:403});
	assert.equal((await read({op:'list'})).head,base);
	await Promise.all([save(a),save(b)]);
	assert.equal((await read({op:'read',path:a.path})).content,'new');
	assert.equal((await read({op:'read',path:b.path})).content,'new');
	await assert.rejects(save({...b,content:'changed',operationId:'c'}),{status:409});
	await assert.rejects(save({...a,path:'a',head:'b'.repeat(40),operationId:'d'}),{status:409});
	await assert.rejects(read({op:'list',head:base}),{status:409});
});

test('upstream changes merge on submission, exact conflict resolution preserves unrelated upstream files',async t=>{
	const {git,attempt,base,read,save,cmd,update}=await setup(t);
	const file=await read({op:'read',path:'cover.txt'});
	const saved=await save({op:'write',head:base,version:file.version,path:file.path,content:'mine\n',operationId:'edit'});
	const shared=update('unrelated','upstream');
	const first=await remoteCandidate(git,attempt,{head:saved.head,base:shared});
	assert.equal(cmd('show',first.commit+':unrelated'),'upstream');
	assert.equal(cmd('show',first.commit+':cover.txt'),'mine');
	assert.equal((await remoteCandidate(git,attempt,{head:first.head,base:shared})).commit,first.commit);
	const newer=update('cover.txt','theirs\n');
	const options={head:first.head,base:newer};
	await assert.rejects(remoteCandidate(git,attempt,options),e=>e.status===409 && e.conflicts?.[0]==='cover.txt');
	assert.equal(cmd('rev-parse',attempt.branch),first.head);
	await assert.rejects(remoteCandidate(git,attempt,{...options,resolveBase:newer,resolutions:[{path:'cover.txt',version:file.version}]}),{status:409});
	const second=await remoteCandidate(git,attempt,{...options,resolveBase:newer,resolutions:[{path:'cover.txt',version:saved.version}]});
	assert.equal(cmd('show',second.commit+':cover.txt'),'mine');
	assert.equal(cmd('rev-parse',second.commit+'^'),newer);
	assert.equal(cmd('show',second.commit+':unrelated'),'upstream');
	assert.equal(cmd('show','HEAD:cover.txt'),'theirs');
});

test('a frozen PR resumes a crash after ref update without losing upstream changes or admitting stale edits',async t=>{
	const {git,attempt,base,read,save,cmd,update}=await setup(t);
	const file=await read({op:'read',path:'cover.txt'});
	const saved=await save({op:'write',head:base,version:file.version,path:file.path,content:'mine\n',operationId:'edit'});
	const original=await remoteCandidate(git,attempt,{head:saved.head,base});
	const frozen={...attempt,draftHead:saved.head,commit:original.commit};
	const options={head:saved.head,base:update('additional.txt','upstream\n')};
	const interrupted=await remoteCandidate(git,frozen,options);
	await assert.rejects(remoteCandidate(git,frozen,options),{status:409});
	const retry=await remoteCandidate(git,frozen,{...options,resumeFrozen:true});
	assert.equal(retry.commit,interrupted.commit);
	assert.equal(cmd('show',retry.commit+':additional.txt'),'upstream');
	assert.equal(cmd('show',retry.commit+':cover.txt'),'mine');
});

test('merge following a rename into a protected path cannot publish the draft',async t=>{
	const {git,attempt,base,read,save,cmd}=await setup(t);
	const file=await read({op:'read',path:'cover.txt'});
	const saved=await save({op:'write',head:base,version:file.version,path:file.path,content:'mine\n',operationId:'edit'});
	cmd('mv','cover.txt','private.sh');
	cmd('commit','-qm','rename in upstream');
	await assert.rejects(remoteCandidate(git,attempt,{head:saved.head,base:cmd('rev-parse','HEAD')}),{status:403});
	assert.equal(cmd('rev-parse',attempt.branch),saved.head);
});

test('chunk upload is resumable and no partial write is visible before integrity verification',async t=>{
	const {read,save,base}=await setup(t);
	const data=Buffer.alloc(180000,0xab);
	const input={op:'write',path:'bin.dat',head:base,version:null,operationId:'bin',size:data.length,encoding:'base64',
		sha256:createHash('sha256').update(data).digest('hex')};
	const first={...input,offset:0,content:data.subarray(0,90000).toString('base64')};
	const last={...input,offset:90000,content:data.subarray(90000).toString('base64')};
	await assert.rejects(save({...first,offset:90001}),{status:400});
	await assert.rejects(save({...first,offset:-1}),{status:400});
	await assert.rejects(save(last),{status:409});
	assert.equal((await save(first)).nextOffset,90000);
	await assert.rejects(save({...first,content:'AAAA'}),{status:409});
	assert.equal((await save(first)).nextOffset,90000);
	assert.equal((await read({op:'receipt',operationId:'bin'})).nextOffset,90000);
	await assert.rejects(read({op:'read',path:input.path}),{status:404});
	const done=await save(last);
	assert.deepEqual(await save(last),done);
	assert.equal((await read({op:'read',path:input.path,length:data.length,encoding:'base64'})).content,data.toString('base64'));
});

test('only a confirmed integration removes an exact claim, its receipts and unpublished candidates',async t=>{
	const {git,attempt,save,base,cmd}=await setup(t);
	const saved=await save({op:'write',head:base,version:null,path:'a.md',content:'a',operationId:'a'});
	const first=await remoteCandidate(git,attempt,{head:saved.head,base});
	const next=await save({op:'write',head:saved.head,version:null,path:'b.md',content:'b',operationId:'b'});
	const second=await remoteCandidate(git,attempt,{head:next.head,base});
	const candidate='refs/dsh-ai-team/candidate/'+attempt.id+'/';
	const other=await prepareRemote(git,{id:attempt.id+'1',base});
	const integrated={...attempt,draftHead:next.head,commit:second.commit,state:'integrated',deliveredCommits:[second.commit]};
	assert.equal(await finalizeRemote(git,{...integrated,state:'returned'}),false);
	assert.equal(await finalizeRemote(git,{...integrated,draftHead:saved.head}),false);
	assert.equal(cmd('rev-parse',attempt.branch),next.head);
	assert.equal(cmd('rev-parse',candidate+first.commit),first.commit);
	assert.equal(await finalizeRemote(git,integrated),true);
	assert.equal(cmd('for-each-ref','--format=%(refname)',attempt.branch,'refs/dsh-ai-team/receipt/',candidate+first.commit),'');
	assert.equal(cmd('rev-parse',candidate+second.commit),second.commit);
	assert.equal(cmd('rev-parse',other.branch),base);
	assert.equal(await finalizeRemote(git,integrated),true);
});
