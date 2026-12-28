import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { GitWorkspaceManager, initializeGitBaseline, previewGitBaseline } from '../lib/host/git-workspace.js';
import { previewCenter, selectBaseline } from '../lib/host/collaboration-baseline.js';
import { checkSharedTree, verifyDelivery } from '../lib/host/collaboration-git.js';

async function repo(t){
	const dataDir=await mkdtemp(join(tmpdir(),'sky-init-'));
	t.after(()=>rm(dataDir,{recursive:true,force:true}));
	const workspacePath=join(dataDir,'source');
	await mkdir(workspacePath);
	const git=new GitWorkspaceManager({workspacePath,dataDir,projectId:'prj_sky'});
	const run=async(...args)=>(await git.run(workspacePath,args)).stdout.trim();
	const state={tasks:{}};
	return {git,run,state,workspacePath,dataDir,runtime:{id:'prj_sky',service:{gitWorkspaceFor:()=>git,state}}};
}

test('拒绝共享私有配置、回撤后仍在历史里的凭据、未取回的 LFS 和子模块',async t=>{
	const {git,run,workspacePath}=await repo(t);
	const save=async()=>{
		await run('-c','user.name=flynn','-c','user.email=flynn@localhost','commit','-qm','test');
		return run('rev-parse','HEAD');
	};
	await run('init','-q','--initial-branch=main');
	const put=(name,data)=>writeFile(join(workspacePath,name),data);
	await put('a.txt','safe');
	await run('add','a.txt');
	const head=await save();
	await checkSharedTree(git,head);
	await put('.env','test');
	await run('add','-f','.env');
	await assert.rejects(checkSharedTree(git,await save()),/密钥/);
	await run('rm','-q','.env');
	await put('a.txt','safe2');
	await run('add','a.txt');
	const base=await save();
	await assert.rejects(verifyDelivery(git,{base:head,commit:base}),/密钥/);
	await put('a.txt','version https://git-lfs.github.com/spec/v1\noid sha256:'+'a'.repeat(64)+'\nsize 140\n');
	await run('add','a.txt');
	const pointer=await save();
	await assert.rejects(checkSharedTree(git,pointer),/LFS/);
	await assert.rejects(verifyDelivery(git,{base,commit:pointer}),/LFS/);
	await run('restore','--source='+base,'--staged','--worktree','a.txt');
	await run('update-index','--add','--cacheinfo','160000,'+head+',module');
	const submodule=await save();
	await assert.rejects(checkSharedTree(git,submodule),/子模块/);
	await assert.rejects(verifyDelivery(git,{base,commit:submodule}),/子模块/);
});

test('同名文件内容改变使首次建仓确认失效',async t=>{
	const repoInfo=await repo(t);
	const file=join(repoInfo.workspacePath,'same.txt');
	await writeFile(file,'first');
	const {token}=await previewGitBaseline(repoInfo);
	await writeFile(file,'other');
	await assert.rejects(initializeGitBaseline({...repoInfo,token}),/发生了变化/);
	await assert.rejects(readFile(join(repoInfo.workspacePath,'.git','HEAD')));
});

test('运行中开启天网仅分享已确认版本，隔离暂存、密钥、混写、证据过期与正在写入的文件',async t=>{
	const {run,state,runtime,workspacePath}=await repo(t);
	const put=(name,data)=>writeFile(join(workspacePath,name),data);
	await run('init','-q','--initial-branch=main');
	await put('candidate.txt','base');
	await run('add','candidate.txt');
	await run('-c','user.name=flynn','-c','user.email=flynn@localhost','commit','-qm','base');
	const head=await run('rev-parse','HEAD');
	await put('candidate.txt','staged only');
	await run('add','candidate.txt');
	const staged=await run('write-tree');
	const names=['candidate.txt','extra.txt','untrusted.txt','active.txt','.env'];
	for(const name of names) await put(name,'verified');
	state.tasks.done={status:'done',evidence:names.map(label=>({kind:'artifact',label,
		ref:'sha256:'+createHash('sha256').update('verified').digest('hex')}))};
	state.tasks.active={status:'in_progress',writeScopes:['active.txt']};
	await put('untrusted.txt','edited');
	await assert.rejects(selectBaseline(runtime),/工作区/);
	const last=await previewCenter(runtime);
	assert.equal((await selectBaseline(runtime,last)).base,head);
	const preview=await previewCenter(runtime,'accepted');
	assert.deepEqual(preview.selected.sort(),['candidate.txt','extra.txt']);
	await put('extra.txt','edited');
	await assert.rejects(selectBaseline(runtime,preview),/变化/);
	await put('extra.txt','verified');
	const {base}=await selectBaseline(runtime,preview);
	assert.equal(await run('rev-parse',base+'^'),head);
	assert.equal(await run('show',base+':candidate.txt'),'verified');
	assert.equal(await run('ls-tree','--name-only',base),'candidate.txt\nextra.txt');
	assert.equal(await run('write-tree'),staged);
	assert.equal(await run('rev-parse','HEAD'),head);
	assert.equal(await run('branch','--show-current'),'main');
	await run('-c','user.name=flynn','-c','user.email=flynn@localhost','commit','-qm','next');
	await assert.rejects(selectBaseline(runtime,preview),/变化|工作区/);
});
