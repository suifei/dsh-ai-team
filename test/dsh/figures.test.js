/** 界面上的数字和提醒：通过率、验收人、证据、用量、任务经过、等人类回答的事，都从任务中心来，都对得上。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { answerText, CONFIRM, conversation, inboxOf, projectTasks } from '../../lib/dsh/project-view.js';
import { eventsOf, turnsOf } from '../../lib/dsh/task-records.js';
import { deliveryQuality } from '../../lib/host/delivery-quality.js';
import { taskHistory } from '../../lib/host/task-history.js';
import { boardView, projectOverview, quadrantsView } from '../../lib/host/views.js';
import { call, desk } from './desk.js';

const HOUR = 3_600_000, NOW = 100 * 24 * HOUR, SHA = 'a'.repeat(40), member = (id, name, role = '') => [id, { id, name, role, kind: 'agent', status: 'idle' }];
const members = Object.fromEntries([member('m1', '青岚'), member('m2', '玄策'), member('q', '白砚', 'QA'), member('pmo', '墨渊')]);
const step = (name, role, who, at, text = '') => ({ step: name, role, member: who, text, auto: false, round: 0, at });
const row = (id, number, status, more = {}) => ({ id, number, goal: 'G1', deps: [], kind: 'code', setup: false, title: `任务 ${id}`, detail: '说明', accept: '能用', checks: ['npm test'], scope: ['src/'], status, owner: null, reviewer: null, approved: null, round: 0, tries: 0, best: null, stuck: null, commit: null, created: null, claimed: null, updated: null, closed: null, comments: [], ...more });
const view = (...tasks) => ({ goals: [{ id: 'G1', text: '目标' }], tasks, waiting: [], queue: [], sessions: [] });

test('任务卡：谁审的、一次通过没有、凭什么算做完、卡在哪，都从走过的每一步来', () => {
	const at = NOW - HOUR, { tasks } = projectTasks(view(
		row('T1', 1, 'done', { owner: '青岚', approved: '白砚', round: 0, best: '全部通过（5 个测试）', commit: SHA, created: at - 9 * 60_000, claimed: at - 8 * 60_000, updated: at, closed: at, comments: [step('submitted', 'agent', '青岚', at - 3, '写好了'), step('approved', 'qa', '白砚', at - 2, '逐条看过'), step('merged', 'system', null, at, '已合并')] }),
		row('T2', 2, 'done', { owner: '玄策', approved: '白砚', round: 1, commit: SHA, created: at, claimed: at - 20 * 60_000, updated: at, closed: at, comments: [step('submitted', 'agent', '玄策', at - 5, '第一次'), step('returned', 'qa', '白砚', at - 4, '少一个测试'), step('submitted', 'agent', '玄策', at - 3, '第二次')] }),
		row('T3', 3, 'claimed', { owner: '青岚', tries: 3, best: '失败 2 项' }), row('T4', 4, 'blocked', { owner: '青岚', stuck: '放弃：缺接口', best: '失败 1 项' }), row('T5', 5, 'changes_requested', { owner: '玄策', round: 1, comments: [step('returned', 'qa', '白砚', at, '还差一点'), step(null, 'agent', '玄策', at + 1, '在改')] }),
		row('T6', 6, 'merging', { owner: '玄策', approved: '白砚' }), row('T7', 7, 'in_review', { owner: '青岚', reviewer: '白砚', round: 1 }), row('T8', null, 'planned', { deps: ['T3'] }), row('T9', 9, 'done', { kind: 'reply', owner: '青岚', approved: '白砚', closed: at, comments: [step('submitted', 'agent', '青岚', at, '用文件存')] }),
	), members, 'pmo'), state = { tasks, members, humanMemberId: 'mem_human', inbox: {}, threads: {}, stream: [] };
	assert.deepEqual(Object.values(tasks).map((task) => [task.number, task.status, task.reviewRound, task.reviewerId]), [[1, 'done', 1, 'q'], [2, 'done', 2, 'q'], [3, 'in_progress', 0, null], [4, 'in_progress', 0, null], [5, 'in_progress', 1, null], [6, 'pending_acceptance', 1, 'q'], [7, 'pending_acceptance', 2, 'q'], ['T8', 'pending', 0, null], [9, 'done', 1, 'q']]);
	const board = boardView(state), card = (id) => Object.values(board.columns).flat().find((one) => one.id === `core_${id}`), overview = projectOverview(state, board, NOW);
	assert.deepEqual(card('T1').submission, { summary: '写好了', evidence: [{ label: '逐条看过', ref: '' }, { label: '全部通过（5 个测试）', ref: '' }, { label: '主分支上的提交', ref: SHA }] }); assert.deepEqual([card('T1').acceptedBy, card('T1').evidenceCount, card('T1').gitIntegration], ['白砚', 3, { state: 'integrated', error: null, commit: SHA }]);
	assert.deepEqual([card('T2').submission.summary, card('T9').submission, card('T9').gitIntegration], ['第二次', { summary: '用文件存', evidence: [] }, undefined]); assert.deepEqual(card('T6').gitIntegration, { state: 'queued', error: null }); assert.equal(card('T7').reviewTargetName, '白砚'); assert.deepEqual([card('T5').changesRequested, tasks.core_T5.lastReview.note, tasks.core_T5.lastReview.reviewerId], [true, '还差一点', 'q']);
	assert.deepEqual(['T1', 'T3', 'T4'].map((id) => { const { state: now, tries, best, stuck } = card(id).work; return [now, tries, best, stuck]; }), [['done', 0, null, null], ['claimed', 3, '失败 2 项', null], ['blocked', 0, '失败 1 项', '放弃：缺接口']], '做完的不再说最佳成果');
	assert.deepEqual([overview.accepted, overview.sampleSize, overview.firstPass, overview.cycleSamples, overview.medianMinutes], [3, 3, 2, 2, 14]); assert.deepEqual(overview.collaboration.map((one) => [one.memberId, one.deliveries, one.reviews]), [['m1', 2, 0], ['m2', 1, 0], ['q', 0, 3], ['pmo', 0, 0]]); assert.deepEqual(overview.evidenceTaskIds.sort(), ['core_T1', 'core_T2']);
});

test('等着人类的，进收件箱，标在说它的那一句上；回答写成他会说的话，写明答的是哪一件', () => {
	const waiting = [{ id: 7, kind: 'proposal', text: '# 方案\n用 JSON 存', issue: null, at: 5, proposal: 3 }, { id: 8, kind: 'question', text: `用哪种格式？${'很长'.repeat(60)}`, issue: null, at: 6 }, { id: 9, kind: 'stalled', text: '任务 #2 做不下去', issue: 2, at: 7 }, { id: 10, kind: 'stalled', text: '项目停住了\n原因：没有计划', issue: null, at: 8 }], now = { ...view(row('T1', null, 'planned'), row('T2', 2, 'blocked')), waiting }, inbox = inboxOf(now, 'mem_human');
	assert.deepEqual(Object.values(inbox).map((item) => [item.id, item.ref.core, item.ref.title.slice(0, 20), item.ref.taskId, item.ref.questions[0].options]), [['core_7', 'proposal', '方案等你确认（提案 #3）', undefined, [CONFIRM]], ['core_8', 'question', `用哪种格式？${'很长'.repeat(7)}`, undefined, undefined], ['core_9', 'stalled', '任务 #2 做不下去', 'core_T2', undefined], ['core_10', 'stalled', '项目停住了', undefined, undefined]]); assert.ok(inbox.core_8.ref.title.length <= 81); assert.equal(inbox.core_8.ref.questions[0].text, waiting[1].text, '原文不缩短');
	const quadrants = quadrantsView({ tasks: {}, members, inbox, humanMemberId: 'mem_human' }, { now: 10, project: { id: 'p', pmoAuto: true } }); assert.deepEqual([quadrants.q1.count, quadrants.q1.inboxIds.length], [4, 4], '都算“需要你处理”，不会替他回答');
	assert.deepEqual([answerText(waiting[0], CONFIRM), answerText(waiting[0], `${CONFIRM}\n文件名用英文`), answerText(waiting[0], '改用 CSV'), answerText(waiting[2], '跳过它'), answerText(waiting[3], '先放着'), answerText({ ...waiting[1], text: '用哪种格式？\n1. JSON' }, '横线')], ['确认提案 #3', '确认提案 #3\n文件名用英文', '关于提案 #3：改用 CSV', '关于任务 #2：跳过它', '关于“项目停住了”：先放着', '关于“用哪种格式？”：横线']);
	const said = (seq, notice) => ({ seq, id: `t${seq}`, kind: 'milestone', ...(notice ? { notice } : {}) }); assert.deepEqual(conversation([said(1, 6), said(2, 7), said(3), said(4, 8)], [], waiting).stream.map((line) => line.ask ?? null), [null, { id: 'core_7', kind: 'proposal', proposal: 3 }, null, { id: 'core_8', kind: 'question' }]); assert.equal(conversation([said(1, 7)], []).stream[0].ask, undefined);
});

/** 一条打回过一次、合并失败过一次的，一条交答复的，一条卡住的，加一条升级以前的旧任务。 */
function history() {
	const t = (minutes) => NOW - 10 * HOUR + minutes * 60_000, base = { deps: [], attempts: [], commit: null };
	const stories = [
		{ ...base, id: 'T1', title: '任务 T1', status: 'done', commit: SHA, history: [step('published', 'system', null, t(0)), step('claimed', 'agent', '青岚', t(1)), step('submitted', 'agent', '青岚', t(10), '写好了'), step('returned', 'qa', '白砚', t(14), '少一个测试'), step('submitted', 'agent', '青岚', t(20), '补上了'), step('approved', 'qa', '白砚', t(26), '看过了'), step('returned', 'system', null, t(27), '合并不进去'), step('submitted', 'agent', '青岚', t(30), '接上主分支'), step('approved', 'qa', '白砚', t(33)), step('merged', 'system', null, t(35), '已合并')],
			attempts: [{ n: 1, at: t(9), model: 'm1', approach: '直接写', before: '失败 2 项', after: '全部通过（5 个测试）', output: 'ok', verdict: 'solved', commit: SHA, notes: [], current: true }] },
		{ ...base, id: 'T2', title: '任务 T2', status: 'done', deps: ['T1'], history: [step('published', 'system', null, t(36)), step('claimed', 'agent', '玄策', t(36)), step('submitted', 'agent', '玄策', t(40), '用文件存'), step(null, 'handoff', '玄策', t(41), '笔记'), step('approved', 'qa', '白砚', t(50), '同意')] },
		{ ...base, id: 'T3', title: '任务 T3', status: 'blocked', history: [step('published', 'system', null, t(36)), step('claimed', 'agent', '青岚', t(37)), step('blocked', 'agent', '青岚', t(60), '缺接口'), step(null, 'pmo', null, t(61), '我看看')] },
	];
	const run = (minutes, who, role, kind, task, steps, input, output, cached, outcome = 'done') => ({ ref: `s${minutes}`, member: who, role, kind, task, model: 'm1', at: t(minutes), ms: 60_000, steps, input, output, cached, outcome });
	const sessions = [run(1, '青岚', 'agent', 'code', 'T1', 10, 1000, 100, 600), run(11, '白砚', 'qa', 'review', 'T1', 4, 400, 40, 0), run(34.9, '白砚', 'qa', 'review', 'T1', 1, 50, 5, 0), run(38, '玄策', 'agent', 'reply', 'T2', 2, 200, 20, 100), run(-5, '墨渊', 'pmo', 'talk', null, 3, 300, 30, 0), run(62, '墨渊', 'pmo', 'blocked', null, 5, 0, 0, 0), run(63, '青岚', 'agent', 'code', 'T3', 0, 0, 0, 0, 'running'), run(64, '墨渊', 'pmo', 'integrate', null, 0, 0, 0, 0, 'down'), { ...run(65, '墨渊', 'pmo', 'decide', null, 1, 7, 1, 0), ref: null }].reverse();
	const tasks = { old: { id: 'old', number: 9, title: '旧任务', status: 'done', createdAt: t(-60), acceptedAt: t(-30) }, core_T1: { id: 'core_T1', number: 1, title: '任务 T1', status: 'done', createdAt: t(0), acceptedAt: t(35) }, core_T2: { id: 'core_T2', number: 2, title: '任务 T2', status: 'done', createdAt: t(36), acceptedAt: t(50) }, core_T3: { id: 'core_T3', number: 3, title: '任务 T3', status: 'in_progress', createdAt: t(36) } };
	return { t, stories, sessions, state: { tasks, members, projects: { p: { ownerMemberId: 'pmo' } } } };
}

test('交付质量：退回率、等验收多久、每条任务用了多少，和手算的一样；升级以前的旧任务一起算', () => {
	const { t, stories, sessions, state } = history(), old = [['task/created', -60], ['task/submitted', -40], ['task/accepted', -30]].map(([type, at], n) => ({ type, at: t(at), seq: n + 1, id: `evt_${n}`, payload: { taskId: 'old' } }));
	const report = deliveryQuality(state.tasks, [...old, ...stories.flatMap((story) => eventsOf(story, state, 'p'))], { turns: turnsOf(sessions), available: true, read: 9, missing: 0, failed: 0 }, NOW), { week } = report;
	assert.deepEqual([week.accepted, week.submitted, week.returned, week.pending, week.reworkRate], [3, 5, 2, 0, 0.4], '交了五次：退回两次，一次是程序合并不进去'); assert.deepEqual([week.firstSubmitted, week.firstReviewed, week.firstWaitMs / 60_000], [3, 3, 10], '首次等了 10、4、10 分钟');
	assert.deepEqual(week.rows.map((one) => [one.id, one.submissions, one.returns, one.steps, one.input, one.output, one.firstWaitMs / 60_000]), [['core_T2', 1, 0, 2, 100, 20, 10], ['core_T1', 3, 2, 15, 850, 145, 4], ['old', 1, 0, 0, null, null, 10]], '审完就合并：最后那次审查的用量也算在内'); assert.equal(week.covered, 2);
	assert.deepEqual(week.usage.project, { steps: 21, input: 1257, output: 196, cached: 700, total: 2153 }); assert.deepEqual([week.missingUsageSteps, report.lifetime.missingUsageSteps], [5, 5], '有步数没有用量的，写明缺了几步');
	assert.deepEqual(Object.entries(week.usage.reasons).map(([key, one]) => [key, one.steps, one.total]).sort(), [['decide', 1, 8], ['talk', 3, 330]]); assert.deepEqual(week.usage.bySession.talk.map((one) => one.sessionId), ['s-5']); assert.equal(week.usage.bySession.decide, undefined, '选择题没有会话可看');
	assert.deepEqual(report.lifetime.coordination.map((one) => [one.id, one.elapsedMs / 60_000, one.tokens, one.submissions]), [['old', 30, null, 1], ['core_T3', 564, null, 0], ['core_T2', 14, 220, 1], ['core_T1', 35, 1595, 3]]);
});

test('任务经过：每一步、每次尝试、留言都在，先后不乱；合进主分支才算通过，不用合并的审过就算', () => {
	const { stories, state } = history(), read = (n) => taskHistory(eventsOf(stories[n], state, 'p'), state, `core_${stories[n].id}`);
	const one = read(0); assert.deepEqual(one.map((event) => [event.type, event.activity ?? null, event.author]), [['task/created', null, null], ['task/claimed', null, '青岚'], ['task/attempted', null, null], ['task/submitted', 'submitted', '青岚'], ['task/changes-requested', 'returned', '白砚'], ['task/submitted', 'submitted', '青岚'], ['review/approved', null, '白砚'], ['task/changes-requested', 'returned', null], ['task/submitted', 'submitted', '青岚'], ['review/approved', null, '白砚'], ['task/accepted', 'accepted', null]]);
	assert.deepEqual([one[2].attempt.approach, one[2].attempt.after, one[2].evidence[0].ref, one[4].text, one[4].submissionId, one.at(-1).evidence[0].ref], ['直接写', '全部通过（5 个测试）', SHA, '少一个测试', one[3].id, SHA]); assert.deepEqual(one.map((event) => event.seq), one.map((_event, n) => n + 1)); assert.equal(new Set(one.map((event) => event.id)).size, one.length);
	assert.deepEqual(read(1).map((event) => [event.type, event.handoff ?? false]), [['task/created', false], ['task/claimed', false], ['task/submitted', false], ['thread/posted', true], ['task/accepted', false]]); assert.deepEqual(read(1)[0].relatedTasks, ['core_T1']); assert.deepEqual(read(2).map((event) => [event.type, event.author, event.text]).slice(2), [['task/blocked', '青岚', '缺接口'], ['thread/posted', '墨渊', '我看看']]);
	const old = { ...stories[0], closed: 9, history: [step('claimed', 'agent', '青岚', 1), step('submitted', 'agent', '青岚', 5, '好了')], attempts: [] }; assert.deepEqual(taskHistory(eventsOf(old, state, 'p'), state, 'core_T1').map((event) => [event.type, event.at]), [['task/claimed', 1], ['task/submitted', 5], ['task/accepted', 9]], '更早的版本不记审查和合并，按做完的时间算通过'); assert.equal(eventsOf({ ...old, status: 'merging' }, state, 'p').length, 2);
	const gone = { ...stories[0], status: 'claimed', history: [step('claimed', 'agent', '早就走了的', 1)], attempts: [] }; assert.equal(taskHistory(eventsOf(gone, state, 'p'), state, 'core_T1')[0].author, '早就走了的', '成员表里没有的，写他的名字');
});

test('从界面走一遍：提案和提问进收件箱，按按钮就回答了；数字、经过、用量跟着变；换过的、答过的，再按说得清楚', { timeout: 60_000 }, async (t) => {
	const goals = [{ id: 'G1', text: '加一个常量' }]; let asked = 0, reviews = 0;
	const d = await desk(t, {
		pmo: async (s) => {
			if (/The human has confirmed proposal/.test(s.brief)) { await s.call('set_commands', { build: 'none', test: 'node tests/run.mjs', integration: 'node tests/run.mjs' }); await s.call('save_wbs', { goals: ['G1'], confirm: Number(/set confirm to (\d+)/.exec(s.brief)[1]), leaves: [{ id: 'a', goal: 'G1', title: '常量 a', detail: '写 src/a.mjs', accept: '文件存在', deps: [] }] }); return '开工了。'; }
			if (/# What to do now\nIntegration review\./.test(s.brief)) return s.call('approve_integration', { summary: '没有缺口' });
			if (!/Answer the line marked/.test(s.brief)) return '收到';
			if (/常量放哪/.test(s.brief) && !/关于“常量放哪？”：放 src 里/.test(s.brief)) return '再想想。';
			if (/关于“常量放哪？”：放 src 里/.test(s.brief) && !/Goal G1/.test(s.brief)) { await s.call('propose', { acceptance: [{ goal: 'G1', expect: '现有功能仍可用', verify: '重跑项目回归，全部通过', command: 'node tests/run.mjs' }], text: '加一个常量，放 src 里', goals }); return ''; }
			if (/Goal G1/.test(s.brief)) return '好。';
			asked += 1; await s.call('ask_human', { question: '常量放哪？\n1. src\n2. lib' }); return '';
		},
		agent: async (s) => { s.put({ 'src/a.mjs': `export const n = ${reviews};\n` }); await s.call('check'); await s.call('finish', { approach: '新建文件', note: '好了' }); },
		qa: async (s) => { reviews += 1; await s.call('verdict', reviews === 1 ? { pass: false, problems: [{ where: 'src/a.mjs', now: '没有注释', expect: '写明用途', verify: '打开看' }] } : { pass: true, note: '逐条看过' }); },
	});
	const answer = (itemId, value) => call(d.host, 'POST', 'projects/prj_main/commands', { type: 'decision.answer', payload: { itemId, answers: [{ id: 'reply', value }] } }), open = (now) => now.inbox.filter((item) => item.ref.core), get = async (path) => (await call(d.host, 'GET', `projects/prj_main/${path}`)).body;
	await d.send('stream.post', { body: '加一个常量' }); let now = await d.until((view) => open(view).length === 1, '提问'); const [question] = open(now);
	assert.deepEqual([question.ref.core, question.ref.title, now.inboxUnread, now.quadrants.q1.count], ['question', '常量放哪？', 1, 1]); assert.deepEqual(now.stream.find((line) => line.ask)?.ask, { id: question.id, kind: 'question' }); assert.match((await call(d.host, 'POST', 'projects/prj_main/commands', { type: 'inbox.ack', payload: { itemId: question.id } })).body.error.message, /在等你回答/);
	assert.equal((await answer(question.id, '放 src 里')).status, 200); now = await d.until((view) => open(view)[0]?.ref.core === 'proposal', '提案'); assert.ok(now.stream.some((line) => line.kind === 'human_message' && line.body === '关于“常量放哪？”：放 src 里')); assert.equal(asked, 1);
	const late = await answer(question.id, '放 lib 里'); assert.deepEqual([late.status, /已经不用回答了/.test(late.body.error.message)], [409, true]); const [proposal] = open(now); assert.equal(proposal.ref.proposal, 1);
	assert.equal((await answer(proposal.id, '确认')).status, 200); assert.equal((await answer(proposal.id, '确认')).status, 409, '连按两下，第二下不算'); now = await d.until(d.said('全部目标已完成，可以验收'), '交付'); assert.equal(open(now).length, 0); assert.equal(now.stream.some((line) => line.ask), false); assert.ok(now.stream.some((line) => line.body === '确认提案 #1'));

	const [card] = now.tasks, qa = now.agents.find((one) => one.qa); assert.deepEqual([card.reviewRound, card.acceptedBy, card.evidenceCount, card.submission.evidence[0].label], [2, qa.name, 3, '审查通过：逐条看过']); assert.deepEqual([now.overview.sampleSize, now.overview.firstPass, now.overview.cycleSamples], [1, 0, 1], '打回过一次，不算一次通过'); assert.equal(now.overview.collaboration.find((one) => one.memberId === qa.id).reviews, 1);
	const { week, sessions } = await get('delivery-quality'), mine = d.all.length; assert.deepEqual([week.accepted, week.submitted, week.returned, week.rows[0].submissions, week.missingUsageSteps], [1, 2, 1, 2, 0]); assert.deepEqual([sessions.available, sessions.read], [true, mine]);
	const steps = week.usage.project.steps; assert.deepEqual(week.usage.project, { steps, input: 100 * steps, output: 20 * steps, cached: 400 * steps, total: 520 * steps }); assert.equal(week.rows[0].input, 100 * week.rows[0].steps); assert.ok(week.usage.reasons.talk.steps > 0 && week.usage.unassigned.steps < steps);
	const record = await get(`tasks/${card.id}/events`); assert.deepEqual(record.events.map((event) => event.type), ['task/created', 'task/claimed', 'task/attempted', 'task/submitted', 'task/changes-requested', 'task/attempted', 'task/submitted', 'review/approved', 'task/accepted']); assert.deepEqual(record.sessions.map((one) => [one.member === qa.name, one.kind, one.outcome]), [[true, 'review', 'done'], [false, 'code', 'done'], [true, 'review', 'done'], [false, 'code', 'done']]); assert.ok(record.sessions.every((one) => one.ref && one.steps > 0));
	assert.equal((await call(d.host, 'GET', 'projects/prj_main/tasks/core_没有/events')).status, 404);
	await d.send('stream.post', { body: '顺便看看这条', taskIds: [card.id], parentEventId: now.stream.at(-1).id }); await d.until((view) => view.queue.length === 0 && !view.talking, '答完'); assert.match(d.all.at(-1).brief, /顺便看看这条\n\(about #1\)\n\(in reply to “全部目标已完成/, '挑了哪条任务、接着哪句说的，PMO 看得到');
	const before = [now.overview.accepted, (await get('delivery-quality')).week.accepted]; await d.reopen(); now = await d.until((view) => view.tasks.length > 0, '重开'); assert.deepEqual([now.overview.accepted, (await get('delivery-quality')).week.accepted], before);
});

test('验收声明先显示完整命令，重启仍等本人，收件箱确认只对这一版有效', async t => {
	const d=await desk(t,{pmo:async s=>{assert.match(s.brief,/验收命令/);return '收到。';}});
	const answer=(itemId,value)=>call(d.host,'POST','projects/prj_main/commands',{type:'decision.answer',payload:{itemId,answers:[{id:'reply',value}]}});
	await d.send('stream.post',{body:'验收命令：node --test'});
	const find=now=>now.inbox.find(item=>item.ref?.questions?.[0]?.text.includes('确认验收规则 #'));
	const item=find(await d.until(find,'验收规则确认'));assert.equal(d.all.length,0);
	const {text,options}=item.ref.questions[0];assert.match(text,/node --test/);assert.match(options[0],/^确认验收规则 #\d+$/);
	await d.reopen();assert.equal(find(await d.until(find,'重启后确认')).id,item.id);
	assert.equal((await answer(item.id,options[0])).status,200);await d.until(d.said('收到。'),'原始要求被交给负责人');
	assert.equal((await answer(item.id,options[0])).status,409);assert.equal(d.all.length,1);assert.match(d.all[0].system,/Human acceptance rules/);
});
