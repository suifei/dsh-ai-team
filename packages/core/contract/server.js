/**
 * 假的模型服务，验收宿主时用：按剧本回答，记下收到的每一次请求。
 * 接口是最常见的那一种（POST <url>/chat/completions），流式和一次给全都行。故意把字从中间切开发，中文被切成半个字也要接得上。
 */
import { createServer } from 'node:http';

/** 问到这么多次还不停，就是宿主自己在打转：剧本里没有哪一个需要这么多步。 */
const MOST = 60;
const USAGE = { prompt_tokens: 1000, prompt_tokens_details: { cached_tokens: 600 }, completion_tokens: 50, total_tokens: 1050 };

/**
 * plays：模型名 → 剧本 (request, n) => 这一步怎么回答，n 从 1 起。回答的写法：
 * { text, think, calls: [{ name, args }], finish, usage, status, code, message, broken, hold }
 * args 是对象，或者一段原样发出去的文字；status 是 HTTP 状态码；broken 是已经开始回答了才报的错，状态码是 200；hold 等它完成了再回答。
 * @returns {Promise<{ url: string, asked: Record<string, object[]>, close: () => Promise<void> }>}
 */
export async function modelServer(plays) {
	const asked = Object.fromEntries(Object.keys(plays).map((name) => [name, []]));
	const server = createServer(async (req, res) => {
		try {
			const parts = [];
			for await (const part of req) parts.push(part);
			if (!req.url.endsWith('/chat/completions')) { res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ object: 'list', data: Object.keys(plays).map((id) => ({ id, object: 'model' })) })); return; }
			const body = JSON.parse(Buffer.concat(parts).toString('utf8')), play = plays[body.model], log = asked[body.model] ??= [];
			log.push(Object.defineProperty(body, 'authorization', { value: req.headers.authorization ?? null }));
			const step = !play ? { status: 404, message: `There is no model ${body.model}` } : log.length > MOST ? { status: 400, message: 'The host keeps asking although the session is over' } : await play(body, log.length);
			if (step.hold) await Promise.race([step.hold, new Promise((resolve) => { res.once('close', resolve); })]);
			if (res.destroyed) return;
			if (step.status) { res.writeHead(step.status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: step.message ?? `HTTP ${step.status}`, type: 'server_error', code: step.code ?? null } })); return; }
			if (step.broken) { const fault = JSON.stringify({ error: { message: step.broken, type: 'server_error', code: null } }); if (body.stream) { res.writeHead(200, { 'content-type': 'text/event-stream' }).write(`data: ${JSON.stringify({ id: `chat-${log.length}`, object: 'chat.completion.chunk', model: body.model, choices: [{ index: 0, delta: { role: 'assistant', content: 'half ' }, finish_reason: null }] })}\n\n`); setTimeout(() => res.end(`data: ${fault}\n\n`), 5); } else res.writeHead(200, { 'content-type': 'application/json' }).end(fault); return; }
			const calls = (step.calls ?? []).map((call, at) => ({ id: `call_${log.length}_${at}`, type: 'function', function: { name: call.name, arguments: typeof call.args === 'string' ? call.args : JSON.stringify(call.args ?? {}) } }));
			const finish = step.finish ?? (calls.length > 0 ? 'tool_calls' : 'stop'), usage = step.usage ?? USAGE, head = { id: `chat-${log.length}`, created: Math.floor(Date.now() / 1000), model: body.model };
			if (!body.stream) {
				res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...head, object: 'chat.completion', choices: [{ index: 0, finish_reason: finish, message: { role: 'assistant', content: step.text ?? null, ...(step.think ? { reasoning_content: step.think } : {}), ...(calls.length > 0 ? { tool_calls: calls } : {}) } }], usage }));
				return;
			}
			res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
			const chunk = (delta, more = {}) => `data: ${JSON.stringify({ ...head, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: null }], ...more })}\n\n`, halves = (text) => [text.slice(0, Math.ceil(text.length / 2)), text.slice(Math.ceil(text.length / 2))];
			let out = chunk({ role: 'assistant', content: '' });
			if (step.think) for (const part of halves(step.think)) out += chunk({ reasoning_content: part });
			if (step.text) for (const part of halves(step.text)) out += chunk({ content: part });
			for (const [index, call] of calls.entries()) { out += chunk({ tool_calls: [{ index, id: call.id, type: 'function', function: { name: call.function.name, arguments: '' } }] }); for (const part of halves(call.function.arguments)) out += chunk({ tool_calls: [{ index, function: { arguments: part } }] }); }
			out += `data: ${JSON.stringify({ ...head, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: finish }] })}\n\ndata: ${JSON.stringify({ ...head, object: 'chat.completion.chunk', choices: [], usage })}\n\ndata: [DONE]\n\n`;
			const bytes = Buffer.from(out), cut = bytes.findIndex((byte, at) => at > bytes.length / 3 && byte >= 0x80), middle = cut < 0 ? bytes.length >> 1 : cut + 1;
			res.write(bytes.subarray(0, middle));
			setTimeout(() => res.end(bytes.subarray(middle)), 5);
		} catch (error) { if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: `The script failed: ${error?.message ?? error}` } })); }
	});
	await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
	return { url: `http://127.0.0.1:${server.address().port}/v1`, asked, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }) };
}
