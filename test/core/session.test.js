/** 会话适配层的计量和收场：宿主上报的 inputTokens 不含缓存命中，用量按模型实际处理的总量记。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDshSession } from '../../lib/core/dsh.js';

/** 最小宿主：按 usages 逐步回放，会话被叫停就不再继续。 */
function hostOf(usages) {
	return { create: async ({ sessionId }) => {
		const listeners = []; let stopped = null, done = Promise.resolve();
		const emit = (type, data = {}) => { for (const listen of listeners) listen({ id: sessionId }, { type, data, time: 1 }); };
		const agent = { session: { id: sessionId }, ctx: { on: (name, listen) => { if (name === 'session/event') listeners.push(listen); } }, cancel: (cause) => { stopped ??= cause; }, whenIdle: () => done, followup(message) {
			done = (async () => {
				// 真实宿主会解析人类输入里的会话链接，找不到那个会话就直接结束这一轮
				if (message.source.kind === 'user' && message.content[0].text.includes('dsh-session:')) { emit('turn/end', { reason: { kind: 'error', error: { code: 'SESSION_REFERENCE_READ_FAILED', message: 'failed to read referenced session' } } }); return; }
				for (const row of usages) {
					if (stopped) break;
					emit('step/start');
					if (row.retried) emit('assistant/attempt', { stream: [{ chunk: { type: 'usage', usage: row.retried } }] });
					emit('assistant/message', { message: { content: [{ type: 'text', text: '继续' }] }, usage: row.usage }); emit('step/end');
				}
				emit('turn/end', { reason: { kind: stopped ? 'aborted' : 'completed' } });
			})();
		} };
		return { agent, dispose: async () => {} };
	} };
}
const run = async (usages, more = {}) => {
	const log = [], agents = hostOf(usages);
	const session = createDshSession({ service: (name) => name === 'agents' ? agents : undefined, log: (row) => log.push(row) });
	return { log, ...await session({ role: 'agent', issue: 1, cwd: '/', model: { provider: 'p', model: 'm' }, baseTools: [], tools: [], brief: '', system: '', ...more }) };
};
/** 真实 DeepSeek 的样子：每次只有新增的 1000 是没命中的，其余都走缓存。 */
const cachedStep = (n) => ({ usage: { inputTokens: 1000, cacheReadTokens: n * 5000, outputTokens: 200, totalTokens: 1200 + n * 5000 } });

test('用量按处理总量记，缓存命中单列，失败重试也算', async () => {
	const result = await run([cachedStep(0), { ...cachedStep(1), retried: { inputTokens: 300, cacheReadTokens: 700, outputTokens: 50 } }, cachedStep(2)]);
	assert.equal(result.ended, 'done');
	assert.deepEqual({ input: result.input, output: result.output, cached: result.cached }, { input: 3000 + 15_000 + 1000, output: 650, cached: 15_700 });
	assert.deepEqual(result.log, []);
});

test('会话跑多少步、上下文多长都不打断；模型服务不报用量时写进诊断日志', async () => {
	const result = await run(Array.from({ length: 300 }, () => ({})));
	assert.equal(result.ended, 'done'); assert.equal(result.steps, 300);
	assert.deepEqual(result.log.map((row) => [row.ev, row.calls, row.steps]), [['core.usage.missing', 300, 300]]);
	assert.equal((await run(Array.from({ length: 200 }, (_, n) => cachedStep(n)))).steps, 200, '上下文滚到 100 万也不打断');
});

test('任务内容里写着会话链接也能开工：开场消息是程序写的，宿主不能当成人类输入去解析', async () => {
	const result = await run([cachedStep(0)], { brief: '把 `@[甲](dsh-session:InMyIg)` 当成普通文字，不算点名' });
	assert.equal(result.ended, 'done', result.error); assert.equal(result.steps, 1);
});

test('会话因为出错结束，诊断日志里查得到原因', async () => {
	const log = [], agents = { create: async ({ sessionId }) => {
		const listeners = [], emit = (type, data) => { for (const listen of listeners) listen({ id: sessionId }, { type, data, time: 1 }); };
		return { dispose: async () => {}, agent: { session: { id: sessionId }, ctx: { on: (name, listen) => { if (name === 'session/event') listeners.push(listen); } }, cancel() {}, whenIdle: async () => {}, followup: () => emit('turn/end', { reason: { kind: 'error', error: { code: 'SERVER', message: '网关返回 502' } } }) } };
	} };
	const session = createDshSession({ service: (name) => name === 'agents' ? agents : undefined, log: (row) => log.push(row) });
	const result = await session({ role: 'qa', issue: 7, cwd: '/', model: { provider: 'p', model: 'm' }, baseTools: [], tools: [], brief: '', system: '' });
	assert.equal(result.ended, 'down');
	assert.deepEqual(log.map((row) => [row.ev, row.role, row.issue, row.ended, row.message]), [['core.session.fail', 'qa', 7, 'down', '网关返回 502']]);
});

test('做到一半模型服务报 5xx：算服务中断，不算工程师做不出来；认不出来的错误照旧算出错', async () => {
	const ends = async (error) => {
		const agents = { create: async ({ sessionId }) => {
			const listeners = [], emit = (type, data = {}) => { for (const listen of listeners) listen({ id: sessionId }, { type, data, time: 1 }); };
			return { dispose: async () => {}, agent: { session: { id: sessionId }, ctx: { on: (name, listen) => { if (name === 'session/event') listeners.push(listen); } }, cancel() {}, whenIdle: async () => {}, followup: () => {
				emit('step/start'); emit('assistant/message', { message: { content: [{ type: 'text', text: '先看代码' }] }, ...cachedStep(0) }); emit('step/end');
				emit('step/start'); emit('step/end'); emit('turn/end', { reason: { kind: 'error', error } });
			} } };
		} };
		return (await createDshSession({ service: (name) => name === 'agents' ? agents : undefined })({ role: 'agent', issue: 1, cwd: '/', model: {}, baseTools: [], tools: [], brief: '', system: '' })).ended;
	};
	// 有的网关只转一句话，不带状态码
	for (const message of ['Internal server error', '502 Bad Gateway', 'Service Unavailable', 'upstream: Gateway Timeout', 'The engine is currently overloaded']) assert.equal(await ends({ code: 'PI_AI_ERROR', message }), 'down', message);
	assert.equal(await ends({ code: 'PI_AI_ERROR', message: '参数不对', status: 503 }), 'down');
	assert.equal(await ends({ code: 'PI_AI_ERROR', message: 'tool call is malformed' }), 'error');
});

/** 开场后干 13 步，回复到了模型自己的上限；之后再来的消息交给 later 回复。 */
function closing(later, { reason = 'max-tokens', ...more } = {}) {
	const asked = [], denied = [], log = [];
	const agents = { create: async ({ sessionId, setup }) => {
		const listeners = [], emit = (type, data = {}) => { for (const listen of listeners) listen({ id: sessionId }, { type, data, time: 1 }); };
		let guard, stopped = false, done = Promise.resolve();
		await setup({ tools: { getRegistration: () => undefined, register() {}, restrict() {}, guard: (check) => { guard = check; } }, systemPrompt: { section() {} } }, {});
		const step = (text, n, call) => { emit('step/start'); if (call) denied.push(guard(call)); emit('assistant/message', { message: { content: [{ type: 'text', text }] }, ...cachedStep(n) }); emit('step/end'); };
		const agent = { session: { id: sessionId }, ctx: { on: (name, listen) => { if (name === 'session/event') listeners.push(listen); } }, cancel() { stopped = true; }, whenIdle: () => done, followup(message) {
			asked.push(message.content[0].text); stopped = false;
			done = (async () => {
				if (asked.length === 1) { for (let n = 0; n < 13; n += 1) step(`干活 ${n}`, n); emit('turn/end', { reason: { kind: reason } }); return; }
				await later(step, () => stopped);
				emit('turn/end', { reason: { kind: stopped ? 'aborted' : 'completed' } });
			})();
		} };
		return { agent, dispose: async () => {} };
	} };
	const session = createDshSession({ service: (name) => name === 'agents' ? agents : undefined, log: (row) => log.push(row) });
	return session({ role: 'agent', issue: 1, cwd: '/', model: {}, baseTools: [], tools: [], guard: () => undefined, brief: '开场', system: '', handoff: '写交接笔记', ...more }).then((result) => ({ result, asked, denied, log }));
}
const ls = { name: 'bash', arguments: { command: 'ls' } };

test('回复到了模型自己的上限：在同一个会话里再问一次，不给工具，只要交接笔记，单独带回', async () => {
	const { result, asked, denied, log } = await closing((step) => { step('', 13, ls); step('规则：围栏里的不算点名', 13); });
	assert.deepEqual(asked, ['开场', '写交接笔记']); assert.match(denied[0], /不能再用工具/);
	assert.deepEqual([result.ended, result.handoff, result.text, result.steps], ['steps', '规则：围栏里的不算点名', '干活 12', 13], '笔记不算干活的步数，也不顶替最后一句话');
	assert.equal(result.output, 15 * 200, '写笔记用掉的也计入用量'); assert.deepEqual(log, []);
});

test('模型写交接笔记想多久都等，程序不设时限', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const { result, log } = await closing((step, stopped) => { t.mock.timers.tick(3 * 3600_000); if (!stopped()) step('规则：围栏里的不算点名', 13); });
	assert.equal(result.handoff, '规则：围栏里的不算点名'); assert.deepEqual(log, []);
});

test('交接笔记写不出来也不会拖住：最多 3 步就收场，诊断日志里查得到；正常做完的会话不问', async () => {
	const { result, log } = await closing((step, stopped) => { for (let n = 0; n < 50 && !stopped(); n += 1) step('', 13, ls); });
	assert.deepEqual([result.ended, result.handoff, result.steps], ['steps', undefined, 13]); assert.equal(result.output, 16 * 200);
	assert.deepEqual(log.map((row) => [row.ev, row.role, row.issue]), [['core.handoff.missing', 'agent', 1]]);
	assert.deepEqual((await closing(() => {}, { reason: 'completed' })).asked, ['开场']);
	assert.deepEqual((await closing(() => {}, { handoff: undefined })).asked, ['开场']);
});

/** 开一次最小的会话：宿主认识 read 和 bash，返回模型收到的消息、工具拦截（ask）、一次请求出错后的处理（finish）、最后留下哪些系统提示词（prompt）。 */
async function opened(spec) {
	let guard, finish, emit, section, assemble; const asked = [], log = [];
	const agents = { create: async ({ sessionId, setup }) => {
		const listeners = [];
		await setup({ on: (name, listen) => { if (name === 'system-prompt/assemble') assemble = listen; }, systemPrompt: { section: (part) => { section = part; } }, tools: {
			getRegistration: (name) => ['read', 'bash'].includes(name) ? {} : undefined, get: (name) => name === 'run_code' && spec.preset === 'ptc' ? {} : undefined, register() {}, restrict() {}, guard: (check) => { guard = check; },
		} }, {});
		emit = (type, data) => { for (const listen of listeners) listen({ id: sessionId }, { type, data, time: 1 }); };
		return { dispose: async () => {}, agent: { session: { id: sessionId }, ctx: { on: (name, listen) => { if (name === 'session/event') listeners.push(listen); else if (name === 'agent/request-finish') finish = listen; } }, cancel() {}, whenIdle: async () => {}, followup(message) {
			asked.push(message.content); emit('turn/end', { reason: { kind: 'completed' } });
		} } };
	} };
	await createDshSession({ service: (name) => name === 'agents' ? agents : undefined, log: (row) => log.push(row) })({ role: 'pmo', cwd: '/', model: {}, baseTools: [], tools: [], guard: () => undefined, brief: '开场', system: '', ...spec });
	/** 宿主的规则：有独占的段就只留它，否则留下 assemble 返回的。 */
	const prompt = async (names) => section.complete ? [section.name] : (await (assemble ?? ((_a, _b, next) => next()))({}, {}, async () => ({ sections: [section.name, ...names].map((name) => ({ name })), variables: {} }))).sections.map((row) => row.name);
	return { asked, log, emit, prompt, ask: (name) => guard({ name, arguments: {} }), finish: (failure, next = async () => undefined, signal = new AbortController().signal) => finish({ reason: { kind: 'error', failure }, signal }, next) };
}

test('会话里只有给这个角色的工具能用。别的插件直接加进会话的（比如电脑操控），宿主的白名单拦不住，由程序拒绝', async () => {
	const { ask } = await opened({ baseTools: ['read', 'web_search'], tools: [{ name: 'read_board', description: '', parameters: {}, run: () => '' }], guard: (name) => name === 'read' ? '角色自己的规则' : undefined });
	assert.equal(ask('read_board'), undefined); assert.equal(ask('read'), '角色自己的规则', '名单里的照样要过角色自己的规则');
	for (const name of ['cua_run_code', 'cua', 'bash', 'web_search', 'task']) assert.match(ask(name) ?? '', /没有给你/, name);
	assert.match(ask('run_code') ?? '', /没有给你/);
});

test('人类发的图片和文件跟在开场消息后面，一起交给模型', async () => {
	const file = { type: 'file', attachment: { attachmentId: `sha256:${'a'.repeat(64)}`, bytes: 53, name: '树种.csv' } };
	assert.deepEqual((await opened({ attachments: [file] })).asked, [[{ type: 'text', text: '开场' }, file]]);
	assert.deepEqual((await opened({})).asked, [[{ type: 'text', text: '开场' }]]);
});

test('模型服务临时出错（502、断线）：原地等一等再发，会话里读过的都还在；断续 10 分钟还不行才放弃这次会话', async (t) => {
	t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
	const { finish, emit, log } = await opened({}), flush = async () => { for (let n = 0; n < 20; n += 1) await Promise.resolve(); };
	/** 出一次错，返回等了多少秒才重发；没有重发返回 null。 */
	const wait = async (failure, next) => {
		let done; void finish(failure, next).then((value) => { done = { value }; }); await flush();
		for (let second = 0; second <= 700; second += 1) { if (done) return done.value?.kind === 'retry' ? second : null; t.mock.timers.tick(1000); await flush(); }
		assert.fail('一直没有结果');
	};
	const bad = { code: 'SERVER', status: 502, message: '502 Bad gateway' }, dropped = { code: 'TRANSPORT', message: 'other side closed' };
	assert.equal(await wait({ ...bad, providerRetryAfterMs: 60_000 }), 60, '服务端说等 60 秒就等 60 秒。宿主遇到超过 10 秒的会直接放弃');
	emit('assistant/message', { message: { content: [] } });
	const waits = []; for (let n = 0; n < 40; n += 1) { const row = await wait(dropped); waits.push(row); if (row === null) break; }
	assert.deepEqual(waits.slice(0, 6), [5, 10, 20, 40, 60, 60]); assert.equal(waits.at(-1), null); assert.ok(waits.reduce((sum, row) => sum + row, 0) <= 600 && waits.length > 10, '断续满 10 分钟才放弃');
	emit('assistant/message', { message: { content: [] } }); assert.equal(await wait(dropped), 5, '恢复过就重新计时');
	for (const failure of [{ code: 'AUTH', status: 401, message: '密钥不对' }, { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'maximum context length' }, { code: 'PI_AI_ERROR', message: '看不懂的错误' }]) assert.equal(await wait(failure), null, '等也没用的不等');
	assert.equal(await wait({ ...bad, providerRetryAfterMs: 3600_000 }), null, '要等得太久就先收场，由外层过一会儿再来');
	assert.equal(await wait(bad, async () => ({ kind: 'retry' })), 0, '宿主自己已经决定重试，不重复等');
	const stop = new AbortController(), pending = finish(bad, undefined, stop.signal); await flush(); stop.abort(); assert.equal(await pending, undefined, '人类叫停时不再等');
	assert.ok(log.some((row) => row.ev === 'core.model.wait' && row.ms === 60_000), '诊断日志里查得到');
});

/** PTC 模式下模型只有 run_code 一个入口，能调用哪些工具写在系统提示词里。 */
test('成员选了 PTC 模式：run_code 能用，工具说明留得住；别的插件的提示词照样不要', async () => {
	const others = ['persona', 'tools:ptc-only', 'tools:sdk', 'computer-use:dsh-cua'], ptc = await opened({ preset: 'ptc', baseTools: ['read'] });
	assert.equal(ptc.ask('run_code'), undefined, '程序里的每次工具调用另外检查'); assert.match(ptc.ask('cua') ?? '', /没有给你/);
	assert.deepEqual(await ptc.prompt(others), ['ai-team', 'tools:ptc-only', 'tools:sdk']);
	assert.deepEqual(await (await opened({})).prompt(others), ['ai-team'], '普通模式下系统提示词由程序独占');
});
