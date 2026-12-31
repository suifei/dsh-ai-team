/**
 * 调一次模型。接口是最常见的那一种：POST <url>/chat/completions，流式返回。
 * 不用 fetch：它五分钟没收到数据就断开，而模型想得久的时候一个字都不发。
 */
import { request as http } from 'node:http';
import { request as https } from 'node:https';

/** kind：wait 等一等可能就好；full 上下文装不下了；no 再试也没用。after：服务端说要等多久，毫秒。 */
export class ModelError extends Error {
	constructor(message, kind, after) { super(message); this.kind = kind; this.after = after; }
}
const FULL = /context[ _]?(?:length|window)|maximum context|too many tokens|prompt is too long|reduce the length/i;
function refused(status, body, headers) {
	let message = body.slice(0, 500), code = '';
	try { const { error } = JSON.parse(body); message = error?.message ?? message; code = error?.code ?? ''; } catch { /* 不是 JSON，原文照给 */ }
	const seconds = Number(headers['retry-after']);
	return new ModelError(`HTTP ${status}: ${message}`, status === 408 || status === 429 || status >= 500 ? 'wait' : FULL.test(`${code} ${message}`) ? 'full' : 'no', seconds > 0 ? seconds * 1000 : undefined);
}

function post(url, key, body, signal, quiet) {
	return new Promise((resolve, reject) => {
		const at = new URL(`${url.replace(/\/$/, '')}/chat/completions`), lost = (error) => reject(signal?.aborted ? error : new ModelError(`Cannot reach the model service: ${error.message}`, 'wait'));
		const call = (at.protocol === 'https:' ? https : http)(at, { method: 'POST', signal, headers: { 'content-type': 'application/json', accept: 'text/event-stream', ...(key ? { authorization: `Bearer ${key}` } : {}) } }, resolve);
		call.setTimeout(quiet, () => call.destroy(new Error(`no data for ${Math.round(quiet / 60_000)} minutes`)));
		call.once('error', lost).end(JSON.stringify(body));
	});
}

/** 流式的一行一行。汉字可能正好被切在两段中间，按字节流解码，不会出现半个字。 */
async function* lines(response) {
	let rest = '';
	response.setEncoding('utf8');
	for await (const part of response) { const all = (rest + part).split('\n'); rest = all.pop(); yield* all; }
	if (rest) yield rest;
}

/** @returns {Promise<{ text: string, think: string, calls: object[], finish: string, usage: object }>} */
export async function ask({ url, key, body, signal, quiet = 2 * 3600_000 }) {
	const response = await post(url, key, { ...body, stream: true, stream_options: { include_usage: true } }, signal, quiet), reply = { text: '', think: '', calls: [], finish: '', usage: {} };
	if (response.statusCode !== 200) { const parts = []; for await (const part of response) parts.push(part); throw refused(response.statusCode, Buffer.concat(parts).toString('utf8'), response.headers); }
	try {
		for await (const line of lines(response)) {
			if (!line.startsWith('data:') || line.slice(5).trim() === '[DONE]') continue;
			const chunk = JSON.parse(line.slice(5)), [choice] = chunk.choices ?? [];
			if (chunk.error) throw new ModelError(chunk.error.message ?? 'The model service reported an error', FULL.test(chunk.error.message) ? 'full' : 'wait');
			if (chunk.usage) reply.usage = chunk.usage;
			reply.finish = choice?.finish_reason ?? reply.finish;
			reply.text += choice?.delta?.content ?? '';
			reply.think += choice?.delta?.reasoning_content ?? choice?.delta?.reasoning ?? '';
			for (const part of choice?.delta?.tool_calls ?? []) {
				const call = reply.calls[part.index ?? 0] ??= { id: '', type: 'function', function: { name: '', arguments: '' } };
				call.id ||= part.id ?? '';
				call.function.name ||= part.function?.name ?? '';
				call.function.arguments += part.function?.arguments ?? '';
			}
		}
	} catch (error) { throw error instanceof ModelError || signal?.aborted ? error : new ModelError(`The reply broke off: ${error.message}`, 'wait'); }
	if (!reply.finish || /^(abort|error)/.test(reply.finish)) throw new ModelError('The reply broke off before it was finished', 'wait');
	return reply;
}
