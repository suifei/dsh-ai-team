/** 文字的处理。建索引和查的时候用同一套，写法不同也对得上：大小写、全角半角、重音、驼峰、下划线、连字符都不算不同。 */

/** 不用空格分词的文字：两个字算一个词。 */
const DENSE = '\\p{Script=Han}\\p{Script=Hiragana}\\p{Script=Katakana}ー\\p{Script=Hangul}\\p{Script=Thai}\\p{Script=Lao}\\p{Script=Khmer}\\p{Script=Myanmar}';
export const dense = (one) => new RegExp(`[${DENSE}]`, 'u').test(one);
const RUN = new RegExp(`[${DENSE}](?:[${DENSE}]|\\p{M})*`, 'gu'), RUNS_ON = new RegExp(`[${DENSE}]\\p{M}*[${DENSE}][^\\p{L}\\p{N}]*$`, 'u'), GAP = /[^\p{L}\p{M}\p{N}]+/u;

const fold = (text) => text.normalize('NFKC').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC');
const humps = (text) => text.normalize('NFKC').replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, '$1 $2').replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, '$1 $2');
/** 首尾的标点和多余的空白不算，用来比较两个编号是不是同一个。 */
export const plain = (text) => fold(String(text ?? '')).replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}#]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
export const tidy = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** 一段文字拆成词，空格隔开，交给全文索引。连着写的字，最后一个再单独算一个词，这样只搜一个字也找得到。 */
export const words = (text) => fold(humps(text)).replace(RUN, (run) => { const chars = [...run]; return ` ${chars.map((one, at) => one + (chars[at + 1] ?? '')).join(' ')} `; });
/** 驼峰写的词，不拆开再记一份：全用小写搜的也找得到。 */
export const joined = (text) => [...new Set((text.normalize('NFKC').match(/[\p{L}\p{N}]*\p{Lu}[\p{L}\p{N}]*/gu) ?? []).filter((one) => humps(one) !== one).map(fold))].join(' ');

/** 连着写的一个词拆成两个字两个字的。只有两个字的不用拆，夹着别的文字的不拆。 */
export const pairs = (word) => { const chars = [...word]; return chars.length > 2 && chars.every(dense) ? [...new Set(chars.slice(1).map((one, at) => chars[at] + one))] : []; };

/** 英文词的常见词尾，去掉以后按开头找：搜 reviews 也找得到 review，搜 category 也找得到 categories。 */
const ending = (word) => { const root = word.replace(/(?:ies|ing|ed|es|s|y)$/, ''); return root.length >= 4 ? root : word; };
/** 要找的一个词写成全文索引的查询。只有标点的写不出来，返回 null。 */
export function query(word) {
	const parts = words(word).split(GAP).filter(Boolean), last = parts.at(-1); if (!last) return null;
	const run = dense(last), latin = /^\p{L}+$/u.test(last);
	if (RUNS_ON.test(fold(word))) parts.pop();                                                             // 单独再算的那个字，后面还有字的时候对不上
	const open = run ? [...parts.at(-1)].length === 1 : latin ? last.length >= 3 : last.length >= 6;                  // 往后还能接着写。T1 不能找出 T10
	if (latin) parts.push(ending(parts.pop()));
	const tail = open ? ' *' : '', phrase = `{text} : "${parts.join(' ')}"${tail}`, whole = parts.join('');
	return dense(whole) ? phrase : `(${phrase}) OR ({joined} : "${whole}"${tail})`;
}

/** 照着人写的样子在原文里找一个词：词和词之间隔着什么都行，也可以什么都不隔。 */
const pattern = (word) => { const parts = fold(humps(word)).split(GAP).filter(Boolean).map(ending); return parts.length > 0 ? new RegExp(parts.join('[^\\p{L}\\p{M}\\p{N}]*'), 'gu') : null; };
/**
 * 一段文字里，每个词在哪几处。位置是原文里的，所以边折叠边记：折叠以后长短会变。
 * @returns {{ word: number, at: number }[]} 按先后
 */
export function places(text, asked) {
	let low = ''; const at = [];
	if (/^[\0-\x7f]*$/.test(text)) { low = text.toLowerCase(); for (let n = 0; n < low.length; n += 1) at.push(n); }
	else { let n = 0; for (const one of text) { const next = fold(one); for (let k = 0; k < next.length; k += 1) at.push(n); low += next; n += one.length; } }
	return asked.flatMap((word, n) => {
		const find = pattern(word); if (find) return [...low.matchAll(find)].map((row) => ({ word: n, at: at[row.index] }));
		const rows = []; for (let from = text.indexOf(word); from >= 0; from = text.indexOf(word, from + word.length)) rows.push({ word: n, at: from }); return rows;      // 只有标点的，按原样找
	}).sort((a, b) => a.at - b.at);
}
/** 不同的词最多的那一段从哪里开始，一段有 wide 个字。一个词都没有是 -1。 */
export function peak(text, asked, wide) {
	const rows = places(text, asked); let from = -1, best = 0;
	for (let a = 0, b = 0; a < rows.length; a += 1) { while (b < rows.length && rows[b].at < rows[a].at + wide) b += 1; const n = new Set(rows.slice(a, b).map((row) => row.word)).size; if (n > best) { best = n; from = rows[a].at; } }
	return from;
}
/** 截一段给人看：不同的词最多的那一段，前面留一点上文。 */
export function around(text, asked, room) {
	const line = tidy(text), from = Math.max(0, Math.min(peak(line, asked, Math.floor(room * 3 / 4)) - Math.floor(room / 4), line.length - room));
	return `${from > 0 ? '…' : ''}${line.slice(from, from + room).trim()}${from + room < line.length ? '…' : ''}`;
}

/** 太长的一段切成几块，尽量在空行、换行的地方切。from、to 是第几行到第几行。 */
export function cut(text, most = 1500) {
	const all = text.split(/\r?\n/); if (text.length <= most * 4 / 3) return [{ text, from: 1, to: all.length }];
	// 正则按 Unicode 码点切，计数也必须按码点。否则含有表情的满块会超过 most，清空再试仍然放不下。
	const piece = new RegExp(`.{1,${most}}`, 'gsu');
	const lines = all.flatMap((line, n) => (line.match(piece) ?? ['']).map((part) => ({ n: n + 1, line: part, width: [...part].length })));
	const rows = []; let now = [], size = 0;
	const close = () => { rows.push(now); now = []; size = 0; };
	for (const row of lines) {
		while (now.length > 0 && size + row.width > most) { const blank = now.findLastIndex((one) => one.line.trim() === ''); if (blank > now.length / 2) { const rest = now.splice(blank); close(); now = rest; size = rest.reduce((sum, one) => sum + one.width + 1, 0); } else close(); }
		now.push(row); size += row.width + 1;
	}
	close();
	return rows.map((part) => ({ text: part.map((row) => row.line).join('\n'), from: part[0].n, to: part.at(-1).n }));
}
/** 太长的一段切开，不然一份文档里有十处，只看得到第一处。知道是原文第几行的，接着数行号；不知道的，写明是第几块。 */
export function pieces(part) {
	const rows = cut(part.text);
	return rows.map(({ text, from }, n) => ({ ...part, text, at: [part.at, !part.line && rows.length > 1 ? `part ${n + 1} of ${rows.length}` : ''].filter(Boolean).join(', '), line: part.line ? part.line + from - 1 : null }));
}
