import { randomUUID } from 'node:crypto';

const allowed = new Set(['team','wenyuan_workspace','wenyuan_submit_pr']);
const teamActions = new Set(['tasks','history','members','inbox','plan','adjust','decompose','create','askHuman',
	'claim','assign','submit','checkpoint','thread','reply','accept','requestChanges','say']);
const reads = new Set(['list','stat','search','read','diff','receipt']);
const writes = new Set(['write','patch','move','delete','undo']);
export const remoteProject = id => typeof id==='string' && /^prj_peer_ws_[a-f0-9]{24}$/.test(id);

function agentWorkspace(agent, projectOf) {
	const header=agent?.session?.header;
	const cwd=String(header?.cwd ?? '').replaceAll('\\','/').replace(/\/+$/,'');
	const local=cwd.split('/').pop();
	const project=projectOf(agent?.id)?.projectId;
	const parent=projectOf(header?.parentSession)?.projectId;
	const bound=[local,parent,project].find(remoteProject);
	return bound ? {project:bound,ready:project===bound && (!remoteProject(local) || local===bound) &&
		(!remoteProject(parent) || parent===bound)} : null;
}

// Guard runs even if an older session retained a wider tool list. No fallback
// to the currently selected project between activation and session binding.
export function workspaceDenial(exec, projectOf) {
	const binding=agentWorkspace(exec?.agent,projectOf);
	if (!binding) return;
	if (!binding.ready) return '正在绑定天网任务，请稍后重试。';
	if (!allowed.has(exec.name)) return '天网任务只能使用团队和远程工作区工具，不可操作本机文件或命令。';
	if (exec.name==='team' && !teamActions.has(exec.arguments?.action)) return '此团队动作不能用于远程工作区。';
}

export function workspaceTool({projectOf,collaboration}) {
	return {
		name:'wenyuan_workspace',
		description:'Access only this assigned Skynet draft. list, search (query), stat, read (byte offset/length), diff, receipt. Save with head and file version from read. patch replaces exactly one oldText with newText. write saves entire content, version null only to create. Reuse operationId only when retrying identical input. Never overwrite a partial read.',
		parameters:{type:'object',additionalProperties:false,required:['op'],properties:{
			op:{type:'string',enum:[...reads,...writes]},path:{type:'string'},to:{type:'string'},head:{type:'string'},
			version:{type:['string','null']},content:{type:'string'},query:{type:'string'},namesOnly:{type:'boolean'},
			limit:{type:'integer'},offset:{type:'integer'},length:{type:'integer'},oldText:{type:'string'},newText:{type:'string'},
			operationId:{type:'string'},undoOperationId:{type:'string'},
		}},
		output:{schema:{type:'object',additionalProperties:true},render:(_args,result)=>[{type:'text',text:JSON.stringify(result)}]},
		async execute(args,exec) {
			const binding=agentWorkspace(exec?.agent,projectOf);
			if (!binding?.ready || exec.signal?.aborted) return {ok:false,message:'请在已绑定的天网任务中操作'};
			if (!reads.has(args.op) && !writes.has(args.op)) return {ok:false,message:'不支持该文件动作'};
			const writing=writes.has(args.op);
			const input={...args};
			if (writing) input.operationId ??= randomUUID();
			if (args.op==='read') input.length=Math.min(args.length ?? 16384,65536);
			try {
				const result=await collaboration.workspaceFromTeam(binding.project,writing?'write':'read',input);
				return {ok:true,...result};
			} catch(error) {
				return {ok:false,status:error.status,operationId:input.operationId,message:error.message};
			}
		},
	};
}

export function registerWorkspaceTools({tools,agents,projectOf,on,collaboration,diag}) {
	if (!on || !tools?.guard) return null;
	const release=tools.guard(exec=>workspaceDenial(exec,projectOf));
	const scopes=new Map();
	const tool=workspaceTool({projectOf,collaboration});
	const attach=({agent})=>{
		if (!agent?.id || scopes.has(agent) || !agentWorkspace(agent,projectOf)) return;
		const scoped=agent.ctx?.tools;
		if (!scoped?.register || !scoped?.restrict) return;
		// A restriction filters inherited registrations. Our file tool is local
		// to the agent and will never be advertised in ordinary conversations.
		const remove=scoped.register(tool);
		let unmask;
		try { unmask=scoped.restrict({allow:['team','wenyuan_submit_pr']}); }
		catch { diag?.append({ev:'collaboration.tools.mask.fail',sessionId:agent.id}); }
		scopes.set(agent,()=>{remove?.();unmask?.();});
	};
	const created=on('agent/created',attach);
	const disposed=on('agent/disposed',({agent})=>scopes.delete(agent));
	for (const agent of agents?.list?.() ?? []) attach({agent});
	return ()=>{
		created?.();disposed?.();
		for (const dispose of scopes.values()) dispose();
		release?.();
	};
}
