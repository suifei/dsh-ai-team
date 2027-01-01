/** 程序自己的一句话：名字和参数。存下来的是它，看的时候才写成文字 */
export interface Said { say: string; [key: string]: unknown }
/** 人和模型写的文字，或者程序的一句话 */
export type Text = string | Said;

export interface Options {
	/** 每人手上最多几条任务。默认 3 */
	quota?: number;
	/** 领了任务以后，多少毫秒没有报到就收回来。默认 5 分钟 */
	lease?: number;
	/** 只许这一个程序打开。已经有别的程序带着时，抛出 Refused，what.say 是 in_use。程序没了，锁自己就没了。默认不限 */
	exclusive?: boolean;
	/** 把程序的一句话写成指定语言的文字；普通文字原样返回。默认用自带的 MESSAGES，没有的语言用英文 */
	render?: (what: Text, language: string) => string;
	/** 和人类说话用哪种语言。lines 是他最近说的二十句，新的在前。默认总是 en */
	language?: (lines: string[]) => string;
	/** 哪几类通知不放进给模型看的对话。reply、proposal、agreed 本来就不放 */
	quiet?: string[];
	/** 现在几点，毫秒 */
	now?: () => number;
	/** 库里的内容变了就叫一声。一次里做了几件事，也只叫一声；没做成的、什么都没变的不叫 */
	changed?: () => void;
}

export interface Goal { id: string; text: string; state: 'open' | 'closed'; /** 补充过几轮任务 */ extra: number; /** 人类什么时候点头定下来的，再次确认就是最后那一次。升级来的老库可能没有 */ at: number | null }
export interface Proposal { id: number; text: string; goals: { id: string; text: string }[]; state: 'pending' | 'confirmed' | 'superseded'; /** 目标已经写进计划 */ used: number; /** 什么时候提的 */ at: number; /** 什么时候点的头，或者被新的提案顶掉。还没有，或者是升级来的老库，就是 null */ settled: number | null }

/** 计划里的一条任务 */
export interface NewLeaf {
	/** 自己起的编号，比如 T3 */
	id: string;
	/** 属于哪个目标 */
	goal: string;
	title: string;
	detail?: string;
	/** 做到什么样算完成。必填 */
	accept: string;
	/** 验收命令。这里只存着，由你去跑 */
	checks?: string[];
	/** code 交代码；reply 交一段答复。默认 code */
	kind?: 'code' | 'reply';
	/** 先要做完哪几条 */
	deps?: string[];
	/** 越大越先发布。默认 0 */
	prio?: number;
	/** 项目命令跑不通的时候，只发布标了它的 */
	setup?: boolean;
	/** 只许改哪些文件，可以写目录和通配符。不写就不限 */
	scope?: string[];
	/** 留给谁做。他在线，别人就领不到；他不在了，谁都能领。不写就谁有空谁领 */
	who?: string | null;
}
export interface Leaf extends Required<Omit<NewLeaf, 'setup'>> { setup: number; seq: number; state: 'planned' | 'published' | 'done' | 'void'; /** 要求是什么时候写的，改过就是最后一次改的时间；只调先后、依赖的不算。升级来的老库可能没有 */ at: number | null }

/** 发布出来的一条任务 */
export interface Issue {
	id: number;
	/** 计划里的编号 */
	leaf: string;
	title: string;
	detail: string;
	accept: string;
	checks: string[];
	kind: 'code' | 'reply';
	scope: string[];
	/** 留给谁做的。真正在做的人看 owner */
	who: string | null;
	/** open 待领取；claimed 做着；in_review 等审查；changes_requested 打回了；merging 审查通过，等合并；blocked 卡住，等 PMO；closed 关闭 */
	status: 'open' | 'claimed' | 'in_review' | 'changes_requested' | 'merging' | 'blocked' | 'closed';
	/** 关闭以后才有：做成了，或者不做了 */
	result: 'done' | 'void' | null;
	owner: string | null;
	/** 租到什么时候 */
	lease: number | null;
	/** 被打回过几次 */
	round: number;
	/** 交的是什么：code 提交；reply 答复；solved 早就解决了它的那个提交 */
	mode: 'code' | 'reply' | 'solved' | null;
	/** 交上来的是哪一份 */
	head: string | null;
	reviewer: string | null;
	review_at: number | null;
	/** 卡住了，但是产物还在，只是没审出结论。可以 recheck */
	unjudged: number;
	/** 重新打开时要不要丢开旧代码 */
	fresh: number;
	/** 卡住以后重开过几次 */
	reopened: number;
	declared: { what: 'path' | 'tests'; target: string; reason: string; at?: number }[];
	/** 要求改过几次。改过以后，照旧要求做的就不作数了 */
	epoch: number;
	/** 下面四样由你用 track 记 */
	tier: number;
	best: string | null;
	best_score: unknown;
	base_score: unknown;
	/** 审查时对照到第几条生效的共识 */
	agreed: number | null;
	/** 要求是什么时候写的，改过就是最后一次改的时间。QA 加的验收命令不算改要求。升级来的老库可能没有 */
	written_at: number | null;
	/** 什么时候发布的 */
	created_at: number;
	/** 最近一次有动静：状态变了、交了、审了 */
	updated_at: number;
	closed_at: number | null;
	/** 合进主分支以后的提交号。交的是答复，或者早就解决了的，没有 */
	merged: string | null;
}

/**
 * 任务往前走的一步。published 发布；claimed 领走；submitted 交上来；returned 退回去改，role 是 qa 的算打回一次；approved 审查通过；merged 合进主分支；
 * blocked 做不下去；reopened 重新做；recheck 重新送审；rewritten 要求改了；void 不做了；released 负责人不在了，放回去等人领
 */
export type Step = 'published' | 'claimed' | 'submitted' | 'returned' | 'approved' | 'merged' | 'blocked' | 'reopened' | 'recheck' | 'rewritten' | 'void' | 'released';
/** 任务里的一条留言，或者走过的一步。只是留言的，step 是 null；没有留话的，body 是空的。auto：是程序写的 */
export interface Comment { id: number; issue: number; step: Step | null; role: 'agent' | 'qa' | 'pmo' | 'system' | 'handoff'; member: string | null; body: string; auto: boolean; round: number; at: number }
export interface Attempt { id: number; issue: number; epoch: number; n: number; tier: number; model: string | null; approach: string | null; verdict: string; before: unknown; after: unknown; sha: string | null; note: unknown[] | null; at: number }
export interface Run { id: number; issue: number | null; epoch: number; role: string; member: string; model: string | null; kind: string; steps: number; input: number; output: number; cached: number; ms: number; outcome: string; at: number; ref: string | null; text: string | null }

export interface Agreement {
	id: number;
	/** requirement 补充的需求；design 设计；convention 约定；fact 查明的事实；cancel 取消了 replaces 那一条 */
	kind: 'requirement' | 'design' | 'convention' | 'fact' | 'cancel';
	text: string;
	why: string;
	/** 只管哪些目标、任务。空着就是整个项目 */
	applies: string[];
	/** 记的人叫什么 */
	by: string;
	/** 凭什么定的：人类说过的话；PMO；在任务里提的 */
	author: 'human' | 'pmo' | 'agent';
	/** 依据的是对话里的哪一句 */
	said: number | null;
	/** 在哪条任务里提的 */
	issue: number | null;
	run: number | null;
	replaces: number | null;
	/** draft 等审查；active 生效；replaced 被取代；void 没有生效过 */
	state: 'draft' | 'active' | 'replaced' | 'void';
	/** 第几条生效的。比较新旧看它，不看编号 */
	live: number | null;
	at: number;
}

/** 对话里的一句。kind 有值的不是谁说的话，是提案、提问和别的通知 */
export interface Line { id: number; who: 'human' | 'pmo' | 'team' | 'system' | 'program'; text: string; at: number; files: unknown[] | null; kind: string | null; state: string | null; /** 正等着回答 */ fresh: number }
/** 排着队的、处理过的一句 */
export interface Message { id: number; who: string; text: string; state: 'new' | 'taken' | 'done' | 'withdrawn'; at: number; /** 什么时候轮到的 */ taken: number | null; /** 轮到的时候，对话已经到哪一句 */ turn: number | null; files: unknown[] | null; /** 不排队，马上送 */ now: number; /** 点了头的是哪份提案 */ offer: number | null; ref: string | null }
export interface Notice { id: number; kind: string; text: string; issue: number | null; sent: number; at: number; /** 答的是哪几句：你给的编号，没有就是对话里的编号 */ answers: (string | number)[] | null }

/** 能用 list、count 查的几类记录 */
export interface Records { goals: Goal; wbs: Leaf; issues: Issue; comments: object; proposals: Proposal; agreements: Agreement; attempts: Attempt; runs: Run; events: { id: number; type: string; issue: number; state: 'new' | 'taken' | 'done' }; notices: Notice; chat: Message; agents: { name: string; seen: number } }
/** 条件：字段等于这个值；写成数组就是其中之一 */
export type Where = Record<string, unknown>;

/** 全队都要照做的事。只增不改：旧的被取代或取消，原文、原因和谁定的都留着 */
export interface Agreements {
	/**
	 * 记一条。said：人类在对话里的哪一句，给了才算人类定的。PMO 记的马上生效；给了 issue 的，是工程师在任务里提的，任务完成才生效。
	 * 内容一样的不会记两遍，again 是 true
	 */
	record(input: { kind: string; text?: string; why: string; applies?: string[] | null; replaces?: number | null; said?: number | null }, by?: { by?: string; issue?: number | null; run?: number | null }): { row: Agreement; again?: boolean };
	get(id: number): Agreement | undefined;
	/** 现在有效的。给了任务，就只要和它有关的 */
	active(issue?: Issue | null): Agreement[];
	/** 在这条任务里提的，还没生效的 */
	drafts(issue: number): Agreement[];
	/** 生效到第几条了。审查之前记下来，下结论时交给 verdict */
	readonly live: number;
	/** 第 since 条以后，和这条任务有关的变化。取消、范围变窄也算 */
	changes(issue: Issue, since: number | null): Agreement[];
	/** 这一条影响到的任务：正在做的要去通知，做完的不会自动改 */
	touched(row: Agreement): { doing: Issue[]; done: Issue[] };
	/** 它取代了谁，一直到最早的那条 */
	ancestors(row: Agreement): Agreement[];
	/** 谁取代了它 */
	heir(id: number): Agreement | undefined;
	/** 这条任务里提的，要取代的那条已经先被别人取代了：两条都生效就会互相矛盾，要重新定 */
	outdated(issue: number): { id: number; old: number; now: number; rule: Text }[];
}

/** 和人类的对话 */
export interface Chat {
	/** 人类说了一句，返回编号。默认排队，等 PMO 一句一句处理；state 写 done 就是已经当场办了 */
	hear(text: string, state?: 'new' | 'taken' | 'done', files?: unknown[], more?: { now?: boolean; offer?: number | null; ref?: string | null }): number;
	/** 把以前在别处说过的话带进来，当背景 */
	recall(who: 'human' | 'pmo' | 'team' | 'system', text: string, files?: unknown[], at?: number): void;
	/** 最后一句的编号 */
	readonly last: number;
	/** 排着队的，按处理的先后 */
	queue(): Message[];
	/** 还没答完的，正在处理的在前 */
	unheard(): Message[];
	/** 交给 PMO。从这时候起，给模型看的对话里才有它 */
	hand(rows: Message[]): Message[];
	/** 答过了 */
	heard(rows: Message[]): void;
	/** 没做完，放回去，排在最前面 */
	unhand(rows: Message[]): void;
	/** 这一句是点头：照着提案 offer 做，排在最前面 */
	proceed(id: number, offer: number): void;
	/** 挑了排着队的一句，马上送。已经轮到了、撤回了，返回 false */
	sendNow(id: number): boolean;
	/** 撤回还没轮到的一句 */
	withdraw(id: number): boolean;
	/** 和人类说话用哪种语言 */
	readonly language: string;
	/** 以 PMO 的名义回话。answers：答的是哪几句 */
	reply(what: Text, answers?: Message[]): void;
	/** 要告诉人类的一句话。kind 是哪一类，自己起名 */
	notice(kind: string, what: Text, issue?: number | null, answers?: (string | number)[] | null): void;
	/** 还没送到的第一条。送到他眼前以后叫 told，才轮到下一条 */
	untold(): Notice | undefined;
	told(id: number): void;
	/** 这几类通知里，人类还没回过话的：他最后一次开口以后才有的 */
	unanswered(...kinds: string[]): Notice[];
	/** 给模型看的对话：排着队的还看不到。limit 只要最后几条 */
	conversation(limit?: number): Line[];
	/** 人类眼前的对话：说了就在 */
	screen(limit?: number): Line[];
}

/** 开过的会话 */
export interface Runs {
	/** 一开始就登记，返回编号：断在半路，后来的人也知道有过这一次 */
	start(row: { role: string; member: string; kind: string; issue?: number | null; model?: string | null }): number;
	/** 会话在你那里的编号 */
	ref(id: number, ref: string): void;
	end(id: number, row: { outcome: string; steps?: number; input?: number; output?: number; cached?: number; ms?: number; text?: string | null }): void;
	/** 问了模型一道选择题：只记用量，不算会话 */
	choice(row: { member: string; role?: string; model?: string | null; outcome: string; steps?: number; input?: number; output?: number; cached?: number; ms?: number; text?: string | null }): void;
	/** 新的在前。except 是自己这一次 */
	all(except?: number | null): Run[];
	/** 每个成员正在跑的和最近的一次 */
	latest(): { member: string; ref: string; at: number; running: number }[];
	/** 正在跑的有几次 */
	readonly busy: number;
	usage(): { sessions: number; input: number; output: number; cached: number };
}

/** 任务身上发生的、要有人处理的事。自带三种：submitted 交上来了，blocked 卡住了，closed 关闭了 */
export interface Events {
	emit(type: string, issue?: number): void;
	has(type: string): boolean;
	/** 取走一类。办完叫 ack，没办成叫 untake；断电时没办完的，recover 以后还在 */
	take(type: string): { id: number; type: string; issue: number }[];
	ack(type: string): void;
	untake(type: string): void;
}

/**
 * 任务中心。规则由它强制执行：不合规则就抛出 Refused，什么都没有改。
 * 所有方法都是同步的，每个写操作要么全有、要么全无
 */
export class Hub {
	/** 共识的种类；取消用的那一种 */
	static readonly KINDS: readonly string[];
	static readonly CANCEL: 'cancel';
	/** 没发布的任务能改哪些字段；发布以后能改哪些 */
	static readonly LEAF_FIELDS: readonly string[];
	static readonly ISSUE_FIELDS: readonly string[];
	/** 自带的句子：语言 → 名字 → 写法 */
	static readonly MESSAGES: Readonly<Record<string, Readonly<Record<string, (args: never) => string>>>>;

	/** file：数据库文件，没有就建；:memory: 只放在内存里。以前版本建的打开时自动升级 */
	constructor(file: string, options?: Options);
	readonly agreements: Agreements;
	readonly chat: Chat;
	readonly runs: Runs;
	readonly events: Events;
	close(): void;
	/** 上次没有好好关掉：做到一半的都放回去。只有一个程序在用时，打开以后先叫一次 */
	recover(): void;

	/** 几件事一起做，要么全有、要么全无 */
	tx<T>(work: () => T): T;
	/** 你自己要存的零碎，什么值都行 */
	get(key: string): any;
	set(key: string, value: unknown): void;
	/** 那一项是什么时候定成现在这样的，毫秒。没有这一项、旧库里没有记的，是 null */
	since(key: string): number | null;
	/** 查一类记录。类名、字段写错了会抛出 TypeError */
	list<K extends keyof Records>(kind: K, where?: Where): Records[K][];
	count(kind: keyof Records, where?: Where): number;

	/** PMO 提出目标，等人类拍板，返回编号。新的顶掉还没回答的 */
	propose(text: string, goals?: { id: string; text: string }[]): number;
	pendingProposal(): Proposal | undefined;
	dismiss(id: number): void;
	unappliedProposal(): Proposal | undefined;
	/** 人类同意了。只在他明确同意时叫，别交给模型 */
	confirm(id: number): Proposal;
	/** 登记项目命令，没有的一步写 none。你去试跑，结果用 commandsVerified 写回；跑通之前，只发布标了 setup 的编程任务 */
	setCommands(commands: { build: string; test: string; integration: string }): void;
	commandsVerified(ok: boolean, detail?: string): void;
	readonly commands: { build: string; test: string; integration: string } | null;
	/** 写计划。goals 只写编号，原文取 confirm 那份提案里的。有一项不对就整批不算。返回发布出来的任务 */
	saveWbs(plan: { goals?: string[]; leaves?: NewLeaf[]; change?: Record<string, Partial<NewLeaf>>; drop?: string[]; confirm?: number | null }): number[];
	/** 把能做的发布出来。平时不用叫，计划、命令、人有变化时会自己做 */
	publish(): number[];
	/** 以后发布的任务从 n 号起编。接着以前在别处编过的号，同一个号就不会指两条任务。已经编到更大的，不受影响 */
	numberFrom(n: number): void;
	leaf(id: string): Leaf | undefined;
	/** 计划里的这一条，发布出来是哪一条 */
	issueOf(leaf: string): Issue | undefined;
	issue(id: number): Issue | undefined;
	/** 同 issue，没有就拒绝 */
	need(id: number): Issue;

	/** 停下来：byHuman 人类叫停；confirm 人类同意了改目标，先停下来改计划 */
	pause(why: { byHuman?: boolean; confirm?: number | null }): void;
	/** 接着做。改过目标的，每条没关闭的任务都要写明怎么办 */
	resume(how: { byHuman?: boolean; changes?: { issue: number; action: 'keep' | 'rewrite' | 'void'; note?: string; set?: Partial<NewLeaf> }[] | null }): number[];
	/** 为什么停着。人类叫停的优先 */
	readonly paused: 'human' | 'goal' | null;
	/** 处理卡住的任务：reopen 重新做，recheck 照现在的要求再审一次，void 不做了。restart：丢开旧代码，默认是 */
	resolve(id: number, how: { action: 'reopen' | 'recheck' | 'void'; note: string; set?: Partial<NewLeaf>; restart?: boolean }): void;

	/** 报到，也就是续租。返回手上正在做的，打回的在前 */
	myWork(agent: string): Issue[];
	offline(agent: string): void;
	/** 领任务，返回领到的编号。几个程序同时领也不会领重 */
	claim(agent: string, most?: number): number[];
	/** 收回过了租期没动静的，返回是哪几条 */
	sweep(): number[];
	/** 交付。head：code 和 solved 是提交号，reply 是答复。epoch：照哪一版要求做的 */
	submit(agent: string, id: number, result: { mode: 'code' | 'reply' | 'solved'; head: string; note?: Text; epoch?: number }): void;
	/** 做不下去，交给 PMO */
	block(agent: string, id: number, why: Text): void;
	/** 先声明：要改范围以外的文件（path），要删测试（tests） */
	declare(agent: string, id: number, what: { what: 'path' | 'tests'; target?: string; reason: string }): void;
	allowed(issue: Pick<Issue, 'scope' | 'declared'>, file: string): boolean;
	allowsLostTests(issue: Pick<Issue, 'declared'>): boolean;
	/** 记下最佳成果、成绩、用到哪一档模型、要不要从头来 */
	track(id: number, fields: { best?: string | null; best_score?: unknown; base_score?: unknown; tier?: number; fresh?: boolean }): void;
	/** 记一次尝试，返回照现在的要求是第几次 */
	recordAttempt(row: { issue: number; epoch: number; verdict: string; before?: unknown; after?: unknown; tier?: number; model?: string; approach?: string; sha?: string; note?: unknown[] }): number;
	/** 这个模型独立做成了几成。有结果的不到 3 条，返回 null */
	ability(model: string): number | null;

	/** 给这个 QA 一条等审查的 */
	dispatch(qa: string): Issue | null;
	/** 没审出结论，放回去 */
	undispatch(qa: string, id: number): void;
	/** 审查一直出错，交给 PMO */
	unreviewed(id: number, why: Text): void;
	/** 结论。head 审的是哪一份；conflict 规则互相矛盾，没法判断；checks 能复现问题的命令；agreed 审查开始时的 agreements.live */
	verdict(qa: string, id: number, result: { head: string; pass?: boolean; note?: string; problems?: Text; conflict?: string; checks?: string[]; agreed?: number | null }): void;
	/** 退回去改。count：算不算打回一次 */
	sendBack(id: number, why: Text, count: boolean, qa?: string | null): void;
	/** 合并之前再看一次：审查以后共识变了，就拦下来重新送审，返回 true */
	held(id: number): boolean;
	/** 已经合进去了，关闭 */
	merged(id: number, sha: string): void;
	/** 关闭下面的任务都有了结果、至少做成一条的目标，返回是哪几个 */
	closeGoals(): Goal[];

	/** 一条任务从发布到现在，走过的每一步和说过的每句话，旧的在前。程序写的用指定的语言，默认 en */
	history(id: number, language?: string): Comment[];
	/** 只要留言：history 里有话的那些 */
	talk(id: number, language?: string): Comment[];
	say(id: number, role: Comment['role'], what: Text, member?: string | null): void;
}

/** 不合规则。message 是英文，说得出哪里不对、该怎么办，可以直接给模型看 */
export class Refused extends Error {
	constructor(why: Text);
	/** 只有要给人类看的才有：in_use、newer_data。用你的 render 写成他的语言 */
	what?: Said;
}
