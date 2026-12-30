/**
 * 共享记忆。读：全队用同一个工具，目标、共识、任务、提案、对话、会话、仓库文档、技能、MCP，需要什么取什么。写：只有共识，改动由任务库把关。
 *
 * 每样东西是一“页”：编号、标题、一段一段的内容。按编号看是整页，按关键词找是逐段找，用的是同一份，所以找得到就一定打得开。
 * 编号写成英文（agreement 2），别的语言的叫法（共识 2）也认，见 words.js。
 * 这里不另存内容：会话原文在宿主里，文档在主分支上，任务库只登记编号，要看时再去取。
 * 边界是这个项目：会话只认任务库登记过的。宿主自带的会话搜索会搜到人类的全部项目，不能交给成员。
 */
import { join } from 'node:path';
import { CANCEL, KINDS, Refused, ruleOf } from './hub.js';
import { params } from './loop.js';
import { count } from './messages.js';
import { agreedLine, authorText, boardRows, listing, PLAN, planOf, runLine, speaker, taskParts, when, whole } from './prompts.js';
import { clip } from './score.js';
import { plain, reference, sentences, tokens } from './words.js';

const ROOM = 30_000;                                                    // 一次给这么多字，更长的存成文件，写明路径
const tidy = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const short = (text, room = 80) => { const line = tidy(text); return line.length > room ? `${line.slice(0, room)}…` : line; };
const saved = (kit, id, text) => whole(kit.repo.save, `memory-${id.replace(/[^\p{L}\p{N}]+/gu, '-')}`, text, ROOM);

// ---------------------------------------------------------------- 每样东西怎么变成一页
/** parts：[{at, text, quiet?, id?}]。quiet：看得到，但原文在别的页，全局查找时不重复算。id：这一段单独的编号。flag：已经不作数的，查找结果里要写明。 */
const page = (id, title, parts, more = {}) => ({ id, title, parts: parts.filter((row) => row && row.text), ...more });

function goalPage(hub, { goal, state, tasks }) {
	const plan = planOf(hub, goal), agreed = hub.agreements().filter((row) => row.applies.length === 0 || row.applies.includes(goal.id));
	return page(goal.id, `Goal ${goal.id} (${state})`, [{ at: 'text', text: goal.text }, plan && { at: 'comes from', text: `proposal ${plan.id}, confirmed by the human. The options and trade-offs are in there`, quiet: true },
		{ at: 'agreements that concern it', text: agreed.length > 0 ? listing(agreed.map(agreedLine)) : '', quiet: true }, { at: 'tasks', text: listing(tasks), quiet: true }]);
}

function agreedPage(hub, row) {
	const heir = hub.heir(row.id), old = row.replaces === null ? null : hub.agreed(row.replaces), quote = row.said === null ? null : hub.one('select * from chat where id=?', row.said);
	const state = { active: 'in force', draft: `proposed in task #${row.issue}, not reviewed yet and not in force`, void: 'never came into force', replaced: heir?.kind === CANCEL ? `cancelled by agreement ${heir.id}` : `replaced by agreement ${heir?.id}` }[row.state], gone = row.state === 'void' || row.state === 'replaced';
	return page(`agreement ${row.id}`, `Agreement ${row.id} (${row.kind}, ${authorText(row)}, ${state})`, [gone && { at: 'note', text: `This one does not apply. Do not follow it.${heir && heir.kind !== CANCEL ? ` The current one is ${agreedLine(heir)}` : ''}`, quiet: true },
		{ at: 'text', text: row.kind === CANCEL ? `${ruleOf(row)}: ${old.text}` : row.text }, { at: 'reason', text: row.why }, quote && { at: 'based on', text: `chat ${quote.id}, ${when(quote.at)}, the human said: ${quote.text}`, quiet: true },
		{ at: 'applies to', text: row.applies.length > 0 ? `only ${row.applies.join(', ')}` : 'the whole project' }, { at: 'comes from', text: [when(row.at), row.issue ? `task #${row.issue}` : '', row.run ? `session ${row.run}` : ''].filter(Boolean).join(', ') },
		old && row.kind !== CANCEL && { at: 'replaces', text: `agreement ${old.id}: ${ruleOf(old)}`, quiet: true }], gone ? { flag: state } : {});
}

const taskPage = (hub, leaf) => { const issue = hub.issueOf(leaf.id); return page(issue ? `#${issue.id}` : leaf.id, `Task ${leaf.id}${issue ? ` #${issue.id}` : ''} “${issue?.title ?? leaf.title}”`, taskParts(hub, leaf, issue), leaf.state === 'void' ? { flag: 'cancelled' } : {}); };

const planPage = (row) => page(`proposal ${row.id}`, `Proposal ${row.id} (${PLAN[row.state]}, ${when(row.at)})`, [{ at: 'text', text: row.text }, { at: 'goals', text: row.goals.length > 0 ? listing(row.goals.map((goal) => `${goal.id}: ${goal.text}`)) : '' }], row.state === 'superseded' ? { flag: PLAN.superseded } : {});

/** 人类发来的文件，宿主存在本机，写明路径谁都能读。 */
const fileText = (kit, block) => { const { attachment } = block, at = kit.library.path(block); return [block.type === 'image' ? 'image' : 'file', attachment.name, at && `at ${at}`].filter(Boolean).join(' '); };
const chatPage = (kit, rows = kit.hub.conversation(), id = 'conversation', title = 'Conversation between the human and the PMO') => page(id, title, rows.map((row) => ({
	at: `${row.kind === 'proposal' ? `proposal ${row.id}` : speaker(row)}, ${when(row.at)}`, text: row.kind === 'proposal' ? `${short(row.text, 200)} (${PLAN[row.state]}; the full text is in “proposal ${row.id}”)` : [row.text, ...(row.files ?? []).map((block) => `(${fileText(kit, block)})`)].join('\n'),
	id: row.kind ? 'conversation' : `chat ${row.id}`, quiet: row.kind === 'proposal' })));

/** 会话按步给出。每步只露开头，整份原文另存成文件：一次会话有几十万字，全放出来看不完，也只有开头几步看得到。 */
async function sessionPage(kit, run) {
	let steps = [], lost = '';
	try { if (run.ref) steps = await kit.library.transcript(run.ref); } catch (error) { lost = ` It can no longer be read: ${error?.message ?? error}`; }
	const parts = steps.map((row) => ({ ...row, at: `${when(row.at)} ${row.kind}` }));
	return page(`session ${run.id}`, runLine(run), [{ at: 'last words', text: run.text }, ...parts], { missing: steps.length === 0, view() {
		const head = `# ${runLine(run)}${run.text ? `\n\n## last words\n${run.text}` : ''}`;
		if (steps.length === 0) return `${head}\n\nNo record of what happened in this session.${lost}`;
		const file = kit.repo.save(`session-${run.id}`, parts.map((row) => `## ${row.at}\n${row.text}`).join('\n\n'));
		return `${head}\n\n## What happened\nOnly the beginning of each step is shown. The full text is in ${file} — use read or grep on it, or give both id and find to search this session.\n${parts.filter((row) => !row.quiet).map((row) => `${row.at}: ${short(row.text, 200)}`).join('\n')}`;
	} });
}

/** 不属于哪条任务的项目情况：命令试跑的结果、互相影响的测试、不是系统合并的提交、人类放在主目录里的文件。 */
function projectPage({ hub, repo }) {
	const { build, test, integration } = hub.commands ?? {}, files = Object.entries(hub.get('human_files') ?? {});
	return page('project', 'Commands and state of the project', [{ at: 'status', text: boardRows(hub).system }, { at: 'project commands', text: hub.commands ? `Build: ${build}\nTest: ${test}\nIntegration test: ${integration}` : '' }, { at: 'result of the trial run', text: hub.get('commands_detail') },
		{ at: 'commands that pass alone but fail when several run at the same time', text: listing(hub.get('flaky') ?? [], '') }, { at: 'commits on the main branch that the program did not merge', text: hub.get('outside') },
		{ at: 'files the human put into the main folder without committing them', text: files.length > 0 ? listing(files.map(([file, row]) => `${join(repo.root, file)}${row.note ? `: ${row.note}` : ''}${row.use === 'ignore' ? ' (has nothing to do with the project)' : ''}`)) : '' }]);
}

/** 守则和人类在界面上写的长期记忆。常驻指令和偏好开工时已经带上，其余的要用再查。 */
const TEAM_PAGE = '.ai-team/TEAM.md', ALWAYS = 'given to you at the start, no need to read it again';
const teamPage = (kit) => page(TEAM_PAGE, 'Team rules', [{ at: 'text', text: kit.team.text }]);
const KIND = { instruction: 'standing instruction', preference: 'preference', progress: 'progress', reference: 'reference' };
const standingPages = (kit) => kit.library.standing().map((row) => page(`memory ${row.id}`, `Memory ${row.id} (${KIND[row.category] ?? row.category})`, [{ at: 'text', text: row.body }]));

/** 全部的页，按分量从高到低。会话逐批读，读完就放掉，不把几百次会话同时留在内存里。words：文档由 git 去找，只取命中的行。 */
async function* everything(kit, words, self) {
	const { hub, repo } = kit;
	for (const row of boardRows(hub).goals) yield goalPage(hub, row);
	yield teamPage(kit); yield* standingPages(kit);
	for (const row of hub.all('select * from agreements order by id desc')) yield agreedPage(hub, row);
	for (const leaf of hub.all('select * from wbs order by seq')) yield taskPage(hub, leaf);
	for (const row of hub.all('select * from proposals order by id desc')) yield planPage(row);
	yield chatPage(kit); yield projectPage(kit);
	const docs = new Map();
	for (const row of await repo.grep(words)) docs.set(row.file, [...(docs.get(row.file) ?? []), row]);
	for (const [file, rows] of docs) yield page(file, file, [{ at: `document, line ${rows.map((row) => row.line).slice(0, 5).join(', ')}${rows.length > 5 ? ' and more' : ''}`, text: rows.map((row) => row.text).join('\n') }]);
	for (const row of await kit.library.pages()) yield page(row.id, row.id, [{ at: 'description', text: row.about }]);
	const runs = hub.all('select * from runs where id is not ? order by id desc', self);                          // 自己这一次不算，刚说过的话不用再告诉它一遍
	for (let at = 0; at < runs.length; at += 8) yield* await Promise.all(runs.slice(at, at + 8).map((run) => sessionPage(kit, run)));
}

// ---------------------------------------------------------------- 看目录、按编号看、按关键词找
/** 不知道有什么时看的目录：每样一行，写明看原文要填的编号。 */
async function index(kit) {
	const { hub, repo } = kit, { system, goals } = boardRows(hub), agreed = hub.agreements(), standing = standingPages(kit), plans = hub.all('select * from proposals order by id'), docs = await repo.docs(), more = await kit.library.pages(), said = hub.conversation().length;
	const section = (name, rows, empty) => rows.length > 0 || empty ? `## ${name}\n${listing(rows, empty)}` : '';
	return [`The records the whole team shares. Give an id to read one, find to search all of them by keywords, or both to search in that one only.\n${system}`,
		section('Goals and tasks', goals.flatMap(({ goal, state, tasks }) => [`${goal.id} (${state}): ${short(goal.text)}`, ...tasks]), 'No goals yet'),
		section('Agreements', agreed.map(agreedLine), 'None yet'), section('Proposals', plans.map((row) => `proposal ${row.id} (${PLAN[row.state]}): ${short(row.text)}`)),
		section('Conversation', said > 0 ? [`conversation: what the human and the PMO said, ${count(said, 'line')}`] : []),
		section('Reference', ['project: result of the trial run, tests that get in each other’s way, files the human put into the main folder', `${TEAM_PAGE}: team rules, ${ALWAYS}`, ...(standing.length > 0 ? [`memory: ${count(standing.length, 'entry', 'entries')} written by the human; the id “memory” lists them`] : []),
			...docs.slice(0, 30).map((row) => `${row.file}${kit.ruleFiles().includes(row.file) ? `: project rules, ${ALWAYS}` : row.title ? `: ${row.title}` : ''}`), ...(docs.length > 30 ? [`documents: ${docs.length - 30} more; the id “documents” lists them all`] : []),
			...['skill', 'MCP'].flatMap((kind) => { const rows = more.filter((row) => row.id.startsWith(`${kind} `)); return rows.length > 0 ? [`${kind}: ${rows.length}; the id “${kind}” lists them`] : []; })]),
		section('Latest sessions', hub.all('select * from runs order by id desc limit 20').map(runLine)), hub.count('select count(*) n from runs') > 20 ? 'For older ones use the id “sessions”, or read a task: it lists the sessions that worked on it.' : ''].filter(Boolean).join('\n\n');
}

/** 只写了类别、没写编号的，给清单。 */
async function listOf(kit, kind) {
	const { hub, repo } = kit, more = async (name) => { const rows = (await kit.library.pages()).filter((row) => row.id.startsWith(`${name} `)); return page(name, name, [{ at: '', text: listing(rows.map((row) => `${row.id}: ${row.about}`)) }]); };
	switch (kind) {
		case 'goal': case 'task': case 'index': return page('index', 'Index', [{ at: '', text: await index(kit) }]);
		case 'agreement': {
			const gone = hub.all("select * from agreements where state='replaced' order by id"), drafts = hub.all("select * from agreements where state='draft' order by id");
			return page('agreements', 'Agreements', [{ at: 'in force', text: listing(hub.agreements().map((row) => `${agreedLine(row)}\n  Reason: ${row.why}`), 'None yet') }, { at: 'not reviewed yet, not in force', text: listing(drafts.map(agreedLine), '') }, { at: 'no longer in force; open them only for the history', text: gone.map((row) => `agreement ${row.id}`).join(', ') }]);
		}
		case 'proposal': return page('proposals', 'Proposals', hub.all('select * from proposals order by id').map((row) => ({ at: planPage(row).title, text: row.text })));
		case 'chat': return chatPage(kit);
		case 'session': return page('sessions', 'Sessions', [{ at: '', text: listing(hub.all('select * from runs order by id').map(runLine)) }]);
		case 'project': return projectPage(kit);
		case 'memory': return page('memory', 'Memory', standingPages(kit).map((one) => ({ at: one.title, text: one.parts[0].text })));
		case 'document': return page('documents', 'Documents', [{ at: '', text: listing((await repo.docs()).map((row) => `${row.file}${row.title ? `: ${row.title}` : ''}`)) }]);
		case 'rules': return teamPage(kit);
		case 'skill': return more('skill');
		case 'mcp': return more('MCP');
		default: return null;
	}
}

/** 按文字里写的编号打开一份，打不开返回 null。目标和任务的编号是 PMO 起的，先按原样对。 */
async function open(kit, id, self) {
	const { hub, repo } = kit, named = reference(id) ?? (/^mcp$/i.test(id) ? { kind: 'mcp', rest: '' } : { kind: null, rest: '' }), low = id.toLowerCase(), number = Number(/^#?\s*(\d+)$/.exec(named.rest || id)?.[1] ?? 0);
	const is = (kind) => (value) => value.toLowerCase() === low || (named.kind === kind && named.rest !== '' && plain(value) === named.rest);
	const goal = boardRows(hub).goals.find((one) => is('goal')(one.goal.id));
	if (goal) return goalPage(hub, goal);
	const issue = number > 0 && (named.kind === 'task' || named.kind === null) ? hub.issue(number) : undefined, leaf = hub.all('select * from wbs').find((one) => is('task')(one.id)) ?? (issue && hub.leaf(issue.leaf));
	if (leaf) return taskPage(hub, leaf);
	const row = (kind, table) => named.kind === kind && number > 0 ? hub.one(`select * from ${table} where id=?`, number) : undefined;
	const agreed = row('agreement', 'agreements'), plan = row('proposal', 'proposals'), said = row('chat', 'chat'), run = named.kind === 'current' && self !== null ? hub.one('select * from runs where id=?', self) : row('session', 'runs');
	if (agreed) return agreedPage(hub, agreed);
	if (plan) return planPage(plan);
	if (run) return sessionPage(kit, run);
	if (said) { const all = hub.conversation(), at = all.findIndex((one) => !one.kind && one.id === said.id); return chatPage(kit, all.slice(Math.max(0, at - 3), at + 4), `chat ${said.id}`, `Chat ${said.id} and the lines around it`); }
	const docs = (await repo.docs()).map((one) => one.file), doc = docs.find((file) => file === id) ?? docs.find((file) => file.toLowerCase() === low);
	if (!doc && named.rest === '') { const list = await listOf(kit, named.kind); if (list) return list; }
	const own = [teamPage(kit), ...standingPages(kit)].find((one) => one.id.toLowerCase() === low || (named.kind === 'memory' && plain(one.id) === `memory ${named.rest}`));
	if (own) return own;
	const extra = (await kit.library.pages()).find((one) => one.id.toLowerCase() === low || plain(one.id) === (named.kind === 'skill' ? `skill ${named.rest}` : plain(id)));
	if (extra) return page(extra.id, extra.id, [{ at: 'description', text: extra.about }, { at: 'content', text: await extra.load() }]);
	const file = doc ?? docs.find((one) => one.toLowerCase().endsWith(`/${low}`));
	return file ? page(file, `${file} (on the main branch)`, [{ at: '', text: await repo.show(file) }]) : null;
}

const render = (one) => one.view?.() ?? [`# ${one.title}`, ...one.parts.map((row) => `${row.at ? `## ${row.at}\n` : ''}${row.text}`)].join('\n\n');
const split = (find) => [...new Set(find.toLowerCase().split(/\s+/).filter(Boolean))];
/** 一页里哪些段落命中，命中几个词。段落的抬头（谁说的、什么时候）也算，不然按人名找不到。 */
const match = (rows, words) => rows.map((row) => { const text = `${row.at}\n${row.text}`.toLowerCase(); return { ...row, n: words.filter((word) => text.includes(word)).length }; }).filter((row) => row.n > 0);
/** 命中处的前后文。 */
function around(text, words, room) {
	const line = tidy(text), low = line.toLowerCase(), first = Math.min(...words.map((word) => low.indexOf(word)).filter((at) => at >= 0), Infinity), from = Number.isFinite(first) ? Math.max(0, first - Math.floor(room / 4)) : 0;
	return `${from > 0 ? '…' : ''}${line.slice(from, from + room)}${line.length > from + room ? '…' : ''}`;
}
const partly = (top, words) => top < words.length ? `Nothing contains all ${words.length} words in one place. These contain ${top} of them.\n` : '';

/** 找遍全部。几个词要出现在同一段里；没有一段全占的，给占得最多的，省得再猜一次。 */
async function search(kit, find, self) {
	const words = split(find), hits = [];
	let missing = 0, top = 0;
	for await (const one of everything(kit, words, self)) {
		if (one.missing) missing += 1;
		const rows = match(titled(one).filter((row) => !row.quiet), words);
		if (rows.length > 0) { hits.push({ ...one, parts: undefined, view: undefined, rows }); top = Math.max(top, ...rows.map((row) => row.n)); }
	}
	const best = hits.map((hit) => ({ ...hit, rows: hit.rows.filter((row) => row.n === top) })).filter((hit) => hit.rows.length > 0), total = best.reduce((sum, hit) => sum + hit.rows.length, 0);
	const note = missing > 0 ? `\n(${count(missing, 'session')} left no record of what happened; only their titles and last words were searched.)` : '';
	if (total === 0) return { total, text: `Nothing found for “${find}”. Try other words, or the same in another language. Leave everything empty to see which records there are.${note}` };
	const room = total <= 5 ? 800 : 240, shown = new Set(), lines = [], same = new Set(); let left = 0;
	for (const hit of best) {
		let n = 0, more = 0;
		for (const row of hit.rows) {
			const text = around(row.text, words, room), id = row.id ?? hit.id;
			if (shown.has(text)) same.add(id);                                  // 同一份文件、同一段目标，每次会话都会读一遍
			else if (n >= 3) more += 1;
			else if (lines.length >= 40) { left += 1; break; }
			else { n += 1; shown.add(text); lines.push(`${id} | ${[hit.flag, row.at].filter(Boolean).join(', ')}: ${text}`); }
		}
		if (more > 0) lines.push(`${hit.id} | ${more} more in this record; give both id and find to see them all`);
	}
	return { total, text: `${partly(top, words)}Found in ${count(total, 'place')}, ${count(best.length, 'record')}. Give the id to read the original:\n${listing(lines)}${same.size > 0 ? `\nThe same content is also in: ${[...same].slice(0, 20).join(', ')}${same.size > 20 ? ` and ${same.size - 20} more` : ''}` : ''}${left > 0 ? `\n${count(left, 'more record')} not listed. Add a word to narrow it down.` : ''}${note}` };
}

/** 标题里有编号、状态、是谁做的，也要找得到。 */
const titled = (one) => [{ at: 'title', text: one.title }, ...one.parts];
/** 太长的一段按行切开，不然一份文档里有十处，只看得到第一处。 */
function pieces(row) {
	if (row.text.length <= 2000) return [row];
	const rows = [''];
	for (const line of row.text.split('\n')) if (rows.at(-1).length + line.length > 1500 && rows.at(-1)) rows.push(line); else rows[rows.length - 1] += `${rows.at(-1) ? '\n' : ''}${line}`;
	return rows.map((text, at) => ({ ...row, at: `${row.at ? `${row.at}, ` : ''}part ${at + 1} of ${rows.length}`, text }));
}
/** 只在一份里找。已经点名要这一份，会话的开场消息和思考过程也找。 */
function within(one, find) {
	const words = split(find), rows = match(titled(one).flatMap(pieces), words), top = Math.max(0, ...rows.map((row) => row.n)), best = rows.filter((row) => row.n === top);
	if (best.length === 0) return `Nothing found for “${find}” in ${one.id}. Give only the id to read all of it.`;
	return `${partly(top, words)}Found in ${count(best.length, 'place')} in ${one.id}:\n\n${best.slice(0, 20).map((row) => `## ${row.at || one.title}\n${row.text.length <= 2000 ? row.text : around(row.text, words, 1500)}`).join('\n\n')}${best.length > 20 ? `\n\n${count(best.length - 20, 'more place')} not listed. Add a word to narrow it down.` : ''}`;
}

/** self：正在查的这次会话的编号，“this session”指它。 */
export async function readMemory(kit, { id, find } = {}, self = null) {
	const key = tidy(id).replace(/^[「“"'`]+|[」”"'`]+$/g, '').replaceAll('＃', '#'), words = tidy(find);
	if (!key) return saved(kit, words || 'index', words ? (await search(kit, words, self)).text : await index(kit));
	const one = await open(kit, key, self);
	if (one) return saved(kit, `${one.id}-${words}`, words ? within(one, words) : render(one));
	const near = await search(kit, key, self);                                 // 把关键词填进了 id：直接按关键词找，省得再来一次
	return saved(kit, key, `There is no record with the id “${key}”. ${near.total > 0 ? `Searching for it instead: ${near.text}` : `\n\n${await index(kit)}`}`);
}

// ---------------------------------------------------------------- 给会话的工具
const text = (description) => ({ type: 'string', description }), integer = (description) => ({ type: 'integer', description });
/** 编号写成 3、"3"、"agreement 3"、"共识 3" 都认。 */
const numberOf = (value, what) => { if (value === undefined || value === null || value === '') return null; const at = Number(/\d+/.exec(String(value))?.[0]); if (!at) throw new Refused(`${what} must be a number, for example 3`); return at; };
const names = (rows) => `${rows.slice(0, 12).map((row) => `#${row.id} “${row.title}”`).join(', ')}${rows.length > 12 ? ` and ${rows.length - 12} more` : ''}`;

// ---------------------------------------------------------------- 记共识之前：别处是不是已经写明了
/** 相邻两个词算一对。不用空格分词的文字，一个字算一个词。 */
const pairsOf = (text) => { const parts = tokens(text); return new Set(parts.slice(1).map((part, at) => `${parts[at]} ${part}`)); };
/** 较短的一段有多大比例出现在另一段里。 */
const overlap = (a, b) => [...a].filter((one) => b.has(one)).length / Math.min(a.size, b.size);
/**
 * 说的可能是同一件事的：目标、共识、守则、仓库文档。先挑出沾边的句子，再看这条共识有多大一部分已经在这些句子里。
 * 只和某一句比不行：短句几乎总能在长的一条里找到一半。门槛按真实项目里的共识定的：照抄规则的 0.37～0.79，新定的设计 0～0.17。
 * 程序只看字面，是重复、是矛盾还是两回事，由记的人判断。
 */
const NEAR = 0.3;
async function nearby(kit, text, { issue, replaces }) {
	const { hub, repo } = kit, own = pairsOf(text), hits = [];                 // 太短的一对都没有，除出来不是数，下面的比较都不成立，等于放行
	const look = (where, body) => { const pairs = pairsOf(body), both = [...pairs].filter((one) => own.has(one)); if (both.length > 2 && overlap(own, pairs) >= NEAR) hits.push({ where, body: body.trim(), both }); };
	for (const goal of hub.openGoals()) for (const one of sentences(goal.text)) look(`goal ${goal.id}`, one);
	for (const row of [...hub.agreements(), ...(issue ? hub.drafts(issue) : [])]) if (row.id !== replaces && row.kind !== CANCEL) look(`agreement ${row.id}`, row.text);
	for (const one of sentences(kit.team.text)) look(TEAM_PAGE, one);
	for (const row of await repo.grep(['.'], { regex: true })) for (const one of sentences(row.text)) look(`${row.file}, line ${row.line}`, one);
	return new Set(hits.flatMap((row) => row.both)).size / own.size >= NEAR ? hits.sort((a, b) => b.both.length - a.both.length).slice(0, 3) : [];
}

/** 每个会话都有的工具。读的人人都有；共识由 PMO 和工程师记，QA 只审不定，不能自己立规矩自己审。 */
export function memoryTools(kit, { role, member, issue = null, run }) {
	const { hub } = kit, pmo = role === 'pmo', bounced = [];                  // 退回过的，再交一次就记下，改了几个字也认得出：看过还坚持，就是有理由
	const tools = [{ name: 'read_memory', description: 'Look things up in the records the whole team shares: goals, agreements, proposals, the requirements and history of tasks, the conversation between the human and the PMO, what everyone did in each session, the documents in the repository, skills and MCP servers. Leave everything empty for an index. Give only find to search all of it, only id to read one record in full, or both to search in that record only.',
		parameters: params({ id: text('Which record, written the way you see it in the text: G1, T3, #5, agreement 2, proposal 1, session 12, conversation, chat 37, project, docs/design.md, skill <name>. “this session” is your own'), find: text('Keywords, separated by spaces') }, []), run: (args) => readMemory(kit, args, run) }];
	if (role !== 'qa') tools.push({ name: 'record_agreement', description: pmo ? 'Record an agreement. The whole team follows it from now on: whoever is at work is told at once, QA checks it and the human sees it. Only for things that do not change what counts as done. To change a goal, use propose.'
		: 'Record an agreement: something you decided that other tasks have to follow as well, such as a data format, an interface, naming or a shared way of doing things. At first it applies to this task only. QA reviews it together with your work, and once the task is done the whole team follows it. Do not record what only concerns this task.',
	parameters: params({ kind: { type: 'string', enum: [...KINDS, CANCEL], description: 'requirement: something that was added or clarified; design: architecture, interfaces, data formats; convention: how everyone does something; fact: something that has been established; cancel: the agreement named in replaces is no longer required' },
		text: text('One or two sentences that others can follow without having to ask. Longer explanations belong in a document in the repository; give the conclusion and the file path here. Leave it out for cancel'), why: text('The reason. Whoever wants to change it later looks at this first'),
		applies: { type: 'array', items: { type: 'string' }, description: 'Ids of the goals or tasks it is limited to, for example T3. Leave it out if the whole project has to follow it' }, replaces: integer('Number of the agreement that it replaces or cancels'),
		...(pmo ? { said: integer('The chat line in which the human said this. For chat 37, fill in 37. Only if the human really said it: it then counts as set by the human, and only the human can change it') } : {}) }, ['kind', 'why']),
	run: async (args) => {
		const replaces = numberOf(args.replaces, 'replaces'), said = pmo ? numberOf(args.said, 'said') : null;
		const own = pairsOf(String(args.text ?? '')), near = args.kind === CANCEL || said !== null || bounced.some((old) => overlap(old, own) >= 0.5) ? [] : await nearby(kit, String(args.text ?? ''), { issue, replaces });
		if (near.length > 0) {
			bounced.push(own);
			return `Not recorded yet. These may already say the same thing:\n${listing(near.map((row) => `${row.where}: ${clip(row.body, 200)}`))}\nIf they mean the same, there is no need to record it: everyone sees the goals, the agreements and AGENTS.md from the start. If it is in another document, “do it as described in <file>” is enough.\nIf yours says something different and an agreement has to change, use replaces. If a goal or AGENTS.md has to change, ${pmo ? 'the human has to say so: put that chat line in said, or ask with ask_human if they have not said it' : 'that is not for you to decide: use give_up with your reasons, and the PMO will deal with it'}.\nIf these are two different things that do not contradict each other, submit it again as it is.`;
		}
		const { row, again } = hub.agree({ ...args, replaces, said }, { by: pmo ? 'pmo' : member, issue: pmo ? null : issue, run });
		if (again) return `This is already agreement ${row.id}. It was not recorded twice.`;
		if (!pmo) return row.state === 'void' ? `Agreement ${row.id} has been withdrawn.` : `Recorded as agreement ${row.id}. For now it applies to this task only. QA reviews it together with your work, and once the task is done the whole team follows it.`;
		const { doing, done } = hub.touched(row);
		return `${row.kind === CANCEL ? `Agreement ${row.replaces} is cancelled` : `Recorded as agreement ${row.id}`}, effective immediately. The human can already see it, so do not repeat it in your reply.${doing.length > 0 ? `\nBeing told now, and checking against it before they hand in: ${names(doing)}.` : ''}${done.length > 0 ? `\nFinished tasks do not change by themselves: ${names(done)}. Compare them with it. If one does not follow it, add a task with save_wbs; if its goal is already done, propose it to the human.` : ''}`;
	} });
	return tools;
}
