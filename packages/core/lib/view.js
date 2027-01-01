/** 给界面看的：任务库里的内容，写成人类的语言。每次都是重新读的，改了也没有用。 */
import { controls } from './acceptance-names.js';
import { render } from './messages.js';
import { describe } from './score.js';

const words = ({ step, role, member, body, auto, round, at }) => ({ step, role, member, text: body, auto, round, at });

/** 计划里的一条任务，连同发布以后走过的每一步。 */
function taskOf(hub, leaf, language) {
	const issue = hub.issueOf(leaf.id), from = issue ?? leaf, steps = issue ? hub.history(issue.id, language) : [], last = (step) => steps.findLast((row) => row.step === step);
	const view = {
		id: leaf.id, number: issue?.id ?? null, goal: leaf.goal, deps: leaf.deps, kind: leaf.kind, setup: leaf.setup === 1, title: from.title, detail: from.detail, accept: from.accept, checks: from.checks, scope: from.scope,
		status: leaf.state === 'done' || leaf.state === 'void' ? leaf.state : issue?.status ?? 'planned', owner: issue?.owner ?? null, who: from.who, reviewer: issue?.reviewer ?? null, approved: last('approved')?.member ?? null, round: issue?.round ?? 0,
		tries: issue ? hub.count('attempts', { issue: issue.id, epoch: issue.epoch }) : 0, best: issue?.best_score ? render(describe(issue.best_score), language) : null, stuck: issue?.status === 'blocked' ? last('blocked')?.body ?? null : null,
		commit: issue?.merged ?? (issue?.mode === 'solved' && issue.result === 'done' ? issue.head : null),
		created: issue?.created_at ?? null, claimed: steps.find((row) => row.step === 'claimed')?.at ?? null, updated: issue?.updated_at ?? null, closed: issue?.closed_at ?? null,
		comments: steps.filter((row) => row.body !== '').map(words),
	};
	return { view, issue, steps };
}

/** 等着人类的。提案：没回答就一直等。提问：他后来说过话，就当答过了。做不下去的：任务已经动了，或者又有会话在做，就不用他管了。 */
function waitingFor(hub) {
	const pending = hub.pendingProposal(), offer = pending && hub.list('notices', { kind: 'proposal' }).at(-1), moved = Math.max(0, ...hub.runs.latest().map((row) => row.at));
	const rows = hub.chat.unanswered('question', 'stalled').filter((row) => row.kind === 'question' || (row.issue ? hub.issue(row.issue)?.status === 'blocked' : row.at >= moved));
	// 普通聊天不会替人签收。即使中途询问进度，也要能找回这一版的确认单。
	const rule = hub.get('acceptance_pending'), sign = hub.get('acceptance_signoff'), words = controls[hub.chat.language] ?? controls.en;
	const actions = new Map();
	if (rule && hub.count('chat', { id:rule.id, state:'new' })) actions.set(rule.notice, [...(rule.rule ? [`${words.confirm} #${rule.id}`] : []), `${words.discard} #${rule.id}`]);
	if (sign && !sign.said && !rule) actions.set(sign.notice, [`${words.sign} #${sign.id}`]);
	for (const id of actions.keys()) if (!rows.some(row => row.id === id)) rows.push(...hub.list('notices', { id }));
	return [...(offer ? [offer] : []), ...rows].sort((a, b) => a.id - b.id).map(({ id, kind, text, issue, at }) => ({ id, kind, text, issue, at, ...(kind === 'proposal' ? { proposal: pending.id } : {}), ...(actions.has(id) ? {options:actions.get(id)} : {}) }));
}

export function viewOf(hub) {
	const { language } = hub.chat, pending = hub.pendingProposal(), draft = hub.get('acceptance_draft');
	return {
		goals: hub.list('goals').map(({ id, text, state, at }) => ({ id, text, state, at })), tasks: hub.list('wbs').map((leaf) => taskOf(hub, leaf, language).view),
		agreements: hub.agreements.active().map(({ id, kind, text, why, applies, by, at }) => ({ id, kind, text, why, applies, by, at })), proposal: pending ? { id: pending.id, text: pending.text, goals: pending.goals, at: pending.at, ...(draft?.proposal === pending.id ? { acceptance: draft.points } : {}) } : null, waiting: waitingFor(hub),
		queue: hub.chat.unheard().map(({ id, ref, text, files, at, state, now }) => ({ id, ref, text, files: files ?? [], at, state: state === 'taken' ? 'working' : now ? 'now' : 'waiting' })), sessions: hub.runs.latest().map((row) => ({ ...row, running: row.running === 1 })),
	};
}

/** 一条任务从头到尾。没有这一条，是 null。 */
export function storyOf(hub, id) {
	const leaf = hub.leaf(id), { language } = hub.chat; if (!leaf) return null;
	const { view, issue, steps } = taskOf(hub, leaf, language), text = (what) => render(what, language);
	return {
		...view, history: steps.map(words), sessions: issue ? sessionsOf(hub, { issue: issue.id }) : [],
		attempts: issue ? hub.list('attempts', { issue: issue.id }).map((row) => ({ n: row.n, at: row.at, model: row.model, approach: row.approach, before: text(describe(row.before)), after: text(describe(row.after)), output: row.after?.output ?? '', verdict: row.verdict, commit: row.sha, notes: text(row.note ?? []), current: row.epoch === issue.epoch })) : [],
	};
}

/** 开过的会话，新的在前。问模型的选择题也在里面，它没有会话可看，只有用量。 */
export function sessionsOf(hub, where = {}) {
	const leaves = new Map(hub.list('issues').map((row) => [row.id, row.leaf]));
	return hub.list('runs', where).reverse().map(({ ref, member, role, kind, issue, model, at, ms, steps, input, output, cached, outcome }) => ({ ref, member, role, kind, task: leaves.get(issue) ?? null, model, at, ms, steps, input, output, cached, outcome }));
}
