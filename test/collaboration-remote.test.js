import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { CollaborationCenter } from '../lib/host/collaboration.js';
import { collaborationRoutes } from '../lib/host/collaboration-routes.js';
import { CollaborationPeer } from '../lib/host/collaboration-peer.js';
import { GitWorkspaceManager } from '../lib/host/git-workspace.js';
import { ProjectRuntime } from '../lib/host/project-runtime.js';
import { detectUpstream, runUpstream, upstreamBranch } from '../lib/host/collaboration-remote.js';
import { bindUpstream, getUpstream, syncUpstreamPR } from '../lib/host/collaboration-upstream.js';

async function commit(git,cwd,file,value) {
	await writeFile(join(cwd,file),value+'\n');
	await git.run(cwd,['add','--',file]);
	await git.run(cwd,['-c','user.name=flynn','-c','user.email=flynn@localhost','-c','commit.gpgsign=false','commit','-qm',value]);
	return git.currentHead(cwd);
}

// Native provider HTTP is emulated, with real shallow fetches, Git pushes,
// worktrees, approvals and hub-device traffic kept entirely on this machine.
async function fixture(t,provider,fork,host=true) {
	const rootDir=await mkdtemp(join(tmpdir(),'wy-origin-'));
	const workspacePath=join(rootDir,'owner');
	const bare=join(rootDir,'remote.git');
	const gh=provider==='github';
	const repo='team/project',source=fork?'me/project':repo;
	const api=gh?'https://api.github.com':'https://gitlab.com/api/v4';
	const path=name=>gh?'/repos/'+name:'/projects/'+encodeURIComponent(name);
	const pulls=gh?'/pulls':'/merge_requests';
	const pushes=[],transfers=[],posts=[];
	const platform={parent:1,sourceId:fork?2:1,writable:!fork};
	const token='fixture-credential';
	const key=gh?'GH_TOKEN':'GL_TOKEN';
	const old=process.env[key];
	process.env[key]=token;
	let center,runtime;
	const close=[];
	t.after(async()=>{
		for (const cleanup of close) await cleanup();
		if (old===undefined) delete process.env[key]; else process.env[key]=old;
		await center?.stop(); runtime?.close(); await rm(rootDir,{recursive:true,force:true});
	});
	await mkdir(workspacePath);
	const git=new GitWorkspaceManager({workspacePath,dataDir:rootDir,projectId:'prj_center'});
	const providerURL=`https://${provider}.com/${repo}.git`;
	const run=GitWorkspaceManager.prototype.run;
	t.mock.method(GitWorkspaceManager.prototype,'run',async function(dir,args,opts){
		if (args.includes('fetch') || args.includes('push')) {
			assert.equal(opts.env.GIT_ALLOW_PROTOCOL,'https');
			assert.equal(args.join(' ').includes(token),false);
			assert.ok(opts.env.WENYUAN_GIT_AUTH.startsWith('Authorization: Basic '));
			assert.equal(opts.env[key],undefined);
			if (args.includes('push')) {
				assert.equal(args.at(-2),`https://${provider}.com/${source}.git`);
				assert.match(args.at(-1),/^[0-9a-f]{40}:refs\/heads\/wenyuan\/[0-9a-f]{24}$/);
				pushes.push(args.at(-1));
			} else {
				assert.equal(args.at(-2),providerURL);
				transfers.push(args);
			}
			args=args.with(-2,pathToFileURL(bare).href);
			opts={...opts,env:{...opts.env,GIT_ALLOW_PROTOCOL:'file'}};
		}
		return run.call(this,dir,args,opts);
	});
	await git.run(workspacePath,['init','-q','--initial-branch=main']);
	await commit(git,workspacePath,'history.txt','initial');
	const base=await commit(git,workspacePath,'a.txt','base');
	await git.run(workspacePath,['clone','-q','--bare','--no-local',workspacePath,bare]);
	await git.run(workspacePath,['remote','add','origin',`git@${provider}.com:${repo}.git`]);
	const upstream=await detectUpstream(git);
	assert.deepEqual(upstream,{provider,repo,url:providerURL});
	const latest=()=>git.currentHead(bare);
	const branch=async()=>String((await git.run(bare,['rev-parse','refs/heads/'+platform.from])).stdout).trim();
	const project=(name,id,canWrite)=>gh ? {full_name:name,id,permissions:{push:canWrite},default_branch:'main',private:true,parent:{id:platform.parent}} :
		{path_with_namespace:name,id,permissions:{project_access:{access_level:canWrite?30:20}},default_branch:'main',visibility:'private',forked_from_project:{id:platform.parent}};
	const detail=async()=>{
		const head=await branch();
		await git.run(bare,['update-ref',gh?'refs/pull/7/head':'refs/merge-requests/7/head',head]);
		const common={merge_commit_sha:platform.merged};
		return gh?{...common,number:7,state:platform.merged||platform.closed?'closed':'open',merged:!!platform.merged,
			head:{sha:head,repo:{id:platform.sourceId,full_name:source},ref:platform.from},base:{repo:{id:1},ref:'main'}}:
			{...common,iid:7,state:platform.merged?'merged':'opened',source_branch:platform.from,source_project_id:platform.sourceId,target_project_id:1,target_branch:'main',sha:head};
	};
	const localFetch=globalThis.fetch;
	t.mock.method(globalThis,'fetch',async(url,options={})=>{
		if (String(url?.url??url).startsWith('http://127.0.0.1:')) return localFetch(url,options);
		assert.ok(String(url).startsWith(api+'/'));
		assert.equal(options.redirect,'error');
		assert.equal(options.headers.Authorization,'Bearer '+token);
		const request=String(url).slice(api.length);
		if (platform.offline && request===path(repo)) return Response.json({}, {status:503});
		if (request===path(repo)) return Response.json(project(repo,1,platform.writable));
		if (request===path(repo)+(gh?'/branches/main':'/repository/branches/main')) {
			return Response.json({name:'main',protected:true,commit:gh?{sha:await latest()}:{id:await latest()}});
		}
		if (request==='/user') return Response.json(gh?{login:'me'}:{username:'me'});
		if (request===path('me/project') || request==='/projects/2') return Response.json(project('me/project',2,true));
		if (request.startsWith(path(repo)+pulls+'?')) return Response.json(platform.from?[await detail()]:[]);
		if (request===path(gh?repo:source)+pulls && options.method==='POST') {
			const body=JSON.parse(options.body);
			posts.push(body);
			platform.from=gh?body.head.split(':').at(-1):body.source_branch;
			return Response.json(await detail());
		}
		if (request===path(repo)+pulls+'/7') {
			if (platform.interrupt) platform.offline=true;
			return Response.json(await detail());
		}
		throw new Error('Unexpected provider request: '+request);
	});
	runtime=await ProjectRuntime.open({rootDir,workspacePath,projectId:'prj_center',collaboration:host});
	if (!host) return {runtime,rootDir,workspacePath,platform,close,base,git};
	center=new CollaborationCenter(runtime);
	await bindUpstream(center,{upstream,base,branch:'main',confirmed:true});
	await center.start('127.0.0.1',0);
	const dataDir=join(rootDir,'participant');
	await mkdir(dataDir);
	const teams=new Map();
	const peer=new CollaborationPeer({dataDir,runtime:id=>teams.get(id),activateProject:async(id,{workspacePath:dir})=>{
		const manager=new GitWorkspaceManager({workspacePath:dir,dataDir:join(dataDir,'projects',id),projectId:id});
		await manager.ensureIntegration();
		const local={id,service:{state:{projects:{[id]:{integrationCheck:'git diff --cached --check'}},tasks:{}},
			gitWorkspaceFor:()=>manager,dispatch:async()=>{},runExclusive:fn=>fn()}};
		teams.set(id,local);
		return local;
	}});
	const invite=center.invite();
	const pending=await peer.run('join',{address:center.url,code:invite.code+'.'+invite.fingerprint,name:'团队'});
	await center.approve({id:pending.id});
	const issue=await center.create({title:'调整示例',body:'限 a.txt',scope:['a.txt']});
	const exec=(action,input)=>peer.run(action,{taskId:issue.id,...input});
	const inspect=async()=>({...await exec('nativeInspect'),confirmed:true,attemptId:center.task(issue.id).gitAttempt?.id??null});
	return {center,git,issue,platform,peer,exec,inspect,base,upstream,owner:workspacePath,bare,posts,pushes,transfers,teams,source,branch};
}

for (const revised of [false,true]) test(`退出时先补已推送的原生 PR ${revised?'修订':'首次'}回执，保留待验收且不重复推送`,async t=>{
	const {center,issue,platform,exec,inspect,teams,pushes,posts}=await fixture(t,'github',false);
	const {projectId}=await exec('claim',await inspect());
	const team=teams.get(projectId);
	const local=team.service.gitWorkspaceFor(projectId);
	let head=await commit(local,local.integrationWorktree(),'a.txt','delivery');
	team.service.state.tasks.one={title:'已验收',status:'done',gitAttempt:{state:'integrated'}};
	if (revised) {
		await exec('nativeSubmit',await inspect());
		assert.equal(center.task(issue.id).gitAttempt.native.head,head);
		head=await commit(local,local.integrationWorktree(),'a.txt','revised');
	}
	platform.interrupt=true;
	await assert.rejects(exec('nativeSubmit',await inspect()),/补交回执/);
	platform.interrupt=platform.offline=false;
	const count=pushes.length;
	const result=await exec('leave');
	assert.equal(result.pendingLeave,false);
	assert.equal(center.task(issue.id).status,'pending_acceptance');
	assert.equal(center.task(issue.id).gitAttempt.native.head,head);
	assert.equal((await syncUpstreamPR(center,issue.id)).native.head,head);
	assert.equal(pushes.length,count);
	assert.equal(posts.length,1);
});

for (const [provider,fork] of [['github',false],['gitlab',true]]) {
	test(`天网 ${provider} ${fork?'Fork':'共享分支'}：浅取、限域、复用变更、实际合并回写`,async t=>{
		const {center,git,issue,platform,exec,inspect,base,owner,bare,posts,pushes,transfers,teams,source,branch}=await fixture(t,provider,fork);
		assert.equal(getUpstream(new CollaborationCenter(center.runtime)).base,base);
		await assert.rejects(exec('claim'),/确认/);
		assert.equal(center.task(issue.id).status,'pending');
		if (fork) {
			platform.parent=99;
			assert.equal((await inspect()).mode,'blocked');
			platform.parent=1;
		}
		const preview=await inspect();
		assert.equal(preview.mode,fork?'fork':'shared');
		assert.equal(preview.protected,true);
		const {projectId,issue:claimed}=await exec('claim',preview);
		const team=teams.get(projectId);
		const local=team.service.gitWorkspaceFor(projectId);
		const dir=local.integrationWorktree();
		assert.equal(transfers[0].includes('--depth=1'),true);
		assert.equal((await local.run(dir,['rev-list','--count','HEAD'])).stdout.trim(),'1');
		await assert.rejects(exec('submit'),/原仓库/);
		const foreign=await commit(local,dir,'outside.txt','outside');
		await assert.rejects(runUpstream(local,'submit',{...preview,upstream:preview,taskId:issue.id,attemptId:claimed.attemptId,
			commit:foreign,title:issue.title,writeScopes:issue.scope}),/超出/);
		await local.run(dir,['revert','--no-edit',foreign],{env:{...process.env,GIT_COMMITTER_NAME:'flynn',GIT_COMMITTER_EMAIL:'flynn@localhost',GIT_AUTHOR_NAME:'flynn',GIT_AUTHOR_EMAIL:'flynn@localhost'}});
		const hidden=await commit(local,dir,'a.txt','delivery');
		await assert.rejects(runUpstream(local,'submit',{...preview,upstream:preview,taskId:issue.id,attemptId:claimed.attemptId,
			commit:hidden,title:issue.title,writeScopes:issue.scope}),/中间提交超出/);
		await local.run(dir,['reset','--keep',base]);
		const head=await commit(local,dir,'a.txt','delivery');
		await assert.rejects(exec('nativeSubmit',await inspect()),/验收/);
		team.service.state.tasks.one={title:'已验收',status:'done',gitAttempt:{state:'integrated'}};
		await assert.rejects(exec('nativeSubmit',{...await inspect(),confirmed:false}),/确认/);
		assert.equal(pushes.length,0);
		platform.interrupt=true;
		await assert.rejects(exec('nativeSubmit',await inspect()),/补交回执/);
		platform.interrupt=false;
		platform.offline=false;
		await assert.rejects(exec('nativeSubmit',preview),/先补交/);
		const sent=await exec('nativeReceipt');
		assert.equal(sent.issue.status,'pending_acceptance');
		assert.equal(sent.issue.native.head,head);
		assert.equal(sent.issue.native.source,source);
		const from=upstreamBranch(issue.id,claimed.attemptId);
		assert.equal(platform.from,from);
		if (provider==='gitlab') assert.equal(posts[0].target_project_id,1);
		await exec('nativeSubmit',await inspect());
		assert.equal(posts.length,1);
		assert.equal(pushes.length,1);
		await assert.rejects(center.merge(issue.id,{commit:head}),/原仓库/);
		const next=await commit(git,owner,'extra.txt','target-advanced');
		await git.run(owner,['-c','protocol.file.allow=always','--git-dir='+bare,'fetch-pack','--no-progress',owner,'refs/heads/main']);
		await git.run(bare,['update-ref','refs/heads/main',next]);
		const returned=await syncUpstreamPR(center,issue.id);
		assert.equal(returned.native.behind,true);
		assert.equal(returned.status,'in_progress');
		await assert.rejects(exec('nativeSubmit',await inspect()),/同步上游/);
		assert.equal((await exec('nativeSync',await inspect())).updated,true);
		const delayed=provider==='github';
		if (delayed) {
			// A maintainer can merge the updated branch before its receipt
			// reaches the hub. The original delivery must still be recoverable.
			platform.interrupt=true;
			await assert.rejects(exec('nativeSubmit',await inspect()),/补交回执/);
			platform.interrupt=platform.offline=false;
			const obsolete=(await git.run(owner,['rev-parse',base+'^'])).stdout.trim();
			await assert.rejects(syncUpstreamPR(center,issue.id,{number:7,source,attemptId:claimed.attemptId,
				commit:await branch(),base:obsolete},{memberId:claimed.assigneeId}),/认领基线不匹配/);
		} else {
			const revised=await exec('nativeSubmit',await inspect());
			assert.equal(revised.issue.native.number,7);
			assert.equal(revised.issue.native.behind,false);
		}
		const tip=await branch();
		await local.run(dir,['merge-base','--is-ancestor',head,tip]);
		platform.merged=tip;
		await assert.rejects(delayed?exec('nativeReceipt'):syncUpstreamPR(center,issue.id),/核实/);
		await git.run(bare,['update-ref','refs/heads/main',tip]);
		const done=delayed?(await exec('nativeReceipt')).issue:await syncUpstreamPR(center,issue.id);
		assert.equal(posts.length,1);
		assert.equal(pushes.length,2);
		assert.equal(done.native.number,7);
		assert.equal(done.status,'done');
		assert.equal(done.pr.integrationCommit,tip);
		assert.equal(await git.currentHead(),next);
	});
}

test('天网原生 PR 关闭后仅维护者可退回待领，执行者无权退回且重新打开会阻止退单',async t=>{
	const {center,issue,platform,exec,inspect,teams}=await fixture(t,'github',false);
	const {projectId}=await exec('claim',await inspect());
	const team=teams.get(projectId);
	const git=team.service.gitWorkspaceFor(projectId);
	await commit(git,git.integrationWorktree(),'a.txt','delivery');
	team.service.state.tasks.one={title:'已验收',status:'done',gitAttempt:{state:'integrated'}};
	await exec('nativeSubmit',await inspect());
	platform.closed=true;
	assert.equal((await syncUpstreamPR(center,issue.id)).native.state,'closed');
	await assert.rejects(exec('return'),/维护者/);
	platform.closed=false;
	await assert.rejects(center.returnIssue(issue.id),/维护者/);
	assert.equal(center.task(issue.id).status,'pending_acceptance');
	platform.closed=true;
	await syncUpstreamPR(center,issue.id);
	const released=await center.returnIssue(issue.id);
	assert.equal(released.status,'pending');
	assert.equal(released.native,null);
	assert.equal(released.attemptId,null);
});

test('天网绑定原仓库时掉线，重启后禁止本地降级，重新核对并确认才可恢复',async t=>{
	const {runtime,rootDir,workspacePath,platform,close,base}=await fixture(t,'github',false,false);
	const runtimes=new Map([[runtime.id,runtime]]);
	let host;
	const options={active:()=>({runtimes,dataDir:rootDir}),current:()=>runtime,runtimeFor:id=>runtimes.get(id),
		activateProject:async(projectId,{beforeRegister})=>{
			host=await ProjectRuntime.open({rootDir,workspacePath,projectId,collaboration:true});
			beforeRegister(host);
			assert.equal(getUpstream(new CollaborationCenter(host)).pending,true);
			runtimes.set(projectId,host);
			platform.offline=true;
			return host;
		}};
	let routes=collaborationRoutes(options);
	close.push(async()=>{await routes.close();await host?.close();});
	const selection=await routes.run({action:'preview',mode:'remote'});
	await assert.rejects(routes.run({action:'create-center',selection,port:0}),{status:503});
	await routes.close();
	const projectId=host.id;
	await host.close();
	host=await ProjectRuntime.open({rootDir,workspacePath,projectId,collaboration:true});
	runtimes.set(projectId,host);
	routes=collaborationRoutes(options);
	const call=(action,extra={})=>routes.run({action,projectId,...extra});
	const info=await call('info');
	assert.equal(info.remote.pending,true);
	assert.equal(info.center.url,'');
	assert.equal(info.center.publicUrl,'');
	await assert.rejects(call('start',{port:0}),/绑定尚未完成/);
	await assert.rejects(call('public.start'),/绑定尚未完成/);
	await assert.rejects(call('issue',{title:'禁止发布'}),/绑定尚未完成/);
	await assert.rejects(call('create-center',{port:0}),/重新核对/);
	await assert.rejects(call('preview'),{status:503});
	platform.offline=false;
	const retry=await routes.run({action:'preview',projectId:runtime.id});
	assert.equal(retry.existing,projectId);
	assert.equal(retry.head,base);
	assert.equal(retry.retry,true);
	const changed=structuredClone(retry);
	changed.remote.branch='other';
	await assert.rejects(call('create-center',{port:0,selection:changed}),/不可更换/);
	assert.equal((await call('info')).remote.pending,true);
	const restored=await call('create-center',{port:0,selection:retry});
	assert.equal(restored.projectId,projectId);
	assert.ok(restored.center.url);
	assert.equal(restored.remote.repo,'team/project');
	assert.equal(restored.remote.pending,undefined);
	assert.equal(runtimes.size,2);
});

test('天网不信任任意域名、凭据 URL 或伪造来源',async()=>{
	const git={workspacePath:'unused',run:async()=>({stdout:'https://user:secret@github.com/team/project.git'})};
	assert.equal(await detectUpstream(git),null);
	for (const upstream of ['https://github.com.fake.invalid/a/b.git','https://gitlab.com/group/../test.git','file:///test.git']) {
		await assert.rejects(runUpstream(git,'inspect',{upstream}),/官方仓库/);
	}
});
