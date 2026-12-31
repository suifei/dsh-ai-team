/** 运行项目命令。普通命令可以同时跑；独占命令等别的都结束再跑，用来区分“真的坏了”和“同时跑互相影响”。 */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { count } from './messages.js';

/** 输出太长时，开头和结尾各留多少字：开头是第一个错，结尾是总结。 */
const KEEP = 400_000;
/** 命令的后台进程握着输出不放时，命令退出后最多再等多久。 */
const LINGER = 1000;

/** 会改变子进程行为的环境变量，不带进去：git 的（程序可能就是从 git 的钩子里启动的），测试框架的。 */
const LEAKS = /^(GIT_(DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|PREFIX|CONFIG|CONFIG_PARAMETERS)|NODE_TEST_CONTEXT|NODE_V8_COVERAGE)$/;
export const cleanEnv = (more) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !LEAKS.test(key))), ...more });

const WINDOWS = process.platform === 'win32', NOBODY = 'ai-team-no-such-command'; let unknown;
/**
 * 命令不存在，sh 以 127 结束；cmd.exe 以 1 结束，和测试没过分不开，只是会说一句“不是内部或外部命令”。哪种语言的 Windows 说得都不一样，
 * 所以拿一个肯定没有的名字问它一次，记下那句话，再看输出里有没有。
 */
function missing(output) { if (!WINDOWS) return false; unknown ??= spawnSync(NOBODY, { shell: true, windowsHide: true, encoding: 'utf8' }).stderr?.split(NOBODY)[1]?.trim() ?? ''; return unknown !== '' && output.includes(unknown); }

/** 连同它起的进程一起停。命令自己结束以后也要停一次：测试忘了关的服务会占着端口，还会拿旧代码去回答下一次检查。真正的守护进程自己另成一组，不受影响。 */
function stop(child) {
	try {
		if (!WINDOWS) process.kill(-child.pid, 'SIGKILL');
		else if (child.exitCode === null) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
	} catch { /* 已经没有了 */ }
}

/** @returns {Promise<{ ok: boolean, code: number|null, output: string, timedOut: boolean, ms: number }>} code 是 127：命令不存在，哪种系统都一样 */
export function sh(cwd, command, { env = {}, timeoutMs = 30 * 60_000, signal } = {}) {
	const started = Date.now();
	return new Promise((resolve) => {
		let head = '', tail = '', cut = 0, timedOut = false, settled = false, child;
		try { child = spawn(command, { cwd, shell: true, windowsHide: true, detached: !WINDOWS, env: cleanEnv(env), stdio: ['ignore', 'pipe', 'pipe'] }); }
		catch (error) { resolve({ ok: false, code: null, output: error.message, timedOut, ms: 0 }); return; }      // 起不来的原因，有的当场抛出，有的走下面的 error
		const take = (chunk) => {
			const room = KEEP - head.length;
			head += chunk.slice(0, room);
			const rest = tail + chunk.slice(room);
			tail = rest.slice(-KEEP); cut += rest.length - tail.length;
		};
		for (const stream of [child.stdout, child.stderr]) { stream.setEncoding('utf8'); stream.on('data', take); }
		const timer = setTimeout(() => { timedOut = true; stop(child); }, timeoutMs), abort = () => stop(child);
		signal?.addEventListener('abort', abort, { once: true });
		const finish = (code, note = '') => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			signal?.removeEventListener('abort', abort);
			stop(child);
			const said = `${head}${cut > 0 ? `\n… (${count(cut, 'character')} left out) …\n` : ''}${tail}`;
			resolve({ ok: code === 0, code: code && missing(said) ? 127 : code, output: [said, note].filter(Boolean).join('\n'), timedOut, ms: Date.now() - started });
		};
		const over = (code, by) => finish(code, timedOut ? `The command did not finish within ${count(Math.round(timeoutMs / 60_000), 'minute')} and was stopped.` : by && !signal?.aborted ? `The command was ended by the signal ${by}.` : '');
		child.on('error', (error) => finish(null, existsSync(cwd) ? error.message : `The folder ${cwd} does not exist.`));
		child.on('exit', (code, by) => { clearTimeout(timer); setTimeout(over, LINGER, code, by).unref(); });
		child.on('close', over);
		if (signal?.aborted) abort();
	});
}

/** 命令交给哪个解释器跑。写命令的人要知道，两边的写法不一样。 */
export const SHELL = WINDOWS ? 'cmd.exe' : '/bin/sh';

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
			void next.start().finally(() => { this.#running -= 1; this.#exclusive = false; this.#pump(); });
		}
	}
}

/**
 * 最多同时运行 size 个，别的排队。size 可以是函数，随时会变；变大了叫一声 pump，排着的才知道。
 * ahead：不排队，马上做，但照样占一个位子。
 */
export function limiter(size) {
	const most = typeof size === 'function' ? size : () => size, queue = [];
	let running = 0;
	const begin = (one) => { running += 1; void one().finally(() => { running -= 1; pump(); }); };
	const pump = () => { while (running < most() && queue.length > 0) begin(queue.shift()); };
	const run = (work, { ahead = false } = {}) => new Promise((resolve, reject) => {
		const one = () => Promise.resolve().then(work).then(resolve, reject);
		if (ahead) begin(one); else { queue.push(one); pump(); }
	});
	return Object.assign(run, { pump });
}

/** 一次只跑一个。 */
export const serial = () => limiter(1);
