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

/** 成员选了 PTC 预设时，模型只有这一个入口；程序里的每次工具调用会另外过一遍拦截。 */
const PROGRAM = 'run_code';

/** 交接笔记最多问几步。写不出来就算了，不能拖住收场。每一步想多久都等。 */
const HANDOFF_STEPS = 3;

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
		let agent, handle;
		const cancel = (reason) => agent?.cancel({ kind: 'hook', reason: `ai-team: ${reason}` });
		const abort = () => { state.ended ??= 'aborted'; cancel('aborted'); };
		/** 会话是怎么结束的。steps：回复或上下文到了模型自己的上限，活还没做完。 */
		const settle = () => {
			const reason = state.reason;
			if (reason?.kind === 'error' && state.ended === null) { state.error = reason.error?.message ?? '模型请求失败'; state.ended = outcomeOf(reason.error, state.answered); }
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
					const value = await tool.run(args);
					if (typeof value === 'string') return value;
					if (value.end) { state.ended ??= value.end; call.concludeTurn(); }
					return value.text;
				},
			});
			scope.tools.restrict(allow.length > 0 ? { allow } : { deny: ['bash', 'pwsh', 'read', 'write', 'edit', 'glob', 'grep', 'skill'] });
			// restrict 只管继承来的工具；别的插件直接加进会话的（比如电脑操控）它拦不住，所以没给过的一律拒绝
			const given = new Set([PROGRAM, ...allow, ...spec.tools.map((tool) => tool.name)]);
			scope.tools.guard((call) => {
				if (state.closing > 0) return '会话已经到上限，不能再用工具。直接回复交接笔记';
				return given.has(call.name) ? spec.guard(call.name, call.arguments) : `没有给你 ${call.name} 这个工具，不能用。用任务里给的工具；做不下去就停下来说明缺什么`;
			});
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
				// 宿主的 inputTokens 不含缓存命中。这里按模型实际处理的总量记。
				const used = measuredStep(event);
				if (used?.total > 0) { state.input += used.total - used.output; state.output += used.output; state.cached += used.cached; }
				else if (used) state.unmeasured += 1;
				if (event.type === 'assistant/message') {
					state.answered = true;
					const said = textOf(event.data.message.content);
					if (state.closing > 0) state.handoff = said || state.handoff; else state.text = said || state.text;
				}
				if (event.type === 'step/end' && state.closing > 0 && ++state.closing > HANDOFF_STEPS) cancel('handoff');
				if (event.type === 'turn/end') state.reason = event.data.reason;
			});
			await opened(spec, sessionId);
			spec.signal?.addEventListener('abort', abort, { once: true });
			if (spec.signal?.aborted) return { ...state, ended: 'aborted', sessionId };
			// 开场消息是程序写的。标成 user 的话，宿主会去解析里面的会话链接、/技能名和插件引用
			const ask = async (text, files = []) => { agent.followup({ id: randomUUID(), role: 'user', content: [{ type: 'text', text }, ...files], source: { kind: 'ai-team' } }); await agent.whenIdle(); };
			await ask(spec.brief, spec.attachments);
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
			spec.signal?.removeEventListener('abort', abort);
			settle();
			if (state.ended === 'error') state.error ??= `会话异常结束：${state.reason?.kind ?? '未知'}`;
			if (state.error) log({ ev: 'core.session.fail', sessionId, role: spec.role, issue: spec.issue, ended: state.ended, message: state.error });
			try { await handle?.dispose(); } catch (error) { log({ ev: 'core.session.dispose.fail', sessionId, message: error?.message ?? String(error) }); }
			if (state.unmeasured > 0) log({ ev: 'core.usage.missing', sessionId, role: spec.role, issue: spec.issue, model: spec.model?.model, calls: state.unmeasured, steps: state.steps });
			await Promise.resolve(closed(spec, sessionId, state)).catch(() => {});
		}
		return { ended: state.ended, text: state.text, handoff: state.handoff, steps: state.steps, input: state.input, output: state.output, cached: state.cached, error: state.error, sessionId };
	};
}
