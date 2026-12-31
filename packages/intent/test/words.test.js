/** 词层：每种语言说同一件事都认得，说的不是这件事都不认。都从唯一的入口 decide 走。样句照真人的说法写，只用通用的短语。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { CASES } from '../exam/cases.js';
import { QUESTIONS } from '../exam/questions.js';
import { decide } from '../index.js';
import { LANGUAGES } from '../lib/languages.js';

const AGREE = { criteria: ['yes', 'no', 'other'], words: { yes: ['@confirm', '@yes', '@go'], no: '@no' } };
const SURE = { criteria: ['is sure', 'other'], words: { 'is sure': '@confirm' }, ignore: ['@yes', '@go'] };
const GO = { criteria: ['go', 'other'], words: { go: '@go …', other: ['@stop', '@wait'] }, ignore: ['@yes', '@confirm'] };
const STOP = { criteria: ['stop', 'other'], words: { stop: '@stop …' }, ignore: ['@yes', '@wait'] };
const WAIT = { criteria: ['wait', 'other'], words: { wait: '@wait' }, ignore: ['@yes'] };
const NONE = { criteria: ['none', 'other'], words: { none: '@none' } };

/** 一句话认成了什么。带 + 的是还说了别的。 */
function heard(text) {
	const marks = [];
	for (const question of [AGREE, SURE, GO, STOP, WAIT]) { const { pick, more } = decide(text, question); if (pick && pick !== 'other') marks.push(pick.replace('is ', '') + (more ? '+' : '')); }
	return marks.join(' ');
}
const all = (expected, texts) => { for (const text of texts) assert.equal(heard(text), expected, `“${text}”`); };

/** 每种语言：批准；答应；接着做；不；停；等一下；没有；最后是几句容易认错的，哪一样都不算。用 | 隔开。 */
const SAMPLES = {
	en: ['Confirm|approved|I agree', 'ok|yes please|sure|sounds good|LGTM|looks right to me|great, thanks|yep|k|works for me|up to you', "go|go ahead|do it|let's do it|continue|keep going please|ok do it|proceed|just do it for me|yes please do both of them|next", 'no|nope|not now|no thanks|not yet|never mind', "stop|please stop now|pause that|halt|don't continue|stop everything", "wait|hold on|one moment please|that's enough", 'None', "don't stop|not confirmed|confirm the date first|stop using tabs|nonetheless|is it ok|are you sure|can I start|okra|goes"],
	zh: ['确认|同意|批准|核准|通过|我同意', '好|好的|行|可以|ok|没问题|嗯嗯|就这么办|按你说的来|都行你定|好的谢谢|對|冇問題|妥了|满意', '继续|开始吧|做|继续推进|继续完成任务|同意 开始工作|好的，继续|那就开干|继续 继续 继续|下一步|請繼續|都做完', '不同意|不行|不好|算了|不|不用了|不要|先不|以后再说', '停|停下|先停一下|暂停|别做了|先别继续|不要再写了|停在这里|叫停|停止所有任务', '等一下|稍等|先不启动|够了|歇会儿', '无|暂无', '不要停|别停|没确认|确认一下日期格式|停止使用制表符|好像不对|可以吗|好不好|行不行|你好|对了|改一下|无论如何|停车场'],
	ja: ['承認します|同意', 'はい|いいですよ|お願いします|それでいいです|問題ないです|オッケー', '進めてください|続けて|続きをお願いします|はい、進めて|始めましょう', '承認しません|いいえ|だめです|また今度', '止めて|一旦停止|中断してください|ストップ', 'ちょっと待って', 'なし', '止めないで|続けるかどうか相談したい|いいですか|よくない'],
	ko: ['승인합니다|동의', '네|좋아요|ㅇㅋ|응 그렇게 해줘|문제없어요|부탁드립니다', '진행해주세요|계속|ㄱㄱ|네 시작하세요|계속 진행해줘', '승인하지 않습니다|안돼|아니요|하지 마세요|나중에', '멈춰|중지해|그만해|작업 중단해주세요', '잠깐만요|기다려', '없음', '멈추지 마|계속할지 논의합시다'],
	es: ['Confirmo|de acuerdo|aprobado', 'sí|vale|claro que sí|perfecto, gracias|me parece bien|sin problema', 'adelante|continúa|sí, hazlo por favor|sigue|empieza ya', 'no confirmo|no|todavía no|no gracias|mejor no', 'para|para, por favor|detente|para todo|pausa|deja de trabajar', 'espera un momento', 'Ninguno', 'no pares|para mañana|para esto|resume todo'],
	fr: ["Je confirme|j'approuve|validé", "oui|d'accord|ça marche|parfait merci|pas de problème|c'est bon", "allez-y|continue|vas-y|oui, c'est parti|fais-le s'il te plaît", "je ne confirme pas|non|pas encore|pas d'accord|non merci|plus tard", 'arrête|arrêtez tout|on arrête|mets en pause', 'attends|un instant', 'Aucun', "n'arrêtez pas"],
	de: ['Einverstanden|ich bestätige|genehmigt', 'ja|passt|klar|alles klar, danke|sieht gut aus|kein Problem', 'weiter|mach das|ja, mach weiter|leg los|fahre bitte fort', 'nicht einverstanden|nein|noch nicht|nein danke|lieber nicht', 'stopp|halt|hör auf|alles anhalten', 'warte mal|Moment', 'Keine', 'nicht anhalten|halt durch'],
	pt: ['Confirmo|aprovado|de acordo', 'sim|beleza|tá bom|perfeito, obrigado|pode ser|com certeza', 'pode continuar|vamos lá|sim, pode começar|segue em frente|manda ver', 'não confirmo|não|ainda não|não obrigado|melhor não', 'pare|para tudo|pausa', 'espera aí|um momento', 'Nenhum', 'não pare|para isso|resume tudo'],
	it: ["Confermo|approvato|sono d'accordo", 'sì|va bene|certo|perfetto grazie|nessun problema', 'procedi|vai avanti|sì, continua pure|iniziamo', 'non confermo|no|non ancora|no grazie|non mi piace', 'fermati|ferma tutto|basta così|pausa', 'aspetta un attimo', 'Nessuno', 'non fermarti'],
	ru: ['Подтверждаю|согласен|одобряю', 'да|хорошо|ладно|отлично, спасибо|без проблем|ок', 'продолжай|давай|дальше|да, начинай|поехали|делай', 'не подтверждаю|нет|пока нет|не надо|не согласен|потом', 'стоп|остановись|хватит|останови всё', 'подожди|минутку', 'Нет', 'не останавливайся'],
	vi: ['Đồng ý|xác nhận|duyệt', 'được|vâng|ok bạn|tốt lắm|được thôi|không vấn đề gì', 'tiếp tục đi|làm đi|bắt đầu nhé|ok làm luôn đi|tiep tuc', 'không đồng ý|không|chưa được|không cần|để sau', 'dừng lại|tạm dừng|dung lai', 'chờ chút|khoan đã', 'Không có', 'đừng dừng'],
	id: ['Setuju|saya setuju|disetujui', 'ya|oke|baik|siap|boleh|tidak masalah', 'lanjutkan|gas|mulai saja|ya, lanjut saja|kerjakan', 'tidak setuju|jangan|belum|tidak usah|nanti saja', 'berhenti|hentikan semua|jeda dulu', 'tunggu sebentar', 'Tidak ada', 'jangan berhenti'],
	tr: ['Onaylıyorum|kabul ediyorum', 'evet|tamam|olur|tabii ki|sorun yok|süper teşekkürler', 'devam et|başla|hadi yapalım|evet, devam edebilirsin', 'onaylamıyorum|hayır|henüz değil|gerek yok|istemiyorum', 'dur|durdur|yeter|ara ver', 'bekle biraz|bir dakika', 'Yok', 'durma'],
	ar: ['أوافق|موافق', 'نعم|حسنا|تمام|طيب شكرا|ممتاز|لا مشكلة', 'أكمل|اكمل|استمر|نعم ابدأ|تابع من فضلك|هيا', 'لا أوافق|لا|ليس بعد|لا شكرا|لا داعي', 'توقف|أوقف العمل|كفى', 'انتظر لحظة', 'لا يوجد', 'لا تتوقف'],
	pl: ['Potwierdzam|zgadzam się|akceptuję', 'tak|dobra|jasne|w porządku, dzięki|nie ma problemu', 'dalej|kontynuuj|zrób to|tak, zaczynaj|działaj', 'nie zgadzam się|nie|jeszcze nie|nie dziękuję|później', 'stop|zatrzymaj się|przerwij|wstrzymaj', 'poczekaj|chwileczkę', 'Brak', 'nie zatrzymuj się'],
	fa: ['تایید میکنم|موافقم', 'بله|باشه|خوبه|حتما|عالیه ممنون', 'ادامه بده|شروع کن|بله انجام بده|لطفا ادامه بده', 'موافق نیستم|نه|هنوز نه|نه ممنون|لازم نیست', 'توقف|بس کن|متوقف کن', 'صبر کن|یه لحظه', 'هیچ', 'متوقف نشو'],
	nl: ['Akkoord|ik ga akkoord|goedgekeurd', 'ja|prima|is goed, dank je|geen probleem|ziet er goed uit', 'ga door|doe het|ja, ga verder|begin maar', 'niet akkoord|nee|nog niet|nee bedankt|laat maar', 'stop maar|hou op|pauzeer|stop alles', 'wacht even|momentje', 'Geen', 'niet stoppen'],
	uk: ['Підтверджую|погоджуюсь|згоден', 'так|добре|чудово, дякую|без проблем|гаразд', 'продовжуй|давай|далі|так, починай|роби', 'не підтверджую|ні|ще ні|не згоден|пізніше', 'стоп|зупинись|годі|зупини все', 'зачекай|хвилинку', 'Немає', 'не зупиняйся'],
	th: ['ยืนยัน|อนุมัติ|เห็นด้วย', 'ได้เลย|โอเคครับ|ตกลง|ใช่|ไม่มีปัญหา', 'ทำต่อเลย|เริ่มได้เลย|ดำเนินการต่อ|ลุยเลย', 'ไม่เห็นด้วย|ไม่ได้|ยังไม่ได้|ไม่ครับ|ไม่เอา|ไว้ทีหลัง', 'หยุดก่อน|หยุดทั้งหมด', 'พอแล้ว|รอสักครู่|เดี๋ยวก่อน', 'ไม่มี', 'อย่าหยุด'],
	hi: ['पुष्टि करता हूँ|मंज़ूर है|सहमत हूँ', 'हाँ|ठीक है|जी हाँ|theek hai|अच्छा धन्यवाद|bilkul', 'शुरू करो|जारी रखें|आगे बढ़ो|हाँ कर दो|karo', 'सहमत नहीं हूँ|नहीं|अभी नहीं|रहने दो|nahi chahiye', 'रुको|बंद करो|ruk jao|सब रोक दो', 'एक मिनट|ek minute', 'कोई नहीं', 'मत रुको'],
};

test('每种语言都认得批准、答应、接着做、不、停下、等一下、没有；意思相反的、说别的事的都不认', () => {
	assert.deepEqual(Object.keys(SAMPLES), Object.keys(LANGUAGES), '加了语言就要加样句');
	for (const [language, row] of Object.entries(SAMPLES)) {
		const [sure, yes, go, no, stop, wait, none, other] = row.map((texts) => texts.split('|')), check = (expected, texts) => { for (const text of texts) assert.equal(heard(text), expected, `${language} “${text}”`); };
		for (const text of sure) assert.match(heard(text), /^yes sure( go)?$/, `${language} “${text}”`);
		for (const text of go) assert.match(heard(text), /^yes (sure )?go$/, `${language} “${text}”`);
		for (const [name, texts] of Object.entries({ stop, wait })) for (const text of texts) assert.match(heard(text), new RegExp(`^(no )?${name}$`), `${language} “${text}”`);
		check('yes', yes); check('no', no); check('', other);
		for (const text of none) assert.equal(decide(text, NONE).pick, 'none', `${language} “${text}”`);
		for (const text of [...other, ...stop, ...go]) assert.equal(decide(text, NONE).pick, null, `${language} “${text}”`);
	}
});

/** 有几种意思的词。带 → 的，是别的意思排在前面；不带的，几种意思都列进题目时拿不准，回答不知道。每一个都看过。 */
const SHARED = {
	'en.no': "nope|don't start|do not start|not needed", 'en.wait': "don't start|do not start", 'en.none': 'na→no|no→no|nope|not needed',
	'zh.no': '不要|不用|不需要|不做了|不干了|先不做', 'zh.wait': '先不做|不做了|不干了', 'zh.none': '不需要|不用', 'zh.later': '等→wait',
	'ja.no': '不要', 'ja.none': '不要', 'ja.please': 'お願いします→yes|お願いいたします→yes|お願い→yes', 'ko.later': '다음에→no|나중에→no',
	'es.no': 'no hace falta|no es necesario', 'es.none': 'no hace falta|no es necesario', 'es.soft': 'los→go|ya→yes|y→yes', 'es.later': 'si→yes|luego→no', 'fr.later': 'si→yes',
	'de.no': 'nee|nie|nicht nötig', 'de.none': 'nicht nötig', 'pt.no': 'não precisa|não é necessário', 'pt.none': 'não precisa|não é necessário', 'pt.later': 'depois→no',
	'it.no': 'non serve', 'it.none': 'non serve', 'it.later': 'dopo→no|prima→yes', 'ru.no': 'нет|не нужно|не нужен', 'ru.none': 'нет|не нужно|не нужен', 'ru.soft': 'так→yes', 'ru.later': 'потом→no',
	'vi.no': 'không cần', 'vi.none': 'không→no|không cần', 'id.no': 'tidak|tidak perlu|nanti dulu', 'id.wait': 'nanti dulu', 'id.none': 'tidak|tidak perlu', 'id.soft': 'ya→yes', 'id.later': 'nanti→no',
	'tr.no': 'gerek yok', 'tr.none': 'gerek yok', 'tr.later': 'sonra→no', 'ar.no': 'لا داعي', 'ar.none': 'لا داعي', 'pl.no': 'nie|nie trzeba', 'pl.none': 'nie|nie trzeba', 'pl.soft': 'ja→yes', 'pl.later': 'potem→no',
	'fa.no': 'لازم نیست|نیازی نیست', 'fa.none': 'لازم نیست|نیازی نیست', 'nl.yes': 'doe maar', 'nl.go': 'doe maar', 'nl.no': 'nee|niet nodig', 'nl.none': 'nee|niet nodig', 'nl.soft': 'en→yes',
	'uk.no': 'ні|не потрібно', 'uk.none': 'ні|не потрібно', 'uk.later': 'потім→no', 'th.no': 'ไม่ต้อง|ไม่จำเป็น', 'th.none': 'ไม่ต้อง|ไม่จำเป็น', 'th.soft': 'ครับ→yes|ค่ะ→yes|จ้า→yes', 'hi.no': 'नहीं|ज़रूरत नहीं', 'hi.none': 'नहीं|ज़रूरत नहीं', 'hi.soft': 'जी→yes',
};
test('词表里的每一个词，单独说出来就是它那一类的意思；有几种意思的都列在案', () => {
	const meanings = ['confirm', 'yes', 'go', 'no', 'stop', 'wait', 'none'], every = { criteria: meanings, words: Object.fromEntries(meanings.map((one) => [one, `@${one}`])) }, seen = {}, lost = [];
	for (const [language, row] of Object.entries(LANGUAGES)) {
		assert.deepEqual(Object.keys(row), [...meanings, 'please', 'soft', 'later', 'not'], `${language} 每一类都要有`);
		for (const [kind, list] of Object.entries(row)) for (const word of list.split('|').filter(Boolean).map((one) => one.replace(/^=/, ''))) {
			const { pick } = decide(word, every), want = meanings.includes(kind) ? kind : null;
			if (pick !== want) (seen[`${language}.${kind}`] ??= []).push(pick ? `${word}→${pick}` : word);
			// 有几种意思的词，题目只关心其中一种时，就是那一种
			if (want !== null && decide(word, { criteria: ['this', 'other'], words: { this: `@${kind}` } }).pick !== 'this') lost.push(`${language}.${kind} ${word}`);
		}
	}
	assert.deepEqual(lost, ['en.none na', 'ja.none 不要', 'vi.none không', 'pl.none nie', 'nl.none nee'], '别的语言里是“不”，拿不准');
	assert.deepEqual(Object.fromEntries(Object.entries(seen).map(([key, words]) => [key, words.join('|')])), SHARED);
});

test('大小写、全角半角、标点、重音、拉长的字母、表情都不影响', () => {
	all('yes sure', ['确认。', '「确认」', '确认！！', ' 确认 ', '确认👍', '确认吧', 'CONFIRM', 'ｃｏｎｆｉｒｍ', '“confirm”', '**确认**', 'J’accepte', "j'accepte", 'ONAYLIYORUM', 'اوافق', '\u200Bconfirm\uFEFF', 'con\u200Bfirm', 'con\uE000firm']);
	all('yes', ['👍', '👌🏻', '✅', '👍👍', '👍🏻👍🏻', '行ok', 'ok好的', '好 ok', '？？好的', '了解、はい', 'İyi', '好的'.repeat(40), 'OK！', 'okkk', 'yesss', 'Ok.', 'ＯＫ', '好~', '好的😊', '好的 🎉🎉', 'está bien', 'esta bien', 'да', 'đúng', 'ừ', 'd’accord']);
	all('no', ['👎', '❌', 'NO!!!', '不。。。', 'НЕТ', 'Nein!', 'nao', 'não', 'لا.']);
	all('stop', ['停。。。', 'STOP!!!', '🛑', '🛑 stop', 'arrete', 'stopp', 'Stop, please.', '停！停！停！', 'dừng', 'Para!']);
	all('', ['', '   ', '。', '？', '❤️', '👎 ok', '1', '2', 'B', '???', '1.', '1) 2)', null, undefined]);
	all('', ['Togo', 'forgo', 'acc100', 'confirm3', 'okgo', 'unok', 'nonstop', 'stopwatch', 'yes3']);                       // 拼得成，但不是那个词
	all('', ['duoc', 'dung', 'ta']);                                                                 // 去掉重音就剩一两个字母的、越南文的单个音节：容易撞上别的词
});

test('问句不算；“请确认”是要对方确认，也不算；一条一条的回答，不当成一句话', () => {
	all('', ['请 确认', '麻烦 确认', '請 確認', '确认？', 'ok?', '¿confirmar?', 'هل نتابع؟', '确认吗', '可以开始了吗', '要继续吗？', '停？', '不行吗？', 'no?', '请确认', '麻烦确认一下', 'please confirm', '对吧', 'is that ok', 'can we start', '好不好？', '停不停']);
	all('', ['1) 谢谢，2) 谢谢', '1、谢谢，2、谢谢', '1. ok\n2. ok', '1.ok,2.ok', '1:A,2:ok', '1、可以\n2、日期用斜杠', 'A. ok', 'A，好', '好的，什么时候能好？', 'ok, but why?', '好的 什么时候能好？', '对了，好的']);
});

test('否定的话不会当成同意。“不要”后面留了空格也一样', () => {
	const no = ['no', 'nope', 'non', 'nein', 'nee', 'nie', 'não', 'нет', 'ні', 'hayır', 'tidak', 'không', 'لا', 'نه', 'नहीं', 'ไม่', '不', '不是', '別', 'いいえ', '아니요', 'nicht', 'pas', 'not', "don't", 'never', 'na', 'nah', '👎', '❌', '不行', '先别', '没有'];
	for (const word of no) for (const text of [word, `${word}, ok`, `${word} ok`, `ok ${word}`, `${word}，好`, `${word}, continue`, `${word}. go ahead`, `${word}继续`, `${word} 继续`]) assert.notEqual(decide(text, AGREE).pick, 'yes', text);
	const held = ['不要 停', '别 停', '不能 停下来', '不要 停止', '先别 停', '不可以 停', '不用 停', '没有 停', '不 停'];
	for (const text of held) for (const question of [STOP, WAIT, AGREE]) assert.notEqual(decide(text, question).pick, question.criteria[0], text);
	for (const text of ['不 继续', '不要 继续', '先不 继续', '别 继续', '不能 继续', '不要 开始']) assert.notEqual(decide(text, GO).pick, 'go', text);
	for (const text of ['不对 停', '这样不行 停', '不要了 停']) assert.equal(decide(text, STOP).pick, 'stop', `${text}：前面的话说完了`);
});

/** 词后面带 … 的，还说了别的也算 */
const OPEN = { criteria: ['yes', 'no', 'other'], words: { yes: ['@confirm …', '@yes …', '@go …'], no: '@no …' } };
test('还说了别的：不带 … 的不算，带 … 的算，并且说明 more', () => {
	const also = (texts, pick) => { for (const text of texts) { assert.equal(decide(text, AGREE).pick, null, text); assert.deepEqual(decide(text, OPEN), { pick, by: 'words', more: true }, text); } };
	also(['好的，做好了叫我', '可以，重启吧，新建问题合并进来', 'yes, and add a test for it', '数据我看过了，没问题', 'да, но добавь тесты', 'sí, pero usa barras', '看过了 没问题', '好的 帮我加上导出', '确认，但是日期改成斜杠', '同意，已经准备好了', 'approved, ship it on Friday', 'yes, use slashes', `${'甲'.repeat(12)}，好的`, `${'ab'.repeat(20)}, ok`], 'yes');
	also(['不行，日期要用斜杠', 'no, use slashes', '不用了，我自己来', 'нет, сначала тесты'], 'no');
	for (const text of ['我看了一下，好的地方不多', '不好，换一个好的', '文件里写着“同意”两个字的那一行删掉', 'the button says ok but does nothing', '今天天气好', 'ok not sure about that', '好像有点慢，看一下日志', '好多文件要改', 'yesterday it worked', `${'甲'.repeat(13)}，好的`, `${'ab'.repeat(20)}c, ok`, '第一句，好的，第三句', '好的，不行', 'no, ok']) assert.notEqual(decide(text, OPEN).pick, 'yes', text);
});

test('中文的否定加动词就是叫停，也是不答应', () => {
	for (const text of ['别做了', '不要做了', '先别做', '先不要做', '暂时别做', '暂时不要做', '都别做了', '别再做了', '不要再做了', '別做了', '先別做', '唔好做', '先别干了', '别搞了', '别弄了', '先别继续', '先别执行', '先别开发', '别写了', '别跑了', '先别推进', '先别改了', '先別繼續', '先別執行']) { assert.equal(decide(text, STOP).pick, 'stop', text); assert.notEqual(decide(text, AGREE).pick, 'yes', text); assert.notEqual(decide(text, GO).pick, 'go', text); }
	all('', ['别客气', '别的都好了吗', '不要紧', '不要改动日期格式', '别人做的']);
});

test('停：开口就说的、短短说一句原因再说的都算；半路提到的不算', () => {
	all('stop+', ['停一下，我看看', '先停一下，刚才的需求有变化', '停！不是这个意思', '不对，停', '内存不够了，先停下', 'Stop, I need to check something', 'stop!! why so complicated', '好的，先停一下，我想想', '等一下，内存不够了，先停下', '内存不够了 先停下', 'verification failed, stop', '一二三四五六七八九十甲乙，停', `${'ab'.repeat(20)}, stop`]);
	all('stop', ['un-stop it, stop']);
	all('', ['一二三四五六七八九十甲乙丙，停', `${'ab'.repeat(20)}c, stop`, '重置，开始，暂停', '开始，暂停，重置', '不要停', '别停下来', 'y para "epsilon"', 'VM 先暂停', '#5 先停', '✋', "don't stop until you're done", 'never stop', '做完这一步就停', '跑完测试以后，停', 'when you finish the tests, stop', '播放，暂停，停止', '改成点击停止按钮就暂停', 'add a stop button', 'the build failed, then the server stopped, stop condition is missing in the loop, so please look at the logs']);
	all('wait', ['等一下', 'wait', '先等等']);
	all('', ['等一下，刚才改了哪些文件？', 'wait, why is it so slow?', 'wait what', 'hold on, is this the right branch?', '等测试跑完']);
});

test('接着做：先说了一句原因再说的也算；有条件的、同时说了停的不算', () => {
	all('yes go', ['un-pause', '恢复', 'resume']); all('yes sure go', ['同意 请开始工作', '同意 开始工作', '同意，请继续']); all('go+', ['已经重启好了，继续', 'it has booted, continue now', '继续，做完了告诉我', 'go on, but skip the docs']);
	all('', ['等我改完再继续', '要不要继续', '继续的话会怎样', 'continue only after the tests pass', '等我重启完，继续', 'after the reboot, continue']); assert.equal(decide('先停一下，改完继续', GO).pick, null); 	assert.equal(decide('等一下，我改好了，继续', GO).pick, null, '前面说了等，拿不准，不替人决定'); for (const text of ['好', '确认']) assert.equal(decide(text, GO).pick, null, '光说好，不是要接着做');
});

test('自己的词：选项的名字、另外给的说法都认；ignore 里的词说不说都一样', () => {
	const size = { criteria: { small: '', large: '' }, words: { small: ['small', '小杯', 'the little one'], large: ['large', '大杯'] }, ignore: ['杯子', 'size', '@yes'] };
	for (const [text, want] of Object.entries({ small: 'small', 'Small, please': 'small', '小杯': 'small', '好的，小杯': 'small', '要小杯，谢谢': 'small', '小杯，谢谢': 'small', 'the little one please': 'small', 'large size': 'large', '杯子': null, '好的': null, '小杯还是大杯': null, '小杯，大杯': null, 'smaller': null, '不要 小杯': null, 'xsmall': null })) assert.equal(decide(text, size).pick, want, text);
	assert.equal(decide('Approved', { criteria: ['approved', 'rejected'] }).pick, 'approved', '没写 words，认选项的名字'); assert.equal(decide('yes', { criteria: ['yes', 'no'], words: { yes: 'ja' } }).pick, 'yes', '整句就是选项的名字，总是算');
	assert.equal(decide('yes!', { criteria: ['yes', 'no'], words: { yes: 'ja' } }).pick, null, '写了 words，名字就不再当成一种说法'); assert.equal(decide('同意提案 3', { criteria: ['yes', 'other'], words: { yes: '@confirm' }, ignore: ['提案 3'] }).pick, 'yes');
	const noun = { criteria: ['yes', 'other'], words: { yes: ['@confirm', '@go'] }, ignore: ['plan', 'the plan'] }; assert.equal(decide('implement the plan', noun).pick, 'yes'); assert.equal(decide('the plan', noun).pick, null, '只提了是哪件事，没说好不好'); assert.equal(decide('planned', noun).pick, null);
	assert.equal(decide('ok, sounds like a plan', { criteria: ['yes', 'other'], words: { yes: '@yes' }, ignore: ['plan'] }).pick, 'yes', '词表里的说法里正好有 ignore 里的词');
	assert.deepEqual(decide('上线，记得先备份', { criteria: ['ship', 'other'], words: { ship: '上线 …' } }), { pick: 'ship', by: 'words', more: true }); assert.equal(decide('上线，记得先备份', { criteria: ['ship', 'other'], words: { ship: '上线' } }).pick, null);
	assert.equal(decide('好', { criteria: ['a', 'b'], words: { a: '好', b: '好' } }).pick, null, '两项都算的，不选');
});

test('从几个名字里选：名字里的符号照原样认；提到不止一个、在提问、带着否定、还说了别的，都不算选', () => {
	const names = ['main', 'default', 'dev', 'feature/login', 'release-1.2', 'v2.0'], which = (criteria) => ({ criteria, ignore: ['用', '分支', '就', 'use', 'branch', 'main branch', 'default branch', 'our'] });
	for (const [text, want] of Object.entries({ dev: 'dev', ' dev ': 'dev', 'ｄｅｖ': 'dev', '用 dev 吧': 'dev', '用dev吧': 'dev', Dev: 'dev', '就 dev': 'dev', 'dev 分支': 'dev', 'dev。': 'dev', '“dev”': 'dev', 'the main branch is dev': 'dev', 'our default branch is dev': 'dev', 'use feature/login': 'feature/login', 'release-1.2 please': 'release-1.2', 'v2.0': 'v2.0', main: 'main', 'use main': 'main',
		v2x0: null, 'main branch': null, 'main 还是 dev': null, 'main or dev?': null, 'dev?': null, '用 dev 吗': null, '不要 dev': null, 'not dev': null, login: null, 'dev/x': null, 'x-dev': null, 'dev.js': null, develop: null, 'dev 分支上有三个文件要先改': null, '': null, '好': null })) assert.equal(decide(text, which(names)).pick, want, `“${text}”`);
	assert.equal(decide('dev?', which(['dev?', 'dev'])).pick, 'dev?', '整句就是一个名字，不看别的'); assert.equal(decide('use a+b.c', which(['a+b.c', 'aab_c'])).pick, 'a+b.c', '名字里的符号不当成通配'); assert.equal(decide('use v1.2x0', which(['v1.2.0'])).pick, null, '每个点都是点'); assert.equal(decide('Dev', which(['Dev', 'dev'])).pick, 'Dev'); assert.equal(decide('use dev', which(['Dev', 'dev'])).pick, null, '只差大小写的两个名字，要原样说');
});

test('很长的话、奇怪的字符、很多选项，都不会变慢或者出错', () => {
	const from = process.cpuUsage();                                      // 看 CPU 时间，不看钟：机器忙的时候，钟走得再久也不是它慢
	for (const text of ['好'.repeat(20_000), 'ok '.repeat(20_000), '继续，'.repeat(20_000), 'a'.repeat(50_000), '停 '.repeat(5000), '\u0000\uFFFF\uD800', '('.repeat(30_000), `${'好的'.repeat(39)}吗`, 'go on and on '.repeat(3000), '1.'.repeat(10_000), '@a '.repeat(10_000), ' '.repeat(50_000), '\uE000'.repeat(9000)]) heard(text);
	const many = Array.from({ length: 500 }, (_, at) => `option ${at}`), all = { criteria: many };
	assert.equal(decide('option 321', all).pick, 'option 321'); assert.equal(decide('option 32, please', all).pick, 'option 32'); assert.equal(decide('option 3 or option 4', all).pick, null);
	const { user, system } = process.cpuUsage(from), took = Math.round((user + system) / 1000); assert.ok(took < 5000, `用了 ${took} 毫秒`);
	assert.deepEqual(decide(`好的，${'x'.repeat(5000)}`, OPEN), { pick: 'yes', by: 'words', more: true }, '没看完的部分，算还说了别的'); assert.equal(decide(`${'好的，'.repeat(1500)}`, AGREE).pick, null, '没看完，不能说整句只有这个意思');
});

test('考题里的每一句，词表要么说不认得，要么和标准答案一样', () => {
	const known = {}; for (const { question, message, answers } of CASES) { const { pick } = decide(message, QUESTIONS[question]); if (pick === null) continue; known[question] = (known[question] ?? 0) + 1; assert.ok(answers.includes(pick), `${question} “${message}”：认成了 ${pick}，应该是 ${answers}`); }
	for (const name of Object.keys(QUESTIONS)) { const rows = CASES.filter((row) => row.question === name); assert.ok(known[name] >= 15 && known[name] < rows.length / 2, `${name}：词表认得 ${known[name]} 句，共 ${rows.length} 句。都认得了，就考不出模型`); for (const option of Object.keys(QUESTIONS[name].criteria)) assert.ok(rows.some((row) => row.answers.includes(option)), `${name} 没有答案是 ${option} 的考题`); }
	assert.equal(new Set(CASES.map((row) => `${row.question} ${row.message}`)).size, CASES.length, '有重复的考题');
});
