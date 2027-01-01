/** 模型想得久的时候可能一直不传数据。Node 的网络层默认 5 分钟没数据就断开，模型请求要等得住。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { MODEL_WAIT, waitForModel } from '../../lib/dsh/model-wait.js';

const after = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** 本机假服务：/quiet 先不回应，/pause 回应到一半不出声。网络层的 5 分钟在这里缩成 200 毫秒，两个入口都缩。 */
async function setup(t) {
	const server = createServer(async (request, response) => {
		if (request.url.startsWith('/quiet')) await after(1200);
		response.writeHead(200); response.write('开头');
		if (request.url.startsWith('/pause')) await after(1200);
		response.end('结尾');
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	void globalThis.Response;
	const keys = [1, 2].map((n) => Symbol.for(`undici.globalDispatcher.${n}`)).filter((key) => globalThis[key]), original = keys.map((key) => globalThis[key]), seen = [];
	const short = original.map((connector) => connector.compose((dispatch) => (request, handler) => {
		seen.push([request.path, request.headersTimeout, request.bodyTimeout]);
		return dispatch({ ...request, headersTimeout: request.headersTimeout ?? 200, bodyTimeout: request.bodyTimeout ?? 200 }, handler);
	}));
	keys.forEach((key, n) => { globalThis[key] = short[n]; });
	t.after(() => { keys.forEach((key, n) => { globalThis[key] = original[n]; }); server.closeAllConnections(); server.close(); });
	const url = `http://127.0.0.1:${server.address().port}`, body = (method) => method === 'POST' ? { body: '{}' } : {};
	return { keys, seen, short, call: async (path, method = 'POST') => (await fetch(url + path, { method, ...body(method) })).text(),
		/** 直接从指定的入口发：24 版和 26 版的 fetch 各用一个，跑在哪个版本上都要两个全测到。 */
		send: (key, path, method = 'POST') => new Promise((resolve, reject) => globalThis[key].dispatch({ origin: url, path, method, ...body(method) }, {
			// Node 22 自带的连接器使用旧回调；新版本使用 onResponse*。两套都要真正等到响应结束。
			onConnect() {}, onHeaders() { return true; }, onData() { return true; }, onComplete: () => resolve(), onError: reject,
			onRequestStart() {}, onResponseStart() {}, onResponseData() {}, onResponseEnd: () => resolve(), onResponseError: (_control, error) => reject(error),
		})) };
}

test('模型请求等得住：迟迟不回应、回应到一半不出声，都不会被网络层断开', async (t) => {
	const { call } = await setup(t);
	for (const path of ['/quiet/v1/chat/completions', '/pause/v1/chat/completions']) await assert.rejects(call(path), undefined, `对照：不放宽时 ${path} 会被断开`);
	t.after(waitForModel());
	assert.deepEqual(await Promise.all(['/quiet/v1/chat/completions', '/pause/v1/chat/completions'].map((path) => call(path))), ['开头结尾', '开头结尾']);
});

test('只放宽模型请求，至少等 1 小时；别的请求照旧，卸载后还原', async (t) => {
	const { keys, seen, short, send } = await setup(t), off = waitForModel();
	const model = ['/v1/chat/completions', '/v1/completions', '/v1/responses', '/v1/messages?beta=true', '/v1beta/models/m:streamGenerateContent?alt=sse'];
	assert.ok(MODEL_WAIT >= 3600_000);
	for (const key of keys) {
		for (const path of model) await send(key, path);
		assert.deepEqual(seen.splice(0), model.map((path) => [path, MODEL_WAIT, MODEL_WAIT]));
		await send(key, '/v1/models', 'GET'); await send(key, '/v1/messages', 'GET'); await send(key, '/upload');
		assert.deepEqual(seen.splice(0), ['/v1/models', '/v1/messages', '/upload'].map((path) => [path, undefined, undefined]));
	}
	off(); assert.ok(keys.every((key, n) => globalThis[key] === short[n]));
});
