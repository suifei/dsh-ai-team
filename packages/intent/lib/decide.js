import { heard, posed } from './llm.js';
import { prepare, recognize } from './words.js';

/**
 * 一句话，一道选择题，选的是哪一项。
 *
 * 先照词认，当场就有答案；认不得的，给了 llm 就问模型，没给就回答不知道。从来不猜。
 * 这里只判断，不动手：选中以后办不办、要不要先问人，由你的程序定。
 *
 * 不给 llm，直接返回结果；给了 llm，返回 Promise。模型出错、超时、答得不成样子，都是不知道，不会抛错；只有题目本身写错了才会抛。
 *
 * @param {string} content 要判断的话，哪种语言都行
 * @param {object} question 题目：{ instructions, criteria, words, ignore }，写法见 README
 * @param {{ llm?: Function | null, signal?: AbortSignal }} [options] llm 是你自己写的函数：收到写好的题，去问模型，把回答带回来。这个库不联网，也不收地址和钥匙
 * @returns {{ pick: string | null, by: 'words' | 'llm' | null, more?: boolean, said?: string, probability?: number, error?: unknown }} pick 是选中的那一项，null 是不知道
 */
export function decide(content, question, { llm, signal } = {}) {
	const text = String(content ?? ''), known = recognize(text, question), answer = known ? { pick: known.pick, by: 'words', more: known.more } : { pick: null, by: null };
	if (!llm) return answer;
	if (typeof llm !== 'function') throw new TypeError('llm has to be a function that asks the model');
	if (typeof question.instructions !== 'string' || question.instructions.trim() === '') throw new TypeError('The question has no instructions, so a model cannot answer it');
	return known ? Promise.resolve(answer) : ask(text, question, llm, signal);
}

/** 问一次。你的函数不理会 signal，这里也不多等。 */
async function ask(text, question, llm, signal) {
	const names = prepare(question).options.map((option) => option.name);
	let quit;
	const cut = new Promise((_, reject) => { quit = () => reject(signal.reason); });
	try {
		signal?.throwIfAborted();
		signal?.addEventListener('abort', quit);
		const reply = heard(await Promise.race([llm({ ...posed(text, question), signal }), cut]), names);
		return { ...reply, by: reply.pick === null ? null : 'llm' };
	} catch (error) {
		return { pick: null, by: null, error };
	} finally { signal?.removeEventListener('abort', quit); }
}
