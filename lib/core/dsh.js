/**
 * 在 DSH 宿主里开一次模型会话。每次都是独立的顶层会话，用完即关，不是任何会话的子代理。
 * 会话只拿到这个角色需要的内置工具，加上程序提供的工具；系统提示词由程序独占。
 */
import { randomUUID } from 'node:crypto';
import { measuredStep } from '../host/delivery-usage.js';
import { classifyLlmFailure, FAILURE_CATEGORY } from '../runtime/failure-policy.js';

const textOf = (content) => (content ?? []).filter((block) => block.type === 'text').map((block) => block.text).join('\n').trim();

/** 有的网关把服务端错误只转成一句话，不带状态码。 */
const SERVER_FAULT = /internal server error|bad gateway|service unavailable|gateway time-?out|overloaded/i;

/** 写交接笔记的上限。写不出来就算了，不能拖住收场。实测慢的模型写一份要近 4 分钟，时间留足。 */
const HANDOFF = { steps: 3, ms: 10 * 60_000 };

/** 上下文超长按收场处理，内容策略按出错处理，其余能认出来的都算服务暂时不可用。 */
function outcomeOf(failure, answered) {
	const { category } = classifyLlmFailure(failure);
	if (category === FAILURE_CATEGORY.UNKNOWN && SERVER_FAULT.test(failure?.message ?? '')) return 'down';
	if (category === FAILURE_CATEGORY.CONTEXT_OVERFLOW) return answered ? 'steps' : 'error';
	if (category === FAILURE_CATEGORY.POLICY) return 'error';
	return category === FAILURE_CATEGORY.UNKNOWN && answered ? 'error' : 'down';
}

/**
 * service(name)：取宿主服务。opened(spec, sessionId) / closed(...)：外层用来命名、归入工作区、关联成员。
 */
export function createDshSession({ service, preset = 'standard', opened = async () => {}, closed = async () => {}, log = () => {} }) {
	return async (spec) => {
		const agents = service('agents'), sessionId = `session-ai-team-${randomUUID()}`;
		if (typeof agents?.create !== 'function') return { ended: 'down', text: '', error: '宿主的会话服务不可用' };
		const state = { ended: null, text: '', handoff: undefined, closing: 0, steps: 0, input: 0, output: 0, cached: 0, unmeasured: 0, answered: false, error: undefined };
		let agent, handle, timer;
		const cancel = (reason) => agent?.cancel({ kind: 'hook', reason: `ai-team: ${reason}` });
		const stop = (kind) => { state.ended ??= kind; cancel(kind); };
		const abort = () => stop('aborted');

		const setup = async (scope, self) => {
			const presets = service('agentPresets');
			if (typeof presets?.mount === 'function') await presets.mount(scope, spec.preset ?? preset);
			const allow = spec.baseTools.filter((name) => scope.tools.getRegistration(name, self) !== undefined);
			for (const tool of spec.tools) scope.tools.register({
				name: tool.name, description: tool.description, parameters: tool.parameters, host: 'independent',
				output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
				execute: async (args, call) => {
					const value = await tool.run(args);
					if (typeof value === 'string') return value;
					if (value.end) { state.ended ??= value.end; call.concludeTurn(); }
					return value.text;
				},
			});
			scope.tools.restrict(allow.length > 0 ? { allow } : { deny: ['bash', 'pwsh', 'read', 'write', 'edit', 'glob', 'grep', 'skill'] });
			scope.tools.guard((call) => state.closing > 0 ? '会话已经到上限，不能再用工具。直接回复交接笔记' : spec.guard(call.name, call.arguments));
			scope.systemPrompt.section({ name: 'ai-team', order: 0, complete: true, text: spec.system });
		};

		try {
			const { provider, model, reasoningEffort, maxTokens } = spec.model ?? {};
			handle = await agents.create({
				sessionId, setup, ...(spec.signal ? { signal: spec.signal } : {}),
				meta: { cwd: spec.cwd, ...(service('agentPresets') ? { agentPreset: spec.preset ?? preset } : {}) },
				agentOptions: { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}), ...(maxTokens ? { maxTokens } : {}) },
			});
			agent = handle.agent;
			agent.ctx.on('session/event', (session, event) => {
				if (session.id !== sessionId) return;
				if (event.type === 'step/start' && state.closing === 0) state.steps += 1;
				// 宿主的 inputTokens 不含缓存命中。这里按模型实际处理的总量算，否则上下文上限和用量上限都形同虚设。
				const used = measuredStep(event);
				if (used?.total > 0) { state.input += used.total - used.output; state.output += used.output; state.cached += used.cached; }
				else if (used) state.unmeasured += 1;
				if (event.type === 'assistant/message') {
					state.answered = true;
					const said = textOf(event.data.message.content);
					if (state.closing > 0) state.handoff = said || state.handoff; else state.text = said || state.text;
					state.context = used?.total ?? 0;
				}
				if (event.type === 'step/end' && state.closing > 0 && ++state.closing > HANDOFF.steps) cancel('handoff');
				if (event.type === 'step/end' && !state.ended && (state.steps >= spec.maxSteps || (spec.maxContext && state.context >= spec.maxContext))) stop('steps');
				if (event.type === 'turn/end') state.reason = event.data.reason;
			});
			await opened(spec, sessionId);
			spec.signal?.addEventListener('abort', abort, { once: true });
			timer = setTimeout(() => stop('timeout'), spec.timeoutMs);
			if (spec.signal?.aborted) return { ...state, ended: 'aborted', sessionId };
			// 开场消息是程序写的。标成 user 的话，宿主会去解析里面的会话链接、/技能名和插件引用
			const ask = async (text) => { agent.followup({ id: randomUUID(), role: 'user', content: [{ type: 'text', text }], source: { kind: 'ai-team' } }); await agent.whenIdle(); };
			await ask(spec.brief);
			// 到上限不等于白读：趁它还记得，在同一个会话里再问一次，把查清楚的留给下一次会话
			if (state.ended === 'steps' && spec.handoff && !spec.signal?.aborted) {
				clearTimeout(timer); timer = setTimeout(() => cancel('handoff'), HANDOFF.ms);
				state.closing = 1;
				await ask(spec.handoff);
				if (!state.handoff) log({ ev: 'core.handoff.missing', sessionId, role: spec.role, issue: spec.issue });
			}
			await service('sessions')?.flush?.(agent.session);            // 落盘后，成员的历史记录才读得到
		} catch (error) {
			state.error = error?.message ?? String(error);
			state.ended ??= spec.signal?.aborted ? 'aborted' : outcomeOf(error, state.answered);
		} finally {
			clearTimeout(timer);
			spec.signal?.removeEventListener('abort', abort);
			const reason = state.reason;
			if (reason?.kind === 'error' && state.ended === null) { state.error = reason.error?.message ?? '模型请求失败'; state.ended = outcomeOf(reason.error, state.answered); }
			state.ended ??= { completed: 'done', 'max-tokens': 'steps' }[reason?.kind] ?? 'error';
			if (state.ended === 'error') state.error ??= `会话异常结束：${reason?.kind ?? '未知'}`;
			if (state.error) log({ ev: 'core.session.fail', sessionId, role: spec.role, issue: spec.issue, ended: state.ended, message: state.error });
			try { await handle?.dispose(); } catch (error) { log({ ev: 'core.session.dispose.fail', sessionId, message: error?.message ?? String(error) }); }
			if (state.unmeasured > 0) log({ ev: 'core.usage.missing', sessionId, role: spec.role, issue: spec.issue, model: spec.model?.model, calls: state.unmeasured, steps: state.steps });
			await Promise.resolve(closed(spec, sessionId, state)).catch(() => {});
		}
		return { ended: state.ended, text: state.text, handoff: state.handoff, steps: state.steps, input: state.input, output: state.output, cached: state.cached, error: state.error, sessionId };
	};
}
