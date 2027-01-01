/**
 * 程序要从人类的话里听出来的几件事，题目都写在这里。怎么听归意图库管（#intent），它不知道团队、提案这些事。
 * instructions 和 criteria 是给模型看的，考过的，和 packages/intent/exam/questions.js 一字不差：改一个字都要重新考。
 */
import { decide } from '#intent';
import { NAMES } from './names.js';

// 引用、转述、代码块不能授权仓库操作。必须在意图库去掉标点之前检查原话。
export const quoted = (text) => /^\s*(?:(?:[-+*•]|\d+[.)、])\s+)*(?:>|\p{Quotation_Mark}|`|~~~|&gt;|\*\*|__)/imu.test(text.normalize('NFKC'));

const list = (text) => text.split('|'), PROPOSALS = [...new Set(Object.values(NAMES).flatMap((row) => list(row.proposal)))];
/** 说的还是那份提案，不过“选方案二”这样的话说的是里面的一种做法，所以带着编号的不算。 */
const PLANS = list('plan|plans|option|方案|计划|計劃|計畫|案|計画|プラン|계획|계획안|방안|plano|piano|план|плану|phương án|kế hoạch|rencana|planı|خطة|الخطة|طرح|برنامه|планом|แผน|योजना');
/** 同意创建仓库时会说的。 */
const CREATE = list('create|create one|create it|create repo|create the repo|create a repo|create repository|create the repository|create a repository|create git repo|create git repository|create a git repo|'
	+ 'create a git repository|create the git repo|create the git repository|initialize|initialise|initialize it|initialize repo|initialize the repo|initialize git|init|init it|init repo|'
	+ 'init the repo|init git|git init|set it up|set up the repo|make one|make the repo|make a repo|创建|创建仓库|新建|新建仓库|建仓库|建一个|建个仓库|建|建立|建立仓库|初始化|初始化仓库|创建git仓库|创建 git 仓库|初始化git|创建一个|同意创建|确认创建|创建吧|帮我创建|'
	+ '創建|創建倉庫|新建倉庫|建立倉庫|建立儲存庫|建立版本庫|建倉庫|同意建立|確認建立|同意創建|確認創建|初始化倉庫|作成|作成して|作成してください|作成する|リポジトリを作成|リポジトリ作成|リポジトリを作成して|リポジトリを作成してください|作って|作ってください|初期化|初期化して|생성|생성해|생성해줘|생성해주세요|만들어|만들어줘|만들어주세요|만들기|'
	+ '저장소 생성|저장소 만들기|저장소 만들어줘|저장소를 만들어|저장소를 만들어줘|저장소 생성해줘|리포지토리 생성|초기화|초기화해줘|crear|créalo|crea|cree|crear repositorio|crear el repositorio|crear un repositorio|crea el repositorio|'
	+ 'crea un repositorio|crear repo|crear el repo|inicializar|inicializa|créer|crée|créez|crée le|créez le|créer le dépôt|créer un dépôt|crée le dépôt|crée un dépôt|créez le dépôt|créer le repo|'
	+ 'crée le repo|initialiser|initialisez|erstellen|erstelle|anlegen|leg an|lege an|repository erstellen|repo erstellen|repository anlegen|repo anlegen|erstelle das repository|'
	+ 'erstelle ein repository|erstelle das repo|initialisieren|initialisiere|criar|crie|cria|pode criar|criar repositório|criar o repositório|criar um repositório|crie o repositório|'
	+ 'crie um repositório|cria o repositório|criar repo|inicialize|creare|crealo|crea repository|crea il repository|crea un repository|creare il repository|crea repo|crea il repo|inizializza|'
	+ 'inizializzare|создать|создай|создайте|создавай|создать репозиторий|создай репозиторий|создайте репозиторий|создать репо|инициализировать|инициализируй|tạo|tạo đi|tạo kho|tạo repo|'
	+ 'tạo kho lưu trữ|tạo kho mã|khởi tạo|khởi tạo repo|buat|buatkan|buat saja|buat repo|buat repositori|buat repositorinya|buatkan repo|inisialisasi|oluştur|oluşturun|depo oluştur|repo oluştur|'
	+ 'depoyu oluştur|git deposu oluştur|başlat|depoyu başlat|إنشاء|أنشئ|انشئ|أنشئه|إنشاء المستودع|أنشئ المستودع|أنشئ مستودعا|إنشاء مستودع|تهيئة|utwórz|stwórz|załóż|utwórz repozytorium|'
	+ 'stwórz repozytorium|załóż repozytorium|utwórz repo|stwórz repo|zainicjuj|بساز|بسازید|ایجاد|ایجاد کن|ایجاد کنید|مخزن را بساز|مخزن بساز|یک مخزن بساز|ایجاد مخزن|maak|maak aan|aanmaken|'
	+ 'maak de repository|maak een repository|maak de repo|maak een repo|repository aanmaken|initialiseer|initialiseren|створити|створи|створіть|створюй|створити репозиторій|створи репозиторій|'
	+ 'створіть репозиторій|ініціалізувати|สร้าง|สร้างเลย|สร้าง repo|สร้างที่เก็บ|สร้างที่เก็บโค้ด|สร้างรีโพ|बनाओ|बना दो|बनाएं|बनाइए|रिपॉजिटरी बनाओ|रिपॉज़िटरी बनाओ|रेपो बनाओ|repo banao|bana do|banao');
/** 选主分支时，除了名字还会说的。 */
const BRANCH = list('main branch|default branch|the main branch|the default branch|branch|branches|the branch|as main|as the main branch|as the main one|use|using|pick|choose|select|take|go with|set|should be|will be|主分支|默认分支|分支|用|就用|选|选择|就|当主分支|作为主分支|做主分支|是|定为|主分支是|默认分支是|預設分支|選|選擇|主要分支|ブランチ|メインブランチ|デフォルトブランチ|を使って|を使用|使って|にして|で|브랜치|메인 브랜치|기본 브랜치|사용|선택|써|로|으로'
	+ '|rama|la rama|rama principal|usa|usar|elige|branche|la branche|branche principale|utilise|utiliser|prends|hauptbranch|zweig|nimm|benutze|verwende|ramo|branch principal|use a|usa il|usare|ramo principale|ветка|ветку|основная ветка|используй|возьми|nhánh|nhánh chính|dùng|chọn|cabang|cabang utama|pakai|gunakan|pilih|dal|ana dal|kullan|seç|فرع|الفرع|الفرع الرئيسي|استخدم|اختر|gałąź|główna gałąź|użyj|wybierz|شاخه|شاخه اصلی|استفاده کن|tak|de branch|gebruik|kies|гілка|гілку|основна гілка|використовуй|สาขา|ใช้|เลือก|शाखा|मुख्य शाखा|इस्तेमाल करो|चुनो');

/** 对着提案说的一句话。 */
export const APPROVAL = {
	instructions: 'A software team has sent its proposal to the human and is waiting for an answer. The content is the message that the human wrote. What does the human do with the proposal?',
	criteria: {
		accept: 'The human agrees to the proposal or tells the team to go ahead with it, and adds nothing to it: no change, no instruction, no wish, no condition, no question.',
		partly: 'The human agrees or tells the team to go ahead, and adds something: a change, an instruction, a wish, a condition, a question, a choice.',
		decline: 'The human turns it down or puts it off.',
		other: 'Anything else. For example: a question; a comment; an instruction or a wish without a yes; a remark that something works or is right; the answer to another question; words of agreement that are only quoted, reported, translated or asked about; the human is still reading or thinking.',
	},
	words: { accept: ['@confirm', '@yes', '@go'], decline: '@no' },
	ignore: [...PROPOSALS, ...PLANS],
};
/** 有活在做的时候：是不是叫停。 */
export const STOPPING = {
	instructions: 'A software team is at work. The content is a message that the human wrote. Does the human want the team to stop working right now?',
	criteria: {
		stop: 'The team is to stop, pause or hold all of its work now.',
		other: 'Anything else. For example: a question, a correction or an instruction that only begins with “wait”; an instruction in which one step has to wait for something; a feature, a button or a process of the software that stops or has to be stopped; one thing to be left out while the rest goes on; stopping later or under a condition; such words that are only quoted, reported or translated.',
	},
	words: { stop: ['@stop …', '@wait'] },
	ignore: ['@yes'],
};
/** 停着的时候：是不是叫大家接着做。 */
export const RESUMING = {
	instructions: 'The human has stopped a software team, and all of its work is on hold. The content is the next message that the human wrote. Does the human tell the team to go on with its work now?',
	criteria: {
		resume: 'The human says that the team is to go on, to start or to get to work now. More instructions may come with it.',
		other: 'Anything else. For example: an instruction, a correction or a wish that does not say that the team is to go on or to start; a question; the human is still reading, checking or thinking; the work is to go on later, or only after something else has been done; a wish for the software, even if it contains the word “continue”; such words that are only quoted, reported or translated.',
	},
	words: { resume: '@go …', other: ['@stop', '@wait'] },
	ignore: ['@yes', '@confirm'],
};
/** 程序问过能不能创建仓库。 */
export const CREATING = {
	instructions: 'A program has asked the human whether it may create a git repository in the project folder and commit the files that are there. The content is what the human wrote. What is the answer?',
	criteria: {
		create: 'Yes, do it now. Nothing has to be done, changed or answered first.',
		no: 'No, or not now.',
		other: 'Something else: a question, a condition, a wish for the project, or a different subject.',
	},
	words: { create: ['@confirm', '@yes', '@go', ...CREATE], no: '@no', other: ['@stop', '@wait'] },
};
/** 接手旧项目。模型只帮助理解意图；改动仓库另需明确授权。 */
export const IMPORTING = {
	instructions: 'A program is waiting before it starts work on an existing project. It has offered to bring earlier work into the main branch by committing files or merging a branch. The content is what the human wrote. Which instruction did they give?',
	criteria: {
		commit: 'Explicitly commit the files now, without conditions.',
		merge: 'Explicitly merge the branch now, without conditions.',
		skip: 'Start from the existing main branch without bringing in the earlier work now.',
		other: 'Anything else, including a bare yes, no, continue or wait, a question, a condition, quoted words, or an instruction about some other work.',
	},
	words: {
		commit: ['提交', '提交改动', '提交这些文件', 'commit files', 'commit changes', 'コミット', '커밋'],
		merge: ['合并', '合併', '合并分支', 'merge branch', 'マージ', '병합'],
		skip: ['直接开工', '直接開工', 'start without importing', 'skip import', 'そのまま開始', '그대로 시작'],
		other: ['@yes', '@confirm', '@no', '@go', '@stop', '@wait'],
	},
};
/** 程序问过哪个是主分支。 */
export const mainBranch = (names) => ({
	instructions: 'The human has been asked which one of these is the main branch of the project. The content is what the human replied. Which one is it?',
	criteria: {
		...Object.fromEntries(names.map((name) => [name, `The human names “${name}”, or describes it so that none of the others can be meant.`])),
		'none of these': 'The human asks something, wants something else, or it is not clear which one is meant.',
	},
	ignore: ['@yes', ...BRANCH],
});

const NONE = { criteria: ['none', 'other'], words: { none: '@none' } }, WAITING = { criteria: ['wait', 'other'], words: { wait: '@wait' }, ignore: ['@yes'] };
/** 写的是“没有”：没有测试命令、没有构建命令。 */
export const nothing = (text) => decide(text, NONE).pick === 'none';
/** 只说了“等一下”。正等着人类回话的时候，意思是让我想想，不是叫停。 */
export const waiting = (text) => decide(text, WAITING).pick === 'wait';

const APPROVED = { criteria: ['approved', 'other'], words: { approved: '@confirm' } }, SURE = { ...APPROVED, words: { approved: ['@confirm', ...PROPOSALS] }, ignore: ['@yes', '@go', ...PLANS] };
/** “好”“行”开头，后面还有话。只在问不到模型的时候用。 */
const LEADING = { criteria: ['accept', 'other'], words: { accept: ['@confirm …', '@yes …', '@go …'] }, ignore: APPROVAL.ignore };
const NUMBERED = new RegExp(`(?:(?<noun>${PROPOSALS.toSorted((a, b) => b.length - a.length).join('|')})\\s*#?|#)\\s*(?<id>\\d+)(?![\\d.]*\\d)`, 'giu');
/**
 * 一句话是怎么答复提案的，只照词认。
 * id 是点名的编号：“提案 3”“#3”。只写数字的，别的话要正好是一句“确认、批准”：“确认 3”算，“好 2”“按计划 2 做”不算。没点名是 null，点了不止一个是 NaN。
 * yes 是整句话只有答应。sure 是明说了“确认、批准”，或者点名了提案，不用看它是在回答什么。leading 是答应了，还说了别的。
 */
export function agreement(text) {
	const said = text.normalize('NFKC').replace(/^\s*(?:@\S+\s+)+/, ''), ids = [...said.matchAll(NUMBERED)].map(({ groups }) => Number(groups.id)), bare = said.match(/(?<![\d.#])\d+(?![\d.]*\d)/g) ?? [];
	let rest = said.replace(NUMBERED, (...found) => ` ${found.at(-1).noun ?? ''} `);
	if (ids.length === 0 && bare.length === 1 && decide(said.replace(bare[0], ' '), APPROVED).pick === 'approved') { ids.push(Number(bare[0])); rest = said.replace(bare[0], ' '); }
	const id = ids.length === 0 ? null : new Set(ids).size === 1 ? ids[0] : NaN, yes = decide(rest, APPROVAL).pick === 'accept';
	return { id, yes, sure: yes && (id !== null || decide(rest, SURE).pick === 'approved'), leading: decide(rest, LEADING).pick === 'accept' };
}
