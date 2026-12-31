/** 两段话是不是在说同一件事。只看字面：相邻的两个词算一对，看有多少对是一样的。 */
import { dense } from './text.js';

/** 分句，down 是在第几行（从 0 数）。英文的句号后面要有空格才算，文件名、版本号里的不算。 */
export const sentences = (text) => String(text).split('\n').flatMap((line, down) => line.split(/[。；！？।]|[.;!?؟]+(?=\s|$)/).map((one) => ({ text: one.trim(), down }))).filter((one) => one.text);
/** 切成词。不用空格分词的，一个字算一个词。 */
const tokens = (text) => { const rows = []; for (const run of text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{M}\p{N}_ー]+/gu) ?? []) { let word = ''; for (const one of run) if (dense(one)) { if (word) rows.push(word); word = ''; rows.push(one); } else word += one; if (word) rows.push(word); } return rows; };
const pairsOf = (text) => { const parts = tokens(text); return new Set(parts.slice(1).map((part, at) => `${parts[at]} ${part}`)); };

/**
 * rows 里和 text 说的可能是同一件事的，最像的在前。
 * 先挑出沾边的句子，再看 text 有多大一部分已经在这些句子里：只和某一句比不行，短句几乎总能在长的一段里找到一半。
 * @param {{ text: string, line: number | null }[]} rows
 */
export function alike(text, rows, near) {
	const own = pairsOf(text), hits = [];                 // 太短的一对都没有，除出来不是数，下面的比较都不成立，等于没有像的
	for (const row of rows) for (const one of sentences(row.text)) {
		const pairs = pairsOf(one.text), both = [...pairs].filter((pair) => own.has(pair)); if (both.length > 2 && both.length / Math.min(own.size, pairs.size) >= near) hits.push({ ...row, text: one.text, line: row.line ? row.line + one.down : null, both, score: both.length / own.size });
	}
	return new Set(hits.flatMap((row) => row.both)).size / own.size >= near ? hits.sort((a, b) => b.both.length - a.both.length).map(({ both, ...row }) => row) : [];
}
