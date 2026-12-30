/**
 * 把协同核心接到插件的项目上。
 * 账本继续保存对话、成员和项目设置；任务、目标、审查、执行全部在任务中心。两边只通过这里交换三样东西：
 * 人类发言 → 核心；核心要告诉人类的话 → 对话；任务状态 → 界面（只读投影）。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isQaMember } from '../domain/member-profile.js';
import { normalizeAttachments } from '../domain/rich-message.js';
import { loadConfig } from './config.js';
import { createDshLibrary, createDshSession } from './dsh.js';
import { Engine } from './engine.js';
import { projectTasks } from './project-view.js';
import { initRepo, inspect, previewInit } from './repo.js';

const CREATE = /^\s*(?:创建仓库|同意创建|确认创建|创建)\s*[。.!！]*\s*$/;
const DEFAULT_GOAL = '把事交给团队';
const SETUP = 'core:setup';                                            // 开工前程序说的话都带这个标记
const GONE = new Set(['retired', 'archived']);

export function createCoreHost({ service, diag, opened = async () => {}, closed = async () => {}, onChange = () => {}, held = () => false, home }) {
	const cores = new Map(), opening = new Map(), posting = new Set();
	let disposed = false;
	const project = (runtime) => runtime.service.ledger.state.projects?.[runtime.id];
	const rootOf = (runtime) => (project(runtime)?.workspacePath ?? '').trim();

	/** 负责人是 PMO，职责或岗位是 QA 的是 QA，其余是工程师。没单独配模型的用宿主默认模型。 */
	function roster(runtime, config) {
		const state = runtime.service.ledger.state, owner = project(runtime)?.ownerMemberId, seen = new Set(), fallback = service('agentDefaultModel')?.currentSelection?.() ?? {};
		const row = (member, role) => {
			const own = member.config ?? {}, main = own.provider && own.model ? { provider: own.provider, model: own.model, reasoningEffort: own.reasoningEffort, maxTokens: own.maxTokens } : { provider: fallback.provider, model: fallback.model, reasoningEffort: fallback.reasoningEffort };
			return { name: member.name, id: member.id, models: config.roles[role].models ?? [main], preset: own.preset };
		};
		const members = Object.values(state.members ?? {}).filter((member) => member.kind === 'agent' && !GONE.has(member.status) && member.leftTeamAt == null && !seen.has(member.name) && seen.add(member.name));
		const lead = members.find((member) => member.id === owner);
		return {
			pmo: lead ? row(lead, 'pmo') : null,
			qas: members.filter((member) => member !== lead && isQaMember(member)).map((member) => row(member, 'qa')),
			agents: members.filter((member) => member !== lead && !isQaMember(member)).map((member) => row(member, 'agent')),
		};
	}

	/** 以负责人的名义写进对话。人类的回复也在这条对话里。 */
	const post = (runtime, body) => {
		const authorId = project(runtime)?.ownerMemberId;
		if (!authorId || disposed) return Promise.resolve();
		const sent = runtime.ledger.append({ type: 'stream/posted', actor: { kind: 'agent', memberId: authorId }, projectId: runtime.id, payload: { kind: 'milestone', authorId, body, ...(cores.get(runtime.id)?.engine ? {} : { refs: [SETUP] }), at: Date.now() } })
			.catch((error) => diag.append({ ev: 'core.post.fail', projectId: runtime.id, message: error?.message ?? String(error) })).finally(() => posting.delete(sent));
		posting.add(sent);
		return sent;
	};

	async function open(runtime) {
		const root = rootOf(runtime), core = cores.get(runtime.id) ?? { live: new Map(), last: new Map(), version: 0 };      // live：正在跑的会话 → 成员，一个成员可以同时做几条任务；last：成员 → 最近一次会话
		cores.set(runtime.id, core);
		if (core.engine || core.closed || root === '') return core;
		const config = loadConfig(root, home), probe = await inspect(root, config.main || undefined);
		if (!probe.ready) {
			if (core.waiting !== probe.code) { core.waiting = probe.code; await post(runtime, await advice(root, probe)); }
			return core;
		}
		core.waiting = null;
		const byName = (name) => { const { pmo, agents, qas } = roster(runtime, config); return [pmo, ...agents, ...qas].find((member) => member?.name === name); };
		const session = createDshSession({
			service, log: (row) => diag.append({ ...row, projectId: runtime.id }), patience: config.retry_minutes * 60_000,
			opened: async (spec, sessionId) => { const member = byName(spec.member); if (member) { core.live.set(sessionId, member.id); core.last.set(member.id, sessionId); const { hub } = core.engine; hub.tx(() => hub.set('last_sessions', Object.fromEntries(core.last))); } touch(); await opened(runtime, spec, sessionId); },
			closed: async (spec, sessionId) => { core.live.delete(sessionId); touch(); await closed(runtime, sessionId); },
		});
		const touch = () => { core.version += 1; onChange(runtime); };
		const engine = await Engine.open({ root, main: probe.main, home, config, session: (spec) => session({ ...spec, preset: byName(spec.member)?.preset }), library: { ...createDshLibrary({ service, root }), standing: () => Object.values(runtime.service.ledger.state.memory ?? {}) }, roster: () => roster(runtime, config), held, log: (row) => diag.append({ ...row, projectId: runtime.id }) });
		if (core.closed) { await engine.stop(); return core; }
		core.engine = engine;
		for (const [id, sessionId] of Object.entries(engine.hub.get('last_sessions') ?? {})) core.last.set(id, sessionId);       // 重启后成员历史照样打得开
		const kick = engine.hub.onChange;
		engine.hub.onChange = () => { kick(); touch(); queueMicrotask(() => drain(runtime, core)); };
		runtime.service.overlay = (state) => overlay(core, state, runtime.id);
		if (!engine.hub.get('adopted')) core.goal = adopt(runtime, engine, probe.main, core.pending ?? []);
		flush(core);
		if (project(runtime)?.status !== 'archived') engine.start();
		drain(runtime, core);
		diag.append({ ev: 'core.open', projectId: runtime.id, root, main: probe.main });
		touch();
		return core;
	}

	/** 第一次接管：带上之前的对话当背景。还没人回应过的新项目，先把创建时写的目标交给 PMO；用户停掉的项目保持停止。pending 是开工前就说了、还没处理的话。返回交给 PMO 的目标。 */
	function adopt(runtime, engine, main, pending) {
		// 建仓库、选主分支的一问一答，程序已经处理完，不是给 PMO 的话
		const settled = (row) => row.refs?.includes(SETUP) || (row.kind === 'human_message' && (CREATE.test(row.body) || row.body.trim() === main));
		const { state } = runtime.service.ledger, { hub } = engine, now = project(runtime), talk = (state.stream ?? []).filter((row) => row.projectId === runtime.id && row.body && !settled(row));
		// 开工前重启过，内存里的 pending 会丢：账本里最后几句还没人回应的话补回来
		const unanswered = pending.length > 0 ? [] : talk.slice(talk.findLastIndex((row) => row.kind !== 'human_message') + 1).filter((row) => Date.now() - row.at < 24 * 3600_000);
		for (const row of talk) if (!unanswered.includes(row) && !pending.some((said) => said.text === row.body)) hub.recall(row.kind === 'human_message' ? '人类' : '团队', row.body, row.attachments, row.at);
		const old = Object.values(state.tasks ?? {}).filter((task) => task.tombstone !== true && ['pending', 'in_progress', 'pending_acceptance'].includes(task.status));
		if (old.length > 0) hub.recall('系统', `旧版本里没做完的任务，仅供参考，没有自动迁移：\n${old.slice(0, 40).map((task) => `- ${task.title}`).join('\n')}`);
		if (now?.runState === 'stopped') hub.pause({ byHuman: true });
		const goal = now?.goal?.trim(), said = [...talk.map((row) => row.body), ...pending.map((row) => row.text)];               // “创建并开工”会把目标当第一句话再发一遍
		const fresh = goal && goal !== DEFAULT_GOAL && old.length === 0 && talk.every((row) => row.kind === 'human_message') && !said.some((text) => text.includes(goal));
		if (fresh) hub.hear(`项目目标：${goal}`);
		for (const row of unanswered) hub.hear(row.body, 'new', row.attachments);
		hub.tx(() => hub.set('adopted', true));
		return fresh ? goal : null;
	}

	/** 核心要说的话写进对话。“交付”只是信号，内容已经在 PMO 的回复里。 */
	function drain(runtime, core) {
		if (core.closed || core.draining) return;
		core.draining = true;
		try { for (const row of core.engine.hub.takeNotices()) if (row.kind !== 'delivered') void post(runtime, row.text); } finally { core.draining = false; }
	}

	async function advice(root, probe) {
		if (probe.code === 'NO_REPO' || probe.code === 'NO_COMMIT') {
			const files = probe.code === 'NO_REPO' ? await previewInit(root) : [];
			return `${probe.message}。团队的隔离和合并都靠本地 git，没有仓库不能开工。\n${files.length > 0 ? `首次提交会包含这 ${files.length} 个文件，请先确认里面没有密钥和大文件：\n${files.slice(0, 40).map((file) => `- ${file}`).join('\n')}${files.length > 40 ? `\n- 其余 ${files.length - 40} 个` : ''}\n\n` : ''}回复“创建仓库”，我来创建并完成首次提交。`;
		}
		if (probe.code === 'NO_MAIN') return `${probe.message}。现有分支：${probe.branches.join('、')}。请回复主分支的名字。`;
		return `${probe.message}。处理好之后，在这里说一声，我再检查一次。`;
	}

	/** 还没开工时，人类的话先用来解决仓库问题。其余的先记下，开工后交给 PMO。逐条排队，连着说几句也不会错。 */
	async function prepare(runtime, core, text, files) {
		const root = rootOf(runtime), before = core.waiting;
		if (core.engine) { core.engine.say(text, files); return; }
		if ((before === 'NO_REPO' || before === 'NO_COMMIT') && CREATE.test(text)) { await initRepo(root); core.waiting = null; }
		else if (before === 'NO_MAIN' && (await inspect(root)).branches?.includes(text.trim())) {
			const dir = join(root, '.ai-team'), file = join(dir, 'config.yaml');
			mkdirSync(dir, { recursive: true });
			writeFileSync(file, `${existsSync(file) ? `${readFileSync(file, 'utf8').trimEnd()}\n` : ''}main: ${JSON.stringify(text.trim())}\n`);
			core.waiting = null;
		} else (core.pending ??= []).push({ text, files });
		await ensure(runtime);
		flush(core);
		if (!core.engine && before && core.waiting === before) await post(runtime, `已记下，开工后处理。${before === 'NO_REPO' || before === 'NO_COMMIT' ? '现在还差一步：回复“创建仓库”。' : before === 'NO_MAIN' ? '现在还差一步：回复主分支的名字。' : 'git 的问题还没解决，处理好再说一声。'}`);
	}
	const flush = (core) => { if (core.engine) for (const { text, files } of core.pending?.splice(0) ?? []) core.engine.say(text, files); };

	function ensure(runtime) {
		if (disposed) return Promise.resolve(undefined);
		const pending = opening.get(runtime.id) ?? Promise.resolve();
		const next = pending.then(() => open(runtime)).catch((error) => {
			diag.append({ ev: 'core.open.fail', projectId: runtime.id, message: error?.message ?? String(error) });
			void post(runtime, `团队没能开工：${error?.message ?? error}`);
			return cores.get(runtime.id);
		});
		opening.set(runtime.id, next);
		return next;
	}

	/** 账本事件只关心三类：人类发言、启停、成员和目录变化。 */
	function observe(runtime, event) {
		const core = cores.get(runtime.id);
		if (!core) return;
		if (event.type === 'stream/posted' && event.actor?.kind === 'human' && event.payload?.kind === 'human_message') {
			const files = normalizeAttachments(event.payload.attachments), names = (event.payload.mentions ?? []).map((id) => runtime.service.ledger.state.members?.[id]?.name).filter(Boolean);
			const text = [event.payload.body, names.length > 0 ? `（点名：${names.join('、')}）` : ''].filter(Boolean).join('\n');
			if (core.engine) { const again = text.trim() === core.goal; core.goal = null; if (!again) core.engine.say(text, files); }      // “创建并开工”的那句目标可能在开工之后才到
			else core.queue = (core.queue ?? Promise.resolve()).then(() => prepare(runtime, core, text, files)).catch((error) => { diag.append({ ev: 'core.prepare.fail', projectId: runtime.id, message: error?.message ?? String(error) }); void post(runtime, `没有成功：${error?.message ?? error}`); });
		} else if (event.type === 'project/archived') { if (project(runtime)?.status === 'archived') void core.engine?.rest(); else core.engine?.start(); }
		else if (event.type === 'project/run-state' && core.engine) {
			if (event.payload.runState === 'stopped') { if (!core.engine.hub.paused) core.engine.halt(); } else if (core.engine.hub.paused === '人类叫停') core.engine.proceed();
		} else if (event.type === 'project/workspace-changed') void (core.engine ? close(runtime.id) : Promise.resolve()).then(() => ensure(runtime)).then(() => flush(core));
		else if (/^(member|project)\//.test(event.type)) core.engine?.kick();
	}

	function overlay(core, state, projectId) {
		const { cache } = core;
		if (cache && cache.seq === state.lastSeq && cache.version === core.version) return cache.value;       // 账本会原地更新状态对象，只能按序号判断
		const owner = state.projects?.[projectId]?.ownerMemberId, { tasks, threads } = projectTasks(core.engine.hub, state.members ?? {}, owner), paused = core.engine.hub.paused;
		const busy = new Map([...core.live].map(([sessionId, id]) => [id, sessionId]));      // 同时有几个的，点进去看最后开的那个
		const members = Object.fromEntries(Object.entries(state.members ?? {}).map(([id, member]) => {
			const session = busy.get(id) ?? core.last.get(id);
			return [id, member.kind !== 'agent' || GONE.has(member.status) ? member : { ...member, coreWorking: busy.has(id), status: busy.has(id) ? 'running' : 'idle', ...(session ? { coreSessionId: session } : {}) }];
		}));
		const value = { ...state, members, tasks: { ...state.tasks, ...tasks }, threads: { ...state.threads, ...threads }, projects: { ...state.projects, [projectId]: { ...state.projects[projectId], runState: paused === '人类叫停' ? 'stopped' : 'running' } } };
		core.cache = { seq: state.lastSeq, version: core.version, value };
		return value;
	}

	async function close(id) {
		const core = cores.get(id);
		if (!core) return;
		core.closed = true;
		cores.delete(id);
		await Promise.allSettled([core.queue, opening.get(id)]);
		await core.engine?.stop();
	}
	return { ensure, observe, close, get: (id) => cores.get(id), closeAll: async () => { disposed = true; await Promise.all([...cores.keys()].map(close)); await Promise.all(posting); } };
}
