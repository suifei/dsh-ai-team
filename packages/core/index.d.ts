/** 一种模型。model 是名字；provider 是哪家服务，宿主只有一家时可以不写。别的字段宿主自己用，核心原样交给 session。 */
export interface Model {
	model: string;
	provider?: string;
	[more: string]: unknown;
}

/** 团队里的一个成员。models 从弱到强：弱的做不出来，换强的接着做。 */
export interface Member {
	name: string;
	/** 岗位，几个字，比如“界面设计”。PMO 看着它决定哪条任务留给谁。都不写，任务就谁有空谁领。 */
	post?: string;
	/** 他做事的习惯、擅长什么、以往的经验。写进他自己每次会话的开头，别人看不到。可以是函数，开会话的时候才调。 */
	about?: string | (() => string | Promise<string>);
	models: Model[];
}

/** 现在有哪些成员。核心每次分活之前都会重新问，加人、减人、换模型马上生效。少了哪个角色，那一步就停着等，并告诉人类。 */
export interface Roster {
	pmo: Member | null;
	agents: Member[];
	qas: Member[];
}

/** 随人类的话发来的图片或文件。核心只看 type 和 name，别的字段（路径、编号……）原样存着，原样还给宿主。 */
export interface HostFile {
	type: 'image' | 'file';
	name?: string;
	[more: string]: unknown;
}

/** 程序给模型的一个工具。parameters 是 JSON Schema，说明是英文，都要原样给模型。 */
export interface Tool {
	name: string;
	description: string;
	parameters: object;
	/** 做了就收不回来的工具：交付、下结论、发布计划……同一步里已经有通知要给模型看时，先不执行它，让模型看完通知再调。 */
	final?: boolean;
	/** 返回文字就给模型看。返回带 end 的对象：这次会话到此结束，不再问模型，result.ended 就是 end。不会抛错。 */
	run(args: Record<string, unknown>): Promise<string | { text: string; end?: 'done' }>;
}

/** 开一次模型会话要用的全部东西。每次都是全新的会话，不接着以前的说。 */
export interface SessionSpec {
	role: 'pmo' | 'agent' | 'qa';
	member: string;
	/** 做什么：talk 回应人类，blocked 处理做不下去的任务，integrate 集成审查，stalled 项目停住，code 写代码，reply 查资料写结论，review 审查，decide 回答一道选择题。 */
	kind: 'talk' | 'blocked' | 'integrate' | 'stalled' | 'code' | 'reply' | 'review' | 'decide';
	/**
	 * 只有 decide 才有：程序拿不准的判断，交给模型选一个答案，比如人类的一句话是不是在叫停。没有工具，一问一答，人类在等，要快：
	 * 用这个模型最低的思考档，不带项目规则和技能，不用在界面上显示成一次会话。题目已经写在 system 和 brief 里，照常问就行；
	 * 宿主有专门的决策服务，choice 就是它要的请求体，直接转过去，把选中的那一项的名字放进 result.text。
	 */
	choice?: { state: { message: string }; questions: Record<string, { type: 'choice'; instructions: string; criteria: Record<string, string> }> };
	/** 任务编号。PMO 的会话不属于哪条任务，是 null。 */
	issue: number | null;
	/** 给界面用的标题，已经是人类的语言。 */
	title: string;
	/** 在哪个目录里干活。命令、相对路径都从这里算起。 */
	cwd: string;
	model: Model;
	/** 系统提示词就是这一份，不要加别的：宿主自己的指令会和团队的分工冲突。 */
	system: string;
	/** 第一条用户消息，一个字都不要改。 */
	brief: string;
	/** 跟在第一条用户消息后面的图片和文件，就是 say 收到的那些。 */
	attachments?: HostFile[];
	/** 这个角色能用宿主自带的哪些工具：bash、pwsh、read、write、edit、glob、grep、skill、web_search、web_fetch、list_mcp_resources、list_mcp_resource_templates、read_mcp_resource。宿主没有的跳过，没列出的一个都不能给。 */
	baseTools: string[];
	/** 程序自己的工具。 */
	tools: Tool[];
	/**
	 * 每次用自带工具之前先问一声。返回文字就是不许，把它当作工具结果告诉模型，会话接着走。
	 * 参数名按这里的约定给：命令是 command 或 script，在哪个目录跑是 workdir，动哪个文件是 file_path 或 path，模型写的程序是 code。
	 */
	guard(name: string, args: Record<string, unknown>): string | undefined;
	/**
	 * 会话中途的通知：人类又说了话，共识、守则、项目规则变了。每个工具返回之后都问一声，有内容就作为一条用户消息放进会话，模型下一步就要看到。
	 * 写法和第一条消息一样：text 一个字都不要改，后面跟着 attachments。问过就算给了，同一份不会再给第二次。
	 */
	news(): { text: string; attachments?: HostFile[] } | undefined;
	/** 回复或者上下文到了模型自己的上限时，在同一个会话里再问这一句，答案放进 result.handoff。这时不许再用工具。 */
	handoff?: string;
	/** 模型服务出错时，原地等着再试最多多少毫秒。超过了才算 down。 */
	patience: number;
	/** 叫停。模型正在想、命令正在跑，都要马上放下。 */
	signal?: AbortSignal;
	/** 会话的编号。问模型之前就要登记，做到一半断电也查得到。以后用它向 library.transcript 要经过。 */
	begun(ref: string): void;
	/** 宿主把项目里的哪几种规则文件带进了会话，比如 ['AGENTS.md']。这些文件变了，核心会通知正在做的人。 */
	loaded(names: string[]): void;
}

export interface SessionResult {
	/**
	 * done 模型说完了，或者工具说结束；steps 到了模型自己的上限，活还没做完；aborted 被叫停；
	 * down 模型服务用不了，过一阵再试；error 别的错误，算在这条任务头上。
	 */
	ended: 'done' | 'steps' | 'aborted' | 'down' | 'error';
	/** 模型最后说的一段话。 */
	text: string;
	handoff?: string;
	/** 问了几次模型。 */
	steps?: number;
	/** 模型处理的总量，命中缓存的也算在内。 */
	input?: number;
	output?: number;
	/** input 里命中缓存的部分。 */
	cached?: number;
	/** down 和 error 的原因。 */
	error?: string;
}

/** 会话经过里的一段。kind 写给模型看：opening message、said、thought、called <工具名>、result、result (error)、program…… */
export interface TranscriptStep {
	/** 什么时候，毫秒。 */
	at: number;
	kind: string;
	text: string;
	/** 打开会话时看得到，全局查找时不算。开场消息、思考、抄来的内容都标上，不然同一句话会越找越多。 */
	quiet?: boolean;
}

/** 宿主里的资料，都只读，都可以不给。所有成员共享。写得出 time（最后一次改是什么时候，毫秒）的就写：查出来的每一条都带着时间，成员靠它判断哪一条是后来的。 */
export interface Library {
	/** 接管以前的任务。原来的编号、要求、结果、讨论和最后更新的时间，只供查阅，不重新派发。 */
	earlier?(): { number: number; title: string; state: 'done' | 'open' | 'cancelled'; text: string; time?: number | null }[];
	/** 按编号要一次会话的经过，从头到尾。 */
	transcript?(ref: string): Promise<TranscriptStep[]>;
	/** 技能和 MCP。id 写成 “skill 名字” 或 “MCP 名字”，about 是一句说明，load 打开时才调。 */
	pages?(): Promise<{ id: string; about: string; time?: number | Date | null; load(): Promise<string> }[]>;
	/** 人类发来的文件在本机的哪里。 */
	path?(file: HostFile): string | undefined;
	/** 人类在界面上写的长期指令。instruction 和 preference 每次会话都带上，progress 和 reference 只供查找。 */
	standing?(): { id: string; category: 'instruction' | 'preference' | 'progress' | 'reference'; body: string; time?: number | Date | null }[];
}

/** 第一次接管一个已经在用的项目时，以前的情况。 */
export interface History {
	/** 以前的对话，旧的在前。setup 标出 tell 时 about.setup 为 true 的那些。pending 表示已经明确交给新团队、仍须排队的人类请求。replay 表示运行中已在宿主落账，重启时按 ref 核对是否漏收。 */
	rows?: { who: 'human' | 'team'; text: string; files?: HostFile[]; at: number; setup?: boolean; options?: string[]; ref?: string; pending?: boolean; replay?: boolean; direct?: boolean }[];
	/** 创建项目时写的目标。 */
	goal?: string;
	/** 以前验收过的成果存放在哪个本地分支。 */
	branch?: string;
	/** 以前用过的最大编号，包括已经删除的任务。 */
	lastNumber?: number;
	/** 只知道标题的旧宿主使用。有 library.earlier 时优先使用完整记录。 */
	leftovers?: string[];
	/** 项目本来就停着。 */
	stopped?: boolean;
}

export interface About {
	/** proposal 提案，question 提问，reply 回复，stalled 做不下去，down 模型服务断了……setup 是程序当场的回答，没有存进任务库。 */
	kind: string;
	/** 第几条通知。和 view().waiting 里的 id 对得上，看得出哪一句还在等他。开工前的问题用负数，其余 setup 消息没有。 */
	id?: number;
	/** 开工之前的问答。以后作为 History 交回来时要带上这个标记。 */
	setup: boolean;
	/** 开工问答提供的选项。与 setup 标记一起存入历史，以便重启时识别当时的问题。 */
	options?: string[];
	issue?: number;
	/** 这是在回答人类的哪几句：say 时给的 ref，没给就是 view().queue 里的 id。 */
	answers?: (string | number)[];
}

export interface ProjectOptions {
	/** 项目目录。 */
	root: string;
	/** 用户级设置在 <home>/.ai-team/config.yaml。默认是用户目录。 */
	home?: string;
	/** 人类还没说过话时，用哪种语言和他说话。zh-CN 这样的写法也认。说过话以后，看他说的是哪种。 */
	language?: string;
	session(spec: SessionSpec): Promise<SessionResult>;
	roster(): Roster;
	/**
	 * 有话要告诉人类，一句交到了才给下一句。返回的 Promise 完成了才算交到；没交到，下次接着给。断电时可能重复一次，不会丢。
	 */
	tell(text: string, about: About): void | Promise<void>;
	library?: Library;
	/** 把文字换成向量的服务，由你来实现，地址和钥匙都在你那里。给了它，共享记忆里意思相近、字面不同的也找得到；不给就只按字面找。用法见记忆库的说明。 */
	vectors?: { model?: string; embed(texts: string[], options: { query: boolean; signal: AbortSignal }): Promise<ArrayLike<number>[]> };
	/** 你自己的文件和目录：程序的代码、登录凭据。成员的工具碰到就会被拦下，核心自己的不用写。只防走错，不防绕过。 */
	offLimits?: string[];
	/** 返回 true 表示现在不要开新会话（比如内存紧张、宿主正在更新）。正在做的照常做完。恢复时调一次 look。 */
	held?(): boolean;
	/** 你另外设的上限：同时最多跑几次会话。和配置文件里的 max_sessions 取小的；返回 null 就是没设。改大了调一次 look。 */
	limit?(): number | null;
	/** 有变化，该重新画界面了。可能很频繁，自己合并。 */
	changed?(): void;
	/** 只在第一次接管时调用。 */
	history?(): History;
	/** 诊断记录，一行一个对象，ev 是事件名。 */
	log?(row: { ev: string; [more: string]: unknown }): void;
	now?(): number;
}

export interface TaskView {
	/** 计划里的编号，比如 T1。 */
	id: string;
	/** 任务编号，发布以后才有。 */
	number: number | null;
	goal: string;
	deps: string[];
	kind: 'code' | 'reply';
	setup: boolean;
	title: string;
	detail: string;
	accept: string;
	checks: string[] | null;
	scope: string[] | null;
	status: 'planned' | 'open' | 'claimed' | 'in_review' | 'changes_requested' | 'merging' | 'blocked' | 'done' | 'void';
	owner: string | null;
	/** 留给谁做的。没有指定是 null。 */
	who: string | null;
	/** 正在审的人。 */
	reviewer: string | null;
	/** 最近一次审查通过，是谁审的。 */
	approved: string | null;
	/** 被 QA 打回过几次。 */
	round: number;
	/** 照现在的要求试过几次。 */
	tries: number;
	/** 最佳成果的说明。 */
	best: string | null;
	/** 卡住的原因。没有卡住是 null。 */
	stuck: string | null;
	/** 合进主分支的提交；早就解决了的，是解决它的那个提交。交答复的没有。 */
	commit: string | null;
	/** 什么时候发布、第一次有人领走、最近一次有动静、关闭。 */
	created: number | null;
	claimed: number | null;
	updated: number | null;
	closed: number | null;
	/** 留言，旧的在前。 */
	comments: TaskStep[];
}

/**
 * 任务往前走的一步，或者一句留言（step 是 null）。published 发布；claimed 领走；submitted 交上来；returned 退回去改，role 是 qa 的算打回一次；approved 审查通过；
 * merged 合进主分支；blocked 做不下去；reopened 重新做；recheck 重新送审；rewritten 要求改了；void 不做了；released 负责人不在了，放回去等人领。
 */
export interface TaskStep {
	step: 'published' | 'claimed' | 'submitted' | 'returned' | 'approved' | 'merged' | 'blocked' | 'reopened' | 'recheck' | 'rewritten' | 'void' | 'released' | null;
	/** handoff 是留给下一个人的交接笔记，system 是程序。 */
	role: 'agent' | 'qa' | 'pmo' | 'system' | 'handoff';
	member: string | null;
	/** 有的步骤没有留话，是空的。 */
	text: string;
	/** 这句话是程序写的。 */
	auto: boolean;
	round: number;
	at: number;
}

/** 一次尝试：做了什么，检查结果从什么变成什么。 */
export interface TaskAttempt {
	/** 照同一份要求的第几次。 */
	n: number;
	at: number;
	model: string | null;
	approach: string | null;
	before: string;
	after: string;
	/** 检查命令最后打印的内容。 */
	output: string;
	/** solved 做成了，better 有进步，same 没有进步，worse 变差，interrupted 断在半路。 */
	verdict: string;
	commit: string | null;
	notes: string[];
	/** 要求后来改过的，以前的尝试不再作数，是 false。 */
	current: boolean;
}

/** 开过的一次会话，和它的用量。 */
export interface SessionView {
	/** 宿主给的编号。decide 是问模型的一道选择题，没有会话可看，是 null。 */
	ref: string | null;
	member: string;
	role: 'pmo' | 'agent' | 'qa';
	kind: 'talk' | 'blocked' | 'integrate' | 'stalled' | 'code' | 'reply' | 'review' | 'decide';
	/** 为了哪条任务，计划里的编号。PMO 的会话不属于哪条任务。 */
	task: string | null;
	model: string | null;
	at: number;
	/** 用了多少毫秒。正在跑的，这一项和用量都是 0，结束了才有。 */
	ms: number;
	steps: number;
	input: number;
	output: number;
	cached: number;
	/** running 正在跑，别的和 SessionResult 的 ended 一样。 */
	outcome: string;
}

/** 一条任务从头到尾。 */
export interface TaskStory extends TaskView {
	history: TaskStep[];
	attempts: TaskAttempt[];
	/** 新的在前。 */
	sessions: SessionView[];
}

/** 给界面看的。文字都已经写成人类的语言。 */
export interface ProjectView {
	ready: boolean;
	paused: 'human' | 'goal' | null;
	goals: { id: string; text: string; state: string; at: number | null }[];
	tasks: TaskView[];
	/** 全队现在遵守的约定。 */
	agreements: { id: number; kind: string; text: string; why: string; applies: string[] | null; by: string | null; at: number }[];
	/** 正等着人类回答的提案。他说“确认提案 #编号”，就算同意这一份。 */
	proposal: { id: number; text: string; goals: { id: string; text: string }[]; at: number; acceptance?: { goal: string; expect: string; verify: string; command?: string; minPassed?: number }[] } | null;
	/** 等着人类的，旧的在前：没回答的提案和提问，做不下去、要他来定的事（stalled）。id 就是 tell 时 about 里的那个。 */
	waiting: { id: number; kind: 'proposal' | 'question' | 'stalled' | 'setup'; options?: string[]; text: string; issue: number | null; at: number; proposal?: number }[];
	/** 人类说了、PMO 还没答完的话，按处理的先后。working 正在处理，now 马上送进正在跑的会话，waiting 排着队。 */
	queue: { id: number; ref: string | null; text: string; files: HostFile[]; at: number; state: 'working' | 'now' | 'waiting' }[];
	/** 每个成员开过的会话，新的在前。 */
	sessions: { member: string; ref: string; at: number; running: boolean }[];
}

/** 一个项目，从人类把目录交给团队，到关闭。所有方法都可以随时调，核心自己排队；出错会用 tell 告诉人类，不往外抛。 */
export class Project {
	constructor(options: ProjectOptions);
	/** 看一遍能不能开工，差什么就告诉人类。修好了再调一次就行。 */
	open(): Promise<boolean>;
	/**
	 * 人类说的每句话都送进来，什么时候说都行。停、继续、同意提案由程序当场办，别的交给 PMO，一次处理一句：heard 马上开始，queued 前面还有，排着队。
	 * now：不排队，马上送进正在跑的会话，模型下一步就看到。用来改正在处理的那句话。ref：宿主自己的编号，view().queue 和 tell 的 answers 里会带着它。
	 * 工程师和 QA 看不到原话。PMO 听完写成共识，正在做的人下一步就收到。
	 */
	say(text: string, more?: { files?: HostFile[]; note?: string; now?: boolean; ref?: string; /** 定时或转述消息必须传 false，不能变成验收授权 */ direct?: boolean }): Promise<'paused' | 'confirmed' | 'resumed' | 'heard' | 'queued' | 'setup' | 'failed' | undefined>;
	/** 界面上的“立即发送”：排着队的一句（view().queue 里的 id）不等了，马上送进正在跑的会话。已经轮到了、撤回了，返回 false。 */
	sendNow(id: number): Promise<boolean>;
	/** 撤回还没轮到的一句。已经轮到了、是在同意提案，返回 false。 */
	withdraw(id: number): Promise<boolean>;
	/** 界面上的“停止”按钮，和说“停”一样：正在做的做完，不再开始新的。 */
	halt(): Promise<unknown>;
	/** 界面上的“继续”按钮。 */
	proceed(): Promise<unknown>;
	/** 放下所有在跑的会话，任务和记录还能看。 */
	rest(): Promise<unknown>;
	/** rest 以后接着做。 */
	start(): Promise<unknown>;
	/** 成员变了，或者 held 不再是 true、limit 变大了：马上看一遍有没有活可以做。 */
	look(): void;
	/** 关掉以后不能再用。要接着做，用同一个目录重新建一个。 */
	close(): Promise<void>;
	/** 开工了没有。 */
	readonly ready: boolean;
	/** human 人类叫停了；goal 目标正在修订；null 没有停。 */
	readonly paused: 'human' | 'goal' | null;
	/** 现在有几次会话在跑，最多同时跑几次。max 是配置文件里的 max_sessions，limit 是现在算数的那个。负责人不用等名额，所以 running 偶尔会多一两个。 */
	readonly load: { running: number; limit: number | null; max: number | null };
	/** 现在用哪种语言和人类说话。 */
	readonly language: string;
	view(): ProjectView;
	/** 一条任务从头到尾：走过的每一步、每次尝试、开过的会话。id 是计划里的编号，比如 T1；没有这一条是 null。 */
	task(id: string): TaskStory | null;
	/** 开过的全部会话和用量，新的在前。算用了多少，把它们加起来。 */
	sessions(): SessionView[];
}

export interface Config {
	main: string;
	quota: number;
	max_sessions: number;
	poll_seconds: number;
	lease_minutes: number;
	command_minutes: number;
	retry_minutes: number;
	roles: Record<'pmo' | 'agent' | 'qa', { models?: Model[]; prompt?: string }>;
}
/** 内置的默认设置。 */
export const DEFAULTS: Readonly<Config>;
/** 默认设置 ← 用户级 ← 项目级。写错了会抛错，说明哪一项错在哪里。 */
export function loadConfig(root: string, home?: string): Config;
