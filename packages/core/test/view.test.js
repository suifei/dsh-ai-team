/** 给界面看的内容：任务走到哪一步、谁审的、为什么卡住、什么在等人类。直接拿任务库来看，不开会话。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hub } from '../deps/hub.js';
import { msg, render } from '../lib/messages.js';
import { sessionsOf, storyOf, viewOf } from '../lib/view.js';

const HEAD = 'a'.repeat(40), SHA = 'b'.repeat(40), bad = { pass: false, stage: 2, failed: 2, total: 5, names: ['一', '二'], output: '2 failing' }, good = { pass: true, stage: 3, failed: 0, total: 5, names: [], output: '5 passing' };
/** 每次看表都过了一毫秒。 */
function center(...leaves) {
	let now = 1_000_000_000; const hub = new Hub(':memory:', { now: () => (now += 1), render, language: () => 'zh', quiet: ['delivered'] }), more = (id, fields = {}) => ({ id, goal: 'G1', title: id, accept: '检查通过', ...fields });
	hub.confirm(hub.propose('示例', [{ id: 'G1', text: '目标' }])); hub.saveWbs({ goals: ['G1'], leaves: leaves.map((row) => typeof row === 'string' ? more(row) : more(row.id, row)), confirm: 1 }); hub.myWork('A'); hub.claim('A');
	return { hub, task: (id) => viewOf(hub).tasks.find((row) => row.id === id), hand: (id, how = {}) => hub.submit('A', id, { mode: 'code', head: HEAD, note: '写好了', ...how }), judge: (id, how) => hub.verdict('Q', id, { head: hub.dispatch('Q').head, agreed: hub.agreements.live, ...how }) };
}

test('一条任务：没发布、做着、打回、通过、合并，每个时候界面看到的都对得上', () => {
	const { hub, task, hand, judge } = center('T1', { id: 'T2', deps: ['T1'] }), short = (id) => { const row = task(id); return [row.status, row.owner, row.reviewer, row.approved, row.round, row.commit]; };
	assert.deepEqual([short('T2'), task('T2').number, task('T2').created, task('T2').claimed], [['planned', null, null, null, 0, null], null, null, null]); assert.deepEqual(short('T1'), ['claimed', 'A', null, null, 0, null]); assert.ok(task('T1').claimed > task('T1').created); assert.deepEqual(task('T1').comments, []);
	hand(1); hub.dispatch('Q'); assert.deepEqual(short('T1'), ['in_review', 'A', 'Q', null, 0, null]); hub.undispatch('Q', 1); judge(1, { pass: false, problems: '少一个测试' }); assert.deepEqual(short('T1'), ['changes_requested', 'A', null, null, 1, null]); const { claimed } = task('T1');
	hand(1); judge(1, { pass: true }); assert.deepEqual(short('T1'), ['merging', 'A', null, 'Q', 1, null]); hub.merged(1, SHA); assert.deepEqual(short('T1'), ['done', 'A', null, 'Q', 1, SHA]); assert.equal(task('T1').claimed, claimed); assert.ok(task('T1').closed > claimed);
	assert.deepEqual(task('T1').comments.map((row) => [row.step, row.role, row.auto, row.text]), [['submitted', 'agent', false, '写好了'], ['returned', 'qa', false, '少一个测试'], ['submitted', 'agent', false, '写好了'], ['merged', 'system', true, `已合并到主分支，提交 ${SHA.slice(0, 10)}。`]]);
	hub.publish(); hub.claim('A'); hand(2, { mode: 'solved', note: '早就好了' }); judge(2, { pass: true, note: '看过了' }); assert.deepEqual(short('T2'), ['done', 'A', null, 'Q', 0, HEAD], '早就解决了的，写当时那个提交');
});

test('卡住的说得出原因，解开以后就没有了；要求改过，以前的尝试还看得到，但是不作数', () => {
	const { hub, task, hand } = center('T1', 'T2'), tried = (verdict, after, more = {}) => hub.recordAttempt({ issue: 1, epoch: hub.issue(1).epoch, model: 'm1', approach: '换个写法', verdict, before: bad, after, sha: HEAD, ...more });
	tried('same', bad, { note: [msg('left_nothing')] }); tried('worse', { ...bad, failed: 3 }); hub.track(1, { best_score: bad }); assert.deepEqual([task('T1').tries, task('T1').best, task('T1').stuck], [2, '失败 2 项', null]);
	hub.block('A', 1, '接口文档对不上'); assert.deepEqual([task('T1').status, task('T1').stuck], ['blocked', '放弃：接口文档对不上']); hub.say(1, 'pmo', '我看看'); assert.equal(task('T1').stuck, '放弃：接口文档对不上', '后来的留言不是原因');
	hub.resolve(1, { action: 'reopen', note: '照新的文档做' }); assert.deepEqual([task('T1').stuck, task('T1').tries, task('T1').best], [null, 0, null]); hub.claim('A'); tried('solved', good); hand(1); hub.dispatch('Q'); hub.unreviewed(1, msg('review_failed', { why: '断了' })); assert.match(task('T1').stuck, /断了/);
	const story = storyOf(hub, 'T1'); assert.deepEqual(story.attempts.map((row) => [row.n, row.verdict, row.before, row.after, row.output, row.notes, row.commit, row.current]), [[1, 'same', '失败 2 项', '失败 2 项', '2 failing', [render(msg('left_nothing'), 'zh')], HEAD, false], [2, 'worse', '失败 2 项', '失败 3 项', '2 failing', [], HEAD, false], [1, 'solved', '失败 2 项', '全部通过（5 个测试）', '5 passing', [], HEAD, true]]);
	assert.deepEqual(story.history.map((row) => row.step), ['published', 'claimed', 'blocked', null, 'reopened', 'claimed', 'submitted', 'blocked']); assert.equal(story.history[0].text, ''); assert.equal(storyOf(hub, 'T9'), null); const plan = storyOf(hub, 'T2'); assert.deepEqual([plan.attempts, plan.sessions], [[], []]);
});

test('会话和用量：新的在前，选择题只有用量；哪条任务的用计划里的编号写', () => {
	const { hub } = center('T1'), run = (row, more) => { const id = hub.runs.start(row); hub.runs.ref(id, `s${id}`); if (more) hub.runs.end(id, more); }; run({ role: 'pmo', member: 'P', kind: 'talk', model: 'm1' }, { outcome: 'done', steps: 2, input: 100, output: 10, cached: 60, ms: 5 }); hub.runs.choice({ member: 'P', model: 'm1', outcome: 'done', steps: 1, input: 7, output: 1 }); run({ role: 'agent', member: 'A', kind: 'code', issue: 1 });
	assert.deepEqual(sessionsOf(hub).map(({ at, ...row }) => row), [{ ref: 's3', member: 'A', role: 'agent', kind: 'code', task: 'T1', model: null, ms: 0, steps: 0, input: 0, output: 0, cached: 0, outcome: 'running' }, { ref: null, member: 'P', role: 'pmo', kind: 'decide', task: null, model: 'm1', ms: 0, steps: 1, input: 7, output: 1, cached: 0, outcome: 'done' }, { ref: 's1', member: 'P', role: 'pmo', kind: 'talk', task: null, model: 'm1', ms: 5, steps: 2, input: 100, output: 10, cached: 60, outcome: 'done' }]); assert.deepEqual(storyOf(hub, 'T1').sessions.map((row) => row.ref), ['s3']);
});

test('什么在等人类：提案没回答就一直等；提问和做不下去的，他开了口、任务动了、又有会话在做，就不等了', () => {
	const { hub } = center('T1'), waiting = () => viewOf(hub).waiting.map((row) => [row.kind, row.text, row.issue, row.proposal ?? null]), start = () => hub.runs.ref(hub.runs.start({ role: 'pmo', member: 'P', kind: 'integrate' }), 's');
	const ask = (text) => { const id = hub.propose(text, []); hub.chat.notice('proposal', `${text}（提案 #${id}）`); return id; }; assert.deepEqual(waiting(), []);
	hub.chat.hear('做个工具'); assert.equal(ask('一'), 2); assert.equal(ask('二'), 3); hub.chat.notice('question', '用哪种格式？'); hub.chat.notice('kept', '文件保持原样'); assert.deepEqual(waiting(), [['proposal', '二（提案 #3）', null, 3], ['question', '用哪种格式？', null, null]], '被顶掉的提案不算');
	const id = hub.chat.hear('横线'); assert.deepEqual(waiting(), [['proposal', '二（提案 #3）', null, 3]], '话还排着队，也算答过了'); hub.chat.withdraw(id); assert.equal(waiting().length, 2, '收回来了，就是没答'); hub.chat.hear('横线'); hub.confirm(3); assert.deepEqual(waiting(), []);
	hub.block('A', 1, '缺接口'); hub.chat.notice('stalled', '任务 #1 要你决定', 1); hub.chat.notice('stalled', '项目停住了'); assert.deepEqual(waiting().map((row) => row[1]), ['任务 #1 要你决定', '项目停住了']); start(); assert.deepEqual(waiting().map((row) => row[1]), ['任务 #1 要你决定'], '又动起来了'); hub.resolve(1, { action: 'void', note: '不做了' }); assert.deepEqual(waiting(), []);
});
