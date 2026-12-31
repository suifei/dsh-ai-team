/** 等宿主的函数回话。它可能很慢，可能永远不回，也可能不理会 signal：都不能把记忆卡住。 */
/** @param {() => any} work  @param {{ signal: AbortSignal, ms?: number }} limits 最多等 ms 毫秒，不写就不限；signal 一响立刻不等了 */
export const wait = (work, { signal, ms = 0 }) => new Promise((resolve, reject) => {
	if (signal.aborted) return reject(signal.reason);
	const end = (settle) => (value) => { clearTimeout(timer); signal.removeEventListener('abort', stop); settle(value); }, stop = () => end(reject)(signal.reason);        // 不管怎么结束都要清掉定时器，不然进程退不出去
	const timer = ms > 0 ? setTimeout(() => end(reject)(new Error(`No answer within ${ms} ms`)), ms) : null; signal.addEventListener('abort', stop);
	Promise.resolve().then(work).then(end(resolve), end(reject));
});
