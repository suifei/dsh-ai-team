/** 执行 git。没拿到锁就等一等再试；锁的主人已经不在了（断电、进程被杀），清掉它接着做。 */
import { execFile } from 'node:child_process';
import { channel } from 'node:diagnostics_channel';
import { closeSync, openSync, readFileSync, rmSync, statSync } from 'node:fs';
import { uptime } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { cleanEnv } from './proc.js';

const BASE = [
	'-c', 'core.quotepath=false',                                                       // 中文文件名不转义
	'-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null',                     // 自动提交不弹签名密码框，也不触发用户的提交钩子
	'-c', 'gc.auto=0',
	'-c', 'core.fsync=added,reference', '-c', 'core.fsyncMethod=batch',                 // git 默认不等内容真正落盘。断电以后，任务库里记着的提交打开可能是空的
];

/** 锁被占着最多等多久。人类的编辑器、终端也在用同一个仓库，占一下就放。 */
export const PATIENCE = 10_000;
/** 查不出有没有进程开着它的机器上，这么久没动过才当作没有主人。 */
const LONG = 600_000;

/** 清掉一把没有主人的锁时发布 { cwd, lock, age }，打开这个项目的引擎把它记进诊断日志。 */
export const cleared = channel('ai-team.git.lock');

/** 看状态时不顺手刷新索引（GIT_OPTIONAL_LOCKS=0），否则会占住锁，和正在进行的合并、和人类自己的 git 互相顶掉。 */
function run(cwd, args, { input, env: more }) {
	return new Promise((resolve) => {
		const env = cleanEnv({ GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', ...more });
		const child = execFile('git', [...BASE, ...args], { cwd, env, maxBuffer: 256 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout, stderr: stderr || (error?.message ?? '') }));
		if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); }
	});
}

export async function git(cwd, args, { ok = true, patience = PATIENCE, ...more } = {}) {
	for (const end = Date.now() + patience; ;) {
		const row = await run(cwd, args, more), late = Date.now() >= end;
		if (row.code !== 0) {
			const locks = await locksOf(cwd, row.stderr);
			if (locks.length > 0) {
				let gone = false; for (const lock of locks) gone = await clear(cwd, lock, patience) || gone;
				if (gone) continue;
				if (!late) { await sleep(100); continue; }                                  // 没拿到锁就什么都没做，重来是安全的
			}
		}
		if (ok && row.code !== 0) throw new Error(`git ${args.join(' ')}: ${row.stderr.trim()}`);
		return row;
	}
}
export const out = async (cwd, ...args) => (await git(cwd, args)).stdout.trim();
export const split = (text) => text.split('\0').filter(Boolean);
export const list = async (cwd, ...args) => split((await git(cwd, args)).stdout);

/** git 说没拿到锁时，锁是哪个文件。索引和引用的给出锁的路径，设置文件的给出它自己的路径，reftable 格式的只说锁不上。 */
async function locksOf(cwd, said) {
	const file = /Unable to create '(.+\.lock)': File exists/.exec(said)?.[1], config = /could not lock config file (.+): File exists/.exec(said)?.[1];
	if (file) return [resolve(cwd, file)];
	if (config) return [resolve(cwd, `${config}.lock`)];
	if (!/cannot lock references/.test(said)) return [];
	const { stdout } = await run(cwd, ['rev-parse', '--git-dir', '--git-common-dir'], {});
	return [...new Set(stdout.split('\n').filter(Boolean))].map((dir) => join(resolve(cwd, dir), 'reftable', 'tables.list.lock'));
}

/** 这把锁没有主人了，就清掉它。 */
async function clear(cwd, lock, patience) {
	const at = statSync(lock, { throwIfNoEntry: false }); if (!at) return false;
	const age = Math.abs(Date.now() - at.mtimeMs), booted = Date.now() - uptime() * 1000;
	if (at.mtimeMs > booted - 2000) {                                                    // 开机以前留下的，主人不可能还在，下面的都不用查
		if (age < patience || (basename(lock) === 'index.lock' && !ours(lock))) return false; // 人类开着编辑器写提交说明的时候，会一直占着他那边的索引，那时文件并没有开着，查不出来
		const held = await opened(lock); if (held || (held === null && age < LONG)) return false;
	}
	const now = statSync(lock, { throwIfNoEntry: false }); if (now?.ino !== at.ino || now.mtimeMs !== at.mtimeMs || now.size !== at.size) return false;      // 查的这一会儿，已经换成别人的了
	rmSync(lock, { force: true }); cleared.publish({ cwd, lock, age });
	return true;
}
/** 是不是自己建的工作目录里的。那里只有自己用 git。 */
function ours(lock) { try { return /[\\/]\.ai-team[\\/](?:wt|tmp)[\\/]/.test(readFileSync(join(dirname(lock), 'gitdir'), 'utf8')); } catch { return false; } }
/** 有没有别的进程正开着这个文件。查的时候自己也开着它：连自己都查不到，说明在这台机器上查不出来，返回 null。 */
async function opened(file) {
	let fd; try { fd = openSync(file, 'r'); } catch { return null; }
	try {
		const pids = await new Promise((resolve) => { execFile('lsof', ['-t', '--', file], { timeout: PATIENCE, windowsHide: true }, (_error, stdout) => resolve(stdout.split('\n').filter(Boolean).map(Number))); });
		return pids.includes(process.pid) ? pids.some((pid) => pid !== process.pid) : null;
	} finally { closeSync(fd); }
}
