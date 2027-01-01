/** 自己的东西放在哪、叫什么。同一个项目每次都要用一样的 */
export interface Naming {
	/** 放在项目里的哪个目录，以 “.” 开头。默认 .workbench */
	home?: string;
	/** 每份工作目录、每个分支的名字前面都带上它：<label>-<名字>，<label>/<名字>。默认 work */
	label?: string;
}

/** 能不能在这个目录里干活 */
export type Inspection = { ready: true; /** 主分支 */ main: string; branches?: string[] } | {
	ready: false;
	/**
	 * no_folder 目录不存在；no_git 没有安装 git；no_identity 没有设置 user.name、user.email，提交不了；
	 * no_repo 还不是仓库，no_commit 仓库里还没有提交：都可以用 create 建好；
	 * too_wide 是整个用户目录或者整个磁盘，不该建成仓库；not_top 在别的仓库的子目录里；unusable 有仓库，但是 git 不肯用，why 里有 git 的原话；
	 * no_main 看不出哪个是主分支，要问人；main_gone 你说的主分支没有；main_elsewhere 主分支正在另一个目录里开着
	 */
	code: 'no_folder' | 'no_git' | 'no_identity' | 'no_repo' | 'no_commit' | 'too_wide' | 'not_top' | 'unusable' | 'no_main' | 'main_gone' | 'main_elsewhere';
	/** 原因，英文的一句话 */
	why: string;
	/** no_main、main_gone、main_elsewhere 才有：有哪些分支可以选 */
	branches?: string[];
	/** not_top 才有：外面那个仓库的根目录 */
	top?: string;
	/** main_elsewhere 才有：主分支是哪个，在哪个目录里开着 */
	main?: string;
	at?: string;
};

export interface Options extends Naming {
	/** 主分支叫什么 */
	main: string;
	/** git 的锁被别的程序占着时，最多等多少毫秒。默认 10000 */
	patience?: number;
	/** 清掉了一把没有主人的锁（断电、进程被杀留下的）时叫一声。age：放了多少毫秒 */
	cleared?: (row: { lock: string; age: number }) => void;
}

/**
 * 要有人处理的一个文件。只有 marked 的文件里写着两边的内容和冲突标记，别的 git 只能先留下一边：
 * both 两边都改了又没法逐行合（图片之类），留的是自己这边的；deleted_there 主分支删了、这边改了，留的是这边的；
 * deleted_here 这边删了、主分支改了，留的是主分支的；moved 两边挪到了不同的地方，都留着
 */
export interface Conflict { file: string; kind: 'marked' | 'both' | 'deleted_there' | 'deleted_here' | 'moved' }

/** 主分支上的一个提交 */
export interface Commit { sha: string; /** 短编号 */ short: string; /** 什么时候提交的，毫秒 */ time: number; /** 说明的第一行 */ title: string }

/** 一份工作目录：在里面改文件，用这些方法提交、同步、比较、退回。由 Repo 打开 */
export interface Copy {
	/** 在哪 */
	readonly dir: string;
	/** 上一次保存时收不进提交的：repository 那个目录自己带着 .git，unreadable 没有权限读。其余的都存下来了 */
	readonly left: { file: string; why: 'repository' | 'unreadable' }[];

	/** 现在的内容全部提交，没有改动就不提交。不写说明就是先存一下。返回现在是哪个提交 */
	commit(message?: string): Promise<string>;
	/** 把最新的主分支合进来，自己没提交的先提交。有冲突也照样提交，返回要人处理的文件；以前留下、标记还在的也算 */
	sync(): Promise<Conflict[]>;
	/** 合进一个提交，只是试试：有冲突就停在那里，返回是哪些文件；空的就是合好了 */
	merge(sha: string, message: string): Promise<Conflict[]>;
	/** 这些文件里，哪些还有冲突标记 */
	markers(files: readonly string[]): string[];
	/** 内容从主分支重新开始。以前做过的留在提交历史里 */
	restart(): Promise<void>;
	/** 回到某个提交，没提交的改动不要了 */
	reset(sha: string): Promise<void>;
	/** 这些文件退回到某个提交时的样子，那时没有的删掉 */
	restore(from: string, files: readonly string[]): Promise<void>;
	/** 在里面跑别的程序，跑完退回原来的内容，返回它动过哪些文件。忽略名单里的不动。跑到一半断电，下次打开时退回 */
	contained(work: () => Promise<unknown>): Promise<string[]>;

	/** 现在是哪个提交 */
	head(): Promise<string>;
	/** 从主分支的哪个提交分出来的 */
	base(): Promise<string>;
	/** 现在的内容是什么，一个编号：编号一样，内容就一样 */
	tree(): Promise<string>;
	/** 从某个提交到现在改了哪些文件，没提交的也算 */
	changed(from: string): Promise<string[]>;
	/** 分出来以后一共改了什么，没提交的也算 */
	diff(): Promise<string>;
}

/** 一个本地仓库，几个人同时在里面干活。同一个仓库，同一时间只能有一个程序这样用它 */
export class Repo {
	/** 能不能在这里干活。main：已经知道主分支叫什么。list：能开工时也列出所有可选分支 */
	static inspect(root: string, options?: Naming & { main?: string; list?: boolean }): Promise<Inspection>;
	/** 建仓库以前，先看首次提交会有哪些文件。不动项目里的任何东西 */
	static preview<F extends boolean = false>(root: string, options?: Naming & { fingerprints?: F }): Promise<F extends true ? Record<string, string> : string[]>;
	/** 建仓库，把现有的文件提交一次。已经有提交的，什么都不动。main：主分支叫什么，默认 main */
	static create(root: string, options?: Naming & { main?: string; expected?: Record<string, string> }): Promise<void>;

	/** root：inspect 说能用的目录 */
	constructor(root: string, options: Options);
	readonly root: string;
	readonly main: string;
	readonly home: string;
	/** 放自己东西的目录，完整路径。你也可以在里面放自己的文件：别动 wt；放在 tmp 里的，cleanup 时会清掉 */
	readonly dir: string;
	/** 同 options.patience，随时可以改 */
	patience: number | undefined;

	/** 开始用之前调一次：收拾上次断在中途留下的 */
	cleanup(): Promise<void>;
	/** 把放自己东西的目录写进 .gitignore，提交到主分支。已经写了就什么都不做，返回 null。before：主分支前进之前，先拿到新提交的编号 */
	ignore(before?: (sha: string) => void): Promise<string | null>;

	/** 打开一份工作目录，没有就从主分支建一份；上次没做完的，内容都还在。名字：文字、数字、“_”、“-”、“.” */
	open(name: string | number): Promise<Copy>;
	/** 收走。keep：没提交的先提交，分支留着；不写就连分支一起删。返回目录删干净了没有：别的用户建的文件删不掉 */
	close(name: string | number, options?: { keep?: boolean }): Promise<boolean>;
	/** 现在有哪几份 */
	copies(): string[];
	/** 它在哪个目录 */
	path(name: string | number): string;
	/** 把一个提交挂上名字，留着以后找。跟着这份工作目录一起收走 */
	keep(name: string | number, title: string, sha: string): Promise<void>;
	/** 在一个全新的、用完就扔的目录里做事，里面只有那个提交的文件；ref 是 null 就是主分支。返回 work 的结果 */
	temp<Result>(ref: string | null, work: (copy: Copy) => Result | Promise<Result>): Promise<Result>;

	/** 主分支从 from 前进到 to，一步到位。它已经不在 from 上了，就什么都不做，返回 false */
	advance(from: string, to: string): Promise<boolean>;
	/** 人类自己的目录跟上主分支：没动过的文件更新，动过的一律不碰，返回保持原样的文件。没做完的下次接着做 */
	catchUp(): Promise<string[]>;
	/** 人类的目录里没提交的文件，和各自的指纹：内容变了指纹才变 */
	dirty(): Promise<Record<string, string>>;
	/** 人类的目录里开着哪个分支，不一定是主分支。没有开着分支是 null */
	here(): Promise<string | null>;
	/**
	 * 把人类目录里没提交的，按现在的样子提交到主分支。先给他看 dirty()，他同意了再用。忽略名单里的不算。
	 * 他开着别的分支、合并做到一半的时候会报错，什么都不动。sha：新的提交，没有什么要提交的是 null；left：收不进来的，和 Copy.left 一样
	 */
	take(message: string, expected?: { from: string; files: Record<string, string> }): Promise<{ sha: string | null; left: { file: string; why: 'repository' | 'unreadable' }[] }>;

	/** 现在是哪个提交。不写就是主分支 */
	head(ref?: string): Promise<string>;
	/** 主分支上有没有这个提交 */
	contains(sha: string): Promise<boolean>;
	/** 从主分支的哪个提交分出去的 */
	base(sha: string): Promise<string>;
	/** 从主分支分出去以后，改了哪些文件 */
	touched(sha: string): Promise<string[]>;
	/** 两个提交差在哪。stat：只要每个文件改了几行 */
	diff(from: string, to: string, options?: { stat?: boolean }): Promise<string>;
	/** 主分支上最近的提交，新的在前。from：只要它以后的；most：最多几个，默认 20；merges：一次合并只算一步 */
	log(options?: { from?: string | null; most?: number; merges?: boolean }): Promise<Commit[]>;

	/** 有哪些文件，各自的内容编号：编号一样，内容就一样。不写 ref 就是主分支 */
	files(ref?: string): Promise<Map<string, string>>;
	/** 这些文件的内容，顺序和问的一样，没有的是 null。不写 ref 就是主分支 */
	read(files: readonly string[], ref?: string): Promise<(string | null)[]>;
	/** 这些文件最后一次改动是什么时候，毫秒，顺序和问的一样。在分支上改的，合并进来的那一刻才算；删掉也算改动；从来没有过的是 null */
	dates(files: readonly string[], ref?: string): Promise<(number | null)[]>;
}
