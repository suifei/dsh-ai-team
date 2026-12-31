/**
 * 全队共用的记录有哪些：目标、守则、共识、任务、提案、对话、项目、文档、技能、MCP、会话。怎么找、怎么打开归记忆库管，这里只写每一类有哪几份、一段一段是什么。
 * 编号写成英文（agreement 2），别的语言的叫法（共识 2）也认，见 names.js。排在前面的分量重：一样的内容算在前面那一份里。
 * 这里不另存内容：会话原文在宿主里，文档在主分支上，任务中心只登记编号，要看时再去取。
 * 边界是这个项目：会话只认任务中心登记过的。宿主自带的会话搜索会搜到人类的全部项目，不能交给成员。
 */
import { join } from 'node:path';
import { Hub } from '#hub';
import { count } from './messages.js';
import { NAMES } from './names.js';
import { sections } from './place.js';
import { agreedLine, authorText, boardRows, listing, PLAN, planOf, ruleOf, runLine, speaker, taskParts, when } from './prompts.js';
import { firstOf, short } from './score.js';

const { CANCEL } = Hub, TEAM_PAGE = '.ai-team/TEAM.md', ALWAYS = 'given to you at the start, no need to read it again';
const alias = (kind) => Object.values(NAMES).flatMap((row) => row[kind]?.split('|') ?? []);

/** quiet：原文在别的记录里，看得到，但是找的时候不重复算。rule：要照做的，记新的共识时拿来比。flag：现在不作数，每处结果里都写明。 */
const goalRecord = (hub, { goal, state, tasks }) => {
	const plan = planOf(hub, goal), agreed = hub.agreements.active().filter((row) => row.applies.length === 0 || row.applies.includes(goal.id));
	return { id: goal.id, title: `Goal ${goal.id} (${state})`, parts: [{ at: 'Text', text: goal.text, rule: goal.state === 'open' }, { at: 'Comes from', text: plan && `proposal ${plan.id}, confirmed by the human. The options and trade-offs are in there`, quiet: true },
		{ at: 'Agreements that concern it', text: listing(agreed.map(agreedLine), ''), quiet: true }, { at: 'Tasks', text: listing(tasks), quiet: true }] };
};

function agreedRecord(hub, row) {
	const heir = hub.agreements.heir(row.id), old = row.replaces === null ? null : hub.agreements.get(row.replaces), quote = row.said === null ? null : hub.list('chat', { id: row.said })[0];
	const state = { active: 'in force', draft: 'not reviewed yet and not in force', void: 'never came into force', replaced: heir?.kind === CANCEL ? `cancelled by agreement ${heir.id}` : `replaced by agreement ${heir?.id}` }[row.state], gone = row.state === 'void' || row.state === 'replaced';
	return { id: `agreement ${row.id}`, title: `Agreement ${row.id} (${row.kind}, ${authorText(row)}, ${state})`, ...(row.state === 'active' ? {} : { flag: state }), parts: [{ at: 'Note', text: gone && `This one does not apply. Do not follow it.${heir && heir.kind !== CANCEL ? ` The current one is ${agreedLine(heir)}` : ''}`, quiet: true },
		{ at: 'Text', text: row.kind === CANCEL ? `${ruleOf(row)}: ${old.text}` : row.text, rule: !gone && row.kind !== CANCEL }, { at: 'Reason', text: row.why }, { at: 'Based on', text: quote && `chat ${quote.id}, ${when(quote.at)}, the human said: ${quote.text}`, quiet: true },
		{ at: 'Applies to', text: row.applies.length > 0 ? `only ${row.applies.join(', ')}` : 'the whole project' }, { at: 'Comes from', text: [when(row.at), row.issue ? `task #${row.issue}` : '', row.run ? `session ${row.run}` : ''].filter(Boolean).join(', ') },
		{ at: 'Replaces', text: old && row.kind !== CANCEL && `agreement ${old.id}: ${ruleOf(old)}`, quiet: true }] };
}

function taskRecord(hub, leaf) {
	const issue = hub.issueOf(leaf.id), also = issue ? [leaf.id, String(issue.id), `${leaf.id} #${issue.id}`] : [];
	return { id: issue ? `#${issue.id}` : leaf.id, also, title: `Task ${leaf.id}${issue ? ` #${issue.id}` : ''} “${issue?.title ?? leaf.title}”`, parts: taskParts(hub, leaf, issue), ...(leaf.state === 'void' ? { flag: 'cancelled' } : {}) };
}

const planRecord = (row) => ({ id: `proposal ${row.id}`, title: `Proposal ${row.id} (${PLAN[row.state]}, ${when(row.at)})`, ...(row.state === 'superseded' ? { flag: PLAN.superseded } : {}), parts: [{ at: 'Text', text: row.text }, { at: 'Goals', text: listing(row.goals.map((goal) => `${goal.id}: ${goal.text}`), '') }] });

/** 人类发来的文件，宿主存在本机，写明路径谁都能读。 */
const fileText = (library, file) => { const at = library.path(file); return [file.type === 'image' ? 'image' : 'file', file.name, at && `at ${at}`].filter(Boolean).join(' '); };
const chatRecord = ({ hub, library }) => ({ id: 'conversation', title: 'Conversation between the human and the PMO', parts: hub.chat.conversation().map((row) => ({
	at: `${row.kind === 'proposal' ? `proposal ${row.id}` : speaker(row)}, ${when(row.at)}`, text: row.kind === 'proposal' ? `${short(row.text, 200)} (${PLAN[row.state]}; the full text is in “proposal ${row.id}”)` : [row.text, ...(row.files ?? []).map((file) => `(${fileText(library, file)})`)].join('\n'),
	...(row.kind ? {} : { id: `chat ${row.id}` }), quiet: row.kind === 'proposal' })) });

/** 会话按步给出。整份打开时每步只露开头，原文另存成文件：一次会话有几十万字，全放出来看不完，也只有开头几步看得到。跑完的不会再变，抄一次就够。 */
const sessionRecord = ({ library, save }, run) => ({ id: `session ${run.id}`, title: runLine(run), ...(run.outcome === 'running' ? {} : { stamp: `${run.ref} ${run.at}` }), parts: [{ at: 'Last words', text: run.text }],
	load: async () => (run.ref ? await library.transcript(run.ref) : []).map((row) => ({ at: `${when(row.at)} ${row.kind}`, text: row.text, quiet: row.quiet, exact: true })),
	view(steps, error) {
		const head = `# ${runLine(run)}${run.text ? `\n\n## Last words\n${run.text}` : ''}`; if (steps.length === 0) return error ? head : `${head}\n\nNo record of what happened in this session.`;
		return `${head}\n\n## What happened\nOnly the beginning of each step is shown. The full text is in ${save(`session-${run.id}`, steps.map((row) => `## ${row.at}\n${row.text}`).join('\n\n'))} — use read or grep on it, or give both id and find to search this session.\n${steps.filter((row) => !row.quiet).map((row) => `${row.at}: ${short(row.text, 200)}`).join('\n')}`;
	} });

/** 不属于哪条任务的项目情况：命令试跑的结果、互相影响的测试、不是系统合并的提交、人类放在主目录里的文件。 */
function projectRecord({ hub, repo }) {
	const { build, test, integration } = hub.commands ?? {}, files = Object.entries(hub.get('human_files') ?? {});
	return { id: 'project', title: 'Commands and state of the project', parts: [{ at: 'Status', text: boardRows(hub).system }, { at: 'Project commands', text: hub.commands && `Build: ${build}\nTest: ${test}\nIntegration test: ${integration}` }, { at: 'Result of the trial run', text: hub.get('commands_detail') },
		{ at: 'Commands that pass alone but fail when several run at the same time', text: listing(hub.get('flaky') ?? [], '') }, { at: 'Commits on the main branch that the program did not merge', text: hub.get('outside') },
		{ at: 'Files the human put into the main folder without committing them', text: listing(files.map(([file, row]) => `${join(repo.root, file)}${row.note ? `: ${row.note}` : ''}${row.use === 'ignore' ? ' (has nothing to do with the project)' : ''}`), '') }] };
}

/** 人类在界面上写的长期记忆。常驻指令和偏好开工时已经带上，其余的要用再查。 */
const KIND = { instruction: 'standing instruction', preference: 'preference', progress: 'progress', reference: 'reference' };
const standingRecord = (row) => ({ id: `memory ${row.id}`, title: `Memory ${row.id} (${KIND[row.category] ?? row.category})`, parts: [{ at: 'Text', text: row.body }] });
/** 一篇文档：按标题分段，写明从第几行起；里面写的都要照做。 */
const page = (id, title, text) => ({ id, title, parts: sections(text).map((row) => ({ ...row, rule: true })), view: () => `# ${title}\n\n${text.trim()}` });
const teamRecord = ({ team }) => page(TEAM_PAGE, 'Team rules', team.text), docRecord = ({ file, text }) => page(file, `${file} (on the main branch)`, text);
/** 技能和 MCP：说明找得到，正文打开时才取。 */
const moreRecord = (row) => ({ id: row.id, title: row.id, quiet: true, parts: [{ at: 'Description', text: row.about }], load: async () => [{ at: 'Content', text: await row.load() }] });

/** 全部来源，按分量从重到轻。 */
export function sources(kit) {
	const { hub } = kit, list = (id, title, parts) => ({ id, title, parts }), contents = async () => list('index', 'Index', [{ text: await index(kit) }]), more = (name) => ({ alias: alias(name.toLowerCase()), records: async () => (await kit.library.pages()).filter((row) => row.id.startsWith(`${name} `)).map(moreRecord), list: async () => list(name, name, [{ text: listing((await kit.library.pages()).filter((row) => row.id.startsWith(`${name} `)).map((row) => `${row.id}: ${row.about}`)) }]) });
	return [
		{ name: 'goal', alias: alias('goal'), records: () => boardRows(hub).goals.map((row) => goalRecord(hub, row)), list: contents },
		{ name: 'rules', alias: alias('rules'), records: () => [teamRecord(kit)] },
		{ name: 'memory', alias: alias('memory'), records: () => kit.library.standing().map(standingRecord), list: () => list('memory', 'Memory', kit.library.standing().map(standingRecord).map((one) => ({ at: one.title, text: one.parts[0].text }))) },
		{ name: 'agreement', alias: alias('agreement'), records: () => hub.list('agreements').reverse().map((row) => agreedRecord(hub, row)), list: () => list('agreements', 'Agreements', [{ at: 'In force', text: listing(hub.agreements.active().map((row) => `${agreedLine(row)}\n  Reason: ${row.why}`), 'None yet') }, { at: 'Not reviewed yet, not in force', text: listing(hub.list('agreements', { state: 'draft' }).map(agreedLine), '') },
			{ at: 'No longer in force; open them only for the history', text: hub.list('agreements', { state: 'replaced' }).map((row) => `agreement ${row.id}`).join(', ') }]) },
		{ name: 'task', alias: alias('task'), records: () => hub.list('wbs').map((leaf) => taskRecord(hub, leaf)), list: contents },
		{ name: 'proposal', alias: alias('proposal'), records: () => hub.list('proposals').reverse().map(planRecord), list: () => list('proposals', 'Proposals', hub.list('proposals').map((row) => ({ at: planRecord(row).title, text: row.text }))) },
		{ name: 'chat', alias: alias('chat'), records: () => [chatRecord(kit)] },
		{ name: 'project', alias: alias('project'), records: () => [projectRecord(kit)] },
		{ name: 'document', alias: alias('document'), records: async () => (await kit.docs.all()).map(docRecord), list: async () => list('documents', 'Documents', [{ text: listing((await kit.docs.all()).map((row) => `${row.file}${row.title ? `: ${row.title}` : ''}`)) }]) },
		{ name: 'skill', ...more('skill') }, { name: 'MCP', ...more('MCP') },
		{ name: 'session', alias: alias('session'), weight: 0.3,                          // 会话里什么都有，量又大，不压低就把别的都挤到后面去了
			records: () => hub.runs.all().map((run) => sessionRecord(kit, run)), list: () => list('sessions', 'Sessions', [{ text: listing(hub.runs.all().reverse().map(runLine)) }]) },
		{ name: 'index', alias: alias('index'), records: () => [], list: contents },
	];
}

/** 不知道有什么时看的目录：每样一行，写明看原文要填的编号。 */
export async function index(kit) {
	const { hub } = kit, { system, goals } = boardRows(hub), agreed = hub.agreements.active(), standing = kit.library.standing(), plans = hub.list('proposals'), docs = await kit.docs.all(), more = await kit.library.pages(), said = hub.chat.conversation().length, runs = hub.runs.all();
	const section = (name, rows, empty) => rows.length > 0 || empty ? `## ${name}\n${listing(rows, empty)}` : '';
	return [`The records the whole team shares. Give an id to read one, find to search all of them by keywords, or both to search in that one only.\n${system}`,
		section('Goals and tasks', goals.map(({ goal, state, tasks }) => [`${goal.id} (${state}): ${short(goal.text)}`, ...tasks].join('\n  - ')), 'No goals yet'),
		section('Agreements', agreed.map(agreedLine), 'None yet'), section('Proposals', plans.map((row) => `proposal ${row.id} (${PLAN[row.state]}): ${short(row.text)}`)),
		section('Conversation', said > 0 ? [`conversation: what the human and the PMO said, ${count(said, 'line')}`] : []),
		section('Reference', ['project: result of the trial run, tests that get in each other’s way, files the human put into the main folder', `${TEAM_PAGE}: team rules, ${ALWAYS}`, ...(standing.length > 0 ? [`memory: ${count(standing.length, 'entry', 'entries')} written by the human; the id “memory” lists them`] : []),
			...firstOf(docs, 30, { where: ' documents; the id “documents” lists them all', show: (row) => `${row.file}${kit.ruleFiles().includes(row.file) ? `: project rules, ${ALWAYS}` : row.title ? `: ${row.title}` : ''}` }),
			...['skill', 'MCP'].flatMap((kind) => { const rows = more.filter((row) => row.id.startsWith(`${kind} `)); return rows.length > 0 ? [`${kind}: ${rows.length}; the id “${kind}” lists them`] : []; })]),
		section('Latest sessions', runs.slice(0, 20).map(runLine)), runs.length > 20 ? 'For older ones use the id “sessions”, or read a task: it lists the sessions that worked on it.' : ''].filter(Boolean).join('\n\n');
}
