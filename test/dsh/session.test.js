/** 会话适配层的计量和收场：宿主上报的 inputTokens 不含缓存命中，用量按模型实际处理的总量记。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDshLibrary, createDshSession, fileOf } from '../../lib/dsh/session.js';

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
	for (const message of ['Internal server error', '502 Bad Gateway', 'Service Unavailable', 'upstream: Gateway Timeout', 'The engine is currently overloaded', 'The server had an error while processing your request.', 'The server encountered an internal error', 'server_error', '502 {"title":"x","status":502}', 'HTTP 520: web server is down', '429 slow down', '408 too slow']) assert.equal(await ends({ code: 'PI_AI_ERROR', message }), 'down', message);
	for (const message of ['400 The server returned an error: bad schema', '422 unprocessable', '看不懂的错误']) assert.equal(await ends({ code: 'PI_AI_ERROR', message }), 'error', message);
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
	assert.deepEqual(asked, ['开场', '写交接笔记']); assert.match(denied[0], /This session has reached its limit\. Do not use any more tools; reply with the handoff note/);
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
	let guard, finish, emit, section, assemble, root; const asked = [], log = [];
	const agents = { create: async ({ sessionId, setup }) => {
		const listeners = [];
		await setup({ on: (name, listen) => { if (name === 'system-prompt/assemble') assemble = listen; }, systemPrompt: { section: (part) => { section = part; } }, tools: {
			getRegistration: (name) => ['read', 'bash'].includes(name) ? {} : undefined, get: (name) => name === 'run_code' && spec.preset === 'ptc' ? {} : undefined, register() {}, restrict() {}, guard: (check) => { guard = check; }, ...(spec.oldHost ? {} : { setRoot: (table) => { if (spec.taken) throw new Error('Only one root tool registry may be installed in each scope'); root = table; } }),
		} }, {});
		emit = (type, data) => { for (const listen of listeners) listen({ id: sessionId }, { type, data, time: 1 }); };
		return { dispose: async () => {}, agent: { session: { id: sessionId }, ctx: { on: (name, listen) => { if (name === 'session/event') listeners.push(listen); else if (name === 'agent/request-finish') finish = listen; } }, cancel() {}, whenIdle: async () => {}, followup(message) {
			asked.push(message.content); emit('turn/end', { reason: { kind: 'completed' } });
		} } };
	} };
	await createDshSession({ service: (name) => name === 'agents' ? agents : undefined, log: (row) => log.push(row) })({ role: 'pmo', cwd: '/', model: {}, baseTools: [], tools: [], guard: () => undefined, brief: '开场', system: '', patience: 600_000, ...spec });
	/** 宿主的规则：有独占的段就只留它，否则留下 assemble 返回的。 */
	const prompt = async (names) => section.complete ? [section.name] : (await (assemble ?? ((_a, _b, next) => next()))({}, {}, async () => ({ sections: [section.name, ...names].map((name) => ({ name })), variables: {} }))).sections.map((row) => row.name);
	/** 宿主把这个会话里登记过的所有工具交给会话自己的工具表，模型看到的是表里留下的。 */
	const table = (all) => { if (!root) return null; const drop = root.include({ get: (name) => all.find((tool) => tool.name === name), getAll: () => all }); assert.equal(typeof drop, 'function'); assert.throws(() => root.register({ name: 'late' }), /fixed set of tools/); return { shown: root.getAll({}).map((tool) => tool.name), get: (name) => root.get(name, {}) }; };
	const sdk = async (text) => (await assemble({}, {}, async () => ({ sections: [{name:'tools:sdk',text}], variables:{} }))).sections[0].text;
	return { asked, log, emit, prompt, table, sdk, ask: (name) => guard({ name, arguments: {} }), finish: (failure, next = async () => undefined, signal = new AbortController().signal) => finish({ reason: { kind: 'error', failure }, signal }, next) };
}

test('会话里只有给这个角色的工具能用。别的插件直接加进会话的（比如电脑操控），宿主的白名单拦不住，由程序拒绝', async () => {
	const { ask } = await opened({ baseTools: ['read', 'web_search'], tools: [{ name: 'read_board', description: '', parameters: {}, run: () => '' }], guard: (name) => name === 'read' ? '角色自己的规则' : undefined });
	assert.equal(ask('read_board'), undefined); assert.equal(ask('read'), '角色自己的规则', '名单里的照样要过角色自己的规则');
	for (const name of ['cua_run_code', 'cua', 'bash', 'web_search', 'task']) assert.match(ask(name) ?? '', /You have not been given/, name);
	assert.match(ask('run_code') ?? '', /You have not been given/);
});

test('没给过的工具模型根本看不到：会话用自己的工具表。换不了的宿主照常跑，靠拒绝兜底', async () => {
	const spec = { baseTools: ['read', 'web_search'], tools: [{ name: 'read_board', description: '', parameters: {}, run: () => '' }] }, all = ['read', 'cua_run_code', 'bash', 'read_board', 'cua'].map((name) => ({ name }));
	const { shown, get } = (await opened(spec)).table(all); assert.deepEqual(shown, ['read', 'read_board']); assert.equal(get('read'), all[0]); assert.equal(get('cua_run_code'), undefined); assert.equal(get('bash'), undefined);
	assert.equal((await opened({ ...spec, preset: 'ptc' })).table(all), null, 'PTC 模式的工具表只有 run_code 一个入口，不能换');
	for (const more of [{ oldHost: true }, { taken: true }]) { const { ask, asked, log, table } = await opened({ ...spec, ...more }); assert.equal(table(all), null); assert.equal(asked.length, 1, '会话照常开'); assert.match(ask('cua_run_code') ?? '', /You have not been given/); assert.equal(log.filter((row) => row.ev === 'core.tools.root').length, more.taken ? 1 : 0); }
});

test('人类发的图片和文件跟在开场消息后面，一起交给模型', async () => {
	const file = { type: 'file', attachment: { attachmentId: `sha256:${'a'.repeat(64)}`, bytes: 53, name: '树种.csv' } };
	assert.deepEqual((await opened({ attachments: [fileOf(file)] })).asked, [[{ type: 'text', text: '开场' }, file]]);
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
	for (const failure of [{ code: 'AUTH', status: 401, message: '密钥不对' }, { code: 'CONTEXT_WINDOW_EXCEEDED', message: 'maximum context length' }, { code: 'PI_AI_ERROR', message: '400 参数不对' }, { status: 422, message: '参数不对' }]) assert.equal(await wait(failure), null, '等也没用的不等');
	for (const message of ['The server had an error while processing your request.', 'Provider finish_reason: abort', '看不懂的错误']) { emit('assistant/message', { message: { content: [] } }); assert.equal(await wait({ code: 'PI_AI_ERROR', message }), 5, `${message}：不等的话，读过的全部作废`); }
	const odd = []; for (let n = 0; n < 40; n += 1) { const row = await wait({ code: 'PI_AI_ERROR', message: '看不懂的错误' }); odd.push(row); if (row === null) break; } assert.equal(odd.at(-1), null, '说不清的也不会一直等下去');
	assert.equal(await wait({ ...bad, providerRetryAfterMs: 3600_000 }), null, '要等得太久就先收场，由外层过一会儿再来');
	assert.equal(await wait(bad, async () => ({ kind: 'retry' })), 0, '宿主自己已经决定重试，不重复等');
	const stop = new AbortController(), pending = finish(bad, undefined, stop.signal); await flush(); stop.abort(); assert.equal(await pending, undefined, '人类叫停时不再等');
	assert.ok(log.some((row) => row.ev === 'core.model.wait' && row.ms === 60_000), '诊断日志里查得到');
});

/** PTC 模式下模型只有 run_code 一个入口，能调用哪些工具写在系统提示词里。 */
test('成员选了 PTC 模式：run_code 能用，工具说明留得住；别的插件的提示词照样不要', async () => {
	const others = ['persona', 'tools:ptc-only', 'tools:sdk', 'computer-use:dsh-cua'], ptc = await opened({ preset: 'ptc', baseTools: ['read'] });
	assert.equal(ptc.ask('run_code'), undefined, '程序里的每次工具调用另外检查'); assert.match(ptc.ask('cua') ?? '', /You have not been given/);
	assert.deepEqual(await ptc.prompt(others), ['ai-team', 'tools:ptc-only', 'tools:sdk']);
	const entry = name => 'Available `run_code` tool `' + name + '`:\n\nDescription\n```ts\ntools.' + name + ': (args: {}) => string;\n```';
	const original = ['SDK instructions', ...['cua','read','write'].map(entry)].join('\n\n');
	assert.equal(await ptc.sdk(original), ['SDK instructions',entry('read')].join('\n\n'));
	assert.equal(await ptc.sdk('No tools declared.'), 'No tools declared.');
	assert.deepEqual(await (await opened({})).prompt(others), ['ai-team'], '普通模式下系统提示词由程序独占');
});

/** 开一次能中途插话的会话。drive 按步推进：call 调一个工具，next 进入下一步并返回模型新看到的通知。 */
async function live(spec, drive) {
	const seen = [], tools = new Map(), log = []; let guard, concluded = false, cancelled = null, inbox = [];
	const agents = { create: async ({ sessionId, setup }) => {
		const listeners = [], emit = (type, data = {}) => { for (const listen of listeners) listen({ id: sessionId }, { type, data, time: 1 }); }; let done = Promise.resolve(), busy = false;
		await setup({ on() {}, systemPrompt: { section() {} }, tools: { getRegistration: () => undefined, get: () => undefined, register: (tool) => tools.set(tool.name, tool), restrict() {}, guard: (check) => { guard = check; } } }, {});
		const call = async (name, args = {}) => {
			const refused = guard({ name, arguments: args }), text = refused ?? await tools.get(name).execute(args, { concludeTurn: () => { concluded = true; } });
			busy = true; emit('tool/result', { message: { toolCallId: name, content: [{ type: 'text', text }] } }); busy = false; await Promise.resolve(); return text;
		};
		const next = () => { const got = inbox; inbox = []; emit('step/start'); return got.map((row) => row.content.length === 1 ? row.content[0].text : row.content); };
		return { dispose: async () => {}, agent: { session: { id: sessionId }, ctx: { on: (name, listen) => { if (name === 'session/event') listeners.push(listen); } }, cancel: (cause) => { cancelled ??= cause.reason; }, whenIdle: () => done,
			...(spec.old ? {} : { inject: (message) => { assert.equal(busy, false, '宿主正在写日志时不能再写'); if (spec.broken) throw new Error('会话关了'); assert.equal(message.source.kind, 'ai-team'); inbox.push(message); } }),
			followup() { done = (async () => { emit('step/start'); await drive({ call, next }); emit('turn/end', { reason: { kind: cancelled ? 'aborted' : 'completed' } }); })(); } } };
	} };
	const result = await createDshSession({ service: (name) => name === 'agents' ? agents : undefined, log: (row) => log.push(row) })({ role: 'agent', issue: 1, cwd: '/', model: {}, baseTools: [], guard: () => undefined, brief: '开场', system: '', begun: (ref) => seen.push(ref), ...spec });
	return { result, seen, pending: inbox, concluded, cancelled };
}
const TOOLS = [{ name: 'check', description: '', parameters: {}, run: () => '检查完' }, { name: 'finish', final: true, description: '', parameters: {}, run: () => ({ text: '已提交', end: 'done' }) }];

test('会话中途共识变了、人类又说了话：插进正在跑的会话，下一步就看到，只说一遍，图片一起带上；同一步里接着交付会被退回，看过才算数；交付以后不再打扰', async () => {
	const image = { type: 'image', attachment: { name: '截图.png', id: 'x1' } }, queue = [undefined, { text: '共识 1 变了' }, undefined, { text: '人类说：看这个界面', attachments: [fileOf(image)] }], got = []; let calls = 0;
	const { result, seen, pending, concluded } = await live({ tools: TOOLS, news: () => { calls += 1; return queue.shift(); } }, async ({ call, next }) => {
		await call('check'); got.push(next()); await call('check'); got.push(await call('finish'), next(), await call('check'), next(), await call('check'), next(), await call('finish'), await call('check'), next());
	});
	assert.deepEqual(got, [[], 'finish was not carried out yet. The program has just sent a notice. Read it, then call it again.', ['共识 1 变了'], '检查完', [[{ type: 'text', text: '人类说：看这个界面' }, image]], '检查完', [], '已提交', 'This session is over. Do not use any more tools', []]);
	assert.equal(result.ended, 'done'); assert.equal(concluded, true); assert.deepEqual(pending, []); assert.equal(calls, 5, '交付以后不再问有没有变化'); assert.equal(seen[0], result.sessionId, '会话一开始就登记编号');
});

test('通知插不进去就结束这次会话重来，不能当作已经告诉过它；宿主没有这个接口就不插，由交付前的检查兜底', async () => {
	const broken = await live({ tools: TOOLS, broken: true, news: () => ({ text: '共识变了' }) }, async ({ call }) => { await call('check'); });
	assert.equal(broken.result.ended, 'error'); assert.match(broken.result.error, /The notice could not be delivered: 会话关了/); assert.match(broken.cancelled, /news/);
	let asked = 0; const old = await live({ tools: TOOLS, old: true, news: () => { asked += 1; return { text: '共识变了' }; } }, async ({ call }) => { assert.equal(await call('finish'), '已提交'); });
	assert.equal(old.result.ended, 'done'); assert.equal(asked, 0, '没告诉它，就不能算告诉过');
});

test('读一次会话的经过：每一步是什么、谁说的都分得清；被压缩改写过的旧消息不重复；抄来的内容和思考不参与查找；读完就关', async () => {
	const at = 5, say = (kind, text) => ({ type: 'user/message', time: at, data: { source: { kind }, content: [{ type: 'text', text }] } }), out = (id, text, more = {}) => ({ type: 'tool/result', time: at, data: { message: { toolCallId: id, content: [{ type: 'text', text }], ...more } } });
	const events = [{ type: 'session/meta', time: at, data: {} }, say('runtime-context', '环境'), say('ai-team', '任务原文'),
		{ type: 'assistant/message', time: at, data: { message: { content: [{ type: 'reasoning', text: '也许是围栏' }, { type: 'text', text: '先看测试' }, { type: 'tool-call', id: 'c1', name: 'bash', arguments: '{"command":"npm test\\n# 第二行","n":3}' }, { type: 'tool-call', id: 'c2', name: 'read_memory', arguments: '{"id":"G1"}' }] } } },
		out('c1', '3 个失败', { isError: true }), out('c2', '# 目标 G1'), { ...say('ai-team', '任务原文'), surfaceOp: { replace: [0, 1] } }, say('compact-checkpoint', '摘要：已看过测试'), { ...say('ai-team', '共识有变化'), surfaceOp: 'append' }];
	let closed = 0; const reads = [], persistence = { open: async (id, mode) => { assert.deepEqual([id, mode], ['s1', 'read']); return { read: async (from, count) => { reads.push(from); return { events: events.slice(from, from + Math.min(count, 4)) }; }, close: async () => { closed += 1; } }; } };
	const { transcript } = createDshLibrary({ service: (name) => name === 'sessionPersistence' ? persistence : undefined, root: '/' }), steps = await transcript('s1');
	assert.deepEqual(steps.map((row) => `${row.kind}${row.quiet ? '（不查）' : ''}：${row.text}`), ['opening message（不查）：任务原文', 'thought（不查）：也许是围栏', 'said：先看测试', 'called bash：command: npm test\n# 第二行\nn: 3', 'called read_memory（不查）：id: G1', 'result (error)：3 个失败', 'result（不查）：# 目标 G1', 'summary of the earlier conversation（不查）：摘要：已看过测试', 'program：共识有变化']);
	assert.deepEqual(reads, [0, 4, 8, 9], '长会话分几次读完'); assert.equal(closed, 1);
	const broken = createDshLibrary({ service: () => ({ open: async () => ({ read: async () => { throw new Error('文件坏了'); }, close: async () => { closed += 1; } }) }), root: '/' }); await assert.rejects(broken.transcript('s1'), /文件坏了/); assert.equal(closed, 2, '读到一半出错也要关');
});

test('技能、MCP、附件在本机的路径都查得到；宿主没有这些服务时，当作没有，不报错', async () => {
	const services = { skills: { list: async ({ cwd }) => { assert.equal(cwd, '/p'); return [{ name: '发版', description: '怎么发版', invocation: { modelInvocable: true } }, { name: '内部', description: '不给模型用', invocation: { modelInvocable: false } }]; }, get: async (name, { cwd }) => ({ content: `${cwd} ${name}：先跑测试` }) },
		mcpManager: { list: () => [{ name: 'jira', configured: true, status: { state: 'ready' } }, { name: '坏的', configured: true, status: { state: 'error' } }, { name: '没配置', configured: false }] }, tools: { getAll: () => [{ name: 'mcp__jira__find', description: '查工单' }, { name: 'bash', description: '' }] },
		attachments: { imageHostPath: ({ id }) => `/a/${id}.png`, fileHostPath: () => undefined } };
	const library = createDshLibrary({ service: (name) => services[name], root: '/p' }), pages = await library.pages();
	assert.deepEqual(pages.map((row) => `${row.id}：${row.about}`), ['skill 发版：怎么发版', 'MCP jira：connected; tools: find', 'MCP 坏的：not connected (error)']);
	assert.equal(await pages[0].load(), '/p 发版：先跑测试'); assert.match(await pages[1].load(), /find: 查工单[\s\S]*read_mcp_resource/);
	assert.equal(library.path({ type: 'image', attachment: { id: 'x' } }), '/a/x.png'); assert.equal(library.path({ type: 'file', attachment: { id: 'x' } }), undefined);
	const none = createDshLibrary({ service: () => undefined, root: '/p' }); assert.deepEqual(await none.pages(), []); assert.equal(none.path({ type: 'file', attachment: {} }), undefined);
});

test('技能写明它的文件是什么时候改的；文件不在本机、已经没了、宿主没说在哪，就不写时间', async (t) => {
	const dir = mkdtempSync(join(tmpdir(), 'ai-team-skill-')), file = join(dir, 'SKILL.md'), when = Date.UTC(2026, 2, 5, 9, 0, 0, 250); t.after(() => rmSync(dir, { recursive: true, force: true })); writeFileSync(file, '# 发版\n'); utimesSync(file, when / 1000, when / 1000);
	const row = (name, more) => ({ name, description: name, invocation: { modelInvocable: true }, ...more }), rows = [row('有', { path: file }), row('没了', { path: join(dir, '没有.md') }), row('没说'), row('别的机器上', { path: file, resourceBase: { kind: 'directory', path: dir, host: 'remote-1' } }), row('本机目录', { path: file, resourceBase: { kind: 'directory', path: dir } })];
	const pages = await createDshLibrary({ service: (name) => name === 'skills' ? { list: async () => rows } : undefined, root: '/p' }).pages(); assert.deepEqual(pages.map((page) => [page.id, page.time ?? null]), [['skill 有', when], ['skill 没了', null], ['skill 没说', null], ['skill 别的机器上', null], ['skill 本机目录', when]]);
});

/** 宿主按会话分层登记技能：不说明是哪个会话在看，只给它自带的几个。 */
test('项目里的、用户自己的技能也查得到：借正在跑的那个会话去看，会话结束就不再借', async () => {
	const live = new Set(), own = { list: async ({ scope }) => [{ name: 'office' }, ...(scope ? [{ name: `release-${scope.id}` }] : [])].map((row) => ({ ...row, description: '' })), get: async (name, { scope }) => ({ content: `${name} ${scope?.id ?? '没有会话'}` }) };
	const agents = { create: async ({ sessionId }) => { const listeners = [], emit = (type, data = {}) => { for (const listen of listeners) listen({ id: sessionId }, { type, data, time: 1 }); }; let done; return { dispose: async () => {}, agent: { id: 'a1', session: { id: sessionId }, ctx: { on: (name, listen) => { if (name === 'session/event') listeners.push(listen); } }, cancel() {}, whenIdle: () => done, followup: () => { done = look().then(() => emit('turn/end', { reason: { kind: 'completed' } })); } } }; } };
	const service = (name) => ({ agents, skills: own })[name], library = createDshLibrary({ service, root: '/p', live }), names = async () => (await library.pages()).map((row) => row.id); let seen = null; const look = async () => { seen = [await names(), await (await library.pages())[1].load()]; };
	assert.deepEqual(await names(), ['skill office']); await createDshSession({ service, live })({ role: 'agent', issue: 1, cwd: '/', model: {}, baseTools: [], tools: [], brief: '', system: '' }); assert.deepEqual(seen, [['skill office', 'skill release-a1'], 'release-a1 a1']); assert.deepEqual(await names(), ['skill office']); assert.equal(live.size, 0);
	const failed = createDshSession({ service: (name) => name === 'agents' ? { create: async () => { throw new Error('开不了'); } } : undefined, live }); assert.equal((await failed({ role: 'agent', issue: 1, cwd: '/', model: {}, baseTools: [], tools: [], brief: '', system: '' })).ended, 'down'); assert.equal(live.size, 0);
});

test('宿主把哪几种规则文件带进了会话，由它自己发的那条消息说了算；写得认不出就当没说', async () => {
	const got = [], says = (source) => { const agents = { create: async ({ sessionId }) => {
		const listeners = [], emit = (type, data = {}) => { for (const listen of listeners) listen({ id: sessionId }, { type, data, time: 1 }); };
		return { dispose: async () => {}, agent: { session: { id: sessionId }, ctx: { on: (name, listen) => { if (name === 'session/event') listeners.push(listen); } }, cancel() {}, whenIdle: async () => {}, followup: () => { emit('user/message', { source, content: [] }); emit('turn/end', { reason: { kind: 'completed' } }); } } };
	} }; return createDshSession({ service: (name) => name === 'agents' ? agents : undefined })({ role: 'agent', issue: 1, cwd: '/', model: { provider: 'p', model: 'm' }, baseTools: [], tools: [], brief: '', system: '', loaded: (names) => got.push(names) }); };
	await says({ kind: 'agent-instructions', baselineIdentity: JSON.stringify({ instructionFileCandidates: ['AGENTS.md', '规矩.md', 3, ''] }) }); await says({ kind: 'agent-instructions', baselineIdentity: '不是 JSON' }); await says({ kind: 'agent-instructions' }); await says({ kind: 'runtime-context', baselineIdentity: '{}' });
	assert.deepEqual(got, [['AGENTS.md', '规矩.md'], [], []]);
});

test('一道选择题：不开会话，直接问一次模型，用它最低的思考档；用量照样按处理总量记', async () => {
	const calls = [], answer = (parts, { efforts = [{ id: 'low' }, { id: 'high' }], fail } = {}) => ({ prepareCall: async (route, signal, configure) => {
		if (fail) throw fail; const config = { ...route, ...configure(Object.freeze({}), { reasoning: efforts && { efforts } }) }; return { config, stream: async function* (options) { calls.push(options); for (const part of parts) yield part; } };
	} }), usage = { type: 'usage', usage: { inputTokens: 100, cacheReadTokens: 200, outputTokens: 30 } }, stop = { type: 'finish', reason: { kind: 'stop' } };
	const ask = (llm, more = {}) => createDshSession({ service: (name) => ({ llm, agents: { create: () => assert.fail('不该开会话') } })[name] })({ kind: 'decide', choice: {}, role: 'pmo', issue: null, cwd: '/', model: { provider: 'p', model: 'm', reasoningEffort: 'high', maxTokens: 9 }, system: 'S', brief: 'B', baseTools: [], tools: [], ...more });
	const good = await ask(answer([{ type: 'reasoning-delta', text: '想想' }, { type: 'text-delta', text: ' st' }, { type: 'text-delta', text: 'op\n' }, usage, stop])); assert.deepEqual(good, { ended: 'done', text: 'stop', steps: 1, input: 300, output: 30, cached: 200, error: undefined });
	assert.deepEqual(calls[0], { provider: 'p', model: 'm', reasoningEffort: 'low', system: 'S', messages: [{ role: 'user', content: [{ type: 'text', text: 'B' }] }], signal: undefined }); for (const efforts of [null, []]) { await ask(answer([stop], { efforts })); assert.ok(!('reasoningEffort' in calls.at(-1)), '不会思考的模型，不提思考档'); }
	const failed = (failure) => [{ type: 'finish', reason: { kind: 'error', failure } }]; assert.deepEqual([await ask(answer(failed({ message: 'bad gateway' })))].map((row) => [row.ended, row.error]), [['down', 'bad gateway']]); assert.equal((await ask(answer([], { fail: new Error('没有这个模型') }))).ended, 'down'); assert.equal((await ask(undefined)).ended, 'down', '宿主没有模型服务');
	for (const parts of [[], [{ type: 'text-delta', text: 'sto' }, { type: 'finish', reason: { kind: 'max-tokens' } }]]) { const row = await ask(answer(parts)); assert.equal(row.ended, 'error', '话没说完，不能算数'); assert.match(row.error, /ended with (nothing|max-tokens)/); }
	assert.equal((await ask(answer([stop]), { signal: AbortSignal.abort() })).ended, 'aborted');
});
