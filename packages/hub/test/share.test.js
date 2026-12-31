/** 几个程序共用一个库：一起干活不会抢到同一条；只许一个用的时候，第二个进不来，前一个没了马上让出来。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Hub, Refused } from '../index.js';
import { after, center, elsewhere, everything, folder, LEAF, LEASE, opened, refused } from './kit.js';

test('八个程序抢 120 条任务，没有一条被领两次', async (t) => {
	const file = join(folder(t), 'hub.db'), { hub } = center({ file, now: Date.now, quota: 40, leaves: Array.from({ length: 120 }, (_, k) => LEAF(`L${k}`)) }); after(t, () => hub.close()); const names = Array.from({ length: 8 }, (_, k) => `A${k}`);
	const got = await Promise.all(names.map((name) => elsewhere(`const hub = new Hub(args[0], { quota: 40 }), got = []; hub.myWork(args[1]); await new Promise((next) => setTimeout(next, 200));
		for (let k = 0; k < 60; k += 1) { got.push(...hub.claim(args[1], 1)); hub.myWork(args[1]); } hub.close(); console.log(JSON.stringify(got));`, [file, name])));
	assert.deepEqual(got.map((row) => row.err), names.map(() => '')); const all = got.flatMap((row) => JSON.parse(row.out)); assert.equal(all.length, 120); assert.equal(new Set(all).size, 120); assert.equal(hub.count('issues', { status: 'claimed' }), 120); assert.ok(got.filter((row) => row.out.length > 5).length > 1, '真的是几个程序一起在领');
});

/** 占着锁、又没有别处再提到它的程序，做过一次垃圾回收。 */
const HOLDING = "(() => { new Hub(args[0], { exclusive: true }).set('b', 2); })(); (await import('node:v8')).setFlagsFromString('--expose-gc'); (await import('node:vm')).runInNewContext('gc')(); await new Promise((next) => setTimeout(next, 50)); writeSync(1, 'open'); setInterval(() => {}, 1000);";

test('只许一个程序用：第二个进不来，说得出原因；关掉、被杀掉以后马上让出来，不关就一直占着；没说只许一个的，照样能打开看', async (t) => {
	const file = join(folder(t), 'hub.db'), first = new Hub(file, { exclusive: true }), says = 'another program (or another window) is already running this project. Close it there first.';
	assert.throws(() => new Hub(file, { exclusive: true }), (error) => error instanceof Refused && error.what.say === 'in_use' && error.message === says); const other = await elsewhere('try { new Hub(args[0], { exclusive: true }); } catch (error) { console.log(error instanceof Refused, error.what.say); }', [file]); assert.equal(other.out.trim(), 'true in_use');
	first.set('a', 1); const reader = opened(t, file); assert.equal(reader.get('a'), 1); first.close(); first.close(); new Hub(file, { exclusive: true }).close();
	let killed = false; const dead = await elsewhere(HOLDING, [file], { started: (child) => { if (killed) return; killed = true; assert.throws(() => new Hub(file, { exclusive: true }), /already running/); child.kill('SIGKILL'); } });
	assert.notEqual(dead.signal ?? dead.code, 0); const next = opened(t, file, { exclusive: true }); assert.equal(next.get('b'), 2);
});

test('别的程序写的，这边马上看得到；几件事放在一次里做，中途出错就全部退回，只通知一次', (t) => {
	const file = join(folder(t), 'hub.db'); let told = 0; const { hub } = center({ file, now: Date.now, changed: () => { told += 1; } }); after(t, () => hub.close()); const other = opened(t, file); other.myWork('A'); assert.deepEqual(other.claim('A'), [1]); assert.equal(hub.issue(1).status, 'claimed');
	const before = everything(hub); told = 0; assert.match(refused(() => hub.tx(() => { hub.say(1, 'pmo', '先写一句'); hub.chat.hear('再说一句'); hub.confirm(99); })), /There is no proposal #99/); assert.equal(everything(hub), before); assert.equal(told, 0, '没做成的不通知');
	assert.equal(hub.tx(() => { hub.say(1, 'pmo', '一'); hub.tx(() => hub.say(1, 'pmo', '二')); return '好'; }), '好'); assert.equal(told, 1); assert.deepEqual(other.talk(1).map((row) => row.body), ['一', '二']);
});

test('内容变了才通知：反复来问、什么都没变的不叫，也不写盘；报到过了租期的五分之一才再写一次，时钟拨回去也接得上', () => {
	let told = 0; const c = center({ leaves: [LEAF('T1'), LEAF('T2', { deps: ['T1'] })], changed: () => { told += 1; } }), { hub } = c, seen = () => hub.list('agents')[0].seen, lease = () => hub.issue(1).lease, START = 1_000_000_000;
	hub.myWork('A'); assert.deepEqual(hub.claim('A'), [1]); told = 0; for (let n = 0; n < 10; n += 1) { hub.myWork('A'); hub.publish(); hub.sweep(); assert.deepEqual(hub.claim('A'), []); assert.equal(hub.dispatch('Q'), null); hub.set('commands', hub.commands); assert.deepEqual(hub.closeGoals(), []); hub.offline('没有这个人'); } assert.equal(told, 0);
	c.later(LEASE / 5 - 1); hub.myWork('A'); assert.deepEqual([told, seen(), lease()], [0, START, START + LEASE]); c.later(1); hub.myWork('A'); assert.deepEqual([told, seen(), lease()], [1, START + LEASE / 5, START + LEASE / 5 + LEASE]);
	c.later(-3 * LEASE); hub.myWork('A'); assert.deepEqual([told, seen(), lease()], [2, START + LEASE / 5 - 3 * LEASE, START + LEASE / 5 - 2 * LEASE], '不改过来的话，这个人要过很久才算不在了'); c.later(LEASE); assert.deepEqual(hub.sweep(), []); c.later(1); assert.deepEqual(hub.sweep(), [1]); assert.equal(told, 3);
});

test('查记录：条件写错了马上说，不会悄悄返回空的', () => {
	const { hub } = center({ leaves: [LEAF('T1'), LEAF('T2'), LEAF('T3', { deps: ['T1'] })] }); hub.myWork('A'); hub.claim('A', 1);
	assert.deepEqual(hub.list('issues', { status: ['open', 'claimed'] }).map((row) => row.id), [1, 2]); assert.deepEqual([hub.count('issues'), hub.count('issues', { status: 'open' }), hub.count('issues', { status: [] }), hub.count('issues', { owner: null })], [2, 1, 0, 1]); assert.deepEqual(hub.list('wbs', { deps: ['T1'] }).length, 0, '数组是“其中之一”');
	for (const [bad, why] of [[() => hub.list('issue'), /There is no kind of record called issue/], [() => hub.list('issues', { state: 'open' }), /issues has no field state/], [() => hub.count("issues; drop table issues"), /There is no kind of record/], [() => hub.list('issues', { 'id is not null; --': 1 }), /has no field/], [() => hub.track(1, { status: 'closed' }), /status cannot be tracked/]]) assert.throws(bad, (error) => error instanceof TypeError && why.test(error.message));
});
