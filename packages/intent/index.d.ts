/** 题目里能直接用的意思，二十种语言的说法都认。每一种包括哪些话，见 README 里的表。 */
export type Meaning = '@confirm' | '@yes' | '@go' | '@no' | '@stop' | '@wait' | '@none';

/** 一道选择题。只是数据，可以写在配置里。 */
export interface Question<Option extends string = string> {
	/** 决策服务的请求里有这个字段，写不写都一样 */
	type?: 'choice';
	/** 问的是什么，在什么场合。给模型看的，不接模型可以不写 */
	instructions?: string;
	/** 有哪几个选项：{ 名字: 说明 }，或者只列名字。说明是给模型看的 */
	criteria: Readonly<Record<Option, string>> | readonly Option[];
	/**
	 * 每个选项认哪些说法：自己写的词，或者 @yes 这样的意思。没写的选项，认它的名字。
	 * 后面带 “ …” 的，还说了别的也算：'@stop …' 认得“停一下，我看看”
	 */
	words?: { readonly [Name in NoInfer<Option>]?: string | readonly string[] };
	/** 说不说都一样的词，比如正在问的那样东西的名字。也可以写 @yes 这样的意思 */
	ignore?: readonly string[];
}

export interface Answer<Option extends string = string> {
	/** 选中的那一项。null 是不知道 */
	pick: Option | null;
	/** 是谁答的：词表，还是模型。null 是没有答案 */
	by: 'words' | 'llm' | null;
	/** 词表答的才有：除了这个意思，还说了别的 */
	more?: boolean;
	/** 问过模型才有：它的原话 */
	said?: string;
	/** 决策服务给了概率才有：选中的那一项的概率 */
	probability?: number;
	/** 问模型出了错才有。这时 pick 是 null */
	error?: unknown;
}

/** 交给你的函数的题。两种写法都在里面，用得着哪种用哪种 */
export interface Ask {
	/** 给普通模型：系统提示词 */
	system: string;
	/** 给普通模型：内容、题目、选项写成的一段话 */
	prompt: string;
	/** 给决策服务 */
	state: { message: string };
	/** 给决策服务。题目的名字固定是 answer */
	questions: { answer: { type: 'choice'; instructions: string; criteria: Record<string, string> } };
	signal?: AbortSignal;
}
/** 模型的回答：一句话；或者选中的那一项；或者决策服务的整个回答 */
export type Reply = string | { pick: string | null; probability?: number } | { answers: { answer: { choice: string; probabilities?: Record<string, number> } } };

/** 你自己写的函数：拿着题去问模型，把回答带回来。地址和钥匙都在你手里，这个库不联网，也不收 */
export type Llm = (ask: Ask) => Reply | Promise<Reply>;

/**
 * 一句话，一道选择题，选的是哪一项。
 *
 * 先照词认，当场就有答案；认不得的，给了 llm 就问模型，没给就回答不知道。从来不猜。
 * 题目本身写错了会抛 TypeError；别的情况都不抛，模型出错也只是不知道。
 */
export function decide<const Option extends string>(content: string, question: Question<Option>, options?: { llm?: null; signal?: AbortSignal }): Answer<Option>;
export function decide<const Option extends string>(content: string, question: Question<Option>, options: { llm: Llm; signal?: AbortSignal }): Promise<Answer<Option>>;
export function decide<const Option extends string>(content: string, question: Question<Option>, options?: { llm?: Llm | null; signal?: AbortSignal }): Answer<Option> | Promise<Answer<Option>>;
