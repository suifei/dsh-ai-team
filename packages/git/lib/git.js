/** 执行 git。没拿到锁就等一等再试；锁的主人已经不在了（断电、进程被杀），清掉它接着做。 */
import { execFile } from 'node:child_process';
import { closeSync, existsSync, openSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { uptime } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const flags = (settings) => Object.entries(settings).flatMap(([name, value]) => ['-c', `${name}=${value}`]);
const BASE = flags({
	'core.quotepath': false,                                                            // 中文文件名不转义
	'commit.gpgsign': false, 'core.hooksPath': '/dev/null',                             // 自动提交不弹签名密码框，也不触发用户的提交钩子
	'core.fsync': 'added,reference', 'core.fsyncMethod': 'batch',                       // git 默认不等内容真正落盘。断电以后，记着的提交打开可能是空的
	'gc.auto': 0, 'maintenance.auto': false, 'core.fsmonitor': false,                   // 不在背后另起程序：目录用完就删，它们还留着
	'core.longpaths': true,                                                             // Windows 上路径太长会建不出文件，放在项目里面的目录更容易碰到
	// 用户自己设过这些的话，下面的命令会换一种结果，甚至做不成。这里一律按 git 默认的来
	'merge.ff': true, 'merge.conflictStyle': 'merge', 'merge.verifySignatures': false, 'rerere.enabled': false, 'submodule.recurse': false, 'commit.cleanup': 'whitespace', 'core.safecrlf': false, 'log.showSignature': false, 'log.diffMerges': 'separate', 'grep.column': false,
});
/** 会把 git 带到别的仓库去的环境变量，不带进去：程序可能就是从 git 的钩子里启动的。清单来自 git rev-parse --local-env-vars，去掉了用户自己拿来写设置的那一组。 */
const LEAKS = /^GIT_(ALTERNATE_OBJECT_DIRECTORIES|COMMON_DIR|CONFIG|CONFIG_PARAMETERS|DIR|GRAFT_FILE|IMPLICIT_WORK_TREE|INDEX_FILE|NAMESPACE|NO_REPLACE_OBJECTS|OBJECT_DIRECTORY|PREFIX|REPLACE_REF_BASE|SHALLOW_FILE|WORK_TREE)$/;
const cleanEnv = (more) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !LEAKS.test(key))), ...more });

/** 锁被占着，默认最多等多久。人类的编辑器、终端也在用同一个仓库，占一下就放。 */
const PATIENCE = 10_000;
/** 查不出有没有进程开着它的机器上，这么久没动过才当作没有主人。 */
const LONG = 600_000;

/** 一条命令里的文件名一共最多这么长：Windows 上整条命令不能超过 32767 个字。 */
const ROOM = 20_000;
/** 一批最多问几个文件。 */
export const BATCH = 200;
export const MB = 1024 * 1024;

const WINDOWS = process.platform === 'win32';

/** 用 \0 隔开的一串。 */
export const split = (text) => text.split('\0').filter(Boolean);

export class Git {
	#how; #flags; #env;

	/**
	 * how：patience 是锁最多等多久；ours(目录) 是不是自己建的工作目录，那里只有自己用 git；cleared 是清掉了一把没有主人的锁，说一声。几个 Git 可以共用一份。
	 * 在哪个仓库里做，必须说死。git 在当前目录找不到仓库，会一级一级往上找，结果就做到别人的仓库里去了：
	 *   top 是仓库的根目录，只认它自己的；book 是一份工作目录记账的地方，dir 是它的文件，里面的 .git 被人删了也不受影响。
	 */
	constructor(how = {}, { settings = {}, top, book, dir } = {}) {
		this.#how = how; this.#flags = [...BASE, ...flags(settings), ...(book ? [`--git-dir=${book}`, `--work-tree=${dir}`] : [])];
		this.#env = top ? { GIT_CEILING_DIRECTORIES: dirname(realpathSync.native(top)) } : {};
	}

	/** 看状态时不顺手刷新索引（GIT_OPTIONAL_LOCKS=0），否则会占住锁，和正在进行的合并、和人类自己的 git 互相顶掉。 */
	#start(cwd, args, { input, raw = false, room = 256 * MB, env: more } = {}) {
		return new Promise((resolve) => {
			const env = cleanEnv({ GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', ...this.#env, ...more });
			const child = execFile('git', [...this.#flags, ...args], { cwd, env, maxBuffer: room, windowsHide: true, encoding: raw ? 'buffer' : 'utf8' }, (error, stdout, stderr) => {
				const missing = error?.code === 'ENOENT' && (existsSync(cwd) ? 'git is not installed' : `the folder ${cwd} does not exist`);
				resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout, stderr: missing || `${stderr}` || (error?.message ?? '') });
			});
			if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); }
		});
	}

	/** @returns {Promise<{ code: number, stdout: string, stderr: string, error?: Error }>} ok 是 false 时，失败了也照样返回。raw：stdout 要原样的字节。因为锁失败的，错误里写明 lock 是哪个文件 */
	async run(cwd, args, { ok = true, ...more } = {}) {
		const { patience = PATIENCE } = this.#how;
		for (const end = Date.now() + patience; ;) {
			const row = await this.#start(cwd, args, more), late = Date.now() >= end, locks = row.code === 0 ? [] : await this.#locks(cwd, row.stderr);
			if (locks.length > 0) {
				let gone = false; for (const lock of locks) gone = await this.clear(lock) || gone;
				if (gone) continue;
				if (!late) { await sleep(Math.min(100, patience)); continue; }                                       // 没拿到锁就什么都没做，重来是安全的
			}
			if (row.code !== 0) row.error = Object.assign(new Error(`git ${args.join(' ')}: ${row.stderr.trim()}`), locks.length > 0 ? { lock: locks[0] } : {});
			if (ok && row.error) throw row.error;
			return row;
		}
	}
	async out(cwd, ...args) { return (await this.run(cwd, args)).stdout.trim(); }
	async list(cwd, ...args) { return split((await this.run(cwd, args)).stdout); }
	/** 只问成不成。 */
	async is(cwd, ...args) { return (await this.run(cwd, args, { ok: false })).code === 0; }
	/** 对一批文件做同一件事。文件名照字面理解：不然名叫 [id].js 的文件会连带匹配到 i.js。 */
	async each(cwd, files, ...args) {
		let text = '', some = [], size = 0; const flush = async () => { if (some.length > 0) text += (await this.run(cwd, ['--literal-pathspecs', ...args, '--', ...some])).stdout; some = []; size = 0; };
		for (const file of files) { if (some.length === BATCH || size + file.length > ROOM) await flush(); some.push(file); size += file.length + 3; }
		await flush(); return text;
	}

	/**
	 * 把目录里现在的内容全部暂存。收不进来的跳过，其余照收：一个文件读不了，不能让所有人的成果都存不下来。
	 * @returns {Promise<{ file: string, why: 'repository'|'unreadable' }[]>} 跳过的。repository：那个目录自己带着 .git，git 只会记下它是哪个提交，里面的文件一个都不收
	 */
	async add(dir, exclude) {
		// 排除以点开头的内部目录。用 [.]，否则一些版本的 git 会把被忽略的字面前缀也当成要求加入的目录。
		const { stderr, error } = await this.run(dir, ['add', '-A', '--ignore-errors', ...(exclude ? ['--', '.', `:(exclude,top,glob)[.]${exclude.slice(1)}/**`] : [])], { ok: false }), left = new Map(), take = (rule) => [...stderr.matchAll(rule)].map((row) => row[1]);
		for (const name of take(/^warning: adding embedded git repository: (.+?)\/?$/gm)) { await this.run(dir, ['update-index', '--force-remove', '--', name]); left.set(`${name}/`, 'repository'); }
		const failed = take(/^error: unable to index file '(.+)'$/gm);
		for (const name of failed) if (existsSync(join(dir, name))) left.set(name, name.endsWith('/') ? 'repository' : 'unreadable');      // 刚才还在、现在没了的，是别的程序的临时文件
		if (error && failed.length === 0) throw error;
		return [...left].map(([file, why]) => ({ file, why }));
	}

	/** git 说没拿到锁时，锁是哪个文件。索引和引用的给出锁的路径，设置文件的给出它自己的路径，reftable 格式的只说锁不上。 */
	async #locks(cwd, said) {
		const file = /Unable to create '(.+\.lock)': File exists/.exec(said)?.[1], config = /could not lock config file (.+): File exists/.exec(said)?.[1];
		if (file) return [resolve(cwd, file)];
		if (config) return [resolve(cwd, `${config}.lock`)];
		if (!/cannot lock references/.test(said)) return [];
		const { stdout } = await this.#start(cwd, ['rev-parse', '--git-dir', '--git-common-dir']);
		return [...new Set(stdout.split('\n').filter(Boolean))].map((dir) => join(resolve(cwd, dir), 'reftable', 'tables.list.lock'));
	}
	/** 这把锁没有主人了，就清掉它。返回有没有清掉。 */
	async clear(lock) {
		const { patience = PATIENCE } = this.#how, at = statSync(lock, { throwIfNoEntry: false }); if (!at) return false;
		const age = Math.abs(Date.now() - at.mtimeMs), booted = Date.now() - uptime() * 1000;
		if (at.mtimeMs > booted - 2000) {                                                    // 开机以前留下的，主人不可能还在，下面的都不用查
			if (age < patience || (basename(lock) === 'index.lock' && !this.#own(lock))) return false;      // 人类开着编辑器写提交说明的时候，会一直占着他那边的索引，那时文件并没有开着，查不出来
			const held = WINDOWS ? false : await opened(lock); if (held || (held === null && age < LONG)) return false;
		}
		const now = statSync(lock, { throwIfNoEntry: false }); if (now?.ino !== at.ino || now.mtimeMs !== at.mtimeMs || now.size !== at.size) return false;      // 查的这一会儿，已经换成别人的了
		try { rmSync(lock); } catch { return false; }                                        // Windows 上还有程序开着它，就删不掉
		this.#how.cleared?.({ lock, age });
		return true;
	}
	#own(lock) { try { return this.#how.ours?.(readFileSync(join(dirname(lock), 'gitdir'), 'utf8').trim()) ?? false; } catch { return false; } }
}

/** 有没有别的进程正开着这个文件。查的时候自己也开着它：连自己都查不到，说明在这台机器上查不出来，返回 null。Windows 不用查：开着的删不掉。 */
async function opened(file) {
	let fd; try { fd = openSync(file, 'r'); } catch { return null; }
	try {
		const pids = await new Promise((resolve) => { execFile('lsof', ['-t', '--', file], { timeout: PATIENCE, windowsHide: true }, (_error, stdout) => resolve(stdout.split('\n').filter(Boolean).map(Number))); });
		return pids.includes(process.pid) ? pids.some((pid) => pid !== process.pid) : null;
	} finally { closeSync(fd); }
}
