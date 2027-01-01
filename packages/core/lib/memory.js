/**
 * 共享记忆。读：全队用同一个工具，目标、共识、任务、提案、对话、会话、仓库文档、技能、MCP，需要什么取什么；有哪些记录见 records.js，怎么找归记忆库。
 * 写：只有共识，改动由任务中心把关。
 */
import { join } from 'node:path';
import { Hub } from '#hub';
import { Memory } from '#memory';
import { choice, integer, list, params, text } from './args.js';
import { reference } from './names.js';
import { listing } from './prompts.js';
import { index, sources } from './records.js';
import { clip, firstOf } from './score.js';
import { clock } from './text.js';

const { KINDS, CANCEL } = Hub, own = (run) => `session ${run}`;

/** 索引放在项目自己的目录里，删了会重建。kit.vectors：宿主给的向量服务，没有就只按字面找。 */
export const openMemory = (kit, dir, log) => new Memory(join(dir, 'memory.db'), { sources: sources(kit), vectors: kit.vectors, index: () => index(kit), save: kit.save, now: kit.now, trouble: (what, error) => log({ ev: 'core.memory.fail', what, message: error?.message ?? String(error) }) });

/** run：正在查的这次会话。“this session”指它；找遍全部的时候不算它，刚说过的话不用再告诉它一遍。 */
export function readMemory({ memory }, { id, find } = {}, run = null) {
	const mine = (said) => run !== null && reference(said)?.kind === 'current' && reference(said).rest === '';
	return memory.read(mine(id) ? { id: own(run), find } : !id && mine(find) ? { id: own(run) } : { id, find }, { skip: [own(run)] });
}

const names = (rows) => firstOf(rows, 12, { show: (row) => `#${row.id} “${row.title}”` }).join(', ');
/** 只针对哪些目标、任务，写成“任务 T3”“goal G1”的也认，留下编号。 */
const idIn = (id) => { const named = reference(id); return (named?.kind === 'task' || named?.kind === 'goal') && named.rest ? named.rest : id; };

/** 每个会话都有的工具。读的人人都有；共识由 PMO 和工程师记，QA 只审不定，不能自己立规矩自己审。 */
export function memoryTools(kit, { role, member, issue = null, run, checkReview }) {
	const { hub, memory } = kit, pmo = role === 'pmo', shown = new Set();                  // 给它看过的地方：看过还坚持，就是有理由
	const tools = [{ name: 'read_memory', description: 'Look things up in the records the whole team shares: goals, agreements, proposals, the requirements and history of tasks, the conversation between the human and the PMO, what everyone did in each session, the documents in the repository, skills and MCP servers. Leave everything empty for an index. Give only find to search all of it, only id to read one record in full, or both to search in that record only. Everything it returns says when it was last changed, so you can tell which of two statements is the later one.',
		parameters: params({ id: text('Which record, written the way you see it in the text: G1, T3, #5, agreement 2, proposal 1, session 12, conversation, chat 37, project, docs/design.md, skill <name>. “this session” is your own'), find: text('Keywords, separated by spaces') }, []), run: (args) => readMemory(kit, args, run) }];
	if (role !== 'qa') tools.push({ name: 'record_agreement', final: pmo, description: pmo ? 'Record an agreement. The whole team follows it from now on: whoever is at work is told at once, QA checks it and the human sees it. Only for things that do not change what counts as done. To change a goal, use propose.'
		: 'Record an agreement: something you decided that other tasks have to follow as well, such as a data format, an interface, naming or a shared way of doing things. At first it applies to this task only. QA reviews it together with your work, and once the task is done the whole team follows it. Do not record what only concerns this task.',
	parameters: params({ kind: choice([...KINDS, CANCEL], 'requirement: something that was added or clarified; design: architecture, interfaces, data formats; convention: how everyone does something; fact: something that has been established; cancel: the agreement named in replaces is no longer required'),
		text: text('One or two sentences that others can follow without having to ask. Longer explanations belong in a document in the repository; give the conclusion and the file path here. Leave it out for cancel'), why: text('The reason. Whoever wants to change it later looks at this first'),
		applies: list('Ids of the goals or tasks it is limited to, for example T3. Leave it out if the whole project has to follow it'), replaces: integer('Number of the agreement that it replaces or cancels'),
		...(pmo ? { said: integer('The chat line in which the human said this. For chat 37, fill in 37. Only if the human really said it: it then counts as set by the human, and only the human can change it') } : {}) }, ['kind', 'why']),
	run: async (args) => {
		const { replaces = null, said = null, text: words = '' } = args;
		const others = () => [`agreement ${replaces}`, ...hub.list('agreements', { state: 'draft' }).filter((row) => row.issue !== issue).map((row) => `agreement ${row.id}`)], place = (row) => `${row.id}\n${row.text}`;
		const found = args.kind === CANCEL ? [] : await memory.similar(words, { skip: others() }), hidden = others();                    // 找的工夫里，别的任务可能又提了一条：没审过的，这条任务还不该看到
		const near = found.filter((row) => !hidden.includes(row.id) && !shown.has(place(row))), close = listing(near.slice(0, 3).map((row) => `${row.id}${row.at === 'Text' ? '' : `, ${row.at}`} (${row.dated ? '' : 'known since '}${clock(row.time)}): ${clip(row.text, 200)}`));
		if (near.length > 0 && said === null) {
			for (const row of near) shown.add(place(row));
			return `Not recorded yet. These may already say the same thing:\n${close}\nIf they mean the same, there is no need to record it: everyone sees the goals, the agreements and AGENTS.md from the start. If it is in another document, “do it as described in <file>” is enough.\nIf yours says something different and an agreement has to change, use replaces. If a goal or AGENTS.md has to change, ${pmo ? 'the human has to say so: put that chat line in said, or ask with ask_human if they have not said it' : 'that is not for you to decide: use give_up with your reasons, and the PMO will deal with it'}.\nIf these are two different things that do not contradict each other, submit it again as it is.`;
		}
		if (checkReview) await checkReview();
		const { row, again } = hub.agreements.record({ ...args, applies: args.applies?.map(idIn), replaces, said }, { by: pmo ? 'pmo' : member, issue: pmo ? null : issue, run });
		if (again) return `This is already agreement ${row.id}. It was not recorded twice.`;
		if (!pmo) return row.state === 'void' ? `Agreement ${row.id} has been withdrawn.` : `Recorded as agreement ${row.id}. For now it applies to this task only. QA reviews it together with your work, and once the task is done the whole team follows it.`;
		const { doing, done } = hub.agreements.touched(row);
		return `${row.kind === CANCEL ? `Agreement ${row.replaces} is cancelled` : `Recorded as agreement ${row.id}`}, effective immediately. The human can already see it, so do not repeat it in your reply.${near.length > 0 ? `\nThese already say something about it:\n${close}\nWhere the new one changes what an older agreement says, cancel the old one, so that nobody has to work out which of the two counts. Where it changes a goal, use propose.` : ''}${doing.length > 0 ? `\nBeing told now, and checking against it before they hand in: ${names(doing)}.` : ''}${done.length > 0 ? `\nFinished tasks do not change by themselves: ${names(done)}. Compare them with it. If one does not follow it, add a task with save_wbs; if its goal is already done, propose it to the human.` : ''}`;
	} });
	return tools;
}
