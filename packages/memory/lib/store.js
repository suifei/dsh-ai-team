/**
 * 索引文件。里面的东西都是从来源抄来的，随时可以删掉重建：坏了、版本不对，就换一个新的，从头再抄一遍，不修补，也不升级。
 * 文件放不了（没有权限、磁盘满了、别的程序一直占着），就放在内存里，照样能用，只是下次打开要重抄。
 * 一样的内容只存一份：同一份文件常常在很多次会话里都读过。
 */
import { createHash } from 'node:crypto';
import { closeSync, openSync, readSync, rmSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { joined, words } from './text.js';
import { moment } from './time.js';

const VERSION = 2, SCHEMA = `
create table records(n integer primary key, place text not null unique, stamp text not null) strict;
create table texts(n integer primary key, hash blob not null unique, text text not null, stored integer not null) strict;
create table pieces(n integer primary key, record integer not null, at text not null, line integer, id text, time integer, text integer not null, exact integer not null, rule integer not null) strict;
create index pieces_record on pieces(record); create index pieces_text on pieces(text);
create table vectors(text integer primary key, vector blob not null) strict;
create table meta(k text primary key, v text not null) strict;
create virtual table words using fts5(text, joined, content='', contentless_delete=1, tokenize="unicode61 remove_diacritics 0 categories 'L* M* N* Co'");
pragma user_version=${VERSION};`;
/** 换个新文件也没用的几种错误：别的程序一直占着、只读、读写出错、磁盘满了、打不开。 */
const STUCK = [5, 8, 10, 13, 14], MEMORY = ':memory:', SIGN = 0x6d656d6f;
/**
 * 坏得 SQLite 都读不了的文件，是不是自己的：看文件头上有没有自己的记号。只在要删它之前看：在 macOS 和 Linux 上，像这样打开再关掉一个正在用的库，
 * 这个进程在它上面的锁就全没了，别的程序会当成没人在用，把写到一半的日志删掉。平时都让 SQLite 自己去看，它不会。
 */
function mine(file) {
	try { const at = openSync(file, 'r'), head = Buffer.alloc(72); try { readSync(at, head); return head.toString('latin1', 0, 16) === 'SQLite format 3\0' && head.readUInt32BE(68) === SIGN; } finally { closeSync(at); } } catch (error) { return error.code === 'ENOENT'; }
}
export const hash = (...parts) => createHash('sha256').update(parts.join('\0')).digest();

export class Store {
	#file; #model; #db; #cache = new Map(); #trouble; #now; #renewed = 0;

	/** model：向量是哪个模型算的，不用向量就不给。 */
	constructor(file, { model = null, trouble, now }) {
		this.#file = file ?? MEMORY; this.#model = model; this.#trouble = trouble; this.#now = now; this.#open();
	}
	#open() { for (;;) try { if (this.#start()) return; this.#renew(); } catch (error) { if (!this.#mend(error)) { this.close(); throw error; } } }
	/** 打开，没有就建。@returns {boolean} false：是自己的，不过是别的版本写的 */
	#start() {
		this.#db = new DatabaseSync(this.#file, { timeout: 2000 });
		const empty = () => this.#db.prepare('select count(*) n from sqlite_master').get().n === 0, header = (name) => this.#db.prepare(`pragma ${name}`).get()[name], fresh = empty(), sign = header('application_id');        // 先看有没有表，再看记号：别的程序也许正在建，它是先写记号的
		if (sign !== SIGN && !(fresh && sign === 0)) { this.#leave(); return this.#start(); }
		if (sign !== SIGN) this.#db.exec(`pragma application_id=${SIGN}`);                               // 换成 WAL 之前写，记号才直接落在这个文件里
		this.#db.exec('pragma journal_mode=wal; pragma synchronous=normal; begin immediate;');           // 断电会丢最后几笔，但是不会坏；丢了的下次再抄
		const none = empty(); if (header('user_version') !== (none ? 0 : VERSION)) return false;
		if (none) this.#db.exec(SCHEMA);
		if (this.#model !== null && this.#meta('model') !== this.#model) { this.#forget(); this.#meta('model', this.#model); }        // 换了模型，旧的就没法比了
		this.#db.exec('commit'); return true;
	}
	/** 路径填错了，指到了别人的文件上：一个字节都不动。 */
	#leave() { this.close(); this.#trouble('index', new Error(`${this.#file} was not made by this library, so it is left alone. The index is kept in memory instead`)); this.#file = MEMORY; }
	/** 扔掉旧的，只删自己的三个文件。删不掉（Windows 上别的程序正开着），或者换了三次还是不行，就放内存里。 */
	#renew() {
		this.close(); this.#renewed += 1; if (!mine(this.#file)) { this.#leave(); return; } if (this.#renewed > 3) { this.#file = MEMORY; return; }
		try { for (const tail of ['', '-wal', '-shm']) rmSync(`${this.#file}${tail}`, { force: true }); } catch (error) { this.#trouble('index', error); this.#file = MEMORY; }
	}
	/** 出了错还能不能接着用。放不了文件的，改放内存；别的都换新文件：坏一个字节，报出来的可能是任何一种错。放在内存里还出错，就是程序写错了，照实抛出去。 */
	#mend(error) {
		if (error?.code !== 'ERR_SQLITE_ERROR' || this.#file === MEMORY) return false;
		this.#trouble('index', error); if (STUCK.includes(error.errcode & 0xff)) { this.close(); this.#file = MEMORY; } else this.#renew(); return true;
	}
	close() { this.#cache.clear(); if (this.#db?.isOpen) this.#db.close(); }
	/** 做一件事。索引换了新的，就告诉调用的人从头再来。 */
	#safely(work) { try { return work(); } catch (error) { if (!this.#mend(error)) throw error; this.#open(); throw new Rebuilt(); } }
	#meta(key, value) { return value === undefined ? this.#db.prepare('select v from meta where k=?').get(key)?.v : this.#db.prepare('insert or replace into meta values(?,?)').run(key, value); }
	#statement(sql) { if (!this.#db.isOpen) throw new Error('This memory is closed'); let row = this.#cache.get(sql); if (!row) this.#cache.set(sql, row = this.#db.prepare(sql)); return row; }
	all(sql, ...args) { return this.#safely(() => this.#statement(sql).all(...args)); }
	#run(sql, ...args) { return this.#statement(sql).run(...args); }
	/** 连着看几次，看到的都是同一刻的：中间别的程序改了哪一条，这一次都当没发生，不会漏掉它。 */
	view(work) { return this.#safely(() => { this.#statement('begin').run(); try { return work(); } finally { this.#end('commit'); } }); }
	#tx(work) { this.#safely(() => { this.#statement('begin immediate').run(); try { work(); this.#db.exec('commit'); } catch (error) { this.#end('rollback'); throw error; } }); }
	/** 中间可能已经换了新的索引，那就没有做到一半的事了。 */
	#end(how) { if (this.#db.isOpen && this.#db.isTransaction) this.#db.exec(how); }

	/** 抄过哪些，抄的时候是什么样。 */
	known() { return new Map(this.all('select place, stamp from records').map((row) => [row.place, row.stamp])); }
	/** 把几份记录换成现在的样子。rows：[{ place, stamp, pieces: [{ at, line, id, time, text, exact, rule }] }]。pieces 不给，就是这份没有了。 */
	put(rows) {
		if (rows.length === 0) return;
		this.#tx(() => {
			const old = new Set();
			for (const { place, stamp, pieces } of rows) {
				const last = this.#statement('select n from records where place=?').get(place);
				if (last) { for (const row of this.#statement('select distinct text from pieces where record=?').all(last.n)) old.add(row.text); this.#run('delete from pieces where record=?', last.n); this.#run('delete from records where n=?', last.n); }
				if (!pieces) continue;
				const { lastInsertRowid: record } = this.#run('insert into records(place, stamp) values(?,?)', place, stamp);
				for (const one of pieces) this.#run('insert into pieces(record, at, line, id, time, text, exact, rule) values(?,?,?,?,?,?,?,?)', record, one.at, one.line ?? null, one.id ?? null, moment(one.time), this.#text(one), Number(Boolean(one.exact)), Number(Boolean(one.rule)));
			}
			for (const n of old) if (!this.#statement('select 1 from pieces where text=? limit 1').get(n)) { this.#run('delete from texts where n=?', n); this.#run('delete from words where rowid=?', n); this.#run('delete from vectors where text=?', n); }
		});
	}
	/** 抬头也找得到（谁说的、哪一节），里面的数字不算：时间和编号每次都不一样，算进去就没有两段是相同的了。 */
	#text({ at, text: said }) {
		const text = said.replaceAll('\0', '␀');                                                          // Node 22 读出来的文字，会从 \0 那里断掉
		const head = at.replace(/[\d:.#-]*\d[\d:.#-]*/g, ' '), key = hash(head, text), known = this.#statement('select n from texts where hash=?').get(key); if (known) return known.n;
		const { lastInsertRowid: n } = this.#run('insert into texts(hash, text, stored) values(?,?,?)', key, text, this.#now()), all = `${head}\n${text}`;
		this.#run('insert into words(rowid, text, joined) values(?,?,?)', n, words(all), joined(all)); return n;
	}

	/** 含有这个词的段落，和各自的分数：词越少见、在段落里占得越多，分数越高。 */
	match(query) { return new Map(this.all('select rowid n, -bm25(words) score from words where words match ?', query).map((row) => [row.n, row.score])); }
	/** 全文索引认不出的词（只有标点的），逐段去看。 */
	scan(word) { return new Map(this.all("select n from texts where instr(lower(text), lower(?)) > 0", word).map((row) => [row.n, 1])); }
	/** 按编号取，一次几百个。 */
	#some(texts, sql) { const rows = []; for (let at = 0; at < texts.length; at += 500) { const some = texts.slice(at, at + 500); rows.push(...this.#safely(() => this.#db.prepare(sql(some.map(() => '?').join(','))).all(...some))); } return rows; }
	/** 这几段在哪些记录里，同一份记录里的按先后。time 是来源写的时间，stored 是这段文字第一次收进来的时间。 */
	where(texts) { return this.#some(texts, (list) => `select r.place, p.at, p.line, p.id, p.time, p.text, t.stored from pieces p join records r on r.n=p.record join texts t on t.n=p.text where p.text in (${list}) order by p.n`); }
	/** 这几份记录里，最后收进来的那段是什么时候收的。没收过的不在里面。 */
	stored(places) { return new Map(this.#some(places, (list) => `select r.place, max(t.stored) stored from records r join pieces p on p.record=r.n join texts t on t.n=p.text where r.place in (${list}) group by r.place`).map((row) => [row.place, row.stored])); }
	texts(ids) { return new Map(this.#some(ids, (list) => `select n, text from texts where n in (${list})`).map((row) => [row.n, row.text])); }
	/** 要照做的内容。 */
	rules() { return this.all('select r.place, p.at, p.line, p.time, t.text, t.stored from pieces p join records r on r.n=p.record join texts t on t.n=p.text where p.rule=1 order by p.n'); }

	#forget(size = 0) { this.#db.exec('delete from vectors'); this.#meta('size', String(size)); }
	/** 还没算向量的几段。 */
	unknown(most) { return this.all('select t.n, t.text from texts t where not exists (select 1 from vectors v where v.text=t.n) and exists (select 1 from pieces p where p.text=t.n and p.exact=0) order by t.n desc limit ?', most); }
	/** 长短和以前的不一样，就是服务那边换了模型，以前的作废。算的时候那一段可能已经删了，编号又给了别的，所以连文字一起对。 */
	learn(rows) { this.#tx(() => { const { length } = rows[0].vector; if (this.#meta('size') !== String(length)) this.#forget(length); for (const { n, text, vector } of rows) if (this.#statement('select 1 from texts where n=? and text=?').get(n, text)) this.#run('insert or replace into vectors values(?,?)', n, new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength)); }); }
	/** 要拿来比的向量有这么长。和存着的不一样，也是换了模型。 */
	sized(length) { if (this.all("select 1 from meta where k='size' and v not in ('0', ?)", String(length)).length > 0) this.#tx(() => this.#forget()); }
	/** 和这个向量最像的几段，1 是一模一样。长短不一样的没法比：别的程序刚刚换了模型。 */
	near(vector, most) {
		const rows = [], bytes = new Uint8Array(vector.byteLength), other = new Float32Array(bytes.buffer);
		for (const { text, vector: blob } of this.#statement('select text, vector from vectors').iterate()) {
			if (blob.length !== bytes.length) continue; bytes.set(blob); let score = 0;
			for (let n = 0; n < other.length; n += 1) score += vector[n] * other[n];
			rows.push([text, score]);
		}
		return new Map(rows.sort((a, b) => b[1] - a[1]).slice(0, most));
	}
}
/** 索引刚刚换了新的，里面是空的，要从头再抄一遍。 */
export class Rebuilt extends Error {}
