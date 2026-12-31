/** 等宿主的函数：不管怎么结束，都不留下定时器和监听。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { setTimeout as sleep } from 'node:timers/promises';
import { wait } from '../lib/wait.js';

test('回话了给结果，出错了给原因，当场出错的也算；没写时限就一直等；每次等完都不留下监听', async () => {
	const { signal } = new AbortController(), late = async () => { await sleep(30); return '晚了一点'; };
	assert.equal(await wait(() => 5, { signal }), 5); assert.equal(await wait(late, { signal }), '晚了一点'); assert.equal(await wait(late, { signal, ms: 1000 }), '晚了一点'); await assert.rejects(wait(async () => { throw new Error('坏了'); }, { signal }), /^Error: 坏了$/); await assert.rejects(wait(() => { throw new Error('当场坏了'); }, { signal }), /^Error: 当场坏了$/);
	await assert.rejects(wait(() => sleep(200), { signal, ms: 10 }), /^Error: No answer within 10 ms$/); assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('叫停就不等了，带回叫停的原因；已经停了的，根本不去问', async () => {
	const stop = new AbortController(), { signal } = stop, waiting = wait(() => sleep(200), { signal }); assert.equal(getEventListeners(signal, 'abort').length, 1); stop.abort(new Error('关了')); await assert.rejects(waiting, /^Error: 关了$/); assert.equal(getEventListeners(signal, 'abort').length, 0);
	let asked = 0; await assert.rejects(wait(() => { asked += 1; }, { signal }), /^Error: 关了$/); await sleep(5); assert.equal(asked, 0);
});
