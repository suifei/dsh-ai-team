import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isEngineer } from '../domain/work-matching.js';
import { isLeadMember, isReviewCandidate } from '../domain/policy.js';
import { isBoardIdle } from '../ledger/fold.js';
import { workspaceFile } from './attachment-routes.js';
import { validMemberSession } from './member-messages.js';
import { inspectRepairScope } from './repair-scope.js';
import { memberWorkspace } from './workspace-target.js';

const run = promisify(execFile);

function eligible(runtime, task, memberId) {
	const { service, id } = runtime;
	const { state } = service;
	const project = state.projects[id], member = state.members[memberId];
	const review = task?.lastReview;
	return !runtime.participant && !runtime.collaboration && !service.collaboration &&
		project?.status === 'active' && project.runState !== 'stopped' && project.workspacePath &&
		project.pmoAuto !== false && project.autoReview !== false && !project.blueprint &&
		member?.kind === 'agent' && member.id === memberId && isEngineer(member) && !isLeadMember(member,state) &&
		(!member.projectId || member.projectId === id) && memberWorkspace(member,runtime) === project.workspacePath &&
		['running','idle'].includes(member.status) && !member.routeStale && member.sessionId && validMemberSession(state,member) &&
		task?.status === 'in_progress' && task.assigneeId === memberId && state.tasks[task.id] === task &&
		task.codeDelivery && task.deliveryDepth === 'checked' && task.deliveryBase && task.writeScopes?.length === 2 &&
		task.qaRequired && task.qaSuite && task.qaChecklist?.length && task.reviewRound > 0 && task.submittedRevision === task.revision-1 &&
		review?.verdict === 'changes_requested' && review.round === task.reviewRound && !review.selfExecuted &&
		review.reviewerId === task.reviewerId && isReviewCandidate(state.members[review.reviewerId],task,state) &&
		!task.tombstone && !task.manualReview && !task.irreversible && !task.gitAttempt && !task.handoff &&
		!task.blueprintRun && !task.humanExecuted && !task.reopenReason && !task.goalPath &&
		isBoardIdle(state,task.id) && !state.threads[task.id]?.headSeq && !state.threads[task.id]?.entries?.length &&
		!Object.values(state.inbox ?? {}).some(item => item.type === 'decision_required' &&
			[item.ref?.taskId,item.ref?.relatedTaskId].includes(task.id));
}

// Use Git only to locate hunks. Never send deleted lines, diff headers,
// absolute paths or a worktree version that differs from the rejected files.
async function excerpt(root, base, file, proof, budget) {
	const {rel,data,sha256} = await workspaceFile(root,file,128*1024);
	if (rel.replaceAll('\\','/') !== file || proof.ref !== 'sha256:'+sha256 || data.includes(0)) return;
	const text = new TextDecoder('utf-8',{fatal:true}).decode(data);
	const lines = text.split(/\r?\n/);
	if (!lines.at(-1)) lines.pop();
	if (!lines.length) return;
	const block = (first,last) => file+' L'+(first+1)+'–'+last+'\n'+lines.slice(first,last).join('\n');
	if (text.length <= Math.min(budget-100,2000)) return block(0,lines.length);
	const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
	env.GIT_NO_LAZY_FETCH = '1';
	const {stdout} = await run('git',[
		'--no-optional-locks','--no-replace-objects','--literal-pathspecs','--no-pager','-c','core.fsmonitor=false',
		'diff','--no-ext-diff','--no-textconv','--no-color','--no-renames','--no-relative',
		'--unified=5','--inter-hunk-context=12',base,'--',file,
	],{cwd:root,env,windowsHide:true,timeout:3000,maxBuffer:512*1024});
	const pieces = [];
	for (const match of stdout.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
		const start = Number(match[1])-1, end = start+Number(match[2]??1);
		if (start<0 || end>lines.length || start>=end) return;
		let part = block(start,end);
		if (part.length>budget && !pieces.length) {
			// Large rewrites retain both ends and their actual line numbers.
			// Never cut through a line or imply that a gap is contiguous.
			let left=start, right=end, remaining=Math.floor(budget/2)-file.length-40;
			while (left<end && lines[left].length+1<=remaining) remaining-=lines[left++].length+1;
			remaining=Math.floor(budget/2)-file.length-40;
			while (right>left && lines[right-1].length+1<=remaining) remaining-=lines[--right].length+1;
			if (left===start || right===end) return;
			part=block(start,left)+'\n\n'+block(right,end);
		}
		if (part.length>budget) break;
		pieces.push(part);
		budget-=part.length+2;
		if (budget<80) break;
	}
	return pieces.join('\n\n') || undefined;
}

/** A transient view for the assignee only. It never changes a receipt or grants access. */
export async function repairView(runtime, task, memberId) {
	try {
		if (!eligible(runtime,task,memberId)) return;
		const {state} = runtime.service;
		const root = state.projects[runtime.id].workspacePath;
		const sessionId = state.members[memberId].sessionId;
		const revision = task.revision;
		const test = task.resultDefinition.match(/\bnode\s+--test\s+([\w./-]+)(?=$|[\s。，；,;！!])/)?.[1];
		const paths = task.writeScopes;
		const artifacts = task.evidence.filter(e => e.kind==='artifact');
		if (artifacts.length!==2 || !paths.includes(test) || !paths.every(name =>
			/\.m?js$/.test(name) && artifacts.some(e=>e.label===name))) return;
		const scope = await inspectRepairScope(root,task.deliveryBase,paths);
		if (!scope.ok || scope.changed.length!==2) return;
		const files = await Promise.all(paths.map(name => excerpt(root,task.deliveryBase,name,
			artifacts.find(e=>e.label===name),name===test ? 3200 : 7400)));
		const current = runtime.service.state;
		if (!files.every(Boolean) || !eligible(runtime,task,memberId) || current.projects[runtime.id].workspacePath!==root ||
			current.members[memberId].sessionId!==sessionId || task.revision!==revision) return;
		return {task,revision,sessionId,root,text:files.join('\n\n')};
	} catch {
		// Missing or stale snippets must not block a normal handoff.
		return;
	}
}
