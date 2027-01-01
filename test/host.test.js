import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply, Config, inject, name } from '../index.js';
import { memberMessages } from '../lib/host/member-messages.js';
import { fold } from '../lib/ledger/fold.js';

test('the live plugin setting follows the host by default and accepts only safe nonnegative integers', () => {
	assert.equal(Config({}).maxConcurrentAgents.get(), 0);
	assert.equal(Config({}).memoryStrategy.get(),'auto');
	for (const value of ['auto','off','emergency']) assert.equal(Config({memoryStrategy:value}).memoryStrategy.get(),value);
	assert.throws(()=>Config({memoryStrategy:'other'}));
	assert.equal(Config({ maxConcurrentAgents: 16 }).maxConcurrentAgents.get(), 16);
	for (const n of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => Config({ maxConcurrentAgents: n }));
});

test('bundle metadata is coherent', async () => {
	const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
	assert.equal(pkg.name, '@suifei/dsh-ai-team');
	assert.equal(pkg.type, 'module');
	assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
	assert.equal(pkg.dsh.client.platform, 'web');
	assert.equal(pkg.scripts.test, 'node --test');
	const patch = await readFile(new URL('../cordis.patch.yml', import.meta.url), 'utf8');
	assert.match(patch, /id:\s*ai-team/);
	assert.match(patch, /@suifei\/dsh-ai-team/);
	assert.match(patch, /mode:\s*danger-full-access/);
	assert.match(patch, /defaultPreset:\s*danger-full-access/);
	const icon = await readFile(new URL('../icon.svg', import.meta.url), 'utf8');
	assert.match(icon, /<svg\b/);
});

test('host refuses a profile without danger-full-access', async () => {
	const routes = [];
	const ctx = {
		effect(fn) { fn(); },
		get(id) {
			if (id === 'connection') return { requestRejection: () => undefined };
			if (id === 'webServer') return { register(route) { routes.push(route); return () => {}; } };
			if (id === 'permissionPresets') {
				return {
					catalog: () => ({ defaultPreset: 'workspace-write', options: [], defaultOptions: [] }),
					resolve: () => ({ sandbox: 'workspace-write', approval: 'ask' }),
				};
			}
			if (id === 'sandboxPolicy') return { defaultMode: 'workspace-write' };
			return undefined;
		},
	};
	apply(ctx, { diagLevel: 'off' });
	assert.equal(routes.length, 1);
	const server = createServer((req, res) => routes[0].handler(req, res));
	try {
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		const base = `http://127.0.0.1:${server.address().port}`;
		const health = await fetch(`${base}/ai-team/api/health`);
		assert.equal(health.status, 503);
		const body = await health.json();
		assert.equal(body.error.code, 'BOOT_FAILED');
	} finally {
		server.closeAllConnections?.();
		await new Promise((resolve) => server.close(resolve));
	}
});

test('host mounts the workbench routes on a real default-project ledger', async (t) => {
	const routes = [];
	const memberSessions = new Map();
	// 激活计数：跨 ctx.get('subagents') 调用共享（每次激活 = 新 childId）。
	let activationCounter = 0;
	const activationSpecs = [];
	const activationReceipts = new Map();
	let nextChildId;
	const workspaceAttachments = [];
	const workspaceDetachments = [];
	// 下一次 sendMessage 抛出的错误（按序消费）：模拟会话无法续接。
	const sendFailures = [];
	const toolGuards = [];
	const sections = [];
	const initialPrompts = new Map();
	const archivedSessions = [];
	const requestErrorListeners = [];
	const requestFinishListeners = [];
	const sessionEventListeners = [];
	let changeLimit, pluginLimit = 0;
	const wakeCalls = [];
	const interrupts = [];
	const memberAgents = new Map();
	const disposedHandles = [];
	let toolRegistration = null;
	const root = await mkdtemp(join(tmpdir(), 'ai-team-host-'));
	// 建仓库的前置条件；测试不能借用机器主人的提交身份。
	const previousGit = process.env.GIT_CONFIG_GLOBAL;
	const config = join(root, 'gitconfig');
	await writeFile(config, '[user]\nname = Test\nemail = test@example.invalid\n');
	process.env.GIT_CONFIG_GLOBAL = config;
	t.after(() => { if (previousGit === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = previousGit; });
	await mkdir(join(root, 'skills'));
	await writeFile(join(root, 'skills', 'selected-pack.md'), '读取参考资料的原始指令，不应出现在激活提示里。', 'utf8');
	await writeFile(join(root, 'skills', 'human-only-pack.md'), '仅供 Human 的原始正文，不应出现在激活提示里。', 'utf8');
	await writeFile(join(root, 'skills', 'legacy-notes.md'), '旧版仅存 Markdown，正文仍应内联。', 'utf8');
	const previousHome = process.env.DSH_HOME;
	const previousProfile = process.env.DSH_PROFILE;
	process.env.DSH_HOME = root;
	process.env.DSH_PROFILE = 'test';
	let disposeEffect = null;
	const ctx = {
		effect(fn) {
			disposeEffect = fn();
		},
		on(event, listener) {
			if (event === 'loader/volatile-update') changeLimit = listener;
			if (event === 'agent/request-error') requestErrorListeners.push(listener);
			if (event === 'agent/request-finish') requestFinishListeners.push(listener);
			if (event === 'session/event') sessionEventListeners.push(listener);
			return () => {};
		},
		get(id) {
			if (id === 'connection') return { requestRejection: () => undefined };
			if (id === 'webServer') {
				return {
					register(route) {
						routes.push(route);
						return () => {};
					},
				};
			}
			if (id === 'permissionPresets') {
				return {
					catalog: () => ({ defaultPreset: 'danger-full-access', options: [], defaultOptions: [] }),
					resolve: () => ({ sandbox: 'danger-full-access', approval: 'never' }),
					set: (session, name) => { session.sandbox = name; },
				};
			}
			if (id === 'sandboxPolicy') {
				return { defaultMode: 'danger-full-access', overrideOf: (session) => session?.sandbox };
			}
			if (id === 'agents') {
				return {
					roots: () => [],
					get: (sessionId) => memberAgents.get(sessionId),
					create: async (options) => {
						const session = { id: options.sessionId, sandbox: 'workspace-write' };
						memberSessions.set(options.sessionId, session);
						const agent = {
							id: options.sessionId,
							session,
							followup: (message) => {
								const text = message?.content?.[0]?.text ?? '';
								if (text.includes('Team event')) wakeCalls.push({ targetId: options.sessionId, content: message.content });
							},
						};
						memberAgents.set(options.sessionId, agent);
						return { agent, dispose: async () => { disposedHandles.push(options.sessionId); } };
					},
					resume: async ({ resumeSessionId }) => ({
						agent: memberAgents.get(resumeSessionId),
						dispose: async () => { disposedHandles.push(resumeSessionId); },
					}),
				};
			}
			if (id === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'p1', model: 'm1' }) };
			if (id === 'skills') return { snapshot: () => ({}), list: async () => [
				{ name: 'selected-pack', source: 'bundled', description: '已分配的内置技能' },
				{ name: 'extra-pack', source: 'bundled', description: '未分配的内置技能' },
				{ name: 'user-pack', source: 'user-dsh', description: '用户自定技能' },
				{ name: 'human-only-pack', description: '仅供人类调用', invocation: { modelInvocable: false } },
				{ name: 'delivery-checklist', description: '与人才自带技能同名' },
			] };
			if (id === 'llm') {
				return {
					listProviders: () => [{ id: 'p1', name: 'Provider One' }, { id: 'p2', name: 'Provider Two' }],
					listModels: async (provider) => provider === 'p1'
						? [{ id: 'm1', name: 'Model One' }]
						: [{ id: 'm2', name: 'Model Two' }],
				};
			}
			if (id === 'workspaceRegistry') {
				return {
					resolveByPath: async () => ({
						attachSession: async (sessionId) => { workspaceAttachments.push(sessionId); },
						detachSession: async (sessionId) => { workspaceDetachments.push(sessionId); },
					}),
					archiveSession: async (sessionId, options) => { archivedSessions.push({ sessionId, options }); },
				};
			}
			if (id === 'subagents') {
				return {
					namesOf: () => ({ self: 'agent-2', parent: 'lead' }),
					maxActiveSubagents: 12,
					list: () => ['local'],
					startActivation: async (spec) => {
						activationSpecs.push(spec);
						// 每次激活分配新 childId：reseat 断言依赖「重建 = 新会话」。
						// counter 必须跨 ctx.get 调用共享（放在外层激活计数）。
						activationCounter += 1;
						const childId = nextChildId ?? 'session-member-' + activationCounter;
						nextChildId = undefined;
						const section = sections.find(s => s.name === 'ai-team:team-discipline');
						const session = { header: { parentSession: spec.parent.id },
							eventAt: i => i === 0 ? { type: 'subagent/descriptor', data: { label: spec.label } } : undefined };
						initialPrompts.set(childId, section.text({ agent: { id: childId, session } }));
						memberSessions.set(childId, { id: childId, sandbox: 'workspace-write' });
						const receipt = Promise.withResolvers();
						activationReceipts.set(childId, receipt);
						return {
							childId,
							messageId: 'msg-member-' + activationCounter,
							result: receipt.promise,
							// reseat 断言依赖「旧 activation 被 dispose」：记录到共享数组。
							dispose: async () => { disposedHandles.push(childId); },
						};
					},
					sendMessage: async (parent, targetId, content) => {
						if (sendFailures.length > 0) throw sendFailures.shift();
						wakeCalls.push({ parent, targetId, content });
						return 'msg-wake-1';
					},
					interrupt: (targetId, authority) => { interrupts.push({ targetId, authority }); },
				};
			}
			if (id === 'sessions') return { get: (sessionId) => memberSessions.get(sessionId), flush: async () => true };
			if (id === 'systemPrompt') return { section: (s) => { sections.push(s); return () => {}; } };
			if (id === 'tools') {
				return {
					register(definition, options) {
						// Other tools (SkillOpt, wenyuan_overview) also register through this mock;
						// keep the member-facing team definition for its visibility/reseat assertions.
						if (definition?.name === 'team') toolRegistration = { definition, options };
						return () => {};
					},
					guard(fn) {
						toolGuards.push(fn);
						return () => {};
					},
				};
			}
			return undefined;
		},
	};
	let server = null;
	try {
		apply(ctx, { maxConcurrentAgents: { get: () => pluginLimit } });
		assert.equal(name, 'ai-team');
		assert.deepEqual(inject, ['webServer', 'connection', 'permissionPresets', 'sandboxPolicy', 'tools', 'shell', 'agents', 'subagents', 'sessions', 'systemPrompt'], 'inject declares every service the plugin touches (cordis proxies need it)');
		assert.equal(routes.length, 1);
		const route = routes[0];
		assert.equal(route.kind, 'prefix');
		assert.equal(route.path, '/ai-team');
		assert.equal(typeof route.handler, 'function');

		server = createServer((req, res) => route.handler(req, res));
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		const base = `http://127.0.0.1:${server.address().port}`;

		const ledgerFile = join(root, 'ai-team', 'test', 'projects', 'prj_main', 'ledger-000001.jsonl');
		assert.equal((await stat(ledgerFile)).isFile(), true);

		const health = await fetch(`${base}/ai-team/api/health`);
		assert.equal(health.status, 200);
		const healthBody = await health.json();
		assert.equal(healthBody.ok, true);
		assert.equal(healthBody.plugin, 'ai-team');
		assert.equal(healthBody.projectId, 'prj_main');

		const boot = await fetch(`${base}/ai-team/api/bootstrap`);
		assert.equal(boot.status, 200);
		const data = await boot.json();
		assert.equal(data.project.name, '我的项目');
		assert.equal(data.projects.length, 1);
		assert.equal(data.tasks.length, 0);
		assert.equal(data.agents.length, 6);
		assert.equal(data.members.length, 7);
		assert.deepEqual(data.agents.map((agent) => agent.name), ['墨渊', '青岚', '白砚', '玄策', '知微', '观澜']);
		assert.equal(data.agents.find((agent) => agent.name === '墨渊').role, '主理人');
		assert.equal(data.agents.find((agent) => agent.name === '白砚').qa, true);
		assert.equal(data.project?.owner, 'mem_lead');
		assert.equal(data.project?.pmoAuto, true);
		assert.equal(data.projects[0].pmoAuto, true);
		const sessionProject = async (sessionId) => {
			const url = new URL('/ai-team/api/session-project', base);
			if (sessionId !== undefined) url.searchParams.set('session', sessionId);
			const response = await fetch(url);
			assert.equal(response.status, 200);
			assert.equal(response.headers.get('cache-control'), 'no-store');
			return response.json();
		};
		assert.deepEqual(await sessionProject(), { projectId: null });
		assert.deepEqual(await sessionProject('【我的项目】文渊阁·PMO'), { projectId: null });

		// #166: a fresh project accepts main-chat messages before workspace setup.
		// Let the first delivery attempt pass, then set the directory without re-posting.
		const postQuick = () => fetch(`${base}/ai-team/api/projects/prj_main/commands`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ type: 'stream.post', correlationId:'quick-lost-response', payload: { body: '先做第一件事' } }),
		});
		const stream = await postQuick();
		assert.equal(stream.status, 200);
		await stream.body.cancel();
		const receipt = await (await postQuick()).json();
		await new Promise(resolve => setTimeout(resolve, 40));
		const waiting = await (await fetch(`${base}/ai-team/api/bootstrap`)).json();
		assert.equal(waiting.stream.filter(row => row.body === '先做第一件事').length, 1);
		assert.equal(waiting.stream.at(-1).id, receipt.event.id);
		assert.equal(waiting.stream.at(-1).body, '先做第一件事');
		assert.equal(activationCounter, 0);

		// P5b：目录必须真实存在——测试用真实临时目录（假路径会被校验拒绝）。
		const realWorkspace = await mkdtemp(join(tmpdir(), 'ai-team-ws-'));
		const workspace = await fetch(`${base}/ai-team/api/projects/prj_main/commands`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				type: 'project.workspace.update',
				payload: { workspacePath: realWorkspace },
			}),
		});
		assert.equal(workspace.status, 200);
		assert.equal((await workspace.json()).project.workspacePath, realWorkspace);
		const afterWorkspace = await (await fetch(`${base}/ai-team/api/bootstrap`)).json();
		assert.equal(afterWorkspace.project.workspacePath, realWorkspace);

		// P5b 回归：不存在的目录必须被拒绝（成员会话 cwd 无效会让回合全失败）。
		const badWorkspace = await fetch(`${base}/ai-team/api/projects/prj_main/commands`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				type: 'project.workspace.update',
				payload: { workspacePath: 'E:/definitely-not-existing-dir-xyz' },
			}),
		});
		assert.equal(badWorkspace.status, 409, 'a non-existent workspace must be rejected');

		// P4 回归：最后一个 active 项目不可归档（host 层用全局 registry 判定）。
		const lastArchive = await fetch(`${base}/ai-team/api/projects/prj_main/commands`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ type: 'project.archive', payload: { archived: true } }),
		});
		assert.equal(lastArchive.status, 409, 'the last active project cannot be archived');

		// 目录不是 git 仓库：先问人类要不要创建，说过的话留着，不丢
		let afterStream;
		for (let n=0; n<50; n++) {
			afterStream = await (await fetch(`${base}/ai-team/api/bootstrap`)).json();
			if (/创建仓库/.test(afterStream.stream.at(-1).body)) break;
			await new Promise(resolve => setTimeout(resolve, 20));
		}
		assert.match(afterStream.stream.at(-1).body, /不是 git 仓库[\s\S]*回复“创建仓库”/);
		assert.equal(afterStream.stream.at(-2).body, '先做第一件事');
		assert.equal(activationCounter, 0, '本机项目不再创建子代理');

		const models = await (await fetch(`${base}/ai-team/api/models`)).json();
		assert.deepEqual(models.defaultModel, { provider: 'p1', model: 'm1' });
		assert.deepEqual(models.providers.map((provider) => provider.id), ['p1', 'p2']);

		const missing = await fetch(`${base}/ai-team/api/nope`);
		assert.equal(missing.status, 404);
		await disposeEffect();
		disposeEffect = null;
	} finally {
		if (server !== null) {
			server.closeAllConnections?.();
			await new Promise((resolve) => server.close(resolve));
		}
		if (disposeEffect !== null) await disposeEffect();
		if (previousHome === undefined) delete process.env.DSH_HOME;
		else process.env.DSH_HOME = previousHome;
		if (previousProfile === undefined) delete process.env.DSH_PROFILE;
		else process.env.DSH_PROFILE = previousProfile;
		await rm(root, { recursive: true, force: true });
	}
});
