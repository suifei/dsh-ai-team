/**
 * 最小的宿主：直接调模型接口，不依赖任何 agent 软件。
 * 给别的软件写适配时照着它写：session 要做到什么，全在这一个文件里，也全在宿主验收（contract）里查过。
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { ask, ModelError } from './model.js';
import { BASE } from './tools.js';

const RULES = 'AGENTS.md', IMAGE = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
/** 交接笔记最多问几次。写不出来就算了，不能拖住收场。 */
const HANDOFF_TRIES = 3;
/** 等一等再试：从 first 起翻倍，每次最多 most。 */
const WAIT = { first: 5_000, most: 60_000 };
const sleep = (ms, signal) => new Promise((done) => { const end = () => { clearTimeout(timer); signal?.removeEventListener('abort', end); done(); }, timer = setTimeout(end, ms); signal?.addEventListener('abort', end, { once: true }); });
const argsText = (args) => Object.entries(args).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`).join('\n') || '(no arguments)';

/** 人类附带的文件：图片直接给模型看，别的告诉它在哪。 */
const attached = ({ type, name, path }) => type === 'image' ? { type: 'image_url', image_url: { url: `data:${IMAGE[extname(path).toLowerCase()] ?? 'image/png'};base64,${readFileSync(path, 'base64')}` } } : { type: 'text', text: `Attached file ${name}: ${path}` };
/** 一条用户消息：文字，后面跟着图片和文件。 */
const written = (text, files = []) => files.length > 0 ? [{ type: 'text', text }, ...files.map(attached)] : text;
/** 上下文装不下了，把最早的工具结果拿掉一半，才问得出交接笔记。 */
function shorten(messages) {
	const rows = messages.filter((row) => row.role === 'tool'), half = rows.reduce((sum, row) => sum + row.content.length, 0) / 2;
	for (let gone = 0, at = 0; at < rows.length && gone < half; at += 1) { gone += rows[at].content.length; rows[at].content = '(removed to make room)'; }
}

/** url 到 /v1 为止；key 可以没有；dir 放会话记录。@returns 交给 Project 的 session 和 library */
export function createHost({ url, key, dir }) {
	mkdirSync(dir, { recursive: true });
	const fileOf = (id) => join(dir, `${id}.jsonl`);

	async function session(spec) {
		const id = randomUUID(), { signal } = spec, { model, maxTokens } = spec.model, reasoningEffort = spec.model.reasoningEffort && spec.choice ? 'low' : spec.model.reasoningEffort;      // 一道选择题，不用想
		const note = (kind, text, quiet = false) => { if (text?.trim()) appendFileSync(fileOf(id), `${JSON.stringify({ at: Date.now(), kind, text: text.trim(), quiet })}\n`); };
		const base = BASE.filter((tool) => spec.baseTools.includes(tool.name)), tools = [...base, ...spec.tools];
		const sum = { text: '', handoff: undefined, steps: 0, input: 0, output: 0, cached: 0 }, end = (ended, error) => ({ ...sum, ended, error, sessionId: id });
		if (signal?.aborted) return end('aborted');

		spec.begun?.(id);                                                     // 先登记再问模型：做到一半断电，也查得到这一次
		const rules = !spec.choice && existsSync(join(spec.cwd, RULES)) ? readFileSync(join(spec.cwd, RULES), 'utf8') : '';
		spec.loaded?.([RULES]);
		const messages = [{ role: 'system', content: spec.system }, ...(rules ? [{ role: 'user', content: `${RULES} of this project:\n\n${rules}` }] : []), { role: 'user', content: written(spec.brief, spec.attachments) }];
		note('opening message', spec.brief, true);

		/** 问一次模型。服务抖一下就原地等着再问，前面读过的都还在；等得超过 patience 才放弃。 */
		const next = async () => {
			for (let since = Date.now(), times = 0; ; times += 1) {
				try {
					const reply = await ask({ url, key, signal, body: { model, messages, ...(tools.length > 0 ? { tools: tools.map(({ name, description, parameters }) => ({ type: 'function', function: { name, description, parameters } })) } : {}), ...(maxTokens ? { max_tokens: maxTokens } : {}), ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}) } });
					sum.input += reply.usage.prompt_tokens ?? 0; sum.output += reply.usage.completion_tokens ?? 0; sum.cached += reply.usage.prompt_tokens_details?.cached_tokens ?? 0;
					note('thought', reply.think, true); note('said', reply.text);
					const calls = reply.finish === 'length' ? [] : reply.calls.filter(Boolean);     // 话没说完就断了，后面的调用也不完整
					messages.push({ role: 'assistant', content: reply.text, ...(reply.think ? { reasoning_content: reply.think } : {}), ...(calls.length > 0 ? { tool_calls: calls } : {}) });
					return { ...reply, calls };
				} catch (error) {
					const ms = error.after ?? Math.min(WAIT.first * 2 ** times, WAIT.most);
					if (signal?.aborted || error.kind !== 'wait' || Date.now() + ms - since > spec.patience) throw error;
					await sleep(ms, signal);
				}
			}
		};
		/** 执行一次工具调用，返回给模型看的文字。told：这一步里已经有通知要给它看。 */
		const use = async ({ function: { name, arguments: raw } }, told) => {
			const tool = tools.find((one) => one.name === name);
			let args;
			try { args = JSON.parse(raw || '{}'); note(`called ${name}`, argsText(args)); } catch { note(`called ${name}`, raw); return { text: 'Not carried out: the arguments are not valid JSON. Send the whole call again.', failed: true }; }
			if (!tool) return { text: `You have not been given ${name}. Use the tools you have. If you cannot go on without it, stop and say what is missing.`, failed: true };
			if (tool.final && told) return { text: `${name} was not carried out yet. The program has just sent a notice. Read it, then call it again.` };
			const no = base.includes(tool) ? spec.guard(name, args) : undefined;
			if (no) return { text: no, failed: true };
			try { const out = await tool.run(args, { cwd: spec.cwd, signal }); return typeof out === 'string' ? { text: out } : out; } catch (error) { return { text: `Failed: ${error.message}`, failed: true }; }
		};
		/** 活没做完就到头了：趁它还记得，在同一个会话里要一份交接笔记，留给下一次会话。这时不许再用工具。 */
		const handoff = async () => {
			if (!spec.handoff) return;
			messages.push({ role: 'user', content: spec.handoff });
			for (let tries = 0; tries < HANDOFF_TRIES; tries += 1) {
				const { text, calls } = await next();
				if (text.trim()) sum.handoff = text.trim();
				if (calls.length === 0) return;
				for (const call of calls) messages.push({ role: 'tool', tool_call_id: call.id, content: 'This session has reached its limit. Do not use any more tools; reply with the handoff note.' });
			}
		};

		try {
			for (;;) {
				const { text, calls, finish } = await next();
				sum.steps += 1;
				sum.text = text.trim() || sum.text;
				if (finish === 'length') { await handoff().catch(() => {}); return end(signal?.aborted ? 'aborted' : 'steps'); }
				if (finish === 'content_filter') return end('error', 'The model service refused the content');
				if (calls.length === 0) return end('done');
				const notices = [];
				for (const call of calls) {
					const { text: result, end: over, failed } = await use(call, notices.length > 0);
					if (signal?.aborted) return end('aborted');
					note(failed ? 'result (error)' : 'result', result);
					if (over) return end(over);
					messages.push({ role: 'tool', tool_call_id: call.id, content: result });
					const news = spec.news?.();                                      // 会话中途的通知：工具一返回就问，下一步就看得到
					if (news) notices.push(news);
				}
				for (const { text: said, attachments } of notices) { note('program', said); messages.push({ role: 'user', content: written(said, attachments) }); }
			}
		} catch (error) {
			if (signal?.aborted) return end('aborted');
			if (!(error instanceof ModelError)) throw error;
			if (error.kind === 'full' && sum.steps > 0) { shorten(messages); await handoff().catch(() => {}); return end('steps', error.message); }
			return end(error.kind === 'wait' || sum.steps === 0 ? 'down' : 'error', error.message);
		}
	}

	return { session, library: {
		transcript: async (id) => readFileSync(fileOf(id), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)),
		path: (file) => file.path,
	} };
}
