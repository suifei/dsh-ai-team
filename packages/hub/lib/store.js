/** 一个 SQLite 文件：打开、加锁、事务、读写行。上面几层只写规则，不管文件怎么放。 */
import { DatabaseSync } from 'node:sqlite';
import { msg, write } from './messages.js';
import { prepare } from './schema.js';

/** 不合规则，拒绝，什么都没有改。message 说得出哪里不对、该怎么办，可以直接给模型看。what 只有少数几种有：名字和参数，要给人类看的，照着写成他的语言。 */
export class Refused extends Error { constructor(why) { super(write(why)); if (typeof why !== 'string') this.what = why; } }
export const refuse = (why) => { throw new Refused(why); };

/** 每一类记录按什么排。 */
const ORDER = { goals: 'id', wbs: 'seq', issues: 'id', comments: 'id', proposals: 'id', agreements: 'id', attempts: 'id', runs: 'id', events: 'id', notices: 'id', chat: 'id', agents: 'name' };
const JSON_COLUMNS = new Set(['applies', 'files', 'checks', 'deps', 'scope', 'declared', 'best_score', 'base_score', 'before', 'after', 'goals', 'say', 'note', 'answers']);
/** 写进去之前和读出来之后，两种样子互换。 */
export const pack = (key, value) => JSON_COLUMNS.has(key) ? JSON.stringify(value ?? null) : typeof value === 'boolean' ? Number(value) : value ?? null;
function unpack(row) {
	if (row === undefined) return undefined;
	const next = { ...row };
	for (const key of JSON_COLUMNS) if (typeof next[key] === 'string') next[key] = JSON.parse(next[key]);
	return next;
}

export class Store {
	#db; #lock = null; #changed; #depth = 0; #cache = new Map(); #columns = new Map();

	constructor(file, { exclusive, now, changed }) {
		this.now = now; this.#changed = changed;
		if (exclusive) this.#lock = own(`${file}-lock`);
		try {
			this.#db = new DatabaseSync(file, { timeout: 30_000 });
			this.#db.exec('pragma journal_mode=wal; pragma synchronous=full; pragma fullfsync=1; pragma checkpoint_fullfsync=1;');      // 后两条只在 macOS 上起作用：那里普通的 fsync 只交到硬盘的缓存里，断电照样丢
			if (!prepare(this.#db)) refuse(msg('newer_data', { file }));
		} catch (error) { this.close(); throw error; }
	}
	close() { this.#cache.clear(); if (this.#db?.isOpen) this.#db.close(); HELD.delete(this.#lock); this.#lock?.close(); this.#lock = null; }

	#statement(sql) { let row = this.#cache.get(sql); if (!row) this.#cache.set(sql, row = this.#db.prepare(sql)); return row; }
	all(sql, ...args) { return this.#statement(sql).all(...args).map(unpack); }
	one(sql, ...args) { return unpack(this.#statement(sql).get(...args)); }
	/** 文字里的 \0 换成看得见的记号：Node 22 读出来的时候，会从那里断掉。 */
	run(sql, ...args) { return this.#statement(sql).run(...args.map((one) => typeof one === 'string' ? one.replaceAll('\0', '␀') : one)); }
	count(sql, ...args) { return this.#statement(sql).get(...args).n; }

	/** 要么全有，要么全无。里面还可以再套，最外面那层做完才算数，也只通知一次；看了一遍、什么都没改的，不通知。 */
	tx(work) {
		if (this.#depth > 0) return work();
		this.#db.exec('begin immediate'); this.#depth += 1;
		const before = this.count('select total_changes() n'); let value;
		try { value = work(); this.#db.exec('commit'); }
		catch (error) { if (this.#db.isTransaction) this.#db.exec('rollback'); throw error; }        // 磁盘满了，SQLite 自己已经退回去了：再退一次会报错，把真正的原因盖掉
		finally { this.#depth -= 1; }
		if (this.count('select total_changes() n') !== before) this.#changed();
		return value;
	}

	get(key) { const row = this.#statement('select v from kv where k=?').get(key); return row ? JSON.parse(row.v) : null; }
	/** 和原来一样的不算改：什么时候定的不动，也不通知谁。 */
	set(key, value) { this.run('insert into kv(k,v,at) values(?,?,?) on conflict(k) do update set v=excluded.v, at=excluded.at where v<>excluded.v', key, JSON.stringify(value), this.now()); }
	/** 这一项是什么时候定成现在这样的。没有这一项、旧库里没记的，是 null。 */
	since(key) { return this.#statement('select at from kv where k=?').get(key)?.at ?? null; }

	/** 一类记录里符合条件的。条件是 { 字段: 值 }，值写成数组就是“其中之一”。 */
	list(kind, where) { const [text, args] = this.#where(kind, where); return this.all(`select * from ${kind}${text} order by ${ORDER[kind]}`, ...args); }
	tally(kind, where) { const [text, args] = this.#where(kind, where); return this.count(`select count(*) n from ${kind}${text}`, ...args); }
	#where(kind, where = {}) {
		if (!Object.hasOwn(ORDER, kind)) throw new TypeError(`There is no kind of record called ${kind}`);
		if (!this.#columns.has(kind)) this.#columns.set(kind, new Set(this.#db.prepare(`pragma table_info(${kind})`).all().map((row) => row.name)));
		const args = [], parts = Object.entries(where).map(([key, value]) => {
			if (!this.#columns.get(kind).has(key)) throw new TypeError(`${kind} has no field ${key}`);
			if (!Array.isArray(value)) { args.push(pack(key, value)); return `${key} is ?`; }
			args.push(...value.map((one) => pack(key, one))); return `${key} in (${value.map(() => '?').join(',')})`;
		});
		return [parts.length > 0 ? ` where ${parts.join(' and ')}` : '', args];
	}
}

/** 占着的锁，关掉才放。不在这里记着的话，占锁的人没有别处再提到它，垃圾回收就会把它关掉，锁悄悄地没了。 */
const HELD = new Set();
/** 同一时间只让一个程序打开。借用数据库自己的文件锁：程序没了锁就没了，断电也不会留下解不开的锁。 */
function own(file) {
	const db = new DatabaseSync(file, { timeout: 0 });
	try { db.exec('begin exclusive'); HELD.add(db); return db; } catch (error) { db.close(); throw error.errcode === 5 ? new Refused(msg('in_use')) : error; }
}
