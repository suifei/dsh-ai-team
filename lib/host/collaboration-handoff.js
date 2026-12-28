import { randomUUID } from 'node:crypto';
import { isTaskBlocked } from '../ledger/fold.js';
import { reviewAssignments } from '../domain/policy.js';
import { collabFailure, isCommit } from './collaboration-git.js';
import { HUMAN_ID } from './project-runtime.js';

const human={kind:'human',memberId:HUMAN_ID};
const conflict=message=>collabFailure(409,message);
const eligible=(state,t)=>t && !t.tombstone && t.status==='pending' && !t.assigneeId && !t.irreversible &&
	!t.awaitingDecomposition && !t.gitAttempt && !t.claimHistory?.length && !t.handoff && !isTaskBlocked(state,t);
const linked=(center,key)=>Object.values(center.service.state.tasks).find(t=>t.originRefs?.includes(key));

function related(center,source) {
	const project=source?.service.state.projects[source.id];
	return project && !source.collaboration && !project.blueprint && project.status!=='archived'
		&& project.workspacePath && project.workspacePath===center.service.state.projects[center.runtime.id].workspacePath;
}

// Local view only. No source project data goes into a network snapshot.
export function handoffCards(center,runtimes) {
	const rows=[];
	for (const source of runtimes) {
		if (!related(center,source)) continue;
		const state=source.service.state;
		for (const t of Object.values(state.tasks)) {
			const link=t.handoff?.centerId===center.runtime.id && t.status==='in_progress' ? t.handoff : null;
			if (!link && !eligible(state,t)) continue;
			const remote=link && linked(center,link.key);
			rows.push({sourceId:source.id,name:state.projects[source.id].name,taskId:t.id,number:t.number,revision:t.revision,
				title:t.title,body:t.resultDefinition,scope:t.writeScopes,checklist:t.qaChecklist,
				sent:!!link,issueId:remote?.id,issueNumber:remote?.number,issueState:remote?.status,
				merged:remote?.status==='done' && remote.gitAttempt?.state==='integrated',returned:!!t.lastReview});
		}
	}
	return rows;
}

async function deliveryVersion(source,issue) {
	const service=source.service, git=service.gitWorkspaceFor(source.id);
	const commit=issue.gitAttempt?.integrationCommit;
	if (issue.status!=='done' || issue.gitAttempt?.state!=='integrated' || !isCommit(commit)) throw conflict('请等待中枢完成检查并合并');
	const project=service.state.projects[source.id];
	const mode=await service.gitReadinessFor?.(source.id);
	if (!git) throw conflict('无法读取原项目仓库，请先检查工作目录');
	if (mode?.ready) {
		const {head}=await git.ensureIntegration();
		const delivery={commit,branch:git.integrationBranch};
		if (!await git.containsDelivery(delivery)) {
			if (head!==issue.gitAttempt.base) throw conflict('本机集成分支与交付基线不同，请先单独核对合并，不会带入其他变更');
			if (!await git.containsDelivery({...delivery,commit:head})) throw conflict('本机集成工作区已切换分支或无法读取，请核对后复验');
			await git.mergeIntoIntegration(commit,{taskNumber:issue.number,check:project.integrationCheck,expectedBase:head});
			if (!await git.containsDelivery(delivery)) throw conflict('无法确认本机集成分支已经包含交付，请核对后复验');
		}
		return delivery;
	}
	if (!await git.containsDelivery({commit})) throw conflict('原项目仍在使用共享目录，尚未包含交付或仍有本地修改。请在安全时合入 '+commit+' 后复验，未改动原目录');
	return {commit};
}

// A deterministic receipt survives a crash between the two SQLite ledgers.
// Only a confirmed, unclaimed issue can return to local dispatch.
export async function moveCard(center,source,action,{taskId,revision}) {
	if (!related(center,source)) throw conflict('原项目和中枢不在同一仓库');
	const service=source.service;
	return service.runExclusive(async()=>{
		const t=service.state.tasks[taskId];
		if (!t) throw conflict('原单不存在');
		const append=async(type,payload)=>service.ledger.append({type,projectId:source.id,actor:{kind:'system'},at:service.now(),
			payload:{taskId,revision:service.state.tasks[taskId].revision+1,...payload}});
		const set=link=>append('task/handoff',{link});
		let link=t.handoff;
		if (link && link.centerId!==center.runtime.id) throw conflict('该任务已经移交其他中枢');
		let issue=link && linked(center,link.key);
		if (action==='handoff' && issue) return center.issue(issue);
		if (t.revision!==revision || link && t.status!=='in_progress') throw conflict('原单已更新，请重新核对');
		if (action==='handoff') {
			if (!link) {
				if (!eligible(service.state,t)) throw conflict('仅可移交未分配、无阻塞且尚未开工的待办');
				link={key:'skynet:'+randomUUID(),centerId:center.runtime.id};
				await set(link);
			}
			try {
				const result=await center.create({title:t.title,body:t.resultDefinition,scope:t.writeScopes,checklist:t.qaChecklist},human,link.key);
				await set({...link,issueId:result.id,number:result.number});
				return result;
			} catch (error) {
				if (!linked(center,link.key)) await set(null);
				throw error;
			}
		}
		if (!link) throw conflict('此任务未移交');
		if (action==='recall') {
			if (issue?.status==='pending' && !issue.assigneeId && !issue.gitAttempt) {
				await center.dispatch('task.cancel',{taskId:issue.id,expectedRevision:issue.revision,note:'原项目收回执行权'});
			} else if (issue && !issue.tombstone && issue.status!=='cancelled' && !(issue.status==='done' && t.lastReview))
				throw conflict('同事已开工，请先退领。合并后的任务请回流复验');
			await set(null);
		} else {
			if (!issue || t.lastReview) throw conflict('请先核对原交付，退回后可收回本地修订');
			const delivery=await deliveryVersion(source,issue);
			const assignment=reviewAssignments(service.state,service.inTurn,{submission:t,allowStandby:true}).get(taskId);
			await append('task/submitted',{summary:issue.summary || issue.title,delivery,
				evidence:[{kind:'commit',value:delivery.commit,ref:delivery.commit,label:'天网 #'+issue.number}],
				reviewTargetId:null,...assignment});
		}
		return {taskId,status:service.state.tasks[taskId].status};
	});
}
