/** 确认只管这一次。修订从暂停到恢复，中间可以断电、人类叫停或再次改变主意。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Refused } from '../index.js';
import { center, everything, finish, folder, GOAL, LEAF, opened } from './kit.js';

const next = { id: 'G1', text: '第二版' }, other = { id: 'G2', text: '另一个目标' }, keep = [{ issue: 1, action: 'keep' }];
const approve = (hub, ...goals) => hub.confirm(hub.propose('修订计划', goals)).id;
const save = (hub, confirm, ...goals) => hub.saveWbs({ confirm, goals: goals.map((goal) => goal.id) });
function rejects(hub, work) {
	const before = everything(hub); assert.throws(work, Refused); assert.equal(everything(hub), before, '拒绝时计划、提案、暂停和任务都不变');
}

test('用过的提案能补任务、计入补充次数，但不能重写目标、清零次数或重开已关闭的目标', () => {
	const { hub } = center(); hub.saveWbs({ confirm: 1, leaves: [LEAF('T2')] });
	assert.equal(hub.list('goals')[0].extra, 1); rejects(hub, () => save(hub, 1, GOAL));
	rejects(hub, () => hub.saveWbs({ confirm: 1, goals: GOAL.id }));
	hub.myWork('A'); hub.claim('A'); finish(hub, 1); finish(hub, 2); hub.closeGoals();
	assert.equal(hub.list('goals')[0].state, 'closed'); rejects(hub, () => save(hub, 1, GOAL));
});

test('用过的提案不能暂停，也不能把目标改回旧版；人类重新确认旧版才可以', () => {
	const { hub } = center(); rejects(hub, () => hub.pause({ confirm: 1 }));
	const confirm = approve(hub, next); hub.pause({ confirm }); save(hub, confirm, next); hub.resume({ changes: [] });
	rejects(hub, () => save(hub, 1, GOAL)); rejects(hub, () => hub.pause({ confirm }));
	const back = approve(hub, GOAL); hub.pause({ confirm: back }); save(hub, back, GOAL); hub.resume({ changes: [] });
	assert.equal(hub.list('goals')[0].text, GOAL.text);
});

test('同一毫秒批准两份提案：同一目标以较新的为准，即使尚未落地；不同目标互不影响', () => {
	const { hub } = center(), independent = approve(hub, other), old = approve(hub, GOAL), latest = approve(hub, next);
	rejects(hub, () => save(hub, old, GOAL)); rejects(hub, () => hub.pause({ confirm: old }));
	save(hub, independent, other); hub.pause({ confirm: latest }); save(hub, latest, next); hub.resume({ changes: [] });
	rejects(hub, () => hub.pause({ confirm: old })); assert.deepEqual(hub.list('goals').map((goal) => goal.text), [next.text, other.text]);
});

test('已有目标变更必须先按同一份确认暂停，再保存全部变更，最后逐条处置；人工停工不能代替修订', () => {
	const { hub } = center(); hub.myWork('A'); save(hub, approve(hub, other), other);
	const confirm = approve(hub, next, { ...other, text: '也变了' });
	rejects(hub, () => save(hub, confirm, next, other)); hub.pause({ byHuman: true });
	rejects(hub, () => save(hub, confirm, next, other)); hub.pause({ confirm }); hub.resume({ byHuman: true });
	assert.equal(hub.paused, 'goal'); rejects(hub, () => hub.resume({ changes: keep }));
	rejects(hub, () => hub.saveWbs({ confirm, leaves: [LEAF('T2')] })); rejects(hub, () => save(hub, confirm, next));
	rejects(hub, () => hub.saveWbs({ confirm, goals: ['G1', 'G2'], leaves: [LEAF('T1')] }));
	rejects(hub, () => hub.resume({ changes: keep })); save(hub, confirm, next, other);
	rejects(hub, () => hub.resume({ changes: [] })); hub.resume({ changes: keep }); assert.equal(hub.paused, null);
});

test('不同目标的两份修订不能嵌套或串用；人类停、继续及保存前后重启都不丢暂停的依据', (t) => {
	const file = join(folder(t), 'hub.db'), { hub } = center({ file }); hub.myWork('A'); save(hub, approve(hub, other), other);
	const confirm = approve(hub, next), second = approve(hub, { ...other, text: '另一个也要改' });
	hub.pause({ confirm }); hub.pause({ byHuman: true }); hub.close();
	const mid = opened(t, file); mid.recover(); assert.equal(mid.paused, 'human');
	rejects(mid, () => mid.pause({ confirm })); rejects(mid, () => mid.pause({ confirm: second }));
	rejects(mid, () => save(mid, second, other)); rejects(mid, () => mid.resume({ changes: keep }));
	save(mid, confirm, next); mid.close();
	const end = opened(t, file); end.recover(); end.resume({ changes: keep }); assert.equal(end.paused, 'human');
	end.resume({ byHuman: true }); assert.equal(end.paused, null); end.pause({ confirm: second }); save(end, second, other); end.resume({ changes: keep });
});

test('修订中人类又改主意：旧批准不能再改目标或任务，逐条保留后能用新批准重新修订', () => {
	const { hub } = center(); hub.myWork('A'); const old = approve(hub, next); hub.pause({ confirm: old });
	const latest = approve(hub, { ...next, text: '第三版' }); rejects(hub, () => save(hub, old, next));
	rejects(hub, () => save(hub, latest, next)); rejects(hub, () => hub.resume({ changes: [{ issue: 1, action: 'void', note: '按第二版' }] }));
	hub.resume({ changes: keep }); hub.pause({ confirm: latest }); save(hub, latest, next); hub.resume({ changes: keep });
	assert.equal(hub.list('goals')[0].text, '第三版');
});

test('只修订任务，不改目标，可以不写目标；这份确认也只能暂停一次', () => {
	for (const goals of [[], [GOAL]]) {
		const { hub } = center(); hub.myWork('A'); const confirm = approve(hub, ...goals); hub.pause({ confirm });
		hub.resume({ changes: [{ issue: 1, action: 'rewrite', note: '换做法', set: { title: '新做法' } }] });
		assert.equal(hub.issue(1).title, '新做法'); rejects(hub, () => hub.pause({ confirm }));
	}
});

test('老库只有修订开关，没有提案号：可处置任务恢复，但不能用任意一份批准直接改目标', () => {
	const { hub } = center(), confirm = approve(hub, next); hub.set('revising', true);
	rejects(hub, () => save(hub, confirm, next)); hub.resume({ changes: [] }); hub.pause({ confirm }); save(hub, confirm, next); hub.resume({ changes: [] });
	assert.equal(hub.list('goals')[0].text, next.text);
});

test('旧修订已经保存但还没恢复，此时人类又确认了新版，不能再按旧版终止任务', () => {
	const { hub } = center(); hub.myWork('A'); const old = approve(hub, next); hub.pause({ confirm: old }); save(hub, old, next);
	const latest = approve(hub, { ...next, text: '第三版' });
	rejects(hub, () => hub.resume({ changes: [{ issue: 1, action: 'void', note: '按第二版' }] }));
	hub.resume({ changes: keep }); hub.pause({ confirm: latest }); save(hub, latest, next); hub.resume({ changes: keep });
	assert.equal(hub.list('goals')[0].text, '第三版'); assert.equal(hub.issue(1).status, 'open');
});

test('提案同时新增目标时不能漏写新目标却消耗确认', () => {
	const { hub } = center(); const id = approve(hub, GOAL, other);
	rejects(hub, () => save(hub, id, GOAL)); save(hub, id, GOAL, other); assert.equal(hub.count('goals'), 2);
});
