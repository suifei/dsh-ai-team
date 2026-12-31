/** 和文字打交道的几个小工具：比较两个名字、切成词、看出用的是哪种语言。 */

/** 不用空格分词的文字：前后紧挨着别的字也算一个词。 */
export const DENSE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー\p{Script=Hangul}\p{Script=Thai}]/u;

/** 比较两个名字是不是同一个时用：大小写、全角半角、重音、前后的标点都不算。 */
export const plain = (text) => String(text ?? '').normalize('NFKC').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').normalize('NFC').replace(/\s+/g, ' ').replace(/^[^\p{L}\p{N}#]+|[^\p{L}\p{M}\p{N}]+$/gu, '');

/** 切成词。不用空格分词的按字，其余按词。 */
export const tokens = (text) => String(text).normalize('NFKC').toLowerCase().match(new RegExp(`${DENSE.source}|(?:(?!${DENSE.source})[\\p{L}\\p{M}\\p{N}_])+`, 'gu')) ?? [];

/** 人类用的是中文还是日文。别的文字看不出是哪种语言，不猜，返回 null。@某人 不算。 */
export function languageOf(texts) {
	for (const said of texts) { const text = said.replace(/@\S+/g, ''); if (/\p{Script=Han}/u.test(text)) return /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? 'ja' : 'zh'; }
	return null;
}
