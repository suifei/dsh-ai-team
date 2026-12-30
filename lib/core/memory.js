/**
 * 共享记忆。读：全队用同一个工具，目标、共识、任务、提案、对话、会话、仓库文档、技能、MCP，需要什么取什么。写：只有共识，改动由任务库把关。
 *
 * 每样东西是一“页”：编号、标题、一段一段的内容。按编号看是整页，按关键词找是逐段找，用的是同一份，所以找得到就一定打得开。
 * 这里不另存内容：会话原文在宿主里，文档在主分支上，任务库只登记编号，要看时再去取。
 * 边界是这个项目：会话只认任务库登记过的。宿主自带的会话搜索会搜到人类的全部项目，不能交给成员。
 */
import { join } from 'node:path';
import { CANCEL, KINDS, Refused, ruleOf } from './hub.js';
import { params } from './loop.js';
import { agreedLine, boardRows, listing, PLAN, planOf, runLine, speaker, taskParts, when, whole } from './prompts.js';
import { clip } from './score.js';

const ROOM = 30_000;                                                    // 一次给这么多字，更长的存成文件，写明路径
const tidy = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
const short = (text, room = 80) => { const line = tidy(text); return line.length > room ? `${line.slice(0, room)}…` : line; };
const saved = (kit, id, text) => whole(kit.repo.save, `memory-${id.replace(/[^\p{L}\p{N}]+/gu, '-')}`, text, ROOM);

// ---------------------------------------------------------------- 每样东西怎么变成一页
/** parts：[{at, text, quiet?, id?}]。quiet：看得到，但原文在别的页，全局查找时不重复算。id：这一段单独的编号。flag：已经不作数的，查找结果里要写明。 */
const page = (id, title, parts, more = {}) => ({ id, title, parts: parts.filter((row) => row && row.text), ...more });

function goalPage(hub, { goal, state, tasks }) {
	const plan = planOf(hub, goal), agreed = hub.consensus().filter((row) => row.applies.length === 0 || row.applies.includes(goal.id));
	return page(goal.id, `目标 ${goal.id}（${state}）`, [{ at: '原文', text: goal.text }, plan && { at: '出自', text: `提案 ${plan.id}，人类已经确认，方案和取舍写在里面`, quiet: true },
		{ at: '有关的共识', text: agreed.length > 0 ? listing(agreed.map(agreedLine)) : '', quiet: true }, { at: '任务', text: listing(tasks), quiet: true }]);
}

function agreedPage(hub, row) {
	const heir = hub.heir(row.id), old = row.replaces === null ? null : hub.agreed(row.replaces), quote = row.said === null ? null : hub.one('select * from chat where id=?', row.said);
	const state = { active: '正在执行', draft: `任务 #${row.issue} 里提的，等审查，还没生效`, void: '没有生效过，已作废', replaced: heir?.kind === CANCEL ? `已被共识 ${heir.id} 取消` : `已被共识 ${heir?.id} 取代` }[row.state], gone = row.state === 'void' || row.state === 'replaced';
	return page(`共识 ${row.id}`, `共识 ${row.id}（${row.kind}，${row.by}定的，${state}）`, [gone && { at: '注意', text: `这一条不作数，不要照它做。${heir && heir.kind !== CANCEL ? `现在是：${agreedLine(heir)}` : ''}`, quiet: true },
		{ at: '内容', text: row.kind === CANCEL ? `${ruleOf(row)}：${old.text}` : row.text }, { at: '原因', text: row.why }, quote && { at: '依据', text: `对话 ${quote.id}，${when(quote.at)}，人类说：${quote.text}`, quiet: true },
		{ at: '适用范围', text: row.applies.length > 0 ? `只针对 ${row.applies.join('、')}` : '整个项目' }, { at: '来源', text: [when(row.at), row.issue ? `任务 #${row.issue}` : '', row.run ? `会话 ${row.run}` : ''].filter(Boolean).join('，') },
		old && row.kind !== CANCEL && { at: '取代了', text: `共识 ${old.id}：${ruleOf(old)}`, quiet: true }], gone ? { flag: state } : {});
}

const taskPage = (hub, leaf) => { const issue = hub.issueOf(leaf.id); return page(issue ? `#${issue.id}` : leaf.id, `任务 ${leaf.id}${issue ? ` #${issue.id}` : ''}「${issue?.title ?? leaf.title}」`, taskParts(hub, leaf, issue), leaf.state === 'void' ? { flag: '已终止' } : {}); };

const planPage = (row) => page(`提案 ${row.id}`, `提案 ${row.id}（${PLAN[row.state]}，${when(row.at)}）`, [{ at: '方案', text: row.text }, { at: '目标', text: row.goals.length > 0 ? listing(row.goals.map((goal) => `${goal.id}：${goal.text}`)) : '' }], row.state === 'superseded' ? { flag: PLAN.superseded } : {});

/** 人类发来的文件，宿主存在本机，写明路径谁都能读。 */
const fileText = (kit, block) => { const { attachment } = block, at = kit.library.path(block); return `${block.type === 'image' ? '图片' : '文件'} ${attachment.name ?? ''}${at ? `：${at}` : ''}`; };
const chatPage = (kit, rows = kit.hub.conversation(), id = '对话', title = '人类和 PMO 的对话') => page(id, title, rows.map((row) => ({
	at: `${row.kind === 'proposal' ? `提案 ${row.id}` : speaker(row)}，${when(row.at)}`, text: row.kind === 'proposal' ? `${short(row.text, 200)}（${PLAN[row.state]}，全文见“提案 ${row.id}”）` : [row.text, ...(row.files ?? []).map((block) => `（${fileText(kit, block)}）`)].join('\n'),
	id: row.kind ? '对话' : `对话 ${row.id}`, quiet: row.kind === 'proposal' })));

/** 会话按步给出。每步只露开头，整份原文另存成文件：一次会话有几十万字，全放出来看不完，也只有开头几步看得到。 */
async function sessionPage(kit, run) {
	let steps = [], lost = '';
	try { if (run.ref) steps = await kit.library.transcript(run.ref); } catch (error) { lost = `，宿主里读不到了：${error?.message ?? error}`; }
	const parts = steps.map((row) => ({ ...row, at: `${when(row.at)} ${row.kind}` }));
	return page(`会话 ${run.id}`, runLine(run), [{ at: '最后说的', text: run.text }, ...parts], { missing: steps.length === 0, view() {
		const head = `# ${runLine(run)}${run.text ? `\n\n## 最后说的\n${run.text}` : ''}`;
		if (steps.length === 0) return `${head}\n\n这次会话没有留下经过${lost}。`;
		const file = kit.repo.save(`session-${run.id}`, parts.map((row) => `## ${row.at}\n${row.text}`).join('\n\n'));
		return `${head}\n\n## 经过\n每步只列开头，完整原文在 ${file} ，用 read 或 grep 工具看，也可以填 id 和 find 在这一次里找。\n${parts.filter((row) => !row.quiet).map((row) => `${row.at}：${short(row.text, 200)}`).join('\n')}`;
	} });
}

/** 不属于哪条任务的项目情况：命令试跑的结果、互相影响的测试、不是系统合并的提交、人类放在主目录里的文件。 */
function projectPage({ hub, repo }) {
	const { build, test, integration } = hub.commands ?? {}, files = Object.entries(hub.get('human_files') ?? {});
	return page('项目', '项目的命令和现状', [{ at: '状态', text: boardRows(hub).system }, { at: '项目命令', text: hub.commands ? `构建：${build}\n测试：${test}\n集成测试：${integration}` : '' }, { at: '命令试跑的结果', text: hub.get('commands_detail') },
		{ at: '同时跑会失败、单独跑能过的命令', text: listing(hub.get('flaky') ?? [], '') }, { at: '主分支上不是系统合并的提交', text: hub.get('outside') },
		{ at: '人类放在主目录里、没提交的文件', text: files.length > 0 ? listing(files.map(([file, row]) => `${join(repo.root, file)}${row.note ? `：${row.note}` : ''}${row.use === 'ignore' ? '（与项目无关）' : ''}`)) : '' }]);
}

/** 守则和人类在界面上写的长期记忆。常驻指令和偏好开工时已经带上，其余的要用再查。 */
const TEAM_PAGE = '.ai-team/TEAM.md', ALWAYS = '开工时已经带上，不用再读';
const teamPage = (kit) => page(TEAM_PAGE, '团队守则', [{ at: '全文', text: kit.team.text }]);
const KIND = { instruction: '常驻指令', preference: '偏好', progress: '任务进展', reference: '资料引用' };
const standingPages = (kit) => kit.library.standing().map((row) => page(`长期记忆 ${row.id}`, `长期记忆 ${row.id}（${KIND[row.category] ?? row.category}）`, [{ at: '内容', text: row.body }]));

/** 全部的页，按分量从高到低。会话逐批读，读完就放掉，不把几百次会话同时留在内存里。words：文档由 git 去找，只取命中的行。 */
async function* everything(kit, words, self) {
	const { hub, repo } = kit;
	for (const row of boardRows(hub).goals) yield goalPage(hub, row);
	yield teamPage(kit); yield* standingPages(kit);
	for (const row of hub.all('select * from consensus order by id desc')) yield agreedPage(hub, row);
	for (const leaf of hub.all('select * from wbs order by seq')) yield taskPage(hub, leaf);
	for (const row of hub.all('select * from proposals order by id desc')) yield planPage(row);
	yield chatPage(kit); yield projectPage(kit);
	const docs = new Map();
	for (const row of await repo.grep(words)) docs.set(row.file, [...(docs.get(row.file) ?? []), row]);
	for (const [file, rows] of docs) yield page(file, file, [{ at: `文档，第 ${rows.map((row) => row.line).slice(0, 5).join('、')} 行${rows.length > 5 ? '等' : ''}`, text: rows.map((row) => row.text).join('\n') }]);
	for (const row of await kit.library.pages()) yield page(row.id, row.id, [{ at: '说明', text: row.about }]);
	const runs = hub.all('select * from runs where id is not ? order by id desc', self);                          // 自己这一次不算，刚说过的话不用再告诉它一遍
	for (let at = 0; at < runs.length; at += 8) yield* await Promise.all(runs.slice(at, at + 8).map((run) => sessionPage(kit, run)));
}

// ---------------------------------------------------------------- 看目录、按编号看、按关键词找
/** 不知道有什么时看的目录：每样一行，写明看原文要填的编号。 */
async function index(kit) {
	const { hub, repo } = kit, { system, goals } = boardRows(hub), agreed = hub.consensus(), standing = standingPages(kit), plans = hub.all('select * from proposals order by id'), docs = await repo.docs(), more = await kit.library.pages(), said = hub.conversation().length;
	const section = (name, rows, empty) => rows.length > 0 || empty ? `## ${name}\n${listing(rows, empty)}` : '';
	return [`项目的共享记忆。填 id 看原文，填 find 按关键词找遍全部，两个都填就只在那一份里找。\n${system}`,
		section('目标和任务', goals.flatMap(({ goal, state, tasks }) => [`${goal.id}（${state}）：${short(goal.text)}`, ...tasks]), '还没有目标'),
		section('共识', agreed.map(agreedLine), '还没有'), section('提案', plans.map((row) => `提案 ${row.id}（${PLAN[row.state]}）：${short(row.text)}`)),
		section('对话', said > 0 ? [`对话：人类和 PMO 说过的话，${said} 条`] : []),
		section('资料', ['项目：命令试跑的结果、互相影响的测试、人类放在主目录里的文件', `${TEAM_PAGE}：团队守则，${ALWAYS}`, ...(standing.length > 0 ? [`长期记忆：人类在界面上写的，${standing.length} 条，id 填“长期记忆”看清单`] : []),
			...docs.slice(0, 30).map((row) => `${row.file}${kit.ruleFiles().includes(row.file) ? `：项目规则，${ALWAYS}` : row.title ? `：${row.title}` : ''}`), ...(docs.length > 30 ? [`文档：另有 ${docs.length - 30} 份，id 填“文档”看清单`] : []),
			...['技能', 'MCP'].flatMap((kind) => { const rows = more.filter((row) => row.id.startsWith(`${kind} `)); return rows.length > 0 ? [`${kind}：${rows.length} 个，id 填“${kind}”看清单`] : []; })]),
		section('最近的会话', hub.all('select * from runs order by id desc limit 20').map(runLine)), hub.count('select count(*) n from runs') > 20 ? '更早的 id 填“会话”看清单，或者看任务，每条任务里列着做过它的会话。' : ''].filter(Boolean).join('\n\n');
}

/** 只写了类别、没写编号的，给清单。 */
async function listOf(kit, name) {
	const { hub, repo } = kit, more = async (kind) => { const rows = (await kit.library.pages()).filter((row) => row.id.startsWith(`${kind} `)); return page(kind, kind, [{ at: '', text: listing(rows.map((row) => `${row.id}：${row.about}`), '没有') }]); };
	if (/^(目标|任务|目标和任务|目录)$/.test(name)) return page(name, name, [{ at: '', text: await index(kit) }]);
	if (name === '共识') {
		const gone = hub.all("select * from consensus where state='replaced' order by id"), drafts = hub.all("select * from consensus where state='draft' order by id");
		return page(name, '共识', [{ at: '正在执行', text: listing(hub.consensus().map((row) => `${agreedLine(row)}\n  原因：${row.why}`), '还没有') }, { at: '等审查，还没生效', text: listing(drafts.map(agreedLine), '') }, { at: '已经不作数的，要看来龙去脉再打开', text: gone.length > 0 ? gone.map((row) => `共识 ${row.id}`).join('、') : '' }]);
	}
	if (name === '提案') return page(name, name, hub.all('select * from proposals order by id').map((row) => ({ at: planPage(row).title, text: row.text })));
	if (/^(人类和 ?PMO 的)?对话$|^chat$/i.test(name)) return chatPage(kit);
	if (name === '会话') return page(name, name, [{ at: '', text: listing(hub.all('select * from runs order by id').map(runLine), '还没有') }]);
	if (/^(项目|项目命令|命令)$/.test(name)) return projectPage(kit);
	if (name === '长期记忆') return page(name, name, standingPages(kit).map((one) => ({ at: one.title, text: one.parts[0].text })));
	if (/^(文档|资料)$/.test(name)) return page(name, name, [{ at: '', text: listing((await repo.docs()).map((row) => `${row.file}${row.title ? `：${row.title}` : ''}`), '没有') }]);
	if (/^(技能|skill|skills)$/i.test(name)) return more('技能');
	return /^mcp$/i.test(name) ? more('MCP') : null;
}

/** 按文字里写的编号打开一份，打不开返回 null。目标和任务的编号是 PMO 起的，先按原样对。 */
async function open(kit, id, self) {
	const { hub, repo } = kit, name = id.replace(/^(目标|任务)\s*(?=\S)/, ''), is = (value) => value.toLowerCase() === name.toLowerCase();
	const number = (kind) => Number(new RegExp(`^(?:${kind})\\s*#?\\s*(\\d+)$`, 'i').exec(id)?.[1] ?? 0), row = (table, kind) => { const at = number(kind); return at > 0 ? hub.one(`select * from ${table} where id=?`, at) : undefined; };
	const goal = boardRows(hub).goals.find((one) => is(one.goal.id)), leaf = hub.all('select * from wbs').find((one) => is(one.id)), issue = row('issues', '任务|issue|');
	if (goal) return goalPage(hub, goal);
	if (leaf ?? issue) return taskPage(hub, leaf ?? hub.leaf(issue.leaf));
	const agreed = row('consensus', '共识|consensus'), plan = row('proposals', '提案|proposal'), said = row('chat', '对话|chat'), run = /^(本次|这次|当前)会话$/.test(id) ? hub.one('select * from runs where id=?', self) : row('runs', '会话|session');
	if (agreed) return agreedPage(hub, agreed);
	if (plan) return planPage(plan);
	if (run) return sessionPage(kit, run);
	if (said) { const all = hub.conversation(), at = all.findIndex((one) => !one.kind && one.id === said.id); return chatPage(kit, all.slice(Math.max(0, at - 3), at + 4), `对话 ${said.id}`, `对话 ${said.id} 和前后几句`); }
	const list = await listOf(kit, id);
	if (list) return list;
	const own = [teamPage(kit), ...standingPages(kit)].find((one) => one.id.toLowerCase() === id.toLowerCase());
	if (own ?? id === '团队守则') return own ?? teamPage(kit);
	const more = (await kit.library.pages()).find((one) => one.id.toLowerCase() === id.toLowerCase());
	if (more) return page(more.id, more.id, [{ at: '说明', text: more.about }, { at: '内容', text: await more.load() }]);
	const docs = (await repo.docs()).map((one) => one.file), doc = docs.find((file) => file === id) ?? docs.find((file) => file.toLowerCase().endsWith(`/${id.toLowerCase()}`) || file.toLowerCase() === id.toLowerCase());
	return doc ? page(doc, `${doc}（主分支上的内容）`, [{ at: '', text: await repo.show(doc) }]) : null;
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
	const note = missing > 0 ? `\n（有 ${missing} 次会话没有留下经过，只找了标题和最后说的话。）` : '';
	if (total === 0) return { total, text: `没有找到“${find}”。换个说法，或者中文换英文再试一次；什么都不填，可以看有哪些记录。${note}` };
	const room = total <= 5 ? 800 : 240, shown = new Set(), lines = [], same = new Set(); let left = 0;
	for (const hit of best) {
		let n = 0, more = 0;
		for (const row of hit.rows) {
			const text = around(row.text, words, room), id = row.id ?? hit.id;
			if (shown.has(text)) same.add(id);                                  // 同一份文件、同一段目标，每次会话都会读一遍
			else if (n >= 3) more += 1;
			else if (lines.length >= 40) { left += 1; break; }
			else { n += 1; shown.add(text); lines.push(`${id}｜${[hit.flag, row.at].filter(Boolean).join('，')}：${text}`); }
		}
		if (more > 0) lines.push(`${hit.id}｜这一份里另有 ${more} 处，id 和 find 都填就能看全`);
	}
	return { total, text: `${top < words.length ? `没有哪一段同时包含这 ${words.length} 个词。下面的包含其中 ${top} 个。\n` : ''}在 ${best.length} 份记录里找到 ${total} 处，填 id 看原文：\n${listing(lines)}${same.size > 0 ? `\n内容和上面一样的：${[...same].slice(0, 20).join('、')}${same.size > 20 ? ` 等 ${same.size} 份` : ''}` : ''}${left > 0 ? `\n还有 ${left} 份没有列出，多写一个词缩小范围。` : ''}${note}` };
}

/** 标题里有编号、状态、是谁做的，也要找得到。 */
const titled = (one) => [{ at: '标题', text: one.title }, ...one.parts];
/** 太长的一段按行切开，不然一份文档里有十处，只看得到第一处。 */
function pieces(row) {
	if (row.text.length <= 2000) return [row];
	const rows = [''];
	for (const line of row.text.split('\n')) if (rows.at(-1).length + line.length > 1500 && rows.at(-1)) rows.push(line); else rows[rows.length - 1] += `${rows.at(-1) ? '\n' : ''}${line}`;
	return rows.map((text, at) => ({ ...row, at: `${row.at ? `${row.at}，` : ''}第 ${at + 1} 段，共 ${rows.length} 段`, text }));
}
/** 只在一份里找。已经点名要这一份，会话的开场消息和思考过程也找。 */
function within(one, find) {
	const words = split(find), rows = match(titled(one).flatMap(pieces), words), top = Math.max(0, ...rows.map((row) => row.n)), best = rows.filter((row) => row.n === top);
	if (best.length === 0) return `在「${one.id}」里没有找到“${find}”。只填 id，可以看全文。`;
	return `${top < words.length ? `没有哪一段同时包含这 ${words.length} 个词，下面的包含其中 ${top} 个。\n` : ''}在「${one.id}」里找到 ${best.length} 处：\n\n${best.slice(0, 20).map((row) => `## ${row.at || one.title}\n${row.text.length <= 2000 ? row.text : around(row.text, words, 1500)}`).join('\n\n')}${best.length > 20 ? `\n\n还有 ${best.length - 20} 处没有列出，多写一个词缩小范围。` : ''}`;
}

/** self：正在查的这次会话的编号，“本次会话”指它。 */
export async function readMemory(kit, { id, find } = {}, self = null) {
	const key = tidy(id).replace(/^[「“"'`]+|[」”"'`]+$/g, '').replaceAll('＃', '#'), words = tidy(find);
	if (!key) return saved(kit, words || '目录', words ? (await search(kit, words, self)).text : await index(kit));
	const one = await open(kit, key, self);
	if (one) return saved(kit, `${one.id}-${words}`, words ? within(one, words) : render(one));
	const near = await search(kit, key, self);                                 // 把关键词填进了 id：直接按关键词找，省得再来一次
	return saved(kit, key, `没有编号是「${key}」的记录。${near.total > 0 ? `按关键词找：${near.text}` : `\n\n${await index(kit)}`}`);
}

// ---------------------------------------------------------------- 给会话的工具
const text = (description) => ({ type: 'string', description }), integer = (description) => ({ type: 'integer', description });
/** 编号写成 3、"3"、"共识 3" 都认。 */
const numberOf = (value, what) => { if (value === undefined || value === null || value === '') return null; const at = Number(/\d+/.exec(String(value))?.[0]); if (!at) throw new Refused(`${what}要填编号，例如 3`); return at; };
const names = (rows) => `${rows.slice(0, 12).map((row) => `#${row.id}「${row.title}」`).join('、')}${rows.length > 12 ? ` 等 ${rows.length} 条` : ''}`;

/** 每个会话都有的工具。读的人人都有；共识由 PMO 和工程师记，QA 只审不定，不能自己立规矩自己审。 */
// ---------------------------------------------------------------- 记共识之前：别处是不是已经写明了
/** 中文按字、别的按词，相邻两个算一对。 */
const pairsOf = (text) => { const parts = text.toLowerCase().match(/\p{Script=Han}|(?:(?!\p{Script=Han})[\p{L}\p{N}_])+/gu) ?? []; return new Set(parts.slice(1).map((part, at) => `${parts[at]} ${part}`)); };
/** 较短的一段有多大比例出现在另一段里。 */
const overlap = (a, b) => [...a].filter((one) => b.has(one)).length / Math.min(a.size, b.size);
const sentences = (text) => text.split(/[\n。；]/).filter((one) => one.trim());
/**
 * 说的可能是同一件事的：目标、共识、守则、仓库文档。先挑出沾边的句子，再看这条共识有多大一部分已经在这些句子里。
 * 只和某一句比不行：短句几乎总能在长的一条里找到一半。门槛按真实项目里的共识定的：照抄规则的 0.37～0.79，新定的设计 0～0.17。
 * 程序只看字面，是重复、是矛盾还是两回事，由记的人判断。
 */
const NEAR = 0.3;
async function nearby(kit, text, { issue, replaces }) {
	const { hub, repo } = kit, own = pairsOf(text), hits = [];                 // 太短的一对都没有，除出来不是数，下面的比较都不成立，等于放行
	const look = (where, body) => { const pairs = pairsOf(body), both = [...pairs].filter((one) => own.has(one)); if (both.length > 2 && overlap(own, pairs) >= NEAR) hits.push({ where, body: body.trim(), both }); };
	for (const goal of hub.openGoals()) for (const one of sentences(goal.text)) look(`目标 ${goal.id}`, one);
	for (const row of [...hub.consensus(), ...(issue ? hub.drafts(issue) : [])]) if (row.id !== replaces && row.kind !== CANCEL) look(`共识 ${row.id}`, row.text);
	for (const one of sentences(kit.team.text)) look('团队守则', one);
	for (const row of await repo.grep(['.'], { regex: true })) for (const one of sentences(row.text)) look(`${row.file} 第 ${row.line} 行`, one);
	return new Set(hits.flatMap((row) => row.both)).size / own.size >= NEAR ? hits.sort((a, b) => b.both.length - a.both.length).slice(0, 3) : [];
}

export function memoryTools(kit, { role, member, issue = null, run }) {
	const { hub } = kit, pmo = role === 'pmo', bounced = [];                  // 退回过的，再交一次就记下，改了几个字也认得出：看过还坚持，就是有理由
	const tools = [{ name: 'read_memory', description: '查全队共用的记录：目标、共识、提案、任务的要求和来龙去脉、人类和 PMO 的对话、每个人每次会话做了什么、仓库里的文档、技能、MCP。都不填，给目录；只填 find，找遍全部；只填 id，看那一份的全文；两个都填，只在那一份里找。',
		parameters: params({ id: text('看哪一份，文字里怎么写就怎么填：G1、T3、#5、共识 2、提案 1、会话 12、对话、对话 37、项目、docs/设计.md、技能 某某。“本次会话”是你自己这一次'), find: text('关键词，几个词用空格隔开') }, []), run: (args) => readMemory(kit, args, run) }];
	if (role !== 'qa') tools.push({ name: 'record_consensus', description: pmo ? '记一条共识，全队从现在起照做：正在做的人马上收到通知，QA 会逐条对照，人类也会看到。不改变“做到什么程度算完成”的才用它；改目标用 propose。'
		: '记一条共识：你定下的、别的任务也得照做的事，比如数据格式、接口、命名、共用的写法。先只在这条任务里有效，QA 和成果一起审，任务完成后对全队生效。只影响这条任务的不用记。',
	parameters: params({ kind: { type: 'string', enum: [...KINDS, CANCEL], description: '需求：补充或澄清的要求；设计：架构、接口、数据格式；约定：大家统一的写法；事实：查明的情况；取消：replaces 那一条不再要求了' },
		text: text('一两句话，写到别人不用问就能照着做。展开的说明写进仓库文档，这里写结论和文件路径。取消时不填'), why: text('原因。以后有人想改，先看它'),
		applies: { type: 'array', items: { type: 'string' }, description: '只针对哪些目标或任务，填编号，例如 T3。整个项目都要照做就不填' }, replaces: integer('取代或取消哪一条共识，填编号'),
		...(pmo ? { said: integer('人类在对话里的哪一句，填编号：对话 37 就填 37。人类亲口说过的才填，填了就算人类定的，以后只有人类能改') } : {}) }, ['kind', 'why']),
	run: async (args) => {
		const replaces = numberOf(args.replaces, 'replaces '), said = pmo ? numberOf(args.said, 'said ') : null;
		const own = pairsOf(String(args.text ?? '')), near = args.kind === CANCEL || said !== null || bounced.some((old) => overlap(old, own) >= 0.5) ? [] : await nearby(kit, String(args.text ?? ''), { issue, replaces });
		if (near.length > 0) {
			bounced.push(own);
			return `还没有记。这几处说的可能是同一件事：\n${listing(near.map((row) => `${row.where}：${clip(row.body, 200)}`))}\n意思一样，就不用记：目标、共识和 AGENTS.md 大家开工时都看得到；别的文档里的，写“照哪份文件做”就行。\n和它不一样，要改的是共识，用 replaces 取代它；要改目标或 AGENTS.md，${pmo ? '得人类说过，把是对话里的哪一句填进 said，没说过就用 ask_human 问' : '你不能定，用 give_up 写明理由，由 PMO 处理'}。\n说的是两回事，互不矛盾，原样再交一次。`;
		}
		const { row, again } = hub.agree({ ...args, replaces, said }, { by: pmo ? 'PMO' : member, issue: pmo ? null : issue, run });
		if (again) return `已经有了，是共识 ${row.id}，没有重复记。`;
		if (!pmo) return row.state === 'void' ? `共识 ${row.id} 已撤回。` : `已记为共识 ${row.id}，先只在这条任务里有效。QA 会和成果一起审，任务完成后对全队生效。`;
		const { doing, done } = hub.touched(row);
		return `${row.kind === CANCEL ? `共识 ${row.replaces} 已取消` : `已记为共识 ${row.id}`}，马上生效。人类已经看到了，回复里不用再说一遍。${doing.length > 0 ? `\n正在做的 ${names(doing)} 会马上收到通知，交付前要对照。` : ''}${done.length > 0 ? `\n已经做完的不会自动改：${names(done)}。对照一下，有不符合的就用 save_wbs 补充任务；目标已经闭环的，用 propose 提出来。` : ''}`;
	} });
	return tools;
}
