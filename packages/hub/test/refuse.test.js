/** 任务中心的每一种拒绝：说得出是什么不对、该怎么办，而且什么都没改。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, center, everything, folder, GOAL, HEAD, LEAF, refused } from './kit.js';

/** 常用的几种起点。 */
const doing = (c) => { c.hub.myWork('A'); c.hub.claim('A'); return c; }, stuck = (c) => { doing(c).hub.block('A', 1, '缺接口'); return c; };
const confirmed = (c, goals = []) => { const id = c.hub.propose('新提案', goals); c.hub.confirm(id); return id; };
const revising = (c) => { doing(c).hub.pause({ confirm: confirmed(c) }); return c; };
const said = (c, text) => c.hub.chat.hear(text, 'done');

const TABLE = {
	登记命令: [
		['少一条', center, ({ hub }) => hub.setCommands({ build: 'none', test: 'x' }), /^Give all three commands: build, test and integration/],
	],
	提案: [
		['空的', center, ({ hub }) => hub.propose('  '), /^The proposal is empty$/],
		['目标没有编号', center, ({ hub }) => hub.propose('方案', [{ text: '做个工具' }]), /^Every goal needs an id and a text$/],
		['目标没有内容', center, ({ hub }) => hub.propose('方案', [{ id: 'G2', text: ' ' }]), /^Every goal needs an id and a text$/],
		['确认一份不存在的', center, ({ hub }) => hub.confirm(9), /^There is no proposal #9$/],
		['确认一份已经确认过的', center, ({ hub }) => hub.confirm(1), /^Proposal #1 is no longer waiting for an answer$/],
	],
	计划: [
		['拿没确认的提案写目标', (c = center()) => { c.hub.propose('方案', [{ id: 'G2', text: '第二个' }]); return c; }, ({ hub }) => hub.saveWbs({ goals: ['G2'], confirm: 2 }), /^Proposal #2 has not been confirmed by the human$/],
		['拿不存在的提案写目标', center, ({ hub }) => hub.saveWbs({ goals: ['G2'], confirm: 9 }), /^Proposal #9 has not been confirmed by the human$/],
		['写提案里没有的目标', center, ({ hub }) => hub.saveWbs({ goals: ['G9'], confirm: 1 }), /^Goal G9 is not what the human confirmed\. Only the human decides/],
		['没有编号', center, ({ hub }) => hub.saveWbs({ leaves: [LEAF('')] }), /^Every task needs an id and a title$/],
		['没有标题', center, ({ hub }) => hub.saveWbs({ leaves: [LEAF('T2', { title: '' })] }), /^Every task needs an id and a title$/],
		['编号重复', center, ({ hub }) => hub.saveWbs({ leaves: [LEAF('T1')] }), /^There is already a task T1$/],
		['不属于任何目标', center, ({ hub }) => hub.saveWbs({ leaves: [LEAF('T2', { goal: 'G9' })] }), /^“T2” does not belong to any goal$/],
		['目标已经完成', (c = center()) => { doing(c).hub.submit('A', 1, { mode: 'code', head: HEAD, note: '好了' }); c.hub.dispatch('Q'); c.hub.verdict('Q', 1, { head: HEAD, pass: true, agreed: 0 }); c.hub.merged(1, HEAD); c.hub.closeGoals(); return c; }, ({ hub }) => hub.saveWbs({ leaves: [LEAF('T2')] }), /^Goal G1 is done, so no more tasks can be added to it$/],
		['没有验收标准', center, ({ hub }) => hub.saveWbs({ leaves: [LEAF('T2', { accept: '' })] }), /^“T2” has no acceptance criteria$/],
		['种类不认识', center, ({ hub }) => hub.saveWbs({ leaves: [LEAF('T2', { kind: 'doc' })] }), /^“T2”: kind must be code or reply$/],
		['优先级不是整数', center, ({ hub }) => hub.saveWbs({ leaves: [LEAF('T2', { prio: 1.5 })] }), /^“T2”: prio must be a whole number$/],
		['检查里有空的', center, ({ hub }) => hub.saveWbs({ leaves: [LEAF('T2', { checks: ['npm test', ' '] })] }), /^checks must be a list of texts$/],
		['依赖写成一个词', center, ({ hub }) => hub.saveWbs({ leaves: [LEAF('T2', { deps: 'T1' })] }), /^deps must be a list of texts$/],
		['改没有的任务', center, ({ hub }) => hub.saveWbs({ change: { T9: { title: 'x' } } }), /^There is no task T9 in the WBS$/],
		['改没有的一项', center, ({ hub }) => hub.saveWbs({ change: { T1: { state: 'done' } } }), /^state is not a field of a task that can be changed$/],
		['删没有的任务', center, ({ hub }) => hub.saveWbs({ drop: ['T9'] }), /^There is no task T9 in the WBS$/],
		['删掉别人依赖的', (c = center()) => { c.hub.saveWbs({ leaves: [LEAF('T2', { deps: ['T1'] })] }); return c; }, ({ hub }) => hub.saveWbs({ drop: ['T1'] }), /^T2 depends on T1, which does not exist$/],
	],
	暂停和恢复: [
		['PMO 要停，人类没确认', center, ({ hub }) => hub.pause({}), /^The human has not confirmed a change of goals, so work cannot be paused\. Propose the change first$/],
		['人类说继续，本来就没停', center, ({ hub }) => hub.resume({ byHuman: true }), /^Nothing is paused$/],
		['PMO 要恢复，本来就没停', center, ({ hub }) => hub.resume({ changes: [] }), /^Nothing is paused$/],
		['PMO 要恢复，是人类叫停的', (c = center()) => { c.hub.pause({ byHuman: true }); return c; }, ({ hub }) => hub.resume({ changes: [] }), /^The human stopped the work, so only the human can resume it$/],
		['改完计划没说任务怎么办', () => revising(center()), ({ hub }) => hub.resume({}), /^The goals have changed\. Say what happens to every task that is not closed$/],
		['漏了一条任务', () => revising(center()), ({ hub }) => hub.resume({ changes: [] }), /^These tasks have no decision yet: #1$/],
		['说的是没有的任务', () => revising(center()), ({ hub }) => hub.resume({ changes: [{ issue: 1, action: 'keep' }, { issue: 9, action: 'void', note: 'x' }] }), /^There is no task #9$/],
		['改写没写理由', () => revising(center()), ({ hub }) => hub.resume({ changes: [{ issue: 1, action: 'rewrite' }] }), /^Task #1: note is missing$/],
		['处置不认识', () => revising(center()), ({ hub }) => hub.resume({ changes: [{ issue: 1, action: 'drop', note: 'x' }] }), /^Task #1: action must be keep, rewrite or void$/],
		['改写没有的一项', () => revising(center()), ({ hub }) => hub.resume({ changes: [{ issue: 1, action: 'rewrite', note: 'x', set: { goal: 'G2' } }] }), /^goal is not a field of a task that can be changed$/],
		['把验收标准改没了', () => revising(center()), ({ hub }) => hub.resume({ changes: [{ issue: 1, action: 'rewrite', note: 'x', set: { accept: ' ' } }] }), /^accept must not be empty$/],
		['检查写成一个词', () => revising(center()), ({ hub }) => hub.resume({ changes: [{ issue: 1, action: 'rewrite', note: 'x', set: { checks: 'npm test' } }] }), /^checks must be a list of texts$/],
	],
	处理卡住的任务: [
		['没有这条', center, ({ hub }) => hub.resolve(9, { action: 'reopen', note: 'x' }), /^There is no task #9$/],
		['没写理由', () => stuck(center()), ({ hub }) => hub.resolve(1, { action: 'reopen' }), /^note is missing$/],
		['处置不认识', () => stuck(center()), ({ hub }) => hub.resolve(1, { action: 'retry', note: 'x' }), /^action must be reopen, recheck or void$/],
		['没有等着审的产物，却要重审', () => stuck(center()), ({ hub }) => hub.resolve(1, { action: 'recheck', note: 'x' }), /^#1 has no result waiting for review\. Use reopen or void$/],
		['终止别人依赖的', (c = center()) => { c.hub.saveWbs({ leaves: [LEAF('T2', { deps: ['T1'] })] }); return stuck(c); }, ({ hub }) => hub.resolve(1, { action: 'void', note: 'x' }), /^T2 depends on T1, which is void\. Change the dependencies of T2 first, or void it as well$/],
	],
	交付: [
		['要求已经改过', () => doing(center()), ({ hub }) => hub.submit('A', 1, { mode: 'code', head: HEAD, note: '好了', epoch: 7 }), /^The requirements have been rewritten, so this result no longer applies$/],
		['没写说明', () => doing(center()), ({ hub }) => hub.submit('A', 1, { mode: 'code', head: HEAD, note: ' ' }), /^note is missing$/],
		['说明根本没给', () => doing(center()), ({ hub }) => hub.submit('A', 1, { mode: 'code', head: HEAD }), /^note is missing$/],
		['没有提交', () => doing(center()), ({ hub }) => hub.submit('A', 1, { mode: 'code', head: '', note: '好了' }), /^There is no result: no code was changed/],
		['提交号不完整', () => doing(center()), ({ hub }) => hub.submit('A', 1, { mode: 'solved', head: 'abc123', note: '好了' }), /^There is no result: no code was changed/],
		['代码任务交答复', () => doing(center()), ({ hub }) => hub.submit('A', 1, { mode: 'reply', head: '写完了' }), /^There is no result: no code was changed/],
		['答复是空的', () => doing(center({ leaves: [LEAF('T1', { kind: 'reply' })] })), ({ hub }) => hub.submit('A', 1, { mode: 'reply', head: ' ' }), /^The answer is empty$/],
		['答复任务交代码', () => doing(center({ leaves: [LEAF('T1', { kind: 'reply' })] })), ({ hub }) => hub.submit('A', 1, { mode: 'code', head: HEAD, note: '好了' }), /^The answer is empty$/],
		['做不下去却没说原因', () => doing(center()), ({ hub }) => hub.block('A', 1, ' '), /^Say why$/],
		['声明的种类不认识', () => doing(center()), ({ hub }) => hub.declare('A', 1, { what: 'all', reason: 'x' }), /^what must be path \(a file outside the scope\) or tests \(tests to delete\)$/],
		['声明没写是哪个文件', () => doing(center()), ({ hub }) => hub.declare('A', 1, { what: 'path', reason: 'x' }), /^Say in target which file or folder$/],
		['声明没写理由', () => doing(center()), ({ hub }) => hub.declare('A', 1, { what: 'tests', target: 'a.test.js' }), /^reason is missing$/],
	],
	审查: [
		['打回却没说问题', (c = center()) => { doing(c).hub.submit('A', 1, { mode: 'code', head: HEAD, note: '好了' }); c.hub.dispatch('Q'); return c; }, ({ hub }) => hub.verdict('Q', 1, { head: HEAD, pass: false, problems: ' ' }), /^Say what the problems are$/],
	],
	共识: [
		['种类不认识', center, ({ hub }) => hub.agreements.record({ kind: 'rule', text: 'x', why: 'y' }), /^kind must be one of: requirement, design, convention, fact, cancel$/],
		['没有内容', center, ({ hub }) => hub.agreements.record({ kind: 'design', text: ' ', why: 'y' }), /^text is missing$/],
		['没有理由', center, ({ hub }) => hub.agreements.record({ kind: 'design', text: 'x' }), /^why is missing$/],
		['取消却没说是哪一条', center, ({ hub }) => hub.agreements.record({ kind: 'cancel', why: 'y' }), /^Say in replaces which agreement to cancel$/],
		['取代没有的一条', center, ({ hub }) => hub.agreements.record({ kind: 'design', text: 'x', why: 'y', replaces: 9 }), /^There is no agreement 9$/],
		['依据的话不存在', center, ({ hub }) => hub.agreements.record({ kind: 'design', text: 'x', why: 'y', said: 9 }), /^There is no chat 9$/],
		['依据的话不是人类说的', (c = center()) => { c.hub.chat.reply('收到'); return c; }, ({ hub }) => hub.agreements.record({ kind: 'design', text: 'x', why: 'y', said: 1 }), /^chat 1 was not said by the human$/],
		['适用范围没有这一条', center, ({ hub }) => hub.agreements.record({ kind: 'design', text: 'x', why: 'y', applies: ['T9'] }), /^There is no goal or task with the id T9$/],
		['适用范围写成一个词', center, ({ hub }) => hub.agreements.record({ kind: 'design', text: 'x', why: 'y', applies: 'T1' }), /^applies must be a list of texts$/],
		['取消一条“取消”', (c = center()) => { c.hub.agreements.record({ kind: 'design', text: 'x', why: 'y' }); c.hub.agreements.record({ kind: 'cancel', why: 'z', replaces: 1 }); return c; }, ({ hub }) => hub.agreements.record({ kind: 'cancel', why: 'z', replaces: 2 }), /^Agreement 2 is itself a cancellation\. To bring the old requirement back, record it again with 2 in replaces$/],
		['取代一条已经取消的', (c = center()) => { c.hub.agreements.record({ kind: 'design', text: 'x', why: 'y' }); c.hub.agreements.record({ kind: 'cancel', why: 'z', replaces: 1 }); return c; }, ({ hub }) => hub.agreements.record({ kind: 'design', text: 'w', why: 'z', replaces: 1 }), /^Agreement 1 no longer applies: it was cancelled$/],
		['拿人类更早的话改人类定的', (c = center()) => { said(c, '用 A'); said(c, '用 B'); c.hub.agreements.record({ kind: 'design', text: '用 B', why: '人类说的', said: 2 }); return c; }, ({ hub }) => hub.agreements.record({ kind: 'design', text: '用 A', why: '人类说的', said: 1, replaces: 1 }), /^Agreement 1 is based on chat 2\. Only something the human said after that can replace it$/],
	],
};

test('每一种拒绝都说得出是什么不对，而且一个字都没改', () => {
	const wrong = []; let n = 0;
	for (const [part, rows] of Object.entries(TABLE)) for (const [name, from, act, want] of rows) {
		n += 1; const c = from(), before = everything(c.hub), no = refused(() => act(c));
		if (no === null || !want.test(no)) wrong.push(`${part}，${name}：${no === null ? '没有拒绝' : no}`);
		if (no !== null && everything(c.hub) !== before) wrong.push(`${part}，${name}：拒绝了，却改了东西`);
		c.hub.close();
	}
	assert.deepEqual(wrong, []); assert.ok(n >= 55, `只有 ${n} 条`);
});

test('一批里有一项不对，整批都不算：前面写好的也退回去，提案的那一次机会也还在', () => {
	const c = center(), { hub } = c, id = confirmed(c, [{ id: 'G2', text: '第二个' }]), before = everything(hub);
	assert.match(refused(() => hub.saveWbs({ goals: ['G2'], leaves: [LEAF('T2', { goal: 'G2' }), LEAF('T3', { goal: 'G2', accept: '' })], change: { T1: { title: '改了' } }, confirm: id })), /^“T3” has no acceptance criteria$/);
	assert.equal(everything(hub), before);
	hub.saveWbs({ goals: ['G2'], leaves: [LEAF('T2', { goal: 'G2' })], confirm: id }); assert.deepEqual(hub.list('goals', { id: 'G2' })[0], { id: 'G2', text: '第二个', extra: 0, state: 'open', at: 1_000_000_000 });
	const mid = everything(revising(center()).hub), again = revising(center());
	assert.ok(refused(() => again.hub.resume({ changes: [{ issue: 1, action: 'void', note: '不要了' }, { issue: 9, action: 'keep' }] }))); assert.equal(everything(again.hub), mid, '前面的已经终止，也要退回去');
});

test('适用范围写成目标编号、任务编号、大小写不同、写任务号，指的都是同一条；没有的说没有', () => {
	const { hub } = doing(center()), of = (id) => hub.agreements.record({ kind: 'design', text: `给 ${id} 的`, why: '试', applies: [id] }).row.applies;
	for (const id of ['G1', 'g1', ' G1 ']) assert.deepEqual(of(id), ['G1'], id);
	for (const id of ['T1', 't1', '#1', '1', '＃1']) assert.deepEqual(of(id), ['T1'], id);
	assert.deepEqual(hub.agreements.record({ kind: 'design', text: '两条都写', why: '试', applies: ['T1', '#1', 'G1'] }).row.applies, ['G1', 'T1'], '说的是同一条，只留一个');
	for (const id of ['T9', '#9', '9', 'goal', 'T1 T2', '接口']) assert.match(refused(() => of(id)), /^There is no goal or task with the id /, id);
});

test('工程师改自己还没生效的共识：原来要取代谁，改过以后还是取代谁；收回来就当没提过', () => {
	const { hub } = doing(center()), by = { by: 'A', issue: 1 };
	hub.agreements.record({ kind: 'design', text: '队里定的', why: '先定一个' }, { by: 'pmo', issue: null });
	const other = center({ leaves: [LEAF('T1'), LEAF('T2')] }); doing(other); other.hub.agreements.record({ kind: 'design', text: '甲提的', why: '试' }, by); other.hub.submit('A', 1, { mode: 'code', head: HEAD, note: '好了' }); other.hub.dispatch('Q'); other.hub.verdict('Q', 1, { head: HEAD, pass: true, agreed: 0 }); other.hub.merged(1, HEAD);
	const two = { by: 'A', issue: 2 }, first = other.hub.agreements.record({ kind: 'design', text: '乙的第一版', why: '更好', replaces: 1 }, two).row, second = other.hub.agreements.record({ kind: 'design', text: '乙的第二版', why: '再改改', replaces: first.id }, two).row;
	assert.deepEqual([first.replaces, second.replaces, other.hub.agreements.get(first.id).state, second.state], [1, 1, 'void', 'draft'], '改的是自己的草稿，取代的还是甲那条');
	const back = other.hub.agreements.record({ kind: 'cancel', why: '不改了', replaces: second.id }, two).row; assert.deepEqual([back.id, back.state], [second.id, 'void']);
	assert.equal(other.hub.agreements.get(1).state, 'active'); assert.deepEqual(other.hub.agreements.active().map((row) => row.text), ['甲提的']);
	const mine = hub.agreements.record({ kind: 'design', text: '没有取代谁', why: '试' }, by).row, next = hub.agreements.record({ kind: 'design', text: '换个说法', why: '试', replaces: mine.id }, by).row; assert.equal(next.replaces, null);
});

test('两条任务都要取消同一条共识：先完成的取消掉，后完成的不用返工，也不用再告诉一遍', () => {
	const { hub } = center({ leaves: [LEAF('T1'), LEAF('T2'), LEAF('T3')] }); hub.myWork('A'); hub.claim('A');
	const finish = (id) => { hub.submit('A', id, { mode: 'code', head: HEAD, note: '好了' }); hub.dispatch('Q'); hub.verdict('Q', id, { head: HEAD, pass: true, agreed: hub.agreements.live }); if (hub.issue(id).status === 'merging') hub.merged(id, HEAD); };
	hub.agreements.record({ kind: 'convention', text: '老办法', why: '以前的' }, { by: 'A', issue: 3 }); finish(3);
	hub.agreements.record({ kind: 'cancel', why: '用不上了', replaces: 1 }, { by: 'A', issue: 1 }); hub.agreements.record({ kind: 'cancel', why: '过时了', replaces: 1 }, { by: 'A', issue: 2 });
	finish(1); const told = hub.count('notices', { kind: 'agreed' });
	finish(2); assert.deepEqual([hub.issue(2).status, hub.issue(2).result, hub.agreements.get(1).state, hub.agreements.get(2).state, hub.agreements.get(3).state], ['closed', 'done', 'replaced', 'active', 'void']);
	assert.equal(hub.count('notices', { kind: 'agreed' }), told); assert.equal(hub.agreements.active().length, 0);
});

test('补充任务的轮次按目标记，一次补几条只算一轮；依赖没完成的不发布，领也领不到', () => {
	const { hub } = center(); hub.myWork('A');
	hub.saveWbs({ leaves: [LEAF('T2', { deps: ['T1'] }), LEAF('T3')] }); assert.equal(hub.list('goals')[0].extra, 1);
	assert.equal(hub.leaf('T2').state, 'planned'); assert.deepEqual(hub.claim('A'), [1, 2]); assert.equal(hub.issue(2).leaf, 'T3');
	hub.block('A', 1, '缺接口'); hub.resolve(1, { action: 'reopen', note: '先做别的', set: { title: '新标题', checks: ['true'] }, restart: false });
	assert.deepEqual([hub.issue(1).title, hub.issue(1).checks, Boolean(hub.issue(1).fresh), hub.issue(1).reopened], ['新标题', ['true'], false, 1]);
});

test('发布以后又添了依赖没做完的情形：领取时再看一次依赖，不会领到还不能做的', (t) => {
	const file = join(folder(t), 'hub.db'), { hub } = center({ file, leaves: [LEAF('T1'), LEAF('T2')] }); after(t, () => hub.close()); hub.myWork('A'); assert.equal(hub.issue(2).status, 'open');
	const db = new DatabaseSync(file); db.exec("update wbs set deps='[\"T1\"]' where id='T2'"); db.close();
	assert.deepEqual(hub.claim('A'), [1]); hub.submit('A', 1, { mode: 'code', head: HEAD, note: '好了' }); hub.dispatch('Q'); hub.verdict('Q', 1, { head: HEAD, pass: true, agreed: 0 }); hub.merged(1, HEAD);
	assert.deepEqual(hub.claim('A'), [2]);
});
