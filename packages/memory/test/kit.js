/** 测试用的小工具。 */
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Memory } from '../index.js';

/** 测试完要收拾的，后来的先收：先关数据库，再删文件夹。测试工具自己是先登记的先做，Windows 上开着的文件删不掉。 */
const jobs = new WeakMap();
export function after(t, work) {
	if (!jobs.has(t)) { jobs.set(t, []); t.after(async () => { const bad = []; for (const one of jobs.get(t).reverse()) try { await one(); } catch (error) { bad.push(error); } if (bad.length > 0) throw bad[0]; }); }
	jobs.get(t).push(work);
}
/** 用完就删的文件夹。 */
export function folder(t) { const dir = realpathSync(mkdtempSync(join(tmpdir(), 'memory-'))); after(t, () => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); return dir; }

/** 测试里的现在，和记录写下的时间。按本机时区算，在哪里跑，写出来都一样。 */
export const NOW = new Date(2026, 11, 31, 20, 0, 1, 5).getTime(), NOW_IS = '2026-12-31 20:00:01.005', WROTE = new Date(2026, 11, 30, 9, 8, 7, 60).getTime(), WROTE_IS = '2026-12-30 09:08:07.060';
/** 一个来源，记录放在数组里，随时可以改。 */
export const notes = (rows, more = {}) => ({ name: 'note', alias: ['笔记'], records: () => rows, ...more });
/** 一份记录：编号、内容。time 写成 undefined 就是没有时间的。 */
export const note = (id, text, more = {}) => ({ id: `note ${id}`, title: `Note ${id}`, time: WROTE, parts: [{ at: 'Text', text }], ...more });

/** 打开一个记忆，测试完自动关。出过的问题记在 memory.troubles 里。 */
export function open(t, sources, { file = null, ...more } = {}) {
	const troubles = [], memory = new Memory(file, { sources: Array.isArray(sources) ? sources : [sources], now: () => NOW, trouble: (what, error) => troubles.push([what, error.message]), ...more });
	after(t, () => memory.close()); return Object.assign(memory, { troubles });
}
/** 找到的编号，按先后。 */
export const found = async (memory, find, more) => (await memory.search(find, more)).rows.map((row) => row.id);

/** 数据库报的错。errcode 是 SQLite 的错误码。 */
export const failed = (errcode, message = `code ${errcode}`) => Object.assign(new Error(message), { code: 'ERR_SQLITE_ERROR', errcode });
/** 跑到这样的 SQL 就抛出 error，抛 times 次以后照常。hits 是抛过几次。 */
export function breaking(t, which, error, times = 1) {
	const { prepare } = DatabaseSync.prototype, seen = { hits: 0, stop() { DatabaseSync.prototype.prepare = prepare; } }; after(t, seen.stop);
	DatabaseSync.prototype.prepare = function (sql) { if (which.test(sql) && seen.hits < times) { seen.hits += 1; throw error; } return prepare.call(this, sql); }; return seen;
}

/** 可以从外面拨动的一扇门：没打开之前一直等着。 */
export function gate() { let open; const wait = new Promise((resolve) => { open = resolve; }); return { wait, open }; }
/** 同一个种子，每次都是同一串随机数。 */
export function random(seed) { let at = seed >>> 0; const next = () => { at = (at + 0x6d2b79f5) >>> 0; let x = Math.imul(at ^ (at >>> 15), 1 | at); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 2 ** 32; }; return { int: (n) => Math.floor(next() * n), pick: (rows) => rows[Math.floor(next() * rows.length)], chance: (p) => next() < p }; }
