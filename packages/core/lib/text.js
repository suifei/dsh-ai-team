/** 和文字打交道的几个小工具：写时间、比较两个名字、切成词、看出用的是哪种语言。 */

const pad = (value, size = 2) => String(value).padStart(size, '0');
/** 给模型看的时间一律这样写：yyyy-MM-dd HH:mm:ss.sss，本机的时区。照字面比就是先后，两条说法哪一条是后来的，一看就知道。共享记忆里也是这个写法。 */
export function clock(at) { const day = new Date(typeof at === 'number' ? Math.round(at) : at); return `${pad(day.getFullYear(), 4)}-${pad(day.getMonth() + 1)}-${pad(day.getDate())} ${pad(day.getHours())}:${pad(day.getMinutes())}:${pad(day.getSeconds())}.${pad(day.getMilliseconds(), 3)}`; }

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
