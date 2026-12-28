import { createHash, randomBytes, verify } from 'node:crypto';
import { mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isIP } from 'node:net';
import { hostname } from 'node:os';
import { GitWorkspaceManager } from './git-workspace.js';
import { runUpstream } from './collaboration-remote.js';
import { discardBaseline, fetchBaseline, uploadDelivery } from './collaboration-transfer.js';
import { checkSharedTree, collabFailure, isCommit, TRANSFER_CHUNK, verifyDelivery } from './collaboration-git.js';
import { isBoardIdle } from '../ledger/fold.js';
import { fetchPublicAddress, fingerprint, identityMessage, isPublicAddress, publicTransport } from './collaboration-public.js';
import { HUMAN_ID } from './project-runtime.js';

function endpoint(address, legacy = false) {
	const url = URL.parse(String(address ?? '').trim());
	const lan = url?.protocol === 'http:' && isIP(url.hostname) === 4
		&& /^(?:127\.|10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.|169\.254\.)/.test(url.hostname);
	if (!url || !lan && !isPublicAddress(url) || url.username || url.password || url.pathname !== '/' || url.search || url.hash && !legacy) {
		throw collabFailure(400, '请输入局域网 HTTP 地址或 Cloudflare 的 trycloudflare.com HTTPS 地址');
	}
	return url;
}

async function request(address, route, { credential, method, body, binary = false, send, timeout = 60_000, signal } = {}) {
	const options = {
		method,
		body: Buffer.isBuffer(body) || body === undefined ? body : JSON.stringify(body),
		headers: {
			...(credential ? { authorization:`Bearer ${credential}` } : {}),
			...(body !== undefined ? { 'content-type':Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' } : {}),
		},
		redirect: 'error',
		signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : AbortSignal.timeout(timeout),
	};
	let response;
	const target = new URL(route, address);
	try { response = await (send ? send(route, options) : (isPublicAddress(target) ? fetchPublicAddress : fetch)(target, options)); }
	catch (cause) { throw Object.assign(collabFailure(503, '未能连接协作中心，请检查网络或向发起人获取新地址'), { cause }); }
	if (!response.ok) {
		const result = await response.json().catch(() => null);
		const error = collabFailure(response.status, result?.error?.message ?? `协作中心返回 ${response.status}，请确认地址仍然有效`);
		if (result?.error?.code) error.code=result.error.code;
		if (response.status===409 && Array.isArray(result?.error?.conflicts)) error.conflicts=result.error.conflicts;
		// Only an authenticated inner response can revoke a device. A relay or
		// identity endpoint returning 401 is a connectivity failure.
		if (send && response.status === 401) error.deviceReason = result?.error?.code === 'DEVICE_EXPIRED' ? 'expired' : 'revoked';
		throw error;
	}
	if (!binary) return response.json();
	const chunks = [];
	let size = 0;
	for await (const chunk of response.body) {
		size += chunk.byteLength;
		if (size > TRANSFER_CHUNK) throw collabFailure(413, '基线分块异常，请重新同步');
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

async function identify(address, timeout = 6000) {
	const nonce = randomBytes(32).toString('hex');
	const identity = await request(address, `/v1/identity?nonce=${nonce}`, { timeout });
	const config = identity?.ohttp;
	const encrypted = typeof config === 'string' && /^[a-zA-Z0-9_-]{1,150}$/.test(config);
	if (!/^prj_[A-Za-z0-9_]+$/.test(identity?.id) || !encrypted) {
		throw collabFailure(409, '无法验证协作中心身份或加密能力，请更新协作双方的文渊阁');
	}
	const valid = () => verify(null, Buffer.from(identityMessage(identity.id, nonce, encrypted ? config : null)),
		identity.key, Buffer.from(identity.proof, 'base64'));
	let trusted = false;
	try { trusted = valid(); } catch { /* malformed identity */ }
	if (!trusted) throw collabFailure(409, '无法验证协作中心身份');
	return identity;
}

function remoteCall(center, identity) {
	const send = publicTransport(center.address, identity.ohttp);
	return (path, options) => request(center.address, path, { ...options, credential:center.credential, send });
}

export function deliveryReady(runtime) {
	const local = runtime?.service.state;
	const git = runtime?.service.gitWorkspaceFor(runtime.id);
	if (!git || !isBoardIdle(local)) throw collabFailure(409,'请先等本机团队完成验收和合入');
	const completed = Object.values(local.tasks).filter(t => !t.tombstone && t.status === 'done' && t.gitAttempt?.state === 'integrated');
	return {git, local, completed};
}

export class CollaborationPeer {
	constructor({ dataDir, runtime, activateProject, diag, canRunRemoteTeam }) {
		this.dataDir = dataDir;
		this.file = join(dataDir, 'collaboration-peer.json');
		this.runtime = runtime;
		this.activateProject = activateProject;
		this.canRunRemoteTeam=canRunRemoteTeam;
		this.diag = diag;
		this.serial = Promise.resolve();
	}

	run(action, input={}) {
		if (action==='progress' || action==='cancel') {
			const job=this.transfer;
			if (!job || job.binding!==input.binding || job.centerId!==input.centerId) return Promise.resolve({phase:'idle'});
			if (action==='cancel' && job.cancellable) job.controller.abort();
			return Promise.resolve({...job.stats,cancellable:job.cancellable});
		}
		const execute = async () => {
			if (!['initialize','reset','claim','propose','submit','sync','nativeSubmit','nativeSync'].includes(action)) return this.perform(action,input);
			const controller=new AbortController();
			const job=this.transfer={controller,signal:controller.signal,binding:input.binding,centerId:input.centerId,
				cancellable:['initialize','reset','claim','propose'].includes(action),stats:{phase:'starting'},
				progress:update=>{job.stats={...job.stats,...update};}};
			try { return await this.perform(action,input); }
			catch (error) {
				this.diag?.append({ev:'collaboration.workspace.fail',action,projectId:input.binding,code:error.code || error.status});
				if (controller.signal.aborted) throw collabFailure(409,'已停止准备，重新点击可续传');
				throw error;
			} finally { this.transfer=null; }
		};
		const operation = this.serial.then(async () => {
			try { return await execute(); }
			finally {
				// A 401 may arrive while fetchBaseline holds the cache lock.
				// Wait until the operation has unwound before taking it again.
				for (const {id,center} of this.cleanup ?? []) {
					const generations = new Set(['',center.workspace?.generation,center.previous?.generation,center.pendingReset]);
					for (const key of generations) await discardBaseline(this.dataDir,id,{credential:center.credential},key,this.diag);
				}
				this.cleanup = null;
			}
		});
		this.serial = operation.catch(() => {});
		return operation;
	}

	async load() {
		try { return JSON.parse(await readFile(this.file, 'utf8')); }
		catch (error) { if (error.code === 'ENOENT') return { centers:{}, jobs:{} }; throw error; }
	}

	async save(state) {
		await writeFile(`${this.file}.tmp`, JSON.stringify(state), { mode:0o600 });
		await rename(`${this.file}.tmp`, this.file);
	}

	connection(state, id) {
		const center = state.centers[id];
		if (!center) return {connected:false};
		if (center.reason) return {connected:false, centerId:id, reason:center.reason, pendingLeave:!!state.departures?.[id]};
		return {connected:true, centerId:id, address:center.address, id:center.deviceId,
			name:center.name, approved:Boolean(center.memberId)};
	}

	async isolate(state, centerId) {
		const center = state.centers[centerId];
		const previous = center.projectId && this.runtime(center.projectId);
		const projectId = previous?.participant && previous.service.state.projects[previous.id]?.status !== 'archived'
			? previous.id : 'prj_sky_' + randomBytes(12).toString('hex');
		const workspacePath = join(this.dataDir,'collaboration-workspaces',projectId);
		await mkdir(workspacePath,{recursive:true});
		await this.activateProject(projectId,{name:'天网 · '+(center.name || centerId.slice(-8)).slice(0,70),
			goal:'在天网查看问题，领取后由独立的本机团队执行',workspacePath,pmoAuto:false});
		center.projectId = projectId;
		for (const [id, target] of Object.entries(state.byProject ?? {})) {
			if (target === centerId && !this.runtime(id)?.collaboration) delete state.byProject[id];
		}
		if (state.selected === centerId) delete state.selected;
		(state.byProject ??= {})[projectId] = centerId;
		await this.save(state);
		this.diag?.append({ev:'collaboration.peer.isolate',projectId,centerId});
		return projectId;
	}

	async detach(state, id, reason) {
		const center = state.centers[id];
		if (!center?.credential) return;
		const {key,address,credential,projectId} = center;
		// Commit the disconnection and the notification together. No active
		// subscription or job may use a credential awaiting disposal.
		if (reason === 'left') (state.departures ??= {})[id] = {key,address,credential};
		state.centers[id] = {key,projectId,reason,suspended:true};
		const paused = [];
		for (const [localId,job] of Object.entries(state.jobs)) {
			if (job.centerId !== id || job.retired) continue;
			if (reason === 'left' && job.pendingNative) (state.departures[id].receipts ??= []).push(localId);
			if (!job.settled && localId.startsWith('prj_peer_')) paused.push(localId);
			Object.assign(job,{retired:true,settled:true,syncError:null});
		}
		await this.save(state);
		(this.cleanup ??= []).push({id,center});
		this.diag?.append({ev:'collaboration.peer.detached',centerId:id,reason,jobs:paused.length});
		// Stop scheduling only the teams created by these claims. The caller's
		// ordinary project, checked-out files and committed history stay intact.
		for (const localId of paused) {
			const service = this.runtime?.(localId)?.service;
			const project = service?.state.projects?.[localId];
			if (!project || project.status === 'archived' || project.runState === 'stopped') continue;
			try {
				await service.dispatch({type:'project.runState',projectId:localId,actor:{kind:'human',memberId:HUMAN_ID},
					payload:{runState:'stopped',reason:'天网设备已退出协作'}});
			} catch (error) {
				this.diag?.append({ev:'collaboration.peer.pause.fail',projectId:localId,code:error.code});
			}
		}
	}

	async notifyDeparture(state, id, address) {
		const item = state.departures?.[id];
		if (!item) return;
		const target = address ? {...item,address:endpoint(address).origin} : item;
		try {
			const identity = await this.checkIdentity(target,id,2200);
			item.address = target.address;
			const call = remoteCall(target,identity);
			// A push to a shared upstream can have succeeded just before a
			// disconnect. Deliver only its existing receipt, never push again.
			for (const localId of item.receipts ?? []) {
				const job = state.jobs[localId];
				if (!job?.pendingNative) continue;
				const route = '/v1/issues/'+job.taskId;
				const current = await call(route,{timeout:3000});
				if (current.attemptId !== job.attemptId) continue;
				// An earlier revision of this PR may already have a receipt.
				if (current.native?.head !== job.pendingNative.commit || current.native.number !== job.pendingNative.number) {
					await this.postReceipt(state,job,localId,route,call);
				}
			}
			const result = await call('/v1/leave',{method:'POST',timeout:3000});
			if (result?.left !== true) throw collabFailure(502,'未收到退出回执');
		} catch (error) {
			// Lost acknowledgement or an independent revocation is also final.
			if (!error.deviceReason) {
				item.delay = Math.min(3600000, (item.delay || 15000)*2);
				item.next = Date.now()+item.delay;
				await this.save(state);
				this.diag?.append({ev:'collaboration.peer.leave.pending',centerId:id,code:error.status});
				if (address) throw error;
				return;
			}
		}
		delete state.departures[id];
		await this.save(state);
		this.diag?.append({ev:'collaboration.peer.leave.confirmed',centerId:id});
	}

	authorizedCall(state, id, identity, center = state.centers[id]) {
		const send = remoteCall(center,identity);
		return async (path,options) => {
			try { return await send(path,options); }
			catch (error) {
				if (error.deviceReason) await this.detach(state,id,error.deviceReason);
				throw error;
			}
		};
	}

	async perform(action, input = {}) {
		const state = await this.load();
		if (action === 'syncPending') return this.syncPending(state);
		const { binding } = input;
		// A job can be submitted only to its original hub. Browsing another hub
		// must never retarget that job, or change the destination of other projects.
		const bound = id => {
			const job = state.jobs[id];
			return state.byProject?.[id] ?? (job?.retired && !state.centers[job.centerId]?.reason ? undefined : job?.centerId);
		};
		const ordinary = binding && !this.runtime?.(binding)?.collaboration && !this.runtime?.(binding)?.participant && !state.jobs[binding];
		if (action === 'inherit') {
			const id = bound(input.from);
			if (id && !bound(binding) && !state.centers[id]?.reason && this.runtime?.(input.from)?.collaboration) {
				(state.byProject ??= {})[binding] = id;
				await this.save(state);
			}
			return;
		}
		// Old profiles stored a device-wide destination. Browsing a new project
		// must never silently connect it to that hub.
		const legacy = binding && !bound(binding) && state.selected && !Object.values(state.byProject ?? {}).includes(state.selected)
			? state.centers[state.selected] : null;
		if (action === 'connection' && legacy && !legacy.reason) {
			return { connected:false, saved:{centerId:state.selected, address:legacy.address} };
		}
		if (action === 'join') {
			const url = endpoint(input.address ?? input.invite, !input.address);
			const supplied = String(input.code ?? new URLSearchParams(url.hash.slice(1)).get('invite') ?? '').trim();
			const [code, keyFingerprint] = supplied.split('.');
			if (!/^[a-f0-9]{12}$/.test(code)) throw collabFailure(400, '请输入发起人提供的邀请码');
			const identity = await identify(url.origin);
			const existing = state.centers[identity.id];
			if (existing && existing.key !== identity.key) throw collabFailure(409, '中心身份发生变化，原授权未发送');
			if ((keyFingerprint || identity.ohttp && !existing?.credential) && keyFingerprint !== fingerprint(identity.key)) {
				throw collabFailure(409, '邀请码与此中心的身份不符，未发送邀请码');
			}
			// A changed tunnel URL may be the first opportunity to deliver an
			// offline departure. Never replace a still outstanding credential.
			await this.notifyDeparture(state,identity.id,url.origin);
			let credential = existing?.credential;
			if (credential) {
				try { await this.authorizedCall(state,identity.id,identity,{address:url.origin,credential})('/v1/device'); }
				catch (error) { if (error.deviceReason) credential = undefined; else throw error; }
			}
			const center = { ...(credential ? existing : {projectId:existing?.projectId}), address:url.origin, key:identity.key, credential:credential ?? randomBytes(32).toString('hex') };
			if (!credential) {
				const device = await remoteCall(center, identity)('/v1/join', {
					method:'POST', body:{ code, name:String(input.name || hostname()).slice(0,80), credential:center.credential },
				});
				center.deviceId = device.id;
				center.name = device.projectName;
				for (const [id,target] of Object.entries(state.byProject ?? {})) {
					if (target === identity.id) delete state.byProject[id];
				}
				if (state.selected === identity.id) delete state.selected;
				// A fresh grant is a separate device, even when the user rejoins
				// from the same computer. Retain the old checkouts for recovery.
				for (const job of Object.values(state.jobs)) {
					if (job.centerId === identity.id) Object.assign(job,{retired:true,settled:true});
				}
			}
			state.centers[identity.id] = center;
			const separate = binding && !this.runtime?.(binding)?.collaboration;
			if (!binding) state.selected = identity.id;
			else if (!separate) (state.byProject ??= {})[binding] = identity.id;
			await this.save(state);
			let projectId;
			if (separate) {
				try { projectId = await this.isolate(state,identity.id); }
				catch (error) {
					if (!credential) await this.detach(state,identity.id,'left');
					throw error;
				}
			}
			// The target page will refresh its own board. An outage after a
			// successful join must not make the invitation look unused.
			if (projectId) return {...this.connection(state,identity.id),projectId};
			return this.status(state,center,identity,identity.id);
		}
		const restore = legacy && ['address','isolate','leave'].includes(action) && input.centerId === state.selected;
		const centerId = restore ? state.selected : binding ? bound(binding) : input.centerId ?? state.selected;
		if (input.centerId && input.centerId !== centerId) throw collabFailure(409, '目标枢纽已改变，请刷新后重试');
		const center = state.centers[centerId];
		if (action === 'leave') {
			if (!center || !centerId || binding && !input.centerId || input.deviceId && center.deviceId && input.deviceId !== center.deviceId)
				throw collabFailure(409,'设备授权已改变，请刷新后重试');
			if (input.address && !center.reason) throw collabFailure(409,'请先确认退出当前授权');
			if (restore) {
				// Keep the offline receipt accessible from the page that retired
				// a legacy device-wide grant, never from an unrelated project.
				(state.byProject ??= {})[binding] = centerId;
				delete state.selected;
			}
			await this.detach(state,centerId,'left');
			await this.notifyDeparture(state,centerId,input.address);
			return this.connection(state,centerId);
		}
		const inspect = ['connection','status','list'].includes(action);
		if (!center?.credential) {
			if (inspect) return this.connection(state,centerId);
			throw collabFailure(409,'请先加入一个协作中心');
		}
		if (action === 'isolate') {
			if (!binding || !input.centerId) throw collabFailure(409,'请确认原授权');
			return {projectId:await this.isolate(state,centerId)};
		}
		if (ordinary) {
			// Old ordinary projects may still have a binding from before
			// isolated workspaces. Check the grant without fetching issues.
			if (action === 'connection') {
				try {
					const call = this.authorizedCall(state,centerId,await this.checkIdentity(center,centerId,2200));
					const device = await call('/v1/device',{timeout:3000});
					if (center.deviceId !== device.id || center.name !== device.projectName || center.memberId !== device.memberId) {
						Object.assign(center,{name:device.projectName,memberId:device.memberId,deviceId:device.id});
						await this.save(state);
					}
				} catch (error) {
					if (error.deviceReason) return this.connection(state,centerId);
					if (!error.status) throw error;
					// An offline legacy grant can still be moved or withdrawn.
				}
			}
			if (inspect) return {...this.connection(state,centerId),connected:false,migrate:true};
			throw collabFailure(409,'请先转到独立的天网工作区');
		}
		if (action === 'connection') return this.connection(state,centerId);
		if (action === 'status' || action === 'list') return this.status(state,center,undefined,centerId);
		if (action === 'address') {
			const address = endpoint(input.address).origin;
			const updated = { ...center, address };
			const identity = await this.checkIdentity(updated, centerId);
			const status = await this.status(state, updated, identity, centerId);
			if (!status.connected) return status;
			state.centers[centerId] = updated;
			if (restore) (state.byProject ??= {})[binding] = centerId;
			await this.save(state);
			return status;
		}
		const call = this.authorizedCall(state,centerId,await this.checkIdentity(center,centerId));
		if (action==='undo') {
			if (!center.workspace) throw collabFailure(409,'当前没有可撤销的准备操作');
			const previous = center.workspace.generation;
			center.workspace=center.previous ?? null;
			delete center.previous;
			await this.save(state);
			await discardBaseline(this.dataDir,centerId,center,previous,this.diag);
			return {workspace:center.workspace};
		}
		if (['initialize','reset','propose'].includes(action)) {
			const {head,remote,workspaceMode}=await call('/v1/issues');
			if (remote) throw collabFailure(409,'请先在上游确认仓库权限并从具体任务开工');
			if (workspaceMode==='remote') {
				if (action!=='propose') throw collabFailure(409,'文件保留在中枢，直接领取任务即可');
			} else await this.warm(state,centerId,call,head,action==='reset');
			if (action!=='propose') return {workspace:center.workspace};
		}
		if (action === 'issue') {
			const { title, body, scope, parentId, type } = input;
			const task = await call('/v1/issues', { method:'POST', body:{ title, body, scope, parentId, type } });
			this.diag?.append({ ev:'collaboration.peer.issue', projectId:binding, taskId:task.id });
			return task;
		}
		if (action === 'propose') {
			const task = await call('/v1/pulls', { method:'POST', body:{ title:input.title, body:input.body } });
			return this.prepareClaim(state, task, centerId, call);
		}
		const id = String(input.taskId ?? '');
		if (!/^tsk_[A-Za-z0-9]+$/.test(id)) throw collabFailure(400, '问题编号无效');
		const route = `/v1/issues/${id}`;
		if (action==='read' || action==='write') {
			const job=state.jobs[input.localProjectId];
			if (!job || job.retired || job.workspaceMode!=='remote' || job.centerId!==centerId ||
				job.taskId!==id || binding && state.jobs[binding] && input.localProjectId!==binding) {
				throw collabFailure(403,'请从当前认领的远程工作区访问');
			}
			const body={...input.input,taskId:id,attemptId:job.attemptId};
			const invoke=()=>call('/v1/workspace/'+action,{method:'POST',body});
			let result;
			try { result=await invoke(); }
			catch(error) {
				if (![429,503].includes(error.status) || action==='write' && !body.operationId) throw error;
				// Same logical request, fresh encrypted transport nonce. The hub
				// returns the original receipt if the response alone was lost.
				await new Promise(done=>setTimeout(done,350+Math.random()*250));
				result=await invoke();
			}
			this.diag?.append({ev:'collaboration.peer.'+action,taskId:id,op:body.op,head:result.head});
			return result;
		}
		if (['claim','team','submit','sync','nativeInspect','nativeSync','nativeSubmit','nativeReceipt'].includes(action)) {
			const current = await call(route);
			const [projectId, job] = Object.entries(state.jobs).find(([id, row]) =>
				!row.retired && row.centerId === centerId && row.taskId === current.id && row.attemptId === current.attemptId
				&& (!input.localProjectId || input.localProjectId === id)) ?? [];
			if (job && (!current.assigneeId || current.assigneeId !== await this.memberId(state,center,call))) {
				throw collabFailure(403,'当前授权与领取任务的设备不符，请重新领取');
			}
			if (action.startsWith('native') || action==='claim' && current.remote) {
				return this.nativeAction({state,action,input,current,projectId,job,centerId,call,route});
			}
			if (action === 'claim') {
				if (current.workspaceMode==='remote' && current.type==='report' && !this.canRunRemoteTeam?.()) {
					throw collabFailure(409,'此宿主无法限制调研团队的工具，请更新 DSH');
				}
				if (current.workspaceMode!=='remote' && current.status==='pending' && current.type!=='report') await this.warm(state,centerId,call,current.upstream);
				this.transfer.cancellable=false;
				const task = await call(`${route}/claim`, { method:'POST', body:{base:this.transfer?.base} });
				return this.prepareClaim(state, task, centerId, call);
			}
			if (!job) throw collabFailure(409, '本机团队还没有认领当前轮任务');
			if (job.workspaceMode==='remote' && current.type!=='report') {
				if (current.workspaceMode!=='remote' || current.remote) throw collabFailure(409,'中枢工作区模式已变化，请先检查授权');
				if (action==='team') {
					if (current.status!=='in_progress' || !this.canRunRemoteTeam?.()) throw collabFailure(409,'无法启动受限团队，请直接打开远程文件');
					const workspacePath=join(this.dataDir,'collaboration-workspaces',projectId);
					await mkdir(workspacePath,{recursive:true});
					const runtime=await this.activateProject(projectId,{name:(`#${current.number} `+current.title).slice(0,80),
						goal:current.title,workspacePath,pmoAuto:true});
					await this.sendToTeam(state,projectId,current,runtime);
					return {projectId,issue:current};
				}
				if (action==='sync' && !current.needsUpdate) return {projectId,issue:current};
				if (action==='sync' && !current.pr) throw collabFailure(409,'草稿尚未提交，提交时将自动比较上游');
				const head=input.head ?? (action==='sync' && current.status==='pending_acceptance' ? current.pr?.draftHead : undefined);
				if (!isCommit(head)) throw collabFailure(409,'请先查看本次草稿版本');
				try {
					const issue=await call(route+'/submit',{method:'POST',body:{attemptId:job.attemptId,revision:current.revision,
						head,summary:input.summary || current.summary || current.title,verification:input.verification,
						resolveBase:input.resolveBase,resolutions:input.resolutions}});
					Object.assign(job,{lastSubmitted:issue.pr.commit,conflicts:null,conflictBase:null,syncError:null});
					await this.save(state);
					return {projectId,issue};
				} catch(error) {
					if (error.conflicts) {
						Object.assign(job,{conflicts:error.conflicts,conflictBase:current.upstream,syncError:error.message});
						await this.save(state);
					}
					throw error;
				}
			}
			if (action==='team') throw collabFailure(409,'此任务未使用远程草稿');
			const issue = await this.deliver({state, projectId, job, current, call, summary:input.summary, sync:action==='sync'});
			return { projectId, issue };
		}
		if (action === 'review') {
			const {commit, attemptId, revision, decision, note, checks} = input;
			return call(`${route}/review`, { method:'POST', body:{commit, attemptId, revision, decision, note, checks} });
		}
		if (action === 'compare') {
			const params = new URLSearchParams({commit:input.commit});
			if (input.file != null) params.set('file',input.file);
			return call(`${route}/compare?${params}`);
		}
		if (action === 'comments') return call(`${route}/comments`);
		if (action === 'comment') return call(`${route}/comments`, { method:'POST', body:{ body:input.body } });
		if (action === 'return') return call(`${route}/return`, { method:'POST' });
		throw collabFailure(404, '协作操作不存在');
	}

	async warm(state,centerId,call,commit,reset=false) {
		const center=state.centers[centerId], op=this.transfer;
		// A cancelled reset must resume the same download without replacing
		// either the current cache or its undo entry until verification succeeds.
		if (reset && !center.pendingReset) {
			center.pendingReset=randomBytes(12).toString('hex');
			await this.save(state);
		}
		const device=reset ? center.pendingReset : center.workspace?.generation ?? '';
		const credential=center.credential+device;
		await fetchBaseline({dataDir:this.dataDir,centerId,credential,call,commit,signal:op.signal,progress:op.progress});
		op.signal.throwIfAborted();
		if (center.workspace?.head!==commit || reset) {
			const previous=center.previous?.generation;
			center.previous=center.workspace;
			center.workspace={head:commit,generation:device,at:Date.now()};
			if (reset) delete center.pendingReset;
			await this.save(state);
			await discardBaseline(this.dataDir,centerId,center,previous,this.diag);
		}
		op.base=commit;
		op.cancellable=false;
		this.diag?.append({ev:'collaboration.workspace.prepared',centerId,commit,reused:!!op.stats.reused,reset});
	}

	async checkIdentity(center, id, timeout) {
		const actual = await identify(center.address,timeout);
		if (actual.id !== id || actual.key !== center.key) throw collabFailure(409, '新地址并非原任务中心，原授权未发送');
		return actual;
	}

	async memberId(state,center,call) {
		if (center.memberId) return center.memberId;
		const device = await call('/v1/device');
		if (!device.approved || !device.memberId) throw collabFailure(403,'请先取得中心授权');
		center.memberId = device.memberId;
		await this.save(state);
		return center.memberId;
	}

	async nativeAction({state,action,input,current,projectId,job,centerId,call,route}) {
		const upstream=current.remote;
		if (!upstream || !['pending','in_progress','pending_acceptance'].includes(current.status)) {
			throw collabFailure(409,'当前问题没有可用的远端任务分支');
		}
		const runtime=projectId && this.runtime(projectId);
		const git=runtime?.service.gitWorkspaceFor(projectId);
		if (job && (!job.remote || ['repoId','provider','repo','branch'].some(key=>job.remote[key]!==upstream[key]))) {
			throw collabFailure(409,'已认领任务的原仓库或分支已变化，已停止操作');
		}
		if (action==='claim' && job?.revision && runtime) return {projectId,issue:current};
		if (action==='nativeReceipt') {
			if (!job?.pendingNative) throw collabFailure(409,'没有待提交的回执，请刷新');
			return this.postReceipt(state,job,projectId,route,call);
		}
		if (job?.pendingNative) throw collabFailure(409,'原平台已收到变更，请先补交回执，无需再次推送');
		// Inspection needs check-ref-format but no checkout or login via the hub.
		const probe=git || new GitWorkspaceManager({workspacePath:this.dataDir,dataDir:this.dataDir,projectId:input.binding || 'preview'});
		const info=await runUpstream(probe,'inspect',{upstream,source:job?.remote?.source},{diag:this.diag});
		const commit=git && (await git.integrationReady())?.head;
		if (job?.pendingUpdate && git) {
			if (await git.integrationContains(job.pendingUpdate.revised)) job.submissionBase=job.pendingUpdate.upstream;
			delete job.pendingUpdate;
			await this.save(state);
		}
		const localBase=job?.submissionBase ?? job?.base;
		if (action==='nativeInspect') return {...info,commit,localBase};
		if (info.mode==='blocked') throw collabFailure(403,info.reason);
		if (input.confirmed!==true || ['repo','repoId','source','sourceId','branch','base','provider'].some(k=>info[k]!==input[k]) ||
			input.attemptId!==current.attemptId || job && job.remote.sourceId!==info.sourceId) {
			throw collabFailure(409,'目标仓库、基线或认领有变化，请重新确认');
		}
		if (action==='claim') {
			const {base,branch,repoId}=info;
			const task=await call(route+'/claim',{method:'POST',body:{base,branch,repoId}});
			if (task.base!==base || ['repo','repoId','provider','branch'].some(k=>info[k]!==task.remote?.[k])) {
				throw collabFailure(409,'授权目标和认领版本不一致，请退回后重新确认');
			}
			return this.prepareClaim(state,task,centerId,call,info);
		}
		if (!job || !commit || input.commit!==commit) throw collabFailure(409,'请检查本机团队的最新交付');
		const {completed}=deliveryReady(runtime);
		if (action==='nativeSync') {
			if (info.base===localBase) return {updated:false};
			await this.updateDelivery({state,job,current:{...current,upstream:info.base},call,git,head:commit,runtime});
			await this.sendToTeam(state,projectId,current,runtime,`上游已同步至 ${info.base}。请在本机重新验证集成版本，必要时补充修订和独立验收。`);
			return {updated:true};
		}
		if (!completed.length || commit===localBase) throw collabFailure(409,'请先让团队完成本机验收和合入');
		if (localBase!==info.base) throw collabFailure(409,'目标分支有新提交，请先同步上游');
		const {attemptId,id:taskId,title,scope:writeScopes}=current;
		const summary=completed.map(task=>task.title).join('；').slice(0,300);
		const {number,source}=await runUpstream(git,'submit',{...info,upstream,confirmed:true,taskId,attemptId,
			title,writeScopes,summary,commit},{diag:this.diag});
		job.pendingNative={number,source,attemptId,commit,base:localBase,summary};
		await this.save(state);
		return this.postReceipt(state,job,projectId,route,call);
	}

	async postReceipt(state,job,projectId,route,call) {
		let issue;
		try { issue=await call(route+'/native',{method:'POST',body:job.pendingNative}); }
		catch (error) {
			if (error.deviceReason) throw error;
			throw collabFailure(error.status??503,'原平台已收到变更，请刷新后补交回执。'+error.message);
		}
		delete job.pendingNative;
		await this.save(state);
		return {projectId,issue};
	}

	async sendToTeam(state, projectId, task, runtime, feedback = '') {
		const job = state.jobs[projectId];
		if (!feedback && job.revision >= task.revision) return;
		const key = feedback ? '-' + createHash('sha256').update(feedback).digest('hex').slice(0,16) : '';
		const correlationId = `quick-collaboration-${task.id}-${task.revision}${key}`;
		if (job.dispatched === correlationId) return;
		// "Resume" may run before the next background sync. The revision just
		// returned for changes must not immediately be sent back unchanged.
		if (!feedback && task.status==='in_progress' && (task.report || task.pr) && !task.remote) {
			job.feedbackHead = job.lastSubmitted ?? task.pr?.commit;
		}
		const body = [
			`请交给本机团队完成协作中心问题 #${task.number}「${task.title}」，并完成本机独立验收。`,
			task.body,
			feedback || (task.reviewNote ? `上一轮评审退回意见：${task.reviewNote}` : ''),
			task.scope?.length ? `只修改这些文件或目录：${task.scope.join('、')}。` : '',
			...(task.checklist ?? []),
			task.type==='report' ? '纯调研，不修改代码，不创建 Git 提交。最后一项验收任务将直接交给中枢，请将完整报告放入摘要，证据单独列明可核对的出处，不要包含本机路径、凭据、私有会话和无关内容。验收完调用 wenyuan_submit_pr 回交报告。'
				: job.workspaceMode==='remote' ? '远程工作区，禁止访问本机文件。仅用 wenyuan_workspace 工具查阅、保存中枢草稿，先查看文件版本，每次写入携带草稿 head、文件 version。请在各子任务说明中重复该要求。独立核对最终版后调用 wenyuan_submit_pr 并传入已核对的 head。不可代替维护者批准或合入。'
				: task.remote ? '合入后汇报最新集成提交、验证结论和变更说明。请用户在天网点「交付 PR/MR」确认，禁止代为推送、创建或合并变更。'
				: '所有本机任务验收并合入后，请调用 wenyuan_submit_pr 交付到原协作中心。不要自行批准或合并中心的 PR。',
		].filter(Boolean).join('\n');
		await runtime.service.dispatch({type:'stream.post', payload:{body, taskIds:[]}, actor:{kind:'human', memberId:HUMAN_ID},projectId,correlationId});
		Object.assign(job, {revision:task.revision, dispatched:correlationId});
		await this.save(state);
		this.diag?.append({ev:'collaboration.peer.dispatched',projectId,taskId:task.id,revision:task.revision});
	}

	// Reapply just this team's diff to a shallow upstream. Git cannot infer a
	// common ancestor between shallow roots, so use the exact original base.
	async updateDelivery({state, job, current, call, git, head, runtime}) {
		const upstream = current.upstream;
		const base = job.submissionBase ?? job.base;
		if (base === upstream) return head;
		if (!isCommit(upstream) || !isCommit(base)) throw collabFailure(409,'缺少可验证的上游版本');
		const {centerId, taskId} = job;
		if (current.remote) await runUpstream(git,'fetch',{upstream:current.remote,base:upstream},{diag:this.diag,signal:this.transfer?.signal});
		else await fetchBaseline({...this.transfer,git,dataDir:this.dataDir,centerId,
			credential:state.centers[centerId].credential+(state.centers[centerId].workspace?.generation ?? ''),call,commit:upstream,taskId});
		let tree;
		try {
			const result = await git.run(git.workspacePath, ['merge-tree','--write-tree','--merge-base='+base,upstream,head]);
			tree = result.stdout.trim();
		} catch (error) {
			if (error.code !== 1) throw collabFailure(409,'无法在本机自动合并两个基线，请检查 Git 是否支持 merge-tree --merge-base');
			const paths = String(error.stdout ?? '').split('\n').filter(line=>line.startsWith('CONFLICT')).slice(0,6);
			throw collabFailure(409,`上游发生冲突，已保留原交付。请对照 ${upstream} 解决冲突后复验。\n${paths.join('\n')}`);
		}
		if (!isCommit(tree)) throw collabFailure(409,'无法核实更新后的 Git 文件树');
		// Retain only a previously published head for fast-forward. Unpublished
		// commits and obsolete shallow roots must not travel to a new target.
		const published=current.native?.head;
		if (published && (!isCommit(published) || current.native.sourceId!==job.remote?.sourceId ||
			!await git.integrationContains(published))) throw collabFailure(409,'请先核对上次发布的任务分支');
		const revised = head===base ? upstream : (await git.run(git.workspacePath, ['-c','user.name=flynn','-c','user.email=flynn@localhost',
			'-c','commit.gpgsign=false','commit-tree',tree,...(published?['-p',published]:[]),'-p',upstream,
			'-m',`#${current.number} 同步上游并重新交付`])).stdout.trim();
		if (head!==base) await verifyDelivery(git,{base:upstream, commit:revised, writeScopes:current.scope,previous:published});
		const temp = await git.reviewWorktree(upstream);
		try {
			await git.run(temp,['read-tree','--reset','-u',revised]);
			await git.runIntegrationCheck(temp, runtime.service.state.projects[runtime.id].integrationCheck || 'git diff --cached --check');
		} finally { await git.removeWorktree(temp); }
		const path = git.integrationWorktree();
		await runtime.service.runExclusive(async () => {
			if (!isBoardIdle(runtime.service.state) || await git.currentHead(path) !== head ||
				(await git.run(path,['status','--porcelain'])).stdout.trim()) {
				throw collabFailure(409,'本机团队有新工作，已保留原交付，请稍后同步');
			}
			await git.run(path,['update-ref','refs/skynet/before-update/'+head,head]);
			job.pendingUpdate = {upstream, revised};
			await this.save(state);
			await git.run(path,['reset','--keep',revised]);
			job.submissionBase = upstream;
			delete job.pendingUpdate;
			await this.save(state);
		});
		this.diag?.append({ev:'collaboration.peer.updated',projectId:runtime.id,taskId,upstream,head:revised});
		return revised;
	}

	async deliver({state, projectId, job, current, call, summary, sync = false, background = false}) {
		if (job.native || current.remote || current.native) throw collabFailure(409,'请在原仓库中处理变更');
		if (current.status !== 'in_progress' && !current.needsUpdate) return current;
		if (current.pr?.state === 'integration_failed' && current.status !== 'in_progress') return current;
		const runtime = this.runtime(projectId);
		if (current.type==='report') {
			if (job.type!=='report' || !runtime || !isBoardIdle(runtime.service.state)) throw collabFailure(409,'请等待本机团队验收调研报告');
			const final = Object.values(runtime.service.state.tasks).filter(task=>!task.tombstone && task.status==='done')
				.sort((a,b)=>b.updatedAt-a.updatedAt)[0];
			const evidence = final?.evidence?.map(item=>typeof item==='string'?item:item?.kind==='text'?item.value:null)
				.filter(item=>typeof item==='string' && item.trim());
			const key = final && final.id+'/'+final.revision;
			if (current.report && current.revision > job.revision) {
				await this.sendToTeam(state,projectId,current,runtime);
				return current;
			}
			if (!final?.summary?.trim() || !evidence?.length || key === job.feedbackHead ||
				current.report && current.summary === final.summary.trim()) {
				if (sync) return current;
				throw collabFailure(409,'请在最终验收任务中写明报告正文和可核对的文字依据');
			}
			const issue = await call('/v1/issues/'+job.taskId+'/report',{method:'POST',
				body:{attemptId:job.attemptId,revision:current.revision,body:final.summary,evidence}});
			Object.assign(job,{revision:issue.revision,lastSubmitted:key,syncError:null});
			await this.save(state);
			return issue;
		}
		if (job.type==='report') throw collabFailure(409,'任务类型已变，请重新核对交付方式');
		const {git,completed} = deliveryReady(runtime);
		let head = (await git.integrationReady())?.head;
		if (job.pendingUpdate) {
			if (await git.integrationContains(job.pendingUpdate.revised)) job.submissionBase = job.pendingUpdate.upstream;
			delete job.pendingUpdate;
			await this.save(state);
		}
		if (current.status === 'in_progress' && current.revision > job.revision && current.pr) {
			await this.sendToTeam(state, projectId, current, runtime);
			return current;
		}
		if (!completed.length || !head || head === job.base || head === job.feedbackHead) {
			if (sync) return current;
			throw collabFailure(409,'请先让本机团队完成本轮修订、验收和交付');
		}
		const key = [current.revision,current.upstream,head].join('/');
		if (background && job.failedKey === key) return current;
		try {
			head = await this.updateDelivery({state,job,current,call,git,head,runtime});
			const base = job.submissionBase ?? job.base;
			await verifyDelivery(git,{base,commit:head,writeScopes:current.scope});
			if (!isBoardIdle(runtime.service.state) || head !== (await git.integrationReady())?.head) throw collabFailure(409,'本机交付正在变化，请稍后重试');
			const verification = completed.map(t=>`#${t.number} 已验收并合入 ${t.gitAttempt.integrationCommit?.slice(0,12) || ''}`).join('\n')
				+ (base !== job.base ? '\n已对照上游重放改动并通过本机合入检查' : '');
			const issue = await uploadDelivery({...this.transfer,git,call,taskId:job.taskId,attemptId:job.attemptId,commit:head,base,
				summary:String(summary || completed.map(task => task.title).join('；')).slice(0,300),revision:current.revision,verification});
			Object.assign(job,{revision:issue.revision,lastSubmitted:head,syncError:null,failedKey:null,feedbackHead:null});
			await this.save(state);
			this.diag?.append({ev:'collaboration.peer.submitted', projectId, taskId:job.taskId, commit:head});
			return issue;
		} catch (error) {
			if (error.status >= 400 && error.status < 500 || error.code === 'E_INTEGRATION_CHECK') {
				job.failedKey = key;
				job.syncError = error.message.slice(0,1000);
				await this.save(state);
			}
			throw error;
		}
	}

	// One low-frequency list read per subscribed hub. Never switch the user's
	// active project or start dormant teams while processing remote feedback.
	async syncPending(state) {
		for (const [id, item] of Object.entries(state.departures ?? {})) {
			if (!item.next || item.next <= Date.now()) await this.notifyDeparture(state,id);
		}
		const hubs = new Map();
		for (const [projectId,job] of Object.entries(state.jobs)) {
			const runtime = this.runtime(projectId);
			const local = runtime?.service.state;
			const project = local?.projects[projectId];
			if (!job.revision || job.retired || job.settled || job.native || job.remote || !project || project.status === 'archived' ||
				project.runState === 'stopped' || !isBoardIdle(local) || !state.centers[job.centerId] || state.centers[job.centerId].suspended) continue;
			if (!hubs.has(job.centerId)) hubs.set(job.centerId, []);
			hubs.get(job.centerId).push({projectId, job});
		}
		for (const [centerId, jobs] of hubs) {
			const center = state.centers[centerId];
			try {
				const identity = await this.checkIdentity(center, centerId);
				const call = this.authorizedCall(state,centerId,identity);
				const memberId = await this.memberId(state,center,call);
				const {issues} = await call('/v1/issues', {timeout:10_000});
				const byId = new Map(issues.map(issue => [issue.id,issue]));
				for (const {job,projectId} of jobs) {
					const current = byId.get(job.taskId);
					if (!current || current.attemptId !== job.attemptId || current.assigneeId !== memberId || ['done','cancelled'].includes(current.status)) {
						job.settled = true;
						await this.save(state);
						continue;
					}
					if (current.remote || current.native || current.status === 'pending_acceptance' && !current.needsUpdate) continue;
					if (job.workspaceMode==='remote' && job.type!=='report') {
						if (current.status==='in_progress' && current.pr && current.revision>job.revision) {
							await this.sendToTeam(state,projectId,current,this.runtime(projectId));
						}
						continue;
					}
					try { await this.deliver({state,projectId,job,current,call,sync:true,background:true}); }
					catch (error) {
						if (error.deviceReason) break;
						this.diag?.append({ev:'collaboration.peer.delivery.fail',projectId,code:error.status ?? error.code});
					}
				}
			} catch (error) {
				if (error.deviceReason) continue;
				this.diag?.append({ev:'collaboration.peer.sync.fail',centerId,code:error.status ?? error.code});
			}
		}
	}

	async prepareClaim(state, task, centerId, call, remote) {
		const prefix=task.workspaceMode==='remote'?'prj_peer_ws_':'prj_peer_';
		const projectId = prefix+createHash('sha256').update(`${centerId}/${task.id}/${task.attemptId}`).digest('hex').slice(0, 24);
		if (Boolean(task.remote)!==Boolean(remote)) throw collabFailure(409,'仓库模式发生变化，请刷新确认');
		await this.prepare(state, { task, projectId, job:state.jobs[projectId], centerId, call, remote, route:`/v1/issues/${task.id}` });
		return { projectId, issue:task };
	}

	async status(state, center = state.centers[state.selected], identity, centerId = state.selected) {
		if (!center?.credential) return this.connection(state,centerId);
		const call = this.authorizedCall(state,centerId,identity ?? await this.checkIdentity(center,centerId),center);
		let device, data;
		try {
			device = await call('/v1/device',{timeout:6000});
			data = device.approved ? await call('/v1/issues',{timeout:10000}) : { issues:[] };
		} catch (error) {
			if (error.deviceReason) return this.connection(state,centerId);
			throw error;
		}
		const name = data.name || device.projectName || center.name;
		if (center.suspended || center.memberId !== device.memberId || center.deviceId !== device.id || center.name !== name) {
			Object.assign(center,{memberId:device.memberId,deviceId:device.id,name});
			delete center.suspended;
			await this.save(state);
		}
		const jobs = Object.entries(state.jobs).filter(([, job]) => !job.retired && job.centerId === centerId)
			.map(([projectId, job]) => ({ projectId, taskId:job.taskId, attemptId:job.attemptId, syncError:job.syncError,
				workspaceMode:job.workspaceMode,conflicts:job.conflicts,conflictBase:job.conflictBase,
				pendingNative:Boolean(job.pendingNative),ready:job.workspaceMode==='remote' && job.type!=='report' ||
					Boolean(job.revision && this.runtime?.(projectId)) }));
		return { connected:true, centerId, address:center.address, name, ...device, ...data, jobs,workspace:center.workspace ?? null,previous:center.previous?.head };
	}

	async prepare(state, { task, projectId, job, centerId, call, route, remote }) {
		const report = task.type==='report';
		if (!report && !isCommit(task.base)) throw collabFailure(409, '中心尚未提供任务基线');
		const workspacePath = join(this.dataDir, 'collaboration-workspaces', projectId);
		if (!job) {
			state.jobs[projectId] = { centerId, taskId:task.id, attemptId:task.attemptId, base:task.base, revision:0, remote,type:task.type,
				workspaceMode:task.workspaceMode };
			await this.save(state);
		} else if (job.workspaceMode!=='remote' && job.base !== task.base && job.submissionBase !== task.base) {
			throw collabFailure(409, '该任务已改用新基线，请保留旧交付并重新准备工作区');
		}
		if (task.workspaceMode==='remote' && !report) return;
		if (report) {
			if (task.workspaceMode==='remote' && !this.canRunRemoteTeam?.()) throw collabFailure(409,'请更新 DSH 后再启动受限调研团队');
			await mkdir(workspacePath,{recursive:true});
		} else if (!this.runtime(projectId)) {
			await mkdir(workspacePath, { recursive:true });
			const git = new GitWorkspaceManager({ workspacePath, dataDir:join(this.dataDir, 'projects', projectId), projectId });
			const entries = await readdir(workspacePath);
			if (!entries.includes('.git')) {
				if (entries.length) throw collabFailure(409, '本机任务目录已有文件，请保留原文件后重新准备独立工作区');
				await git.run(workspacePath, ['init', '-q', '--initial-branch=main', '--object-format='+(task.base.length===64?'sha256':'sha1')]);
			}
			if (!await git.currentHead().catch(() => null)) {
				if (entries.some(entry => entry !== '.git')) throw collabFailure(409, '任务目录已有文件，已保留原件，请先检查工作区');
				if (remote) await runUpstream(git,'fetch',{upstream:remote,base:task.base},{diag:this.diag,signal:this.transfer?.signal});
				else await fetchBaseline({git,dataDir:this.dataDir,centerId,credential:state.centers[centerId].credential+(state.centers[centerId].workspace?.generation ?? ''),call,commit:task.base,taskId:task.id,signal:this.transfer?.signal,progress:this.transfer?.progress});
				if (remote) await checkSharedTree(git,task.base,{local:false,signal:this.transfer?.signal});
				await git.run(workspacePath,['checkout','-q','-b','main',task.base]);
			}
			try { await git.run(workspacePath, ['merge-base', '--is-ancestor', task.base, 'HEAD']); }
			catch { throw collabFailure(409, '本机 Git 工作区和问题基线不一致'); }
		}
		const fresh=await call(route);
		if (fresh.attemptId!==task.attemptId || fresh.assigneeId!==task.assigneeId || fresh.revision!==task.revision ||
			fresh.status!=='in_progress') throw collabFailure(409,'开工前任务已变化，请重新核对当前领取人和版本');
		const runtime = await this.activateProject(projectId, { name:`#${task.number} ${task.title}`.slice(0,80),
			goal:task.title, workspacePath, pmoAuto:true });
		const dispatch = (type, payload, correlationId) => runtime.service.dispatch({
			type, payload, actor:{ kind:'human', memberId:HUMAN_ID }, projectId, correlationId,
		});
		if (!report && !runtime.service.state.projects[projectId].integrationCheck) {
			await dispatch('project.git.update', { integrationCheck:'git diff --cached --check' });
		}
		await this.sendToTeam(state, projectId, task, runtime);
		this.diag?.append({ ev:'collaboration.peer.claimed', projectId, taskId:task.id, base:task.base });
	}
}
