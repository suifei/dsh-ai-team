/**
 * The provider, not the collaboration hub, owns a native PR. Only task refs
 * are writable. Nothing in a peer-supplied URL can choose a credential host.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash } from 'node:crypto';
import { collabFailure, isCommit, verifyDelivery } from './collaboration-git.js';

const execute = promisify(execFile);
const id = value => createHash('sha256').update(value).digest('hex').slice(0,24);
const encode = encodeURIComponent;

function repository(provider, repo) {
	if (!['github','gitlab'].includes(provider) || typeof repo !== 'string') return null;
	const parts = repo.split('/');
	if (parts.length < 2 || provider === 'github' && parts.length !== 2 ||
		parts.some(part => !/^[\w.-]+$/.test(part) || part === '.' || part === '..' || part.endsWith('.git'))) return null;
	return { provider, repo, url:`https://${provider}.com/${repo}.git` };
}

function parse(value) {
	if (typeof value !== 'string') return repository(value?.provider, value?.repo);
	const match = /^(?:https:\/\/|ssh:\/\/git@|git@)(github|gitlab)\.com[/:]([\w./-]+?)(?:\.git)?\/?$/.exec(value);
	return match && repository(match[1],match[2]);
}

export async function detectUpstream(git) {
	if (!git) return null;
	try {
		const { stdout } = await git.run(git.workspacePath, ['remote','get-url','origin']);
		return parse(stdout.trim());
	} catch { return null; }
}

export function upstreamBranch(taskId, attemptId) {
	if (!/^tsk_[\w-]+$/.test(taskId) || !/^att_[\w-]+$/.test(attemptId)) throw collabFailure(400, '当前认领编号无效');
	return 'wenyuan/' + id(taskId + '/' + attemptId);
}

async function deviceToken(gh) {
	const { GH_TOKEN, GITHUB_TOKEN, GL_TOKEN, GITLAB_TOKEN } = process.env;
	const value = gh ? GH_TOKEN || GITHUB_TOKEN : GL_TOKEN || GITLAB_TOKEN;
	if (value) return value;
	const tool = gh ? 'gh' : 'glab';
	try {
		const args = gh ? ['auth','token','--hostname','github.com'] : ['config','get','token','--host','gitlab.com'];
		return (await execute(tool,args,{ windowsHide:true, timeout:8000 })).stdout.trim();
	} catch { return ''; }
}

const conflict = (msg='目标分支已更新，请先同步上游并复验，再更新原变更') => collabFailure(409,msg);

async function connect(git,target,options) {
	const { provider,repo } = target;
	const gh = provider === 'github';
	const token = options.token ?? await deviceToken(gh);
	if (!token || /\s/.test(token)) throw collabFailure(401,gh ? '请先在这台设备上登录 gh，或为 DSH 配置 GH_TOKEN' :
		'请先在这台设备上登录 glab，或为 DSH 配置 GITLAB_TOKEN');
	const root = gh ? 'https://api.github.com' : 'https://gitlab.com/api/v4';
	const project = (name=repo) => gh ? '/repos/'+name : '/projects/'+encode(name);
	const api = async (path, body, optional=false) => {
		let response;
		try {
			response = await (options.fetch ?? fetch)(root+path,{
				method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(25_000),
				headers:{
					Authorization:'Bearer '+token, Accept:gh?'application/vnd.github+json':'application/json',
					...(body ? {'content-type':'application/json'} : {}),
				},
				body:body ? JSON.stringify(body) : undefined,
			});
			if (optional && response.status===404) return null;
			if (response.ok) return await response.json();
		} catch { throw collabFailure(503,'无法读取远端响应，请检查连接。重复提交前会先回查原变更'); }
		const status = response.status;
		throw collabFailure(status, [401,403,404].includes(status) ? '请确认本机账号具有目标仓库和变更请求的访问权限' :
			status===429 ? '远端请求繁忙，请稍后再试' : `远端请求未成功（${status}），请检查分支和仓库保护规则`);
	};
	async function transfer(operation,source,refspec,shallow=false) {
		const url = repository(provider,source)?.url;
		if (!url) throw conflict('无法确定远程仓库');
		// Keep authentication out of argv, the repository and the caller's errors.
		const value = Buffer.from((gh?'x-access-token:':'oauth2:')+token).toString('base64');
		const env = { ...process.env, GIT_TERMINAL_PROMPT:'0', GIT_ALLOW_PROTOCOL:'https',
			WENYUAN_GIT_AUTH:'Authorization: Basic '+value };
		for (const key of Object.keys(env)) if (/^(?:GIT_TRACE|GIT_CURL_VERBOSE|GH_TOKEN|GITHUB_TOKEN|GL_TOKEN|GITLAB_TOKEN)/i.test(key)) delete env[key];
		const args = ['-c','credential.helper=','-c','http.followRedirects=false','-c','http.extraHeader=',
			'--config-env=http.'+url+'.extraHeader=WENYUAN_GIT_AUTH',
			'-c','fetch.fsckObjects=true',operation,
			...(operation==='fetch' ? ['--no-write-fetch-head','--no-tags',...(shallow?['--depth=1']:[])] :
				['--no-follow-tags','--porcelain']),
			'--no-recurse-submodules','--',url,refspec];
		try { await git.run(git.workspacePath,args,{ env,timeout:0,signal:options.signal }); }
		catch { throw conflict(operation==='fetch' ? '无法获取上游版本，请检查分支和本机仓库访问权' :
			'远端未确认接收任务分支，请检查权限、保护规则或分支更新。未强制推送'); }
	}
	const projectName = obj => gh ? obj?.full_name : obj?.path_with_namespace;
	const canWrite = obj => !obj?.archived && (gh ? obj?.permissions?.push===true :
		Math.max(obj?.permissions?.project_access?.access_level??0,obj?.permissions?.group_access?.access_level??0)>=30);
	async function inspect(input) {
		const upstream = await api(project());
		if (projectName(upstream)?.toLowerCase() !== repo.toLowerCase() || !upstream.id) throw conflict('远端返回了不同的仓库');
		const branch = input.branch || target.branch || upstream.default_branch;
		if (typeof branch!=='string' || branch.startsWith('-') || !branch) throw conflict('请先在上游创建可用的目标分支');
		try { await git.run(git.workspacePath,['check-ref-format','refs/heads/'+branch]); }
		catch { throw collabFailure(400,'目标分支无效'); }
		const tip = await api(project()+(gh?'/branches/':'/repository/branches/')+encode(branch));
		const base = gh ? tip.commit?.sha : tip.commit?.id;
		if (!isCommit(base) || tip.name!==branch) throw conflict('远端目标分支与所选版本不符');
		const info = { ...target,branch,base,protected:tip.protected===true,repoId:upstream.id };
		if (input.readOnly) return info;
		const blocked = reason => ({ ...info,mode:'blocked',reason });
		if (upstream.archived || gh && upstream.disabled) return blocked('仓库已归档或停止接收变更');
		if (canWrite(upstream) && (!input.source || input.source===repo)) {
			return { ...info,mode:'shared',source:repo,sourceId:upstream.id };
		}
		if (gh && upstream.allow_forking===false || !gh && upstream.forking_access_level==='disabled') {
			return blocked('上游不允许 Fork，请向维护者申请任务分支权限');
		}
		const actor = await api('/user');
		const account=gh?actor.login:actor.username;
		const source = input.source || input.fork || account+'/'+repo.split('/').at(-1);
		if (!repository(provider,source) || source===repo) return blocked('缺少可写任务分支，请先核对协作者权限');
		const fork = await api(project(source),undefined,true);
		const parent = gh ? fork?.parent : fork?.forked_from_project;
		if (parent?.id!==upstream.id || !canWrite(fork) || projectName(fork)?.toLowerCase()!==source.toLowerCase() ||
			gh && upstream.private && !fork.private || !gh && upstream.visibility!=='public' && fork.visibility!==upstream.visibility) {
			return blocked('请使用同一上游已授权的可写 Fork，或申请共享仓库的分支权限');
		}
		return { ...info,mode:'fork',source,sourceId:fork.id };
	}
	const path = project()+(gh?'/pulls':'/merge_requests');
	async function status(number,info,expected={}) {
		if (!Number.isSafeInteger(number) || number<1) throw collabFailure(400,'变更编号无效');
		const data=await api(path+'/'+number);
		const head=gh ? data.head?.sha : data.sha;
		const branch=gh ? data.base?.ref : data.target_branch;
		const from=gh ? data.head?.ref : data.source_branch;
		const sourceId=gh ? data.head?.repo?.id : data.source_project_id;
		const targetId=gh ? data.base?.repo?.id : data.target_project_id;
		if (!isCommit(head) || targetId!==info.repoId || branch!==info.branch || (gh?data.number:data.iid)!==number ||
			expected.from && from!==expected.from || expected.sourceId && sourceId!==expected.sourceId) {
			throw conflict('远端变更与当前任务的来源或合入目标不一致');
		}
		const merged=gh?data.merged===true:data.state==='merged';
		const mergeCommit=merged?(data.merge_commit_sha || (!gh && (data.squash_commit_sha || head))):null;
		const state=merged?'merged':data.state==='closed'?'closed':'open';
		const source=gh ? data.head.repo?.full_name : sourceId===info.repoId ? repo :
			(await api('/projects/'+sourceId))?.path_with_namespace;
		if (!repository(provider,source)) throw conflict('远端变更来源仓库不可用');
		return { provider,repo,number,url:`https://${provider}.com/${repo}/${gh?'pull':'-/merge_requests'}/${number}`,
			head,base:info.base,branch,from,source,sourceId,state,merged,mergeCommit,
			draft:data.draft===true,conflict:gh?data.mergeable===false:data.has_conflicts===true,
			behind:gh?data.mergeable_state==='behind':data.detailed_merge_status==='need_rebase',
			checks:gh?data.mergeable_state:data.detailed_merge_status };
	}
	async function submit(input,info) {
		const { taskId,attemptId,commit,base,title,summary } = input;
		const { source,sourceId,branch } = info;
		const from=upstreamBranch(taskId,attemptId);
		if (input.confirmed!==true || source!==input.source || sourceId!==input.sourceId || input.branch!==branch) throw conflict('请确认目标仓库和任务分支后再提交');
		if (!isCommit(commit) || !isCommit(base) || from===branch || typeof title!=='string' || !title.trim()) throw collabFailure(400,'请检查任务标题、提交和目标分支');
		if (info.base!==base) throw conflict();
		const owner=source.split('/')[0];
		const params = new URLSearchParams(gh ? {state:'all',base:branch,head:owner+':'+from} :
			{scope:'all',state:'all',target_branch:branch,source_branch:from});
		const lookup=async()=>{
			const rows=await api(path+'?'+params);
			if (!Array.isArray(rows)) throw conflict('无法回查原变更');
			const row=rows.find(item=>(gh?item.head?.repo?.id:item.source_project_id)===sourceId &&
				(gh?item.head?.ref:item.source_branch)===from);
			if (!row) return null;
			return status(gh?row.number:row.iid,info,{from,sourceId});
		};
		const previous=await lookup();
		await verifyDelivery(git,{base,commit,writeScopes:input.writeScopes,previous:previous?.head});
		if (previous?.state==='closed' || previous?.merged && previous.head!==commit) throw conflict('原变更已关闭或合入，请先在原平台核对');
		if (previous?.head===commit) return previous;
		await transfer('push',source,commit+':refs/heads/'+from);
		let number = previous?.number;
		if (!number) {
			const body=String(summary||'').trim();
			const data=gh ? {title,body,base:branch,head:source===repo?from:owner+':'+from,
				...(source!==repo?{head_repo:source.split('/').at(-1)}:{})} :
				{title,description:body,source_branch:from,target_branch:branch,target_project_id:info.repoId};
			try {
				const created=await api(gh?path:project(source)+'/merge_requests',data);
				number=gh?created.number:created.iid;
			} catch (error) {
				const retry=await lookup().catch(()=>null);
				if (retry?.head===commit) return retry;
				throw error;
			}
		}
		const receipt=await status(number,info,{from,sourceId});
		if (receipt.head!==commit) throw conflict('任务分支已推送，平台尚未更新原变更。请稍后回查');
		return receipt;
	}
	return {inspect,status,submit,transfer};
}

// Non-mutating for the user's working tree. Never update local HEAD, origin
// or a user branch as a side effect of preparing a participant's checkout.
async function fetchVersion(git,remote,info,input) {
	const pull = input.pull;
	if (!pull && input.base && input.base!==info.base) throw conflict();
	if (pull && (!Number.isSafeInteger(pull) || pull<1 || !isCommit(input.commit))) throw collabFailure(400,'请指定要校验的原生变更');
	const base=pull?input.commit:info.base;
	const source=pull?`refs/${info.provider==='github'?'pull':'merge-requests'}/${pull}/head`:'refs/heads/'+info.branch;
	const ref='refs/dsh-ai-team/upstream/'+id(info.url+'/'+source+'/'+base);
	const shallow=!!input.shallow && (await git.currentHead().catch(()=>null)===null ||
		(await git.run(git.workspacePath,['rev-parse','--is-shallow-repository'])).stdout.trim()==='true');
	await remote.transfer('fetch',info.repo,source+':'+ref,shallow);
	const actual=String((await git.run(git.workspacePath,['rev-parse','--verify',ref+'^{commit}'])).stdout).trim();
	if (actual!==base) throw conflict();
	return {base,ref};
}

export async function advanceIntegration(git,before,commit) {
	if (!isCommit(commit) || !isCommit(before)) throw conflict('工作版本无效');
	const dir=git.integrationWorktree();
	const branch=(await git.run(dir,['symbolic-ref','HEAD'])).stdout.trim();
	if (branch!=='refs/heads/'+git.integrationBranch || await git.currentHead(dir)!==before ||
		(await git.run(dir,['status','--porcelain=v1'])).stdout.trim()) {
		throw conflict('专属集成工作区已变化，请先保存本地进度');
	}
	try {
		await git.run(dir,['merge','--ff-only',commit]);
		if (await git.currentHead(dir)!==commit) throw conflict();
	} catch { throw conflict('本地工作版本和上游已分叉，请由维护者检查。未强推或重置'); }
}

export async function runUpstream(git,action,input={},options={}) {
	const target=input.upstream ? parse(input.upstream) : await detectUpstream(git);
	if (!target) throw collabFailure(400,'请选择有效的 GitHub 或 GitLab 官方仓库');
	const log={projectId:git.projectId,provider:target.provider,action};
	try {
		const remote=await connect(git,target,options);
		const query={...input,branch:input.branch || input.upstream?.branch,
			readOnly:action==='status'||action==='fetch'||action==='target'};
		const info=await remote.inspect(query);
		if (input.upstream?.repoId && input.upstream.repoId!==info.repoId) throw conflict('目标仓库身份已变化');
		if (info.mode==='blocked' && action!=='inspect') throw collabFailure(403,info.reason);
		let result;
		switch (action) {
			case 'inspect': case 'target': result=info; break;
			case 'fetch': result=await fetchVersion(git,remote,info,{...input,shallow:input.shallow!==false}); break;
			case 'submit': result=await remote.submit(input,info); break;
			case 'status': result=await remote.status(input.number,info); break;
			default: throw collabFailure(400,'不支持的上游操作');
		}
		options.diag?.append({ev:'collaboration.upstream',...log,mode:result.mode,number:result.number,state:result.state});
		return result;
	} catch (error) {
		options.diag?.append({ev:'collaboration.upstream.fail',...log,status:error.status});
		// 401 is reserved for a revoked hub device, never discard that binding
		// when the developer needs to sign in to their provider.
		if (error.status===401) throw collabFailure(403,error.message);
		if (error.status) throw error;
		throw collabFailure(503,'无法核对上游，请确认仓库和本机登录状态');
	}
}
