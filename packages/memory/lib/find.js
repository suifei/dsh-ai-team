/** 找。按字面：每个词分开查，合起来排先后。有向量的话，再按意思另找几份，不掺进字面的排名里：拿真实的搜索量过，掺进去反而把要找的往后挤。 */
import { pairs, peak, query, tidy } from './text.js';

/** 按空格分成几个词。首尾的引号不算词的一部分，除非整个词只有引号。 */
export const terms = (find) => tidy(find).split(' ').map((word) => word.replace(/^[“”‘’「」『』《》"'`]+(?=.)|(?<=.)[“”‘’「」『』《》"'`]+$/g, '')).filter(Boolean);
/** 重复的只算一个。 */
export const split = (find) => [...new Set(terms(find))];
const total = (rows) => { let sum = 0; for (const one of rows) sum += one; return sum; };
/** 一份记录最前面的那一段，说的是它的正事。 */
export const leading = (record) => { const part = (record.parts ?? []).find((one) => one?.text && !one.quiet); return part ? { at: part.at ?? '', text: part.text } : null; };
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

/** 找到的段落归到各自的记录里。一样的内容算在来源靠前的那一份里，别的几份的编号写在 also 里。rate(段落)：多少分。 */
function group(store, live, texts, skip, rate) {
	const homes = new Map(), records = new Map();
	for (const row of store.where(texts)) { const home = live.get(row.place); if (home && !skip.includes(home.record.id)) homes.set(row.text, [...(homes.get(row.text) ?? []), { ...row, home }]); }
	for (const [text, rows] of homes) {
		rows.sort((a, b) => a.home.order - b.home.order);
		const [{ at, line, id, home: { record, source, order } }] = rows, own = id ?? record.id, weight = source.weight ?? 1, one = records.get(record) ?? { record, order, weight, parts: [] }; records.set(record, one);
		one.parts.push({ id: own, at, line, text, score: rate(text) * weight, also: [...new Set(rows.slice(1).map((row) => row.id ?? row.home.record.id))].filter((other) => other !== own) });
	}
	for (const one of records.values()) { one.parts.sort((a, b) => b.score - a.score); one.score = one.parts[0].score; }
	return [...records.values()];
}

/**
 * @param {{ asked: string[], vector: Float32Array | null, skip: string[], most: number }} what vector：要找的那句话的向量，没有就只按字面
 * @returns {{ rows: object[], places: number, records: number, close: object[] }} rows 含有这些词的，最相关的在前，一份记录一行，lead 是它最前面的一段，parts 是找到的段落；places、records 是一共有多少；close 意思最相近的几份，和 rows 可以有重复
 */
export function search(store, live, { asked, vector, skip, most }) {
	const texts = new Map(); for (const word of asked) for (const [text, more] of hits(store, word)) texts.set(text, (texts.get(text) ?? new Map()).set(word, more));
	const rows = group(store, live, [...texts.keys()], skip, (text) => total(texts.get(text).values()));
	/** 最好的那一段，加上整份记录里各个词最好的分数：几个词分散在几段里的，也排得上来。 */
	for (const one of rows) { const best = new Map(); for (const { text } of one.parts) for (const [word, more] of texts.get(text)) best.set(word, Math.max(best.get(word) ?? 0, more * one.weight)); one.score += total(best.values()); }
	const near = vector ? store.near(vector, 50) : new Map(), close = group(store, live, [...near.keys()], skip, (text) => near.get(text));
	const top = (list, n) => { const some = list.sort((a, b) => b.score - a.score || a.order - b.order).slice(0, n), full = store.texts(some.flatMap((one) => one.parts.map((part) => part.text))); return some.map(({ record, parts }) => ({ id: record.id, title: record.title, flag: record.flag ?? null, lead: leading(record), parts: parts.map(({ id, at, line, text, also }) => ({ id, ...exact({ at, line, text: full.get(text) }, asked), text: full.get(text), also })) })); };
	return { places: total(rows.map((one) => one.parts.length)), records: rows.length, rows: top(rows, most), close: top(close, 10) };
}
