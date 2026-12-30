/** 运行项目命令。普通命令可以同时跑；独占命令等别的都结束再跑，用来区分“真的坏了”和“同时跑互相影响”。 */
import { spawn } from 'node:child_process';

const KEEP = 400_000;

/** 会话和测试框架留下的环境变量会改变子进程的行为，不能带进项目命令。 */
function cleanEnv(extra) {
	const env = { ...process.env, ...extra };
	for (const key of Object.keys(env)) {
		if (/^(GIT_DIR|GIT_WORK_TREE|GIT_INDEX_FILE|NODE_TEST_CONTEXT|NODE_V8_COVERAGE)$/.test(key)) delete env[key];
	}
	return env;
}

function stop(child) {
	if (child.exitCode !== null || child.signalCode !== null) return;
	try {
		if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
		else process.kill(-child.pid, 'SIGKILL');
	} catch { try { child.kill('SIGKILL'); } catch { /* 已经结束 */ } }
}

/** @returns {Promise<{ ok: boolean, code: number|null, output: string, timedOut: boolean, ms: number }>} */
export function sh(cwd, command, { env = {}, timeoutMs = 30 * 60_000, signal } = {}) {
	const started = Date.now();
	return new Promise((resolve) => {
		let head = '', tail = '', timedOut = false, settled = false;
		const child = spawn(command, {
			cwd, shell: true, windowsHide: true, detached: process.platform !== 'win32',
			env: cleanEnv(env), stdio: ['ignore', 'pipe', 'pipe'],
		});
		const take = (chunk) => {
			if (head.length < KEEP) head += chunk;
			else tail = (tail + chunk).slice(-KEEP);
		};
		for (const stream of [child.stdout, child.stderr]) { stream.setEncoding('utf8'); stream.on('data', take); }
		const timer = setTimeout(() => { timedOut = true; stop(child); }, timeoutMs);
		const abort = () => stop(child);
		signal?.addEventListener('abort', abort, { once: true });
		const finish = (code, note = '') => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener('abort', abort);
			const output = head + tail + note + (timedOut ? `\nThe command did not finish within ${Math.round(timeoutMs / 60_000)} minutes and was stopped.` : '');
			resolve({ ok: code === 0 && !timedOut, code, output, timedOut, ms: Date.now() - started });
		};
		child.on('error', (error) => finish(null, String(error.message)));
		// 后台进程可能握着输出管道不放：命令本身退出后最多再等 1 秒。
		child.on('exit', (code) => { setTimeout(() => { stop(child); finish(code); }, 1000).unref(); });
		child.on('close', (code) => finish(code));
		if (signal?.aborted) abort();
	});
}

/** 共享 / 独占锁。有人等独占时，新来的共享请求排在后面，避免独占一直等不到。 */
export class Gate {
	#running = 0;
	#exclusive = false;
	#queue = [];

	shared(work) { return this.#enter(false, work); }
	exclusive(work) { return this.#enter(true, work); }

	#enter(exclusive, work) {
		return new Promise((resolve, reject) => {
			this.#queue.push({ exclusive, start: () => Promise.resolve().then(work).then(resolve, reject) });
			this.#pump();
		});
	}

	#pump() {
		while (this.#queue.length > 0 && !this.#exclusive) {
			const next = this.#queue[0];
			if (next.exclusive && this.#running > 0) return;
			this.#queue.shift();
			this.#running += 1;
			this.#exclusive = next.exclusive;
			void next.start().finally(() => { this.#running -= 1; if (next.exclusive) this.#exclusive = false; this.#pump(); });
		}
	}
}

/** 最多同时运行 size 个。 */
export function limiter(size) {
	let running = 0;
	const queue = [];
	const pump = () => {
		while (running < size && queue.length > 0) {
			running += 1;
			void queue.shift()().finally(() => { running -= 1; pump(); });
		}
	};
	return (work) => new Promise((resolve, reject) => {
		queue.push(() => Promise.resolve().then(work).then(resolve, reject));
		pump();
	});
}

/** 一次只跑一个。 */
export const serial = () => limiter(1);
