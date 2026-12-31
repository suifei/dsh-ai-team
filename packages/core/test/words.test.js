/** 关键字判断：每种语言说同一件事都认得，说的不是这件事都不认。样句照真人的说法写，只用通用的短语。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { LANGUAGES } from '../lib/languages.js';
import { approval, choosing, creating, languageOf, nothing, plain, reference, resuming, sentences, SPOKEN, stopping, tokens } from '../lib/words.js';

/** 一句话认成了什么。sure 明确批准，yes 口头答应，go 接着做，stop 停，wait 等一下，more 还说了别的。 */
function heard(text) {
	const yes = approval(text), stop = stopping(text), go = resuming(text);
	return [yes && (yes.sure ? 'sure' : 'yes') + (yes.whole ? '' : '+more'), go && 'go' + (go.whole ? '' : '+more'), stop && (stop.wait ? 'wait' : 'stop') + (stop.whole ? '' : '+more')].filter(Boolean).join(' ');
}
const all = (expected, texts) => { for (const text of texts) assert.equal(heard(text), expected, `“${text}”`); };

/** 每种语言：批准；答应；接着做；停；等一下；创建仓库；没有；最后是几句容易认错的，哪一样都不算。用 | 隔开。 */
const SAMPLES = {
	en: ['Confirm|approved|I agree', 'ok|yes please|sure|sounds good|LGTM|looks right to me|great, thanks|yep|k|works for me|up to you', 'go|go ahead|do it|let\'s do it|continue|keep going please|ok do it|proceed|implement the plan|just do it for me|yes please do both of them|next', 'stop|please stop now|pause that|halt|don\'t continue|stop everything', 'wait|hold on|one moment please|that\'s enough', 'create the repo', 'None', 'don\'t stop|not confirmed|confirm the date first|stop using tabs|nonetheless|is it ok|are you sure|can I start|no|nope|not now|okra|goes'],
	zh: ['确认|同意|批准|核准|通过|我同意|同意这个方案', '好|好的|行|可以|ok|没问题|嗯嗯|就这么办|按你说的来|都行你定|好的谢谢|對|冇問題|妥了|满意', '继续|开始吧|做|继续推进|继续完成任务|同意 开始工作|好的，继续|那就开干|继续 继续 继续|下一步|請繼續|都做完', '停|停下|先停一下|暂停|别做了|先别继续|不要再写了|停在这里|叫停|停止所有任务', '等一下|稍等|先不启动|够了|歇会儿', '创建仓库|建一个吧|同意创建', '无|暂无', '不同意|不行|不好|不要停|别停|没确认|确认一下日期格式|停止使用制表符|好像不对|可以吗|好不好|行不行|你好|对了|改一下|无论如何|停车场|算了'],
	ja: ['承認します|同意', 'はい|いいですよ|お願いします|それでいいです|問題ないです|オッケー', '進めてください|続けて|続きをお願いします|はい、進めて|始めましょう', '止めて|一旦停止|中断してください|ストップ', 'ちょっと待って', 'リポジトリを作成してください', 'なし', '承認しません|止めないで|続けるかどうか相談したい|いいですか|よくない'],
	ko: ['승인합니다|동의', '네|좋아요|ㅇㅋ|응 그렇게 해줘|문제없어요|부탁드립니다', '진행해주세요|계속|ㄱㄱ|네 시작하세요|계속 진행해줘', '멈춰|중지해|그만해|작업 중단해주세요', '잠깐만요|기다려', '저장소 만들어줘', '없음', '승인하지 않습니다|멈추지 마|계속할지 논의합시다|안돼'],
	es: ['Confirmo|de acuerdo|aprobado', 'sí|vale|claro que sí|perfecto, gracias|me parece bien|sin problema', 'adelante|continúa|sí, hazlo por favor|sigue|empieza ya', 'para|para, por favor|detente|para todo|pausa|deja de trabajar', 'espera un momento', 'Crear repositorio', 'Ninguno', 'no confirmo|no pares|para mañana|para esto|no|todavía no|resume todo'],
	fr: ["Je confirme|j'approuve|validé", "oui|d'accord|ça marche|parfait merci|pas de problème|c'est bon", "allez-y|continue|vas-y|oui, c'est parti|fais-le s'il te plaît", 'arrête|arrêtez tout|on arrête|mets en pause', 'attends|un instant', 'Créer le dépôt', 'Aucun', "je ne confirme pas|n'arrêtez pas|non|pas encore|pas d'accord"],
	de: ['Einverstanden|ich bestätige|genehmigt', 'ja|passt|klar|alles klar, danke|sieht gut aus|kein Problem', 'weiter|mach das|ja, mach weiter|leg los|fahre bitte fort', 'stopp|halt|hör auf|alles anhalten', 'warte mal|Moment', 'Repository erstellen', 'Keine', 'nicht einverstanden|nicht anhalten|nein|noch nicht|halt durch'],
	pt: ['Confirmo|aprovado|de acordo', 'sim|beleza|tá bom|perfeito, obrigado|pode ser|com certeza', 'pode continuar|vamos lá|sim, pode começar|segue em frente|manda ver', 'pare|para tudo|pausa', 'espera aí|um momento', 'Criar repositório', 'Nenhum', 'não confirmo|não pare|não|ainda não|para isso|resume tudo'],
	it: ['Confermo|approvato|sono d\'accordo', 'sì|va bene|certo|perfetto grazie|nessun problema', 'procedi|vai avanti|sì, continua pure|iniziamo', 'fermati|ferma tutto|basta così|pausa', 'aspetta un attimo', 'Crea il repository', 'Nessuno', 'non confermo|non fermarti|no|non ancora'],
	ru: ['Подтверждаю|согласен|одобряю', 'да|хорошо|ладно|отлично, спасибо|без проблем|ок', 'продолжай|давай|дальше|да, начинай|поехали|делай', 'стоп|остановись|хватит|останови всё', 'подожди|минутку', 'Создать репозиторий', 'Нет', 'не подтверждаю|не останавливайся|нет|пока нет|не надо'],
	vi: ['Đồng ý|xác nhận|duyệt', 'được|vâng|ok bạn|tốt lắm|được thôi|không vấn đề gì', 'tiếp tục đi|làm đi|bắt đầu nhé|ok làm luôn đi|tiep tuc', 'dừng lại|tạm dừng|dung lai', 'chờ chút|khoan đã', 'Tạo repo', 'Không có', 'không đồng ý|đừng dừng|không|chưa được'],
	id: ['Setuju|saya setuju|disetujui', 'ya|oke|baik|siap|boleh|tidak masalah', 'lanjutkan|gas|mulai saja|ya, lanjut saja|kerjakan', 'berhenti|hentikan semua|jeda dulu', 'tunggu sebentar', 'Buat repositori', 'Tidak ada', 'tidak setuju|jangan berhenti|jangan|belum'],
	tr: ['Onaylıyorum|kabul ediyorum', 'evet|tamam|olur|tabii ki|sorun yok|süper teşekkürler', 'devam et|başla|hadi yapalım|evet, devam edebilirsin', 'dur|durdur|yeter|ara ver', 'bekle biraz|bir dakika', 'Depo oluştur', 'Yok', 'onaylamıyorum|durma|hayır|henüz değil'],
	ar: ['أوافق|موافق', 'نعم|حسنا|تمام|طيب شكرا|ممتاز|لا مشكلة', 'أكمل|اكمل|استمر|نعم ابدأ|تابع من فضلك|هيا', 'توقف|أوقف العمل|كفى', 'انتظر لحظة', 'إنشاء المستودع', 'لا يوجد', 'لا أوافق|لا تتوقف|لا|ليس بعد'],
	pl: ['Potwierdzam|zgadzam się|akceptuję', 'tak|dobra|jasne|w porządku, dzięki|nie ma problemu', 'dalej|kontynuuj|zrób to|tak, zaczynaj|działaj', 'stop|zatrzymaj się|przerwij|wstrzymaj', 'poczekaj|chwileczkę', 'Utwórz repozytorium', 'Brak', 'nie zgadzam się|nie zatrzymuj się|nie|jeszcze nie'],
	fa: ['تایید میکنم|موافقم', 'بله|باشه|خوبه|حتما|عالیه ممنون', 'ادامه بده|شروع کن|بله انجام بده|لطفا ادامه بده', 'توقف|بس کن|متوقف کن', 'صبر کن|یه لحظه', 'مخزن را بساز', 'هیچ', 'موافق نیستم|متوقف نشو|نه|هنوز نه'],
	nl: ['Akkoord|ik ga akkoord|goedgekeurd', 'ja|prima|is goed, dank je|geen probleem|ziet er goed uit', 'ga door|doe het|ja, ga verder|begin maar', 'stop maar|hou op|pauzeer|stop alles', 'wacht even|momentje', 'Repository aanmaken', 'Geen', 'niet akkoord|niet stoppen|nee|nog niet'],
	uk: ['Підтверджую|погоджуюсь|згоден', 'так|добре|чудово, дякую|без проблем|гаразд', 'продовжуй|давай|далі|так, починай|роби', 'стоп|зупинись|годі|зупини все', 'зачекай|хвилинку', 'Створити репозиторій', 'Немає', 'не підтверджую|не зупиняйся|ні|ще ні'],
	th: ['ยืนยัน|อนุมัติ|เห็นด้วย', 'ได้เลย|โอเคครับ|ตกลง|ใช่|ไม่มีปัญหา', 'ทำต่อเลย|เริ่มได้เลย|ดำเนินการต่อ|ลุยเลย', 'หยุดก่อน|หยุดทั้งหมด', 'พอแล้ว|รอสักครู่|เดี๋ยวก่อน', 'สร้างที่เก็บ', 'ไม่มี', 'ไม่เห็นด้วย|อย่าหยุด|ไม่ได้|ยังไม่ได้'],
	hi: ['पुष्टि करता हूँ|मंज़ूर है|सहमत हूँ', 'हाँ|ठीक है|जी हाँ|theek hai|अच्छा धन्यवाद|bilkul', 'शुरू करो|जारी रखें|आगे बढ़ो|हाँ कर दो|karo', 'रुको|बंद करो|ruk jao|सब रोक दो', 'एक मिनट|ek minute', 'रिपॉजिटरी बनाओ', 'कोई नहीं', 'सहमत नहीं हूँ|मत रुको|नहीं|अभी नहीं'],
};

test('每种语言都认得批准、答应、接着做、停下、等一下、创建仓库、没有；意思相反的、说别的事的都不认', () => {
	assert.deepEqual(Object.keys(SAMPLES), SPOKEN, '加了语言就要加样句');
	for (const [language, row] of Object.entries(SAMPLES)) {
		const [sure, yes, go, stop, wait, create, none, other] = row.map((texts) => texts.split('|')), say = (text) => `${language} “${text}”：${heard(text) || '什么都不是'}`;
		for (const text of sure) assert.equal(approval(text)?.sure, true, say(text));
		for (const text of yes) { assert.deepEqual(approval(text), { whole: true, sure: false, id: null }, say(text)); assert.equal(stopping(text), null, say(text)); }
		for (const text of go) { assert.equal(approval(text)?.whole, true, say(text)); assert.equal(resuming(text)?.whole, true, say(text)); assert.equal(stopping(text), null, say(text)); }
		for (const text of stop) { assert.equal(stopping(text)?.whole, true, say(text)); assert.equal(approval(text), null, say(text)); assert.equal(resuming(text), null, say(text)); }
		for (const text of wait) { assert.equal(stopping(text)?.wait, true, say(text)); assert.equal(approval(text), null, say(text)); }
		for (const text of create) assert.equal(creating(text), true, say(text));
		for (const text of none) assert.equal(nothing(text), true, say(text));
		for (const text of other) { assert.equal(heard(text), '', say(text)); assert.equal(creating(text), false, say(text)); }
	}
});

/** 同一个写法在几种语言里意思不同的，和两类都算的。每一个都看过。 */
const SHARED = { 'zh.later 等': 'wait', 'ja.please お願いします': 'yes', 'ja.please お願いいたします': 'yes', 'ja.please お願い': 'yes', 'es.soft los': 'yes go', 'es.soft ya': 'yes', 'es.soft y': 'yes', 'es.later si': 'yes', 'fr.later si': 'yes', 'it.later prima': 'yes', 'ru.soft так': 'yes', 'id.soft ya': 'yes', 'pl.soft ja': 'yes', 'nl.soft en': 'yes', 'th.soft ครับ': 'yes', 'th.soft ค่ะ': 'yes', 'th.soft จ้า': 'yes', 'hi.soft जी': 'yes' };
test('词表里的每一个词，单独说出来都是它那一类的意思；和别的语言撞上的都列在案', () => {
	const WANT = { confirm: ['sure', 'sure go'], yes: ['yes', 'yes go', 'sure'], go: ['yes go', 'sure go'], stop: ['stop'], halt: ['stop'], wait: ['wait'], ...Object.fromEntries(['please', 'soft', 'not', 'alone', 'later', 'no', 'plan', 'goal', 'task', 'agreement', 'proposal', 'chat', 'session', 'current', 'project', 'document', 'skill', 'memory', 'rules', 'index'].map((sense) => [sense, ['']])) }, seen = new Set();
	for (const [language, row] of Object.entries(LANGUAGES)) for (const [sense, list] of Object.entries(row)) for (const word of list.split('|').filter(Boolean)) {
		const got = heard(word), key = `${language}.${sense} ${word}`;
		if (key in SHARED) { assert.equal(got, SHARED[key], key); seen.add(key); continue; }
		if (sense === 'create') { assert.equal(creating(word), true, key); assert.doesNotMatch(got, /stop|wait/, key); } else if (sense === 'none') { assert.equal(nothing(word), true, key); assert.doesNotMatch(got, /yes|sure|go/, key); } else assert.ok(WANT[sense].includes(got), `${key} → ${got || '什么都不是'}`);
		if (sense in WANT && WANT[sense][0] === '' && !['please', 'soft', 'not', 'alone', 'later', 'no', 'plan'].includes(sense)) assert.equal(reference(word)?.kind, sense, key);
	}
	assert.deepEqual([...seen], Object.keys(SHARED), '不再撞上的，从表里去掉');
});

test('大小写、全角半角、标点、重音、拉长的字母、表情都不影响', () => {
	for (const [text, want] of Object.entries({ 'İptal İşi': 'iptal isi', "l’ami d’accord c´est qu`il": 'lami daccord cest quil', 'vas-y arrête-toi‑là': 'vas y arrete toi la', 'yesss pleaseeee': 'yes please', 'ışık đồng đội łał große Straße': 'isik dong doi lal grosse strasse', 'أوافق إنشاء مُوَافِقـــ على إلى مرة مرة': 'اوافق انشاء موافق علي الي مره مره', 'کمک کن': 'كمك كن', '👌🏻👌🏿': 'yes yes', '\u200Bok\uFEFF\u200B': 'ok', 'a  \t b\nc': 'a b\nc' })) assert.equal(plain(text), want, text);
	all('sure', ['确认。', '「确认」', '确认！！', ' 确认 ', '确认👍', '确认吧', 'CONFIRM', 'ｃｏｎｆｉｒｍ', '“confirm”', '**确认**', 'J’accepte', "j'accepte", 'ONAYLIYORUM', 'اوافق']);
	all('yes', ['👍', '👌🏻', '✅', '👍👍', '👍🏻👍🏻', '行ok', 'ok好的', '好 ok', '？？好的', '了解、はい', 'İyi', '好的'.repeat(40), 'OK！', 'okkk', 'yesss', 'Ok.', 'ＯＫ', '好~', '好的😊', '好的 🎉🎉', 'está bien', 'esta bien', 'да']);
	all('stop', ['停。。。', 'STOP!!!', '🛑', '🛑 stop', 'arrete', 'stopp', 'Stop, please.', '停！停！停！']);
	all('', ['', '   ', '。', '？', '❤️', '👎', '👎 ok', '1', '2', 'B', '???', '1.', '1) 2)', null, undefined]); all('yes+more', [`${'好的'.repeat(40)}好`]);                                      // 太长的不拼，交给模型
	all('', ['Togo', 'forgo', 'acc100', 'confirm3', 'okgo', 'unok']);                                 // 拼得成，但不是那个词
	all('', ['duoc', 'dung', 'ta']);                                                     // 去掉重音就剩一两个字母的、越南文的单个音节：容易撞上别的词
});

test('问句不算；“请确认”是要对方确认，也不算', () => {
	all('', ['请 确认', '麻烦 确认', '請 確認', '确认？', 'ok?', '¿confirmar?', 'هل نتابع؟', '确认吗', '可以开始了吗', '要继续吗？', '停？', '请确认', '麻烦确认一下', 'please confirm', '对吧', 'is that ok', 'can we start']);
	all('', ['1) 谢谢，2) 谢谢', '1、谢谢，2、谢谢']); all('yes+more', ['好的 什么时候能好？', '请确认，好的', '对了，好的', 'A，好', 'A. ok', '谢谢，好的，日期用斜杠', '那么，好，日期用斜杠', '1. ok\n2. ok', '1.ok,2.ok', '1:A,2:ok', '1、可以\n2、日期用斜杠', '好的，什么时候能好？', 'ok, but why?', '可以，不过日期用哪种格式？']);
});

test('否定词放在前面、后面，都不会当成整句同意', () => {
	const no = ['no', 'nope', 'non', 'nein', 'nee', 'nie', 'não', 'нет', 'ні', 'hayır', 'tidak', 'không', 'لا', 'نه', 'नहीं', 'ไม่', '不', '不是', '別', 'いいえ', '아니요', 'nicht', 'pas', 'not', "don't", 'never', 'na', 'nah', '👎', '❌', '不行', '先别', '没有'];
	for (const word of no) for (const text of [word, `${word}, ok`, `${word} ok`, `ok ${word}`, `${word}，好`, `${word}, continue`, `${word}. go ahead`, `${word}继续`]) assert.notEqual(approval(text)?.whole, true, text);
});

test('答应的同时说了别的：算答应，但要让模型读一遍', () => {
	all('yes+more', ['好的，做好了叫我', '好的帮我加上导出', '可以，重启吧，新建问题合并进来', 'yes, and add a test for it', 'yes add it to the top of the list', 'ok but use slashes for dates', '数据我看过了，没问题', 'да, но добавь тесты', 'sí, pero usa barras', '看过了 没问题', '好的 帮我加上导出', '好的README里也写上', '可以use斜杠来写']);
	all('yes+more', ['确认，但是日期改成斜杠', '同意，已经准备好了', 'approved, ship it on Friday']);
	all('', ['我看了一下，好的地方不多', '不好，换一个', '这个不行，再想想', '文件里写着“同意”两个字的那一行删掉', 'the button says ok but does nothing', '今天天气好', 'ok not sure about that', 'yes never mind the first one', '好像有点慢，看一下日志', '好多文件要改', 'yesterday it worked']);
	all('sure go', ['同意 请开始工作', '同意 开始工作', '同意，请继续']); all('sure', ['提案 3，同意', '同意这份提案，谢谢']);
	assert.equal(approval('create the repo'), null, '答应建仓库，不等于批准提案'); assert.equal(approval('提案 3'), null, '只说了是哪个提案');
});

test('提案的编号写在前面后面都行；说的是第几件事时不算', () => {
	for (const text of ['确认 3', '确认#3', '确认 ＃３', '确认提案 #3', '同意提案3', '提案 3 确认', 'approve 3', 'Confirm proposal #3', 'proposal 3 approved', 'ok to proposal 3', '提案3を承認します', '제안 3을 승인합니다', 'Confirmo la propuesta 3', "J'approuve la proposition 3", 'Согласен с предложением 3', '提案 3，同意', '@小王2 确认 3', '@PMO @bot7 approve #3']) assert.deepEqual(approval(text), { whole: true, sure: true, id: 3 }, text);
	for (const text of ['确认提案', '同意这份提案', 'confirm the proposal', '按提案做']) assert.deepEqual(approval(text), { whole: true, sure: true, id: null }, text);
	for (const text of ['提案', '提案 3', '3', '#3', '继续 3', '好 2', '1 同意 2 同意', '确认 3 点前完成', '选方案二', '同意方案 2', '按计划 2 做', 'approve plan 2', 'let\'s do 2']) assert.notEqual(approval(text)?.whole, true, text);
});

test('中文的否定加动词就是叫停', () => {
	all('stop', ['别做了', '不要做了', '先别做', '先不要做', '暂时别做', '暂时不要做', '都别做了', '别再做了', '不要再做了', '別做了', '先別做', '唔好做', '先别干了', '别搞了', '别弄了', '先别继续', '先别执行', '先别开发', '别写了', '别跑了', '先别推进', '先别改了', '先別繼續', '先別執行']);
	all('', ['别客气', '别的都好了吗', '不要紧', '不要改动日期格式', '别人做的']);
});

test('停：开口就说的、短短说一句原因再说的都算；半路提到的不算', () => {
	all('stop+more', ['停一下，我看看', '先停一下，刚才的需求有变化', '停！不是这个意思', '不对，停', '内存不够了，先停下', 'Stop, I need to check something', 'stop!! why so complicated', '好的，先停一下，我想想', '等一下，内存不够了，先停下', '内存不够了 先停下', 'verification failed, stop', '一二三四五六七八九十甲乙，停', `${'ab'.repeat(20)}, stop`]);
	all('', ['一二三四五六七八九十甲乙丙，停', `${'ab'.repeat(20)}c, stop`, '重置，开始，暂停', '开始，暂停，重置']);                    // 原因太长的，多半是在说事情；几个按钮的名字
	all('stop', ['un-stop it, stop', '开始，暂停']);
	all('', ['不要停', '别停下来', 'y para "epsilon"', 'VM 先暂停', '#5 先停', '✋', "don't stop until you're done", 'never stop', '做完这一步就停', '跑完测试以后，停', 'when you finish the tests, stop', '播放，暂停，停止', '改成点击停止按钮就暂停', 'add a stop button', 'the build failed, then the server stopped, stop condition is missing in the loop, so please look at the logs']);
	all('wait', ['等一下', 'wait', '先等等']);
	all('', ['等一下，刚才改了哪些文件？', 'wait, why is it so slow?', 'wait what', 'hold on, is this the right branch?', '等测试跑完']);
});

test('接着做：先说了一句原因再说的也算；有条件的不算', () => {
	all('yes go', ['un-pause', '恢复', 'resume']); assert.equal(resuming('等一下，我改好了，继续'), null, '前面说了等，拿不准，不替人类决定');
	all('yes+more go+more', ['已经重启好了，继续', 'it has booted, continue now', '继续，做完了告诉我', 'go on, but skip the docs']);
	all('', ['等我改完再继续', '要不要继续', '继续的话会怎样', 'continue only after the tests pass']);
	assert.equal(resuming('等我重启完，继续'), null); assert.equal(resuming('after the reboot, continue'), null); assert.equal(resuming('先停一下，改完继续'), null);
	assert.equal(resuming('好'), null, '光说好，不是要接着做'); assert.equal(resuming('确认'), null);
});

test('创建仓库：答应了就算，说停、说等、说别的都不算', () => {
	for (const text of ['创建 git 仓库', '创建', '好', '好的，创建吧', '可以', 'yes', 'ok create it', '确认', 'go ahead', 'はい、作成してください']) assert.equal(creating(text), true, text);
	for (const text of ['好的，等一下', '创建，停', '先别创建', '不创建', '创建之前先备份', '等一下', '停', 'no', 'Can you create it later', '创建吗？', '好的，不过先等等', '']) assert.equal(creating(text), false, text);
	for (const text of ['无。', 'N/A', 'n/a', '没有', '不需要', 'nope']) assert.equal(nothing(text), true, text);
	for (const text of ['-', '', 'npm run none', '没有安装', 'nothing.sh']) assert.equal(nothing(text), false, text);
});

test('很长的话、奇怪的字符不会让判断变慢或者出错', () => {
	const from = Date.now();
	for (const text of ['好'.repeat(20_000), 'ok '.repeat(20_000), '继续，'.repeat(20_000), 'a'.repeat(50_000), '停 '.repeat(5000), '\u0000\uFFFF\uD800', '('.repeat(30_000), `${'好的'.repeat(39)}吗`, 'go on and on '.repeat(3000)]) heard(text);
	assert.ok(Date.now() - from < 2000, `用了 ${Date.now() - from}ms`);
});

test('记录的编号，用哪种语言写都认得', () => {
	const at = (text) => { const row = reference(text); return row && `${row.kind}:${row.rest}`; };
	for (const text of ['agreement 2', 'Agreement #2', '共识 2', '共识2', '共识＃２', '共識 2', '合意 2', '합의 2', 'consenso 2', 'Vereinbarung 2', 'соглашение 2', 'thỏa thuận 2', 'ustalenie 2', 'afspraak 2', 'ข้อตกลง 2']) assert.equal(at(text), 'agreement:2', text);
	assert.equal(at('session 12'), 'session:12'); assert.equal(at('会话 12'), 'session:12'); assert.equal(at('chat 37'), 'chat:37'); assert.equal(at('对话'), 'chat:'); assert.equal(at('会話 3'), 'chat:3'); assert.equal(at('proposal 1'), 'proposal:1');
	assert.equal(at('任务 T3'), 'task:t3'); assert.equal(at('task T3'), 'task:t3'); assert.equal(at('issue 5'), 'task:5'); assert.equal(at('目标 G1'), 'goal:g1'); assert.equal(at('skill review'), 'skill:review'); assert.equal(at('技能 审查'), 'skill:审查');
	for (const text of ['this session', '本次会话', 'このセッション', 'cette session']) assert.equal(at(text), 'current:', text);
	for (const [text, want] of Object.entries({ 'agreement#2': 'agreement:2', 'task5': 'task:5', 'session:12': 'session:12', '技能审查': 'skill:审查', 'project commands': 'project:', '项目命令': 'project:', '项目': 'project:', 'docs': 'document:', '文档': 'document:', 'memory': 'memory:', 'long-term memory 2': 'memory:2', 'team rules': 'rules:', '守则': 'rules:', 'index': 'index:', '目录': 'index:' })) assert.equal(at(text), want, text);
	for (const text of ['docs/设计.md', 'taskbar.md', 'sessions.md', 'T3', '#5', 'G1', 'README.md', '']) assert.equal(at(text), null, text);
});

test('从几个名字里选了哪一个：提到不止一个、在提问、带着否定、还说了别的，都不算选', () => {
	const names = ['main', 'default', 'dev', 'feature/login', 'release-1.2', 'v2.0'];
	for (const [text, want] of Object.entries({ dev: 'dev', ' dev ': 'dev', 'main branch': 'main', 'Main branch? no': null, 'main branch: Main Branch = dev': 'dev', 'our default branch is dev': 'dev', 'ｄｅｖ': 'dev', '用 dev 吧': 'dev', '用dev吧': 'dev', 'Dev': 'dev', '就 dev': 'dev', 'dev 分支': 'dev', 'dev。': 'dev', '“dev”': 'dev', 'the main branch is dev': 'dev', 'default branch: dev, and our Main Branch is dev too': null, 'the default branch is dev': 'dev', 'use feature/login': 'feature/login', 'release-1.2 please': 'release-1.2', 'v2.0': 'v2.0', 'v2x0': null, 'main': 'main', 'use main': 'main',
		'main 还是 dev': null, 'main or dev?': null, 'dev?': null, '用 dev 吗': null, '不要 dev': null, 'not dev': null, 'login': null, 'dev/x': null, 'x-dev': null, 'dev.js': null, 'develop': null, 'dev 分支上有三个文件要先改': null, 'a b c d e f dev': 'dev', 'a b c d e f g dev': null, '': null, '好': null })) assert.equal(choosing(text, names), want, `“${text}”`);
	assert.equal(choosing('dev?', ['dev?', 'dev']), 'dev?', '整句就是一个名字，不看别的'); assert.equal(choosing('use a+b.c', ['a+b.c', 'aab_c']), 'a+b.c', '名字里的符号不当成通配'); assert.equal(choosing('use v1.2x0', ['v1.2.0']), null, '每个点都是点'); assert.equal(choosing('dev', []), null); assert.equal(choosing(null, names), null);
});

test('认得出人类用中文；看不出来的不猜。分词、分句按文字的写法来', () => {
	assert.equal(languageOf(['ok', '帮我做一个记账工具']), 'zh'); assert.equal(languageOf(['家計簿アプリを作って']), 'ja'); assert.equal(languageOf(['build me a todo app', 'Haz una app']), null); assert.equal(languageOf([]), null); assert.equal(languageOf(['@墨渊 @青岚 build it']), null, '名字不算'); assert.equal(languageOf(['@墨渊 build it', '好的']), 'zh');
	assert.deepEqual(tokens('日期用 formatDate(date) 输出'), ['日', '期', '用', 'formatdate', 'date', '输', '出']); assert.deepEqual(tokens('データを保存'), ['デ', 'ー', 'タ', 'を', '保', '存']); assert.deepEqual(tokens('Größe der Datei_1'), ['größe', 'der', 'datei_1']); assert.deepEqual(tokens('！？ …'), []); assert.deepEqual(tokens(null), ['null']);
	assert.deepEqual(sentences('放在 src/date.mjs。版本 1.2.3；Use a.mjs. Then stop! 完'), ['放在 src/date.mjs', '版本 1.2.3', 'Use a.mjs', 'Then stop', '完']); assert.deepEqual(sentences('Done.'), ['Done']); assert.deepEqual(sentences(' 。\n'), []);
	assert.equal(plain('  Ｃｒéｅｒ  LE dépôt!! '), 'creer le depot');
});
