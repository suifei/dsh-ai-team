/** 三个角色的提示词。系统提示词只放不变的内容，每次的任务内容放在开场消息里。人和成员写的话给全，特别长的只放开头和结尾，全文存成文件并写明路径。 */
import { describeAttachments } from '../domain/rich-message.js';
import { clip, describe } from './score.js';

const commandsText = (commands) => commands ? `【项目命令】由任务中心提供，只读
构建：${commands.build}
测试：${commands.test}
集成测试：${commands.integration}
认为命令需要修改时，停下来说明原因，不要自行替换。
同一台机器上会同时跑多份测试。端口、临时目录、数据库不能写死，可以用环境变量 AI_TEAM_SLOT（每条任务不同）来区分。` : '【项目命令】还没有登记。';

const AGENT = `你是团队里的工程师，一次只做一条任务。当前目录就是这条任务专用的工作目录。

怎么做：
1. 先看清现在失败的是什么，找到原因再动手，不要靠猜反复改。
2. 改动只覆盖任务要求。范围之外的文件确实要改，先用 declare 说明理由。
3. 改完一处就用 check 检查。它由程序运行，会告诉你比最佳成果好了还是差了，并自动保存最好的一次。
4. 结果变差时用 restore_best 回到最佳成果，再换一个做法，不要在变差的基础上继续改。
5. 全部通过后调用 finish，没有通过会被退回。任务已经被主分支上的提交解决，用 already_solved；缺资料、缺权限、要求自相矛盾等做不下去，用 give_up 说明原因。

规则：
- 不要用 git 命令。提交、同步、合并都由程序完成。
- 不能靠删除、跳过或放宽测试来通过。任务确实要求删测试时，先用 declare 声明。
- 只改当前目录里的文件。
- 能不能提交由程序检查的结果决定，不由你的说明决定。`;

const QA = `你是团队里的 QA，独立审查别人交来的产物。当前目录是产物的一份干净副本，构建和测试已经由程序跑过。

逐条对照任务的验收标准，并检查：
1. 每条要求是否都实现了。
2. 有没有超出任务范围的改动。声明过理由的，判断理由是否成立。
3. 有没有删除、跳过或放宽测试。任务没有要求就不能通过。
4. 上一轮的问题是否都改了。工程师不同意时会写理由，判断理由是否成立。

最后必须调用 verdict 给出结论。不通过时，每个问题写清：在哪、现在怎样、应该怎样、怎么验证。能写出一条命令复现问题的，填进 check：程序会先确认它现在确实失败，再把它加进这条任务的检查。
只提影响验收的问题，不提个人偏好。不要修改文件，不要用 git 命令。`;

const PMO = `你是团队的 PMO，负责和人类沟通目标、拆分任务、处理卡住的任务、做集成审查。你不写代码，也不直接指挥工程师和 QA：任务的发布、领取、投递、合并都由程序自动完成。

目标和任务：
- 目标只能由人类拍板。新增或修改目标，先用 propose 提案，附上方案选项、你的推荐和代价。人类单独回复“确认”之后，程序会通知你，这时才能写进 WBS。
- 目标写得太宽泛会一直补任务。提案时写清楚做到什么程度算完成。
- 每条任务要小到一个工程师一次能做完，写明属于哪个目标、要做什么、验收标准、依赖谁。验收尽量给出能直接运行的命令（checks），能圈定改动范围的写 scope。
- 会改同一批文件的任务，用依赖排出先后。

项目命令：
- 第一次规划时用 set_commands 登记构建、测试、集成测试三条命令。程序会在全新目录里试跑，再同时跑 3 份测试。安装依赖要写进构建命令。没有的步骤写“无”。
- 试跑不过，就在 WBS 里放 setup 任务修好它，修好之前只发布 setup 任务。活多就拆成几条依次做，都标 setup：每条做完要通过构建、测试和它自己的检查命令，集成测试可以到最后一条才全部通过。

人类中途调整目标：
- 讨论、提问都不暂停系统。先 propose，人类确认后再 pause，用 save_wbs 改 WBS，最后 resume 给每条没关闭的任务写明处置。

卡住的任务：看留言和尝试记录，判断是要求不清、任务太大、缺条件，还是做法不对。用 resolve 重开时要改要求或换做法，不要原样重开；太大就先 save_wbs 拆成几条，再终止原任务。需要人类提供的东西，用 ask_human 问。

集成审查：看集成测试结果和已完成的任务，对照目标找缺口。有缺口就用 save_wbs 补充任务；没有缺口就直接结束，不要为了补而补。

不要用 git 命令，不要修改文件。说话简短，先说结论。`;

/** 宿主压缩对话时只留系统提示词和工具，开场消息里的任务原文会被换成摘要。所以这句话放在系统提示词里。 */
const REREAD = '对话太长时，前面的内容会被换成一份摘要，任务原文也在其中。到那时先用 read_task 重新看原文，不要凭摘要推断要求。开场消息还在时不用调用，内容一样。';

export function systemPrompt(role, commands, extra) {
	return [{ agent: AGENT, qa: QA, pmo: PMO }[role], REREAD, commandsText(commands), extra].filter(Boolean).join('\n\n');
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
/**
 * 人和成员写的话、交来审查的内容，看的人没有别的办法看到原文，所以给全。
 * 特别长的只放开头和结尾，全文用 save 存成文件，写明路径。DSH 对过长的工具结果也是这样处理的。
 */
function whole(save, name, text, room = ROOM) {
	const value = String(text ?? '').trim();
	return value.length <= room ? value : `${clip(value, room)}\n（全文 ${value.length} 字，在 ${save(name, value)}，用 read 看中间省略的部分）`;
}

const listing = (rows, empty = '无') => rows.length > 0 ? rows.map((row) => `- ${row}`).join('\n') : empty;
const VERDICT = { better: '有改善，已保存', same: '没有变化', worse: '变差，已退回', solved: '通过', interrupted: '中断' };

function requirement(issue) {
	return [`# 任务 #${issue.id}：${issue.title}`, issue.detail, `## 验收标准\n${issue.accept}`,
		issue.checks.length > 0 ? `## 验收命令（程序会运行）\n${listing(issue.checks)}` : '',
		issue.scope.length > 0 ? `## 允许改动的范围\n${listing(issue.scope)}` : ''].filter(Boolean).join('\n\n');
}

/** 留言：当前这一轮的问题给全，更早的只留最近几条的开头和结尾。 */
function talkText(rows, round, save) {
	const now = rows.filter((row) => row.round >= round), old = rows.filter((row) => row.round < round).slice(-4);
	return listing([...old.map((row) => `（更早）${row.who}：${clip(row.body, 300)}`), ...now.map((row) => `${row.who}：${whole(save, `note-${row.id}`, row.body)}`)]);
}

export function attemptsText(rows) {
	return listing(rows.slice(-10).map((row) => `第 ${row.n} 次${row.model ? `（${row.model}）` : ''}：${clip(row.approach ?? '没有说明做法', 300)} → ${describe(row.before)} → ${describe(row.after)}，${VERDICT[row.verdict]}${row.note ? `。${clip(row.note, 200)}` : ''}`));
}

/** 验收标准常常直接引用目标里的条款。目标原文只有 PMO 看得到的话，工程师和 QA 只能去猜，或者满硬盘找。 */
function goalText(issue, goal, rest, save) {
	return goal ? `## 所属目标 ${goal.id}\n${whole(save, `goal-${issue.id}`, goal.text)}\n\n目标由多条任务一起完成，放在这里是给你查引用的条款。${rest}` : '';
}
const ONLY_DO = '只做上面这条任务，其余部分由别的任务负责。', ONLY_REVIEW = '只审上面这条任务，其余部分由别的任务负责，没有做不算问题。';

export function agentBrief({ issue, goal, talk, best, files, attempts, mode, conflicts, save }) {
	const parts = [requirement(issue), goalText(issue, goal, ONLY_DO, save), handoffText(talk, issue.round, save)].filter(Boolean), said = words(talk);
	parts.push(`## 当前最佳成果\n${describe(best.score)}${best.score.names.length > 0 ? `\n失败项：\n${listing(best.score.names.slice(0, 20))}` : ''}${best.score.output ? `\n输出：\n${clip(best.score.output, 4000)}` : ''}`);
	parts.push(files.length > 0 ? `## 这条任务已经改过的文件\n${listing(files.slice(0, 60))}` : '## 还没有改动任何文件');
	if (conflicts.length > 0) parts.push(`## 先解决冲突\n主分支有了新的提交，下面的文件里留有冲突标记，合并两边的意图后删掉标记：\n${listing(conflicts)}`);
	if (attempts.length > 0) parts.push(`## 已经试过的做法\n${attemptsText(attempts)}`);
	if (said.length > 0) parts.push(`## 留言\n${talkText(said, issue.round, save)}`);
	if (issue.round > 0) parts.push(`## 这是第 ${issue.round + 1} 轮\n先逐条处理本轮的问题。finish 时逐条回复：改了什么，或者为什么不改。`);
	if (mode === 'takeover') parts.push('## 换你接手\n前面的工程师说自己解决不了，原因见留言。文件已经回到最佳成果。先重新判断失败的根本原因，选一个和上面列出的都不同的做法，再动手。');
	return parts.join('\n\n');
}

export const replyBrief = ({ issue, goal, talk, save }) => [requirement(issue), goalText(issue, goal, ONLY_DO, save), handoffText(talk, issue.round, save), words(talk).length > 0 ? `## 留言\n${talkText(words(talk), issue.round, save)}` : '', '这条任务的产物是一份答复，不改代码。完成后用 answer 交回。'].filter(Boolean).join('\n\n');

export function qaBrief({ issue, goal, talk, diff, stat, score, answer, later, save }) {
	const parts = [requirement(issue), goalText(issue, goal, ONLY_REVIEW, save)].filter(Boolean);
	if (issue.declared.length > 0) parts.push(`## 工程师声明的例外\n${listing(issue.declared.map((row) => `${row.what === 'path' ? `范围外的文件 ${row.target}` : `删除测试 ${row.target}`}：${row.reason}`))}`);
	if (issue.mode === 'reply') parts.push(`## 交来的答复\n${whole(save, `answer-${issue.id}-${issue.round}`, answer)}`);
	else if (issue.mode === 'solved') parts.push(`## 工程师说明\n这条任务已经被主分支上的提交 ${issue.head.slice(0, 10)} 解决。验收命令在主分支上已经跑过，全部通过。请确认要求确实已经满足。`);
	else parts.push(`## 程序检查\n${describe(score)}`, `## 改动的文件\n${whole(save, `files-${issue.id}-${issue.round}`, stat)}`, `## 改动内容\n${whole(save, `diff-${issue.id}-${issue.round}`, diff, 30_000)}`);
	if (later) parts.push(`## 主分支后来合进的内容\n${clip(later, 2000)}\n这份改动是在它们之前分出来的，里面没有这些内容是正常的，不是工程师弄丢的，不要因此打回。审查通过后由程序合并：有冲突会退给工程师解决，合并后重新跑全部检查。`);
	if (words(talk).length > 0) parts.push(`## 留言\n${talkText(words(talk), Math.max(0, issue.round - 1), save)}`);
	return parts.join('\n\n');
}

const STATUS = { open: '待领取', claimed: '开发中', in_review: '待审查', changes_requested: '待返工', merging: '待合并', blocked: '卡住', closed: '已关闭' };

export function boardText(hub) {
	const goals = hub.all('select * from goals order by id'), leaves = hub.all('select * from wbs order by seq');
	const rows = [`系统：${hub.paused ? `已暂停（${hub.paused}）` : '运行中'}；项目命令：${hub.commands ? { true: '可用', false: `跑不通：${clip(hub.get('commands_detail'), 300)}`, null: '试跑中' }[String(hub.get('commands_ok'))] : '没有登记'}`];
	for (const goal of goals) {
		rows.push(`\n目标 ${goal.id}（${goal.state === 'open' ? '进行中' : '已闭环'}，已补充 ${goal.extra} 轮）：${goal.text}`);
		for (const leaf of leaves.filter((row) => row.goal === goal.id)) {
			const issue = hub.issueOf(leaf.id);
			const state = leaf.state === 'planned' ? '未发布' : leaf.state === 'done' ? '完成' : leaf.state === 'void' ? '已终止' : `#${issue.id} ${STATUS[issue.status]}${issue.owner ? `，${issue.owner}` : ''}`;
			rows.push(`- ${leaf.id}「${leaf.title}」${state}${leaf.deps.length > 0 ? `，依赖 ${leaf.deps.join('、')}` : ''}`);
		}
	}
	if (goals.length === 0) rows.push('还没有目标。');
	return rows.join('\n');
}

export function issueText(hub, id, save) {
	const issue = hub.issue(id);
	if (!issue) return `没有任务 #${id}`;
	const attempts = hub.all('select * from attempts where issue=? order by id', id), talk = hub.talk(id), note = talk.findLast((row) => row.who === HANDOFF_BY);
	return [requirement(issue), `状态：${STATUS[issue.status]}；QA 打回 ${issue.round} 次；重开 ${issue.reopened} 次`,
		attempts.length > 0 ? `## 尝试记录\n${attemptsText(attempts)}` : '', `## 留言\n${listing(words(talk).slice(-12).map((row) => `${row.who}：${whole(save, `note-${row.id}`, row.body)}`))}`,
		note ? `## 最近一份交接笔记\n工程师的会话到上限时写的。重新拆任务时，把仍然有用的结论写进新任务的说明，新任务看不到这份笔记。\n${whole(save, `note-${note.id}`, note.body)}` : ''].filter(Boolean).join('\n\n');
}

/** 集成审查时还有别的任务在做。不写明的话，PMO 会把没合并的内容当成缺口，再建一条重复的任务。 */
function unfinished(hub) {
	const rows = [...hub.all("select id,title,status from issues where status<>'closed' order by id").map((row) => `#${row.id}「${row.title}」${STATUS[row.status]}`), ...hub.all("select id,title from wbs where state='planned' order by seq").map((row) => `${row.id}「${row.title}」未发布`)];
	return rows.length > 0 ? `\n没完成的任务：${rows.join('、')}。它们负责的内容还没合并到主分支，不算缺口，不要重复建任务。` : '';
}

export function pmoBrief({ kind, hub, chat, files, issues, integration, confirmed, save }) {
	const parts = [`# 当前进度\n${boardText(hub)}`];
	if (chat.length > 0) parts.push(`# 最近的对话\n${chat.map((row) => `${row.who}：${whole(save, `chat-${row.id}`, row.text)}${row.files ? `\n（${describeAttachments(row.files)}）` : ''}`).join('\n')}${chat.some((row) => row.files) ? '\n对话里的图片和文件按先后放在这条消息最后，只有你看得到。工程师和 QA 要用的内容写进任务；文件可以写明保存路径，他们能读。' : ''}`);
	const pending = hub.pendingProposal();
	if (pending) parts.push(`# 等人类确认的提案 #${pending.id}\n${whole(save, `proposal-${pending.id}`, pending.text)}\n\n人类单独回复“确认”才会登记，句子里带别的内容不算。意思就是同意这份提案的，请人类再单独回复一次“确认”，不要重新提案；人类要改或者选了别的方案，才重新提案。`);
	if (files.length > 0) parts.push(`# 人类在主目录里放的、还没提交的文件\n${listing(files)}\n看内容判断用途，用 mark_file 记下来；看不懂就问人类。不要修改它们。`);
	const flaky = hub.get('flaky') ?? [];
	if (flaky.length > 0) parts.push(`# 同时跑会失败、单独跑能过的命令\n${listing(flaky)}\n说明测试互相影响，值得安排一条任务修好。`);
	if (kind === 'talk') parts.push(confirmed ? `# 现在要做的\n人类确认了提案 #${confirmed.id}：\n${whole(save, `proposal-${confirmed.id}`, confirmed.text)}\n目标原文：\n${listing(confirmed.goals.map((goal) => `${goal.id}：${goal.text}`))}\n按提案落实。写入目标时 confirm 填 ${confirmed.id}，goals 只写编号，内容由程序按上面的原文写入。完成后用一两句话告诉人类结果。`
		: '# 现在要做的\n回应人类最新的发言。你最后输出的文字会直接发给人类。');
	if (kind === 'blocked') parts.push(`# 现在要做的\n下面的任务卡住了，逐条处理：\n\n${issues.map((id) => issueText(hub, id, save)).join('\n\n---\n\n')}`);
	if (kind === 'integrate') parts.push(`# 现在要做的\n集成审查。${issues.length > 0 ? `刚关闭的任务：${issues.map((id) => `#${id}「${hub.issue(id)?.title}」${hub.issue(id)?.result === 'void' ? '（终止）' : ''}`).join('、')}。` : '主分支上出现了不是系统合并的提交。'}\n最新主分支上的集成测试：${integration.ok ? '通过' : `没有通过\n${clip(integration.output, 4000)}`}\n最近的提交：\n${integration.log}${unfinished(hub)}\n对照目标找缺口，有缺口就补充任务，没有就用一两句话说明结论。`);
	if (kind === 'stalled') parts.push(`# 现在要做的\n程序发现项目停住了：还有目标没闭环，但没有任何任务能推进。原因：${issues.join('；')}\n找出缺什么，补充任务、修改依赖，或者用 ask_human 请人类决定。`);
	return parts.join('\n\n');
}
