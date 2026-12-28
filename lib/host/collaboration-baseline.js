import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { workspaceFile } from './attachment-routes.js';
import { collabFailure, credentialPath } from './collaboration-git.js';
import { probeGitWorkspace } from './git-status.js';
import { detectUpstream, runUpstream } from './collaboration-remote.js';
import { overlappingWrites } from '../domain/policy.js';
import { HUMAN_ID } from './project-runtime.js';

const conflict = message => collabFailure(409,message);
const generatedPath = /(?:^|\/)(?:\.git|node_modules|dist|build)(?=\/|$)/i;
const init = (runtime,token) => runtime.service.dispatch({type:'project.git.init',actor:{kind:'human',memberId:HUMAN_ID},
	projectId:runtime.id,payload:{token}});

// Use an isolated index, never the user's staged changes. Only exact, accepted
// artifacts are candidates. A mixed file has no matching digest and stays local.
async function acceptedTree(git,state,head) {
	const tasks=Object.values(state.tasks).filter(t=>!t.tombstone);
	const active=tasks.filter(t=>['in_progress','pending_acceptance'].includes(t.status) && !t.gitAttempt);
	const artifacts=new Map();
	for (const t of tasks) if (t.status==='done') for (const item of t.evidence ?? []) {
		if (item.kind==='artifact' && item.label && !generatedPath.test(item.label) && !credentialPath.test(item.label)
			&& !active.some(w=>!w.writeScopes?.length || overlappingWrites([item.label],w.writeScopes))) {
			artifacts.set(item.label,item.ref);
		}
	}
	const index=join(git.dataDir,'skynet-index-'+randomUUID());
	const env={...process.env,GIT_INDEX_FILE:index,GIT_LITERAL_PATHSPECS:'1'};
	const run=async args=>(await git.run(git.workspacePath,args,{env})).stdout.trim();
	try {
		await run(['read-tree',head]);
		const changes=(await git.run(git.workspacePath,['ls-files','-moz','--exclude-standard'],{env})).stdout;
		const selected=[];
		for (const name of new Set(changes.split('\0').filter(n=>artifacts.has(n)))) {
			const digest=async()=> 'sha256:'+(await workspaceFile(git.workspacePath,name)).sha256;
			if (await digest().catch(()=>null)!==artifacts.get(name)) continue;
			const object=await run(['hash-object','--no-filters','--',name]);
			await run(['add','--',name]);
			const entry=await run(['ls-files','--stage','--',name]);
			if (!/^100(644|755) /.test(entry) || object!==await run(['hash-object','--no-filters','--',name]) ||
				await digest()!==artifacts.get(name) || entry.split(' ')[1]!==await run(['hash-object','--path='+name,'--',name])) {
				throw conflict('已验收文件在核对时发生变化，未共享，请重试');
			}
			selected.push(name);
		}
		return {tree:await run(['write-tree']),selected};
	} finally { await rm(index,{force:true}); }
}

export async function previewCenter(runtime,mode='local') {
	const git=runtime.service.gitWorkspaceFor(runtime.id);
	if (!git) throw conflict('请先为项目选择工作目录');
	const probe=await probeGitWorkspace(git.workspacePath);
	if (probe.reason==='not_repository') return {init:(await init(runtime)).preview};
	if (!probe.ready && probe.reason!=='dirty') throw conflict(probe.message);
	const head=probe.head;
	const team=(await git.integrationReady())?.head;
	const origin=await detectUpstream(git);
	const result={head,team,origin,changes:probe.changes ?? 0,date:(await git.run(git.workspacePath,['show','-s','--format=%ci',head])).stdout.trim()};
	if (mode==='remote') {
		if (!origin) throw conflict('未发现可用上游');
		const {branch,base,repoId}=await runUpstream(git,'target',{upstream:origin});
		if (base!==head && base!==team) throw conflict('本机与上游版本不一致，请先同步，未推送任何内容');
		result.remote={upstream:{...origin,repoId},branch,base};
	} else if (mode==='accepted') Object.assign(result,await acceptedTree(git,runtime.service.state,head));
	return result;
}

export async function selectBaseline(runtime,selection) {
	const git=runtime.service.gitWorkspaceFor(runtime.id);
	if (selection?.init) return {base:(await init(runtime,selection.init.token)).head};
	const probe=await probeGitWorkspace(git?.workspacePath,{committedOnly:selection?.head});
	if (!probe.ready) throw conflict(probe.message);
	if (!selection) return {base:probe.head};
	if (selection.head!==probe.head) throw conflict('项目版本已变化，请重新预览');
	if (selection.remote) {
		const {remote}=await previewCenter(runtime,'remote');
		if (selection.remote.upstream.url!==remote.upstream.url || selection.remote.branch!==remote.branch ||
			selection.remote.base!==remote.base || selection.remote.upstream.repoId!==remote.upstream.repoId) throw conflict('上游目标已变化，请重新确认');
		return {base:remote.base,remote};
	}
	if (selection.tree) {
		const {tree,selected}=await acceptedTree(git,runtime.service.state,probe.head);
		if (tree!==selection.tree || !selected.length) throw conflict('准备共享的成果已变化，请重新核对');
		const {stdout}=await git.run(git.workspacePath,['-c','user.name=flynn','-c','user.email=flynn@localhost',
			'-c','commit.gpgsign=false','commit-tree',tree,'-p',probe.head,'-m','Share accepted team artifacts']);
		return {base:stdout.trim()};
	}
	if (selection.useTeam) {
		const team=await git.integrationReady();
		if (!team || team.head!==selection.team) throw conflict('团队交付版本已变化，请重新预览');
		return {base:team.head};
	}
	return {base:probe.head};
}
