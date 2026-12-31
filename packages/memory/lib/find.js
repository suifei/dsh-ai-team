/** 找。按字面：每个词分开查，合起来排先后。有向量的话，再按意思另找几份，不掺进字面的排名里：拿真实的搜索量过，掺进去反而把要找的往后挤。 */
import { pairs, peak, query, tidy } from './text.js';
import { age, moment, newest } from './time.js';

/** 按空格分成几个词。首尾的引号不算词的一部分，除非整个词只有引号。 */
export const terms = (find) => tidy(find).split(' ').map((word) => word.replace(/^[“”‘’「」『』《》"'`]+(?=.)|(?<=.)[“”‘’「」『』《》"'`]+$/g, '')).filter(Boolean);
/** 重复的只算一个。 */
export const split = (find) => [...new Set(terms(find))];
const total = (rows) => { let sum = 0; for (const one of rows) sum += one; return sum; };
/** 整份记录是什么时候的：来源写了就用它的，没写就是各段里最新的，都没有是 null。 */
export const whenOf = (record) => moment(record.time) ?? newest((record.parts ?? []).map((part) => ({ time: moment(part?.time) })).filter((row) => row.time !== null))?.time ?? null;
/** 这几份各是什么时候的。来源没写，也还没收录过的，是 null。 */
export function ages(store, rows) { const own = rows.map(({ record }) => whenOf(record)), stored = store.stored(rows.filter((_, n) => own[n] === null).map((row) => row.place)); return rows.map(({ place }, n) => own[n] === null && !stored.has(place) ? null : age(own[n], stored.get(place))); }
/** 一份记录最前面的那一段，说的是它的正事。 */
export const leading = (record) => { const part = (record.parts ?? []).find((one) => one?.text && !one.quiet); return part ? { at: part.at ?? '', text: part.text } : null; };
/** 一份记录是什么：编号、标题、作不作数、什么时候的、最前面的一段。 */
export const brief = (record, when) => ({ id: record.id, title: record.title, flag: record.flag ?? null, time: when?.time ?? null, dated: when?.dated ?? false, lead: leading(record) });
const breaks = (text) => text.match(/\n/g)?.length ?? 0;
/** 在哪：哪一节，原文的第几行到第几行。结尾的空行不算。 */
export const spot = ({ at, line, text = '' }) => { const last = line + breaks(text.trimEnd()); return [at, line ? last > line ? `lines ${line}–${last}` : `line ${line}` : ''].filter(Boolean).join(', '); };
/** 找到的一段：一段可能有几十行，说得出是哪一行的，就说那一行。 */
const exact = ({ at, line, text }, asked) => { const from = line ? peak(text, asked, 180) : -1, own = from < 0 ? line : line + breaks(text.slice(0, from)); return { at: spot(from < 0 ? { at, line, text } : { at, line: own }), line: own }; };

/** 一个词在哪几段里，各有多少分。连着写的长词，原文中间多一个字就对不上：拆成两个字两个字的，对上一半以上也算，对上多少给多少分。 */
function hits(store, word) {
	const match = query(word); if (!match) return store.scan(word);
	const rows = store.match(match), some = new Map(), parts = pairs(word);
	for (const part of parts) for (const [text, more] of store.match(query(part))) { const row = some.get(text) ?? { n: 0, sum: 0 }; row.n += 1; row.sum += more; some.set(text, row); }
	for (const [text, { n, sum }] of some) if (!rows.has(text) && n >= parts.length / 2) rows.set(text, sum * n / parts.length);
	return rows.size > 0 ? rows : store.scan(word);                                                            // 夹在一个词中间的，全文索引认不出来，逐段去看
}

/** 找到的段落归到各自的记录里。一样的内容算在来源靠前的那一份里，同一份里说过几次的算最近的一次；别的几处写在 also 里。rate(段落)：多少分。 */
function group(store, live, texts, skip, rate) {
	const homes = new Map(), records = new Map();
	for (const row of store.where(texts)) { const home = live.get(row.place); if (home && !skip.includes(home.record.id)) homes.set(row.text, [...(homes.get(row.text) ?? []), { ...row, home, ...age(row.time ?? moment(home.record.time), row.stored) }]); }
	for (const [text, rows] of homes) {
		rows.sort((a, b) => a.home.order - b.home.order || b.time - a.time);
		const [{ at, line, id, time, dated, place, home: { record, source, order } }] = rows, own = id ?? record.id, weight = source.weight ?? 1, one = records.get(record) ?? { record, place, order, weight, parts: [] }; records.set(record, one);
		const also = new Map(); for (const row of rows) { const other = row.id ?? row.home.record.id; if (other !== own && !also.has(other)) also.set(other, { id: other, time: row.time, dated: row.dated }); }
		one.parts.push({ id: own, at, line, text, time, dated, score: rate(text) * weight, also: [...also.values()] });
	}
	for (const one of records.values()) { one.parts.sort((a, b) => b.score - a.score || b.time - a.time); one.score = one.parts[0].score; }
	return [...records.values()];
}

/**
 * @param {{ asked: string[], vector: Float32Array | null, skip: string[], most: number }} what vector：要找的那句话的向量，没有就只按字面
 * @returns {{ rows: object[], places: number, records: number, latest: object | null, close: object[] }} rows 含有这些词的，最相关的在前，一份记录一行，lead 是它最前面的一段，parts 是找到的段落；places、records 是一共有多少，latest 是 rows 装不下的那些里最新的一处；close 意思最相近的几份，和 rows 可以有重复
 */
export function search(store, live, { asked, vector, skip, most }) {
	const texts = new Map(); for (const word of asked) for (const [text, more] of hits(store, word)) texts.set(text, (texts.get(text) ?? new Map()).set(word, more));
	const rows = group(store, live, [...texts.keys()], skip, (text) => total(texts.get(text).values()));
	/** 最好的那一段，加上整份记录里各个词最好的分数：几个词分散在几段里的，也排得上来。 */
	for (const one of rows) { const best = new Map(); for (const { text } of one.parts) for (const [word, more] of texts.get(text)) best.set(word, Math.max(best.get(word) ?? 0, more * one.weight)); one.score += total(best.values()); }
	const near = vector ? store.near(vector, 50) : new Map(), close = group(store, live, [...near.keys()], skip, (text) => near.get(text));
	const best = (list) => list.sort((a, b) => b.score - a.score || a.order - b.order), latest = newest(best(rows).slice(most).flatMap((one) => one.parts).filter((part) => part.dated));
	const top = (some) => {
		const full = store.texts(some.flatMap((one) => one.parts.map((part) => part.text))), when = ages(store, some);
		return some.map(({ record, parts }, n) => ({ ...brief(record, when[n]), parts: parts.map(({ id, at, line, text, time, dated, also }) => ({ id, ...exact({ at, line, text: full.get(text) }, asked), text: full.get(text), time, dated, also })) }));
	};
	return { places: total(rows.map((one) => one.parts.length)), records: rows.length, latest: latest && { id: latest.id, time: latest.time, dated: true }, rows: top(rows.slice(0, most)), close: top(best(close).slice(0, 10)) };
}
