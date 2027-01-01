/** 任务从计划到关闭：发布多少、谁能领、领了没动静怎么办、交什么、审什么、记下什么。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hub } from '../index.js';
import { inScope } from '../lib/scope.js';
import { center, finish, GOAL, HEAD, LEAF, LEASE, open, refused } from './kit.js';

const COMMANDS = { build: 'none', test: 'x', integration: 'x' };

test('计划不成立就整批退回：成环、缺依赖；已经发布的不能在计划里改、不能删', () => {
	const { hub } = center(), n = () => hub.count('wbs');
	for (const [leaves, want] of [[[LEAF('T2', { deps: ['T3'] }), LEAF('T3', { deps: ['T2'] })], /^The dependencies form a loop: T2 → T3 → T2$/], [[LEAF('T2', { deps: ['T2'] })], /^The dependencies form a loop: T2 → T2$/], [[LEAF('T2'), LEAF('T3', { deps: ['没有'] })], /^T3 depends on 没有, which does not exist$/]]) { assert.match(refused(() => hub.saveWbs({ leaves })), want); assert.equal(n(), 1); }
	assert.equal(hub.list('goals')[0].extra, 0, '被退回的不计轮次'); hub.myWork('A'); assert.match(refused(() => hub.saveWbs({ change: { T1: { title: 'x' } } })), /^T1 has been published and can no longer be changed here$/); assert.match(refused(() => hub.saveWbs({ drop: ['T1'] })), /^T1 has been published and can no longer be deleted here$/);
});

test('一份确认过的提案只能抵一次，之后再补充就计轮次；目标只写编号，原文取人类确认过的那一份；新的提案顶掉没回答的', () => {
	const { hub } = center(), id = hub.propose('加目标', [{ id: 'G2', text: '第二个' }]), extra = () => hub.list('goals', { id: 'G2' })[0].extra; assert.equal(hub.pendingProposal().id, id); hub.confirm(id); assert.equal(hub.pendingProposal(), undefined);
	hub.saveWbs({ goals: ['G2'], leaves: [LEAF('T2', { goal: 'G2' })], confirm: id }); assert.deepEqual([extra(), hub.list('goals', { id: 'G2' })[0].text], [0, '第二个']); hub.saveWbs({ leaves: [LEAF('T3', { goal: 'G2' })], confirm: id }); assert.equal(extra(), 1); assert.match(refused(() => hub.saveWbs({ goals: ['G3'] })), /Only the human decides on new or changed goals/);
	const old = hub.propose('旧', []), fresh = hub.propose('新', []); assert.match(refused(() => hub.confirm(old)), /^Proposal #3 is no longer waiting for an answer$/); assert.equal(hub.confirm(fresh).text, '新'); assert.deepEqual(hub.list('proposals').map((row) => row.state), ['confirmed', 'confirmed', 'superseded', 'confirmed']);
});

test('什么时候定的都记着：目标是人类点头那一刻，再点一次头就算新的；要求是写下、真的改过的那一刻，状态变了、QA 加了命令、照原样又写一遍的都不算', () => {
	const c = center({ leaves: [LEAF('T1', { detail: '日期用横线' }), LEAF('T2')] }), { hub } = c, START = 1_000_000_000, goal = () => hub.list('goals')[0].at, plan = (id) => hub.leaf(id).at, task = (id) => hub.issue(id).written_at, leaf = (id, fields) => hub.saveWbs({ change: { [id]: fields } }); assert.deepEqual([goal(), plan('T1'), plan('T2')], [START, START, START]);
	c.later(10); const [first, second] = [hub.propose('改一改', [GOAL]), hub.propose('再改一改', [GOAL])]; c.later(10); hub.confirm(second); c.later(10); assert.equal(goal(), START, '还没写进计划'); hub.saveWbs({ goals: ['G1'], confirm: second }); assert.equal(goal(), START + 20, '是点头的时间，不是写进计划的时间'); assert.deepEqual([first, second].map((id) => hub.list('proposals', { id })[0]).map((row) => [row.at, row.settled]), [[START + 10, START + 10], [START + 10, START + 20]]); assert.equal(hub.list('proposals', { id: hub.propose('三', []) })[0].settled, null);
	leaf('T2', { prio: 5, deps: ['T1'] }); leaf('T2', { title: 'T2', checks: [], accept: '检查通过' }); assert.equal(plan('T2'), START, '只调先后，或者照原样又写了一遍'); for (const [n, fields] of [{ detail: '一' }, { checks: ['x'] }, { scope: ['src'] }, { title: '名字' }, { accept: '两样都过' }].entries()) { c.later(1); leaf('T2', fields); assert.equal(plan('T2'), START + 31 + n, JSON.stringify(fields)); }
	c.later(100); hub.myWork('A'); hub.claim('A', 1); assert.deepEqual([hub.issue(1).written_at, hub.issue(1).created_at > START], [START, true], '发布晚，要求还是当初写的'); hub.declare('A', 1, { what: 'tests', reason: '重复了' }); assert.equal(hub.issue(1).declared[0].at, START + 135); hub.submit('A', 1, { mode: 'code', head: HEAD, note: '好了' }); hub.dispatch('Q'); c.later(1); hub.verdict('Q', 1, { head: HEAD, pass: false, problems: '不对', checks: ['node a.js'] }); assert.deepEqual([task(1), hub.issue(1).checks, hub.issue(1).updated_at], [START, ['node a.js'], START + 136]);
	const stuck = (set) => { hub.block('A', 1, '说不清'); c.later(1); hub.resolve(1, { action: 'reopen', note: '再来', set }); hub.claim('A', 1); return task(1); }; assert.equal(stuck({}), START); assert.equal(stuck({ detail: '日期用横线', checks: ['node a.js'] }), START); assert.equal(stuck({ detail: '日期用斜杠' }), START + 139); assert.equal(plan('T1'), START, '计划里的那份没有改');
});

test('项目的每一项设置都知道是什么时候定成现在这样的：照原样又设一遍的不算；没有这一项的是空', () => {
	const c = center(), { hub } = c, START = 1_000_000_000, was = hub.commands; assert.deepEqual([hub.since('commands'), hub.since('没有这一项')], [START, null]);
	c.later(5); hub.setCommands({ ...was }); hub.set('team', { a: 1 }); assert.deepEqual([hub.since('commands'), hub.since('team')], [START, START + 5]); c.later(5); hub.setCommands({ ...was, test: 'node --test' }); hub.set('team', { a: 1 }); assert.deepEqual([hub.since('commands'), hub.since('team')], [START + 10, START + 5]); hub.set('team', { a: 2 }); assert.equal(hub.since('team'), START + 10);
});

test('按产能发布：在线的人 × 每人几条，待审的不占；优先级高的先发；领多少由这边算，多要也没用', () => {
	const { hub } = center({ leaves: Array.from({ length: 20 }, (_, k) => LEAF(`L${k}`, { prio: k === 19 ? 9 : 0 })) }), total = () => hub.count('issues'); assert.equal(total(), 0, '没人在线，先不发'); hub.myWork('A'); assert.equal(total(), 3); hub.myWork('B'); assert.equal(total(), 6); assert.equal(hub.issue(1).leaf, 'L19');
	const got = hub.claim('A', 99); assert.deepEqual(got, [1, 2, 3]); assert.deepEqual(hub.claim('A'), []); hub.submit('A', 1, { mode: 'code', head: HEAD, note: '好了' }); assert.deepEqual(hub.myWork('A').map((row) => row.id), [2, 3]); assert.equal(total(), 7); assert.deepEqual(hub.claim('A', 5), [4]); hub.offline('B'); hub.offline('B'); hub.publish(); assert.equal(total(), 7, '人走了，不再多发');
});

test('留给谁的任务：他先领自己的，哪怕优先级低；他在线别人就领不到，不在了谁都能领；没写的谁有空谁领；发布以后、卡住重开的时候都能换人', () => {
	const { hub, later } = center({ quota: 1, leaves: [LEAF('T1', { prio: 9 }), LEAF('T2', { who: ' B ' }), LEAF('T3', { who: 'C', prio: 9 }), LEAF('T4')] }), leafOf = (ids) => ids.map((id) => hub.issue(id).leaf), who = (id) => [hub.leaf(id).who, hub.issueOf(id)?.who];
	hub.myWork('A'); hub.myWork('B'); assert.deepEqual([who('T1'), who('T2'), who('T3')], [[null, null], ['B', undefined], ['C', 'C']], '两个人各一条：先发的是优先级高的两条，C 不在，留给他的也算谁都能做的');
	hub.saveWbs({ change: { T2: { prio: 10 } } }); assert.deepEqual(leafOf(hub.claim('A')), ['T1'], '同样高的，先来先领'); assert.deepEqual(hub.claim('B').length, 1); assert.equal(hub.issueOf('T3').owner, 'B', 'C 不在，B 就能领');
	const next = center({ quota: 3, leaves: [LEAF('T1', { prio: 9 }), LEAF('T2', { who: 'B' }), LEAF('T3', { who: 'A' })] }); next.hub.myWork('A'); next.hub.myWork('B');
	assert.deepEqual(next.hub.claim('B', 1).map((id) => next.hub.issue(id).leaf), ['T2'], '自己的在前，哪怕别的优先级高'); assert.deepEqual(next.hub.claim('B').map((id) => next.hub.issue(id).leaf), ['T1'], '留给 A 的不碰'); assert.deepEqual(next.hub.claim('B'), []);
	next.hub.offline('A'); assert.deepEqual(next.hub.claim('B').map((id) => next.hub.issue(id).leaf), ['T3'], 'A 离开了，谁都能领');
	const moved = next.hub.issueOf('T3').id, before = next.hub.issue(moved).written_at; next.later(1000); next.hub.block('B', moved, '不会'); next.hub.resolve(moved, { action: 'reopen', note: '换个人', set: { who: 'A' } }); next.hub.myWork('A');
	assert.deepEqual([next.hub.issue(moved).who, next.hub.claim('B'), next.hub.claim('A'), next.hub.issue(moved).written_at], ['A', [], [moved], before], '换了人，要求没有变');
	next.hub.block('A', moved, '也不会'); next.hub.resolve(moved, { action: 'reopen', note: '谁都行', set: { who: '' } }); assert.equal(next.hub.issue(moved).who, null); later(0);
});
test('留给一个人的任务再多，也不占着别人的名额：他手上够了就先不发', () => {
	const { hub } = center({ quota: 2, leaves: [...['T1', 'T2', 'T3', 'T4', 'T5'].map((id) => LEAF(id, { who: 'A', prio: 5 })), LEAF('T6'), LEAF('T7')] }), out = () => hub.list('issues', { status: ['open', 'claimed'] }).map((row) => row.leaf);
	hub.myWork('A'); hub.myWork('B'); assert.deepEqual(out(), ['T1', 'T2', 'T6', 'T7'], '一共四个名额，A 占两个'); assert.equal(hub.claim('A').length, 2); assert.equal(hub.claim('B').length, 2);
	finish(hub, hub.issueOf('T1').id); hub.publish(); assert.deepEqual(out(), ['T2', 'T6', 'T7', 'T3'], '做完一条，补一条'); hub.offline('A'); hub.publish(); assert.equal(out().length, 4, 'A 走了，名额少了，已经发的不收回');
});
test('任务的编号接着以前在别处编过的往下排：说了更小的也不往回走；说得不对就退回，什么都不变', () => {
	const { hub } = center({ quota: 1, leaves: ['T1', 'T2', 'T3', 'T4'].map((id) => LEAF(id)) }), ids = () => hub.list('issues').map((row) => row.id), next = () => { hub.myWork('A'); finish(hub, hub.claim('A')[0]); hub.publish(); return ids(); };
	hub.numberFrom(8); hub.publish(); hub.myWork('A'); assert.deepEqual(ids(), [8]); assert.equal(hub.issueOf('T1').id, 8); hub.numberFrom(3); assert.deepEqual(next(), [8, 9]); hub.numberFrom(10); assert.deepEqual(next(), [8, 9, 10]); hub.numberFrom(20); assert.deepEqual(next(), [8, 9, 10, 20]);
	for (const bad of [0, -1, 1.5, NaN, '7', null]) assert.match(refused(() => hub.numberFrom(bad)), /whole number greater than 0/); assert.deepEqual(hub.history(8).map((row) => row.step).slice(0, 2), ['published', 'claimed']);
});

test('登记了项目命令，要跑得通才发布编程任务，先发的只有负责修好它的；没登记的不受影响；答复类的也不受影响', () => {
	const c = center({ leaves: [LEAF('普通'), LEAF('修命令', { setup: true }), LEAF('写方案', { kind: 'reply' })] }), { hub } = c, seen = () => hub.list('issues').map((row) => row.leaf); hub.commandsVerified(false, 'npm test: not found'); hub.myWork('A'); assert.deepEqual(seen(), ['修命令', '写方案']); assert.equal(hub.get('commands_detail'), 'npm test: not found');
	hub.setCommands(COMMANDS); assert.equal(hub.get('commands_ok'), null, '换了命令，要重新试'); assert.deepEqual(seen(), ['修命令', '写方案']); hub.commandsVerified(true); assert.deepEqual(seen(), ['修命令', '写方案', '普通']);
	const bare = new Hub(':memory:'), id = bare.propose('示例', [GOAL]); bare.confirm(id); bare.myWork('A'); assert.deepEqual(bare.saveWbs({ goals: ['G1'], leaves: [LEAF('T1')], confirm: id }), [1]); assert.equal(bare.commands, null);
});

test('命令跑不通的时候，修它的任务不能排在普通任务后面：两边会互相等，保存时就退回并说明怎么改', () => {
	const { hub } = center({ leaves: [LEAF('修好命令', { setup: true })] }), save = (leaves, more = {}) => refused(() => hub.saveWbs({ leaves, ...more })); hub.commandsVerified(false, '集成测试没有通过'); hub.myWork('A'); hub.claim('A'); hub.block('A', 1, '太大');
	/** 原来的太大，拆成一串。setup 是标了的那几条。 */
	const chain = (...setup) => ['解析', '匹配', '收口'].map((name, n, all) => LEAF(name, { deps: n > 0 ? [all[n - 1]] : [], setup: setup.includes(name) }));
	assert.match(save(chain('收口')), /^Until the project commands pass, only setup tasks are published\. “收口” waits for “解析”, which is not marked setup/); assert.match(save(chain('解析', '收口')), /“收口” waits for “匹配”/, '只标第一条，做完它又会停住'); assert.equal(save(chain('解析', '匹配', '收口')), null);
	assert.equal(refused(() => hub.resolve(1, { action: 'void', note: '拆小' })), null); hub.publish(); assert.equal(hub.issueOf('解析').status, 'open'); assert.equal(save([LEAF('文档', { deps: ['收口'] })]), null, '普通任务排在它们后面没有问题'); assert.equal(save([], { change: { 文档: { setup: true } } }), null); assert.equal(hub.leaf('文档').setup, 1, '已有的也能补标');
	hub.commandsVerified(true); assert.equal(save([LEAF('清理'), LEAF('打包', { setup: true, deps: ['清理'] })]), null, '跑通以后不拦');
	const two = center({ leaves: [LEAF('修好命令', { setup: true })] }); two.hub.saveWbs({ leaves: [LEAF('解析'), LEAF('收口', { deps: ['解析'] })] }); two.hub.commandsVerified(false); two.hub.myWork('A'); two.hub.claim('A'); two.hub.block('A', 1, '太大'); assert.match(refused(() => two.hub.resolve(1, { action: 'void', note: '拆小' })), /needs a task marked setup/, '新计划还没理顺，不能先把原来的终止'); assert.equal(two.hub.issue(1).status, 'blocked');
});

test('过了租期没动静就收回来，别人可以领；报到就是续租；待审的不受影响，打回以后没人返工才收回', () => {
	const c = center(), { hub } = c; hub.myWork('A'); hub.claim('A'); c.later(LEASE - 1); assert.deepEqual(hub.sweep(), []); hub.myWork('A'); c.later(LEASE); assert.deepEqual(hub.sweep(), [], '刚好到点还不算'); c.later(1); assert.deepEqual(hub.sweep(), [1]); assert.deepEqual([hub.issue(1).status, hub.issue(1).owner, hub.talk(1).at(-1).body], ['open', null, 'The engineer is gone. The task is open again.']);
	hub.myWork('B'); assert.deepEqual(hub.claim('B'), [1]); assert.match(refused(() => hub.submit('A', 1, { mode: 'code', head: HEAD, note: '我也做好了' })), /^This task now belongs to someone else$/); hub.submit('B', 1, { mode: 'code', head: HEAD, note: '好了' }); c.later(LEASE * 4); assert.deepEqual(hub.sweep(), []); assert.equal(hub.issue(1).status, 'in_review');
	hub.dispatch('Q'); hub.verdict('Q', 1, { head: HEAD, pass: false, problems: '不对' }); c.later(LEASE + 1); hub.sweep(); assert.deepEqual([hub.issue(1).status, hub.issue(1).round], ['open', 1]); hub.myWork('A'); assert.deepEqual(hub.claim('A'), [1]);
});

test('打回的排在手上的最前面；做不下去的不关闭，也没人领得走；重开几次都行，次数记着', () => {
	const { hub } = center({ leaves: [LEAF('T1'), LEAF('T2')] }); hub.myWork('A'); hub.claim('A'); hub.submit('A', 2, { mode: 'code', head: HEAD, note: '好了' }); assert.match(refused(() => hub.submit('A', 2, { mode: 'code', head: HEAD, note: '再交一次' })), /^This task is in_review, so nothing can be handed in$/); hub.dispatch('Q'); hub.verdict('Q', 2, { head: HEAD, pass: false, problems: '不对' }); assert.deepEqual(hub.myWork('A').map((row) => row.id), [2, 1]);
	for (let k = 0; k < 8; k += 1) { hub.block('A', 1, '没有接口文档'); assert.deepEqual([hub.issue(1).status, hub.issue(1).result, hub.issue(1).owner], ['blocked', null, 'A']); hub.myWork('B'); assert.deepEqual(hub.claim('B'), []); hub.resolve(1, { action: 'reopen', note: '再试' }); hub.claim('A'); } assert.equal(hub.issue(1).reopened, 8); assert.deepEqual(hub.events.take('blocked').map((row) => row.issue), Array(8).fill(1));
});

test('同一条任务同时只有一个 QA；换了人，前一个的结论作废；复现问题的命令加进检查，不重复；规则互相矛盾不打回', () => {
	const { hub } = center({ leaves: [LEAF('T1', { checks: ['npm test'] })] }); hub.myWork('A'); hub.claim('A'); hub.submit('A', 1, { mode: 'code', head: HEAD, note: '好了' }); assert.equal(hub.dispatch('Q1').id, 1); assert.equal(hub.dispatch('Q2'), null); hub.undispatch('Q2', 1); assert.equal(hub.issue(1).reviewer, 'Q1', '别人放不掉'); hub.undispatch('Q1', 1); assert.equal(hub.dispatch('Q2').id, 1);
	assert.match(refused(() => hub.verdict('Q1', 1, { head: HEAD, pass: true })), /^This verdict is out of date$/); hub.verdict('Q2', 1, { head: HEAD, pass: false, problems: '少一种情况', checks: ['npm test', 'node a.js'] }); assert.deepEqual([hub.issue(1).checks, hub.issue(1).round, hub.issue(1).best], [['npm test', 'node a.js'], 1, null]); assert.deepEqual(hub.talk(1).at(-1).body, '少一种情况');
	hub.submit('A', 1, { mode: 'code', head: HEAD, note: '补上了' }); hub.dispatch('Q'); hub.verdict('Q', 1, { head: HEAD, conflict: '一条说用单引号，一条说用双引号' }); assert.deepEqual([hub.issue(1).status, hub.issue(1).unjudged, hub.issue(1).round], ['blocked', 1, 1]); assert.equal(hub.talk(1).at(-1).body, 'The rules contradict each other, so this cannot be judged: 一条说用单引号，一条说用双引号'); hub.resolve(1, { action: 'recheck', note: '一律用双引号' }); assert.equal(hub.dispatch('Q').id, 1);
	hub.verdict('Q', 1, { head: HEAD, pass: true, note: '都看过了', agreed: 0 }); assert.equal(hub.talk(1).at(-1).body, 'Approved: 都看过了'); assert.equal(hub.issue(1).status, 'merging');
});

test('一条任务走过的每一步都记着：谁、什么时候、做了什么；没有留话的步骤也在，给模型看的留言里没有它们', () => {
	const START = 1_000_000_000, c = center({ leaves: [LEAF('T1'), LEAF('T2', { kind: 'reply' }), LEAF('T3')] }), { hub } = c, tick = (work) => { c.later(1); return work(); };
	const steps = (id) => hub.history(id).map((row) => [row.step, row.role, row.member, row.at - START]), give = (head, note) => tick(() => hub.submit('A', 1, { mode: 'code', head, note })), judge = (row) => { const { head } = tick(() => hub.dispatch('Q')); return tick(() => hub.verdict('Q', 1, { head, agreed: hub.agreements.live, ...row })); };
	tick(() => hub.myWork('A')); tick(() => hub.claim('A')); give(HEAD, '写好了'); judge({ pass: false, problems: '少一个测试' }); give(HEAD, '补上了'); judge({ pass: true }); tick(() => hub.sendBack(1, '合并不进去', false)); tick(() => hub.say(1, 'handoff', '做到一半', 'A')); c.later(LEASE + 1); hub.sweep(); hub.myWork('B'); hub.claim('B', 1);
	assert.deepEqual(steps(1).slice(0, 8), [['published', 'system', null, 1], ['claimed', 'agent', 'A', 2], ['submitted', 'agent', 'A', 3], ['returned', 'qa', 'Q', 5], ['submitted', 'agent', 'A', 6], ['approved', 'qa', 'Q', 8], ['returned', 'system', null, 9], [null, 'handoff', 'A', 10]]); assert.deepEqual(steps(1).slice(8).map((row) => row.slice(0, 3)), [['released', 'system', null], ['claimed', 'agent', 'B']]);
	assert.deepEqual(hub.talk(1).map((row) => row.body), ['写好了', '少一个测试', '补上了', '合并不进去', '做到一半', 'The engineer is gone. The task is open again.'], '没有留话的几步不算留言'); assert.deepEqual(hub.history(1).map((row) => row.round), [0, 0, 0, 1, 1, 1, 1, 1, 1, 1]);
	const rest = (work) => { const from = hub.history(1).length; work(); return hub.history(1).slice(from).map((row) => [row.step, row.role, row.member, row.body]); }, two = { mode: 'code', head: 'b'.repeat(40), note: '重新写了' };
	assert.deepEqual(rest(() => { hub.block('B', 1, '缺接口'); hub.resolve(1, { action: 'reopen', note: '补上了' }); hub.claim('B', 1); hub.submit('B', 1, two); hub.dispatch('Q'); hub.unreviewed(1, '审查连续出错'); hub.resolve(1, { action: 'recheck', note: '再审一次' }); hub.dispatch('Q'); hub.verdict('Q', 1, { head: two.head, conflict: '两条规则对不上' }); hub.resolve(1, { action: 'recheck', note: '照第一条' }); }),
		[['blocked', 'agent', 'B', 'Gave up: 缺接口'], ['reopened', 'pmo', null, '补上了'], ['claimed', 'agent', 'B', ''], ['submitted', 'agent', 'B', '重新写了'], ['blocked', 'system', null, '审查连续出错'], ['recheck', 'pmo', null, '再审一次'], ['blocked', 'qa', 'Q', 'The rules contradict each other, so this cannot be judged: 两条规则对不上'], ['recheck', 'pmo', null, '照第一条']]);
	assert.deepEqual(rest(() => { hub.dispatch('Q'); const since = hub.agreements.live; hub.agreements.record({ kind: 'fact', text: '主机是 32 位的', why: '查过了' }); hub.verdict('Q', 1, { head: two.head, pass: true, note: '都看过了', agreed: since }); hub.dispatch('Q'); hub.verdict('Q', 1, { head: two.head, pass: true, note: '都看过了', agreed: hub.agreements.live }); hub.merged(1, 'c'.repeat(40)); }).map((row) => row.slice(0, 3)), [['approved', 'qa', 'Q'], ['recheck', 'system', null], ['approved', 'qa', 'Q'], ['merged', 'system', null]]); assert.equal(hub.issue(1).merged, 'c'.repeat(40), '合进去的是哪个提交，记全');
	hub.claim('A'); hub.submit('A', 2, { mode: 'reply', head: '用文件存', note: '看过两种做法' }); assert.deepEqual(hub.history(2).slice(-2).map((row) => [row.step, row.body]), [['submitted', '用文件存'], [null, '看过两种做法']], '答复和说明一起交的，只算交了一次');
	const ok = hub.propose('改目标', [GOAL]); hub.confirm(ok); hub.pause({ confirm: ok }); hub.saveWbs({ goals: ['G1'], confirm: ok }); hub.resume({ changes: [{ issue: 2, action: 'rewrite', note: '只要一种' }, { issue: 3, action: 'void', note: '不要了' }] }); assert.deepEqual([hub.history(2, 'zh').at(-1), hub.history(3, 'zh').at(-1)].map((row) => [row.step, row.role, row.body]), [['rewritten', 'pmo', '要求已按新目标修改：只要一种'], ['void', 'pmo', '目标调整，任务终止：不要了']]); assert.equal(hub.issue(2).merged, null);
	const other = center({ leaves: [LEAF('T1'), LEAF('T2')] }).hub; other.myWork('A'); other.claim('A'); other.block('A', 1, '太大'); other.resolve(1, { action: 'void', note: '拆小' }); assert.deepEqual(other.history(1).at(-1).step, 'void'); const seen = other.history(1); seen[0].step = '改掉'; assert.equal(other.history(1)[0].step, 'published', '给出来的是一份抄本');
});

test('不用改代码的几种：答复审过就关闭，答复写在任务里；说已经解决了的，也是审过就关闭', () => {
	const { hub } = center({ leaves: [LEAF('T1', { kind: 'reply' }), LEAF('T2')] }); hub.myWork('A'); hub.claim('A'); hub.submit('A', 1, { mode: 'reply', head: '用文件存', note: '看过两种做法' }); const { head } = hub.dispatch('Q'); assert.deepEqual(hub.talk(1).map((row) => row.body), ['用文件存', '看过两种做法']); hub.verdict('Q', 1, { head, pass: true, agreed: 0 }); assert.deepEqual([hub.issue(1).status, hub.issue(1).result, hub.leaf('T1').state], ['closed', 'done', 'done']);
	hub.submit('A', 2, { mode: 'solved', head: HEAD, note: '上次就改好了' }); hub.verdict('Q', hub.dispatch('Q').id, { head: HEAD, pass: true, agreed: 0 }); assert.deepEqual([hub.issue(2).status, hub.issue(2).mode], ['closed', 'solved']); assert.equal(open(hub).length, 0);
	const again = center({ leaves: [LEAF('T1', { kind: 'reply' })] }).hub; again.myWork('A'); again.claim('A'); const heads = []; for (const text of ['第一版', '第二版']) { again.submit('A', 1, { mode: 'reply', head: text }); const row = again.dispatch('Q'); heads.push(row.head); again.verdict('Q', 1, { head: row.head, pass: false, problems: '不够细' }); } assert.equal(new Set(heads).size, 2, '每一版答复是不同的产物，旧结论套不上新的');
});

test('范围以外的文件、要删的测试，声明过才行；目录、文件、通配符各管各的，名字只是开头像的不算', () => {
	const { hub } = center({ leaves: [LEAF('T1', { scope: ['src/'] })] }); hub.myWork('A'); hub.claim('A'); const may = (file) => hub.allowed(hub.issue(1), file); assert.deepEqual([may('src/a.js'), may('docs/a.md')], [true, false]); assert.equal(hub.allowsLostTests(hub.issue(1)), false); hub.declare('A', 1, { what: 'path', target: 'docs', reason: '要写文档' }); assert.deepEqual([may('docs/a.md'), may('lib/a.js')], [true, false]); hub.declare('A', 1, { what: 'tests', reason: '功能去掉了' }); assert.equal(hub.allowsLostTests(hub.issue(1)), true); assert.equal(hub.issue(1).declared.length, 2); assert.equal(hub.allowed({ scope: [], declared: [] }, '哪里都行'), true, '没写范围就不限');
	for (const [scope, yes, no] of [
		[['src/a'], ['src/a', 'src/a/x.js', 'src/a/b/c.js'], ['src/ab.mjs', 'src/a.js', 'x/src/a']], [['src/'], ['src/x.js', 'src/a/b.js'], ['src', 'srcs/x.js', 'lib/src/x.js']], [['./src/a.js'], ['src/a.js'], ['src/a.jsx', 'src/axjs']],
		[['src/*.js'], ['src/a.js'], ['src/a/b.js', 'src/a.jsx']], [['src/**'], ['src/a.js', 'src/a/b/c.js'], ['lib/a.js']], [['**/*.test.js'], ['a.test.js', 'x/y/a.test.js'], ['a.js']], [['src/?.js'], ['src/a.js'], ['src/ab.js', 'src//.js']],
		[['docs/a+b (1).md'], ['docs/a+b (1).md'], ['docs/aab 1.md']], [['src\\api\\**', '.\\docs\\a.md', 'lib\\'], ['src/api/x/a.js', 'docs/a.md', 'lib/b.js'], ['src/a.js', 'docs/b.md', 'libs/b.js']], [['a', 'b/'], ['a', 'b/c'], ['c']], [[], [], ['a']],
	]) { for (const file of yes) assert.equal(inScope(file, scope), true, `${scope} ${file}`); for (const file of no) assert.equal(inScope(file, scope), false, `${scope} ${file}`); }
});

test('每次尝试记一条，要求改过以后重新数；一个模型做成了几成，不到三条不下结论', () => {
	const { hub } = center({ leaves: Array.from({ length: 4 }, (_, k) => LEAF(`T${k + 1}`)), quota: 9 }); hub.myWork('A'); hub.claim('A'); const tried = (issue, verdict, model = 'm1', epoch = 0) => hub.recordAttempt({ issue, epoch, verdict, model, approach: '照写', before: { failed: 2 }, after: { failed: verdict === 'solved' ? 0 : 1 }, sha: HEAD, note: [] });
	assert.deepEqual([tried(1, 'better'), tried(1, 'solved'), tried(1, 'same', 'm1', 1)], [1, 2, 1]); const [row] = hub.list('attempts', { issue: 1 }); assert.deepEqual([row.before, row.after, row.note, row.tier, row.at], [{ failed: 2 }, { failed: 1 }, null, 0, 1_000_000_000]); hub.track(1, { best: HEAD, best_score: { failed: 0 }, base_score: { failed: 2 }, tier: 1, fresh: false }); assert.deepEqual([hub.issue(1).best_score, hub.issue(1).tier], [{ failed: 0 }, 1]);
	tried(2, 'same'); tried(2, 'solved', 'm2'); tried(3, 'solved'); finish(hub, 1); finish(hub, 2); assert.equal(hub.ability('m1'), null, '有结果的才两条'); finish(hub, 3); assert.equal(hub.ability('m1'), 2 / 3); assert.equal(hub.ability('m2'), null); assert.equal(hub.ability('没用过'), null);
	const { epoch } = hub.issue(4), id = hub.propose('改', [GOAL]); hub.confirm(id); hub.pause({ confirm: id }); hub.resume({ changes: [{ issue: 4, action: 'rewrite', note: '变了', set: { title: '新的' } }] }); assert.equal(hub.issue(4).epoch, epoch + 1); assert.match(refused(() => hub.submit('A', 4, { mode: 'code', head: HEAD, note: '好了', epoch })), /^The requirements have been rewritten/); assert.deepEqual([hub.issue(4).status, hub.issue(4).owner, hub.issue(4).title], ['claimed', 'A', '新的'], '正在做的人接着做，照新的要求');
});

test('文字里夹着 \\0 的（命令的原始输出里会有），存进去再读出来，后半截不会丢', () => {
	const { hub } = center(); hub.myWork('A'); hub.say(1, 'agent', '前半截\0后半截', 'A'); hub.chat.hear('前\0后'); assert.equal(hub.talk(1).at(-1).body, '前半截␀后半截'); assert.equal(hub.list('chat')[0].text, '前␀后');
});

test('会话：一开始就登记，断在半路看得出来；谁在忙、最近一次、总共用了多少；问模型的选择题只记用量', () => {
	const { hub } = center(), { runs } = hub; hub.myWork('A'); hub.claim('A'); const one = runs.start({ role: 'agent', member: 'A', kind: 'code', issue: 1, model: 'm1' }); runs.ref(one, 's1'); assert.equal(runs.busy, 1); assert.deepEqual(runs.latest().map((row) => ({ ...row })), [{ member: 'A', ref: 's1', at: 1_000_000_000, running: 1 }]);
	runs.end(one, { outcome: 'done', steps: 3, input: 100, output: 20, cached: 60, ms: 5, text: ' 做完了 ' }); const two = runs.start({ role: 'pmo', member: 'PMO', kind: 'talk' }); runs.choice({ member: 'PMO', model: 'm1', input: 30, output: 5, outcome: 'done', text: '选了甲' }); assert.deepEqual(runs.all().map((row) => [row.id, row.kind, row.outcome, row.text]), [[2, 'talk', 'running', null], [1, 'code', 'done', '做完了']]); assert.deepEqual(runs.all(two).map((row) => row.id), [1], '自己这一次不算');
	assert.deepEqual(runs.usage(), { sessions: 3, input: 130, output: 25, cached: 60 }); assert.deepEqual(hub.list('runs', { kind: 'decide' }).map((row) => [row.role, row.member, row.input, row.text]), [['pmo', 'PMO', 30, '选了甲']]); hub.recover(); assert.equal(runs.busy, 0); assert.equal(hub.list('runs', { id: two })[0].outcome, 'aborted'); assert.deepEqual(runs.latest().map((row) => row.member), ['A'], '没有编号的看不了，不列');
});

test('事件：取走的办完才划掉，没办成放回去；断在半路的，重新打开以后还在', () => {
	const { hub } = center(), { events } = hub; events.emit('closed', 7); events.emit('closed'); events.emit('blocked', 3); assert.deepEqual(events.take('closed').map((row) => row.issue), [7, 0]); assert.deepEqual([events.has('closed'), events.has('blocked')], [false, true]); events.untake('closed'); assert.equal(events.take('closed').length, 2); events.emit('closed', 8); events.ack('closed'); assert.deepEqual(events.take('closed').map((row) => row.issue), [8], '后来的不会被一起划掉'); hub.recover(); assert.equal(events.has('closed'), true);
});

test('目标下面的任务全部关闭、至少做成一条，才算闭环；终止的不算做成', () => {
	const { hub } = center({ leaves: [LEAF('T1'), LEAF('T2')] }); hub.myWork('A'); hub.claim('A'); assert.deepEqual(hub.closeGoals(), []); hub.block('A', 1, '不做'); hub.resolve(1, { action: 'void', note: '不做了' }); assert.deepEqual(hub.closeGoals(), []); hub.block('A', 2, '不做'); hub.resolve(2, { action: 'void', note: '也不做了' }); assert.deepEqual(hub.closeGoals(), [], '一条都没做成'); hub.saveWbs({ leaves: [LEAF('T3')] }); hub.claim('A'); finish(hub, 3); assert.deepEqual(hub.closeGoals().map((row) => row.id), ['G1']); assert.deepEqual(hub.closeGoals(), []); assert.equal(hub.list('goals')[0].state, 'closed');
});

test('两种停法各记各的：人类叫停的只有人类能解除；改完目标还停着的，等人类说继续', () => {
	const { hub } = center({ leaves: [LEAF('T1'), LEAF('T2', { deps: ['T1'] })] }); hub.myWork('A'); hub.claim('A'); const id = hub.propose('改', [GOAL]); hub.confirm(id); hub.pause({ confirm: id }); assert.equal(hub.paused, 'goal'); hub.pause({ byHuman: true }); assert.equal(hub.paused, 'human'); assert.deepEqual(hub.resume({ changes: [{ issue: 1, action: 'keep' }] }), []); assert.equal(hub.paused, 'human', '计划照样存下'); hub.resume({ byHuman: true }); assert.equal(hub.paused, null);
	hub.pause({ byHuman: true }); hub.submit('A', 1, { mode: 'code', head: HEAD, note: '好了' }); assert.equal(hub.dispatch('Q'), null); assert.equal(refused(() => hub.verdict('Q', 1, { head: HEAD, pass: true })), 'Work is paused');
});

test('接管旧编号和写入历史是同一个事务，失败就一起回滚', () => {
	const { hub } = center(); assert.throws(() => hub.tx(() => { hub.numberFrom(12); throw Error('导入中断'); }), /导入中断/); hub.myWork('A'); assert.equal(hub.issueOf('T1').id, 1);
});
