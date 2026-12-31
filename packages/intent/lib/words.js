/**
 * 第一层：照词认。当场就有答案，不用问任何人。
 *
 * 人类说话很随意。看过两万多句真人对编程助手说的话：“确认、批准”很少，“好、行、ok、继续、就这么办”多得多；
 * 一多半的同意后面还带着别的话（“好的，做好了叫我”）；开口说 wait 的，几乎都是“等等，为什么……”，不是要停。
 * 所以不去句子里找关键字，而是按标点切成小段，看每一段能不能全由认识的词拼成。拼得成，就知道说了什么；
 * 拼不成，就是还说了别的，这一层不猜。“不要停”“好像不对”“确认一下日期”都不会认错。
 *
 * 词在 languages.js 里，题目自己还可以加。
 */
import { LANGUAGES } from './languages.js';

// ---------------------------------------------------------------- 写法
/** 表情当成词。 */
const FACES = [[/[👍👌✅🆗💯🙆🤝☑✔]/gu, ' yes '], [/[🛑⛔]/gu, ' stop '], [/[👎❌🙅✖]/gu, ' nope '], [/\p{Extended_Pictographic}/gu, ' ']];
const INVISIBLE = /[\u{1F3FB}-\u{1F3FF}\uFE0F\u200B-\u200F\u2060\uFEFF\uE000-\uF8FF]/gu;
/** 同一个字的不同写法算一样：全角、大小写、弯引号、连字符、拉长的字母（yesss）、阿拉伯文字的几种写法。 */
function light(text) {
	let now = String(text ?? '').replace(INVISIBLE, '').replace(/[’‘ʼ`´]/g, "'");
	for (const [face, word] of FACES) now = now.replace(face, word);
	return now.normalize('NFKC').toLowerCase().normalize('NFKC')
		.replace(/(?<=\p{L})[-‐‑](?=\p{L})/gu, ' ').replace(/([a-zа-яёіїєґ])\1{2,}/gu, '$1')
		.replace(/[\u064B-\u065F\u0670\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/[ىی]/g, 'ي').replace(/ک/g, 'ك').replace(/ة/g, 'ه')
		.replace(/[^\S\n]+/g, ' ');
}
/** 再去掉重音符号和撇号：很多人打字时不带。越南文、土耳其文、波兰文里不带就换了一个字母的，也对上。 */
const bare = (text) => text.normalize('NFD').replace(/[\u0300-\u036f']/g, '').normalize('NFC').replace(/ı/g, 'i').replace(/đ/g, 'd').replace(/ł/g, 'l').replace(/ß/g, 'ss');
const edgeless = (text) => text.replace(/^[^\p{L}\p{M}\p{N}#]+|[^\p{L}\p{M}\p{N}]+$/gu, '');

/** 不用空格分词的文字：前后紧挨着别的字也算一个词。 */
const DENSE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー\p{Script=Hangul}\p{Script=Thai}]/u, LETTER = /[\p{L}\p{M}\p{N}]/u;
const SOLID = `(?!${DENSE.source})${LETTER.source}`, solid = (char) => char !== undefined && LETTER.test(char) && !DENSE.test(char);

// ---------------------------------------------------------------- 词典
/** 题目里能用的意思，写法是 @yes。 */
export const MEANINGS = ['confirm', 'yes', 'go', 'no', 'stop', 'wait', 'none'];
/** 一段话说了哪几种意思，合在一个数里，一种意思一位。 */
const BIT = Object.fromEntries(['soft', 'please', 'not', ...MEANINGS].map((sense, at) => [sense, 1 << at])), QUIET = BIT.soft | BIT.please;
const list = (language, sense) => LANGUAGES[language][sense].split('|').filter(Boolean);
/** 中文的否定加动词，是叫停，也是不答应：“别做了”“先不要继续”。 */
const HOLD = ['', '先', '暂时', '都'].flatMap((first) => ['别', '不要', '别再', '不要再', '別'].map((no) => first + no)).flatMap((no) => ['做', '干', '搞', '弄', '继续', '执行', '开发', '写', '跑', '推进', '改', '繼續', '執行'].map((verb) => no + verb));

/** 每个词留两种写法：照原样的，和去掉重音符号的。去掉以后只剩一两个字母的，还有越南文的单个音节，会撞上别的词，不留。 */
const WRITTEN = [(word) => light(word).trim(), (word, language) => {
	const text = light(word).trim(), short = bare(text);
	return short === text || (short.length > 2 && (language !== 'vi' || short.includes(' '))) ? short : null;
}];
/**
 * 一个词的语气：否定的，是这个词自己（“no no”和“no”算同一个）；有意思的，是 PLAIN；客气话，是空。
 * 否定的词和别的有意思的词连在一起说，是在否定那一个，意思就反过来了：“don't stop”“不要停”“不是不行”“don't cancel it”。这种话不猜。
 * 只有同一个否定词连着说（“no no no”“不不不”），才还是那个意思。
 */
const PLAIN = '+', CLASH = '±', DENIAL = BIT.no | BIT.none;
const unit = (text) => text.replace(/^(.+?)(?: ?\1)+$/u, '$1');
const tone = (text, bits) => bits & DENIAL ? unit(text) : bits & ~QUIET && !(bits & QUIET) ? PLAIN : '';
const joined = (one, two) => one === two || two === '' ? one : one === '' ? two : CLASH;
/** 一样短的两种拼法：一种说得通、一种自相矛盾的，按说得通的；都说得通的，意思合在一起算。 */
const either = (one, two) => one.tone === CLASH ? two : two.tone === CLASH ? one : { ...one, bits: one.bits | two.bits, tone: one.tone === '' || one.tone === PLAIN ? two.tone || one.tone : one.tone };
/** 前面带 = 的词：整段只有它才算。 */
const ALONE = WRITTEN.map(() => new Map());
/** 每种语言一本词典：自己的词加英文的词。按第一个字分开放。 */
const BOOKS = Object.keys(LANGUAGES).map((language) => [language, WRITTEN.map((write, at) => {
	const book = new Map(), shelf = new Map();
	const put = (source, word, bits, into = book) => { const text = write(word, source); if (text !== null) into.set(text, (into.get(text) ?? 0) | bits); };
	for (const source of new Set([language, 'en'])) for (const [sense, bit] of Object.entries(BIT)) for (const word of list(source, sense)) {
		if (word.startsWith('=')) put(source, word.slice(1), bit, ALONE[at]);
		else put(source, word, bit);
	}
	if (language === 'zh') for (const word of HOLD) put('zh', word, BIT.stop | BIT.no);
	for (const [text, bits] of book) shelf.set(text[0], [...(shelf.get(text[0]) ?? []), { text, bits, tone: tone(text, bits) }]);
	return shelf;
})]);

// ---------------------------------------------------------------- 题目
/** 题目自己的词在原话里换成一个记号，再和词典里的词一起拼。记号用的是没有字的编码。 */
const MARK = 0xE000, isMark = (char) => char >= '\uE000' && char <= '\uF8FF';
const escaped = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const bad = (text) => { throw new TypeError(text); };

/** 把题目准备好：每个选项认哪几种意思、哪几个自己的词。没写 words 的选项，认它的名字。写错了的题目当场就说，不等到用的时候。 */
export function prepare(question) {
	const { criteria, words = {}, ignore = [] } = question ?? {}, names = Array.isArray(criteria) ? criteria : Object.keys(criteria ?? {});
	if (names.length === 0) bad('The question has no options: criteria is empty');
	for (const name of Object.keys(words)) if (!names.includes(name)) bad(`words has “${name}”, which is not one of the options: ${names.join(', ')}`);
	const options = names.map((name) => ({ name, bits: 0, open: 0 })), exact = new Map(), marks = new Map(), whole = (text) => text.normalize('NFKC').trim();
	const equal = (text, at) => exact.set(whole(text), (exact.get(whole(text)) ?? at) === at ? at : null);
	const add = (phrase, at) => {
		const open = /(?:…|\.{3})$/.test(phrase), text = phrase.replace(/(?:…|\.{3})$/, '').trim(), meaning = text.startsWith('@') ? text.slice(1) : null;
		if (meaning !== null) {
			if (!MEANINGS.includes(meaning)) bad(`“${text}” is not a known meaning. Known: ${MEANINGS.map((one) => `@${one}`).join(', ')}`);
			options[at].bits |= BIT[meaning]; if (open) options[at].open |= BIT[meaning];
			return;
		}
		if (at < names.length) equal(text, at);
		for (const form of new Set([light(text).trim(), bare(light(text)).trim()])) if (form) {
			const mark = marks.get(form) ?? { of: [], open: false };
			if (!mark.of.includes(at)) mark.of.push(at);
			marks.set(form, { of: mark.of, open: mark.open || open });
		}
	};
	options.push({ name: null, bits: QUIET, open: 0 });                                             // 最后多一格，放不影响意思的词
	for (const [at, name] of names.entries()) { equal(name, at); for (const phrase of [words[name] ?? name].flat()) add(phrase, at); }
	for (const phrase of ignore) add(phrase, names.length);
	const aside = options.pop().bits, forms = [...marks.keys()].sort((a, b) => b.length - a.length);
	const edge = (form) => `${solid(form[0]) ? `(?<!${SOLID})` : ''}${escaped(form)}${solid(form.at(-1)) ? `(?!${SOLID})` : ''}`;
	return { options, exact, marks, aside, own: new RegExp(forms.map(edge).join('|') || '(?!)', 'gu'), listed: options.reduce((bits, option) => bits | option.bits, aside) };
}

// ---------------------------------------------------------------- 一段话说了什么
/**
 * 用这本词典把一段话全部拼出来，用的词越少越好：“不错”是一个词，不是“不”和“错”。一样少的几种拼法，意思合在一起算。拼不出来是 null。
 * 一个词有几种意思的，题目关心哪一种就算哪一种；都不关心，有客气话的意思就当成客气话。
 */
function spell(text, shelf, listed, own) {
	const found = Array(text.length + 1).fill(null);
	found[0] = { count: 0, bits: 0, tone: '' };
	for (let at = 0; at < text.length; at += 1) {
		const here = found[at];
		if (here === null) continue;
		const reach = (length, bits, tone, words = 1) => {
			const had = found[at + length], now = { count: here.count + words, bits: here.bits | bits, tone: joined(here.tone, tone) };
			if (had === null || now.count <= had.count) found[at + length] = now.count === had?.count ? either(had, now) : now;
		};
		if (' :='.includes(text[at])) reach(1, 0, '', 0);                                              // “main branch: dev”
		else if (isMark(text[at])) reach(1, 0, own(text[at]) ? PLAIN : '');
		// 用空格分词的，后面紧挨着字母、数字就不是一个词：“Togo”不是 to go
		else for (const word of shelf.get(text[at]) ?? []) if (text.startsWith(word.text, at) && (DENSE.test(word.text.at(-1)) || !solid(text[at + word.text.length]))) reach(word.text.length, sense(word.bits, listed), word.tone);
	}
	return found[text.length];
}
const sense = (bits, listed) => bits & listed & ~QUIET ? bits & (listed | QUIET | BIT.not) : bits & QUIET ? bits & (QUIET | BIT.not) : bits;

/** 一小段话说了哪几种意思。null 是说了别的，或者看着像、其实不是。 */
function hear(clause, listed, own) {
	for (const [at, text] of [clause, bare(clause)].entries()) {
		const word = edgeless(text), alone = ALONE[at].get(word) ?? ALONE[at].get(unit(word));
		let best = alone ? { count: 0, bits: sense(alone, listed), tone: '' } : null;
		if (best === null) for (const [language, book] of BOOKS) {
			if (at === 1 && language === 'vi' && text !== clause) continue;                            // 越南文带着符号写的，照原样认：dừng 是停，đúng 是对
			const got = spell(text, book[at], listed, own);
			if (got && (best === null || got.count <= best.count)) best = got.count === best?.count ? either(best, got) : got;
		}
		if (best === null) continue;
		const { bits } = best;
		if (/^[a-z]$/.test(clause) && (bits & ~QUIET) === 0) return null;                             // “A”是在选
		return best.tone === CLASH || bits & BIT.not || (bits & BIT.confirm && bits & BIT.please) ? null : bits;   // “请确认”是要对方确认
	}
	return null;
}

// ---------------------------------------------------------------- 一句话
/** 断句的标点。点号后面紧跟着字母数字的是文件名、网址、小数；冒号和顿号后面是具体内容，都不断开。 */
const BREAK = /(?<=[\p{Script=Hiragana}\p{Script=Katakana}])、|、(?=[\p{Script=Hiragana}\p{Script=Katakana}])|[\n,，。!！;；…~|()（）[\]"“”«»「」『』【】،؛।—–?؟¿¡]+|\.+(?![a-z0-9])/gu;
/**
 * 中文和日文的字后面有空格，也是断句：很多人打字不用标点（“看过了 没问题”）。
 * 话没有说完的不断开：空格前面是“请、别、不要、不能、不想、不需要”这类字，或者后面接的是日文的词尾（“停止 しないで”）。
 */
const GAP = /(?<=[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}])(?<![请請别別不勿没沒唔要能用許许准必可想会會该該再得肯愿願绝絕]|麻[烦煩]|[没沒]有|反[对對対]|不可以|唔使|取消|解除|撤[回销銷]) +(?=[^\s\d#しすさせなまでをはがにもとてただかくけよね])/u;
/** 比这还长的一段，不会只是一句答复；比 LONG 还长的话，后面的不看，当成还说了别的。 */
const CLAUSE = 80, LONG = 4000;
const trim = (text) => text.replace(/^[\s*_`#>/\\•·:-]+|[\s*_`:-]+$/g, '');

/** 切成小段，每段 { text 原话, bits 说了什么, own 题目自己的哪几个词 }，bits 是 null 就是说了别的。问句、一条一条的回答，都算说了别的。 */
function* clauses(whole, read, settled) {
	const other = (text) => ({ text, bits: null, own: [] });
	const text = whole.slice(0, LONG).replace(/^\s*(?:@\S+\s+)+/, '');                             // 开头的 @某人 不算
	let from = 0;
	for (const mark of [...text.matchAll(BREAK), { index: text.length, 0: '' }]) {
		const body = trim(text.slice(from, mark.index)), item = /^\d{1,2}[.、:]\s*(?=\D)/.exec(body)?.[0] ?? '', said = body.slice(item.length), asks = /[?؟]/.test(mark[0]);
		from = mark.index + mark[0].length;
		if (item) yield other(item);                                                                // “1. 好 2. 用斜杠”
		const one = asks ? other(said) : read(said), pieces = settled(one) ? [said] : said.split(GAP).map(trim).filter(Boolean);
		if (pieces.length === 1) yield one;
		else for (const [at, piece] of pieces.entries()) yield asks && at === pieces.length - 1 ? other(piece) : read(piece);
	}
	if (whole.length > LONG) yield other(whole.slice(LONG));
}

const LATER = Object.keys(LANGUAGES).flatMap((language) => list(language, 'later')).map((word) => ` ${bare(light(word))} `);
/** 说了“做完、等……之后、如果”，就不是现在。 */
function postponed(text) {
	const said = ` ${bare(text).replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')} `;
	return LATER.some((word) => said.includes(DENSE.test(word) ? word.trim() : word));
}
/** 先说了一句原因：“不对，停”“重启好了，继续”。太长的多半是在说事情。 */
const brief = (text) => [...text].length <= (DENSE.test(text) ? 12 : 40) && !postponed(text);

/**
 * 这句话选的是哪一项。
 * 整句话只说了一项，就是它。词后面带 … 的，还说了别的也算：开口第一句就说的，或者只先说了一句短短的原因。
 * 说到两项的、拿不准的，都不选。
 * @returns {{ pick: string, more: boolean } | null} more 是还说了别的
 */
export function recognize(content, question) {
	const { options, exact, marks, aside, own, listed } = prepare(question), named = exact.get(String(content ?? '').normalize('NFKC').trim());
	if (named !== undefined && named !== null) return { pick: options[named].name, more: false };             // 整句就是一个选项的名字
	const used = [], whole = light(content).replace(own, (form) => {
		const at = used.findIndex((one) => one.form === form);
		return String.fromCharCode(MARK + (at < 0 ? used.push({ form, ...marks.get(form) }) - 1 : at));
	});
	const nothing = options.length, every = options.map((_, at) => at), marked = (char) => used[char.charCodeAt(0) - MARK];
	/** 先当成题目自己的词来读；拼不成，再照原话读：“sounds like a plan”里的 plan 不是在说方案。 */
	const read = (text) => {
		if (text.length > CLAUSE) return { text, bits: null, own: [] };
		const bits = hear(text, listed, (char) => marked(char).of.some((at) => at !== nothing)), found = [...text].filter(isMark).map(marked);
		if (bits !== null || found.length === 0) return { text, bits, own: found };
		const said = [...text].map((char) => isMark(char) ? marked(char).form : char).join('');
		return { text: said, bits: hear(said, listed), own: [] };
	};
	/** 这一段除了这一项和不要紧的，什么都没说。 */
	const clean = ({ bits, own }, at) => bits !== null && (bits & ~(options[at].bits | aside)) === 0 && own.every(({ of }) => of.includes(at) || of.includes(nothing));
	const says = ({ bits, own }, at) => (bits & options[at].bits) !== 0 || own.some(({ of }) => of.includes(at));
	const opens = ({ bits, own }, at) => (bits & options[at].open) !== 0 || own.some(({ of, open }) => open && of.includes(at));
	const quiet = ({ bits, own }) => bits !== null && (bits & ~aside) === 0 && own.every(({ of }) => of.includes(nothing));
	const parts = [...clauses(whole, read, (part) => every.some((at) => clean(part, at)))].filter((part) => !quiet(part));
	const picks = every.flatMap((at) => {
		if (parts.length > 0 && parts.every((part) => clean(part, at) && says(part, at))) return [{ pick: options[at].name, more: false }];
		const first = parts.findIndex((part) => clean(part, at) && opens(part, at));
		if (first < 0 || parts.some((part) => every.some((other) => other !== at && clean(part, other) && says(part, other)))) return [];
		const before = parts.slice(0, first).filter((part) => !clean(part, at));
		return before.length === 0 || (before.length === 1 && first === parts.length - 1 && brief(before[0].text)) ? [{ pick: options[at].name, more: true }] : [];
	});
	return picks.length === 1 ? picks[0] : null;
}
