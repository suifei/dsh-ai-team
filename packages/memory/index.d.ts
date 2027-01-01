/** 一条记录里的一段 */
export interface Part {
	text: string;
	/** 全局查找用的正文。可以省掉本机路径等只供打开时看的内容。没有就用 text */
	searchText?: string;
	/** 这一段叫什么：哪一节、谁说的。会写在结果里，也找得到 */
	at?: string;
	/** 这一段从原文第几行开始。写了，结果里就有准确的行号 */
	line?: number;
	/** 这一段自己的编号，比如对话里的一句。结果里给它，不给整条记录的 */
	id?: string;
	/** 这一段是什么时候写的，毫秒。和整条的不一样才要写，比如对话里的每一句 */
	time?: number | Date | null;
	/** 打开时才看得到，找遍全部的时候不算 */
	quiet?: boolean;
	/** 只按字面找，不算向量。流水账、程序的输出用它，省得白算 */
	exact?: boolean;
	/** 是大家要照做的内容。similar 只和这些比 */
	rule?: boolean;
}

/** 一条记录：一条任务、一个决定、一篇文档、一次会话…… */
export interface MemoryRecord {
	/** 编号，填它就能打开这一条。不同来源的不要重 */
	id: string;
	title: string;
	/** 别的写法，填了也认 */
	also?: string[];
	/** 还作不作数，比如“被第 5 条取代”。会写在结果里 */
	flag?: string;
	/** 什么时候写的，后来改过就是最后一次改的时间，毫秒。会写在结果里，好判断哪一条最新。不写，就只知道是什么时候收进索引的 */
	time?: number | Date | null;
	/** 内容变了它就变。不写，要用 load 取的那部分每次找之前都会取一遍 */
	stamp?: string | number;
	/** 手头就有的内容。各段有时间的，按先后排 */
	parts?: Part[];
	/** 要现去取的内容，打开、抄进索引时才调用 */
	load?(): Part[] | Promise<Part[]>;
	/** load 的内容不放进索引，点名打开时才取 */
	quiet?: boolean;
	/** 打开时正文怎么写，标题和时间已经写在它前面了。loaded 是 load 取到的；没取到，error 是原因，它会另外写在后面。不写就是一段一段照着列 */
	view?(loaded: Part[], error: Error | null): string | Promise<string>;
}

/** 一类记录，由你来提供 */
export interface Source {
	/** 这一类叫什么。“名字 编号”也认得出来 */
	name: string;
	/** 这一类的别的叫法，比如别的语言里的 */
	alias?: string[];
	/** 有多重要。默认 1，量大又啰嗦的可以写小一点 */
	weight?: number;
	/** 现在有哪些。每次找之前都会问一遍 */
	records(): Iterable<MemoryRecord> | AsyncIterable<MemoryRecord> | Promise<Iterable<MemoryRecord>>;
	/** 只填了这一类的名字，给什么看。不写就是编号、时间和标题的清单。when(编号) 是那一份的时间，已经写好了，直接放进去；只知道什么时候收录的，会写成 known since …，不认识的编号是空的 */
	list?(when: (id: string) => string): MemoryRecord | Promise<MemoryRecord>;
}

/** 向量服务，由你来实现。地址、钥匙都在你那里，这里看不到 */
export interface Vectors {
	/** 哪个模型。换了以后，以前算的作废，重新算 */
	model?: string;
	/** 几段文字，按顺序换成一样多的向量。query：true 是要找的话，false 是要存的内容，有的模型要分开处理 */
	embed(texts: string[], options: { query: boolean; signal: AbortSignal }): Promise<ArrayLike<number>[]>;
}

export interface Options {
	/** 有哪些记录。先后有讲究：一样的内容，算在排在前面的那一类里 */
	sources: Source[];
	/** 给了它，就多一种找法：字面不一样、意思相近的也列得出来 */
	vectors?: Vectors | null;
	/** 编号和关键词都没填时给什么。默认是一份总目录 */
	index?: (() => string | Promise<string>) | null;
	/** 太长的内容存到哪里，返回一句“在哪里、怎么看”。默认不存，只给开头 */
	save?: ((name: string, text: string) => string) | null;
	/** 一次最多给多少个字符。默认 30000 */
	room?: number;
	/** 你的函数最多等多少毫秒。默认 10 秒 */
	patience?: number;
	/** 现在几点，毫秒。默认 Date.now */
	now?: () => number;
	/** 出了问题，但是还能接着用。what 是 index（索引文件）、embed（向量服务）、save，或者某一类、某一条的名字 */
	trouble?: (what: string, error: Error) => void;
}

/** 是什么时候的 */
export interface Dated {
	/** 毫秒。来源写了就是它写的；没写，是第一次收进索引的时间，实际可能更早 */
	time: number;
	/** true：来源写的；false：只知道是什么时候收录的 */
	dated: boolean;
}
/** 找到的一段 */
export interface Hit extends Dated {
	/** 填它就能打开 */
	id: string;
	/** 在哪：哪一节，第几行 */
	at: string;
	/** 在原文第几行，不知道是 null */
	line: number | null;
	text: string;
	/** 一样的内容还在哪几处，各是什么时候的 */
	also: ({ id: string } & Dated)[];
}
/** 一条记录和其中找到的几段，最相关的在前。lead 是它最前面的一段。整条没写时间的，time 是各段里最新的 */
export interface Row extends Dated { id: string; title: string; flag: string | null; lead: { at: string; text: string } | null; parts: Hit[] }

export interface Found {
	/** 要找的话里点了名的 */
	named: Omit<Row, 'parts'>[];
	/** 含有这些词的，最相关的在前 */
	rows: Row[];
	/** 一共多少处、多少条，rows 装不下的也算 */
	places: number;
	records: number;
	/** rows 装不下的那些里，最新的一处。都装下了，或者都不知道是什么时候的，是 null */
	latest: ({ id: string } & Dated) | null;
	/** 意思最相近的几条。和 rows 会有重复；总有“最相近”的，不等于真有关系 */
	close: Row[];
	/** 现在读不了的：哪一类，或者哪一条。可能找得不全 */
	lost: string[];
}

/**
 * 共用的记忆：散在各处的记录，用一个入口查。
 * 这里不存原件，只有一份索引；每次找之前先看一遍各个来源，变了的才重新抄。
 */
export declare class Memory {
	/** file：索引放在哪个文件，没有就建，删了会重建；null 是放在内存里 */
	constructor(file: string | null, options: Options);
	/**
	 * 给模型用的那一个工具，返回可以直接交给它的文字。
	 * 只填 id：看一整条。只填 find：找遍全部。两样都填：只在这一条里找。都不填：有哪些记录。
	 * skip：不要这几条，比如它自己正在写的那一条
	 */
	read(asked?: { id?: string; find?: string }, options?: { skip?: string[] }): Promise<string>;
	/** 找遍全部，返回数据，给界面用。most：最多几条，默认 40 */
	search(find: string, options?: { skip?: string[]; most?: number }): Promise<Found>;
	/** 标了 rule 的内容里，哪几句可能已经说过这件事，最像的在前 */
	similar(text: string, options?: { skip?: string[] }): Promise<{ id: string; at: string; line: number | null; text: string; time: number; dated: boolean; score: number }[]>;
	/** 现在就把索引更新好，向量也算完。平时不用叫 */
	sync(): Promise<void>;
	/** 关掉。正在取的、正在算的都不等，下次打开接着来 */
	close(): Promise<void>;
}
