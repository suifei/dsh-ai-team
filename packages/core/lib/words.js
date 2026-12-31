/**
 * 人和模型写的字是什么意思。凡是要认“某种语言的某个词”的判断都放在这里，别处不许自己写。
 *
 * 人类说话很随意。看过两万多句真人对编程助手说的话：“确认、批准”很少，“好、行、ok、继续、就这么办”多得多；
 * 一多半的同意后面还带着别的话（“好的，做好了叫我”）；开口说 wait 的，几乎都是“等等，为什么……”，不是要停。
 * 所以不拿整句去对词表，而是按标点切成小段，看每一段能不能全由认识的词拼成。拼得成，就知道说了什么；
 * 拼不成，就是还说了别的，交给模型去读。“不要停”“好像不对”“确认一下日期”都拼不成，不会认错。
 *
 * 认错的代价不一样：停错了，回一句“继续”就好；没同意却当成同意，就会照着没人答应的事去做。
 * 所以叫停认得宽，同意认得严，拿不准的都不替人类决定。
 *
 * 词在 languages.js 里。
 */
import { LANGUAGES } from './languages.js';

export const SPOKEN = Object.keys(LANGUAGES);
const words = (language, sense) => LANGUAGES[language][sense].split('|').filter(Boolean);

// ---------------------------------------------------------------- 写法
/** 表情当成词。 */
const FACES = [[/[👍👌✅🆗💯🙆🤝☑✔]/gu, ' yes '], [/[🛑⛔]/gu, ' stop '], [/[👎❌🙅✖]/gu, ' nope '], [/\p{Extended_Pictographic}/gu, ' ']];
/** 同一个字的不同写法算一样：全角、大小写、弯引号、连字符、拉长的字母（yesss）、阿拉伯文字的几种写法。 */
const light = (text) => FACES.reduce((now, [face, word]) => now.replace(face, word), String(text ?? '').replace(/[\u{1F3FB}-\u{1F3FF}\uFE0F\u200B-\u200F\u2060\uFEFF]/gu, '').replace(/[’‘ʼ`´]/g, "'")).normalize('NFKC').toLowerCase().normalize('NFKC')
	.replace(/(?<=\p{L})[-‐‑](?=\p{L})/gu, ' ').replace(/([a-zа-яёіїєґ])\1{2,}/gu, '$1')
	.replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/[ىی]/g, 'ي').replace(/ک/g, 'ك').replace(/ة/g, 'ه').replace(/[^\S\n]+/g, ' ');
/** 再去掉重音符号和撇号：很多人打字时不带。越南文、土耳其文、波兰文里不带就换了一个字母的，也对上。 */
const bare = (text) => text.normalize('NFD').replace(/[\u0300-\u036f']/g, '').normalize('NFC').replace(/ı/g, 'i').replace(/đ/g, 'd').replace(/ł/g, 'l').replace(/ß/g, 'ss');
/** 比较两个短语是不是同一个：不看前后的标点。 */
export const plain = (text) => bare(light(text)).replace(/^[^\p{L}\p{N}#]+|[^\p{L}\p{N}]+$/gu, '');

/** 不用空格分词的文字：前后紧挨着别的字也算一个词。 */
const DENSE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー\p{Script=Hangul}\p{Script=Thai}]/u, LETTER = /[\p{L}\p{M}\p{N}]/u;
const solid = (char) => char !== undefined && LETTER.test(char) && !DENSE.test(char);

// ---------------------------------------------------------------- 一句话说了什么
const SOFT = 1, PLEASE = 2, YES = 4, CONFIRM = 8, GO = 16, STOP = 32, WAIT = 64, CREATE = 128, PROPOSAL = 256, PLAN = 512, NUMBER = 1024, NOT = 2048, AGREES = YES | CONFIRM | GO;
const SENSES = { soft: SOFT, please: PLEASE, yes: YES, confirm: CONFIRM, go: GO, stop: STOP, wait: WAIT, create: CREATE, proposal: PROPOSAL, plan: PLAN, not: NOT };
/** 中文的否定加动词就是叫停：“别做了”“不要继续”。前面的“先”“都”是客气话，拼得出来。 */
const HOLD = ['别', '不要', '暂时别', '暂时不要', '别再', '不要再', '別'].flatMap((no) => ['做', '干', '搞', '弄', '继续', '执行', '开发', '写', '跑', '推进', '改', '繼續', '執行'].map((verb) => no + verb));

/** 每种语言一本词典：自己的词加英文的词。两份：照原样写的，和去掉重音符号的。去掉以后只剩一两个字母的，还有越南文的单个音节，容易撞上别的词，不要。 */
const PHRASES = [new Map(), new Map()], BOOKS = SPOKEN.map((language) => [light, (text) => bare(light(text))].map((write, at) => {
	const book = new Map(), shelf = new Map();
	for (const source of new Set([language, 'en'])) for (const [sense, bit] of Object.entries(SENSES)) for (const word of [...words(source, sense), ...(source === 'zh' && sense === 'stop' ? HOLD : [])]) {
		const text = write(word).trim();
		if (at === 0 || text === light(word).trim() || (text.length > 2 && (source !== 'vi' || text.includes(' ')))) book.set(text, (book.get(text) ?? 0) | bit);
	}
	for (const [text, bits] of book) { shelf.set(text[0], [...(shelf.get(text[0]) ?? []), { text, bits }]); PHRASES[at].set(text, (PHRASES[at].get(text) ?? 0) | bits); }
	return shelf;
}));

/** 这一段能不能全由词典里的词拼成。能就返回说了哪几件事，合在一个数里；有几种拼法的合在一起算。不能就是 null。 */
function spell(text, shelf) {
	const found = Array(text.length + 1).fill(null);
	found[0] = 0;
	for (let at = 0; at < text.length; at += 1) {
		if (found[at] === null) continue;
		const reach = (length, bits) => { found[at + length] |= found[at] | bits; };
		if (text[at] === ' ') reach(1, 0);
		// 用空格分词的，后面紧挨着字母、数字就不是一个词：“Togo”不是 to go，“acc100”不是批准第 100 号
		for (const word of shelf.get(text[at]) ?? []) if (text.startsWith(word.text, at) && (DENSE.test(word.text.at(-1)) || !solid(text[at + word.text.length]))) reach(word.text.length, word.bits);
		const number = /^#? ?\d+(?![\d.])/.exec(text.slice(at));
		if (number) reach(number[0].length, NUMBER);
	}
	return found[text.length];
}
const [ALONE, HALT] = ['alone', 'halt'].map((sense) => new Set(SPOKEN.flatMap((language) => words(language, sense)).map((word) => plain(word))));
/** 一小段话。null 是说了别的，0 是只有客气话，NOT 是看着像、其实不是。 */
function hear(clause) {
	const exact = clause.trim(), name = plain(exact);
	if (ALONE.has(name)) return NOT;
	if (HALT.has(name)) return STOP;
	let bits = null;
	for (const [at, text] of [exact, bare(exact)].entries()) {
		// 整段就是词典里的一条，照它的意思，不拆开拼：“right now”不是 right，“un-pause”不是 pause
		if (bits === null) bits = PHRASES[at].get(text) ?? BOOKS.map((book) => spell(text, book[at])).reduce((sum, said) => said === null ? sum : sum | said, null);
	}
	if (/^[a-z]$/.test(exact) && !(bits & YES)) return null;                                  // “A”是在选
	if (bits & NOT || ((bits & CONFIRM) && (bits & PLEASE))) return NOT;                      // “请确认”是要对方确认
	if ((bits & (SOFT | PLEASE | PLAN)) === bits) return 0;
	if ((bits & NUMBER) && (!(bits & (CONFIRM | PROPOSAL)) || (bits & PLAN) || exact.match(/\d+/g).length > 1)) return null;   // “继续 3”“1”“1 同意 2 同意”说的是第几项
	return bits;
}

/** 断句的标点。点号后面紧跟着字母数字的是文件名、网址、小数；冒号和顿号后面是具体内容，都不断开。 */
const BREAK = /(?<=[\p{Script=Hiragana}\p{Script=Katakana}])、|、(?=[\p{Script=Hiragana}\p{Script=Katakana}])|[\n,，。!！;；…~|()（）[\]"“”«»「」『』【】،؛।—–?؟¿¡]+|\.+(?![a-z0-9])/gu;
/** 中文和日文的字后面有空格，也是断句：很多人打字不用标点（“看过了 没问题”）。编号前面的空格不算，“请 确认”不拆。 */
const GAP = /(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])(?<![请請]|麻[烦煩]) +(?=[^\s\d#])/u;
/** 一句话切成小段，每段：said 说了什么（null 是别的），text 原话。问句、超长的都算说了别的。 */
function clauses(said) {
	const whole = light(said).slice(0, 4000).replace(/^\s*(?:@\S+\s+)+/, ''), parts = [], read = (text) => text.length > 80 ? null : hear(text);              // 开头的 @某人 不算
	const trim = (text) => text.replace(/^[\s*_`#>/\\•·:-]+|[\s*_`:-]+$/g, '');
	let from = 0;
	for (const mark of [...whole.matchAll(BREAK), { index: whole.length, 0: '' }]) {
		const body = trim(whole.slice(from, mark.index)), item = /^\d{1,2}[.、:]\s*(?=\D)/.exec(body)?.[0] ?? '', text = body.slice(item.length), asks = /[?؟]/.test(mark[0]);
		from = mark.index + mark[0].length;
		if (item) parts.push({ item: true, text: item, said: null });                                  // “1. 好 2. 用斜杠”：在一条一条地回答
		const known = asks ? null : read(text), rows = known === null || known === NOT ? text.split(GAP).map(trim).filter(Boolean) : [text];           // 整段认得就不拆：“创建 git 仓库”
		for (const [i, one] of rows.entries()) parts.push({ text: one, said: asks && i === rows.length - 1 ? null : read(one) });
	}
	return parts.filter((part) => part.said !== 0).map((part) => part.said === NOT ? { ...part, said: null } : part);
}

const NO = SPOKEN.flatMap((language) => words(language, 'no')).map((word) => bare(light(word))), DENIES = [NO.filter((word) => DENSE.test(word)), new Set(NO.filter((word) => !DENSE.test(word)))];
const denies = (text) => DENIES[0].some((word) => text.includes(word)) || text.split(/[^\p{L}\p{M}\p{N}]+/u).some((word) => DENIES[1].has(word));
const ends = (parts) => { const said = parts.filter((part) => !part.item); return said.length ? [said[0], said.at(-1)] : []; };
/** 开头就答应了，后面没断开又接着说别的：“yes add it to the top”“好的帮我加上导出”。这一段是问句、带否定词的不算：“可以吗”“好的地方不多”。 */
function leads(text) {
	const said = bare(light(text)).trim(), first = said.split(/[,，.。!！;；\n]/)[0];
	return !/[?？؟吗嗎嘛么麼]/.test(first) && !denies(first) && BOOKS.some(([, book]) => (book.get(said[0]) ?? []).some((word) => (word.bits & YES) !== 0 && said.startsWith(word.text) && word.text.length > 1 && (DENSE.test(word.text[0]) || !solid(said[word.text.length]))));
}

/**
 * 是不是同意。不是就返回 null。
 * whole 整句话只说了这个；false 是还说了别的，算不算同意要看那些话，由模型来读。
 * sure  用的是“确认、批准”这类词，或者点名了提案。只说“好、继续”的，要看是在回答什么。
 * id    写了第几号提案就是几，没写是 null。
 */
export function approval(text) {
	const parts = clauses(text), all = parts.reduce((bits, part) => bits | (part.said ?? 0), 0);
	if (all & (STOP | WAIT)) return null;
	if (parts.some((part) => part.said === null)) return ends(parts).some((part) => part.said & AGREES) || leads(text) ? { whole: false, sure: false, id: null } : null;
	if (!(all & AGREES)) return null;
	const numbered = parts.find((part) => part.said & NUMBER);
	return { whole: true, sure: (all & (CONFIRM | PROPOSAL)) !== 0, id: numbered ? Number(/\d+/.exec(numbered.text)[0]) : null };
}

const LATER = SPOKEN.flatMap((language) => words(language, 'later')).map((word) => ` ${bare(light(word))} `);
/** 说了“做完、等……之后、如果”，就不是现在。 */
const postponed = (text) => { const said = ` ${bare(light(text)).replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')} `; return LATER.some((word) => said.includes(DENSE.test(word) ? word.trim() : word)); };
/** 现在就要做的那一件事：开口第一句就说的；或者话很短，先说了原因再说的（“不对，停”“重启好了，继续”）。同时说了 against 的，拿不准，不算；说了 besides 的，是另外一件事。 */
function now(text, bit, against, besides = 0) {
	const parts = clauses(text), all = parts.reduce((bits, part) => bits | (part.said ?? 0), 0);
	if (!(all & bit) || (all & against)) return null;
	if (parts.every((part) => part.said !== null)) return { whole: (all & besides) === 0 };
	const at = parts.findIndex((part) => (part.said & bit) !== 0), ahead = parts.slice(0, at), reason = ahead.filter((part) => part.said === null).map((part) => part.text).join(' ');
	if (ahead.some((part) => part.said & GO)) return null;                                          // “开始，暂停，重置”是在说几个按钮
	return reason === '' || (at === parts.length - 1 && [...reason].length <= (DENSE.test(reason) ? 12 : 40) && !postponed(reason)) ? { whole: false } : null;
}
/** 是不是叫停。“先停一下，方案同意”不只是叫停，还答应了提案。wait 只说了“等一下”：正等着人类回话时，意思是让我想想，不是叫停。不是就返回 null。 */
export const stopping = (text) => now(text, STOP, 0, CONFIRM | PROPOSAL) ?? (now(text, WAIT, STOP)?.whole ? { whole: true, wait: true } : null);
/** 是不是接着做。停下来的时候才有意义。 */
export const resuming = (text) => now(text, GO, STOP | WAIT);
/** 是不是同意创建仓库。 */
export const creating = (text) => { const parts = clauses(text); return parts.every((part) => part.said !== null && !(part.said & (STOP | WAIT))) && parts.some((part) => part.said & (CREATE | AGREES)); };

/** 从几个名字里选了哪一个：“dev”“用 dev 吧”“the main branch is dev”。提到不止一个、在提问、带着否定、还说了别的，都不算选，返回 null。 */
export function choosing(text, names) {
	const said = String(text).normalize('NFKC').trim(), whole = names.find((name) => name === said);
	if (whole || /[?？؟吗嗎]/.test(said)) return whole ?? null;
	const word = (name) => new RegExp(`(?<![\\w./-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w/-]|\\.\\w)`, 'iu'), find = (from) => names.filter((name) => word(name).test(from));
	const all = find(said), found = all.length > 1 ? find(said.replace(/\b(?:main|default) branch\b/gi, ' ')) : all;       // “main branch”是在说主分支，不是选了 main
	const rest = found.length === 1 ? said.replace(word(found[0]), ' ') : null;
	return rest !== null && tokens(rest).length <= 6 && !denies(bare(light(rest))) ? found[0] : null;
}

const NOTHING = new Set(SPOKEN.flatMap((language) => words(language, 'none')).map(plain));
/** 写的是不是“没有”。 */
export const nothing = (text) => NOTHING.has(plain(text));

// ---------------------------------------------------------------- 记录的编号
const KINDS = ['current', 'goal', 'task', 'agreement', 'proposal', 'chat', 'session', 'project', 'document', 'skill', 'memory', 'rules', 'index'];
/** 长的先对：“本次会话”不能当成“会话”。同一个写法在几种语言里意思不同时，按 KINDS 的先后。 */
const NAMES = KINDS.flatMap((kind) => SPOKEN.flatMap((language) => words(language, kind)).map((word) => ({ kind, word: plain(word) }))).sort((a, b) => b.word.length - a.word.length);
/** 文字里点名的是哪一类记录、第几号：“共识 2”“agreement #2”“合意2”都认。rest 是去掉类别以后剩下的，没写就是空。@returns {{kind: string, rest: string}|null} */
export function reference(text) {
	const said = plain(text), row = NAMES.find(({ word }) => said === word || (said.startsWith(word) && (DENSE.test(word.at(-1)) || /^[\s#:]*[\d#]|^\s/.test(said.slice(word.length)))));
	return row ? { kind: row.kind, rest: said.slice(row.word.length).replace(/^[\s:]*#?\s*/, '') } : null;
}

// ---------------------------------------------------------------- 人类用的语言
/** 这里只分得出文字，分不出同样用拉丁字母的几种语言。点名（@某人）不算：成员的名字可能是另一种文字。 */
export function languageOf(texts) {
	for (const said of texts) { const text = said.replace(/@\S+/g, ''); if (/\p{Script=Han}/u.test(text)) return /[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text) ? 'ja' : 'zh'; }
	return null;
}

/** 切成词。不用空格分词的按字，其余按词。比较两段文字像不像时用。 */
export const tokens = (text) => String(text).normalize('NFKC').toLowerCase().match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー\p{Script=Hangul}\p{Script=Thai}]|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}])[\p{L}\p{M}\p{N}_])+/gu) ?? [];
/** 分句。英文的句号后面要有空格才算，文件名、版本号里的不算。 */
export const sentences = (text) => String(text).split(/[\n。；！？।]|[.;!?؟]+(?=\s|$)/).map((one) => one.trim()).filter(Boolean);
