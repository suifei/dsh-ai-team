/**
 * 模型想得久的时候，可能很长时间一个字节都不传。Node 自带的 fetch 默认 5 分钟没数据就断开，
 * 宿主没有开放这一层的配置。这里只对模型请求放宽，代理、连接池和其他请求都照旧。
 *
 * 宿主自己另有两个时限，要在模型服务的配置里改：
 * timeoutMs（多久没开始回应，默认 10 分钟）、streamIdleTimeoutMs（回应中途多久没数据，默认 5 分钟）。
 */
/** Node 自带的 fetch 从这里取连接器：24 版用第一个，26 版用第二个。 */
const CONNECTORS = [1, 2].map((n) => Symbol.for(`undici.globalDispatcher.${n}`));
const MODEL_CALL = /\/(chat\/completions|completions|responses|messages)(\?|$)|:(generate|streamGenerate)Content(\?|$)/;

/** 单次输出最长 12.8 万 token，慢的服务要一个多小时才写得完。 */
export const MODEL_WAIT = 2 * 60 * 60_000;

/** @returns {() => void} 还原 */
export function waitForModel(ms = MODEL_WAIT) {
	void globalThis.Response;                                        // 用到时 Node 才装上默认的连接器
	const undo = CONNECTORS.filter((key) => typeof globalThis[key]?.compose === 'function').map((key) => {
		const before = globalThis[key];
		const patient = before.compose((dispatch) => (request, handler) => dispatch(request.method === 'POST' && MODEL_CALL.test(request.path) ? { ...request, headersTimeout: ms, bodyTimeout: ms } : request, handler));
		globalThis[key] = patient;
		return () => { if (globalThis[key] === patient) globalThis[key] = before; };
	});
	return () => { for (const back of undo) back(); };
}
