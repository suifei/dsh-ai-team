/**
 * 在 DSH 宿主里开一次模型会话。每次都是独立的顶层会话，用完即关，不是任何会话的子代理。
 * 会话只拿到这个角色需要的内置工具，加上程序提供的工具；系统提示词由程序独占。
 */
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measuredStep } from '../host/delivery-usage.js';
import { classifyLlmFailure, FAILURE_CATEGORY } from '../runtime/failure-policy.js';

const textOf = (content) => (content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('\n').trim();

/** 服务端出的错，有的网关只转成一句话，不带状态码；有的把状态码写在那句话的开头。 */
const SERVER_FAULT = /\bserver (?:had|hit|encountered|returned|reported) an? (?:\w+ )?error|server[ _]error|bad gateway|service unavailable|gateway time-?out|overloaded|temporarily unavailable/i;
const statusIn = (failure) => classifyLlmFailure(failure).status ?? (Number(/^\s*(?:HTTP\s+)?([45]\d\d)\b/i.exec(failure?.message ?? '')?.[1]) || null);

/** 成员选了 PTC 模式时，模型只有这一个入口，能调用哪些工具写在后面这两段系统提示词里。程序的文字和它里面的每次工具调用，都会过一遍拦截。 */
const PROGRAM = 'run_code', PROGRAM_HELP = new Set(['tools:ptc-only', 'tools:sdk']), OURS = 'ai-team';

/** 程序模式只有一个入口，宿主把同一会话中注册的其他工具也写入 SDK。按完整声明段筛选，保留用法和类型前言。
 * 这里只影响展示。宿主改变排版时，执行权限仍由下面的 guard 按工具名逐次核对。 */
function allowedSdk(text, given) {
	if (typeof text !== 'string') return text;
	const declarations = [...text.matchAll(/^Available `run_code` tool `([^`]+)`:\s*$/gm)];
	if (!declarations.length) return text;
	const parts = [text.slice(0, declarations[0].index).trimEnd()];
	for (const [i, row] of declarations.entries()) if (given.has(row[1])) parts.push(text.slice(row.index, declarations[i + 1]?.index).trimEnd());
	return parts.filter(Boolean).join('\n\n');
}

/** 程序写给模型的话。标成 user 的话，宿主会去解析里面的会话链接、/技能名和插件引用。 */
const message = (text, files = []) => ({ id: randomUUID(), role: 'user', content: [{ type: 'text', text }, ...files], source: { kind: OURS } });

/** 宿主的附件和核心的文件互转。核心只认 type 和 name，别的字段原样带着。 */
export const fileOf = (block) => ({ ...block, name: block.attachment.name });
const blockOf = ({ name, ...block }) => block;

/**
 * 成员的工具碰不得的：登录凭据、账本和诊断日志、宿主的启动配置、插件自己的程序。
 * 宿主目录里别的照常：技能的资料、人类发的附件都在那里，成员要读。
 */
export function hostFiles(home) {
	const plugin = fileURLToPath(new URL('../..', import.meta.url)), profiles = join(home, 'profiles');
	const names = existsSync(profiles) ? readdirSync(profiles) : [];
	return [...['.credentials.yaml', 'ai-team'].map((one) => join(home, one)), ...names.flatMap((name) => ['cordis.yml', 'cordis.patch.yml'].map((one) => join(profiles, name, one))), ...['index.js', 'client.js', 'lib', 'packages'].map((one) => join(plugin, one))];
}

/** 交接笔记最多问几步。写不出来就算了，不能拖住收场。每一步想多久都等。 */
const HANDOFF_STEPS = 3;

/** 等一等就会好的错误。原地等着重发，从 5 秒起翻倍，每次最多 1 分钟；服务端说了等多久，按它说的等。 */
const TRANSIENT = new Set([FAILURE_CATEGORY.SERVER, FAILURE_CATEGORY.NETWORK, FAILURE_CATEGORY.RATE_LIMIT]);
const WAIT = { first: 5_000, most: 60_000 };
const sleep = (ms, signal) => new Promise((resolve) => {
	const timer = setTimeout(done, ms);
	function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
	signal?.addEventListener('abort', done, { once: true });
	if (signal?.aborted) done();
});

function categoryOf(failure) {
	const { category } = classifyLlmFailure(failure), status = statusIn(failure);
	if (category !== FAILURE_CATEGORY.UNKNOWN) return category;
	if (status === 429) return FAILURE_CATEGORY.RATE_LIMIT;
	return status === 408 || status >= 500 || status === null && SERVER_FAULT.test(failure?.message ?? '') ? FAILURE_CATEGORY.SERVER : category;
}

/**
 * 原地等一等再发同一个请求，有没有用。服务端和网络的毛病，等。说不清是什么毛病的也等：等错了只是晚几分钟，不等，这个会话读过的东西就全丢了，
 * 连着三次还会把任务当成做不下去。请求自己有问题的（4xx），再发多少遍都一样，不等。
 */
const worthWaiting = (failure) => { const category = categoryOf(failure); return TRANSIENT.has(category) || category === FAILURE_CATEGORY.UNKNOWN && statusIn(failure) === null; };

/** 上下文超长按收场处理，内容策略按出错处理，其余能认出来的都算服务暂时不可用。 */
function outcomeOf(failure, answered) {
	const category = categoryOf(failure);
	if (category === FAILURE_CATEGORY.CONTEXT_OVERFLOW) return answered ? 'steps' : 'error';
	if (category === FAILURE_CATEGORY.POLICY) return 'error';
	return category === FAILURE_CATEGORY.UNKNOWN && answered ? 'error' : 'down';
}

/** 宿主把项目里的哪几种规则文件带进会话，由它的设置决定，写在它自己发的那条消息里。认不出就返回空的，照旧。 */
const ruleFiles = (source) => { try { const names = JSON.parse(source.baselineIdentity).instructionFileCandidates; return Array.isArray(names) ? names.filter((name) => typeof name === 'string' && name !== '') : []; } catch { return []; } };

/** 一道选择题：不开会话，直接问一次模型，几秒钟就有答案，侧栏里也不会多出一次会话。用这个模型最低的思考档；没有工具，不带项目规则和技能。 */
async function once(llm, { model: { provider, model }, system, brief, signal }) {
	let text = '', used = {}, reason;
	try {
		const call = await llm.prepareCall({ provider, model }, signal, (controls, { reasoning }) => reasoning?.efforts?.length > 0 ? { ...controls, reasoningEffort: reasoning.efforts[0].id } : controls);
		for await (const part of call.stream({ ...call.config, system, messages: [{ role: 'user', content: [{ type: 'text', text: brief }] }], signal })) {
			if (part.type === 'text-delta') text += part.text;
			else if (part.type === 'usage') used = part.usage;
			else if (part.type === 'finish') reason = part.reason;
		}
	} catch (error) { reason = { kind: 'error', failure: error }; }
	const { inputTokens = 0, outputTokens = 0, cacheReadTokens = 0, cacheWriteTokens = 0 } = used, failure = reason?.failure;
	const ended = signal?.aborted ? 'aborted' : reason?.kind === 'stop' ? 'done' : reason?.kind === 'error' ? outcomeOf(failure, false) : 'error';
	return { ended, text: text.trim(), steps: 1, input: inputTokens + cacheReadTokens + cacheWriteTokens, output: outputTokens, cached: cacheReadTokens, error: ended === 'done' ? undefined : failure?.message ?? `The model ended with ${reason?.kind ?? 'nothing'}` };
}

/** service(name)：取宿主服务。opened(spec, sessionId) / closed(...)：外层用来命名、归入工作区、关联成员。live：正在跑的会话，和 createDshLibrary 共用一份。 */
export function createDshSession({ service, preset = 'standard', opened = async () => {}, closed = async () => {}, log = () => {}, live = new Set() }) {
	return async (spec) => {
		if (spec.choice) return once(service('llm'), spec);
		const agents = service('agents'), sessionId = `session-ai-team-${randomUUID()}`;
		if (typeof agents?.create !== 'function') return { ended: 'down', text: '', error: 'The session service of the host is not available' };
		const state = { ended: null, text: '', handoff: undefined, closing: 0, steps: 0, told: 0, over: false, input: 0, output: 0, cached: 0, unmeasured: 0, answered: false, trouble: null, error: undefined };
		let agent, handle;
		const cancel = (reason) => agent?.cancel({ kind: 'hook', reason: `ai-team: ${reason}` });
		const abort = () => { state.ended ??= 'aborted'; cancel('aborted'); };
		/** 会话是怎么结束的。steps：回复或上下文到了模型自己的上限，活还没做完。 */
		const settle = () => {
			const reason = state.reason;
			if (reason?.kind === 'error' && state.ended === null) { state.error = reason.error?.message ?? 'The model request failed'; state.ended = outcomeOf(reason.error, state.answered); }
			state.ended ??= { completed: 'done', 'max-tokens': 'steps' }[reason?.kind] ?? 'error';
		};

		const setup = async (scope, self) => {
			const presets = service('agentPresets');
			if (typeof presets?.mount === 'function') await presets.mount(scope, spec.preset ?? preset);
			const allow = spec.baseTools.filter((name) => scope.tools.getRegistration(name, self) !== undefined);
			for (const tool of spec.tools) scope.tools.register({
				name: tool.name, description: tool.description, parameters: tool.parameters, host: 'independent',
				output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
				execute: async (args, call) => {
					if (tool.final && state.told === state.steps) return `${tool.name} was not carried out yet. The program has just sent a notice. Read it, then call it again.`;       // 一步里同时调了几个工具：通知要到下一步才看得到
					const value = await tool.run(args);
					if (typeof value === 'string') return value;
					if (value.end) { state.ended ??= value.end; state.over = true; call.concludeTurn(); }
					return value.text;
				},
			});
			scope.tools.restrict(allow.length > 0 ? { allow } : { deny: ['bash', 'pwsh', 'read', 'write', 'edit', 'glob', 'grep', 'skill'] });
			const program = scope.tools.get?.(PROGRAM, self) !== undefined, given = new Set([...(program ? [PROGRAM] : []), ...allow, ...spec.tools.map((tool) => tool.name)]);
			// restrict 只管继承来的工具。别的插件直接加进会话的（比如电脑操控），要换上会话自己的工具表才挡得住：没给过的模型看不到，也调不到。
			// PTC 模式的工具表只有一个入口，不能换；那里和换不成的时候，靠下面的 guard 拒绝
			let all;
			if (!program) try {
				scope.tools.setRoot?.({ register: () => { throw new Error('ai-team: this session has a fixed set of tools'); }, include: (source) => { all = source; return () => {}; }, get: (name, viewer) => given.has(name) ? all.get(name, viewer) : undefined, getAll: (viewer) => all.getAll(viewer).filter((tool) => given.has(tool.name)) });
			} catch (error) { log({ ev: 'core.tools.root', sessionId, role: spec.role, message: error?.message ?? String(error) }); }
			scope.tools.guard((call) => {
				if (state.closing > 0) return 'This session has reached its limit. Do not use any more tools; reply with the handoff note';
				if (state.over) return 'This session is over. Do not use any more tools';
				return given.has(call.name) ? spec.guard(call.name, call.arguments) : `You have not been given ${call.name}. Use the tools you have. If you cannot go on without it, stop and say what is missing`;
			});
			// 系统提示词由程序独占。PTC 模式例外：独占会把工具说明一起盖掉，模型不知道有哪些工具，所以留下那两段，别的照样不要
			scope.systemPrompt.section({ name: OURS, order: 0, complete: !program, text: spec.system });
			if (program) scope.on('system-prompt/assemble', async (_assembly, _context, next) => {
				const made = await next();
				const sections = made.sections.filter((part) => part.name === OURS || PROGRAM_HELP.has(part.name));
				return { ...made, sections: sections.map(part => part.name === 'tools:sdk' ? { ...part, text: allowedSdk(part.text, given) } : part) };
			});
		};

		try {
			const { provider, model, reasoningEffort, maxTokens } = spec.model ?? {};
			handle = await agents.create({
				sessionId, setup, ...(spec.signal ? { signal: spec.signal } : {}),
				meta: { cwd: spec.cwd, ...(service('agentPresets') ? { agentPreset: spec.preset ?? preset } : {}) },
				agentOptions: { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}), ...(maxTokens ? { maxTokens } : {}) },
			});
			agent = handle.agent; live.add(agent);
			/**
			 * 会话中途的通知（人类又说了话，共识变了），插进正在跑的会话，下一步就看得到，不管它正在用哪个工具。inject 不会唤醒已经收场的会话。
			 * 宿主正在写日志时不能再写，所以错开一拍。插不进去就结束这次会话重来：新会话的开场消息里有，不能当作已经告诉过它。
			 */
			const tell = () => {
				const fresh = state.ended === null && state.closing === 0 && typeof agent.inject === 'function' && spec.news?.();
				if (!fresh) return;
				state.told = state.steps;
				queueMicrotask(() => { try { agent.inject(message(fresh.text, fresh.attachments?.map(blockOf))); } catch (error) { state.error = `The notice could not be delivered: ${error?.message ?? error}`; cancel('news'); } });
			};
			agent.ctx.on('session/event', (session, event) => {
				if (session.id !== sessionId) return;
				if (event.type === 'step/start' && state.closing === 0) state.steps += 1;
				if (event.type === 'user/message' && event.data.source?.kind === 'agent-instructions') spec.loaded?.(ruleFiles(event.data.source));
				// 宿主的 inputTokens 不含缓存命中。这里按模型实际处理的总量记。
				const used = measuredStep(event);
				if (used?.total > 0) { state.input += used.total - used.output; state.output += used.output; state.cached += used.cached; }
				else if (used) state.unmeasured += 1;
				if (event.type === 'assistant/message') {
					state.answered = true; state.trouble = null;
					const said = textOf(event.data.message.content);
					if (state.closing > 0) state.handoff = said || state.handoff; else state.text = said || state.text;
				}
				if (event.type === 'tool/result') tell();
				if (event.type === 'step/end' && state.closing > 0 && ++state.closing > HANDOFF_STEPS) cancel('handoff');
				if (event.type === 'turn/end') state.reason = event.data.reason;
			});
			// 网关抖一下就结束会话，读过的东西全部作废。宿主自己不再重试时，在这里原地等，再发同一个请求
			agent.ctx.on('agent/request-finish', async ({ reason, signal }, next) => {
				const decided = await next();
				if (decided || reason.kind !== 'error' || !worthWaiting(reason.failure)) return decided;
				const { since, times } = state.trouble ?? { since: Date.now(), times: 0 }, ms = reason.failure.providerRetryAfterMs ?? Math.min(WAIT.first * 2 ** times, WAIT.most);
				if (Date.now() + ms - since > spec.patience) return decided;
				state.trouble = { since, times: times + 1 };
				log({ ev: 'core.model.wait', sessionId, role: spec.role, issue: spec.issue, ms, message: reason.failure.message });
				await sleep(ms, signal);
				return signal?.aborted ? decided : { kind: 'retry' };
			});
			spec.begun?.(sessionId);                                       // 先登记，做到一半断电也查得到这一次
			await opened(spec, sessionId);
			spec.signal?.addEventListener('abort', abort, { once: true });
			if (spec.signal?.aborted) return { ...state, ended: 'aborted', sessionId };
			const ask = async (text, files = []) => { agent.followup(message(text, files)); await agent.whenIdle(); };
			await ask(spec.brief, spec.attachments?.map(blockOf));
			settle();
			// 到了模型自己的上限，不等于白读：趁它还记得，在同一个会话里再问一次，把查清楚的留给下一次会话
			if (state.ended === 'steps' && spec.handoff && !spec.signal?.aborted) {
				state.closing = 1;
				await ask(spec.handoff);
				if (!state.handoff) log({ ev: 'core.handoff.missing', sessionId, role: spec.role, issue: spec.issue });
			}
			await service('sessions')?.flush?.(agent.session);            // 落盘后，成员的历史记录才读得到
		} catch (error) {
			state.error = error?.message ?? String(error);
			state.ended ??= spec.signal?.aborted ? 'aborted' : outcomeOf(error, state.answered);
		} finally {
			spec.signal?.removeEventListener('abort', abort); live.delete(agent);
			settle();
			if (state.ended === 'error') state.error ??= `The session ended unexpectedly: ${state.reason?.kind ?? 'unknown'}`;
			if (state.error) log({ ev: 'core.session.fail', sessionId, role: spec.role, issue: spec.issue, ended: state.ended, message: state.error });
			try { await handle?.dispose(); } catch (error) { log({ ev: 'core.session.dispose.fail', sessionId, message: error?.message ?? String(error) }); }
			if (state.unmeasured > 0) log({ ev: 'core.usage.missing', sessionId, role: spec.role, issue: spec.issue, model: spec.model?.model, calls: state.unmeasured, steps: state.steps });
			await Promise.resolve(closed(spec, sessionId, state)).catch(() => {});
		}
		return { ended: state.ended, text: state.text, handoff: state.handoff, steps: state.steps, input: state.input, output: state.output, cached: state.cached, error: state.error, sessionId };
	};
}

/** 工具参数一项一行，长文字照原样换行，不留 JSON 转义，才好查找。 */
const argsText = (raw) => { try { return Object.entries(JSON.parse(raw)).map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`).join('\n'); } catch { return String(raw ?? ''); } };
/** 查记录、重看任务说明的结果是抄来的，原文在别处。算进查找，同一句话会越找越多。 */
const ECHO = new Set(['read_memory', 'read_task']);

/** 宿主里的资料，都只读：会话的经过、技能、MCP、附件在本机的路径。 */
export function createDshLibrary({ service, root, live = new Set() }) {
	/** 项目里的、用户自己的技能，宿主登记在会话那一层，不说明是哪个会话在看，只查得到它自带的几个。查资料总在某个会话里，借它的就行。 */
	const view = () => { const scope = [...live].at(-1); return { cwd: root, ...(scope ? { scope } : {}) }; };
	return {
		/** 一次会话从头到尾，一步一段。quiet：看得到，但不参与全局查找。开场消息是任务原文，思考多半是没定论的猜测，都不算新内容。 */
		async transcript(id) {
			const handle = await service('sessionPersistence').open(id, 'read'), steps = [], names = new Map();
			try {
				for (let at = 0, rows; (rows = (await handle.read(at, 5000)).events).length > 0; at += rows.length) for (const { type, time, data, surfaceOp } of rows) {
					const add = (kind, text, quiet = false) => { if (text?.trim()) steps.push({ at: time, kind, text: text.trim(), quiet }); };
					if (surfaceOp !== undefined && typeof surfaceOp !== 'string') continue;                 // 压缩时改写过的旧消息，原文在前面已经有了
					if (type === 'user/message' && data.source?.kind === OURS) add(steps.length === 0 ? 'opening message' : 'program', textOf(data.content), steps.length === 0);
					else if (type === 'user/message' && data.source?.kind === 'compact-checkpoint') add('summary of the earlier conversation', textOf(data.content), true);
					else if (type === 'assistant/message') for (const block of data.message.content ?? []) {
						if (block.type === 'tool-call') { names.set(block.id, block.name); add(`called ${block.name}`, argsText(block.arguments) || '(no arguments)', ECHO.has(block.name)); } else add(block.type === 'reasoning' ? 'thought' : 'said', block.text, block.type === 'reasoning');
					} else if (type === 'tool/result') add(data.message.isError ? 'result (error)' : 'result', textOf(data.message.content), ECHO.has(names.get(data.message.toolCallId)));
				}
			} finally { await handle.close(); }
			return steps;
		},
		/** 技能给名字、说明、文件最后一次改动的时间，内容打开时再取。不是本机文件的，时间不知道。MCP 列出有哪些、连没连上、有什么工具；资源用宿主的 read_mcp_resource 读。 */
		async pages() {
			const skills = (await service('skills')?.list(view()) ?? []).filter((row) => row.invocation?.modelInvocable !== false), tools = service('tools')?.getAll?.() ?? [];
			const changed = ({ path, resourceBase }) => (path && !resourceBase?.host ? statSync(path, { throwIfNoEntry: false })?.mtimeMs : null) ?? null;
			return [...skills.map((row) => ({ id: `skill ${row.name}`, about: row.description, time: changed(row), load: async () => (await service('skills').get(row.name, view()))?.content ?? 'The content cannot be read' })),
				...(service('mcpManager')?.list() ?? []).filter((row) => row.configured).map((row) => {
					const own = tools.filter((tool) => tool.name.startsWith(`mcp__${row.name}__`)), about = `${row.status?.state === 'ready' || row.status?.state === 'connected' ? 'connected' : `not connected (${row.status?.state ?? 'unknown'})`}${own.length > 0 ? `; tools: ${own.map((tool) => tool.name.slice(row.name.length + 7)).join(', ')}` : ''}`;
					return { id: `MCP ${row.name}`, about, load: async () => `${own.map((tool) => `- ${tool.name}: ${tool.description ?? ''}`).join('\n') || 'No tools'}\nRead its resources with list_mcp_resources and read_mcp_resource. Members of the team cannot call these tools. If you need one, say so with give_up or ask_human.` };
				})];
		},
		path: ({ type, attachment }) => { const store = service('attachments'); return (type === 'image' ? store?.imageHostPath?.(attachment) : store?.fileHostPath?.(attachment)) ?? undefined; },
	};
}
