import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ProjectRuntime, HUMAN_ID } from '../lib/host/project-runtime.js';
import { GitWorkspaceManager } from '../lib/host/git-workspace.js';
import { CollaborationCenter } from '../lib/host/collaboration.js';
import { CollaborationPeer } from '../lib/host/collaboration-peer.js';
import { handoffCards, moveCard } from '../lib/host/collaboration-handoff.js';
import { isTaskBlocked } from '../lib/ledger/fold.js';

const owner = {kind:'human',memberId:HUMAN_ID};
const pin = issue => ({attemptId:issue.attemptId,revision:issue.revision,commit:issue.pr.commit});
const approval = issue => ({...pin(issue),decision:'approve',checks:issue.checklist.map(item=>({item,passed:true}))});

async function commit(git,dir,file,content) {
	await writeFile(join(dir,file),content+'\n');
	await git.run(dir,['add','--',file]);
	await git.run(dir,['-c','user.name=flynn','-c','user.email=flynn@localhost','commit','-qm',content]);
	return git.currentHead(dir);
}

async function pair(t) {
	const rootDir = await mkdtemp(join(tmpdir(),'wenyuan-reviews-'));
	const workspacePath = join(rootDir,'source');
	const projectId='prj_center';
	await mkdir(workspacePath);
	const source = new GitWorkspaceManager({workspacePath,dataDir:rootDir,projectId});
	await source.run(workspacePath,['init','-q','--initial-branch=main']);
	const base = await commit(source,workspacePath,'base.txt','base');
	const runtime = await ProjectRuntime.open({rootDir,workspacePath,projectId,collaboration:true});
	const center = new CollaborationCenter(runtime);
	t.after(async()=>{
		await center.stop(); runtime.close();
		await rm(rootDir,{recursive:true,force:true});
	});
	const git = runtime.service.gitWorkspaceFor(projectId);
	await center.start('127.0.0.1',0);
	const local = new Map();
	const messages = [];
	// Stub only the local team's accepted work. Transport, shallow Git,
	// integration, review records, and the center's SQLite ledger are real.
	const peer = new CollaborationPeer({dataDir:rootDir,runtime:id=>local.get(id),activateProject:async(id,options)=>{
		if (!local.has(id)) {
			const manager = new GitWorkspaceManager({workspacePath:options.workspacePath,dataDir:join(rootDir,'projects',id),projectId:id});
			if (await manager.currentHead().catch(()=>null)) await manager.ensureIntegration();
			const service = {
				state:{projects:{[id]:{integrationCheck:'git diff --cached --check'}},tasks:{}},
				async dispatch(command) { messages.push(command); },
				gitWorkspaceFor:()=>manager, runExclusive:fn=>fn(),
			};
			local.set(id,{id,service});
		}
		return local.get(id);
	}});
	const invite = center.invite();
	const device = await peer.run('join',{address:center.url,code:invite.code+'.'+invite.fingerprint,name:'测试协作组'});
	await center.approve({id:device.id});
	const issue = id => center.issue(center.task(id));
	async function prepare(file,content,existing) {
		const task = existing ?? await center.create({title:file,body:'更新 '+file,scope:[file],checklist:['检查输出']});
		const claimed = await peer.run('claim',{taskId:task.id,centerId:projectId});
		const service = local.get(claimed.projectId).service;
		const manager = service.gitWorkspaceFor();
		const complete = async text => {
			const head = await commit(manager,manager.integrationWorktree(),file,text);
			service.state.tasks[head]={title:file,number:1,status:'done',gitAttempt:{state:'integrated',integrationCommit:head}};
			return head;
		};
		await complete(content);
		await peer.run('submit',{taskId:task.id});
		return {id:task.id,manager,service,complete};
	}
	return {peer,center,git,source,base,issue,messages,prepare,local,device};
}

test('参与端离线退出持久化；地址变化时只向原中枢补送一次，旧授权不能退出新设备',async t=>{
	const {peer,center,local,device} = await pair(t);
	const id = center.runtime.id;
	const issue = await center.create({type:'report',title:'评估',body:'给出结论'});
	const job = await peer.run('claim',{taskId:issue.id});
	const marker = join(local.get(job.projectId).service.gitWorkspaceFor().workspacePath,'draft.md');
	await writeFile(marker,'draft');
	const credential = (await peer.load()).centers[id].credential;
	await center.stopLan();
	const left = await peer.run('leave',{centerId:id,deviceId:device.id});
	assert.deepEqual(left,{connected:false,centerId:id,reason:'left',pendingLeave:true});
	assert.equal(center.task(issue.id).status,'in_progress');
	const reboot = new CollaborationPeer({dataDir:peer.dataDir,runtime:peer.runtime});
	assert.deepEqual(await reboot.run('status'),left);
	assert.equal((await reboot.load()).centers[id].credential,undefined);
	assert.equal((await reboot.load()).jobs[job.projectId].retired,true);
	await assert.rejects(reboot.run('submit',{taskId:issue.id}),/请先加入/);
	const alien = await pair(t);
	await assert.rejects(reboot.run('leave',{centerId:id,address:alien.center.url}),/并非原任务中心/);
	assert.equal(alien.center.info().devices.filter(d=>d.revokedAt).length,0);
	await center.start('127.0.0.1',0);
	const finished = await reboot.run('leave',{centerId:id,address:center.url});
	assert.equal(finished.pendingLeave,false);
	assert.equal(center.task(issue.id).status,'pending');
	assert.equal(JSON.stringify(await reboot.load()).includes(credential),false);
	assert.equal(await readFile(marker,'utf8'),'draft');
	const invite = center.invite();
	const replacement = await reboot.run('join',{address:center.url,code:invite.code+'.'+invite.fingerprint});
	assert.notEqual(replacement.id,device.id);
	assert.equal(replacement.approved,false);
	await assert.rejects(reboot.run('leave',{centerId:id,deviceId:device.id}),{status:409});
	await center.approve({id:replacement.id});
	assert.equal((await reboot.run('status')).approved,true);
});

test('旧版全局设备离线撤回后重启，只有发起退出的页面可见待补送状态',async t=>{
	const {peer,center,device} = await pair(t);
	const binding='prj_local';
	const {saved}=await peer.run('connection',{binding});
	await center.stopLan();
	const receipt=await peer.run('leave',{binding,centerId:saved.centerId,deviceId:device.id});
	assert.equal(receipt.pendingLeave,true);
	const reboot=new CollaborationPeer({dataDir:peer.dataDir,runtime:peer.runtime});
	assert.deepEqual(await reboot.run('connection',{binding}),receipt);
	assert.deepEqual(await reboot.run('connection',{binding:'prj_other'}),{connected:false});
});

test('已被中枢移除的旧项目绑定只核对一次设备状态，不再重复连接或请求问题',async t=>{
	const {peer,center,device}=await pair(t);
	const state=await peer.load();
	const binding='prj_mac';
	state.byProject={[binding]:state.selected};
	delete state.selected;
	await peer.save(state);
	await center.revoke(device.id);
	const identify=peer.checkIdentity.bind(peer);
	let contacts=0;
	peer.checkIdentity=(...args)=>{contacts++;return identify(...args);};
	for (const action of ['connection','status','connection','status']) {
		const result=await peer.run(action,{binding});
		assert.equal(result.reason,'revoked');
		assert.equal(result.connected,false);
		assert.equal(result.issues,undefined);
	}
	assert.equal(contacts,1);
});

test('原项目绑定只查设备；迁移到专用项目不扫旧工作区，撤销后重启不再联网',async t=>{
	const {peer,center,local,device} = await pair(t);
	const id = center.runtime.id;
	const state = await peer.load();
	const binding = 'prj_laptop';
	state.byProject = {[binding]:id};
	delete state.selected;
	await peer.save(state);
	const old = {id:binding,service:{state:{projects:{[binding]:{workspacePath:'/original'}},tasks:{}}}};
	local.set(binding,old);
	let activations=0;
	peer.activateProject = async(projectId,opts)=>{
		activations++;
		assert.match(projectId,/^prj_sky_/);
		assert.equal(opts.pmoAuto,false);
		assert.equal(opts.workspacePath,join(peer.dataDir,'collaboration-workspaces',projectId));
		const runtime = await ProjectRuntime.open({rootDir:peer.dataDir,projectId,...opts});
		t.after(()=>runtime.close());
		local.set(projectId,runtime);
	};
	let boards=0;
	const snapshot = center.snapshot.bind(center);
	center.snapshot=()=>{boards++;return snapshot();};
	const saved = await peer.run('connection',{binding});
	assert.equal(saved.migrate,true);
	assert.equal(saved.connected,false);
	assert.equal(saved.approved,true);
	assert.equal((await peer.run('status',{binding})).migrate,true);
	assert.equal(boards,0);
	await assert.rejects(peer.run('issue',{binding,centerId:id,title:'不应发布'}),/独立/);
	const {projectId} = await peer.run('isolate',{binding,centerId:id});
	assert.equal(activations,1);
	assert.equal(local.get(projectId).participant,true);
	assert.deepEqual(Object.keys(local.get(projectId).service.state.members),[HUMAN_ID]);
	assert.equal((await peer.run('status',{binding:projectId})).id,device.id);
	assert.deepEqual(await peer.run('connection',{binding}),{connected:false});
	assert.deepEqual(old.service.state.tasks,{});
	await center.revoke(device.id);
	const ended = await peer.run('status',{binding:projectId});
	assert.equal(ended.reason,'revoked');
	const reboot = new CollaborationPeer({dataDir:peer.dataDir,runtime:peer.runtime});
	let contacts=0;
	reboot.checkIdentity=async()=>{contacts++;throw Error('unexpected connection');};
	for (const action of ['connection','status','list']) assert.deepEqual(await reboot.run(action,{binding:projectId}),ended);
	await reboot.run('syncPending');
	assert.equal(contacts,0);
});

test('同一中枢重新授权保留旧目录但不继承旧任务、退回意见或自动同步',async t=>{
	const {peer,center,local,messages,device} = await pair(t);
	const task = await center.create({type:'report',title:'比较耗时',body:'对比两次运行'});
	const claimed = await peer.run('claim',{taskId:task.id});
	const manager = local.get(claimed.projectId).service.gitWorkspaceFor();
	const marker=join(manager.workspacePath,'local.txt');
	await writeFile(marker,'keep');
	await center.revoke(device.id);
	await peer.run('syncPending');
	assert.equal((await peer.load()).centers[center.runtime.id].suspended,true);
	const invite = center.invite();
	const replacement = await peer.run('join',{address:center.url,code:invite.code+'.'+invite.fingerprint,name:'重新申请'});
	assert.equal(replacement.approved,false);
	assert.deepEqual(replacement.jobs,[]);
	assert.equal((await peer.load()).jobs[claimed.projectId].retired,true);
	const identify=peer.checkIdentity;
	let contacts=0;
	peer.checkIdentity=(...args)=>{contacts++; return identify.apply(peer,args);};
	await peer.run('syncPending');
	peer.checkIdentity=identify;
	assert.equal(contacts,0,'旧授权任务不应继续轮询');
	await center.approve({id:replacement.id});
	assert.deepEqual((await peer.run('status')).jobs,[]);
	await assert.rejects(peer.run('submit',{taskId:task.id,localProjectId:claimed.projectId}),/没有认领/);
	// A profile created by an earlier build may not carry a retirement flag.
	const legacy=await peer.load();
	delete legacy.jobs[claimed.projectId].retired;
	delete legacy.jobs[claimed.projectId].settled;
	await peer.save(legacy);
	await assert.rejects(peer.run('submit',{taskId:task.id,localProjectId:claimed.projectId}),/没有认领|授权与领取任务的设备不符/);
	await peer.run('syncPending');
	assert.equal((await peer.load()).jobs[claimed.projectId].settled,true);
	assert.equal(center.task(task.id).status,'pending');
	const fresh=await peer.run('claim',{taskId:task.id});
	assert.notEqual(fresh.projectId,claimed.projectId);
	assert.notEqual(fresh.issue.assigneeId,claimed.issue.assigneeId);
	assert.equal(messages.filter(m=>m.type==='stream.post').length,2);
	assert.ok(messages.some(m=>m.type==='project.runState' && m.projectId===claimed.projectId && m.payload.runState==='stopped'));
	assert.equal(await readFile(marker,'utf8'),'keep');
});

test('原项目移交未领取任务时冻结本机执行权，中枢合并后回流原单，复验通过才解除依赖',async t=>{
	const {center,source,base,prepare,issue} = await pair(t);
	const projectId='prj_local_source';
	const runtime=await ProjectRuntime.open({rootDir:source.dataDir,workspacePath:source.workspacePath,projectId});
	try {
		const {service}=runtime;
		const command=(type,payload)=>service.dispatch({type,payload,projectId,actor:owner});
		const localGit=service.gitWorkspaceFor(projectId);
		service.gitReadinessFor=async()=>({ready:true,mode:'git'});
		await command('project.git.update',{integrationCheck:'git diff --cached --check'});
		await localGit.ensureIntegration(base);
		const {task}=await command('task.create',{title:'更新结果',ownerId:HUMAN_ID,resultDefinition:'补充提交示例',
			writeScopes:['result.txt'],qaChecklist:['验证示例']});
		const {task:dependent}=await command('task.create',{title:'下游',ownerId:HUMAN_ID,resultDefinition:'核对示例输出',blockedBy:[task.id]});
		const blocked=()=>isTaskBlocked(service.state,service.state.tasks[dependent.id]);
		const original=()=>service.state.tasks[task.id];
		const move=(action,revision=original().revision)=>center.exclusive(()=>moveCard(center,runtime,action,{taskId:task.id,revision}));
		const cards=()=>handoffCards(center,[runtime]);
		assert.deepEqual(cards().map(item=>item.taskId),[task.id]);
		const sent=await move('handoff');
		assert.equal((await move('handoff',task.revision)).id,sent.id);
		assert.equal(original().status,'in_progress');
		assert.equal(original().handoff.issueId,sent.id);
		assert.deepEqual(sent.checklist,task.qaChecklist);
		assert.deepEqual(sent.scope,task.writeScopes);
		assert.equal(blocked(),true);
		await assert.rejects(command('task.claim',{taskId:task.id,expectedRevision:original().revision}),/天网/);
		await assert.rejects(command('task.cancel',{taskId:task.id,expectedRevision:original().revision}),/天网/);
		const {id}=await prepare('result.txt','delivered',sent);
		await assert.rejects(move('recall'),/已经开工|已开工/);
		await assert.rejects(move('recover'),/等待中枢/);
		const pr=issue(id);
		await center.review(id,approval(pr),owner);
		const merged=await center.merge(id,pin(pr));
		assert.equal(merged.status,'done');
		assert.equal(cards()[0].merged,true);
		assert.equal(blocked(),true);
		assert.equal((await localGit.integrationReady()).head,base);
		await writeFile(join(source.workspacePath,'base.txt'),'work in progress');
		const integration=localGit.integrationWorktree();
		await localGit.run(integration,['checkout','-qb','not-the-source-integration']);
		await assert.rejects(move('recover'),/切换分支/);
		assert.equal(await localGit.currentHead(integration),base);
		assert.equal(original().status,'in_progress');
		await localGit.run(integration,['checkout','-q',localGit.integrationBranch]);
		await move('recover');
		assert.equal(original().status,'pending_acceptance');
		assert.equal(original().handoff.delivery.commit,merged.pr.integrationCommit);
		assert.equal(original().evidence[0].ref,merged.pr.integrationCommit);
		assert.equal(await localGit.integrationContains(merged.pr.integrationCommit),true);
		assert.match(await readFile(join(localGit.integrationWorktree(),'result.txt'),'utf8'),/^delivered\r?\n$/);
		assert.equal(blocked(),true);
		await assert.rejects(move('recover'),/原单已更新/);
		const accept=checks=>command('task.accept',{taskId:task.id,expectedRevision:original().revision,confirmed:true,checks});
		await assert.rejects(accept([]),/checklist/);
		const receipt=original().handoff.delivery;
		assert.equal(receipt.branch,localGit.integrationBranch);
		assert.equal(await localGit.containsDelivery({...receipt,branch:'main'}),false);
		assert.equal(await localGit.containsDelivery({...receipt,commit:'HEAD'}),false);
		assert.equal(await localGit.containsDelivery(null),false);
		const integrated=await localGit.currentHead(integration);
		// Simulate rolling back the private integration branch between recovery and approval.
		await localGit.run(integration,['reset','--keep',base]);
		assert.equal(await localGit.containsDelivery(receipt),false);
		await assert.rejects(accept([{item:'验证示例',passed:true}]),/天网|交付|集成分支/);
		assert.equal(original().status,'pending_acceptance');
		assert.equal(blocked(),true);
		await localGit.run(integration,['reset','--keep',integrated]);
		await accept([{item:'验证示例',passed:true}]);
		assert.equal(original().status,'done');
		assert.equal(blocked(),false);
		assert.equal(await source.currentHead(),base);
		assert.equal(await readFile(join(source.workspacePath,'base.txt'),'utf8'),'work in progress');
	} finally { runtime.close(); }
});

test('天网回流到普通项目必须已含交付且工作区干净，复验前新增未跟踪文件仍会拦截',async t=>{
	const {center,source,prepare,issue}=await pair(t);
	const projectId='prj_shared_source';
	const runtime=await ProjectRuntime.open({rootDir:source.dataDir,workspacePath:source.workspacePath,projectId});
	try {
		const {service}=runtime;
		service.gitReadinessFor=async()=>({ready:false});
		const command=(type,payload)=>service.dispatch({type,payload,projectId,actor:owner});
		const {task}=await command('task.create',{title:'确认交付',ownerId:HUMAN_ID,resultDefinition:'补充结果',
			writeScopes:['result.txt'],qaChecklist:['检查结果']});
		const original=()=>service.state.tasks[task.id];
		const move=action=>center.exclusive(()=>moveCard(center,runtime,action,{taskId:task.id,revision:original().revision}));
		const {id}=await prepare('result.txt','delivered',await move('handoff'));
		const pr=issue(id);
		await center.review(id,approval(pr),owner);
		const {pr:{integrationCommit}}=await center.merge(id,pin(pr));
		await assert.rejects(move('recover'),/尚未包含交付/);
		const dir=source.workspacePath;
		await source.run(dir,['merge','--ff-only',integrationCommit]);
		const scratch=join(dir,'user-draft.txt');
		await writeFile(scratch,'keep me');
		await assert.rejects(move('recover'),/本地修改/);
		assert.equal(await readFile(scratch,'utf8'),'keep me');
		assert.equal(original().status,'in_progress');
		await source.run(dir,['add','--','user-draft.txt']);
		await assert.rejects(move('recover'),/本地修改/);
		await source.run(dir,['reset','--','user-draft.txt']);
		await rm(scratch);
		await move('recover');
		assert.deepEqual(original().handoff.delivery,{commit:integrationCommit});
		const accept=()=>command('task.accept',{taskId:task.id,expectedRevision:original().revision,confirmed:true,
			checks:[{item:'检查结果',passed:true}]});
		await writeFile(scratch,'keep me too');
		await assert.rejects(accept(),/天网|交付|工作区/);
		assert.equal(original().status,'pending_acceptance');
		assert.equal(await readFile(scratch,'utf8'),'keep me too');
		await rm(scratch);
		await accept();
		assert.equal(original().status,'done');
	} finally { runtime.close(); }
});

test('纯调研不建 Git 交付，必须有正文和文字证据并独立验收，代码单不能降级',async t=>{
	const {peer,center,git,base,issue,local,messages} = await pair(t);
	const code = await center.create({title:'代码',body:'修改文档'});
	const {issue:claimed} = await peer.run('claim',{taskId:code.id});
	const author = {kind:'agent',memberId:claimed.assigneeId};
	await assert.rejects(center.submitReport(code.id,{revision:claimed.revision,attemptId:claimed.attemptId,body:'说明',evidence:['凭据']},author),/代码任务/);
	const task = await peer.run('issue',{type:'report',title:'调研',body:'调研性能'});
	const {projectId,issue:report} = await peer.run('claim',{taskId:task.id});
	assert.equal(report.type,'report');
	assert.equal(report.base,null);
	assert.equal(report.pr,null);
	assert.equal(center.task(task.id).gitAttempt,undefined);
	assert.match(messages.at(-1).payload.body,/纯调研/);
	const service=local.get(projectId).service;
	await assert.rejects(service.gitWorkspaceFor().currentHead());
	const identity = {attemptId:report.attemptId,revision:report.revision};
	await assert.rejects(center.submitReport(task.id,{...identity,body:'结论',evidence:[]},author),/依据/);
	await assert.rejects(center.submitReport(task.id,{...identity,body:'',evidence:['依据']},author),/正文/);
	service.state.tasks.final={id:'final',revision:4,status:'done',summary:'两组均通过',evidence:['测量记录第 7 页']};
	await peer.run('syncPending');
	const submitted = issue(task.id);
	assert.equal(submitted.status,'pending_acceptance');
	assert.equal(submitted.summary,'两组均通过');
	assert.match(submitted.report.evidence[0],/测量记录/);
	const review={...identity,revision:submitted.revision,decision:'approve'};
	await assert.rejects(center.review(task.id,review,author),/执行过/);
	await center.review(task.id,{...review,decision:'changes',note:'补充响应时间'},owner);
	await peer.run('syncPending');
	await peer.run('syncPending');
	assert.equal(messages.length,3);
	assert.match(messages.at(-1).payload.body,/补充响应时间/);
	assert.equal(issue(task.id).status,'in_progress');
	service.state.tasks.final={...service.state.tasks.final,revision:6,summary:'两组均通过，耗时 2 秒'};
	const fixed=(await peer.run('submit',{taskId:task.id})).issue;
	await assert.rejects(center.review(task.id,review,owner),/变化/);
	const result=await center.review(task.id,{...review,revision:fixed.revision},owner);
	assert.equal(result.status,'done');
	assert.equal(result.report.checks[0].kind,'approved');
	assert.equal((await git.integrationReady()).head,base);
});

test('天网上游前移后原批准失效，仅重放本轮差量、复验和更新同一 PR；合入失败退回原团队一次',async t=>{
	const {center,peer,git,source,base,issue,messages,prepare} = await pair(t);
	const {id,manager,complete,service} = await prepare('result.txt','result');
	const original = issue(id);
	assert.equal(original.upstream,base);
	assert.equal(original.pr.checks.find(c=>c.kind==='participant')?.note.includes('已验收并合入'),true);
	await assert.rejects(center.review(id,{...approval(original),checks:[]},owner),/逐项复核/);
	await assert.rejects(center.review(id,{...approval(original),checks:[{item:'其他',passed:true}]},owner),/逐项复核/);
	await center.review(id,approval(original),owner);
	const next = await commit(git,git.integrationWorktree(),'upstream.txt','upstream');
	await assert.rejects(center.merge(id,pin(original)),/上游已更新/);
	assert.equal(issue(id).needsUpdate,true);
	await peer.run('syncPending');
	const updated = issue(id);
	assert.equal(updated.attemptId,original.attemptId);
	assert.equal(updated.pr.base,next,JSON.stringify((await peer.run('status')).jobs));
	assert.equal(updated.needsUpdate,false);
	assert.notEqual(updated.pr.commit,original.pr.commit);
	assert.deepEqual((await center.compare(id,updated.pr.commit)).files.map(f=>f.path),['result.txt']);
	assert.match(await readFile(join(manager.integrationWorktree(),'upstream.txt'),'utf8'),/^upstream\r?\n$/);
	assert.equal(await manager.currentHead(),base);
	await assert.rejects(center.merge(id,pin(updated)),/评审/);
	await center.review(id,approval(updated),owner);
	await center.dispatch('project.git.update',{integrationCheck:'git rev-parse --verify refs/heads/check-missing'});
	const queued = await center.merge(id,pin(updated),{wait:false});
	assert.equal(queued.status,'pending_acceptance');
	assert.equal(queued.pr.state,'queued');
	await center.service.waitForGitIntegration();
	const failed = issue(id);
	assert.equal(failed.status,'pending_acceptance');
	assert.equal(failed.pr.state,'integration_failed');
	assert.equal((await git.integrationReady()).head,next);
	const blocked = await center.create({title:'依赖',body:'必须等合入',blockedBy:[id]});
	await assert.rejects(peer.run('claim',{taskId:blocked.id}),/前置问题/);
	assert.equal(center.task(blocked.id).gitAttempt,undefined);
	await center.reopen(id,{...pin(failed),reason:'请修复示例'});
	await peer.run('claim',{taskId:id});
	await peer.run('syncPending');
	await peer.run('syncPending');
	assert.equal(messages.length,2);
	assert.match(messages.at(-1).payload.body,/请修复示例/);
	assert.equal(issue(id).status,'in_progress');
	await complete('fixed');
	service.state.tasks.pending={status:'done',gitAttempt:{state:'queued'}};
	await peer.run('syncPending');
	assert.equal(issue(id).status,'in_progress');
	delete service.state.tasks.pending;
	await peer.run('syncPending');
	const fixed = issue(id);
	assert.equal(fixed.status,'pending_acceptance');
	assert.equal(fixed.pr.integrationError,null);
	await center.dispatch('project.git.update',{integrationCheck:'git diff --cached --check'});
	await center.review(id,approval(fixed),owner);
	const merged = await center.merge(id,pin(fixed));
	assert.equal(merged.status,'done');
	assert.equal(merged.pr.integrationCommit,(await git.integrationReady()).head);
	assert.match(await readFile(join(git.integrationWorktree(),'result.txt'),'utf8'),/^fixed\r?\n$/);
	assert.equal(await source.currentHead(),base);
});

test('天网冲突保留本机交付、上游和原 PR，不自动选择一方，不重复触发团队',async t=>{
	const {center,peer,git,issue,messages,prepare} = await pair(t);
	const {id,manager} = await prepare('base.txt','local');
	const first = issue(id);
	const next = await commit(git,git.integrationWorktree(),'base.txt','other');
	await peer.run('syncPending');
	await peer.run('syncPending');
	assert.match((await peer.run('status')).jobs[0].syncError,/上游发生冲突/);
	assert.equal(messages.length,1);
	assert.equal((await manager.integrationReady()).head,first.pr.commit);
	assert.equal((await git.integrationReady()).head,next);
	assert.equal(issue(id).pr.commit,first.pr.commit);
	await assert.rejects(center.review(id,approval(first),owner),/上游已更新/);
});
