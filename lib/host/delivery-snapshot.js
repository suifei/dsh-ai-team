import { createHash, randomUUID } from 'node:crypto';
import { realpathSync, statSync } from 'node:fs';
import { link, readFile, realpath, unlink, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { workspaceFile } from './attachment-routes.js';
import { inspectRepairScope } from './repair-scope.js';
import { resolveTeamPreset, TEAM_PERMISSION } from './permission-guard.js';
import { matchesMemberHeader, validMemberSession } from './member-messages.js';

const outside=(root,file)=>{
	const path=relative(root,file);
	return path==='..' || path.startsWith('..'+sep);
};
function check(ok) { if (!ok) throw new Error('候选版本或权限发生变化。'); }

// Never resolve "node" against an agent-controlled cwd. Desktop DSH itself
// runs under Electron, so process.execPath is not necessarily the node binary.
function nodeDirectory(root) {
	for (const directory of (process.env.PATH??'').split(':')) {
		if (!isAbsolute(directory)) continue;
		try {
			const executable=realpathSync(join(directory,'node'));
			if (basename(executable)==='node' && outside(root,executable) && statSync(executable).isFile())
				return dirname(executable);
		} catch { /* Search remaining absolute directories. */ }
	}
	throw new Error('未找到本地 Node。');
}

// A paused turn has no tool step. Do not manufacture one or attempt to
// request/repair permissions. Only an already authorised local member may
// run the same fixed sandboxed commands for this non-authoritative audit.
export function canCheckSnapshot({state,agent,owner,root,permissionPresets,sandboxPolicy,shell}) {
	try {
		const member=state.members[owner], session=agent?.session;
		const preset=permissionPresets.resolve(resolveTeamPreset(permissionPresets));
		return !!agent?.id && member?.kind==='agent' && !member.routeStale &&
			member.sessionId===agent.id && validMemberSession(state,member) &&
			session?.id===agent.id && matchesMemberHeader(session.header,agent.id,state.hostSessionId) &&
			!session.header.host && realpathSync(session.header.cwd)===realpathSync(root) &&
			preset?.sandbox===TEAM_PERMISSION && preset.approval==='never' &&
			sandboxPolicy.overrideOf(session)===TEAM_PERMISSION && shell.available?.(agent)===true;
	} catch { return false; }
}

// Save exact bytes, not a git diff that might be truncated or omit a file.
// The working directory and the independent QA journal are never modified.
export async function saveCandidate({root,dir,task,projectId,stage,cycle,reason,current}) {
	const workspace=await realpath(root), store=await realpath(dir);
	check(outside(workspace,store));
	const read=async()=>{
		current();
		const scope=await inspectRepairScope(workspace,task.deliveryBase,task.writeScopes);
		check(scope.ok && scope.changed.length);
		const files=[];
		for (const name of task.writeScopes) {
			const {file,sha256,data}=await workspaceFile(workspace,name,128*1024);
			check(file===join(workspace,name));
			files.push({name,sha256,base64:data.toString('base64')});
		}
		current();
		return {files,changed:scope.changed};
	};
	const candidate=await read();
	const payload={projectId,taskId:task.id,revision:task.revision,base:task.deliveryBase,stage,cycle,reason,...candidate};
	const json=JSON.stringify(payload);
	const digest=createHash('sha256').update(json).digest('hex');
	const file='candidate-'+digest+'.json';
	const path=join(store,file), temp=path+'.'+randomUUID();
	const intact=async()=>{
		check(JSON.stringify(await read())===JSON.stringify(candidate));
		check(await readFile(path,'utf8')===json);
		current();
	};
	current();
	await writeFile(temp,json,{mode:0o600,flag:'wx',flush:true});
	try {
		current();
		try { await link(temp,path); }
		catch (error) {
			if (error.code!=='EEXIST') throw error;
			const stat=statSync(path);
			check(realpathSync(path)===path && stat.isFile() && stat.nlink===1 && !(stat.mode&0o077) &&
				stat.size===Buffer.byteLength(json) && await readFile(path,'utf8')===json);
		}
	} finally { await unlink(temp); }
	return {file,digest,intact,changed:candidate.changed.length,files:candidate.files};
}

// Commands only come from the allowlisted review runner, never from a
// checkpoint string, an inbox item or a model-generated command line.
// Bound stdout and kill the entire attached process group on cancellation.
export function runSnapshotCommand(root,command,signal) {
	signal.throwIfAborted();
	check(command.startsWith('/usr/bin/sandbox-exec '));
	const cwd=realpathSync(root);
	const env={PATH:nodeDirectory(cwd)+':/usr/bin:/bin',NO_COLOR:'1'};
	return new Promise((resolve,reject)=>{
		const proc=spawn('/bin/sh',['-c','exec '+command],{cwd,env,detached:true,stdio:['ignore','pipe','ignore']});
		const chunks=[];
		let bytes=0,stopped=false;
		function stop() {
			if (stopped) return;
			stopped=true;
			if (proc.pid) try { process.kill(-proc.pid,'SIGKILL'); } catch { /* Already finished. */ }
		}
		signal.addEventListener('abort',stop,{once:true});
		proc.stdout.on('data',data=>{
			bytes+=data.length;
			if (bytes>512*1024) stop();
			else chunks.push(data);
		});
		proc.once('error',reject);
		proc.once('close',exit=>{
			signal.removeEventListener('abort',stop);
			if (stopped || signal.aborted || ![0,1].includes(exit)) reject(new Error('本地检查未完成。'));
			else resolve({exit,output:Buffer.concat(chunks).toString('utf8')});
		});
	});
}
