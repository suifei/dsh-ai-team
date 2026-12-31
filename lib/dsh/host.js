/**
 * 把协同核心接到插件的项目上。
 * 账本继续保存对话、成员和项目设置；任务、目标、审查、执行全部在核心里。两边只通过这里交换三样东西：
 * 人类发言 → 核心；核心要告诉人类的话 → 对话；任务状态 → 界面（只读投影）。
 */
import { Project } from '#core';
import { isQaMember } from '../domain/member-profile.js';
import { normalizeAttachments } from '../domain/rich-message.js';
import { projectTasks } from './project-view.js';
import { createDshLibrary, createDshSession, fileOf, hostFiles } from './session.js';

const LANGUAGE = 'zh';                                               // 界面是中文的，人类还没说过话时用中文
const DEFAULT_GOAL = '把事交给团队';
const SETUP = 'core:setup';                                            // 开工前程序说的话都带这个标记
const GONE = new Set(['retired', 'archived']);

export function createCoreHost({ service, diag, opened = async () => {}, closed = async () => {}, onChange = () => {}, held = () => false, home, dshHome }) {
	const cores = new Map();                                             // 项目编号 → { project, root, version, cache }
	let disposed = false;
	const recordOf = (runtime) => runtime.service.ledger.state.projects?.[runtime.id];
	const rootOf = (runtime) => (recordOf(runtime)?.workspacePath ?? '').trim();

	/** 负责人是 PMO，职责或岗位是 QA 的是 QA，其余是工程师。没单独配模型的用宿主默认模型。 */
	function roster(runtime) {
		const state = runtime.service.ledger.state, owner = recordOf(runtime)?.ownerMemberId, seen = new Set(), fallback = service('agentDefaultModel')?.currentSelection?.() ?? {};
		const row = (member) => {
			const own = member.config ?? {}, main = own.provider && own.model ? { provider: own.provider, model: own.model, reasoningEffort: own.reasoningEffort, maxTokens: own.maxTokens } : { provider: fallback.provider, model: fallback.model, reasoningEffort: fallback.reasoningEffort };
			return { name: member.name, preset: own.preset, models: [main] };
		};
		const members = Object.values(state.members ?? {}).filter((member) => member.kind === 'agent' && !GONE.has(member.status) && member.leftTeamAt == null && !seen.has(member.name) && seen.add(member.name));
		const lead = members.find((member) => member.id === owner);
		return { pmo: lead ? row(lead) : null, qas: members.filter((member) => member !== lead && isQaMember(member)).map(row), agents: members.filter((member) => member !== lead && !isQaMember(member)).map(row) };
	}

	/** 以负责人的名义写进对话。人类的回复也在这条对话里。没写成就抛出去，核心会再给一次。 */
	async function tell(runtime, body, { setup, answers }) {
		const authorId = recordOf(runtime)?.ownerMemberId;
		if (!authorId) throw new Error('The project has no owner to speak for');
		await runtime.ledger.append({ type: 'stream/posted', actor: { kind: 'agent', memberId: authorId }, projectId: runtime.id, payload: { kind: 'milestone', authorId, body, ...(setup ? { refs: [SETUP] } : {}), ...(answers ? { answers: answers.map(String) } : {}), at: Date.now() } });
	}

	/** 核心第一次接管这个项目时要的：以前的对话、创建项目时写的目标、旧版本里没做完的任务、是不是停着。 */
	function history(runtime) {
		const { state } = runtime.service.ledger, now = recordOf(runtime), goal = now?.goal?.trim() ?? '';
		return {
			rows: (state.stream ?? []).filter((row) => row.projectId === runtime.id && row.body).map((row) => ({ who: row.kind === 'human_message' ? 'human' : 'team', text: row.body, files: row.attachments?.map(fileOf), at: row.at, setup: row.refs?.includes(SETUP) === true })),
			goal: goal === DEFAULT_GOAL ? '' : goal, stopped: now?.runState === 'stopped',
			leftovers: Object.values(state.tasks ?? {}).filter((task) => task.tombstone !== true && ['pending', 'in_progress', 'pending_acceptance'].includes(task.status)).map((task) => task.title),
		};
	}

	function create(runtime, root) {
		const core = { root, version: 0, cache: null }, live = new Set(), log = (row) => diag.append({ ...row, projectId: runtime.id }), presetOf = (name) => { const { pmo, agents, qas } = roster(runtime); return [pmo, ...agents, ...qas].find((member) => member?.name === name)?.preset; };
		const session = createDshSession({ service, log, live, opened: (spec, sessionId) => opened(runtime, spec, sessionId), closed: (spec, sessionId) => closed(runtime, sessionId) });
		core.project = new Project({
			root, home, language: LANGUAGE, offLimits: hostFiles(dshHome), held, log, roster: () => roster(runtime), history: () => history(runtime), tell: (text, about) => tell(runtime, text, about),
			session: (spec) => session({ ...spec, preset: presetOf(spec.member) }), library: { ...createDshLibrary({ service, root, live }), standing: () => Object.values(runtime.service.ledger.state.memory ?? {}).map((row) => ({ ...row, time: row.updatedAt })) },
			changed: () => { core.version += 1; onChange(runtime); },
		});
		if (recordOf(runtime)?.status === 'archived') void core.project.rest();
		runtime.service.overlay = (state) => core.project.ready ? overlay(core, state, runtime.id) : state;
		return core;
	}

	/** 目录定了才有核心。没定之前说的话都在账本里，开工时一起交过去。 */
	function ensure(runtime) {
		const root = rootOf(runtime);
		if (disposed || root === '') return Promise.resolve(false);
		if (!cores.has(runtime.id)) cores.set(runtime.id, create(runtime, root));
		return cores.get(runtime.id).project.open();
	}

	/** 账本事件只关心三类：人类发言、启停、成员和目录变化。 */
	function observe(runtime, event) {
		const project = cores.get(runtime.id)?.project;
		if (event.type === 'project/workspace-changed') { void close(runtime.id).then(() => ensure(runtime)); return; }
		if (!project) return;
		if (event.type === 'stream/posted' && event.actor?.kind === 'human' && event.payload?.kind === 'human_message') {
			const text = event.payload.body ?? '', names = (event.payload.mentions ?? []).map((id) => runtime.service.ledger.state.members?.[id]?.name).filter((name) => name && !text.includes(name));
			void project.say(text, { files: normalizeAttachments(event.payload.attachments).map(fileOf), note: names.map((name) => `@${name}`).join(' '), ref: event.id });
		} else if (event.type === 'project/archived') void (recordOf(runtime)?.status === 'archived' ? project.rest() : project.start());
		else if (event.type === 'project/run-state') void (event.payload.runState === 'stopped' ? project.halt() : project.proceed());
		else if (/^(member|project)\//.test(event.type)) project.look();
	}

	function overlay(core, state, projectId) {
		if (core.cache?.seq === state.lastSeq && core.cache.version === core.version) return core.cache.value;       // 账本会原地更新状态对象，只能按序号判断
		const { version } = core, view = core.project.view(), { tasks, threads } = projectTasks(view, state.members ?? {}, state.projects?.[projectId]?.ownerMemberId);
		const members = Object.fromEntries(Object.entries(state.members ?? {}).map(([id, member]) => {
			if (member.kind !== 'agent' || GONE.has(member.status)) return [id, member];
			const own = view.sessions.filter((row) => row.member === member.name), live = own.find((row) => row.running), session = live ?? own[0];      // 新的在前。同时有几个的，点进去看最后开的那个
			return [id, { ...member, coreWorking: live !== undefined, status: live ? 'running' : 'idle', ...(session ? { coreSessionId: session.ref } : {}) }];
		}));
		const value = { ...state, queue: view.queue, members, tasks: { ...state.tasks, ...tasks }, threads: { ...state.threads, ...threads }, projects: { ...state.projects, [projectId]: { ...state.projects[projectId], runState: view.paused === 'human' ? 'stopped' : 'running' } } };
		core.cache = { seq: state.lastSeq, version, value };
		return value;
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
	return { ensure, observe, withdraw, close, get: (id) => cores.get(id)?.project, closeAll: async () => { disposed = true; await Promise.all([...cores.keys()].map(close)); } };
}
