/**
 * 任务中心里的经过和用量，写成账本事件、会话用量的样子。
 * 统计页和任务历史本来就读那两样：这样它们不用知道核心，升级以前的旧任务和新任务也能一起算。
 */
import { taskId } from './project-view.js';

const TYPE = { published: 'task/created', claimed: 'task/claimed', submitted: 'task/submitted', returned: 'task/changes-requested', approved: 'review/approved', merged: 'task/accepted', blocked: 'task/blocked', reopened: 'task/reopened', recheck: 'task/rechecked', rewritten: 'task/rewritten', void: 'task/cancelled', released: 'task/released' };
const people = (state) => new Map(Object.values(state.members ?? {}).map((member) => [member.name, member.id]));

/**
 * 一条任务的全部事件，旧的在前。story：project.task() 给的；state：账本的状态，用来把名字对上编号。
 * 合进主分支才算通过。不用合并的（交答复的、早就解决了的），审查通过就是通过。
 * 更早的版本不记审查和合并，只知道什么时候做完，就按那个时候算。
 */
export function eventsOf(story, state, projectId) {
	const ids = people(state), owner = state.projects?.[projectId]?.ownerMemberId ?? null, id = taskId(story.id), approved = story.history.findLast((row) => row.step === 'approved');
	const end = story.status !== 'done' || story.history.some((row) => row.step === 'merged') ? null : approved ?? { step: 'merged', role: 'system', member: null, text: '', at: story.closed ?? story.updated };
	const actor = (row) => row.member ? { kind: 'agent', memberId: ids.get(row.member) ?? null, name: row.member } : row.role === 'pmo' ? { kind: 'agent', memberId: owner } : { kind: 'system' };
	const steps = (end && end !== approved ? [...story.history, end] : story.history).map((row) => {
		const accepted = row.step === 'merged' || row === end;
		return { type: accepted ? 'task/accepted' : TYPE[row.step] ?? 'thread/posted', actor: actor(row), at: row.at, payload: { taskId: id, note: row.text, ...(row.role === 'handoff' ? { handoff: true } : {}), ...(row.step === 'published' ? { title: story.title, blockedBy: story.deps.map(taskId) } : {}), ...(accepted ? { reviewedAt: approved?.at ?? row.at, ...(story.commit ? { evidence: [{ label: '主分支上的提交', ref: story.commit }] } : {}) } : {}) } };
	});
	const attempts = story.attempts.map(({ at, commit, ...attempt }) => ({ type: 'task/attempted', actor: { kind: 'system' }, at, payload: { taskId: id, attempt, ...(commit ? { evidence: [{ label: '这次的成果', ref: commit }] } : {}) } }));
	return [...attempts, ...steps].sort((a, b) => a.at - b.at).map((row, n) => ({ ...row, id: `${id}_e${n + 1}`, seq: n + 1, projectId }));
}

/** 每个会话算一个回合，用量记在它开始的时候：审查通过以后马上就合并，会话往往比合并晚一点点结束。还没结束的没有用量。 */
export function turnsOf(sessions) {
	return sessions.filter((row) => row.outcome !== 'running').map((row) => {
		const { at, steps: count, cached } = row, known = row.input > 0 || row.output > 0;
		return { at, sessionId: row.ref, taskId: row.task && taskId(row.task), taskRefCount: row.task ? 1 : 0, ...(row.task ? {} : { reason: row.kind }), steps: count > 0 ? [known ? { at, count, input: row.input - cached, output: row.output, cached, total: row.input + row.output } : { at, count, input: null, output: null }] : [] };
	});
}
