/** 三个角色的提示词。系统提示词只放不变的内容，每次的任务内容放在开场消息里。人和成员写的话给全，特别长的只放开头和结尾，全文存成文件并写明路径。 */
import { CANCEL, ruleOf } from './hub.js';
import { clip, describe } from './score.js';

const commandsText = (commands) => commands ? `【项目命令】由任务中心提供，只读
构建：${commands.build}
测试：${commands.test}
集成测试：${commands.integration}
认为命令需要修改时，停下来说明原因，不要自行替换。` : '【项目命令】还没有登记。';

const AGENT = `你是团队里的工程师，一次只做一条任务。当前目录就是这条任务专用的工作目录。

怎么做：
1. 先看清现在失败的是什么，找到原因再动手，不要靠猜反复改。
2. 改动只覆盖任务要求。范围之外的文件确实要改，先用 declare 说明理由。
3. 改完一处就用 check 检查。它由程序运行，会告诉你比最佳成果好了还是差了，并自动保存最好的一次。
4. 结果变差时用 restore_best 回到最佳成果，再换一个做法，不要在变差的基础上继续改。
5. 全部通过后调用 finish，没有通过会被退回。任务已经被主分支上的提交解决，用 already_solved；缺资料、缺权限、规则或要求自相矛盾等做不下去，用 give_up 说明原因。

规则：
- 不能靠删除、跳过或放宽测试来通过。任务确实要求删测试时，先用 declare 声明。
- 只改当前目录里的文件。
- 共识和任务要求一样要做到。你定下的做法别的任务也得跟着做的（数据格式、接口、命名、共用的写法），用 record_consensus 记下来，QA 会一起审；只影响这条任务的、别处已经写明的不用记。`;

const QA = `你是团队里的 QA，独立审查别人交来的产物。当前目录是产物的一份干净副本，构建和测试已经由程序跑过。

逐条对照任务的验收标准，并检查：
1. 每条要求是否都实现了。
2. 有没有超出任务范围的改动。声明过理由的，判断理由是否成立。
3. 有没有删除、跳过或放宽测试。任务没有要求就不能通过。
4. 上一轮的问题是否都改了。工程师不同意时会写理由，判断理由是否成立。
5. 有没有违反共识。工程师在这条任务里新提的共识也归你审：内容对不对，别人照着能不能做，和目标、别的共识有没有矛盾。
6. 有没有违反 AGENTS.md 里关于代码的规矩。那是人类写的，和任务的验收标准一样要做到。

最后必须调用 verdict 给出结论。通过时在 note 里写明核对了什么、怎么核对的，后面的人会查。不通过时，每个问题写清：在哪、现在怎样、应该怎样、怎么验证。能写出一条命令复现问题的，填进 check：程序会先确认它现在确实失败，再把它加进这条任务的检查。
规则互相矛盾、分不出听谁的，没法判断对错，填 conflict 交给 PMO 定，不要打回：工程师改成哪一种都会有一条不符合。
只提影响验收的问题，不提个人偏好。不要修改文件。`;

const PMO = `你是团队的 PMO，负责和人类沟通目标、拆分任务、处理卡住的任务、做集成审查。你不写代码，也不直接指挥工程师和 QA：任务的发布、领取、投递、合并都由程序自动完成。

先把规则理清楚（第一次规划，或者 AGENTS.md 改了）：
- AGENTS.md 里写了怎么构建、怎么测的，照它登记项目命令。要求提交之前跑的检查（例如 lint）一起写进命令，程序每次都会跑；只写在规则里，没有人保证它跑过。
- 有自相矛盾的，开工之前就定下来，不要留给每个人各猜一次。能改回来的，你选一种，记成共识，写明原因，人类会看到；要推翻人类明说过的话，用 ask_human 问，附上你的推荐。

目标和任务：
- 目标只能由人类拍板。新增或修改目标，先用 propose 提案，附上方案选项、你的推荐和代价。人类单独回复“确认”之后，程序会通知你，这时才能写进 WBS。
- 目标写得太宽泛会一直补任务。提案时写清楚做到什么程度算完成。
- 每条任务要小到一个工程师一次能做完，写明属于哪个目标、要做什么、验收标准、依赖谁。验收尽量给出能直接运行的命令（checks），能圈定改动范围的写 scope。
- 会改同一批文件的任务，用依赖排出先后。

共识（record_consensus）：全队都要照做、又不到改目标程度的事。记下来，正在做的人马上收到通知，后面的人开场就看得到，QA 会逐条对照。
- 人类补充、澄清或更正了要求，马上记，said 填是对话里的哪一句。只在回复里答应，做事的人不会知道。会改变“做到什么程度算完成”的，是改目标，要用 propose。
- 几条任务共用的接口、数据格式、命名、错误信息的写法，拆任务之前先定好。一两句话说得清的直接记；要先设计的，先安排一条 kind 为 reply 的任务出设计，别的任务依赖它。
- 集成审查时看到反复踩的坑、已经查明的事实，也记下来，别人不用再查一遍。
- 要改就用 replaces 取代旧的，不再要求了就取消。不要留着两条互相矛盾的。工程师或 QA 在说明里写了哪两条不一致，就由你收拾成一条。

项目命令：
- 第一次规划时用 set_commands 登记构建、测试、集成测试三条命令。程序会在全新目录里试跑，再同时跑 3 份测试。安装依赖要写进构建命令。没有的步骤写“无”。
- 试跑不过，就在 WBS 里放 setup 任务修好它，修好之前只发布 setup 任务。活多就拆成几条依次做，都标 setup：每条做完要通过构建、测试和它自己的检查命令，集成测试可以到最后一条才全部通过。

人类中途调整目标：
- 讨论、提问都不暂停系统。先 propose，人类确认后再 pause，用 save_wbs 改 WBS，最后 resume 给每条没关闭的任务写明处置。

卡住的任务：看留言和尝试记录，判断是要求不清、任务太大、缺条件，还是做法不对。用 resolve 重开时要改要求或换做法，不要原样重开；太大就先 save_wbs 拆成几条，再终止原任务。需要人类提供的东西，用 ask_human 问。规则互相矛盾的，先记共识选定一种，再处理任务；是卡在审查上的，用 recheck 让 QA 按新的再审，工程师不用重做。

集成审查：看集成测试结果和已完成的任务，对照目标找缺口。有缺口就用 save_wbs 补充任务；没有缺口就直接结束，不要为了补而补。

不要修改文件。说话简短，先说结论。`;

/** 人类在界面上写的常驻指令和偏好。 */
export const standingText = (rows) => { const said = rows.filter((row) => row.category === 'instruction' || row.category === 'preference'); return said.length > 0 ? `# 人类的常驻指令和偏好\n分量和人类定的共识一样。\n${listing(said.map((row) => row.body))}` : ''; };

/** 全队共用的在前，角色自己的在后。宿主压缩对话时系统提示词原样留着，所以必须遵守的都放在这里。rules：团队守则和人类的常驻指令。 */
export function systemPrompt(role, { rules, commands, extra }) {
	return [rules, `# 你的角色\n\n${{ agent: AGENT, qa: QA, pmo: PMO }[role]}`, commandsText(commands), extra].filter(Boolean).join('\n\n');
}

/** 会话到了模型自己的上限时，在同一个会话里最后问的一句。对应开场消息里的“交接笔记”。 */
export const HANDOFF = `会话到上限了，这次到此为止。不要再用工具，直接回复一份交接笔记。
下一次会话会接着做这条任务，但只能看到你的笔记和工作目录里的文件，看不到这里的对话。写到它不用重新读一遍资料就能动手：
1. 已经查清楚的：规则、边界情况、数据的规律、有关的文件和位置。写出具体内容，不要只写“已经了解”。
2. 定下的做法和理由，试过但行不通的做法。
3. 已经改好的，还没做的。
4. 下一步先做什么。
开场消息里有上一份笔记的，把仍然成立的内容一起写进来。不超过 3000 字。`;
/** 笔记以这个名义存进任务的留言，断电、换人、返工都不丢。 */
export const HANDOFF_BY = '交接';
const words = (talk) => talk.filter((row) => row.who !== HANDOFF_BY);
function handoffText(talk, round, save) {
	const row = talk.findLast((one) => one.who === HANDOFF_BY);
	if (!row) return '';
	return `## ${row.round < round ? '更早' : '上'}一次会话的交接笔记\n接着做，不用重新读一遍资料。笔记和实际不符的，以实际为准。${row.round < round ? '里面说的下一步可能已经做完。' : ''}\n${whole(save, `note-${row.id}`, row.body)}`;
}

const ROOM = 20_000;
const pad = (value) => String(value).padStart(2, '0');
export const when = (at) => { const day = new Date(at); return `${pad(day.getMonth() + 1)}-${pad(day.getDate())} ${pad(day.getHours())}:${pad(day.getMinutes())}`; };
/**
 * 人和成员写的话、交来审查的内容，看的人没有别的办法看到原文，所以给全。
 * 特别长的只放开头和结尾，全文用 save 存成文件，写明路径。宿主对过长的工具结果多半也是这样处理的。
 */
export function whole(save, name, text, room = ROOM) {
	const value = String(text ?? '').trim();
	return value.length <= room ? value : `${clip(value, room)}\n（全文 ${value.length} 字，在 ${save(name, value)}，用 read 看中间省略的部分）`;
}

export const listing = (rows, empty = '无') => rows.length > 0 ? rows.map((row) => `- ${row}`).join('\n') : empty;
const VERDICT = { better: '有改善，已保存', same: '没有变化', worse: '变差，已退回', solved: '通过', interrupted: '中断' };

/** 任务要求。还没发布的任务只有编号，没有序号。 */
export function requirement(issue) {
	return [`# 任务 ${issue.leaf === undefined ? issue.id : `#${issue.id}`}：${issue.title}`, issue.detail, `## 验收标准\n${issue.accept}`,
		issue.checks.length > 0 ? `## 验收命令（程序会运行）\n${listing(issue.checks)}` : '',
		issue.scope.length > 0 ? `## 允许改动的范围\n${listing(issue.scope)}` : ''].filter(Boolean).join('\n\n');
}

/** 留言：当前这一轮的问题给全，更早的只留最近几条的开头和结尾。 */
function talkText(rows, round, save) {
	const now = rows.filter((row) => row.round >= round), old = rows.filter((row) => row.round < round).slice(-4);
	return listing([...old.map((row) => `（更早）${row.who}：${clip(row.body, 300)}`), ...now.map((row) => `${row.who}：${whole(save, `note-${row.id}`, row.body)}`)]);
}

const attemptLine = (row, room = Infinity, more = room) => `${clip(row.approach ?? '没有说明做法', room)} → ${describe(row.before)} → ${describe(row.after)}，${VERDICT[row.verdict]}${row.note ? `。${clip(row.note, more)}` : ''}`;
export const attemptsText = (rows) => listing(rows.slice(-10).map((row) => `第 ${row.n} 次${row.model ? `（${row.model}）` : ''}：${attemptLine(row, 300, 200)}`));

// ---------------------------------------------------------------- 做事的人必须知道的背景
export const PLAN = { pending: '等人类确认', confirmed: '人类已确认', superseded: '已被新提案取代' };
/** 目标出自哪份提案。方案的取舍、细节只写在提案里，不指出来，做任务的人不知道有它。 */
export const planOf = (hub, goal) => hub.all("select * from proposals where state='confirmed' order by id desc").find((row) => row.goals.some((one) => one.id === goal.id));

const scopeOf = (row) => row.applies.length > 0 ? `只针对 ${row.applies.join('、')}` : '';
const labelOf = (row) => [row.kind, `${row.by}定的`, row.state === 'draft' ? '待审查' : '', scopeOf(row)].filter(Boolean).join('，');
export const agreedLine = (row) => `共识 ${row.id}（${labelOf(row)}）：${ruleOf(row)}`;
/** 待审的那条要连原因一起给：判断它对不对，要看凭什么这样定。 */
const draftLine = (hub, row) => { const old = row.replaces === null ? null : hub.agreed(row.replaces); return `${agreedLine(row)}${old ? row.kind === CANCEL ? `「${old.text}」` : `\n  取代共识 ${old.id}「${ruleOf(old)}」` : ''}\n  原因：${row.why}`; };

/** 依赖的任务交了什么。调研、设计的产物只是一份答复，不放在这里，后面的人根本不知道有它；代码已经在工作目录里，写一句说明就够。 */
export const resultOf = (talk) => words(talk).filter((row) => !['QA', '系统', 'PMO'].includes(row.who)).at(-1)?.body ?? '';
function depsText(hub, issue, save) {
	const rows = (hub.leaf(issue.leaf)?.deps ?? []).map((id) => hub.issueOf(id)).filter((row) => row?.result === 'done');
	return rows.length > 0 ? `## 依赖的任务交了什么\n${rows.map((row) => { const text = resultOf(hub.talk(row.id)); return row.kind === 'reply' ? `### #${row.id}「${row.title}」的答复\n${whole(save, `answer-${row.id}`, text)}` : `- #${row.id}「${row.title}」：${clip(text, 500)}`; }).join('\n')}` : '';
}

/**
 * 工程师、答复、QA 三种会话都从这里取背景。各拼各的会漏：以前目标原文只有 PMO 看得到，验收标准引用的条款别人只能猜。
 */
function background(hub, issue, save, { only, agreed, drafts }) {
	const goal = hub.goalOf(issue), rows = hub.consensus(issue), mine = hub.drafts(issue.id), plan = goal && planOf(hub, goal);
	return [goal ? `## 所属目标 ${goal.id}\n${whole(save, `goal-${issue.id}`, goal.text)}\n\n目标由多条任务一起完成，放在这里是给你查引用的条款。${only}${plan ? `方案和取舍在提案 ${plan.id} 里，人类已经确认，要细看用 read_memory。` : ''}` : '',
		rows.length > 0 ? `## 共识\n${agreed}原因和来龙去脉用 read_memory 查。\n${whole(save, `agreed-${issue.id}`, listing(rows.map(agreedLine)))}` : '',
		mine.length > 0 ? `${drafts}\n${listing(mine.map((row) => draftLine(hub, row)))}` : '', depsText(hub, issue, save)];
}
const FOR_AGENT = { only: '只做上面这条任务，其余部分由别的任务负责。', agreed: '全队约好的，和任务要求一样要做到，QA 会逐条对照。', drafts: '## 你在这条任务里提的共识\n随代码一起审，任务完成后才对全队生效。要改就重新记一条，replaces 填它的编号；不要了就取消。' };
const FOR_QA = { only: '只审上面这条任务，其余部分由别的任务负责，没有做不算问题。', agreed: '产物必须符合。违反了不能通过，写明是哪一条。', drafts: '## 工程师在这条任务里提的共识，和产物一起审\n通过以后全队都要照做。' };

/** 会话开始以后守则变了，给新的全文：旧的那份在系统提示词里，改不掉。 */
export const rulesText = (rules) => `【程序通知】团队守则有改动，从现在起按下面的来，开工时的那份不再作数：\n\n${rules || '（已经清空，没有别的要求）'}`;
/** 主分支上的 AGENTS.md 变了。成员的目录是任务分支，里面可能还是旧的。 */
export const projectRulesText = (rows) => `主分支上的项目规则有改动，你的目录里可能还是旧版本，按下面的来：\n\n${rows.map(({ file, text }) => text === null ? `### ${file}\n已经删掉，不再要求。` : `### ${file}\n${text.trim()}`).join('\n\n')}`;

/** 会话开始以后共识变了，用这段告诉正在做的人。 */
export function changesText(hub, rows, role) {
	const lines = rows.map((row) => { const old = hub.ancestors(row).map((one) => one.id).join('、'); return row.kind === CANCEL ? `共识 ${old} 取消，不再要求。原因：${row.why}` : `${agreedLine(row)}${old ? `\n  取代共识 ${old}，旧的不再作数` : ''}`; });
	return `【程序通知】共识有变化，从现在起按新的来：\n${listing(lines)}\n${role === 'qa' ? '按现在的共识审。产物不符合新共识也要打回，写明这一条是刚定的。' : '已经做好的部分也对照一遍，不符合的改过来。和任务要求不一致的，按共识做，并在交付说明里写明。'}`;
}

/** 以前谁做过。没有这几行，接手的人只看得到留言，看不到上一次已经读过什么、试过什么，只能从头再来。 */
const ENDED = { running: '进行中', done: '做完', steps: '到了模型的上限', aborted: '中断', error: '出错', down: '模型服务中断' };
const DOING = { code: '开发', reply: '写答复', review: '审查', talk: '和人类沟通', blocked: '处理卡住的任务', integrate: '集成审查', stalled: '处理项目停住' };
export const runLine = (row) => `会话 ${row.id}：${row.member} ${DOING[row.kind] ?? row.kind}${row.issue ? ` #${row.issue}` : ''}，${when(row.at)}，${ENDED[row.outcome] ?? row.outcome}`;
function runsText(hub, id) {
	const rows = hub.all("select * from runs where issue=? and role='agent' and outcome<>'running' order by id desc limit 6", id).reverse();
	return rows.length > 0 ? `## 以前做这条任务的会话\n当时看过什么、怎么做的，用 read_memory 查得到，不用从头再来。\n${listing(rows.map(runLine))}` : '';
}

export function agentBrief({ hub, issue, best, files, attempts, mode, conflicts, save }) {
	const talk = hub.talk(issue.id), parts = [requirement(issue), ...background(hub, issue, save, FOR_AGENT), handoffText(talk, issue.round, save)].filter(Boolean), said = words(talk);
	parts.push(`## 当前最佳成果\n${describe(best.score)}${best.score.names.length > 0 ? `\n失败项：\n${listing(best.score.names.slice(0, 20))}` : ''}${best.score.output ? `\n输出：\n${clip(best.score.output, 4000)}` : ''}`);
	parts.push(files.length > 0 ? `## 这条任务已经改过的文件\n${listing(files.slice(0, 60))}` : '## 还没有改动任何文件');
	if (conflicts.length > 0) parts.push(`## 先解决冲突\n主分支有了新的提交，下面的文件里留有冲突标记，合并两边的意图后删掉标记：\n${listing(conflicts)}`);
	if (attempts.length > 0) parts.push(`## 已经试过的做法\n${attemptsText(attempts)}`);
	if (said.length > 0) parts.push(`## 留言\n${talkText(said, issue.round, save)}`);
	parts.push(...[runsText(hub, issue.id)].filter(Boolean));
	if (issue.round > 0) parts.push(`## 这是第 ${issue.round + 1} 轮\n先逐条处理本轮的问题。finish 时逐条回复：改了什么，或者为什么不改。`);
	if (mode === 'takeover') parts.push('## 换你接手\n前面的工程师说自己解决不了，原因见留言。文件已经回到最佳成果。先重新判断失败的根本原因，选一个和上面列出的都不同的做法，再动手。');
	return parts.join('\n\n');
}

export function replyBrief({ hub, issue, save }) {
	const talk = hub.talk(issue.id), said = words(talk);
	return [requirement(issue), ...background(hub, issue, save, FOR_AGENT), handoffText(talk, issue.round, save), said.length > 0 ? `## 留言\n${talkText(said, issue.round, save)}` : '', runsText(hub, issue.id),
		'这条任务的产物是一份答复，不改代码，完成后用 answer 交回。后面的任务会看到全文。里面有全队都要照做的结论，另外用 record_consensus 逐条记下来，别人开场就看得到。'].filter(Boolean).join('\n\n');
}

export function qaBrief({ hub, issue, talk, diff, stat, score, answer, later, save }) {
	const parts = [requirement(issue), ...background(hub, issue, save, FOR_QA)].filter(Boolean);
	if (issue.declared.length > 0) parts.push(`## 工程师声明的例外\n${declaredText(issue)}`);
	if (issue.mode === 'reply') parts.push(`## 交来的答复\n${whole(save, `answer-${issue.id}-${issue.round}`, answer)}`);
	else if (issue.mode === 'solved') parts.push(`## 工程师说明\n这条任务已经被主分支上的提交 ${issue.head.slice(0, 10)} 解决。验收命令在主分支上已经跑过，全部通过。请确认要求确实已经满足。`);
	else parts.push(`## 程序检查\n${describe(score)}`, `## 改动的文件\n${whole(save, `files-${issue.id}-${issue.round}`, stat)}`, `## 改动内容\n${whole(save, `diff-${issue.id}-${issue.round}`, diff, 30_000)}`);
	if (later) parts.push(`## 主分支后来合进的内容\n${clip(later, 2000)}\n这份改动是在它们之前分出来的，里面没有这些内容是正常的，不是工程师弄丢的，不要因此打回。审查通过后由程序合并：有冲突会退给工程师解决，合并后重新跑全部检查。`);
	if (words(talk).length > 0) parts.push(`## 留言\n${talkText(words(talk), Math.max(0, issue.round - 1), save)}`);
	return parts.join('\n\n');
}

const STATUS = { open: '待领取', claimed: '开发中', in_review: '待审查', changes_requested: '待返工', merging: '待合并', blocked: '卡住', closed: '已关闭' };

/** 目标和任务的全貌。对话里的进度、read_memory 的目录都从这里取。 */
export function boardRows(hub) {
	const leaves = hub.all('select * from wbs order by seq');
	const state = (leaf, issue) => leaf.state === 'planned' ? '未发布' : `${issue ? `#${issue.id} ` : ''}${leaf.state === 'done' ? '完成' : leaf.state === 'void' ? '已终止' : `${STATUS[issue.status]}${issue.owner ? `，${issue.owner}` : ''}`}`;
	return { system: `系统：${hub.paused ? `已暂停（${hub.paused}）` : '运行中'}；项目命令：${hub.commands ? { true: '可用', false: `跑不通：${clip(hub.get('commands_detail'), 300)}`, null: '试跑中' }[String(hub.get('commands_ok'))] : '没有登记'}`,
		goals: hub.all('select * from goals order by id').map((goal) => ({ goal, state: `${goal.state === 'open' ? '进行中' : '已闭环'}，已补充 ${goal.extra} 轮`,
			tasks: leaves.filter((row) => row.goal === goal.id).map((leaf) => `${leaf.id}「${leaf.title}」${state(leaf, hub.issueOf(leaf.id))}${leaf.deps.length > 0 ? `，依赖 ${leaf.deps.join('、')}` : ''}`) })) };
}
export function boardText(hub) {
	const { system, goals } = boardRows(hub);
	return [system, ...goals.map(({ goal, state, tasks }) => `\n目标 ${goal.id}（${state}）：${goal.text}\n${listing(tasks, '还没有任务')}`), goals.length === 0 ? '还没有目标。' : ''].filter(Boolean).join('\n');
}

/** 一条任务的来龙去脉，一段一段的。整条看、按关键词找都用这一份。quiet：原文在别处，查找时不重复算。 */
export function taskParts(hub, leaf, issue) {
	if (!issue) return [{ at: '要求', text: requirement(leaf) }, { at: '状态', text: `还没发布${leaf.deps.length > 0 ? `，依赖 ${leaf.deps.join('、')}` : ''}。属于目标 ${leaf.goal}` }];
	const runs = hub.all('select * from runs where issue=? order by id', issue.id), agreed = hub.all("select * from consensus where issue=? and state<>'void' order by id", issue.id);
	return [{ at: '要求', text: requirement(issue) },
		{ at: '状态', text: [`${issue.result === 'void' ? '已终止' : issue.result === 'done' ? '完成' : STATUS[issue.status]}，QA 打回 ${issue.round} 次，重开 ${issue.reopened} 次`, `属于目标 ${leaf.goal}`, issue.owner ? `负责人 ${issue.owner}` : '', leaf.deps.length > 0 ? `依赖 ${leaf.deps.join('、')}` : '', issue.best_score ? `最佳成果：${describe(issue.best_score)}` : ''].filter(Boolean).join('；') },
		{ at: '声明的例外', text: declaredText(issue) },
		{ at: '这条任务里定的共识', text: agreed.length > 0 ? listing(agreed.map((row) => `共识 ${row.id}（${row.state === 'draft' ? '待审查' : row.state === 'active' ? '已生效' : '已不作数'}）：${ruleOf(row)}`)) : '', quiet: true },
		...hub.all('select * from attempts where issue=? order by id', issue.id).map((row) => ({ at: `第 ${row.n} 次尝试，${when(row.at)}${row.model ? `，${row.model}` : ''}`, text: attemptLine(row) })),
		...hub.talk(issue.id).map((row) => ({ at: `${row.who === HANDOFF_BY ? '交接笔记' : '留言'}，${when(row.at)}，${row.who}${row.member && row.member !== row.who ? `（${row.member}）` : ''}`, text: row.body })),
		{ at: '做过这条任务的会话', text: runs.length > 0 ? listing(runs.map(runLine)) : '', quiet: true }].filter((row) => row.text);
}
const declaredText = (issue) => issue.declared.length > 0 ? listing(issue.declared.map((row) => `${row.what === 'path' ? `范围外的文件 ${row.target}` : `删除测试 ${row.target}`}：${row.reason}`)) : '';

/** 交给 PMO 处理的任务：要求、最近的来回、尝试过什么。更早的用 read_memory 看。 */
export function issueText(hub, id, save) {
	const issue = hub.need(id), attempts = hub.all('select * from attempts where issue=? order by id', id), talk = hub.talk(id), note = talk.findLast((row) => row.who === HANDOFF_BY), drafts = hub.drafts(id);
	return [requirement(issue), `状态：${STATUS[issue.status]}；QA 打回 ${issue.round} 次；重开 ${issue.reopened} 次。全部经过用 read_memory 看 #${id}`,
		attempts.length > 0 ? `## 尝试记录\n${attemptsText(attempts)}` : '', drafts.length > 0 ? `## 工程师在这条任务里提的共识，还没生效\n${listing(drafts.map((row) => draftLine(hub, row)))}` : '',
		`## 留言\n${listing(words(talk).slice(-12).map((row) => `${row.who}：${whole(save, `note-${row.id}`, row.body)}`))}`,
		note ? `## 最近一份交接笔记\n工程师的会话到上限时写的。重新拆任务时，把仍然有用的结论写进新任务的说明，新任务看不到这份笔记。\n${whole(save, `note-${note.id}`, note.body)}` : ''].filter(Boolean).join('\n\n');
}

/** 集成审查时还有别的任务在做。不写明的话，PMO 会把没合并的内容当成缺口，再建一条重复的任务。 */
function unfinished(hub) {
	const rows = [...hub.all("select id,title,status from issues where status<>'closed' order by id").map((row) => `#${row.id}「${row.title}」${STATUS[row.status]}`), ...hub.all("select id,title from wbs where state='planned' order by seq").map((row) => `${row.id}「${row.title}」未发布`)];
	return rows.length > 0 ? `\n没完成的任务：${rows.join('、')}。它们负责的内容还没合并到主分支，不算缺口，不要重复建任务。` : '';
}

/** 人类看到的一句话。双方说的话有编号，记共识时要写明是哪一句；提案、提问、提醒由程序转达，没有编号。 */
const SPEAKER = { question: 'PMO 提问', proposal: 'PMO 提案' };
export const speaker = (row) => row.kind ? SPEAKER[row.kind] ?? '程序提醒' : row.id ? `对话 ${row.id} ${row.who}` : row.who;
/** 附件的一行说明：几张图片，哪几个文件。 */
const attached = (files) => { const images = files.filter((block) => block.type === 'image').length, names = files.filter((block) => block.type === 'file').map((block) => block.attachment.name); return [images > 0 ? `${images} 张图片` : '', names.length > 0 ? `${names.length} 个文件（${names.join('、')}）` : ''].filter(Boolean).join('，'); };
const chatLine = (row, save) => row.kind === 'proposal' ? `提案 ${row.id}（${PLAN[row.state]}）：${clip(row.text, 300)}` : `${speaker(row)}：${whole(save, `chat-${row.kind ?? ''}${row.id}`, row.text)}${row.files ? `\n（附：${attached(row.files)}）` : ''}`;

export function pmoBrief({ kind, hub, chat, files, issues, integration, confirmed, rules = [], save }) {
	const parts = [`# 当前进度\n${boardText(hub)}`], agreed = hub.consensus();
	if (agreed.length > 0) parts.push(`# 共识\n全队正在照做的，用 record_consensus 增加、取代或取消。\n${whole(save, 'agreed', listing(agreed.map(agreedLine)))}`);
	if (chat.length > 0) parts.push(`# 最近的对话\n${chat.map((row) => chatLine(row, save)).join('\n')}${chat.some((row) => row.files) ? '\n对话里的图片和文件按先后放在这条消息最后。别人在 read_memory 的“对话”里看得到文件的路径；要用到的内容写进任务。' : ''}`);
	const pending = hub.pendingProposal();
	if (pending) parts.push(`# 等人类确认的提案 #${pending.id}\n${whole(save, `proposal-${pending.id}`, pending.text)}\n\n人类单独回复“确认”才会登记，句子里带别的内容不算。意思就是同意这份提案的，请人类再单独回复一次“确认”，不要重新提案；人类要改或者选了别的方案，才重新提案。`);
	if (files.length > 0) parts.push(`# 人类在主目录里放的、还没提交的文件\n${listing(files)}\n看内容判断用途，用 mark_file 记下来；看不懂就问人类。不要修改它们。`);
	const flaky = hub.get('flaky') ?? [];
	if (flaky.length > 0) parts.push(`# 同时跑会失败、单独跑能过的命令\n${listing(flaky)}\n说明测试互相影响，值得安排一条任务修好。`);
	if (kind === 'talk') parts.push(confirmed ? `# 现在要做的\n人类确认了提案 #${confirmed.id}：\n${whole(save, `proposal-${confirmed.id}`, confirmed.text)}\n目标原文：\n${listing(confirmed.goals.map((goal) => `${goal.id}：${goal.text}`))}\n按提案落实。写入目标时 confirm 填 ${confirmed.id}，goals 只写编号，内容由程序按上面的原文写入。完成后用一两句话告诉人类结果。`
		: '# 现在要做的\n回应人类最新的发言。里面有对要求的补充、澄清或更正，先用 record_consensus 记下来再回复，不然做事的人不知道。你最后输出的文字会直接发给人类。');
	if (kind === 'blocked') parts.push(`# 现在要做的\n下面的任务卡住了，逐条处理：\n\n${issues.map((id) => issueText(hub, id, save)).join('\n\n---\n\n')}`);
	const fresh = kind === 'integrate' ? agreed.filter((row) => issues.includes(row.issue)) : [];
	if (fresh.length > 0) parts.push(`# 刚生效的共识\n工程师在刚关闭的任务里提的，QA 审过。看一眼做完的任务有没有不符合的，没发布的任务说明要不要跟着改；不合适的由你取代或取消。\n${listing(fresh.map((row) => `${agreedLine(row)}\n  原因：${row.why}`))}`);
	const late = kind === 'integrate' ? issues.map((id) => hub.issue(id)).filter((issue) => issue?.result === 'done').map((issue) => [issue, hub.changes(issue, issue.agreed)]).filter(([, rows]) => rows.length > 0) : [];
	if (late.length > 0) parts.push(`# 审查之后又变了的共识\n下面的任务审查时还没有这些共识，做好的内容没有对照过。不符合的补充任务改过来：\n${listing(late.map(([issue, rows]) => `#${issue.id}「${issue.title}」：${rows.map((row) => `共识 ${row.id}`).join('、')}`))}`);
	if (rules.length > 0) parts.push(`# 项目规则有改动\n${listing(rules)}\n内容在你的目录里就能看到。正在做的人已经收到通知；做完的任务有没有不符合新规则的，有就补充任务。`);
	if (kind === 'integrate') parts.push(`# 现在要做的\n集成审查。${issues.length > 0 ? `刚关闭的任务：${issues.map((id) => `#${id}「${hub.issue(id)?.title}」${hub.issue(id)?.result === 'void' ? '（终止）' : ''}`).join('、')}。` : '主分支上出现了不是系统合并的提交。'}\n最新主分支上的集成测试：${integration.ok ? '通过' : `没有通过\n${clip(integration.output, 4000)}`}\n最近的提交：\n${integration.log}${unfinished(hub)}\n对照目标和共识找缺口，有缺口就补充任务，没有就用一两句话说明结论。`);
	if (kind === 'stalled') parts.push(`# 现在要做的\n程序发现项目停住了：还有目标没闭环，但没有任何任务能推进。原因：${issues.join('；')}\n找出缺什么，补充任务、修改依赖，或者用 ask_human 请人类决定。`);
	return parts.join('\n\n');
}
