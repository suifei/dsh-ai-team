/**
 * 把协同核心接到插件的项目上。
 * 账本继续保存对话、成员和项目设置；任务、目标、审查、执行全部在核心里。两边只通过这里交换三样东西：
 * 人类发言 → 核心；核心要告诉人类的话 → 对话；任务状态 → 界面（只读投影）。
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Project } from '#core';
import { teamIntegrationBranch } from '../host/git-workspace.js';
import { earlierTasks, previousBoard, unfinished } from './earlier.js';
import { isQaMember } from '../domain/member-profile.js';
import { normalizeAttachments } from '../domain/rich-message.js';
import { aboutMember, skillPages } from './member-about.js';
import { answerText, brief, inboxOf, leafOf, noticeId, projectTasks } from './project-view.js';
import { createDshLibrary, createDshSession, fileOf, hostFiles } from './session.js';
import { eventsOf, turnsOf } from './task-records.js';

const LANGUAGE = 'zh';                                               // 界面是中文的，人类还没说过话时用中文
const DEFAULT_GOAL = '把事交给团队';
const SETUP = 'core:setup';                                            // 开工前程序说的话都带这个标记
const GONE = new Set(['retired', 'archived']), HUMAN = 'mem_human';

export function createCoreHost({ service, diag, opened = async () => {}, closed = async () => {}, onChange = () => {}, held = () => false, limit = () => null, skills = async () => [], home, dshHome }) {
	const cores = new Map();                                             // 项目编号 → { project, root, version, cache }
	let disposed = false;
	const recordOf = (runtime) => runtime.service.ledger.state.projects?.[runtime.id];
	const rootOf = (runtime) => (recordOf(runtime)?.workspacePath ?? '').trim();

	const teamOf = (runtime) => { const seen = new Set(); return Object.values(runtime.service.ledger.state.members ?? {}).filter((member) => member.kind === 'agent' && !GONE.has(member.status) && member.leftTeamAt == null && !seen.has(member.name) && seen.add(member.name)); };
	/** 负责人是 PMO，职责或岗位是 QA 的是 QA，其余是工程师。没单独配模型的用宿主默认模型。 */
	function roster(runtime) {
		const owner = recordOf(runtime)?.ownerMemberId, fallback = service('agentDefaultModel')?.currentSelection?.() ?? {};
		const row = (member) => {
			const own = member.config ?? {}, main = own.provider && own.model ? { provider: own.provider, model: own.model, reasoningEffort: own.reasoningEffort, maxTokens: own.maxTokens } : { provider: fallback.provider, model: fallback.model, reasoningEffort: fallback.reasoningEffort };
			return { name: member.name, post: member.role, about: async () => aboutMember(member, await skills(runtime, member)), preset: own.preset, models: [main] };
		};
		const members = teamOf(runtime);
		const lead = members.find((member) => member.id === owner);
		return { pmo: lead ? row(lead) : null, qas: members.filter((member) => member !== lead && isQaMember(member)).map(row), agents: members.filter((member) => member !== lead && !isQaMember(member)).map(row) };
	}

	/** 以负责人的名义写进对话。人类的回复也在这条对话里。没写成就抛出去，核心会再给一次。 */
	async function tell(runtime, body, { setup, answers, id, options }) {
		const authorId = recordOf(runtime)?.ownerMemberId;
		if (!authorId) throw new Error('The project has no owner to speak for');
		await runtime.ledger.append({ type: 'stream/posted', actor: { kind: 'agent', memberId: authorId }, projectId: runtime.id, payload: { kind: 'milestone', authorId, body, ...(setup ? { refs: [SETUP] } : {}), ...(options ? { setupOptions: options } : {}), ...(answers ? { answers: answers.map(String) } : {}), ...(id ? { notice: id } : {}), at: Date.now() } });
	}

	/** 核心第一次接管这个项目时要的：以前的对话、创建项目时写的目标、旧版本里没做完的任务、是不是停着。 */
	function history(runtime) {
		const { state } = runtime.service.ledger, now = recordOf(runtime), goal = now?.goal?.trim() ?? '';
		// 准备阶段的第一句可能在程序提问之前（旧项目的第一次新交办）。不按旧任务更新时间猜。
		const events = runtime.ledger.events, since = events.findLastIndex(event => event.type === 'project/workspace-changed');
		const withdrawn = new Set(events.filter(event => event.type === 'stream/withdrawn').map(event => event.payload.messageId));
		// 界面只留最近 500 条，恢复必须看完整账本。换过工作目录，旧目录里的话只当背景。
		const rows = [];
		for (const [at, event] of events.entries()) {
			const row = event.payload;
			if (event.type !== 'stream/posted' || event.projectId !== runtime.id || withdrawn.has(event.id) || !row.body) continue;
			const human = row.kind === 'human_message' && event.actor.kind === 'human';
			rows.push({ who: human ? 'human' : 'team', text: row.body, ref: event.id, files: normalizeAttachments(row.attachments).map(fileOf), at: event.at,
				direct: !row.coreFollowup && !row.parentEventId && !row.taskIds?.length && !row.mentions?.length,
				setup: row.refs?.includes(SETUP) === true, options: row.setupOptions, pending: human && at > since && row.coreInput === 'setup', replay: human && at > since && row.coreInput === 'live' });
		}
		return {
			rows,
			goal: goal === DEFAULT_GOAL ? '' : goal, stopped: now?.runState === 'stopped',
			lastNumber: Object.values(state.tasks ?? {}).reduce((n, row) => Math.max(n, row.number ?? 0), 0),
			...(now?.integrationCheck || Object.values(state.tasks ?? {}).some((task) => task.gitAttempt) ? { branch: teamIntegrationBranch(runtime.id) } : {}),
		};
	}

	function create(runtime, root) {
		const core = { root, version: 0, cache: null }, live = new Set(), log = (row) => diag.append({ ...row, projectId: runtime.id }), presetOf = (name) => { const { pmo, agents, qas } = roster(runtime); return [pmo, ...agents, ...qas].find((member) => member?.name === name)?.preset; };
		const library = createDshLibrary({ service, root, live }), pages = async () => { const rows = await library.pages(); return [...rows, ...skillPages(rows, (await Promise.all(teamOf(runtime).map((member) => skills(runtime, member)))).flat())]; };
		const session = createDshSession({ service, log, live, opened: (spec, sessionId) => opened(runtime, spec, sessionId), closed: (spec, sessionId) => closed(runtime, sessionId) });
		core.project = new Project({
			root, home, language: LANGUAGE, offLimits: hostFiles(dshHome), held, limit, log, roster: () => roster(runtime), history: () => history(runtime), tell: (text, about) => tell(runtime, text, about),
			session: (spec) => session({ ...spec, preset: presetOf(spec.member) }), library: { ...library, pages, earlier: () => earlierTasks(runtime), standing: () => Object.values(runtime.service.ledger.state.memory ?? {}).map((row) => ({ ...row, time: row.updatedAt })) },
			changed: () => { core.version += 1; onChange(runtime); },
		});
		if (recordOf(runtime)?.status === 'archived') void core.project.rest();
		runtime.service.overlay = (state) => overlay(core, state, runtime.id);
		return core;
	}

	/** 目录定了才有核心。没定之前说的话都在账本里，开工时一起交过去。 */
	function ensure(runtime, fresh = false) {
		const root = rootOf(runtime);
		if (disposed || root === '') return Promise.resolve(false);
		if (!cores.has(runtime.id)) cores.set(runtime.id, create(runtime, root));
		// 升级时，归档、停用、已结束的旧项目保持原样。只建内存里的入口，等人类说话才写项目目录。
		const project = cores.get(runtime.id).project, record = recordOf(runtime), { state } = runtime.ledger;
		if (!fresh && !existsSync(join(root, '.ai-team', 'hub.db'))) {
			if (record.status === 'archived' || record.runState === 'stopped') return Promise.resolve(false);
			const last = state.stream?.at(-1), asked = last?.kind === 'human_message' && Date.now() - last.at < 86_400_000;
			const scheduled = Object.values(state.timers ?? {}).some(row => row.status === 'scheduled') || Object.values(state.outbox ?? {}).some(row => row.status === 'pending') || Object.keys(state.pendingDecisionReplies ?? {}).length;
			if (!asked && !scheduled && !last?.refs?.includes(SETUP) && !Object.values(state.tasks ?? {}).some(unfinished)) return Promise.resolve(false);
		}
		return project.open();
	}

	/** 人类点了谁的名、挑了哪几条任务、接着哪一句说的：他自己没写出来的，替他说明。 */
	function pointing(runtime, { body = '', mentions = [], taskIds = [], parentEventId }) {
		const { members, stream } = runtime.service.ledger.state, { tasks } = runtime.service.state, names = mentions.map((id) => members?.[id]?.name).filter((name) => name && !body.includes(name));
		const about = taskIds.map((id) => tasks?.[id]).filter((task) => task && !new RegExp(`[#＃]${task.number}(?!\\w)`).test(body)).map((task) => leafOf(task.id) === null ? `the earlier task “${task.title}”` : `#${task.number}`), said = parentEventId && stream?.find((row) => row.id === parentEventId)?.body;
		return [names.map((name) => `@${name}`).join(' '), about.length > 0 ? `(about ${about.join(', ')})` : '', said ? `(in reply to “${brief(said)}”)` : ''].filter(Boolean).join('\n');
	}

	/** 账本事件只关心三类：人类发言、启停、成员和目录变化。 */
	function observe(runtime, event) {
		const project = cores.get(runtime.id)?.project;
		if (event.type === 'project/workspace-changed') { void close(runtime.id).then(() => ensure(runtime, true)); return; }
		if (!project) return;
		if (event.type === 'stream/posted' && event.actor?.kind === 'human' && event.payload?.kind === 'human_message' && !event.payload.coreFollowup) {
			void project.say(event.payload.body ?? '', { files: normalizeAttachments(event.payload.attachments).map(fileOf), note: pointing(runtime, event.payload), ref: event.id });
		} else if (event.type === 'project/archived') {
			if (recordOf(runtime)?.status === 'archived') void project.rest();
			else { void project.open(); void project.start(); }
		} else if (event.type === 'project/run-state') {
			if (event.payload.runState === 'stopped') void project.halt();
			else { void project.open(); void project.proceed(); }
		} else if (['timer/saved', 'notification/saved', 'inbox/resolved'].includes(event.type) && !project.ready) void ensure(runtime);
		else if (/^(member|project)\//.test(event.type)) project.look();
	}

	function overlay(core, state, projectId) {
		if (core.cache?.seq === state.lastSeq && core.cache.version === core.version) return core.cache.value;       // 账本会原地更新状态对象，只能按序号判断
		const { version } = core, view = core.project.view(), { tasks, threads } = projectTasks(view, state.members ?? {}, state.projects?.[projectId]?.ownerMemberId);
		const members = Object.fromEntries(Object.entries(state.members ?? {}).map(([id, member]) => {
			if (!view.ready || member.kind !== 'agent' || GONE.has(member.status)) return [id, member];
			const own = view.sessions.filter((row) => row.member === member.name), live = own.find((row) => row.running), session = live ?? own[0];      // 新的在前。同时有几个的，点进去看最后开的那个
			return [id, { ...member, coreWorking: live !== undefined, status: live ? 'running' : 'idle', ...(session ? { coreSessionId: session.ref } : {}) }];
		}));
		const value = { ...state, core: { ready: view.ready, waiting: view.waiting, load: core.project.load }, queue: view.queue, inbox: { ...state.inbox, ...inboxOf(view, state.humanMemberId ?? HUMAN) }, members, tasks: { ...previousBoard(state.tasks, view.tasks.length > 0), ...tasks }, threads: { ...state.threads, ...threads }, projects: { ...state.projects, [projectId]: { ...state.projects[projectId], ...(view.ready ? { runState: view.paused === 'human' ? 'stopped' : 'running' } : {}) } } };
		core.cache = { seq: state.lastSeq, version, value };
		return value;
	}

	/** 每条任务的经过和全部会话的用量，写成账本的样子，给统计和历史页用。还没开工的是空的。 */
	function records(runtime) {
		const project = cores.get(runtime.id)?.project, { state } = runtime.service;
		return project?.ready ? { events: project.view().tasks.flatMap((row) => eventsOf(project.task(row.id), state, runtime.id)), turns: turnsOf(project.sessions()) } : { events: [], turns: [] };
	}

	/** 一条任务的经过和它开过的会话。不是核心的任务返回 null。@param {string} id 界面里的编号 */
	function story(runtime, id) {
		const project = cores.get(runtime.id)?.project, leaf = leafOf(id), row = project && leaf !== null ? project.task(leaf) : null;
		return row && { events: eventsOf(row, runtime.service.state, runtime.id), sessions: row.sessions.map(({ task, ...one }) => one) };
	}

	/** 人类回答一件等着他的事。已经不等了（他说过话了、换了新提案）返回 null，否则返回他要说的话。@param {string} id 收件箱里的编号 */
	function answer(runtime, id, text) {
		const row = cores.get(runtime.id)?.project.view().waiting.find((one) => noticeId(one.id) === id);
		return row ? answerText(row, text) : null;
	}

	/**
	 * 到点的跟进；升级以前问过的事，人类现在才回答的。都当成人类说的话交给负责人，排队处理。
	 * 主对话、核心队列、送达回执分开落盘。重试沿用同一条主对话的编号和正文；核心按编号去重，入队成功才写回执。
	 */
	async function due(runtime, { key, reason, memberId, timerId, decisionId }) {
		const { state } = runtime.service, { ledger } = runtime, name = state.members?.[memberId]?.name, item = state.inbox?.[decisionId], authorId = runtime.service.humanId();
		const body = reason === 'scheduled_followup' ? `（定时跟进 ${timerId}${name ? `，请 ${name} 来做` : ''}）${state.timers?.[timerId]?.body ?? ''}` : `关于“${brief(item?.ref?.title || item?.ref?.questions?.[0]?.text || '')}”：${item?.decision?.body ?? ''}`;
		const project = cores.get(runtime.id)?.project;
		if (!project?.ready || ledger.events.some(event => event.type === 'wake/delivered' && event.payload.planKey === key)) return;
		const posted = ledger.events.find(event => event.type === 'stream/posted' && event.correlationId === key)
			?? await ledger.append({ type: 'stream/posted', actor: { kind: 'human', memberId: authorId }, projectId: runtime.id, correlationId: key, payload: { kind: 'human_message', authorId, body, coreFollowup: true, at: Date.now() } });
		const accepted = await project.say(posted.payload.body, { ref: posted.id, direct: false });
		if (!accepted || accepted === 'failed' || accepted === 'setup') return;
		await ledger.append({ type: 'wake/delivered', actor: { kind: 'system' }, projectId: runtime.id, payload: { planKey: key, memberId, reason, ...(decisionId ? { decisionId } : {}) } });
	}

	/** 排着队的一句，人类不要了。已经轮到了就来不及，返回 false。@param {number} id view().queue 里的编号 */
	async function withdraw(runtime, id) {
		const { project } = cores.get(runtime.id) ?? {}, row = project?.view().queue.find((one) => one.id === id);
		if (!row || !await project.withdraw(id)) return false;
		if (row.ref) await runtime.ledger.append({ type: 'stream/withdrawn', actor: { kind: 'human', memberId: runtime.service.humanId() }, projectId: runtime.id, payload: { messageId: row.ref } });
		return true;
	}

	async function close(id) {
		const core = cores.get(id);
		cores.delete(id);
		await core?.project.close();
	}
	return { ensure, observe, records, story, answer, due, withdraw, close, get: (id) => cores.get(id)?.project, closeAll: async () => { disposed = true; await Promise.all([...cores.keys()].map(close)); } };
}
