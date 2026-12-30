/** 插件接线：HTTP 接口 → 账本对话 → 核心 → 独立会话 → 任务投影。宿主用最小假件，模型由脚本扮演，其余都是真的。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { apply } from '../../index.js';
import { BASE, git, put } from './kit.js';

/** 最小宿主：只实现新核心用到的那部分会话接口。 */
function fakeHost(brains, sessions = []) {
	const routes = [], titles = new Map(), archived = []; let disposer = null;
	const agents = {
		get: () => undefined, list: () => sessions.filter((row) => !row.disposed),
		async create({ sessionId, setup, meta, agentOptions, signal }) {
			const row = { sessionId, meta, agentOptions, tools: new Map(), guards: [], events: [], system: '', disposed: false }; sessions.push(row);
			const listeners = [], emit = (type, data = {}) => { for (const listen of listeners) listen({ id: sessionId }, { type, data, time: Date.now() }); };
			let stopped = null, done = Promise.resolve();
			const scope = { on: (name, listen) => { if (name === 'session/event') listeners.push(listen); return () => {}; }, systemPrompt: { section: (part) => { row.system = part.text; row.exclusive = part.complete; } },
				tools: { register: (tool) => { row.tools.set(tool.name, tool); }, restrict: (filter) => { row.allow = filter.allow; }, guard: (check) => { row.guards.push(check); }, getRegistration: (name) => ['bash', 'read', 'write', 'edit', 'glob', 'grep'].includes(name) ? {} : undefined } };
			const agent = { id: sessionId, session: { id: sessionId }, ctx: scope, cancel: (cause) => { stopped ??= cause; }, whenIdle: () => done, followup(message) {
				done = (async () => {
					const role = /工程师，一次/.test(row.system) ? 'agent' : /团队里的 QA/.test(row.system) ? 'qa' : 'pmo', brief = message.content[0].text; let concluded = false;
					row.role = role; row.brief = brief; row.attached = message.content.slice(1);
					const turn = (content) => { emit('step/start'); emit('assistant/message', { message: { content }, usage: { inputTokens: 100, cacheReadTokens: 400, outputTokens: 20 } }); emit('step/end'); };
					const s = { brief, cwd: meta.cwd, put: (files) => put(meta.cwd, files), async call(name, args = {}) { turn([]); if (stopped || signal?.aborted) throw new Error('stop'); const text = await row.tools.get(name).execute(args, { concludeTurn: () => { concluded = true; } }); if (concluded) throw new Error('stop'); return text; } };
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
	const services = { sessionPersistence, workspaceRegistry: { resolveByPath: async () => workspace, get archivedSessionIds() { return archived; }, archiveSession: async (id) => { if (!archived.includes(id)) archived.push(id); } }, agents, connection: { requestRejection: () => undefined }, webServer: { register: (route) => { routes.push(route); return () => {}; } },
		permissionPresets: { catalog: () => ({ defaultPreset: 'danger-full-access', options: [], defaultOptions: [] }), resolve: () => ({ sandbox: 'danger-full-access', approval: 'never' }) }, sandboxPolicy: { defaultMode: 'danger-full-access' },
		agentDefaultModel: { currentSelection: () => ({ provider: 'p', model: '默认模型' }) }, sessions: { get: (id) => ({ id }), flush: async () => {} }, sessionTitle: { get: () => undefined, rename: (session, title) => titles.set(session.id, title) } };
	return { ctx: { effect: (work) => { disposer = work(); }, on: () => () => {}, get: (id) => services[id] }, routes, titles, sessions, archived, workspace, dispose: () => disposer?.() };
}
async function call(host, method, url, body) {
	let text = '', done; const finished = new Promise((resolve) => { done = resolve; });
	const res = { statusCode: 200, writableEnded: false, setHeader() {}, writeHead(code) { this.statusCode = code; return this; }, write(chunk) { text += chunk; return true; }, end(chunk) { if (chunk) text += chunk; this.writableEnded = true; done(); }, on() { return this; } };
	const req = { method, url: `/ai-team/api/${url}`, headers: { host: '127.0.0.1', 'content-type': 'application/json' }, on() { return this; }, async *[Symbol.asyncIterator]() { if (body) yield Buffer.from(JSON.stringify(body)); } };
	await host.routes[0].handler(req, res); await finished;
	return { status: res.statusCode, body: JSON.parse(text) };
}

test('从插件界面走完全程：建仓库、提案、确认、开发、审查、交付，重启后状态还在', { timeout: 60_000 }, async (t) => {
	const home = mkdtempSync(join(realpathSync(tmpdir()), 'ai-team-core-')), root = join(home, 'proj'), saved = { ...process.env };
	Object.assign(process.env, { DSH_HOME: home, DSH_PROFILE: 'test', GIT_CONFIG_GLOBAL: join(home, 'gitconfig') });
	put(home, { gitconfig: '[user]\nname = 张三\nemail = zhang@example.com\n' }); mkdirSync(root); put(root, BASE);
	const goals = [{ id: 'G1', text: '加两个常量' }], commands = { build: '无', test: 'node tests/run.mjs', integration: 'node tests/run.mjs' };
	const brains = {
		pmo: async (s) => {
			if (/人类确认了提案/.test(s.brief)) {
				await s.call('set_commands', commands);
				const text = await s.call('save_wbs', { goals, confirm: 1, leaves: ['a', 'b'].map((id) => ({ id, goal: 'G1', title: `常量 ${id}`, detail: `写 src/${id}.mjs`, accept: '文件存在', deps: id === 'b' ? ['a'] : [] })) });
				assert.match(text, /已保存/); return '开工了。';
			}
			if (/回应人类最新的发言/.test(s.brief)) { if (/加两个常量/.test(s.brief) && !/目标 G1/.test(s.brief)) { await s.call('propose', { text: '加两个常量', goals }); return '请确认方案。'; } return '收到。'; }
			return '没有缺口';
		},
		agent: async (s) => { const id = /写 src\/(\w)\.mjs/.exec(s.brief)[1]; s.put({ [`src/${id}.mjs`]: 'export {};\n' }); await s.call('check'); await s.call('finish', { approach: '新建文件', note: '好了' }); },
		qa: async (s) => { await s.call('verdict', { pass: true }); },
	};
	const all = []; let host = fakeHost(brains, all); apply(host.ctx, { diagLevel: 'off', coreHome: home });
	t.after(async () => { await host.dispose(); for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]; Object.assign(process.env, saved); await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); });
	const send = (type, payload = {}) => call(host, 'POST', 'projects/prj_main/commands', { type, payload }), state = async () => (await call(host, 'GET', 'bootstrap?project=prj_main')).body;
	const until = async (check, what) => { for (let n = 0; n < 1200; n += 1) { const now = await state(); if (check(now)) return now; const bad = all.find((row) => row.error); if (bad) throw bad.error; await new Promise((resolve) => setTimeout(resolve, 20)); } const now = await state(); assert.fail(`等不到：${what}\n${JSON.stringify({ tasks: now.tasks.map((row) => [row.title, row.status]), stream: now.stream.map((row) => row.body) }, null, 1)}`); };
	const said = (text) => (now) => now.stream.some((row) => row.body?.includes(text));

	await call(host, 'GET', 'health');
	assert.equal((await send('project.workspace.update', { workspacePath: root })).status, 200);
	await until(said('回复“创建仓库”'), '提示没有仓库');
	assert.equal((await send('stream.post', { body: '加两个常量' })).status, 200);
	assert.equal(existsSync(join(root, '.git')), false, '人类没同意之前不创建仓库');
	await send('stream.post', { body: '创建仓库' });
	let now = await until(said('回复“确认”开始执行'), '提案');
	assert.equal(now.tasks.length, 0); assert.match(git(root, 'log', '--format=%an'), /张三/);

	assert.match((await send('task.accept', { taskId: 'x' })).body.error.message, /任务由系统自动发布、领取和审查/);
	assert.match((await send('member.activate', { memberId: 'mem_lead' })).body.error.message, /成员没有常驻会话/);
	await send('stream.post', { body: '确认' });
	now = await until(said('全部目标已完成，可以验收'), '交付');
	assert.deepEqual(now.tasks.map((row) => [row.title, row.status, row.blockedBy]), [['常量 a', 'done', []], ['常量 b', 'done', ['core_a']]]);
	assert.deepEqual(now.goalProgress.goals.map((goal) => [goal.title, goal.done]), [['加两个常量', 2]]);
	assert.match(git(root, 'ls-tree', '-r', '--name-only', 'main'), /src\/a\.mjs[\s\S]*src\/b\.mjs/);
	const board = (await call(host, 'GET', 'projects/prj_main/board')).body; assert.equal(board.counts.done, 2);

	const engineer = all.find((row) => row.role === 'agent'), qa = all.find((row) => row.role === 'qa');
	assert.ok(all.every((row) => row.disposed && row.exclusive && row.agentOptions.model === '默认模型' && row.meta.parentSession === undefined), '都是独立会话，用完即关');
	assert.ok(engineer.allow.includes('write')); assert.ok(!qa.allow.includes('write')); assert.ok([...host.titles.values()].some((title) => /审查 #1/.test(title)));

	assert.deepEqual([...host.archived].sort(), all.map((row) => row.sessionId).sort(), '做完的会话全部归档，侧栏不堆积');

	assert.equal((await send('project.runState', { runState: 'stopped' })).status, 200);
	now = await until((view) => view.project.runState === 'stopped', '停止'); assert.equal(now.concurrency.paused, true);
	const history = async (view) => (await Promise.all(view.members.filter((row) => row.kind === 'agent').map(async (row) => (await call(host, 'GET', `projects/prj_main/members/${row.id}/history`)).body.sessionId))).filter(Boolean).sort(), before = await history(now);
	assert.deepEqual(before.map((id) => all.find((row) => row.sessionId === id).role).sort(), ['agent', 'pmo', 'qa'], '每个干过活的成员都能打开最近一次会话');
	await host.dispose(); host = fakeHost(brains, all); apply(host.ctx, { diagLevel: 'off', coreHome: home });
	now = await until((view) => view.tasks.length === 2 && view.project.runState === 'stopped', '重启后任务和停止状态都还在');
	assert.deepEqual(await history(now), before, '重启后成员历史照样打得开');
	await send('project.runState', { runState: 'running' });
	await until((view) => view.project.runState === 'running', '恢复');
	const forwarded = await send('task.create', { title: '再加一个', resultDefinition: '常量 c' }); assert.equal(forwarded.body.forwarded, 'pmo');
	now = await until((view) => view.stream.at(-1).body === '收到。', 'PMO 回应新增任务'); assert.ok(now.stream.some((row) => /新增任务：再加一个/.test(row.body)));

	mkdirSync(join(home, 'other'));
	await send('project.create', { name: '另一个', goal: '随便', workspacePath: join(home, 'other') });
	const gone = await send('project.archive', {}); assert.equal(gone.status, 200);
	now = await state(); assert.equal(now.project?.archived, true); assert.equal(now.tasks.length, 2, '归档后仍能查看任务');
});

test('新建项目时写的目标，建好仓库后先交给 PMO；“创建仓库”由程序处理，不再转给 PMO', { timeout: 30_000 }, async (t) => {
	const home = mkdtempSync(join(realpathSync(tmpdir()), 'ai-team-core-')), saved = { ...process.env }, RESTART = Symbol('重启');
	Object.assign(process.env, { DSH_HOME: home, DSH_PROFILE: 'test', GIT_CONFIG_GLOBAL: join(home, 'gitconfig') });
	put(home, { gitconfig: '[user]\nname = 张三\nemail = zhang@example.com\n' });
	const all = []; let host;
	void globalThis.Response; const waits = () => [1, 2].map((n) => globalThis[Symbol.for(`undici.globalDispatcher.${n}`)]).filter(Boolean), plain = waits();
	const boot = async () => {
		await host?.dispose(); assert.ok(waits().every((now, n) => now === plain[n]), '插件卸载后，网络连接的等待时限还原');
		host = fakeHost({ pmo: async () => '收到。' }, all); apply(host.ctx, { diagLevel: 'off', coreHome: home }); await call(host, 'GET', 'health');
		assert.ok(waits().every((now, n) => now !== plain[n]), '插件在用时，模型想得久也等得住');
	};
	t.after(async () => { await host.dispose(); for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]; Object.assign(process.env, saved); await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); });
	await boot();
	/** 建项目，等程序说出 ask，依次发言（中间可以重启），返回 PMO 第一次看到的对话。 */
	const start = async (name, words, ask = '回复“创建仓库”', prepare = () => {}) => {
		const root = join(home, name); mkdirSync(root); await prepare(root);
		assert.equal((await call(host, 'POST', 'projects/prj_main/commands', { type: 'project.create', payload: { name, goal: `目标是${name}`, workspacePath: root } })).status, 200);
		const { id } = (await call(host, 'GET', 'bootstrap')).body.projects.find((row) => row.name === name), before = all.length;
		const until = async (check) => { for (let n = 0; n < 500 && !await check(); n += 1) await new Promise((resolve) => setTimeout(resolve, 20)); assert.ok(await check(), `${name}：等不到`); };
		const stream = async () => (await call(host, 'GET', `bootstrap?project=${id}`)).body.stream, asked = async () => (await stream()).filter((row) => row.body?.includes(ask)).length;
		await until(asked);
		for (const body of words) {
			if (body === RESTART) { const times = await asked(); await boot(); await until(async () => await asked() > times); }
			else assert.equal((await call(host, 'POST', `projects/${id}/commands`, { type: 'stream.post', payload: { body } })).status, 200);
		}
		await until(async () => all[before]?.brief && (await stream()).some((row) => row.body === '收到。'));
		return /# 最近的对话\n([\s\S]*?)\n\n#/.exec(all[before].brief)?.[1].split('\n');
	};
	assert.deepEqual(await start('待办', ['创建仓库']), ['对话 1 人类：项目目标：目标是待办']);
	assert.deepEqual(await start('记账', ['数据要能导出', '创建仓库']), ['对话 1 人类：项目目标：目标是记账', '对话 2 人类：数据要能导出']);
	assert.deepEqual(await start('日历', ['要支持农历', RESTART, '创建仓库']), ['对话 1 人类：项目目标：目标是日历', '对话 2 人类：要支持农历'], '重启后内存里的话没了，从账本里补回来');
	assert.deepEqual(await start('相册', ['目标是相册', '创建仓库']), ['对话 1 人类：目标是相册'], '界面上“创建并开工”会把目标当第一句话再发一遍，不能交给 PMO 两次');
	assert.deepEqual(await start('地图', ['dev'], '请回复主分支的名字', async (root) => { put(root, BASE); await git(root, 'init', '-q', '-b', 'dev'); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', '初始'); await git(root, 'branch', 'next'); }), ['对话 1 人类：项目目标：目标是地图']);

	// 目录里已有仓库时，建完项目就开工了，“创建并开工”的那句目标随后才到
	const root = join(home, '书架'), before = all.length; mkdirSync(root); put(root, BASE); await git(root, 'init', '-q', '-b', 'main'); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', '初始');
	await call(host, 'POST', 'projects/prj_main/commands', { type: 'project.create', payload: { name: '书架', goal: '目标是书架', workspacePath: root } });
	const { id } = (await call(host, 'GET', 'bootstrap')).body.projects.find((row) => row.name === '书架'), heard = () => /# 最近的对话\n([\s\S]*?)\n\n#/.exec(all.slice(before).findLast((row) => row.brief).brief)[1].split('\n');
	const replies = async (n) => { for (let i = 0; i < 500; i += 1) { if ((await call(host, 'GET', `bootstrap?project=${id}`)).body.stream.filter((row) => row.body === '收到。').length >= n) return; await new Promise((resolve) => setTimeout(resolve, 20)); } assert.fail(`书架：等不到第 ${n} 次回复`); };
	await replies(1);
	for (const body of ['目标是书架', '还要能搜索']) await call(host, 'POST', `projects/${id}/commands`, { type: 'stream.post', payload: { body } });
	await replies(2);
	assert.deepEqual(heard(), ['对话 1 人类：项目目标：目标是书架', '对话 2 PMO：收到。', '对话 3 人类：还要能搜索'], '同一个目标不交给 PMO 两次，别的话照常转达');
});

test('人类在对话里发的图片和文件原样交给 PMO：开工前发的、重启后补回来的、隔了几句话再看，都在', { timeout: 30_000 }, async (t) => {
	const home = mkdtempSync(join(realpathSync(tmpdir()), 'ai-team-core-')), saved = { ...process.env }, all = []; let host;
	Object.assign(process.env, { DSH_HOME: home, DSH_PROFILE: 'test', GIT_CONFIG_GLOBAL: join(home, 'gitconfig') });
	put(home, { gitconfig: '[user]\nname = 张三\nemail = zhang@example.com\n' });
	const boot = async () => { await host?.dispose(); host = fakeHost({ pmo: async () => '收到。' }, all); apply(host.ctx, { diagLevel: 'off', coreHome: home }); await call(host, 'GET', 'health'); };
	t.after(async () => { await host.dispose(); for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key]; Object.assign(process.env, saved); await rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); });
	await boot();
	const id = (letter) => `sha256:${letter.repeat(64)}`, file = { type: 'file', attachment: { attachmentId: id('a'), bytes: 53, name: '树种.csv' } };
	const image = (letter) => ({ type: 'image', attachment: { attachmentId: id(letter), mediaType: 'image/png', bytes: 9, width: 4, height: 3 } });
	const open = async (name, restart) => {
		const root = join(home, name); mkdirSync(root);
		await call(host, 'POST', 'projects/prj_main/commands', { type: 'project.create', payload: { name, goal: `目标是${name}`, workspacePath: root } });
		const project = (await call(host, 'GET', 'bootstrap')).body.projects.find((row) => row.name === name).id;
		const until = async (count, text) => { for (let n = 0; n < 500; n += 1) { if ((await call(host, 'GET', `bootstrap?project=${project}`)).body.stream.filter((row) => row.body?.includes(text)).length >= count) return; await new Promise((resolve) => setTimeout(resolve, 20)); } assert.fail(`${name}：等不到第 ${count} 次“${text}”`); };
		const say = async (body, attachments) => assert.equal((await call(host, 'POST', `projects/${project}/commands`, { type: 'stream.post', payload: { body, attachments } })).status, 200);
		await until(1, '回复“创建仓库”'); await say('按附件做', [file, image('b')]);
		if (restart) { await until(2, '回复“创建仓库”'); await boot(); await until(3, '回复“创建仓库”'); }
		await say('创建仓库'); await until(1, '收到。');
		return { until, say, seen: () => { const { brief, attached } = all.findLast((row) => row.brief); return [/# 最近的对话\n([\s\S]*?)\n\n#/.exec(brief)[1].split('\n').filter((line) => /附|最后/.test(line)), attached]; } };
	};
	for (const restart of [false, true]) {
		const { until, say, seen } = await open(restart ? '重启过的' : '普通的', restart); let [lines, attached] = seen();
		assert.deepEqual(lines.slice(0, 2), ['对话 2 人类：按附件做', '（附：1 张图片，1 个文件（树种.csv））']); assert.match(lines[2] ?? '', /最后.*写进任务/); assert.deepEqual(attached, [file, image('b')]);
		await say('', [image('c')]); await until(2, '收到。'); [lines, attached] = seen();
		assert.deepEqual(lines.slice(-3, -1), ['对话 4 人类：附：1 张图片', '（附：1 张图片）']);
		assert.deepEqual(attached, [file, image('b'), image('c')], '每次会话都是新的，看得到的对话，附件也要一起给');
	}
});
