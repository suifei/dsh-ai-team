import { ERRORS, fail } from './errors.js';
import { ids } from './ids.js';

/** The 12 closed inbox types from 02 FR-028. */
export const INBOX_TYPES = new Set([
	'mention',
	'assigned',
	'handoff',
	'review_requested',
	'review_result',
	'task_blocked',
	'dependency_cleared',
	'member_stalled',
	'project_recovered',
	'followed_task_update',
	'decision_required',
	'stale_reply_rejected',
]);

export const DECISION_TYPES = new Set(['decision_required']);

export function hasDecisionQuestions(item) {
	return Array.isArray(item?.ref?.questions) && item.ref.questions.length > 0;
}

function decisionText(ref) {
	const questions = Array.isArray(ref.questions) ? ref.questions : [];
	return [ref.title, ...questions.flatMap(question => typeof question === 'string' ? [question] : [
		question?.text, question?.recommendation, question?.blocking,
		...(Array.isArray(question?.options) ? question.options : []),
	])].filter(value => typeof value === 'string').join('\n');
}

// 旧版普通项目没有记录决策类型。推荐选项不能授予权限、提供缺失的连接参数
// 或证明线上事实。单纯的只读分工、复核已有记录仍可由 PMO 决定。
const REOPEN_TASK = /(?:重开|重新打开|撤销验收)[^，。；！？\n]{0,12}#\d+|#\d+[^，。；！？\n]{0,12}(?:重开|重新打开|撤销验收)/;
const REQUEST_PUSH = /(?:指定|请|授权|批准|需要)[^，。；！？\n]{0,16}(?:实际推送|执行推送|手动推送|推送到远端|写入远端|更新远端|git\s+push\b)/i;
const REQUEST_RECEIPT = /(?:提供|回报|等待|返回|补充)[^，。；！？\n]{0,12}(?:推送|远端更新)(?:成功|执行|操作)?的?回执/;
const REMOTE_CHANGE = /强制推送|强推(?:到|至|远端|分支)|(?:重写|改写|覆写|清除)[^，。；！？\n]{0,24}(?:远端|提交历史|历史记录|git\s*历史)|force[- ]?push|git\s+push\b[^\n]{0,80}--force|rewrite (?:the )?(?:remote |git )?history/i;
const ACCESS_INPUT = /(?:提供|指定|补充|告知|哪个|哪一个|请给出)[^，。；！？\n]{0,24}(?:ssh\b|主机别名|登录入口|连接入口|授权入口|登录方式|服务器地址|访问凭据)|(?:provide|supply|which)\b[^\n.?!]{0,32}\b(?:ssh|host alias|credentials)\b/i;
const ENVIRONMENT_FACT = /(?:正式环境|生产环境|线上环境|生产服务器|远端仓库)[^，。；！？\n]{0,20}(?:是否|有没有|有无|如何|哪种|怎么)(?:已|实际|自动|会|在)?(?:配置|启用|开启|部署|发布|触发|接入|连接)|(?:是否|会不会)[^，。；！？\n]{0,16}(?:触发部署|自动部署|联动部署)|\b(?:does|is|has)\b[^\n.?!]{0,30}\bproduction\b[^\n.?!]{0,30}\b(?:deploy\w*|configured|enabled)\b/i;

export function requiresHumanDecision(ref, task) {
	if (task?.irreversible || ref?.humanOnly === true || ref?.decisionType === 'human' || ref?.purpose === 'git-baseline') return true;
	if (!ref || ref.blueprintDecision) return false;
	const text = decisionText(ref);
	return REOPEN_TASK.test(text) || REQUEST_PUSH.test(text) || REQUEST_RECEIPT.test(text)
		|| REMOTE_CHANGE.test(text) || ACCESS_INPUT.test(text) || ENVIRONMENT_FACT.test(text);
}

/** 仅在提问时关联唯一在办卡。项目级答复仍只发给原提问人，不写入任务讨论。 */
export function relatedDecisionTaskId(ref, tasks) {
	const text = decisionText(ref);
	const numbers = new Set();
	for (const match of text.matchAll(/(?<![\w#/])#([1-9]\d*)(?!\w)/g)) {
		const prefix = text.slice(Math.max(0, match.index - 20), match.index);
		if (/(?:thread|issue|PR|回帖|消息|讨论)[ \t　]*$/i.test(prefix)) continue;
		numbers.add(Number(match[1]));
	}
	if (!numbers.size) return null;
	const matches = Object.values(tasks).filter(task =>
		!task.tombstone && task.status === 'in_progress' && numbers.has(task.number));
	return matches.length === 1 ? matches[0].id : null;
}

/** PMO can only answer an unread questionnaire within its existing authority. */
export function isAutoAnswerCandidate(item, project, tasks) {
	return item?.type === 'decision_required' && item.state === 'unread'
		&& hasDecisionQuestions(item) && (!project?.blueprint || item.ref.blueprintDecision === true)
		&& !requiresHumanDecision(item.ref, tasks?.[item.ref.taskId ?? item.ref.relatedTaskId]);
}

/** Progress reports mentioning Human are not actionable decisions. */
export function isInformationalThreadMention(item) {
	return item?.ref?.category === 'thread_mention' && !hasDecisionQuestions(item);
}

/**
 * Create one inbox item. It points at a source object; it is not a copy of the
 * message body (the reader pulls the source on demand).
 */
export function createInboxItem(input, options = {}) {
	if (typeof input.memberId !== 'string' || input.memberId === '') fail(ERRORS.INVALID_ARGUMENT, 'memberId is required');
	if (!INBOX_TYPES.has(input.type)) fail(ERRORS.INVALID_ARGUMENT, `unknown inbox type: ${String(input.type)}`);
	if (input.ref === undefined || input.ref === null) fail(ERRORS.INVALID_ARGUMENT, 'ref is required');
	const requiresDecision = input.requiresDecision ?? DECISION_TYPES.has(input.type);
	return {
		id: input.id ?? ids.inbox(),
		memberId: input.memberId,
		type: input.type,
		ref: input.ref,
		requiresDecision,
		state: 'unread',
		createdAt: options.at ?? Date.now(),
		ackedAt: null,
		disposition: null,
	};
}

/**
 * Acknowledge one item. Decision items may be marked read but cannot be marked
 * done without an explicit decision; they can never be bulk-acked.
 */
export function ackInboxItem(item, input, options = {}) {
	if (item.state === 'resolved' || item.state === 'dismissed' || item.state === 'superseded') return item;
	const disposition = input.disposition ?? 'read';
	if (disposition !== 'read' && disposition !== 'done' && disposition !== 'dismiss') {
		fail(ERRORS.INVALID_ARGUMENT, 'disposition must be read, done or dismiss');
	}
	if (item.requiresDecision && disposition === 'done' && input.decision === undefined) {
		fail(ERRORS.INVALID_STATE, 'a decision item requires an explicit decision before it can be done', {
			details: { itemId: item.id },
		});
	}
	return {
		...item,
		state: disposition === 'done' ? 'resolved' : disposition === 'dismiss' ? 'dismissed' : 'read',
		disposition,
		decision: input.decision ?? null,
		ackedAt: options.at ?? Date.now(),
	};
}

/** Bulk read only touches non-decision items; decision items stay unread. */
export function markAllRead(items, options = {}) {
	let changed = 0;
	const next = items.map((item) => {
		if (item.state !== 'unread' || item.requiresDecision) return item;
		changed += 1;
		return { ...item, state: 'read', disposition: 'read', ackedAt: options.at ?? Date.now() };
	});
	return { items: next, changed };
}

/** Five fixed Human-inbox groups, in product order. */
export function inboxGroup(item) {
	if (item.requiresDecision) return 'needs_decision';
	if (item.type === 'review_requested') return 'needs_review';
	if (item.type === 'mention') return 'mentions';
	if (item.type === 'followed_task_update') return 'following';
	if (item.type === 'member_stalled' || item.type === 'project_recovered' || item.type === 'task_blocked') return 'failures';
	return 'other';
}
