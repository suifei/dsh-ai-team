import { ids } from '../domain/ids.js';
import { CollaborationCenter, localCollaborationAddresses } from './collaboration.js';
import { CollaborationPeer } from './collaboration-peer.js';
import { bindUpstream, getUpstream, previewPendingUpstream, reserveUpstream, syncUpstreamPR } from './collaboration-upstream.js';
import { checkSharedTree, collabFailure } from './collaboration-git.js';
import { previewCenter, selectBaseline } from './collaboration-baseline.js';
import { moveCard, handoffCards } from './collaboration-handoff.js';
import { HUMAN_ID } from './project-runtime.js';
import { modelText } from './next-input.js';

// The model may summarize the user's words. Only explicit user input can set
// path restrictions, permissions, assignments and the actual acceptance gate.
export async function describeIssue(text, model, diag) {
	const body = text.trim();
	const fallback = { title:body.split('\n')[0].slice(0,200), body, assisted:false };
	if (!body || !model) return fallback;
	try {
		const { llm, selection } = model();
		if (!llm?.stream || !selection?.model || !selection.provider) return fallback;
		const signal = AbortSignal.timeout(12_000);
		const output = await modelText(llm, {
			provider:selection.provider, model:selection.model, signal, maxTokens:320, messages:[
				{role:'system',content:[{type:'text',text:'为协作看板整理用户原话。只输出 JSON {"title":"简短的动作和目标","verify":"一句具体的验收建议"}。沿用原语言，只用原文事实和数值，不添加需求、路径、命令或权限。'}]},
				{role:'user',content:[{type:'text',text:body.slice(0,4000)}]},
			],
		}, 0, 'collaboration');
		const { title, verify } = JSON.parse(output.replace(/^```(?:json)?\s*|\s*```$/g,''));
		if (typeof title === 'string' && title.trim() && title.length <= 80 && !/[\r\n]/.test(title) &&
			typeof verify === 'string' && verify.trim() && verify.length <= 300) {
			const heading = /[\u4e00-\u9fff]/.test(body) ? 'AI 验收建议' : 'AI verification tip';
			return {title:title.trim(), body:body+'\n\n'+heading+' · '+verify.trim(), assisted:true};
		}
	} catch (error) {
		diag?.append({ev:'collaboration.issue.model.fail',code:error.code || error.name});
	}
	return fallback;
}

export function collaborationRoutes({ current, runtimeFor, active, activateProject, issueModel, diag, canRunRemoteTeam }) {
	const centers = new Map();
	let peer;
	let closing = false;
	let syncing = false;
	let tail = Promise.resolve();
	const centerFor = runtime => {
		if (closing || runtime?.service.state.projects[runtime.id]?.status === 'archived') {
			throw collabFailure(410, '协作中心已关闭');
		}
		if (!runtime?.collaboration) throw collabFailure(409, '请打开一个协作项目');
		let center = centers.get(runtime.id);
		if (!center) {
			center = new CollaborationCenter(runtime, diag);
			centers.set(runtime.id, center);
		}
		return center;
	};
	const localPeer = () => peer ??= new CollaborationPeer({
		dataDir:active().dataDir, runtime:runtimeFor, activateProject, diag, canRunRemoteTeam,
	});

	async function perform({ action, projectId, ...input }) {
		const runtime = projectId ? runtimeFor(projectId) : current();
		if (action?.startsWith('peer.')) {
			if (!runtime) throw collabFailure(404, '当前协作项目不存在');
			if (action === 'peer.inherit' || action === 'peer.syncPending') throw collabFailure(404, '协作操作不存在');
			return localPeer().run(action.slice(5), { ...input, binding:runtime.id });
		}
		if (action === 'info') {
			const center = runtime?.collaboration ? centerFor(runtime) : null;
			return { projectId:runtime?.id, workspace:runtime?.service.state.projects[runtime.id]?.workspacePath || '',
				addresses:localCollaborationAddresses(), hosted:Boolean(center), center:center?.info(), head:await center?.refreshHead(),
				local: center ? handoffCards(center,active().runtimes.values()) : [],
				...(center?.snapshot() ?? {issues:[], people:[]}) };
		}
		if (action === 'preview' || action === 'create-center') {
			if (runtime?.participant) throw collabFailure(409,'请从本机项目发起协作');
			const workspacePath = runtime?.service.state.projects[runtime.id]?.workspacePath;
			if (!workspacePath) throw collabFailure(409,'请先选择项目工作目录');
			const existing = [...active().runtimes.values()].find(item => item.collaboration
				&& item.service.state.projects[item.id]?.status !== 'archived'
				&& item.service.state.projects[item.id]?.workspacePath === workspacePath);
			const pending=existing && getUpstream(centerFor(existing))?.pending;
			if (action==='preview') {
				if (pending) return previewPendingUpstream(centerFor(existing));
				if (existing) return {existing:existing.id,head:await centerFor(existing).refreshHead()};
				return previewCenter(runtime,input.mode);
			}
			if (input.selection && (input.selection.existing ?? null)!==(existing?.id ?? null))
				throw collabFailure(409,'协作项目已变化，请重新预览');
			if (pending && (!input.selection?.retry || !input.selection.remote)) throw collabFailure(409,'请重新核对上游后启用中枢');
			const choice=pending ? {base:input.selection.remote.base,remote:input.selection.remote}
				:existing ? null : await selectBaseline(runtime,input.selection);
			if (choice && !choice.remote) await checkSharedTree(runtime.service.gitWorkspaceFor(runtime.id),choice.base);
			const local = runtime.service.state.projects[runtime.id];
			const host = existing ?? await activateProject(ids.project(), {
				name:String(input.name || `${local.name} · 协作`).slice(0,80), goal:local.goal, workspacePath,
				collaboration:true, pmoAuto:false,
				beforeRegister:next=>choice?.remote
					? reserveUpstream({db:next.ledger.writer.database},choice.remote)
					: CollaborationCenter.enableWorkspace(next.ledger.writer.database),
			});
			const center = centerFor(host);
			if (!existing && !choice?.remote) center.enableWorkspace();
			if (choice?.remote && !getUpstream(center)) reserveUpstream(center,choice.remote);
			if (!existing) await center.dispatch('project.git.update', { integrationCheck:local.integrationCheck || 'git diff --cached --check' });
			if (choice) {
				if (!pending) await host.service.gitWorkspaceFor(host.id).ensureIntegration(choice.base);
				if (choice.remote) await center.exclusive(()=>bindUpstream(center,{...choice.remote,confirmed:true}));
				diag?.append({ev:'collaboration.baseline',projectId:host.id,head:choice.base,remote:!!choice.remote});
			}
			await center.start(input.host, input.port);
			if (host.id !== runtime.id) await localPeer().run('inherit', { from:runtime.id, binding:host.id });
			return { projectId:host.id, center:center.info(), ...center.snapshot() };
		}
		const center = centerFor(runtime);
		switch (action) {
			case 'upgrade-workspace': return center.exclusive(async()=>{
				if (input.confirmed!==true) throw collabFailure(409,'请确认切换至远程工作区，旧版将无法下载基线');
				if (center.workspaceMode!=='remote') {
					const head=await center.refreshHead();
					if (!head) throw collabFailure(409,'请先核对共享版本');
					await checkSharedTree(runtime.service.gitWorkspaceFor(runtime.id),head);
					center.enableWorkspace();
					diag?.append({ev:'collaboration.workspace.upgraded',projectId:runtime.id,head});
				}
				return center.info();
			});
			case 'handoff': case 'recall': case 'recover': {
				const result=await center.exclusive(()=>moveCard(center,runtimeFor(input.sourceId),action,input));
				diag?.append({ev:'collaboration.'+action,projectId:input.sourceId,taskId:input.taskId,center:runtime.id});
				return result;
			}
			case 'start': return center.start(input.host, input.port);
			case 'stop': await center.stopLan(); return center.info();
			case 'public.tool': return center.publicTool();
			case 'public.install': return center.installPublic(input);
			case 'public.start': return center.startPublic(input.provisionProxy);
			case 'public.stop': await center.stopPublic(); return center.info();
			case 'invite': return center.invite();
			case 'approve': return center.approve(input);
			case 'revoke': return center.revoke(input.id);
			case 'issue': return center.exclusive(() => center.create(input, { kind:'human', memberId:HUMAN_ID }));
			case 'return': return center.exclusive(() => center.returnIssue(input.taskId));
			case 'comment': return center.exclusive(() => center.dispatch('thread.post', { taskId:input.taskId, body:input.body }));
			case 'compare': return center.compare(input.taskId, input.commit, input.file);
			case 'native.refresh': return center.exclusive(() => syncUpstreamPR(center, input.taskId));
			case 'review': return center.exclusive(() => center.review(input.taskId, input, { kind:'human', memberId:HUMAN_ID }));
			case 'merge': return center.exclusive(() => center.merge(input.taskId, input, {wait:false}));
			case 'reopen': return center.exclusive(() => center.reopen(input.taskId, input));
			case 'release': return center.exclusive(() => center.release(input));
			default: throw collabFailure(404, '协作操作不存在');
		}
	}

	return {
		run(input) {
			if (closing) return Promise.reject(collabFailure(410,'协作中心已关闭'));
			// The peer owns its own queue. Long downloads must not delay revocation or stop.
			if (input.action?.startsWith('peer.') && input.action!=='peer.issue' ||
				['revoke','stop','public.stop','public.tool','public.install'].includes(input.action)) return perform(input);
			if (input.action==='peer.issue' || input.action==='issue' && typeof input.description==='string') {
				const runtime = input.projectId ? runtimeFor(input.projectId) : current();
				const remote = input.action==='peer.issue';
				if (remote && (!runtime || !input.centerId)) throw collabFailure(409, '请先确认目标枢纽');
				if (remote && (typeof input.description!=='string' || !input.description.trim() || input.description.length>6000)) {
					throw collabFailure(400, '请填写问题描述，最多 6000 字');
				}
				const center = remote ? null : centerFor(runtime);
				const model = input.assist === true && issueModel ? () => issueModel(runtime.id) : null;
				return describeIssue(input.description,model,diag).then(async ({assisted,...draft}) => {
					if (closing) throw collabFailure(410, '协作中心已关闭');
					if (remote) {
						const issue = await localPeer().run('issue', { ...draft, type:input.type, parentId:input.parentId, scope:input.scope,
							binding:runtime.id, centerId:input.centerId });
						return {...issue,assisted};
					}
					if (centerFor(runtime) !== center) throw collabFailure(410, '协作中心已关闭');
					const issue = await center.exclusive(() => center.create({...draft, type:input.type, parentId:input.parentId, scope:input.scope},
						{kind:'human',memberId:HUMAN_ID}));
					return {...issue,assisted};
				});
			}
			const result = tail.then(() => {
				if (closing) throw collabFailure(410, '协作中心已关闭');
				return perform(input);
			});
			tail = result.catch(() => {});
			return result;
		},
		async syncPeers() {
			if (closing || syncing || !active()?.dataDir) return;
			syncing = true;
			try { await localPeer().run('syncPending'); }
			finally { syncing = false; }
		},
		async workspaceFromTeam(projectId,action,input) {
			const connection=localPeer();
			const job=(await connection.load()).jobs[projectId];
			if (closing || !job || job.retired || job.workspaceMode!=='remote') throw collabFailure(409,'天网工作区未绑定或已退出');
			return connection.run(action,{binding:projectId,taskId:job.taskId,centerId:job.centerId,localProjectId:projectId,input});
		},
		async submitFromTeam(projectId, summary, head) {
			const connection = localPeer();
			const state = await connection.load();
			const job = state.jobs[projectId];
			if (!job || job.retired) throw collabFailure(409, '当前项目没有已认领的异地问题');
			return connection.run('submit', { taskId:job.taskId, centerId:job.centerId, localProjectId:projectId, summary, head, binding:projectId });
		},
		async closeProject(id) {
			const center = centers.get(id);
			if (!center) return;
			centers.delete(id);
			await center.stop();
		},
		async close() {
			closing = true;
			peer?.transfer?.controller.abort();
			for (const center of centers.values()) center.publicStartup?.abort();
			await tail;
			await peer?.serial;
			await Promise.allSettled([...centers.values()].map(center => center.stop()));
			centers.clear();
		},
	};
}
