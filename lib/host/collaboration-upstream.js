import { collabFailure, isCommit, verifyDelivery } from './collaboration-git.js';
import { advanceIntegration, detectUpstream, runUpstream, upstreamBranch } from './collaboration-remote.js';

function db(center) {
	const db = center.db;
	db.exec('CREATE TABLE IF NOT EXISTS collab_upstream (singleton INTEGER PRIMARY KEY CHECK (singleton=1), target TEXT NOT NULL) STRICT');
	return db;
}

export function getUpstream(center) {
	if (!center.db) return null;
	if (center.upstream === undefined) {
		const row = db(center).prepare('SELECT target FROM collab_upstream WHERE singleton=1').get();
		center.upstream = row ? JSON.parse(row.target) : null;
	}
	return center.upstream;
}

const context = (center,options) => ({diag:center.diag,...options});
const gitFor = center => center.service.gitWorkspaceFor(center.runtime.id);
function save(center,target) {
	db(center).prepare('INSERT OR REPLACE INTO collab_upstream VALUES (1,?)').run(JSON.stringify(target));
	center.upstream=target;
	if (!target.pending) center.integrationHead=target.base;
	return target;
}

// Persist the intended access model before publishing a new project to DSH.
// A crash, missing credentials or a moved branch must never turn a private
// provider repository into a hub-served local repository after restart.
export function reserveUpstream(center,{upstream,branch,base}) {
	if (getUpstream(center)) throw collabFailure(409,'中枢已指定上游，请重新核对');
	const {provider,repo,url,repoId}=upstream;
	if (!repoId || !branch || !isCommit(base)) throw collabFailure(409,'请先指定上游版本');
	return save(center,{pending:true,provider,repo,url,repoId,branch,base});
}

export function requireUpstreamReady(center) {
	if (getUpstream(center)?.pending) throw collabFailure(409,'上游绑定尚未完成，请在天网中重新核对上游');
}

export async function previewPendingUpstream(center,options) {
	const pending=getUpstream(center);
	if (!pending?.pending) throw collabFailure(409,'当前中枢没有待确认的上游');
	const git=gitFor(center);
	if ((await detectUpstream(git))?.url!==pending.url) throw collabFailure(409,'工作目录的原仓库已变化，未开启访问');
	const {provider,repo,url,repoId,branch,base}=await runUpstream(git,'target',{upstream:pending},context(center,options));
	return {existing:center.runtime.id,head:base,retry:true,remote:{upstream:{provider,repo,url,repoId},branch,base}};
}

// Binding is opt-in and immutable. A hub with local issues cannot be converted
// in place: otherwise an already claimed task could accidentally publish code.
export async function bindUpstream(center,input,options) {
	if (input?.confirmed!==true || !input.upstream || !input.branch || !isCommit(input.base)) {
		throw collabFailure(409,'请先确认上游仓库、目标分支和基线');
	}
	const git=gitFor(center);
	const previous=getUpstream(center);
	if (previous && (previous.url!==input.upstream.url || previous.branch!==input.branch || previous.repoId!==input.upstream.repoId)) {
		throw collabFailure(409,'已绑定的交付目标不可更换');
	}
	const info=await runUpstream(git,'target',input,context(center,options));
	if (previous) {
		if (previous.url!==info.url || previous.branch!==info.branch || previous.repoId!==info.repoId) throw collabFailure(409,'已绑定的交付目标不可更换');
		if (!previous.pending) return previous;
	}
	if (Object.keys(center.service.state.tasks).length) throw collabFailure(409,'已有本地问题，请单独创建远端协作中枢');
	if (previous?.pending) {
		if (input.base!==info.base || (await detectUpstream(git))?.url!==info.url) throw collabFailure(409,'仓库或版本已变化，请重新核对上游');
		const head=(await git.integrationReady())?.head;
		if (head!==info.base) {
			await runUpstream(git,'fetch',{upstream:info,base:info.base,shallow:false},context(center,options));
			if (head) await advanceIntegration(git,head,info.base);
			else await git.ensureIntegration(info.base);
		}
	}
	if (input.base!==info.base || (await git.ensureIntegration()).head!==info.base) {
		throw collabFailure(409,'本机和远端版本不同，请先由维护者核对，未推送本地改动');
	}
	return save(center,info);
}

export async function refreshUpstream(center,options) {
	requireUpstreamReady(center);
	const upstream=getUpstream(center);
	if (!upstream) return null;
	const git=gitFor(center);
	const info=await runUpstream(git,'target',{upstream},context(center,options));
	const {head}=await git.ensureIntegration();
	if (head!==info.base) {
		await runUpstream(git,'fetch',{upstream,base:info.base,shallow:false},context(center,options));
		await advanceIntegration(git,head,info.base);
	}
	return save(center,info);
}

// A participant sends a locator, never an assertion that their change merged.
// Verify the isolated source ref, delivery scope, and actual target commit;
// this also handles squash and rebase where the reviewed SHA is not an ancestor.
export async function syncUpstreamPR(center,id,input={},actor,options) {
	const task=center.task(id);
	const attempt=task.gitAttempt;
	const old=attempt?.native;
	const number=old?.number??input.number;
	const current=getUpstream(center);
	if (!current || !attempt || !Number.isSafeInteger(number)) throw collabFailure(409,'找不到此任务的原生变更');
	if (actor && (actor.memberId!==attempt.memberId || task.assigneeId!==actor.memberId || input.attemptId!==attempt.id ||
		!isCommit(input.commit) || input.number!==number || !input.source)) throw collabFailure(403,'请由本轮执行者提交原变更回执');
	if (!actor && !old) throw collabFailure(409,'请等待原执行团队提交回执');
	if (task.status==='done' && old?.merged) return center.issue(task);
	if (!['in_progress','pending_acceptance'].includes(task.status)) throw collabFailure(409,'该任务当前不可同步');
	const git=gitFor(center);
	const ctx=context(center,options);
	const receipt=await runUpstream(git,'status',{upstream:current,number},ctx);
	if (receipt.from!==upstreamBranch(id,attempt.id) || old && old.sourceId!==receipt.sourceId ||
		actor && (receipt.source!==input.source || receipt.head!==input.commit)) {
		throw collabFailure(409,'回执与原平台上的仓库、任务分支或提交号不一致');
	}
	if (!actor && old.head!==receipt.head) throw collabFailure(409,'原变更有新提交，请原执行者更新回执');
	const target=await refreshUpstream(center,options);
	if (receipt.base!==target.base) throw collabFailure(409,'目标分支刚刚更新，请重新同步');
	const base=actor && isCommit(input.base) ? input.base : attempt.base;
	if (base!==attempt.base && base!==target.base) {
		// An updated PR can merge while its receipt is offline. Accept an
		// intermediate base only on the verified target's forward history.
		// verifyDelivery below also requires it to precede the submitted head.
		try {
			await git.run(git.workspacePath,['merge-base','--is-ancestor',attempt.base,base]);
			await git.run(git.workspacePath,['merge-base','--is-ancestor',base,target.base]);
		} catch { throw collabFailure(409,'认领基线不匹配'); }
	}
	if (!old || old.head!==receipt.head || base!==attempt.base) {
		await runUpstream(git,'fetch',{upstream:target,pull:number,commit:receipt.head,shallow:false},ctx);
		await verifyDelivery(git,{base,commit:receipt.head,writeScopes:task.writeScopes,previous:old?.head});
	}
	if (receipt.merged) {
		if (!isCommit(receipt.mergeCommit) || !await git.integrationContains(receipt.mergeCommit)) {
			throw collabFailure(409,'平台合并结果尚未在目标分支核实，暂不放行后续任务');
		}
	} else if (receipt.state==='open') {
		receipt.behind ||= !await git.run(git.workspacePath,['merge-base','--is-ancestor',target.base,receipt.head]).then(()=>true,()=>false);
	}
	const summary=actor ? String(input.summary||receipt.url).slice(0,8000) : task.summary;
	return center.service.runExclusive(async()=>{
		const latest=center.task(id);
		if (latest.revision!==task.revision || latest.gitAttempt?.id!==attempt.id) throw collabFailure(409,'当前任务已有更新，请刷新');
		if (JSON.stringify(old)!==JSON.stringify(receipt) || latest.summary!==summary) {
			await center.service.ledger.append({
				type:'task/upstream-synced',projectId:center.runtime.id,actor:{kind:'system'},at:Date.now(),
				payload:{taskId:id,attemptId:attempt.id,revision:task.revision+1,native:receipt,summary,base},
			});
		}
		return center.issue(center.task(id));
	});
}
