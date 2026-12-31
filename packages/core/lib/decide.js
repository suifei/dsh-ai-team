/**
 * 照词认不出来的话，问模型。题怎么写、答案怎么认都归意图库管；怎么问模型归宿主管：地址和密钥只有它有，核心只把写好的题交给它的 session。
 * 没有工具，一问一答。用 PMO 的模型，没有 PMO 就用别的成员的。
 * 选中以后办不办，由用它的地方定：收得回来的当场办，并告诉人类是怎么理解的；拿不准的交给 PMO；PMO 也不能替人类答应。
 */
import { decide as answer } from '#intent';

/** 人类的一句话，最多等模型这么久再接着往下走。 */
export const HOLD = 20_000;

/**
 * 几道题同时问，一道出错不连累别的。session 可以不给，那就只照词认。about 是哪句话（chat 的编号），记在日志里，以后查得到认错的是哪一句。
 * @returns {Promise<Record<string, { pick: string | null, asked: boolean, ended?: string, member?: string, model?: string }>>} 每题一份。pick 是选中的那一项，null 是不知道，用它的地方照没有这一步办。asked 是问过模型，后面跟着那一次的用量和结果
 */
export async function decide({ session, roster, cwd, log = () => {}, signal, about = null }, message, questions) {
	const { pmo, qas, agents } = roster(), who = pmo ?? qas[0] ?? agents[0];
	return Object.fromEntries(await Promise.all(Object.entries(questions).map(async ([name, question]) => {
		let row = null;
		const llm = async ({ system, prompt, state, questions: { answer: asked } }) => {
			const from = Date.now();
			row = { ended: 'error', member: who.name, model: who.models[0]?.model };
			try {
				Object.assign(row, await session({ role: 'pmo', member: who.name, kind: 'decide', issue: null, title: '', cwd, model: who.models[0], system, brief: prompt, choice: { state, questions: { [name]: asked } }, baseTools: [], tools: [],
					guard: () => 'There are no tools here.', news: () => undefined, patience: 0, signal, begun: () => {}, loaded: () => {} }));
			} finally { row.ms = Date.now() - from; }
			if (row.ended !== 'done') throw new Error(row.error ?? row.ended);
			return row.text ?? '';
		};
		const { pick, said, error } = await answer(message, question, { llm: session && who ? llm : null, signal });
		if (row === null) return [name, { pick, asked: false }];
		log({ ev: 'core.decide', about, question: name, pick, model: row.model, ended: row.ended, ms: row.ms, ...(pick === null ? { said, message: error?.message } : {}) });
		return [name, { ...row, pick, asked: true, ...(error ? { error: error.message } : {}) }];
	})));
}
