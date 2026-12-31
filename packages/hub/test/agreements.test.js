/** 共识：全队都要照做的事。谁能定、什么时候生效、和谁有关、变了以后谁来拦。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { center, finish, GOAL, LEAF, open, refused } from './kit.js';

const RULE = { kind: 'convention', text: '错误信息一律用中文', why: '用户都是中文用户' }, day = (text, replaces) => ({ ...RULE, text: `日期写成 ${text}`, replaces });
const working = (options) => { const c = center({ leaves: [LEAF('a'), LEAF('b')], ...options }); c.hub.myWork('A'); return c; }, states = (hub) => hub.list('agreements').map((row) => row.state);

test('下结论的时候共识已经变了：结论作废，重新送审，不算打回；没有合并这一步的答复类任务，也拦得住', () => {
	const { hub } = working({ leaves: [LEAF('r', { kind: 'reply' })] }); hub.claim('A'); hub.submit('A', 1, { mode: 'reply', head: '方案如下' }); const issue = hub.dispatch('Q');
	hub.agreements.record(RULE); hub.verdict('Q', 1, { head: issue.head, pass: true, agreed: 0 });
	assert.deepEqual([hub.issue(1).status, hub.issue(1).reviewer, hub.issue(1).round], ['in_review', null, 0]); assert.equal(hub.talk(1).at(-1).body, 'The agreements changed after the review: agreement 1. The result has to be reviewed again against the current ones.'); assert.equal(hub.talk(1, 'zh').at(-1).body, '审查之后共识有变化：共识 1。对照现在的共识再审一次。');
	hub.verdict('Q', hub.dispatch('Q').id, { head: issue.head, pass: true, agreed: hub.agreements.live }); assert.equal(hub.issue(1).result, 'done');
});

test('审查通过、还没合并的时候共识变了：合并之前再看一次，拦下来重新送审；和它无关的共识变了不拦', () => {
	const { hub } = working(); hub.claim('A', 1); hub.submit('A', 1, { mode: 'code', head: 'a'.repeat(40), note: '好了' }); const again = () => { const { head } = hub.dispatch('Q'); hub.verdict('Q', 1, { head, pass: true, agreed: hub.agreements.live }); }; again();
	hub.agreements.record({ ...RULE, applies: ['b'] }); assert.equal(hub.held(1), false); assert.equal(hub.issue(1).status, 'merging');
	hub.agreements.record({ ...RULE, text: '退出码一律是 2' }); assert.equal(hub.held(1), true); assert.deepEqual([hub.issue(1).status, hub.issue(1).round], ['in_review', 0]); again(); assert.equal(hub.held(1), false);
	hub.agreements.record({ kind: 'cancel', why: '不要求了', replaces: 2 }); assert.equal(hub.held(1), true, '取消也是变化'); assert.match(hub.talk(1).at(-1).body, /agreement 2 was cancelled/);
});

test('谁定的决定谁能改：工程师改不了 PMO 和人类定的；人类定的只有人类后来说的话能改；冒用人类的名义会被拒绝', () => {
	const { hub } = working(), first = hub.chat.hear('错误信息用中文'), by = { by: 'A', issue: 1 }; hub.chat.reply('好的，用英文也行');
	assert.match(refused(() => hub.agreements.record({ ...RULE, said: 2 })), /^chat 2 was not said by the human$/);
	hub.agreements.record({ ...RULE, said: first }); hub.agreements.record({ ...RULE, text: '数据存 JSON' }); assert.deepEqual(hub.agreements.active().map((row) => [row.by, row.author]), [['human', 'human'], ['pmo', 'pmo']]);
	assert.equal(refused(() => hub.agreements.record({ ...RULE, text: '改掉', replaces: 1 }, by)), 'Agreement 1 was set by the human, so you cannot change it. If you think it is wrong, give up this task with your reasons and the PMO will deal with it'); assert.match(refused(() => hub.agreements.record({ ...RULE, text: '改掉', replaces: 2 }, by)), /^Agreement 2 was set by the PMO, so you cannot change it/);
	assert.match(refused(() => hub.agreements.record({ ...RULE, text: '改掉', replaces: 1 })), /only the human can change it\..*if they did not, ask the human first$/); assert.match(refused(() => hub.agreements.record({ ...RULE, text: '改掉', replaces: 1, said: first })), /Only something the human said after that can replace it/);
	hub.agreements.record({ ...RULE, text: '错误信息用英文', replaces: 1, said: hub.chat.hear('还是用英文吧') }); hub.agreements.record({ kind: 'cancel', why: '换数据库', replaces: 2 });
	assert.deepEqual(hub.agreements.active().map((row) => row.text), ['错误信息用英文']); assert.match(refused(() => hub.agreements.record({ ...RULE, replaces: 1 })), /no longer applies: the current one is agreement 3$/); assert.match(refused(() => hub.agreements.record({ ...RULE, replaces: 2 })), /no longer applies: it was cancelled$/);
	hub.agreements.record({ ...RULE, text: '数据还是存 JSON', replaces: 4 }); assert.deepEqual(hub.agreements.active().map((row) => row.text), ['错误信息用英文', '数据还是存 JSON'], '取消以后还能恢复');
	assert.match(refused(() => hub.agreements.record({ ...RULE, text: '改掉', replaces: 5 }, { by: 'PMO', issue: 1 })), /so you cannot change it/, '成员恰好叫 PMO，也还是工程师');
	assert.deepEqual(hub.agreements.ancestors(hub.agreements.get(5)).map((row) => row.id), [4, 2]); assert.equal(hub.agreements.heir(1).id, 3); assert.equal(hub.agreements.get(99), undefined);
});

test('任务终止、丢开旧代码重来，里面提的共识跟着作废；在原来的基础上接着做的还留着', () => {
	const { hub } = working(), mine = (issue) => ({ by: 'A', issue }); hub.claim('A');
	hub.agreements.record(RULE, mine(1)); hub.block('A', 1, '做不下去'); hub.resolve(1, { action: 'reopen', note: '接着做', restart: false }); assert.deepEqual(states(hub), ['draft']);
	hub.claim('A'); hub.block('A', 1, '还是不行'); hub.resolve(1, { action: 'reopen', note: '重来', restart: true }); assert.deepEqual(states(hub), ['void']);
	hub.agreements.record({ ...RULE, text: '另一条' }, mine(2)); hub.block('A', 2, '不用做了'); hub.resolve(2, { action: 'void', note: '终止' }); assert.deepEqual(states(hub), ['void', 'void']); assert.equal(hub.agreements.active().length, 0);
	assert.equal(hub.count('notices', { kind: 'agreed' }), 0, '没有生效过的不打扰人类');
});

test('两条任务用同样的内容取代同一条：不算冲突，后完成的不用返工，也只留一条', () => {
	const { hub } = working({ leaves: [LEAF('z'), LEAF('a'), LEAF('b')] }); hub.claim('A'); hub.agreements.record(day('2026-12-31'), { by: 'A', issue: 1 }); finish(hub, 1);
	for (const issue of [2, 3]) hub.agreements.record(day('2026/12/31', 1), { by: 'A', issue });
	assert.equal(finish(hub, 2).result, 'done'); assert.deepEqual(hub.agreements.outdated(3), []); assert.equal(finish(hub, 3).result, 'done'); assert.deepEqual(states(hub), ['replaced', 'active', 'void']);
});

test('两条任务要把同一条改成不一样的：先完成的生效，后一条退回去重新定，不会两条互相矛盾的一起生效；赶在合并的一瞬间，也只有先到的生效，告诉人类', () => {
	const { hub } = working({ leaves: [LEAF('z'), LEAF('a'), LEAF('b')] }); hub.claim('A'); hub.agreements.record(day('2026-12-31'), { by: 'A', issue: 1 }); finish(hub, 1);
	hub.agreements.record(day('2026/12/31', 1), { by: 'A', issue: 2 }); hub.agreements.record(day('12-31', 1), { by: 'A', issue: 3 }); finish(hub, 2);
	assert.deepEqual(hub.agreements.outdated(3), [{ id: 3, old: 1, now: 2, rule: '日期写成 2026/12/31' }]); assert.equal(finish(hub, 3).status, 'changes_requested'); assert.equal(hub.issue(3).round, 0, '不是没做对，不算打回');
	assert.match(hub.talk(3).at(-1).body, /^Agreement 3 was meant to replace agreement 1, which no longer applies\. The current one is agreement 2: 日期写成 2026\/12\/31\nIf it still needs to change/);
	hub.agreements.record(day('12/31', 2), { by: 'A', issue: 3 }); hub.submit('A', 3, { mode: 'code', head: 'a'.repeat(40), note: '好了' }); hub.verdict('Q', hub.dispatch('Q').id, { head: 'a'.repeat(40), pass: true, agreed: hub.agreements.live }); hub.agreements.record(day('31.12.', 2)); hub.merged(3, 'b'.repeat(40));
	assert.deepEqual(hub.agreements.active().map((row) => row.text), ['日期写成 31.12.']); assert.match(hub.list('notices').at(-1).text, /^Agreement 4 did not take effect\. While #3 was being merged, agreement 2, which it was meant to replace, became agreement 5: 日期写成 31\.12\.\nWhat did not take effect: 日期写成 12\/31$/);
});

test('只针对某条任务或目标的，只告诉有关的人；范围变窄、取消时，原来受约束的人也要知道', () => {
	const c = center({ leaves: [LEAF('a'), LEAF('b')] }), { hub } = c, two = hub.propose('再加一个', [{ id: 'G2', text: '乙' }]); hub.confirm(two); hub.saveWbs({ goals: ['G2'], leaves: [LEAF('c', { goal: 'G2' })], confirm: two }); hub.myWork('A'); hub.claim('A');
	const [one, other, third] = [1, 2, 3].map((id) => hub.issue(id)), seen = (issue, since = 0) => hub.agreements.changes(issue, since).map((row) => row.id), sees = (issue) => hub.agreements.active(issue).map((row) => row.id);
	hub.agreements.record(RULE); hub.agreements.record({ ...RULE, text: '只给 a', applies: ['#1'] }); hub.agreements.record({ ...RULE, text: '只给乙', applies: ['g2'] });
	assert.deepEqual([sees(one), sees(other), sees(third)], [[1, 2], [1], [1, 3]]); assert.deepEqual([seen(one), seen(other), seen(third)], [[1, 2], [1], [1, 3]]); assert.deepEqual(seen(one, null), [], '还没对照过，就没有“变化”');
	const { row } = hub.agreements.record({ ...RULE, text: '只有 a 还用中文', applies: ['a'], replaces: 1 }); assert.deepEqual([sees(one), sees(other), sees(third)], [[2, 4], [], [3]]); assert.deepEqual([seen(other, 3), seen(third, 3)], [[4], [4]], '共识 1 不再管 b 和 c，要告诉它们');
	finish(hub, 2); assert.deepEqual(hub.agreements.touched(row), { doing: [hub.issue(1), hub.issue(3)], done: [hub.issue(2)] });
	hub.agreements.record({ kind: 'cancel', why: '不分了', replaces: 3 }); assert.deepEqual([seen(one, 4), seen(other, 4), seen(third, 4)], [[], [], [5]]); assert.deepEqual(sees(third), []); assert.deepEqual(hub.agreements.get(5).applies, ['G2'], '取消的范围就是原来的范围');
});

test('内容一样的不重复记：中断后重做、两条任务各提了一遍，都只留一条；分量更重的人又定了一遍，算他的', () => {
	const { hub } = working(); hub.claim('A'); const mine = (issue) => hub.agreements.record(RULE, { by: 'A', issue });
	assert.equal(mine(1).row.id, mine(1).row.id); assert.equal(mine(1).again, true); mine(2); for (const id of [1, 2]) finish(hub, id);
	assert.deepEqual(hub.agreements.active().map((row) => row.author), ['agent']); assert.equal(hub.agreements.record(RULE).row.author, 'pmo'); assert.equal(hub.agreements.active().length, 1); assert.equal(hub.agreements.record(RULE).again, true); assert.equal(hub.agreements.record({ ...RULE, applies: ['G1'] }).again, undefined, '范围不一样，就不是同一条');
});

test('生效了告诉人类，用他说话的语言；是谁定的、只管哪些、取代了哪一条，都写明', () => {
	const c = center({ leaves: [LEAF('a')], language: (lines) => /\p{Script=Han}/u.test(lines.join('')) ? 'zh' : 'en' }), { hub } = c; hub.myWork('A'); hub.claim('A'); const told = () => hub.list('notices', { kind: 'agreed' }).at(-1).text;
	hub.agreements.record(RULE); assert.equal(told(), 'The PMO has set agreement 1. The whole team follows it from now on: 错误信息一律用中文\nReason: 用户都是中文用户\nIf this is wrong, just say so.');
	const said = hub.chat.hear('错误信息中英文都要', 'done'); hub.agreements.record({ ...RULE, text: '错误信息中英文都要有', why: '有外国同事', applies: ['a'], replaces: 1, said }); assert.equal(told(), '已记为共识 2（只针对 a），全队照此执行：错误信息中英文都要有\n原因：有外国同事\n取代共识 1：错误信息一律用中文\n不对的话直接说。');
	hub.agreements.record({ kind: 'fact', text: '主机是 32 位的', why: '查过了' }, { by: '青岚', issue: 1 }); finish(hub, 1); assert.match(told(), /^青岚在 #1 里提的，审查已通过：共识 3，全队照此执行：主机是 32 位的\n/);
	hub.agreements.record({ kind: 'cancel', why: '人类说不用了', replaces: 2, said: hub.chat.hear('算了，不用了', 'done') }); assert.equal(told(), '共识 2 取消，不再要求：错误信息中英文都要有\n原因：人类说不用了\n不对的话直接说。'); assert.equal(open(hub).length, 0); assert.equal(hub.list('goals')[0].id, GOAL.id);
});
