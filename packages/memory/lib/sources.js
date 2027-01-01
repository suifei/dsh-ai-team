/** 来源：有哪些记录、怎么按编号认出一份、索引怎么跟上它们。宿主的函数全部从这里调用。 */
import { ages } from './find.js';
import { hash, Rebuilt } from './store.js';
import { entry } from './say.js';
import { pieces, plain } from './text.js';
import { stamp } from './time.js';
import { wait } from './wait.js';

/** 一份记录的所有写法。 */
const ids = (record) => [record.id, ...(record.also ?? [])];
/** 变没变，看这个。 */
const markOf = (record) => hash(record.stamp, record.title, JSON.stringify(record.parts)).toString('hex');
const placeOf = (source, record) => `${source.name}\n${record.id}`, kindOf = (place) => place.slice(0, place.indexOf('\n'));
/** 长短为 1，这样两个向量一乘就是像不像。 */
export function unit(vector) { const row = Float32Array.from(vector), size = Math.hypot(...row); if (!(size > 0 && size < Infinity)) throw new Error('The embedding is empty or not a number'); return row.map((one) => one / size); }

export class Sources {
	#store; #sources; #embed; #patience; #trouble; #words; #live = new Map(); #now = Promise.resolve(); #next = null; #learning = null; #asking = new Map(); #rest = 0; #stop = new AbortController();

	constructor(store, { sources, embed, patience, trouble }) {
		this.#store = store; this.#sources = sources; this.#embed = embed; this.#patience = patience; this.#trouble = trouble;
		this.#words = sources.flatMap((source) => [source.name, ...(source.alias ?? [])].map((name) => ({ source, word: plain(name) }))).filter(({ word }) => word).sort((a, b) => b.word.length - a.word.length);        // 长的先对：“任务说明 3”不能当成“任务”里的“说明 3”
	}
	/** 正在取的、正在算的都不等了，下次打开接着来。 */
	close() { this.#stop.abort(new Error('This memory is closed')); }

	// ---------------------------------------------------------------- 向宿主要
	/** 同一样东西上次还没拿到的，接着等那一次，不再要一遍：对方卡住的时候，越要越多。 */
	#ask(key, work) {
		return wait(() => { if (!this.#asking.has(key)) this.#asking.set(key, Promise.resolve().then(work).finally(() => this.#asking.delete(key))); return this.#asking.get(key); }, { signal: this.#stop.signal, ms: this.#patience });
	}
	records(source) { return this.#ask(source.name, async () => { const rows = []; for await (const record of await source.records()) rows.push(record); return rows; }); }
	/** 要现去取的那部分内容。 */
	load({ source, record }) { return record.load ? this.#ask(placeOf(source, record), async () => await record.load() ?? []) : []; }
	/** 一句话的向量。向量服务不回应就没有，只按字面找，歇一会儿再试：它不在的时候，不能每找一次都等它一次。 */
	async vector(text) {
		if (!this.#embed || Date.now() < this.#rest) return null;
		try { const signal = AbortSignal.any([this.#stop.signal, AbortSignal.timeout(this.#patience)]), [row] = await wait(() => this.#embed([text], { query: true, signal }), { signal: this.#stop.signal, ms: this.#patience }), vector = unit(row); this.#store.sized(vector.length); return vector; }
		catch (error) { this.#down(error); return null; }
	}
	#down(error) { if (error instanceof Rebuilt) throw error; if (this.#stop.signal.aborted) return; this.#rest = Date.now() + 6 * this.#patience; this.#trouble('embed', error); }

	// ---------------------------------------------------------------- 认编号
	/** 文字里点名的是哪一类、第几号：“共识 2”“agreement #2”都认。 */
	#named(text) {
		const said = plain(text), row = this.#words.find(({ word }) => said.startsWith(word));
		return row ? { source: row.source, rest: said.slice(row.word.length).replace(/^[\s:]*#?\s*/, '') } : null;
	}
	#match(source, records, key, named) {
		const rest = named?.source === source && named.rest, ways = [plain(key), ...(rest ? [rest, `${plain(source.name)} ${rest}`] : [])];
		return records.find((one) => ids(one).includes(key)) ?? records.find((one) => ids(one).some((id) => ways.includes(plain(id))));
	}
	/** 一份记录，连同它在索引里的位置。 */
	#row(source, record) { return { source, record, place: placeOf(source, record) }; }
	/** 这几份各是什么时候的。来源没写，又还没收录过的，先收进来：头一回看到的，也要说得出是什么时候。 */
	async ages(source, records) {
		const rows = records.map((one) => this.#row(source, one)), known = ages(this.#store, rows), fresh = rows.filter((_, n) => known[n] === null); if (fresh.length === 0) return known;
		await this.#take(fresh.map((row) => ({ ...row, mark: markOf(row.record) })), []); return ages(this.#store, rows);
	}
	/** 只说了哪一类，没说第几号：给这一类有哪些，只有一份就给那一份。来源自己会列的让它列，每一份的时间告诉它。made：临时拼的一页，不是一份记录。 */
	async #all(source, records) {
		if (!source.list && records.length === 1) return this.#row(source, records[0]);
		const when = await this.ages(source, records), said = new Map(records.map((one, n) => [one.id, stamp(when[n])]));
		return { ...this.#row(source, source.list ? await source.list((id) => said.get(id) ?? '') : { id: source.name, title: source.name, parts: [{ text: records.map((one, n) => `- ${entry(one, when[n])}`).join('\n') }] }), made: true };
	}
	/** 编号写得明明白白，只是没有这一号：给这一类有哪些。不是这种情况、这一类什么都没有，返回 null。 */
	async kin(key) {
		const named = this.#named(key); if (!/^\d+$/.test(named?.rest)) return null;
		const records = await this.records(named.source); return records.length > 0 ? this.#all(named.source, records) : null;
	}
	/** 按编号找一份：{ source, record }。没有这一份返回 null；有一类读不了，说不准有没有，抛出原因。 */
	async open(key) {
		const named = this.#named(key), low = key.toLowerCase(), silent = []; let near = null;
		for (const source of this.#sources) {
			let records; try { records = await this.records(source); } catch (error) { if (this.#stop.signal.aborted) throw error; silent.push(error); this.#trouble(source.name, error); continue; }
			const as = (record) => this.#row(source, record), hit = this.#match(source, records, key, named); if (hit) return as(hit);
			const tail = records.find((one) => ids(one).some((id) => id.toLowerCase().endsWith(`/${low}`))); if (tail) near ??= as(tail);
			if (named?.source !== source) continue;
			if (named.rest === '') return this.#all(source, records);
			for (const one of records) { const at = (one.parts ?? []).findIndex((part) => [named.rest, `${plain(source.name)} ${named.rest}`].includes(plain(part.id))); if (at >= 0) return { ...as({ id: one.parts[at].id, title: `${one.parts[at].id} and what is around it`, parts: one.parts.slice(Math.max(0, at - 3), at + 4) }), made: true }; }
		}
		if (!near && silent.length > 0) throw silent[0];
		return near;
	}
	/**
	 * 要找的几个词里，点了名的记录：“共识 2”是两个词，#5、T3、docs/a.md 是一个词。光一个数字、普通的一个词，都不算点名。
	 * @returns {{ rows: object[], said: string[], rest: string[] }} said 是点名用掉的词，rest 是剩下的
	 */
	mentioned(words, live) {
		const rows = [...live.values()], found = new Set(), said = [], rest = [], one = (text) => { const named = this.#named(text); return rows.find(({ source, record }) => this.#match(source, [record], text, named)); };
		for (let at = 0; at < words.length; at += 1) {
			const both = /^#?\d+$/.test(words[at + 1]) ? one(`${words[at]} ${words[at + 1]}`) : undefined, hit = both ?? (/[\d/.]/.test(words[at]) && !/^\d+$/.test(words[at]) ? one(words[at]) : undefined);
			if (hit) { found.add(hit); said.push(both ? `${words[at]} ${words[at + 1]}` : words[at]); } else rest.push(words[at]); if (both) at += 1;
		}
		return { rows: [...found], said, rest };
	}

	// ---------------------------------------------------------------- 抄索引
	/**
	 * 索引更新到最新。同时来几个，只排一次：正在看的这一遍可能没赶上刚写的内容，要再看一遍；排在后面的都用那一遍。
	 * @returns {Promise<{ live: Map, lost: string[] }>} live 是现在都有什么：位置 → { source, record, order }。lost 是暂时读不了的：哪一类，或者哪一份；它们用的是上次抄的，没抄过就只有标题
	 */
	fresh() { return this.#next ??= this.#now.catch(() => {}).then(() => { this.#next = null; return this.#now = this.#look(); }); }
	async #look() {
		const live = new Map(), known = this.#store.known(), due = [], lost = [], silent = new Set(), add = (source, record) => { const row = this.#row(source, record); live.set(row.place, { ...row, order: live.size }); };
		for (const source of this.#sources) {
			try {
				for (const record of await this.records(source)) { const place = placeOf(source, record), mark = markOf(record), was = known.get(place); add(source, record); if (was !== mark) due.push({ place, mark, was, source, record }); }
			} catch (error) {
				if (this.#stop.signal.aborted) throw error; silent.add(source.name); lost.push(source.name); this.#trouble(source.name, error);
				for (const row of this.#live.values()) if (row.source === source) add(source, row.record);
			}
		}
		await this.#take(due, lost);
		this.#store.put([...known.keys()].filter((place) => !live.has(place) && !silent.has(kindOf(place))).map((place) => ({ place })));
		if (this.#embed && Date.now() >= this.#rest) void this.learn();
		this.#live = live; return { live, lost };
	}
	/** 抄这几份，一次取 8 份。 */
	async #take(due, lost) { for (let at = 0; at < due.length; at += 8) this.#store.put((await Promise.all(due.slice(at, at + 8).map((row) => this.#copy(row, lost)))).filter(Boolean)); }
	/** 抄一份。was：上次抄的时候是什么样。要现去取的，没写 stamp 的每次都取；取不到，抄过就先用着，没抄过就先记下抬头，下次再试；写了 quiet 的不取，打开时才看得到。不用抄返回 null。 */
	async #copy({ place, mark, was, source, record }, lost) {
		let more = [], stamp = mark;
		if (record.load && !record.quiet) {
			try { more = await this.load({ source, record }); if (record.stamp === undefined) stamp = `${mark} ${hash(JSON.stringify(more)).toString('hex')}`; }
			catch (error) { if (this.#stop.signal.aborted) return null; this.#trouble(record.id, error); lost.push(record.id); if (was) return null; stamp = ''; }
		}
		return stamp === was ? null : { place, stamp, pieces: [{ at: 'Title', text: record.title }, ...[...(record.parts ?? []), ...more].filter((part) => part?.text && !part.quiet).flatMap((part) => pieces({ ...part, text: part.searchText ?? part.text }))] };
	}
	/** 还没有向量的，一批一批算。算不成就先不算，照样能按字面找；下次再试。 */
	learn() {
		return this.#learning ??= (async () => {
			const { signal } = this.#stop; let size;
			try {
				for (let rows = this.#store.unknown(32); rows.length > 0; rows = this.#store.unknown(32)) {
					const vectors = (await wait(() => this.#embed(rows.map((row) => row.text), { query: false, signal }), { signal })).map(unit);
					size ??= vectors[0]?.length; if (vectors.length !== rows.length || vectors.some((one) => one.length !== size)) throw new Error(`Expected ${rows.length} embeddings of the same length`);
					this.#store.learn(rows.map((row, at) => ({ ...row, vector: vectors[at] })));
				}
			} catch (error) { if (!(error instanceof Rebuilt)) this.#down(error); }
		})().finally(() => { this.#learning = null; });
	}
}
