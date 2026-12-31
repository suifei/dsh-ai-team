/** 插件接线用的最小宿主：HTTP 接口、账本、会话都走真的插件代码，模型由脚本扮演。 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../../index.js';
import { BASE, git, put } from '../../packages/core/test/kit.js';

/** 真宿主把会话里的每件事都存成 JSON：存不成原样的（值是 undefined 的字段、不是普通对象的），整个会话当场结束。这里一样严。 */
const kept = (value, what) => { assert.deepStrictEqual(JSON.parse(JSON.stringify(value)), value, `${what} 不能原样存成 JSON`); return value; };

/** 最小宿主：只实现新核心用到的那部分会话接口。 */
export function fakeHost(brains, sessions = []) {
	const routes = [], titles = new Map(), archived = [], listeners = {}; let disposer = null;
	const agents = {
		get: () => undefined, list: () => sessions.filter((row) => !row.disposed),
		async create({ sessionId, setup, meta, agentOptions, signal }) {
			const row = { sessionId, meta, agentOptions, tools: new Map(), guards: [], events: [], notes: [], system: '', disposed: false }; sessions.push(row);
			const listeners = [], emit = (type, data = {}) => { for (const listen of listeners) listen({ id: sessionId }, { type, data, time: Date.now() }); };
			let stopped = null, done = Promise.resolve();
			const scope = { on: (name, listen) => { if (name === 'session/event') listeners.push(listen); return () => {}; }, systemPrompt: { section: (part) => { row.system = part.text; row.exclusive = part.complete; } },
				tools: { register: (tool) => { kept({ description: tool.description, parameters: tool.parameters, schema: tool.output.schema }, `工具 ${tool.name}`); row.tools.set(tool.name, tool); }, restrict: (filter) => { row.allow = filter.allow; }, guard: (check) => { row.guards.push(check); }, getRegistration: (name) => ['bash', 'read', 'write', 'edit', 'glob', 'grep'].includes(name) ? {} : undefined } };
			const agent = { id: sessionId, session: { id: sessionId }, ctx: scope, cancel: (cause) => { stopped ??= cause; }, whenIdle: () => done, inject(message) { kept(message, '中途送进去的消息'); row.notes.push(message.content[0].text); }, followup(message) {
				kept(message, '开场消息');
				done = (async () => {
					const role = /You are an engineer on this team/.test(row.system) ? 'agent' : /You are a QA on this team/.test(row.system) ? 'qa' : 'pmo', brief = message.content[0].text; let concluded = false;
					row.role = role; row.brief = brief; row.attached = message.content.slice(1);
					const turn = (content) => { emit('step/start'); emit('assistant/message', { message: { content }, usage: { inputTokens: 100, cacheReadTokens: 400, outputTokens: 20 } }); emit('step/end'); };
					const s = { brief, notes: row.notes, cwd: meta.cwd, guard: (name, args) => row.guards.map((check) => check({ name, arguments: args })).find(Boolean), put: (files) => put(meta.cwd, files), async call(name, args = {}) { turn([]); if (stopped || signal?.aborted) throw new Error('stop'); const text = await row.tools.get(name).execute(args, { concludeTurn: () => { concluded = true; } }); emit('tool/result', { message: { content: [{ type: 'text', text }] } }); if (concluded) throw new Error('stop'); return text; } };
					let text = '';
					try { text = await brains[role](s) ?? ''; } catch (error) { if (error.message !== 'stop') row.error = error; }
					if (text) turn([{ type: 'text', text }]);
					emit('turn/end', { reason: { kind: stopped ? 'aborted' : 'completed' } });
				})();
			} };
			await setup(scope, agent);
			return { agent, dispose: async () => { row.disposed = true; } };
		},
	};
	const workspace = { sessionIds: [], attachSession: async (id) => { workspace.sessionIds.push(id); } };
	const known = (id) => sessions.some((row) => row.sessionId === id), sessionPersistence = { list: async () => [], stat: async (id) => known(id) ? { header: { id }, eventCount: 0 } : undefined, open: async (id) => ({ header: { id }, eventCount: 0, read: async () => ({ events: [] }), close: async () => {} }) };
	/** 选择题：brains.decide(开场消息) 返回选哪一项，没写的都是最后一项“都不是”。 */
	const llm = { listProviders: () => [], prepareCall: async (config) => ({ config, stream: async function* ({ messages: [{ content: [{ text }] }] }) { yield { type: 'text-delta', text: await brains.decide?.(text) ?? 'other' }; yield { type: 'finish', reason: { kind: 'stop' } }; } }) };
	const services = { llm, sessionPersistence, workspaceRegistry: { resolveByPath: async () => workspace, get archivedSessionIds() { return archived; }, archiveSession: async (id) => { if (!archived.includes(id)) archived.push(id); } }, agents, connection: { requestRejection: () => undefined }, webServer: { register: (route) => { routes.push(route); return () => {}; } },
		permissionPresets: { catalog: () => ({ defaultPreset: 'danger-full-access', options: [], defaultOptions: [] }), resolve: () => ({ sandbox: 'danger-full-access', approval: 'never' }) }, sandboxPolicy: { defaultMode: 'danger-full-access' },
		agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: '默认模型' }) }, sessions: { get: (id) => ({ id }), flush: async () => {} }, sessionTitle: { get: () => undefined, rename: (session, title) => titles.set(session.id, title) } };
	return { ctx: { effect: (work) => { disposer = work(); }, on: (name, listen) => { (listeners[name] ??= []).push(listen); return () => {}; }, get: (id) => services[id] }, emit: (name, ...args) => { for (const listen of listeners[name] ?? []) listen(...args); }, routes, titles, sessions, archived, workspace, dispose: () => disposer?.() };
}
export async function call(host, method, url, body) {
	let text = '', done; const finished = new Promise((resolve) => { done = resolve; });
	const res = { statusCode: 200, writableEnded: false, setHeader() {}, writeHead(code) { this.statusCode = code; return this; }, write(chunk) { text += chunk; return true; }, end(chunk) { if (chunk) text += chunk; this.writableEnded = true; done(); }, on() { return this; } };
	const req = { method, url: `/ai-team/api/${url}`, headers: { host: '127.0.0.1', 'content-type': 'application/json' }, on() { return this; }, async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)); } };
	await host.routes[0].handler(req, res); await finished;
	return { status: res.statusCode, body: JSON.parse(text) };
}

/** 起一套带插件的宿主，建好仓库，返回发命令和看界面的办法。 */
export async function desk(t, brains, { prepare = () => {}, config = {} } = {}) {
	const home = mkdtempSync(join(realpathSync(tmpdir()), 'ai-team-core-')), root = join(home, 'proj'), saved = { ...process.env }, all = [];
	Object.assign(process.env, { DSH_HOME: home, DSH_PROFILE: 'test', GIT_CONFIG_GLOBAL: join(home, 'gitconfig') });
	put(home, { gitconfig: '[user]\nname = 张三\nemail = zhang@example.com\n' }); mkdirSync(root); put(root, BASE); git(root, 'init', '-q', '-b', 'main'); git(root, 'add', '-A'); git(root, 'commit', '-qm', '初始'); prepare(root, home);
	const start = () => { const made = fakeHost(brains, all); apply(made.ctx, { diagLevel: 'off', coreHome: home, ...config }); return made; }; let host = start();
	t.after(async () => { await host.dispose(); for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]; Object.assign(process.env, saved); await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); });
	const send = async (type, payload = {}) => { const made = await call(host, 'POST', 'projects/prj_main/commands', { type, payload }); assert.equal(made.status, 200, JSON.stringify(made.body)); return made.body; }, state = async () => (await call(host, 'GET', 'bootstrap?project=prj_main')).body;
	const until = async (check, what) => { for (let n = 0; n < 1200; n += 1) { const now = await state(); if (check(now)) return now; const bad = all.find((row) => row.error); if (bad) throw bad.error; await new Promise((resolve) => setTimeout(resolve, 20)); } assert.fail(`等不到：${what}`); };
	await call(host, 'GET', 'health'); await send('project.workspace.update', { workspacePath: root });
	/** 关掉宿主再打开，项目还是那个项目。 */
	const reopen = async () => { await host.dispose(); host = start(); await call(host, 'GET', 'health'); };
	return { get host() { return host; }, reopen, home, root, all, send, state, until, said: (text) => (now) => now.stream.some((row) => row.body?.includes(text)), history: async (id) => (await call(host, 'GET', `projects/prj_main/members/${id}/history`)).body.sessionId };
}
