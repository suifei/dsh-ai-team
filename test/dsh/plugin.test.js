/** 插件接线：HTTP 接口 → 账本对话 → 核心 → 独立会话 → 任务投影。宿主用最小假件，模型由脚本扮演，其余都是真的。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { apply } from '../../index.js';
import { BASE, git, put, untimed } from '../../packages/core/test/kit.js';
import { call, desk, fakeHost } from './desk.js';

test('从插件界面走完全程：建仓库、提案、确认、开发、审查、交付，重启后状态还在', { timeout: 60_000 }, async (t) => {
	const home = mkdtempSync(join(realpathSync(tmpdir()), 'ai-team-core-')), root = join(home, 'proj'), saved = { ...process.env };
	Object.assign(process.env, { DSH_HOME: home, DSH_PROFILE: 'test', GIT_CONFIG_GLOBAL: join(home, 'gitconfig') });
	put(home, { gitconfig: '[user]\nname = 张三\nemail = zhang@example.com\n' }); mkdirSync(root); put(root, BASE);
	// 宿主和插件自己的东西，哪个角色都碰不得；插件带的技能照常读
	const plugin = fileURLToPath(new URL('../..', import.meta.url)), seen = new Set(); mkdirSync(join(home, 'profiles/test'), { recursive: true });
	const guarded = (role, s) => {
		for (const file of [join(home, '.credentials.yaml'), join(home, 'ai-team/test/projects.json'), join(home, 'profiles/test/cordis.patch.yml'), join(plugin, 'index.js'), join(plugin, 'lib/dsh/host.js'), join(plugin, 'packages/core/lib/ci.js')])
			for (const [name, args] of [['read', { file_path: file }], ...role === 'pmo' ? [] : [['bash', { command: `cat ${file}` }]]]) assert.match(s.guard(name, args) ?? '', /belongs to the program that runs this team/, `${role} ${name} ${file}`);
		assert.match(s.guard('bash', { command: `kill ${process.pid}` }), role === 'pmo' ? /You have not been given bash/ : /would stop or take over/);          // PMO 没有命令行
		for (const file of [join(plugin, 'skills/x/SKILL.md'), join(home, 'storages/a.png')]) assert.equal(s.guard('read', { file_path: file }), undefined, file);
		seen.add(role);
	};
	const goals = [{ id: 'G1', text: '加两个常量' }], commands = { build: 'none', test: 'node tests/run.mjs', integration: 'node tests/run.mjs' };
	const brains = {
		pmo: async (s) => {
			guarded('pmo', s);
			if (/The human has confirmed proposal/.test(s.brief)) {
				await s.call('set_commands', commands);
				const text = await s.call('save_wbs', { goals: ['G1'], confirm: 1, leaves: ['a', 'b'].map((id) => ({ id, goal: 'G1', title: `常量 ${id}`, detail: `写 src/${id}.mjs`, accept: '文件存在', deps: id === 'b' ? ['a'] : [] })) });
				assert.match(text, /^Saved/); return '开工了。';
			}
			if (/Answer the line marked “not answered yet”/.test(s.brief)) { if (/加两个常量/.test(s.brief) && !/Goal G1/.test(s.brief)) { await s.call('propose', { acceptance: [{ goal: 'G1', expect: '现有功能仍可用', verify: '重跑项目回归，全部通过', command: 'node tests/run.mjs' }], text: '加两个常量', goals }); return '请确认方案。'; } return '收到。'; }
			return /# What to do now\nIntegration review\./.test(s.brief) ? s.call('approve_integration', { summary: '没有缺口' }) : '没有缺口';
		},
		agent: async (s) => { guarded('agent', s); const id = /写 src\/(\w)\.mjs/.exec(s.brief)[1]; s.put({ [`src/${id}.mjs`]: 'export {};\n' }); await s.call('check'); await s.call('finish', { approach: '新建文件', note: '好了' }); },
		qa: async (s) => { guarded('qa', s); await s.call('verdict', { pass: true }); },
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
	let now = await until(said('同意就回复“确认”'), '提案');
	assert.equal(now.tasks.length, 0); assert.match(git(root, 'log', '--format=%an'), /张三/);

	assert.match((await send('task.accept', { taskId: 'x' })).body.error.message, /任务由系统自动发布、领取和审查/);
	assert.match((await send('member.activate', { memberId: 'mem_lead' })).body.error.message, /成员没有常驻会话/);
	await send('stream.post', { body: '确认' });
	now = await until(said('全部目标已完成，可以验收'), '交付');
	assert.deepEqual(now.tasks.map((row) => [row.number, row.title, row.status, row.blockedBy]), [[1, '常量 a', 'done', []], [2, '常量 b', 'done', ['core_a']]]);
	assert.deepEqual(now.goalProgress.goals.map((goal) => [goal.title, goal.done]), [['加两个常量', 2]]);
	assert.match(git(root, 'ls-tree', '-r', '--name-only', 'main'), /src\/a\.mjs[\s\S]*src\/b\.mjs/);
	const board = (await call(host, 'GET', 'projects/prj_main/board')).body; assert.equal(board.counts.done, 2);
	// 对着一条任务、一个成员说的话，也是交给 PMO，写明说的是哪条、对谁说的
	assert.equal((await send('thread.post', { taskId: 'core_b', body: '名字改短一点' })).body.forwarded, 'pmo'); assert.equal((await send('member.message', { memberId: 'mem_lead', body: '辛苦了' })).body.forwarded, 'pmo');
	now = await until((view) => view.stream.filter((row) => row.body === '收到。').length === 2, '两句都答了'); assert.deepEqual(now.stream.filter((row) => row.kind === 'human_message').slice(-2).map((row) => row.body), ['（关于任务 #2）名字改短一点', `（对 ${now.agents.find((row) => row.id === 'mem_lead').name} 说）辛苦了`]);

	assert.deepEqual([...seen].sort(), ['agent', 'pmo', 'qa']);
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
	const questions = (from) => all.slice(from).filter((row) => row.brief).map((row) => /^chat \d+, human, not answered yet: (.*)$/m.exec(untimed(row.brief))[1]);
	/** 建项目，等程序说出 ask，依次发言（中间可以重启）。交给 PMO 的话一句一句答，返回都有哪几句，按先后。n：应该有几句。 */
	const start = async (name, words, n = 1, ask = '回复“创建仓库”', prepare = () => {}) => {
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
		await until(async () => (await stream()).filter((row) => row.body === '收到。').length >= n); await new Promise((resolve) => setTimeout(resolve, 150));
		return questions(before);
	};
	assert.deepEqual(await start('待办', ['创建仓库']), ['Project goal: 目标是待办']);
	assert.deepEqual(await start('记账', ['数据要能导出', '创建仓库'], 2), ['Project goal: 目标是记账', '数据要能导出']);
	assert.deepEqual(await start('日历', ['要支持农历', RESTART, '创建仓库'], 2), ['Project goal: 目标是日历', '要支持农历'], '重启后内存里的话没了，从账本里补回来');
	assert.deepEqual(await start('相册', ['目标是相册', '创建仓库']), ['目标是相册'], '界面上“创建并开工”会把目标当第一句话再发一遍，不能交给 PMO 两次');
	assert.deepEqual(await start('地图', ['dev'], 1, '请回复主分支的名字', async (root) => { put(root, BASE); await git(root, 'init', '-q', '-b', 'dev'); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', '初始'); await git(root, 'branch', 'next'); }), ['Project goal: 目标是地图']);

	// 目录里已有仓库时，建完项目就开工了，“创建并开工”的那句目标随后才到
	const root = join(home, '书架'), before = all.length; mkdirSync(root); put(root, BASE); await git(root, 'init', '-q', '-b', 'main'); await git(root, 'add', '-A'); await git(root, 'commit', '-qm', '初始');
	await call(host, 'POST', 'projects/prj_main/commands', { type: 'project.create', payload: { name: '书架', goal: '目标是书架', workspacePath: root } });
	const { id } = (await call(host, 'GET', 'bootstrap')).body.projects.find((row) => row.name === '书架');
	const replies = async (n) => { for (let i = 0; i < 500; i += 1) { if ((await call(host, 'GET', `bootstrap?project=${id}`)).body.stream.filter((row) => row.body === '收到。').length >= n) return; await new Promise((resolve) => setTimeout(resolve, 20)); } assert.fail(`书架：等不到第 ${n} 次回复`); };
	await replies(1);
	for (const body of ['目标是书架', '还要能搜索']) await call(host, 'POST', `projects/${id}/commands`, { type: 'stream.post', payload: { body } });
	await replies(2);
	assert.deepEqual(questions(before), ['Project goal: 目标是书架', '还要能搜索'], '同一个目标不交给 PMO 两次，别的话照常转达');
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
		await say('创建仓库'); await until(2, '收到。');          // 目标一句，附件这句
		return { until, say, seen: () => { const { brief, attached } = all.findLast((row) => row.brief); return [/# The latest conversation\n([\s\S]*?)\n\n#/.exec(untimed(brief))[1].replace(', not answered yet:', ':').split('\n').filter((line) => /附|attached/.test(line)), attached]; } };
	};
	for (const restart of [false, true]) {
		const { until, say, seen } = await open(restart ? '重启过的' : '普通的', restart); let [lines, attached] = seen();
		assert.deepEqual(lines.slice(0, 2), ['chat 2, human: 按附件做', '(attached: 1 image, 1 file (树种.csv))']); assert.match(lines[2] ?? '', /attached at the end of this message, .*into the task/); assert.deepEqual(attached, [file, image('b')]);
		await say('', [image('c')]); await until(3, '收到。'); [lines, attached] = seen();
		assert.deepEqual(lines.slice(-3, -1), ['chat 5, human: 附：1 张图片', '(attached: 1 image)']);
		assert.deepEqual(attached, [file, image('b'), image('c')], '每次会话都是新的，看得到的对话，附件也要一起给');
	}
});

/** leaves：[编号, 依赖, 别的字段]。 */
const planner = (leaves) => async (s) => {
	if (/The human has confirmed proposal/.test(s.brief)) { await s.call('set_commands', { build: 'none', test: 'node tests/run.mjs', integration: 'node tests/run.mjs' }); await s.call('save_wbs', { goals: ['G1'], confirm: 1, leaves: leaves.map(([id, deps, more]) => ({ id, goal: 'G1', title: `常量 ${id}`, detail: `写 src/${id}.mjs`, accept: '文件存在', deps, ...more })) }); return '开工了。'; }
	if (/Answer the line marked “not answered yet”/.test(s.brief) && !/Goal G1/.test(s.brief)) { await s.call('propose', { acceptance: [{ goal: 'G1', expect: '现有功能仍可用', verify: '重跑项目回归，全部通过', command: 'node tests/run.mjs' }], text: '加常量', goals: [{ id: 'G1', text: '加常量' }] }); return '请确认方案。'; }
	return /# What to do now\nIntegration review\./.test(s.brief) ? s.call('approve_integration', { summary: '没有缺口' }) : '没有缺口';
};
const maker = async (s, before = async () => {}) => { const id = /写 src\/(\w)\.mjs/.exec(s.brief)[1]; await before(id); s.put({ [`src/${id}.mjs`]: 'export {};\n' }); await s.call('check'); await s.call('finish', { approach: '新建文件', note: '好了' }); };

test('同一个工程师同时做两条任务，后开始的先做完：界面上他还在忙，点进去是还在跑的那一次', { timeout: 60_000 }, async (t) => {
	let release; const hold = new Promise((resolve) => { release = resolve; }); t.after(release);      // 断言失败也要放开，不然进程退不出去
	const d = await desk(t, { pmo: planner([['a', []], ['b', []], ['c', ['b']]]), qa: async (s) => { await s.call('verdict', { pass: true }); }, agent: (s) => maker(s, async (id) => { if (id === 'a') await hold; }) });
	await d.send('stream.post', { body: '加常量' }); await d.until(d.said('同意就回复“确认”'), '提案'); await d.send('stream.post', { body: '确认' });
	const now = await d.until((view) => view.tasks.find((row) => row.title === '常量 c')?.status === 'done', 'c 做完'), all = now, open = await d.history(now.tasks.find((row) => row.title === '常量 a').assigneeId), of = (id) => d.all.find((row) => row.role === 'agent' && new RegExp(`src/${id}\\.mjs`).test(row.brief)), live = !of('a').disposed;
	const owner = (id) => all.tasks.find((row) => row.title === `常量 ${id}`).assigneeId;
	assert.equal(owner('a'), owner('c'), '样本要求 a 和 c 是同一个人做的'); assert.ok(of('c').disposed && live, '样本要求 a 还在跑');
	const member = now.members.find((row) => row.id === owner('a')); assert.equal(member.status, 'running'); assert.equal(member.working, true); assert.equal(open, of('a').sessionId);
	const other = now.members.find((row) => row.id === owner('b')); assert.equal(other.status, 'idle', '做完的人照常显示空闲'); assert.equal(await d.history(other.id), of('b').sessionId); release();
	const end = await d.until(d.said('全部目标已完成，可以验收'), '交付'); assert.equal(end.members.find((row) => row.id === member.id).status, 'idle');
});

test('界面上设的并发上限管得住新核心：和项目配置取小的，改大了马上接着开；旧核心的流程编排、Git 并行这些不再给出来', { timeout: 60_000 }, async (t) => {
	let own = 1; const gate = {}, hold = (id) => (gate[id] ??= (() => { let open; const wait = new Promise((done) => { open = done; }); return { wait, open }; })()); t.after(() => { for (const id of ['a', 'b', 'c']) hold(id).open(); });
	const d = await desk(t, { pmo: planner([['a', []], ['b', []], ['c', []]]), qa: async (s) => { await s.call('verdict', { pass: true }); }, agent: (s) => maker(s, (id) => hold(id).wait) }, { config: { maxConcurrentAgents: { get: () => own } } });
	await d.send('stream.post', { body: '加常量' }); await d.until(d.said('同意就回复“确认”'), '提案'); await d.send('stream.post', { body: '确认' });
	const live = () => d.all.filter((row) => row.role === 'agent' && !row.disposed).length; let now = await d.until((view) => live() === 1 && !view.talking, '第一个在做'); await new Promise((resolve) => setTimeout(resolve, 200)); assert.equal(live(), 1, '只许一个'); now = await d.state();
	assert.deepEqual([now.concurrency.limit, now.concurrency.configuredLimit, now.concurrency.hostLimit, now.concurrency.running, now.concurrency.source, now.concurrency.available], [1, 1, 8, 1, 'project', 0]); assert.deepEqual([now.planOptions, now.gitMode], [null, null]);
	own = 0; d.host.emit('loader/volatile-update'); await d.until(() => live() === 3, '放开以后三个一起做'); now = await d.state(); assert.deepEqual([now.concurrency.limit, now.concurrency.configuredLimit], [8, null]);
	for (const id of ['a', 'b', 'c']) hold(id).open(); await d.until(d.said('全部目标已完成，可以验收'), '交付');
});

test('到点的跟进交给负责人，和人类说的话一样排队；周期的接着排下一次；停着的时候不说；通知照样写进对话', { timeout: 60_000 }, async (t) => {
	t.mock.timers.enable({ apis: ['setInterval'] });                       // 每分钟看一遍有没有到点的，不真等一分钟
	const heard = [], d = await desk(t, { pmo: async (s) => { const line = /^chat \d+, human, [^\n]*not answered yet: (.*)$/m.exec(s.brief)?.[1]; if (line) heard.push(line); return line ? '知道了。' : '没有缺口'; } }), past = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
	const minute = () => t.mock.timers.tick(60_000), timer = (now, id) => now.alwaysOn.timers.find((row) => row.id === id), qa = (await d.state()).agents.find((row) => row.qa);
	await d.send('timer.schedule', { id: 'report', memberId: qa.id, body: '看看测试报告', dueAt: past(25), intervalMinutes: 10 }); await d.send('timer.schedule', { id: 'once', memberId: 'mem_lead', body: '问问进度', dueAt: past(1) }); await d.send('timer.schedule', { id: 'later', memberId: 'mem_lead', body: '还没到', dueAt: past(-60) }); await d.send('notification.queue', { id: 'note', body: '今晚停机维护' });
	await d.send('project.runState', { runState: 'stopped' }); await d.until((now) => now.project.runState === 'stopped', '停下'); minute(); await new Promise((resolve) => setTimeout(resolve, 100)); assert.deepEqual([heard, timer(await d.state(), 'once').status], [[], 'scheduled'], '停着的时候不说');
	await d.send('project.runState', { runState: 'running' }); await d.until((now) => now.project.runState !== 'stopped', '接着做'); let now = await d.until((view) => { minute(); return heard.length === 2 && !view.talking; }, '两条都交给了负责人');
	assert.deepEqual(heard, [`（定时跟进 report，请 ${qa.name} 来做）看看测试报告`, `（定时跟进 once，请 ${now.agents.find((row) => row.id === 'mem_lead').name} 来做）问问进度`]); assert.deepEqual([timer(now, 'once').status, timer(now, 'once').nextDueAt, timer(now, 'later').status], ['done', null, 'scheduled']); const { status, nextDueAt } = timer(now, 'report'); assert.equal(status, 'scheduled'); assert.ok(nextDueAt > Date.now() && nextDueAt <= Date.now() + 10 * 60_000, '错过的几次合成一次，沿原来的时间接着排');
	assert.ok(now.stream.some((row) => row.body === '今晚停机维护')); minute(); await d.reopen(); minute(); now = await d.until((view) => view.stream.length > 0, '重开'); await new Promise((resolve) => setTimeout(resolve, 200)); assert.equal(heard.length, 2, '说过的不再说'); assert.equal(now.stream.filter((row) => row.body?.startsWith('（定时跟进')).length, 2);
});

test('成员的岗位、个性、备忘和技能写进他自己的会话；负责人看得到每个人的岗位，把任务留给合适的人；技能全队都查得到', { timeout: 60_000 }, async (t) => {
	let looked = ''; const gate = {}; gate.wait = new Promise((resolve) => { gate.open = resolve; }); t.after(() => gate.open());
	const d = await desk(t, { pmo: planner([['a', [], { who: '小图' }], ['b', ['a'], { who: '小图' }]]), qa: async (s) => { await s.call('verdict', { pass: true }); }, agent: (s) => maker(s, async (id) => { if (id === 'a') { looked = await s.call('read_memory', { id: 'skill notes-style' }); await gate.wait; } }) },
		{ prepare: (root, home) => put(home, { 'skills/notes-style/SKILL.md': '---\nname: notes-style\ndescription: 怎么写说明\n---\n\n说明只写三行。\n', 'skills/long-guide/SKILL.md': `---\nname: long-guide\ndescription: 很长的指南\n---\n\n${'一条一条照着做。\n'.repeat(400)}` }) });
	const team = (await d.state()).agents, ux = team.find((row) => row.role === 'UX 设计'), qa = team.find((row) => row.qa); await d.send('member.profile.update', { memberId: ux.id, name: '小图', personality: '先画草图再动手。' }); await d.send('member.note', { memberId: ux.id, text: '按钮一律用蓝色' });
	for (const name of ['notes-style', 'long-guide', 'nowhere']) await d.send('member.skill', { memberId: ux.id, name }); await d.send('member.leave', { memberId: team.find((row) => row.role === '业务').id });
	await d.send('stream.post', { body: '加常量' }); await d.until(d.said('同意就回复“确认”'), '提案'); await d.send('stream.post', { body: '确认' }); const busy = await d.until((now) => looked !== '' && now.tasks.length === 2, '第一条在做'), card = (id) => busy.tasks.find((row) => row.title === `常量 ${id}`).work;
	assert.deepEqual([card('a').meant, card('b').meant], [null, '小图'], '领走了的看做的人，还没领的写着留给谁'); gate.open(); await d.until(d.said('全部目标已完成，可以验收'), '交付');
	const [first, second] = d.all.filter((row) => row.role === 'agent'), system = (role) => d.all.findLast((row) => row.role === role).system, home = d.home;
	assert.equal(first.system, second.system, '两条都是他做的'); assert.match(first.system, /# Who you are\nYou are 小图, UX 设计\.[^\n]+\n## How you work\n先画草图再动手。\n\n## Notes from earlier work, oldest first\n- 按钮一律用蓝色\n\n## Skills given to you\n### ux-research\n/);
	assert.match(first.system, /### notes-style\n说明只写三行。\n/); assert.ok(first.system.includes(`### long-guide\n很长的指南\nIt is long. Read it before you do work it fits: ${join(home, 'skills', 'long-guide', 'SKILL.md')}\n`)); assert.match(first.system, /### nowhere\nOpen it with the skill tool/); assert.match(looked, /说明只写三行/);
	assert.match(system('qa'), new RegExp(`You are ${qa.name}, 验收\\.[^\\n]+\\n## How you work\\n以原始要求和独立实测为准`)); assert.doesNotMatch(system('qa'), /小图|三行/); assert.match(system('pmo'), /# Team members\nEngineers, each of them on up to 3 tasks at the same time: [^\n]*小图 \(UX 设计\)[^\n]*\nQA: [^\n]+ \(验收\)/); assert.doesNotMatch(system('pmo'), /业务\)|先画草图/);
});

test('界面上写的常驻指令和偏好：每个角色的会话都带着；守则写在哪，对话里说一次', { timeout: 60_000 }, async (t) => {
	const d = await desk(t, { pmo: planner([['a', []]]), qa: async (s) => { await s.call('verdict', { pass: true }); }, agent: (s) => maker(s) });
	await d.send('memory.save', { id: 'lang', category: 'instruction', body: '回复一律用中文' }); await d.send('memory.save', { id: 'pace', category: 'preference', body: '先出能跑的版本' }); await d.send('memory.save', { id: 'wiki', category: 'reference', body: '旧接口说明在第 12 页' });
	await d.send('stream.post', { body: '加常量' }); await d.until(d.said('同意就回复“确认”'), '提案'); await d.send('stream.post', { body: '确认' }); const now = await d.until(d.said('全部目标已完成，可以验收'), '交付');
	for (const role of ['pmo', 'agent', 'qa']) { const { system } = d.all.find((row) => row.role === role); assert.match(system, /^# Team rules[\s\S]*# Standing instructions and preferences from the human[\s\S]*- \([\d:. -]{23}\) 回复一律用中文\n- \([\d:. -]{23}\) 先出能跑的版本[\s\S]*# Your role/, `${role}：带着，也写明是什么时候定的`); assert.doesNotMatch(system, /旧接口说明/); }
	assert.equal(now.stream.filter((row) => /团队守则写好了/.test(row.body ?? '')).length, 1); assert.ok(existsSync(join(d.root, '.ai-team', 'TEAM.md')));
});

test('本机项目不提供旧调度独占的试跑入口，旧客户端创建前就收到明确说明', async t => {
	const d=await desk(t,{pmo:async()=> '收到'}), count=(await d.state()).projects.length;
	for (const type of ['project.blueprint.preview','project.create']) {
		const res=await call(d.host,'POST','projects/prj_main/commands',{ type,payload:{name:'试跑',goal:'整理文档',workspacePath:d.root,blueprint:{}} });
		assert.equal(res.status,409);assert.match(res.body.error.message,/试跑.*主对话/);
	}
	assert.equal((await d.state()).projects.length,count);
});
