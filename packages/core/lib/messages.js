/**
 * 程序自己说的话。每一句有一个名字，每种语言写一份；别处只写名字和参数，不写死哪种语言。
 *
 * 谁看就用谁的语言：说给人类听的用人类的语言，给模型看的一律用英文。任务里的留言两边都会看到，所以存名字和参数，看的时候再写出来。
 * 只给模型看的（提示词、工具说明、工具结果）不在这里，直接用英文写在用到的地方。
 *
 * 加一种语言：照着 en 再写一份，测试会检查有没有漏。
 */
import { Hub } from '#hub';
import { languageOf } from './text.js';

/** 英文里带数字的说法：1 file、2 files。 */
export const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const lines = (rows) => rows.map((row) => `- ${row}`).join('\n');
const some = (rows, most, more) => `${lines(rows.slice(0, most))}${rows.length > most ? `\n- ${more(rows.length - most)}` : ''}`;
const parts = (...rows) => rows.filter(Boolean).join('\n\n');

const en = {
	// ---- 开工之前
	no_folder: ({ root }) => `The project folder ${root} does not exist.`,
	too_wide: ({ root }) => `${root} is far too much for one project, so I will not turn it into a git repository. Please give the project a folder of its own.`,
	no_git: () => 'git is not installed.',
	no_repo: () => 'The project folder is not a git repository.',
	no_commit: () => 'The repository has no commits yet.',
	no_identity: () => 'git has no commit identity yet. Please set user.name and user.email first.',
	not_top: ({ top }) => `The project folder is inside another repository, ${top}. Please use the root of that repository as the project folder.`,
	no_main: () => 'It is not clear which branch is the main branch.',
	main_gone: ({ name }) => `The settings name ${name} as the main branch, but there is no such branch.`,
	main_elsewhere: ({ main, at }) => `The main branch ${main} is open in another folder, ${at}. Updating it from here would leave the files over there out of date. Please use that folder as the project folder, or switch it to another branch.`,
	unusable: ({ why }) => `There is a repository, but git cannot use it. This is what git says:\n${why}\n`,
	main_is: ({ name, file }) => `The main branch is ${name}. This is saved in ${file}, where you can change it.`,
	offer_create: ({ why, files }) => parts(`${why} The team needs a local git repository to keep everyone's work apart and to merge it, so work cannot start without one.`,
		files.length > 0 && `The first commit would contain ${files.length === 1 ? 'this file' : `these ${files.length} files`}. Please check that there are no secrets or very large files among them:\n${some(files, 40, (n) => `and ${n} more`)}`, 'Reply “create repository” and I will create it and make the first commit.'),
	offer_main: ({ why, branches }) => `${why} The branches are: ${branches.join(', ')}. Please reply with the name of the main branch.`,
	option_create: () => 'create repository', option_commit: () => 'commit', option_merge: () => 'merge', option_skip: () => 'start without importing',
	other_branch: ({ here, main }) => `The folder is on ${here}, but the detected main branch is ${main}.`,
	offer_commit: ({ main, files }) => `${count(files.length, 'uncommitted file')} in the old project. The team starts from committed work on ${main}. Check for secrets, large files and unfinished drafts first:\n${lines(files)}\n\nReply “commit” to commit these changes locally as they are, including deletions. Or commit them yourself and let me know, or reply “start without importing” to leave the files alone and omit the changes.`,
	offer_merge: ({ main, branch, sha }) => `The earlier integration branch ${branch} (${sha}) has work not on ${main}. Reply “merge” to try a merge in a temporary folder and update ${main} only if there are no conflicts. This does not rerun the earlier checks. Reply “start without importing” to leave the branch alone and omit this work.`,
	import_conflict: ({ files }) => `The main branch has not changed. Resolve these merge conflicts first:\n${lines(files)}`,
	import_kept: ({ files }) => `Merged. Local edits to these files were left intact in your folder:\n${lines(files)}`,
	previous_open: ({ reasons }) => `${count(reasons.length, 'task')} left unfinished before the upgrade. Nobody is working on them:\n${lines(reasons)}\n\nShould we continue? Reply “pick up the earlier tasks” and the lead will check the existing work and propose a plan.`,
	next_import: () => 'Choose an option above. I will not commit or merge without explicit approval.',
	offer_fix: ({ why }) => `${why} Once that is done, say so here and I will check again.`,
	noted: ({ next }) => `Noted. I will take care of it once work starts. ${next}`,
	next_create: () => 'One step is still missing: reply “create repository”.',
	next_main: () => 'One step is still missing: reply with the name of the main branch.',
	next_fix: () => 'The problem is not solved yet. Tell me when it is.',
	open_failed: ({ why }) => `The team could not start: ${why}`,
	failed: ({ why }) => `That did not work: ${why}`,
	in_use: () => 'another program (or another window) is already running this project. Close it there, then say something here and I will go on.',
	newer_data: ({ file }) => `${file} was written by a newer version of this program. Please update the program before opening the project.`,
	config_unreadable: ({ file, why }) => `${file} cannot be read: ${why}`,
	config_syntax: ({ file, why }) => `${file} is not valid YAML: ${why}`,
	config_shape: ({ file, at }) => `${file}: ${at || 'the top level'} must be a set of key: value pairs.`,
	config_unknown: ({ file, at }) => `${file}: unknown setting ${at}.`,
	config_text: ({ file, at }) => `${file}: ${at} must be text.`,
	config_models: ({ file, at }) => `${file}: ${at} must be a list, weakest model first, each entry with a model (and a provider, if it is not the usual one).`,
	config_number: ({ file, at }) => `${file}: ${at} must be a whole number of 1 or more.`,
	// ---- 运行中，说给人类听
	halted: () => 'Paused. No new work will start. Engineers finish what they are doing; reviews in progress are dropped and done again later. Reply “continue” to go on.',
	resumed: () => 'Work continues.',
	took_as: ({ text, as, then }) => `I read “${text}” as ${{ stop: 'a request to stop', resume: 'a request to go on', accept: 'a yes to the proposal' }[as]}. ${then ? `${then} ` : ''}If you meant something else, tell me.`,
	still_halted: () => 'Confirmed. Work is still paused, though. Reply “continue” to start.',
	model_down: ({ why, minutes }) => `The model service is not available at the moment${why ? `: ${why}` : ''}. All tasks are kept. I will try again every ${minutes} minutes.`,
	file_purpose: ({ file }) => `What is the uncommitted file ${file} for? I will leave it untouched.`,
	files_kept: ({ files }) => `These files in your main folder have changes you have not committed, so I left them alone. They are based on an older version: ${files.join(', ')}`,
	folder_behind: ({ why, lock }) => `The main branch has moved on, but your main folder still shows the old content. I will keep trying. Reason: ${why}${lock ? `\nIf no other git command is running, the lock file was left behind by a crash and can be deleted: ${lock}` : ''}`,
	proposal_waiting: ({ id }) => `Confirmed proposal #${id} has not been applied. Please check the plan before delivery.`,
	revision_waiting: () => 'Work has been paused since the goal changed, because the PMO did not finish the revision. Please tell me what to do with each open task, or send a new request.',
	project_stuck: ({ reasons }) => `The project has come to a stop and needs a decision from you:\n${lines(reasons)}`,
	task_needs_you: ({ id, title, last }) => `Task #${id} “${title}” is stuck. The PMO has tried twice without success, so it needs a decision from you.\nLast note: ${last}`,
	integration_needs_you: ({ why }) => `The integration review has failed 3 times in a row: ${why}. Please take a look.`,
	not_finished: ({ why }) => `I could not finish this (${why ?? 'the reply was longer than the model allows'}). Please say it again, or make the request more specific.`,
	goals_done: ({ goals, left }) => `Done: ${goals.map((goal) => `${goal.id} “${goal.text}”`).join(', ')}. ${count(left, 'goal is', 'goals are')} still in progress.`,
	all_done: ({ summary, tasks, sessions, tokens, cached }) => `All goals are done and ready for you to check.\n${summary}\n${count(tasks, 'task')} completed in ${count(sessions, 'model session')}, ${tokens} tokens in total${cached > 0 ? `, ${cached} of them served from cache` : ''}.`,
	delivered: () => 'All goals are done.',
	proposal: ({ id, text, goals }) => parts(text, goals.length > 0 && `Goals:\n${lines(goals.map((goal) => `${goal.id}: ${goal.text}`))}`, `If you want changes or prefer another option, just say so. If you agree, reply “confirm” (“ok” or “yes” will do) and work starts (proposal #${id}).`),
	rules_created: ({ file }) => `The team rules are ready: ${file}\nEvery member reads them first in every session: which rule wins when something conflicts with AGENTS.md, where things are written down, and how to look things up. You can edit the file in any language; changes apply as soon as you save.\nRules about the code still belong in AGENTS.md. That file is yours and the program never writes to it.`,
	rules_updated: ({ file }) => `The default team rules have been updated. You have edited ${file}, so I left it alone and your version still applies. To get the new one, rename or delete the file and the program will create it again.`,
	// ---- 为什么停住了
	written_before: () => '(I wrote this before I saw what you said last. I am dealing with that next.)',
	trying: () => 'Got it. The model service was not available just now. I am trying again right away and will answer as soon as it works.',
	no_pmo: () => 'I have noted it, but nobody can answer: the team has no PMO. As soon as there is one, it will deal with this.',
	no_engineers: () => 'There are tasks, but no engineers.',
	no_reviewers: () => 'Finished work is waiting for review, but there is no QA.',
	task_stuck: ({ id, title }) => `#${id} “${title}” is stuck.`,
	commands_broken: () => 'The project commands do not run successfully.',
	goal_idle: ({ id, failing }) => `Goal ${id} has no open tasks left, but ${failing ? 'the integration tests fail' : 'it is not finished'}.`,
	cannot_publish: () => 'There are tasks that cannot be published.',
	// ---- 任务里的留言
	work_failed: ({ why }) => `Something went wrong 3 times in a row: ${why}`,
	review_failed: ({ why }) => `The review went wrong 3 times in a row: ${why}`,
	stronger: ({ why, model }) => `${why} A stronger model takes over: ${model}.`,
	unsolved: ({ why }) => `Not solved: ${why}.`,
	stuck: ({ why, score, attempts }) => `${why}\nBest result so far: ${score}. It is kept on the task's branch.${attempts.length > 0 ? `\nAttempts:\n${lines(attempts)}` : ''}`,
	conflict: ({ files }) => `This conflicts with the main branch. The main branch has been merged into the task's folder; resolve these files there: ${files.join(', ')}`,
	kept_one_side: ({ rows }) => `The main branch has been merged in. git could not combine these files, so it kept one side, and nothing in the files shows it. Look at each of them and make sure nothing is lost:\n${lines(rows.map(({ file, kind }) => `${file}: ${{ both: 'both sides changed it; the version of this task was kept', deleted_there: 'deleted on the main branch, changed in this task; it was kept', deleted_here: 'deleted in this task, changed on the main branch; it is back', moved: 'moved to different places on the two sides; all of them were kept' }[kind]}`))}`,
	not_saved: ({ files }) => `these could not be saved: ${files.join(', ')}`,
	failed_merged: ({ score, output }) => `The checks fail after merging: ${score}\n${output}`,
	failed_clean: ({ score, output }) => `The checks fail in a clean checkout: ${score}\n${output}`,
	failed_main: ({ score, output }) => `The acceptance checks fail on the main branch, so this is not solved yet: ${score}\n${output}`,
	problems: ({ rows, check }) => `${rows.map((row, at) => `${at + 1}. ${row.where}\n   Now: ${row.now}\n   Expected: ${row.expect}\n   How to verify: ${row.verify}`).join('\n')}${check ? `\nCommand that reproduces it (confirmed to fail now, added to the checks): ${check}` : ''}`,
	solved_by: ({ sha }) => `Already solved by ${sha}.`,
	done: () => 'Done.',
	// ---- 一次检查、一次尝试的结果
	unchecked: () => 'not checked yet',
	passed: ({ total }) => `everything passes${total == null ? '' : ` (${count(total, 'test')})`}`,
	conflicts: ({ n }) => `${count(n, 'file')} with unresolved conflicts`,
	build_failed: () => 'the build fails',
	failing: ({ n, tests }) => `${n} failing${!tests ? '' : tests === 'pass' ? ' (tests: all pass)' : tests === 'silent' ? ' (tests: no result reported)' : ` (tests: ${tests[0]} of ${tests[1]} pass)`}`,
	tests_fewer: ({ n }) => `there ${n === 1 ? 'is 1 test' : `are ${n} tests`} fewer than on the main branch, and nobody declared a reason`,
	omitted: ({ n }) => `… (${count(n, 'character')} left out) …`,
	attempt: ({ n, model, line }) => `Attempt ${n}${model ? ` (${model})` : ''}: ${line}`,
	attempt_line: ({ approach, before, after, verdict, note }) => `${approach ?? 'no description'} → ${before} → ${after}, ${verdict}${note.length > 0 ? `. ${note.join('; ')}` : ''}`,
	better: () => 'better, saved', same: () => 'no change', worse: () => 'worse, reverted', solved: () => 'passed', interrupted: () => 'interrupted',
	reverted_outside: ({ files }) => `changes outside the scope were reverted: ${files.join(', ')}`,
	tests_lost: ({ n }) => `${count(n, 'test is', 'tests are')} missing`,
	session_error: ({ why }) => `the session failed: ${why}`,
	session_limit: () => 'the session reached the limit of the model before it was finished',
	engineer_gave_up: () => 'the engineer could not go on',
	returned_empty: () => 'handed in without any change and was sent back',
	returned_failing: () => 'handed in while the checks were failing and was sent back',
	left_note: () => 'left a handoff note',
	left_nothing: () => 'left no changes',
	last_worse: ({ score }) => `the last change made it worse, ${score}, so the best result saved on the way was restored`,
	no_answer: () => 'handed in no answer',
	nothing_done: ({ returned }) => `the session ended without changing any file or giving a reason${returned ? ` (${returned})` : ''}`,
	nothing_answered: () => 'the session ended without handing in an answer',
	nothing_integrated: () => 'the PMO did not confirm the integration review',
	nothing_judged: () => 'the QA session ended without a verdict',
	// ---- 会话的名字，人类在成员历史里看得到
	title_review: ({ id, title }) => `Review #${id} ${title}`,
	title_talk: () => 'Talking with the human',
	title_blocked: () => 'Stuck tasks',
	title_integrate: () => 'Integration review',
	title_stalled: () => 'The project has come to a stop',
};

const zh = {
	// ---- 开工之前
	no_folder: ({ root }) => `项目目录 ${root} 不存在。`,
	too_wide: ({ root }) => `${root} 太大了，不能整个建成一个项目的仓库。请给项目单独用一个文件夹。`,
	no_git: () => '没有安装 git。',
	no_repo: () => '项目目录不是 git 仓库。',
	no_commit: () => '仓库还没有任何提交。',
	no_identity: () => 'git 还没有设置提交身份，请先设置 user.name 和 user.email。',
	not_top: ({ top }) => `项目目录在另一个仓库 ${top} 里面，请把项目目录设为那个仓库的根目录。`,
	no_main: () => '认不出哪个是主分支。',
	main_gone: ({ name }) => `设置里写的主分支是 ${name}，但没有这个分支。`,
	main_elsewhere: ({ main, at }) => `主分支 ${main} 正在另一个目录 ${at} 里开着，从这边更新它，那边的文件就全成了旧的。请把项目目录设成那个目录，或者让那边换一个分支。`,
	unusable: ({ why }) => `仓库在，但是 git 用不了。git 的原话：\n${why}\n`,
	main_is: ({ name, file }) => `主分支用 ${name}，已经写进 ${file} ，要换就改那里。`,
	offer_create: ({ why, files }) => parts(`${why}团队的隔离和合并都靠本地 git，没有仓库不能开工。`,
		files.length > 0 && `首次提交会包含这 ${files.length} 个文件，请先确认里面没有密钥和特别大的文件：\n${some(files, 40, (n) => `其余 ${n} 个`)}`, '回复“创建仓库”，我来创建并完成首次提交。'),
	offer_main: ({ why, branches }) => `${why}现有分支：${branches.join('、')}。请回复主分支的名字。`,
	option_create: () => '创建仓库', option_commit: () => '提交', option_merge: () => '合并', option_skip: () => '直接开工',
	other_branch: ({ here, main }) => `目录里开着 ${here}，识别到的主分支却是 ${main}。`,
	offer_commit: ({ main, files }) => `旧项目有 ${files.length} 个文件还没提交。团队只能从 ${main} 已提交的内容开始。请先检查下面的改动，特别是密钥、大文件和未完成的草稿：\n${lines(files)}\n\n回复“提交”会按当前内容在本机提交这些改动（包括删除）。也可以自行提交后告诉我，或回复“直接开工”，保留原文件，不把这些改动交给团队。`,
	offer_merge: ({ main, branch, sha }) => `原团队的集成分支 ${branch}（${sha}）还有成果没进 ${main}。回复“合并”会在临时目录试合并，没有冲突才更新 ${main}，不会重新运行旧版验收。回复“直接开工”则保留原分支，不带入这些成果。`,
	import_conflict: ({ files }) => `合并有冲突，主分支没有改动。请先处理这些文件：\n${lines(files)}`,
	import_kept: ({ files }) => `已合并。这些文件有本地改动，工作目录里的内容保持原样：\n${lines(files)}`,
	previous_open: ({ reasons }) => `升级前有 ${reasons.length} 条任务没做完，目前没有人在做：\n${lines(reasons)}\n\n要继续吗？回复“接着做”，负责人会核对现有成果，再给你一份方案。`,
	next_import: () => '请按上面的问题选择。没有明确同意，不会替你提交或合并。',
	offer_fix: ({ why }) => `${why}处理好之后，在这里说一声，我再检查一次。`,
	noted: ({ next }) => `已记下，开工后处理。${next}`,
	next_create: () => '现在还差一步：回复“创建仓库”。',
	next_main: () => '现在还差一步：回复主分支的名字。',
	next_fix: () => '问题还没解决，处理好再说一声。',
	open_failed: ({ why }) => `团队没能开工：${why}`,
	failed: ({ why }) => `没有成功：${why}`,
	in_use: () => '这个项目正由另一个程序（或者另一个窗口）带着。先在那边关掉，再在这里说一句话，我就接着来。',
	newer_data: ({ file }) => `${file} 是更新版本的程序写的，请先升级程序再打开这个项目。`,
	config_unreadable: ({ file, why }) => `${file} 读不了：${why}`,
	config_syntax: ({ file, why }) => `${file} 不是正确的 YAML：${why}`,
	config_shape: ({ file, at }) => `${file}：${at ? `${at} ` : '顶层'}必须是键值对。`,
	config_unknown: ({ file, at }) => `${file}：不认识的配置项 ${at}。`,
	config_text: ({ file, at }) => `${file}：${at} 必须是文字。`,
	config_models: ({ file, at }) => `${file}：${at} 必须是列表，从弱到强排列，每项写明 model；不是平时那个服务商的，再写上 provider。`,
	config_number: ({ file, at }) => `${file}：${at} 必须是正整数。`,
	// ---- 运行中，说给人类听
	halted: () => '已暂停，不再开始新的工作。工程师正在做的会做完；正在审的作废，恢复后重审。回复“继续”恢复。',
	resumed: () => '已恢复运行。',
	took_as: ({ text, as, then }) => `“${text}”我理解成${{ stop: '先停下来', resume: '接着做', accept: '同意这份提案' }[as]}。${then ?? ''}不是这个意思就告诉我。`,
	still_halted: () => '已确认。不过现在还停着，回复“继续”才会开始。',
	model_down: ({ why, minutes }) => `模型服务暂时不可用${why ? `：${why}` : ''}。任务都保留着，每 ${minutes} 分钟自动重试。`,
	file_purpose: ({ file }) => `主目录里未提交的 ${file} 是做什么的？我会保留原样。`,
	files_kept: ({ files }) => `你在主目录里改过还没提交的文件保持原样，它们基于较旧的版本：${files.join('、')}`,
	folder_behind: ({ why, lock }) => `主分支已经更新，但你的主目录还停在旧内容，之后会自动再试。原因：${why}${lock ? `\n如果没有别的 git 正在运行，这个锁文件是上次异常退出留下的，删掉就好：${lock}` : ''}`,
	proposal_waiting: ({ id }) => `已确认的提案 #${id} 还没有落实到计划里，请先核对计划再交付。`,
	revision_waiting: () => '目标调整后系统一直停着，PMO 没有完成修订。请告诉我怎么处理每条没关闭的任务，或者回复新的要求。',
	project_stuck: ({ reasons }) => `项目停住了，需要你决定：\n${lines(reasons)}`,
	task_needs_you: ({ id, title, last }) => `任务 #${id}「${title}」卡住了，PMO 处理了两次没有结果，需要你决定。\n最后的留言：${last}`,
	integration_needs_you: ({ why }) => `集成审查连续 3 次没有完成：${why}。需要你看一下。`,
	not_finished: ({ why }) => `这次没能处理完（${why ?? '回复超出了模型的上限'}）。请再说一次，或者把要求说得更具体。`,
	goals_done: ({ goals, left }) => `目标完成：${goals.map((goal) => `${goal.id}「${goal.text}」`).join('、')}。还有 ${left} 个目标在进行。`,
	all_done: ({ summary, tasks, sessions, tokens, cached }) => `全部目标已完成，可以验收。\n${summary}\n完成任务 ${tasks} 条，模型会话 ${sessions} 次，共用 ${tokens} token${cached > 0 ? `，其中缓存命中 ${cached}` : ''}。`,
	delivered: () => '全部目标已闭环。',
	proposal: ({ id, text, goals }) => parts(text, goals.length > 0 && `目标：\n${lines(goals.map((goal) => `${goal.id}：${goal.text}`))}`, `要改或者要选别的方案，直接说。同意就回复“确认”，说“好”“可以”也行，马上开始执行（提案 #${id}）。`),
	rules_created: ({ file }) => `团队守则写好了：${file}\n每个成员开工都会先读它：和 AGENTS.md 冲突时听谁的、什么写在哪里、用什么工具查。你可以直接改，用中文写也行，保存就生效。\n代码的规矩照旧写在 AGENTS.md，那是你的文件，程序不会写它。`,
	rules_updated: ({ file }) => `程序默认的团队守则有更新。你改过 ${file} ，所以没有动它，还是按你的来。想换成新的，把它改名或者删掉，程序会重新创建。`,
	// ---- 为什么停住了
	written_before: () => '（写这段的时候还没看到你刚说的话，接着就处理。）',
	trying: () => '收到。模型服务刚才用不了，我现在就再试一次，通了马上回你。',
	no_pmo: () => '记下了，但现在没人能回答：团队里没有 PMO。有了以后，它会接着处理。',
	no_engineers: () => '有任务，但没有工程师。',
	no_reviewers: () => '有产物等审查，但没有 QA。',
	task_stuck: ({ id, title }) => `#${id}「${title}」卡住了。`,
	commands_broken: () => '项目命令跑不通。',
	goal_idle: ({ id, failing }) => `目标 ${id} 没有未完成的任务，但${failing ? '集成测试没有通过' : '还没闭环'}。`,
	cannot_publish: () => '有任务发布不出去。',
	// ---- 任务里的留言
	work_failed: ({ why }) => `系统连续 3 次出错：${why}`,
	review_failed: ({ why }) => `审查连续 3 次出错：${why}`,
	stronger: ({ why, model }) => `${why}换用更强的模型 ${model}。`,
	unsolved: ({ why }) => `没能解决：${why}。`,
	stuck: ({ why, score, attempts }) => `${why}\n最佳成果：${score}，已保留在任务分支上。${attempts.length > 0 ? `\n尝试记录：\n${lines(attempts)}` : ''}`,
	conflict: ({ files }) => `和主分支冲突，请在同步后的目录里解决：${files.join('、')}`,
	kept_one_side: ({ rows }) => `主分支合进来了。这几个文件 git 没法把两边合在一起，只留了一边，从文件里看不出来。请逐个看一眼，别丢了内容：\n${lines(rows.map(({ file, kind }) => `${file}：${{ both: '两边都改了，留的是这条任务的', deleted_there: '主分支删了，这条任务改过，留了下来', deleted_here: '这条任务删了，主分支改过，又回来了', moved: '两边挪到了不同的地方，都留着' }[kind]}`))}`,
	not_saved: ({ files }) => `这些没能存下来：${files.join('、')}`,
	failed_merged: ({ score, output }) => `合并后检查没有通过：${score}\n${output}`,
	failed_clean: ({ score, output }) => `在干净目录里检查没有通过：${score}\n${output}`,
	failed_main: ({ score, output }) => `主分支上验收没有通过，不能算已解决：${score}\n${output}`,
	problems: ({ rows, check }) => `${rows.map((row, at) => `${at + 1}. ${row.where}\n   现在：${row.now}\n   应该：${row.expect}\n   怎么验证：${row.verify}`).join('\n')}${check ? `\n复现命令（已确认现在会失败，并加入检查）：${check}` : ''}`,
	solved_by: ({ sha }) => `已被 ${sha} 解决。`,
	done: () => '已完成。',
	// ---- 一次检查、一次尝试的结果
	unchecked: () => '还没有检查过',
	passed: ({ total }) => `全部通过${total == null ? '' : `（${total} 个测试）`}`,
	conflicts: ({ n }) => `有 ${n} 个文件的冲突没解决`,
	build_failed: () => '构建失败',
	failing: ({ n, tests }) => `失败 ${n} 项${!tests ? '' : tests === 'pass' ? '（测试全过）' : tests === 'silent' ? '（测试没有报出结果）' : `（测试 ${tests[1]} 个，通过 ${tests[0]} 个）`}`,
	tests_fewer: ({ n }) => `测试比主分支少了 ${n} 个，没有声明理由`,
	omitted: ({ n }) => `…（省略 ${n} 字）…`,
	attempt: ({ n, model, line }) => `第 ${n} 次${model ? `（${model}）` : ''}：${line}`,
	attempt_line: ({ approach, before, after, verdict, note }) => `${approach ?? '没有说明做法'} → ${before} → ${after}，${verdict}${note.length > 0 ? `。${note.join('；')}` : ''}`,
	better: () => '有改善，已保存', same: () => '没有变化', worse: () => '变差，已退回', solved: () => '通过', interrupted: () => '中断',
	reverted_outside: ({ files }) => `范围外的改动已还原：${files.join('、')}`,
	tests_lost: ({ n }) => `测试少了 ${n} 个`,
	session_error: ({ why }) => `会话出错：${why}`,
	session_limit: () => '会话到了模型自己的上限，没做完就结束了',
	engineer_gave_up: () => '工程师说做不下去',
	returned_empty: () => '没有改动就交付，被退回',
	returned_failing: () => '交付时检查没有通过，被退回',
	left_note: () => '留下了交接笔记',
	left_nothing: () => '没有留下任何改动',
	last_worse: ({ score }) => `最后的改动变差了，${score}，已退回途中保存的最佳成果`,
	no_answer: () => '没有交回答复',
	nothing_done: ({ returned }) => `会话没有改动任何文件，也没有说明原因就结束了${returned ? `（${returned}）` : ''}`,
	nothing_answered: () => '会话没有交回答复就结束了',
	nothing_integrated: () => 'PMO 没有明确确认集成审查通过',
	nothing_judged: () => 'QA 没有给出结论就结束了',
	// ---- 会话的名字，人类在成员历史里看得到
	title_review: ({ id, title }) => `审查 #${id} ${title}`,
	title_talk: () => '和人类沟通',
	title_blocked: () => '处理卡住的任务',
	title_integrate: () => '集成审查',
	title_stalled: () => '项目停住',
};

/** 任务中心自己的句子由它带着，这里只多写它没有的语言、没有的句子。两边都有的，以这里为准。 */
export const MESSAGES = { en: { ...Hub.MESSAGES.en, ...en }, zh: { ...Hub.MESSAGES.zh, ...zh } };
/** 有这种语言就用，没有就用英文。zh-CN 这样带地区的写法也认。 */
export const spoken = (language) => { const [name] = String(language ?? '').toLowerCase().split(/[-_]/); return Object.hasOwn(MESSAGES, name) ? name : 'en'; };

/** 和人类说话用哪种语言。said：人类说过的话，新的在前。还没说过话的用 fallback。 */
export const languageFor = (said, fallback) => spoken(languageOf(said) ?? (said.length > 0 ? 'en' : fallback));

/** 一句话：名字加参数。参数里还可以有别的句子，一起写成同一种语言。普通文字原样返回。 */
export const msg = (say, args = {}) => ({ say, ...args });
export function render(value, language = 'en') {
	if (Array.isArray(value)) return value.map((one) => render(one, language));
	if (value === null || typeof value !== 'object') return value;
	const { say, ...args } = value, rest = Object.fromEntries(Object.entries(args).map(([key, one]) => [key, render(one, language)]));
	return say === undefined ? rest : MESSAGES[spoken(language)][say](rest);
}

/** 要给人类看的错误：message 是英文，program 里是名字和参数，外层可以换成人类的语言。 */
export class Problem extends Error { constructor(what) { super(render(what)); this.what = what; } }
/** 出错的原因，用指定的语言写出来。别处来的错误没有翻译，原样给。 */
export const reasonOf = (error, language) => error?.what ? render(error.what, language) : error?.message ?? String(error);
