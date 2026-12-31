/** 协同规则：发布、领取、返工、审查、合并、暂停、异常。每条对应设计文档里的一个验收场景。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from '../lib/config.js';
import { create, inspect, preview } from '../lib/place.js';
import { approve, BASE, coder, COMMANDS, Down, git, leaf, M, project, put, read, refused, repo } from './kit.js';

const MIN = 60_000;
const ticker = () => { let at = Date.now(); return { now: () => at, add: (minutes) => { at += minutes * MIN; } }; };
const sessions = (p, role, kind) => p.trace.filter((row) => row.role === role && (!kind || row.kind === kind));
const reject = async (s, note = '不符合要求') => { await s.call('verdict', { pass: false, problems: [{ where: '全部', now: note, expect: '改好', verify: '看代码' }] }); };
const run = (name, options, work) => test(name, async (t) => { const p = await project(options); t.after(p.close); await work(p, t); });
const mark = (file, want) => `node -e "process.exit(require('fs').readFileSync('${file}','utf8').includes('${want}')?0:1)"`;

test('登记命令：数不出有几个测试的，当场告诉 PMO 怎么办；换了命令，主分支有几个测试重新数', async (t) => {
	const p = await project({ autostart: false, commands: null, goals: [], pmo: async (s) => {
		assert.equal(await s.call('set_commands', COMMANDS), 'The trial run passed. The commands are ready to use.'); assert.equal(p.hub.get('main_tests'), 1);
		assert.match(await s.call('set_commands', { ...COMMANDS, test: 'node -e "console.log(\'ok\')"' }), /^The trial run passed\. The commands are ready to use\. One thing: the program cannot tell from the output how many tests ran, .*AI_TEAM_RESULT passed=12 failed=0/); assert.equal(p.hub.get('main_tests'), null, '旧命令数出来的不能留着');
		assert.match(await s.call('set_commands', { ...COMMANDS, test: 'node -e "console.log(\'AI_TEAM_RESULT passed=3 failed=2\');process.exit(1)"' }), /^The trial run failed: The test command failed/); assert.equal(p.hub.get('main_tests'), 5, '没通过也要记下有几个：修测试的任务同样不能靠删测试过关');
		assert.equal(await s.call('set_commands', { build: 'none', test: '无', integration: 'none' }), 'The trial run passed. The commands are ready to use.'); assert.equal(p.hub.get('main_tests'), null, '没有测试就没有数');
		return '登记好了';
	} });
	t.after(p.close);
	p.engine.start(); p.engine.say('登记一下命令');
	await p.until(() => p.hub.all("select 1 from chat where text='登记好了'").length === 1);
});

test('01 从空项目走到交付：提案、确认、登记命令、修通命令、拆任务、集成审查、交付', async (t) => {
	const steps = [];
	const p = await project({ files: { 'README.md': '空项目\n' }, commands: null, goals: [], pmo: async (s) => {
		steps.push(s.kind);
		if (/The human has confirmed proposal #1/.test(s.brief)) {
			assert.match(await s.call('save_wbs', { goals: ['G1'], leaves: [], confirm: 1 }), /Register the project commands first/);
			assert.match(await s.call('set_commands', COMMANDS), /The trial run failed/);
			const goals = ['G1'], up = leaf('大写', { 'src/up.mjs': 'export const up = (s) => s.toUpperCase();\n' }, { deps: ['脚手架'] });
			assert.match(await s.call('save_wbs', { goals, leaves: [{ ...up, deps: [] }], confirm: 1 }), /needs a task marked setup/);
			assert.match(await s.call('save_wbs', { goals: ['G2'], leaves: [up], confirm: 1 }), /is not what the human confirmed/);
			assert.match(await s.call('save_wbs', { goals, leaves: [leaf('脚手架', BASE, { setup: true }), up], confirm: 1 }), /^Saved\./);
			return '开工了';
		}
		if (s.kind === 'talk') { await s.call('propose', { text: '做一个小工具库', goals: [{ id: 'G1', text: '字符串工具，含大写函数' }] }); return '方案已发出'; }
		return '没有缺口';
	} });
	t.after(p.close);
	p.engine.say('帮我做个字符串工具');
	await p.until(() => p.hub.pendingProposal());
	assert.match(p.notices('proposal')[0].text, /同意就回复“确认”[^。]*马上开始执行（提案 #1）。$/);
	assert.equal(p.hub.all('select * from issues').length, 0, '人类没确认之前不开工');
	assert.equal(p.engine.say('确认'), 'confirmed');
	await p.until(() => p.notices('delivered').length === 1, 60_000);
	assert.match(p.main('src/up.mjs'), /toUpperCase/); assert.equal(p.hub.get('commands_ok'), true);
	assert.match(p.notices('reply').at(-1).text, /全部目标已完成，可以验收[\s\S]*完成任务 2 条/);
	assert.ok(steps.includes('integrate'));
});

test('02 八个进程抢 120 条任务，没有一条被领两次', async (t) => {
	const p = await project({ leaves: Array.from({ length: 120 }, (_, k) => leaf(`L${k}`)), autostart: false, agents: [] });
	t.after(() => p.hub.close());
	const names = Array.from({ length: 8 }, (_, k) => `A${k}`);
	const code = `import { Hub } from ${JSON.stringify(new URL('../lib/hub.js', import.meta.url).href)}; import { DEFAULTS } from ${JSON.stringify(new URL('../lib/config.js', import.meta.url).href)};
		const hub = new Hub(process.argv[1], { ...DEFAULTS, quota: 40 }); const got = []; hub.myWork(process.argv[2]); await new Promise((r) => setTimeout(r, 300));
		for (let k = 0; k < 60; k += 1) { got.push(...hub.claim(process.argv[2])); hub.myWork(process.argv[2]); } console.log(JSON.stringify(got));`;
	const out = await Promise.all(names.map((name) => new Promise((resolve, reject) => {
		const child = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', code, join(p.root, '.ai-team/hub.db'), name]);
		let text = '', bad = ''; child.stdout.on('data', (d) => { text += d; }); child.stderr.on('data', (d) => { bad += d; });
		child.on('close', (status) => status === 0 ? resolve(JSON.parse(text)) : reject(new Error(bad)));
	})));
	const all = out.flat();
	assert.equal(all.length, 120); assert.equal(new Set(all).size, 120);
	assert.equal(p.hub.count("select count(*) n from issues where status='claimed'"), 120);
});

run('03 工程师失联：租约到期退回，换人接手沿用没做完的改动', { leaves: [leaf('a')], agents: ['A'], autostart: false }, async (p) => {
	let at = Date.now(); p.hub.now = () => at;
	p.hub.myWork('A'); const [id] = p.hub.claim('A'), { dir } = await p.engine.repo.open(id);
	put(dir, { 'src/half.mjs': 'export const half = 1;\n' });
	at += 6 * MIN; assert.deepEqual(p.hub.sweep(), [id]);
	p.roster.agents = [{ name: 'B', models: M('m1') }];
	p.scripts.agent = async (s) => { assert.match(s.read('src/half.mjs'), /half/); s.put({ 'src/rest.mjs': 'export {};\n' }); await s.call('finish', { approach: '接着做', note: '补完' }); };
	p.engine.start();
	await p.until(() => p.st('a') === 'closed');
	assert.match(p.main('src/half.mjs'), /half/); assert.equal(p.hub.issue(id).owner, 'B');
});

test('04 合并冲突：不算打回次数，先同步主分支、带着冲突标记返工', async (t) => {
	const seen = [];
	const p = await project({ leaves: [leaf('a', { 'src/core.mjs': 'export const LIMIT = 20;\n' }), leaf('b', { 'src/core.mjs': 'export const LIMIT = 30;\n' })], agent: async (s) => {
		seen.push([p.hub.issue(s.issue).leaf, /<{7}/.test(s.read('src/core.mjs')), /Resolve the conflicts first/.test(s.brief)]);
		if (seen.at(-1)[1]) { await s.call('finish', { approach: '没看见冲突', note: 'x' }).catch(() => {}); }
		await coder(() => p.hub)(s);
	} });
	t.after(p.close);
	const first = p.scripts.agent;
	p.scripts.agent = async (s) => { if (/<{7}/.test(s.read('src/core.mjs'))) { seen.push([p.hub.issue(s.issue).leaf, true, /Resolve the conflicts first/.test(s.brief)]); assert.match(await s.call('check'), /1 file with unresolved conflicts/); await coder(() => p.hub)(s); } else await first(s); };
	await p.until(() => p.st('a') === 'closed' && p.st('b') === 'closed');
	const late = p.hub.all('select * from issues where round>0');
	assert.equal(late.length, 0, '冲突不计入打回次数');
	assert.ok(seen.some((row) => row[1] && row[2]));
	assert.doesNotMatch(p.main('src/core.mjs'), /<{7}|>{7}/);
	assert.ok(p.hub.all("select body from comments where role='system'").some((row) => /conflicts with the main branch/.test(row.body)));
});

test('05 已被别的提交解决：撤销自己的改动，由 QA 在主分支上复验', async (t) => {
	const same = { checks: [mark('src/core.mjs', '20')] };
	const p = await project({ leaves: [leaf('a', { 'src/core.mjs': 'export const LIMIT = 20;\n' }, same), leaf('b', { 'src/core.mjs': 'export const LIMIT = 20; // b\n' }, same)], agent: async (s) => {
		if (/<{7}/.test(s.read('src/core.mjs'))) {
			assert.match(await s.call('already_solved', { commit: 'deadbeef', note: '瞎写的' }), /There is no such commit on the main branch/);
			await s.call('already_solved', { commit: (await s.call('main_log')).split(' ')[0], note: '主分支上已经是 20' });
		}
		await coder(() => p.hub)(s);
	} });
	t.after(p.close);
	await p.until(() => p.st('a') === 'closed' && p.st('b') === 'closed');
	await p.settle();
	assert.equal(p.hub.all("select * from issues where mode='solved' and result='done'").length, 1);
	assert.doesNotMatch(git(p.root, 'branch'), /issue\//);
	assert.match(sessions(p, 'qa').at(-1).brief, /which is already on the main branch, solves this task/);
});

test('05b 说主分支上已经做好了，其实没有：QA 附的命令在主分支上确认失败，加进检查，回来接着做', async (t) => {
	const check = `node -e "process.exit(require('fs').existsSync('src/new.mjs') ? 0 : 1)"`;
	const p = await project({ leaves: [leaf('a', { 'src/new.mjs': 'export {};\n' })], agent: async (s) => {
		if (p.hub.issue(1).round === 0) await s.call('already_solved', { commit: (await s.call('main_log')).split(' ')[0], note: '看着像做过了' });
		assert.deepEqual(p.hub.issue(1).checks, [check]); await coder(() => p.hub)(s);
	}, qa: async (s) => {
		if (p.hub.issue(1).mode === 'solved') await s.call('verdict', { pass: false, problems: [{ where: 'src/new.mjs', now: '没有这个文件', expect: '有', verify: '看一眼' }], check });
		await approve(s);
	} });
	t.after(p.close);
	await p.until(() => p.hub.issue(1)?.result === 'done');
	assert.equal(p.main('src/new.mjs'), 'export {};'); assert.equal(p.hub.issue(1).round, 1);
});

test('06 工程师返工几轮后说做不下去，转给 PMO；改写后从主分支重新开始，不另开分支，旧内容留在历史里', async (t) => {
	let rewritten = false;
	const p = await project({ leaves: [leaf('a', { 'src/old_way.mjs': 'export {};\n' })], qa: async (s) => { if (rewritten) await approve(s); await reject(s); }, agent: async (s) => {
		if (rewritten) assert.equal(s.read('src/old_way.mjs'), null, '文件从主分支重新开始');
		else if (p.hub.issue(1).round === 4) await s.call('give_up', { kind: 'missing', reason: '要求前后矛盾' });
		await coder(() => p.hub)(s);
	}, pmo: async (s) => {
		if (s.kind !== 'blocked') return '没有缺口';
		assert.match(s.brief, /sent back by QA 4 times/); assert.equal(p.hub.issue(1).round, 4);
		assert.match(await s.call('resolve', { issue: 1, action: 'reopen', note: '' }), /note is missing/);
		rewritten = true;
		await s.call('resolve', { issue: 1, action: 'reopen', note: '换一种做法', set: { detail: JSON.stringify({ files: { 'src/new_way.mjs': 'export {};\n' } }) } });
	} });
	t.after(p.close);
	await p.until(() => p.st('a') === 'closed');
	assert.equal(p.main('src/old_way.mjs'), null); assert.ok(p.main('src/new_way.mjs') !== null);
	assert.match(git(p.root, 'log', '--name-only', '--format=', 'main'), /old_way/);
	assert.equal(sessions(p, 'qa').length, 5);
});

test('07 依赖没完成就搁置：不发布、不占配额，也不能把被依赖的任务直接终止', async (t) => {
	const p = await project({ config: { quota: 2 }, leaves: [leaf('接口', null, { detail: JSON.stringify({ stuck: '缺资料' }) }), leaf('页面', null, { deps: ['接口'] }), leaf('别的1'), leaf('别的2')], pmo: async (s) => { if (s.kind === 'blocked') await s.call('ask_human', { question: '资料在哪？' }); return ''; } });
	t.after(p.close);
	await p.until(() => p.st('别的1') === 'closed' && p.st('别的2') === 'closed' && p.notices('question').length === 1);
	assert.equal(p.st('接口'), 'blocked'); assert.equal(p.hub.leaf('页面').state, 'planned');
	assert.match(refused(() => p.hub.resolve(p.id('接口'), { action: 'void', note: '不做了' })), /页面 depends on 接口, which is void/);
	p.hub.resolve(p.id('接口'), { action: 'reopen', note: '补了资料', set: { detail: JSON.stringify({ files: { 'src/api.mjs': 'export {};\n' } }) } });
	await p.until(() => p.st('页面') === 'closed');
});

run('08 工程师放弃：原因必填，任务不关闭，别人也领不走，先等 PMO', { leaves: [leaf('a')], autostart: false }, async (p) => {
	p.hub.myWork('A'); const [id] = p.hub.claim('A');
	assert.match(refused(() => p.hub.block('A', id, ' ')), /Say why/);
	assert.match(refused(() => p.hub.block('B', id, '我来')), /now belongs to someone else/);
	p.hub.block('A', id, '没有接口文档');
	p.hub.myWork('B'); assert.deepEqual(p.hub.claim('B'), []);
	assert.equal(p.hub.issue(id).status, 'blocked'); assert.equal(p.hub.issue(id).result, null); assert.ok(p.hub.hasEvents('blocked'));
});

test('09 人类中途调整目标：确认后才暂停，每条没关闭的任务都要有处置，改完才恢复', async (t) => {
	let release; const gate = new Promise((resolve) => { release = resolve; });
	const p = await project({ config: { quota: 5 }, leaves: [leaf('留'), leaf('改'), leaf('停'), leaf('后续', null, { deps: ['停'] })], agent: async (s) => {
		const name = p.hub.issue(s.issue).leaf;
		if (/新要求/.test(s.brief)) { s.put({ 'src/v2.mjs': 'export const v = 2;\n' }); await s.call('finish', { approach: '按新要求', note: '好了' }); }
		if (name === '改' || name === '停') { s.put({ [`src/${name}.mjs`]: 'export {};\n' }); await s.wait(60_000); }
		await gate; await coder(() => p.hub)(s);
	}, pmo: async (s) => {
		if (/The human has confirmed proposal #2/.test(s.brief)) {
			assert.match(await s.call('pause', { confirm: 1 }), /^Paused\./);
			assert.match(await s.call('save_wbs', { goals: ['G1'], change: [{ id: '后续', set: { deps: ['改'] } }], confirm: 2 }), /^Saved\./);
			assert.match(await s.call('resume', { changes: [{ issue: p.id('留'), action: 'keep' }] }), /These tasks have no decision yet: #2, #3$/);
			assert.match(await s.call('resume', { changes: [{ issue: 1, action: 'keep' }, { issue: 2, action: 'rewrite', note: '按新目标', set: { detail: '新要求' } }, { issue: 3, action: 'void', note: '新目标不需要' }] }), /^Work continues/);
			return '调整完成';
		}
		if (s.kind === 'talk') { await s.call('propose', { text: '改成新目标', goals: [{ id: 'G1', text: '新目标' }] }); return '请确认'; }
		return '没有缺口';
	} });
	t.after(p.close);
	await p.until(() => ['改', '停'].every((name) => p.id(name) && existsSync(join(p.engine.repo.path(p.id(name)), `src/${name}.mjs`))) && sessions(p, 'agent').length === 3);
	p.engine.say('方向要改');
	await p.until(() => p.hub.pendingProposal());
	assert.equal(p.hub.paused, null, '只是提案，还没确认，系统照常运行');
	p.engine.say('同意');
	await p.until(() => p.hub.leaf('停').state === 'void' && !p.hub.paused);
	release();
	await p.until(() => p.notices('delivered').length === 1);
	assert.equal(p.hub.one("select text from goals").text, '新目标');
	assert.match(p.main('src/v2.mjs'), /2/); assert.equal(p.main('src/停.mjs'), null);
	assert.equal(sessions(p, 'agent').find((row) => row.issue === 3).ended, 'aborted', '被终止的任务，会话立即停掉');
	assert.match(git(p.root, 'show', 'issue/3:src/停.mjs'), /export/, '终止的任务保留分支，内容找得回来');
	assert.ok(!existsSync(p.engine.repo.path(3)));
});

test('10 人类一直讨论、没有确认：系统不停，照常交付', async (t) => {
	const p = await project({ leaves: [leaf('a'), leaf('b', null, { deps: ['a'] })], pmo: async (s) => {
		if (s.kind === 'talk') { assert.match(await s.call('pause', { confirm: 99 }), /The human has not confirmed a change of goals/); return '可以讨论'; }
		return '没有缺口';
	} });
	t.after(p.close);
	for (let k = 0; k < 5; k += 1) { p.engine.say('要不要换个方向？我再想想'); await new Promise((resolve) => setTimeout(resolve, 60)); }
	await p.until(() => p.notices('delivered').length === 1 && p.hub.unheard().length === 0);
	assert.equal(p.hub.paused, null); assert.ok(p.notices('reply').length >= 2);
});

test('11c 审查时主分支已经合进别的任务：写明那些内容不在这份改动里是正常的，QA 不会当成被弄丢', async (t) => {
	const p = await project({ agents: ['A', 'B'], leaves: [leaf('先', null, { title: '状态筛选' }), leaf('后', null, { title: '截止日期' })], agent: async (s) => {
		s.put({ [`src/i${s.issue}.mjs`]: 'export {};\n' });
		if (s.issue === p.id('后')) for (let n = 0; n < 400 && p.st('先') !== 'closed'; n += 1) await s.wait(20);
		await s.call('finish', { approach: '写', note: '好了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('先') === 'closed' && p.st('后') === 'closed');
	const [first, second] = sessions(p, 'qa');
	assert.doesNotMatch(first.brief, /Merged into the main branch in the meantime/);
	assert.match(second.brief, /## Merged into the main branch in the meantime\n- issue 1: 状态筛选\n[\s\S]*it is normal that they are not in it[\s\S]*do not send the work back for that/);
});

test('11b 集成审查时还有任务没合并：开场消息写明它们不算缺口，PMO 不用再补一条重复的', async (t) => {
	let release; const hold = new Promise((resolve) => { release = resolve; }), briefs = [];
	const p = await project({ agents: ['A', 'B'], leaves: [leaf('先', null, { title: '优先级' }), leaf('后', null, { title: '截止日期' }), leaf('再后', null, { title: '状态筛选', deps: ['后'] })], pmo: async (s) => { s.step(); if (s.kind === 'integrate') briefs.push(s.brief); return '没有缺口'; }, agent: async (s) => {
		if (s.issue === p.id('后')) await hold;
		s.put({ [`src/i${s.issue}.mjs`]: 'export {};\n' }); await s.call('finish', { approach: '写', note: '好了' });
	} });
	t.after(() => { release(); return p.close(); });
	await p.until(() => briefs.length === 1);
	assert.match(briefs[0], /Tasks that are not finished yet: #2 “截止日期” \(in progress\), 再后 “状态筛选” \(not published\)\. What they cover is not on the main branch yet\. That is not a gap, so do not create the same tasks again\./);
	release(); await p.until(() => p.notices('delivered').length === 1);
	assert.doesNotMatch(briefs.at(-1), /Tasks that are not finished yet/, '全部关闭以后不再提');
});

test('11 集成审查被人类打断：先回应人类，审查稍后重做，不漏', async (t) => {
	let reviews = 0;
	const p = await project({ leaves: [leaf('a')], pmo: async (s) => {
		if (s.kind === 'talk') return '在的';
		reviews += 1;
		if (reviews === 1) await s.wait(60_000);
		return '没有缺口';
	} });
	t.after(p.close);
	await p.until(() => reviews === 1);
	p.engine.say('进度怎么样？');
	await p.until(() => p.notices('delivered').length === 1);
	const kinds = sessions(p, 'pmo').map((row) => row.kind);
	assert.deepEqual(kinds, ['integrate', 'talk', 'integrate']);
});

test('12 模型服务中断：不算任务失败，不计返工和审查次数，恢复后接着做', async (t) => {
	const clock = ticker(), down = { agent: true, qa: true, pmo: true };
	const gated = (role, next) => async (s) => { if (down[role]) throw new Down(); return next(s); };
	const p = await project({ clock, leaves: [leaf('a'), leaf('b')], agent: gated('agent', (s) => coder(() => p.hub)(s)), qa: gated('qa', approve), pmo: gated('pmo', async () => '没有缺口') });
	t.after(p.close);
	const revive = async (role) => { down[role] = false; clock.add(11); p.engine.kick(); };
	await p.until(() => sessions(p, 'agent').length === 2 && p.engine.idle);
	assert.equal(p.st('a'), 'claimed'); assert.equal(p.hub.all('select * from attempts').length, 0);
	p.engine.kick(); await p.settle(); assert.equal(sessions(p, 'agent').length, 2, '10 分钟内不反复重试');
	await revive('agent');
	await p.until(() => p.st('a') === 'in_review' && p.st('b') === 'in_review' && sessions(p, 'qa').length === 1 && p.engine.idle);
	await revive('qa');
	await p.until(() => p.st('a') === 'closed' && p.st('b') === 'closed' && sessions(p, 'pmo').length > 0 && p.engine.idle);
	await revive('pmo');
	await p.until(() => p.notices('delivered').length === 1);
	assert.equal(p.hub.count('select coalesce(sum(round),0) n from issues'), 0);
});

for (const [name, point] of [['更新主分支之前', 'before'], ['更新主分支之后、关闭任务之前', 'after']]) test(`13 合并途中断电（${name}）：重启后接着完成，主分支没有坏代码，也不误报外来提交`, async (t) => {
	const p = await project({ leaves: [leaf('a'), leaf('b')] });
	t.after(p.close);
	const { repo: tree } = p.engine, advance = tree.advance.bind(tree); let hit = false;
	tree.advance = async (from, to) => { if (point === 'after') await advance(from, to); hit = true; throw new Error('断电'); };
	await p.until(() => hit);
	await p.reopen();
	await p.until(() => p.notices('delivered').length === 1);
	assert.equal(p.hub.all("select * from issues where result='done'").length, 2);
	assert.equal(p.hub.get('outside'), null);
	assert.equal(git(p.root, 'worktree', 'list').split('\n').length, 1);
});

test('14 人类在主目录放的文件：不阻塞、不改动，PMO 看内容判断，看不懂就问，只问一次', async (t) => {
	const mine = 'export const LIMIT = 99; // 人类正在改\n';
	const p = await project({ autostart: false, leaves: [leaf('a', { 'src/core.mjs': 'export const LIMIT = 20;\n', 'src/new.mjs': 'export {};\n' }), leaf('b', null, { deps: ['a'] })], pmo: async (s) => {
		const listed = /# Files the human put into the main folder[^#]*/.exec(s.brief)?.[0] ?? '';
		if (/竞品/.test(listed)) await s.call('mark_file', { path: '调研.md', use: 'use', note: '竞品资料' });
		if (/tmp\.bin/.test(listed)) await s.call('ask_human', { question: 'tmp.bin 是做什么的？' });
		return '没有缺口';
	} });
	t.after(p.close);
	put(p.root, { 'src/core.mjs': mine, '调研.md': '竞品分析\n', 'tmp.bin': '\u0000\u0001' });
	p.engine.start();
	await p.until(() => p.notices('delivered').length === 1);
	assert.equal(read(p.root, 'src/core.mjs'), mine, '人类改过的文件一个字都没动');
	assert.match(p.main('src/core.mjs'), /20/); assert.ok(read(p.root, 'src/new.mjs') !== null, '没动过的文件跟着更新');
	assert.equal(read(p.root, '调研.md'), '竞品分析\n'); assert.equal(p.hub.get('human_files')['调研.md'].use, 'use');
	assert.equal(p.notices('question').length, 1); assert.equal(p.notices('kept').length, 1);
	assert.deepEqual(git(p.root, 'status', '--porcelain').split('\n').map((row) => row.slice(-6)).length, 3);
});

test('15 人类直接提交到主分支：不阻塞，PMO 审查时能看到，项目命令重新试跑', async (t) => {
	const p = await project({ leaves: [leaf('a'), leaf('b', null, { deps: ['a'] })] });
	t.after(p.close);
	await p.until(() => p.st('a') === 'closed');
	put(p.root, { 'src/hand.mjs': 'export {};\n' }); git(p.root, 'add', '-A'); git(p.root, 'commit', '-qm', '人类手工提交');
	await p.until(() => p.notices('delivered').length === 1);
	await p.settle();
	assert.ok(p.main('src/hand.mjs') !== null); assert.match(p.hub.get('outside'), /人类手工提交/); assert.equal(p.hub.get('commands_ok'), true);
});

test('15b 程序自己提交 .gitignore，还没登记完就有人去看主分支：认得出是自己提交的，不误报外来提交', async (t) => {
	const p = await project({ autostart: false, files: { ...BASE, '.gitignore': 'deps/\n' }, goals: [], commands: null, config: { poll_seconds: 0.02 }, pmo: async (s) => { if (s.kind === 'talk') await s.call('set_commands', COMMANDS); return '登记好了'; } });
	t.after(p.close);
	const { repo: tree } = p.engine, advance = tree.advance.bind(tree);
	tree.advance = async (...args) => { const kept = await advance(...args); await new Promise((resolve) => setTimeout(resolve, 200)); return kept; };   // 主分支已经更新，函数还没返回
	p.engine.start(); p.engine.say('先登记命令');
	await p.until(() => p.hub.get('ignored') === true);
	await p.settle();
	assert.match(p.main('.gitignore'), /deps\/\n\.ai-team\//); assert.equal(p.hub.get('outside'), null); assert.equal(p.hub.get('commands_ok'), true);
});

test('16 识别主分支和启动检查：拿不准就交给人类，不硬猜', async () => {
	assert.deepEqual(await inspect(repo(BASE, { branch: 'master' })), { ready: true, main: 'master' });
	const two = repo(BASE, { branch: 'develop' }); git(two, 'branch', 'feature');
	const probe = await inspect(two); assert.equal(probe.code, 'no_main'); assert.deepEqual(probe.branches, ['develop', 'feature']);
	assert.equal((await inspect(two, 'develop')).ready, true);
	git(two, 'update-ref', 'refs/remotes/origin/develop', 'HEAD'); git(two, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
	assert.deepEqual(await inspect(two), { ready: true, main: 'develop' });
	const plain = mkdtempSync(join(tmpdir(), 'ai-team-core-')); put(plain, { '密钥.env': 'x', 'a.js': '1', '.ai-team/hub.db': 'x' });
	assert.equal((await inspect(plain)).code, 'no_repo');
	chmodSync(plain, 0o555);                                             // 人类还没同意，预览不能往项目目录里写任何东西
	try { assert.deepEqual((await preview(plain)).sort(), ['a.js', '密钥.env']); } finally { chmodSync(plain, 0o755); }
	assert.equal(existsSync(join(plain, '.git')), false, '只是预览，还没有创建');
	const home = process.env.HOME, usual = process.env.GIT_CONFIG_GLOBAL; process.env.GIT_CONFIG_GLOBAL = join(plain, 'gitconfig'); put(plain, { gitconfig: '[user]\nname = 李四\nemail = li@example.com\n' });
	try { await create(plain); } finally { process.env.GIT_CONFIG_GLOBAL = usual; process.env.HOME = home; }
	assert.doesNotMatch(git(plain, 'ls-files'), /ai-team/); assert.match(git(plain, 'log', '--format=%an'), /李四/);
	mkdirSync(join(two, 'sub')); assert.equal((await inspect(join(two, 'sub'))).code, 'not_top');
});

run('17 依赖包不在全新目录里：登记命令时就暴露', { files: { ...BASE, '.gitignore': '.ai-team/\ndeps/\n', 'tests/dep.t.mjs': "import '../deps/lib.mjs';\nexport default { ok() {} };\n" }, commands: null, goals: [], autostart: false }, async (p) => {
	put(p.root, { 'deps/lib.mjs': 'export {};\n' });
	p.hub.setCommands(COMMANDS);
	const bad = await p.engine.verifyCommands(); assert.equal(bad.ok, false); assert.match(bad.detail, /^The test command failed \(node tests\/run\.mjs\):\n/);
	p.hub.setCommands({ ...COMMANDS, build: `node -e "require('fs').mkdirSync('deps',{recursive:true});require('fs').writeFileSync('deps/lib.mjs','')"` });
	assert.equal((await p.engine.verifyCommands()).ok, true);
});

test('18 测试不能同时跑：登记不通过，先发布的只有负责修好它的任务', async (t) => {
	const lock = join(mkdtempSync(join(tmpdir(), 'ai-team-core-')), 'lock');
	const port = (path) => `import { mkdirSync, rmdirSync } from 'node:fs'; const d = ${path}; mkdirSync(d); await new Promise((r) => setTimeout(r, 250)); rmdirSync(d); console.log('AI_TEAM_RESULT passed=1 failed=0');\n`;
	const p = await project({ files: { ...BASE, 'tests/port.mjs': port(JSON.stringify(lock)) }, commands: { ...COMMANDS, test: 'node tests/port.mjs' }, verified: false, autostart: false,
		leaves: [leaf('普通'), leaf('让测试能并行', { 'tests/port.mjs': port(`${JSON.stringify(lock)} + process.pid`) }, { setup: true })] });
	t.after(p.close);
	const result = await p.engine.verifyCommands();
	assert.equal(result.ok, false); assert.match(result.detail, /The tests pass when run alone, but \d of 3 copies running at the same time failed/);
	p.engine.start();
	await p.until(() => p.hub.all('select * from issues').length > 0);
	assert.deepEqual(p.hub.all('select leaf from issues').map((row) => row.leaf), ['让测试能并行']);
	await p.until(() => p.st('普通') === 'closed', 60_000);
	assert.equal(p.hub.get('commands_ok'), true);
});

test('19 审查时撞上环境冲突：独占重跑能过就不打回，记下来交给 PMO', async (t) => {
	const root = repo({ ...BASE, 'tests/once.mjs': `import { existsSync, rmSync } from 'node:fs'; const f = process.env.AI_TEAM_TRIP19; if (existsSync(f)) { rmSync(f); process.exit(1); }\n` });
	process.env.AI_TEAM_TRIP19 = join(root, '.git', 'trip');
	const p = await project({ root, autostart: false, leaves: [leaf('a')], commands: { ...COMMANDS, test: 'node tests/once.mjs' }, qas: [] });
	t.after(p.close);
	p.engine.start();
	await p.until(() => p.st('a') === 'in_review' && p.engine.idle);
	put(root, { '.git/trip': 'x' }); p.roster.qas.push({ name: 'Q', models: M('m1') }); p.engine.kick();
	await p.until(() => p.notices('delivered').length === 1);
	assert.equal(p.hub.issue(1).round, 0); assert.equal(p.hub.get('flaky').length, 1);
	assert.match(sessions(p, 'pmo', 'integrate')[0].brief, /Commands that pass alone but fail when several run at the same time/);
});

run('20 同一条任务同时只有一个 QA；换人后，旧结论作废', { leaves: [leaf('a')], autostart: false }, async (p) => {
	p.hub.myWork('A'); const [id] = p.hub.claim('A'), head = git(p.root, 'rev-parse', 'HEAD');
	p.hub.submit('A', id, { mode: 'code', head, note: '好了' });
	assert.match(refused(() => p.hub.submit('A', id, { mode: 'code', head, note: '再交一次' })), /This task is in_review, so nothing can be handed in/);
	assert.equal(p.hub.dispatch('Q1').id, id); assert.equal(p.hub.dispatch('Q2'), null); assert.equal(p.hub.issue(id).reviewer, 'Q1');
	p.hub.undispatch('Q1', id); assert.equal(p.hub.dispatch('Q2').id, id);
	assert.match(refused(() => p.hub.verdict('Q1', id, { head, pass: true })), /This verdict is out of date/);
	assert.match(refused(() => p.hub.verdict('Q2', id, { head, pass: false })), /Say what the problems are/);
	p.hub.verdict('Q2', id, { head, pass: true }); assert.equal(p.hub.issue(id).status, 'merging');
});

test('22 非编程任务：答复写进任务，QA 审过就关闭，没有分支；空答复交不上去', async (t) => {
	const clock = ticker(), p = await project({ clock, leaves: [leaf('日期', null, { kind: 'reply', title: '调研日期格式', detail: JSON.stringify({ answer: '用 ISO 8601' }) }), leaf('空的', null, { kind: 'reply', detail: '{}' })], agent: async (s) => {
		const { answer } = JSON.parse(p.hub.issue(s.issue).detail);
		if (!answer) { assert.match(await s.call('answer', { text: ' ' }), /text is missing/); return '忘了交'; }
		await s.call('answer', { text: answer });
	}, qa: async (s) => { assert.match(s.brief, /## The answer handed in\n用 ISO 8601/); await approve(s); } });
	t.after(p.close);
	for (let k = 0; k < 4; k += 1) { await p.settle(); clock.add(3); p.engine.kick(); }
	await p.until(() => p.st('日期') === 'closed' && p.st('空的') === 'blocked');
	assert.ok(p.hub.talk(2).some((row) => /the session ended without handing in an answer/.test(row.body)));
	assert.equal(git(p.root, 'branch', '--list', 'issue/*'), ''); assert.equal(p.hub.issue(1).result, 'done');
});

test('22b 答复类任务到了模型自己的上限：笔记留给下一次会话，QA 审的是答复，不是笔记', async (t) => {
	const p = await project({ leaves: [leaf('日期', null, { kind: 'reply', title: '调研日期格式' })], handoff: () => '笔记：资料在 docs/a.md 第 3 节', agent: async (s) => {
		if (!/笔记：资料在 docs\/a.md 第 3 节/.test(s.brief)) s.full();
		await s.call('answer', { text: '用 ISO 8601' });
	}, qa: async (s) => { assert.match(s.brief, /## The answer handed in\n用 ISO 8601/); assert.doesNotMatch(s.brief, /资料在 docs/); await approve(s); } });
	t.after(p.close);
	await p.until(() => p.st('日期') === 'closed');
	assert.equal(sessions(p, 'agent').length, 2);
});

run('23 按产能发布：在线工程师数 × 配额，待审的不占', { leaves: Array.from({ length: 20 }, (_, k) => leaf(`L${k}`, null, { prio: k === 19 ? 9 : 0 })), autostart: false }, async (p) => {
	const total = () => p.hub.count('select count(*) n from issues'), head = git(p.root, 'rev-parse', 'HEAD');
	assert.equal(total(), 0); p.hub.myWork('A'); assert.equal(total(), 3); p.hub.myWork('B'); assert.equal(total(), 6);
	assert.equal(p.hub.issue(1).leaf, 'L19', '优先级高的先发');
	const got = p.hub.claim('A'); assert.equal(got.length, 3); assert.deepEqual(p.hub.claim('A'), []);
	p.hub.submit('A', got[0], { mode: 'code', head, note: '好了' }); p.hub.myWork('A');
	assert.equal(total(), 7); assert.equal(p.hub.claim('A').length, 1);
});

test('24 补充任务要挂目标；补多少轮都行，只计数；其他目标不受影响', async (t) => {
	let k = 0;
	const p = await project({ goals: [{ id: 'G1', text: '做一个好用的系统' }, { id: 'G2', text: '另一个' }], leaves: [leaf('a'), leaf('z', null, { goal: 'G2' })], pmo: async (s) => {
		if (k >= 11 || !p.hub.openGoals().some((goal) => goal.id === 'G1')) return '没有缺口';
		assert.match(await s.call('save_wbs', { leaves: [leaf('无主', null, { goal: 'G9' })] }), /does not belong to any goal/);
		k += 1; assert.match(await s.call('save_wbs', { leaves: [leaf(`补${k}`)] }), /^Saved\./);
		return '还差一点';
	} });
	t.after(p.close);
	await p.until(() => p.notices('delivered').length === 1, 90_000);
	assert.equal(p.hub.one("select extra from goals where id='G1'").extra, 11); assert.equal(p.hub.one("select state from goals where id='G2'").state, 'closed');
	assert.deepEqual([...new Set(p.notices().map((row) => row.kind))].filter((kind) => kind !== 'reply' && kind !== 'team'), ['delivered'], '补充轮次不打扰人类');      // team：第一次打开项目时说一次守则在哪
});

run('26 待审期间工程师下线：不影响审查；打回后没人返工就退回，换人接着改', { leaves: [leaf('a')], autostart: false }, async (p) => {
	let at = Date.now(); p.hub.now = () => at;
	p.hub.myWork('A'); const [id] = p.hub.claim('A'), head = git(p.root, 'rev-parse', 'HEAD'); p.hub.submit('A', id, { mode: 'code', head, note: '好了' });
	at += 20 * MIN; p.hub.sweep(); assert.equal(p.hub.issue(id).status, 'in_review');
	p.hub.dispatch('Q'); p.hub.verdict('Q', id, { head, pass: false, problems: '不对' }); assert.equal(p.hub.issue(id).status, 'changes_requested');
	at += 6 * MIN; p.hub.sweep(); assert.equal(p.hub.issue(id).status, 'open'); assert.equal(p.hub.issue(id).round, 1);
	p.hub.myWork('B'); assert.deepEqual(p.hub.claim('B'), [id]);
});

test('27 有任务卡住就不交付，也不无声停住：PMO 试过两次仍没结果，告诉人类一次', async (t) => {
	const p = await project({ leaves: [leaf('x'), leaf('y', null, { detail: JSON.stringify({ stuck: '缺权限' }) })] });
	t.after(p.close);
	await p.until(() => p.notices('stalled').length > 0 && p.engine.idle);
	p.engine.say('进展如何？');
	for (let k = 0; k < 5; k += 1) { p.engine.kick(); await p.settle(); }
	assert.equal(p.notices('delivered').length, 0);
	const told = p.notices('stalled'); assert.match(told[0].text, /#2「y」卡住了[\s\S]*缺权限/); assert.equal(told.length, 1);
	const used = sessions(p, 'pmo').length; for (let k = 0; k < 5; k += 1) { p.engine.kick(); await p.settle(); } assert.equal(sessions(p, 'pmo').length, used, '没有新情况就不再花 token');
	p.hub.resolve(2, { action: 'reopen', note: '给了权限', set: { detail: '{}' } });
	await p.until(() => p.notices('delivered').length === 1);
});

test('28 人类直接叫停：立刻停止发新活，PMO 不能替人类恢复，人类说继续才继续', async (t) => {
	const p = await project({ leaves: [leaf('a'), leaf('b', null, { deps: ['a'] })], agent: async (s) => { if (p.hub.issue(s.issue).leaf === 'a') p.engine.say('停'); await coder(() => p.hub)(s); } });
	t.after(p.close);
	await p.until(() => p.hub.paused === 'human' && p.engine.idle);
	assert.equal(p.st('a'), 'in_review', '正在做的做完照常提交'); assert.equal(sessions(p, 'qa').length, 0);
	assert.match(refused(() => p.hub.resume({ changes: [] })), /only the human can resume it/);
	assert.equal(p.engine.say('继续'), 'resumed');
	await p.until(() => p.notices('delivered').length === 1);
});

test('28b 审查到一半人类叫停：这次审查作废，回复里要说清楚，人类说继续以后重审', async (t) => {
	let first = true;
	const p = await project({ leaves: [leaf('a')], qa: async (s) => { if (first) { first = false; p.engine.say('停'); await s.wait(20_000); } await approve(s); } });
	t.after(p.close);
	await p.until(() => p.hub.paused === 'human' && p.engine.idle);
	assert.equal(p.st('a'), 'in_review'); assert.equal(sessions(p, 'qa').length, 1);
	assert.match(p.notices('reply').at(-1).text, /正在审的作废，恢复后重审/);
	p.engine.say('继续'); await p.until(() => p.notices('delivered').length === 1);
	assert.equal(sessions(p, 'qa').length, 2);
});

test('29 配置分两级，项目级覆盖用户级；写错的配置直接报出来', () => {
	const home = mkdtempSync(join(tmpdir(), 'ai-team-core-')), root = mkdtempSync(join(tmpdir(), 'ai-team-core-'));
	put(home, { '.ai-team/config.yaml': 'quota: 2\nretry_minutes: 50\nroles:\n  agent:\n    models: [{provider: p, model: 用户级}]\n  qa:\n    prompt: 严格一点\n' });
	put(root, { '.ai-team/config.yaml': 'retry_minutes: 20\nroles:\n  agent:\n    models: [{provider: p, model: 项目级}]\n' });
	const c = loadConfig(root, home);
	assert.deepEqual([c.quota, c.retry_minutes, c.lease_minutes, c.roles.agent.models[0].model, c.roles.qa.prompt], [2, 20, 5, '项目级', '严格一点']);
	assert.equal(loadConfig(mkdtempSync(join(tmpdir(), 'ai-team-core-')), root).retry_minutes, 20);
	for (const [text, want] of [['quote: 3', /unknown setting quote/], ['quota: 0', /quota must be a whole number of 1 or more/], ['quota: "3"', /must be a whole number/], ['roles: {agent: {models: []}}', /roles\.agent\.models must be a list/], ['roles: {agent: {models: [{provider: p}]}}', /each entry with a model/], ['roles: {agent: {models: [{model: m, provider: 3}]}}', /each entry with a model/], ['roles: 3', /roles must be a set of key: value pairs/]]) { put(root, { '.ai-team/config.yaml': text }); assert.throws(() => loadConfig(root, home), want); }
});

test('30 提交用用户自己的身份，不出现任何 Agent 标识；不触发用户的提交钩子', async (t) => {
	const root = repo(); put(root, { '.git/hooks/pre-commit': '#!/bin/sh\nexit 1\n' }); (await import('node:fs')).chmodSync(join(root, '.git/hooks/pre-commit'), 0o755);
	const p = await project({ root, leaves: [leaf('a'), leaf('b')], agents: ['小明'], qas: ['小红'] });
	t.after(p.close);
	await p.until(() => p.notices('delivered').length === 1);
	assert.deepEqual([...new Set(git(root, 'log', '--format=%an <%ae>|%cn <%ce>', 'main').split('\n'))], ['张三 <zhang@example.com>|张三 <zhang@example.com>']);
	assert.doesNotMatch(git(root, 'log', '--format=%B', 'main'), /小明|小红|agent|co-authored|m1/i);
});

run('31 确认只认人类明确的话；一份提案只能抵一次，之后再补充就计轮次', { leaves: [leaf('a')], autostart: false }, async (p) => {
	const { engine, hub } = p, id = hub.propose('加目标', [{ id: 'G2', text: '第二个' }]);
	for (const text of ['确认一下进度', '我不同意', '可以，但是再改改', '确认 #99', '同意大方向，细节再聊']) { engine.say(text); assert.ok(hub.pendingProposal(), text); }
	assert.equal(engine.say('确认。'), 'confirmed'); assert.equal(hub.queue().at(-1).offer, id, '排着队，轮到就照着做');
	hub.saveWbs({ goals: ['G2'], leaves: [leaf('g2', null, { goal: 'G2' })], confirm: id });
	assert.equal(hub.one("select extra from goals where id='G2'").extra, 0);
	hub.saveWbs({ leaves: [leaf('g3', null, { goal: 'G2' })], confirm: id }); assert.equal(hub.one("select extra from goals where id='G2'").extra, 1);
	assert.match(refused(() => hub.saveWbs({ goals: ['G3'] })), /Only the human decides on new or changed goals/);
	const old = hub.propose('旧', []), fresh = hub.propose('新', []); assert.match(refused(() => hub.confirm(old)), /is no longer waiting for an answer/); hub.confirm(fresh);
});

run('32 同一条卡住的任务重开几次都行，不用人类确认；次数记着，PMO 看得到', { leaves: [leaf('a')], autostart: false }, async (p) => {
	const { hub } = p; hub.myWork('A');
	for (let k = 0; k < 8; k += 1) { const [id] = hub.claim('A'); hub.block('A', id, '不行'); hub.resolve(id, { action: 'reopen', note: '再试' }); }
	assert.equal(hub.issue(1).status, 'open'); assert.equal(hub.issue(1).reopened, 8);
});

run('33 WBS 校验：成环、缺依赖、没有验收标准、编号重复，全部整批退回', { leaves: [leaf('a')], autostart: false }, async ({ hub }) => {
	const n = () => hub.count('select count(*) n from wbs');
	for (const [leaves, want] of [[[leaf('b', null, { deps: ['c'] }), leaf('c', null, { deps: ['b'] })], /The dependencies form a loop: b → c → b/], [[leaf('b', null, { deps: ['没有'] })], /b depends on 没有, which does not exist/], [[leaf('ok'), leaf('b', null, { accept: ' ' })], /“b” has no acceptance criteria/], [[leaf('a')], /There is already a task a/], [[leaf('b', null, { kind: 'x' })], /kind must be code or reply/], [[leaf('b', null, { checks: 'npm test' })], /checks must be a list of texts/]]) { assert.match(refused(() => hub.saveWbs({ leaves })), want); assert.equal(n(), 1); }
	assert.equal(hub.one('select extra from goals').extra, 0, '被退回的不计轮次');
	hub.myWork('A'); assert.match(refused(() => hub.saveWbs({ change: { a: { title: 'x' } } })), /a has been published and can no longer be changed here/); assert.match(refused(() => hub.saveWbs({ drop: ['a'] })), /a has been published and can no longer be deleted here/);
});

test('34 集成测试没过而 PMO 没补任务：不闭环，会再催，最后告诉人类', async (t) => {
	const p = await project({ files: { ...BASE, 'accept/all.mjs': 'process.exit(1);\n' }, commands: { ...COMMANDS, integration: 'node accept/all.mjs' }, leaves: [leaf('a')] });
	t.after(p.close);
	await p.until(() => p.notices('stalled').length === 1 && p.engine.idle);
	assert.match(p.notices('stalled')[0].text, /目标 G1 没有未完成的任务，但集成测试没有通过/); assert.equal(p.notices('delivered').length, 0);
	assert.deepEqual(sessions(p, 'pmo').map((row) => row.kind), ['integrate', 'stalled', 'stalled']);
});

test('35 没有工程师或没有 QA：说清楚缺谁，补上后自动继续', async (t) => {
	const p = await project({ leaves: [leaf('a')], agents: [], qas: [] });
	t.after(p.close);
	await p.until(() => p.notices('stalled').some((row) => /没有工程师/.test(row.text)));
	p.roster.agents.push({ name: 'A', models: M('m1') }); p.engine.kick();
	await p.until(() => p.notices('stalled').some((row) => /没有 QA/.test(row.text)));
	p.roster.qas.push({ name: 'Q', models: M('m1') }); p.engine.kick();
	await p.until(() => p.notices('delivered').length === 1);
});

test('36 程序自身反复出错：同一条任务 3 次后转给 PMO，不原地打转', async (t) => {
	const clock = ticker(), p = await project({ clock, leaves: [leaf('a')] });
	t.after(p.close);
	p.engine.repo.open = async () => { throw new Error('磁盘满了'); };
	for (let k = 0; k < 4; k += 1) { await p.settle(); clock.add(3); p.engine.kick(); }
	await p.until(() => p.st('a') === 'blocked');
	assert.ok(p.hub.talk(1).some((row) => /Something went wrong 3 times in a row: 磁盘满了/.test(row.body)));
});

test('37 人类的话不会丢：PMO 处理到一半断电，重启后重新处理', async (t) => {
	let first = true;
	const p = await project({ goals: [], pmo: async (s) => { if (first) { first = false; await s.wait(60_000); } return `收到：${/做个计算器/.test(s.brief)}`; } });
	t.after(p.close);
	p.engine.say('做个计算器'); await p.until(() => !first);
	await p.reopen();
	await p.until(() => p.notices('reply').length === 1);
	assert.equal(p.notices('reply')[0].text, '收到：true');
});

test('38 暂停期间不审查、不合并；目标调整后 PMO 忘了恢复，会被催，最后告诉人类', async (t) => {
	const p = await project({ leaves: [leaf('a')], pmo: async (s) => {
		if (/The human has confirmed proposal/.test(s.brief)) { await s.call('pause', { confirm: 2 }); return '改好了'; }
		return '嗯';
	} });
	t.after(p.close);
	await p.until(() => p.notices('delivered').length === 1);
	p.hub.propose('调整', []); assert.equal(p.engine.say('确认'), 'confirmed');
	await p.until(() => p.notices('stalled').length === 1 && p.engine.idle);
	assert.match(p.notices('stalled')[0].text, /目标调整后系统一直停着/); assert.equal(p.hub.paused, 'goal');
});

test('39 模型会话总数有上限，PMO 不排队', async (t) => {
	let live = 0, peak = 0;
	const p = await project({ config: { max_sessions: 2, quota: 5 }, agents: ['A', 'B'], leaves: Array.from({ length: 6 }, (_, k) => leaf(`L${k}`)), agent: async (s) => { live += 1; peak = Math.max(peak, live); try { await s.wait(80); await coder(() => p.hub)(s); } finally { live -= 1; } } });
	t.after(p.close);
	p.engine.say('在吗'); await p.until(() => p.notices('reply').length > 0); assert.equal(p.notices('delivered').length, 0);
	await p.until(() => p.notices('delivered').length === 1, 60_000);
	assert.equal(peak, 2);
});

test('41 几个工程师轮流领任务，不会全被第一个领走', async (t) => {
	const p = await project({ agents: ['A', 'B', 'C'], leaves: ['a', 'b', 'c'].map((id) => leaf(id)) });
	t.after(p.close);
	await p.until(() => p.notices('delivered').length === 1);
	assert.deepEqual(p.hub.all('select owner from issues order by id').map((row) => row.owner), ['A', 'B', 'C']);
});

test('40 每个会话都带项目命令，用量按角色记录', async (t) => {
	const p = await project({ leaves: [leaf('a')] });
	t.after(p.close);
	await p.until(() => p.notices('delivered').length === 1);
	for (const row of p.trace) assert.match(row.system, /Build: node -e/);
	const rows = p.hub.all('select role,sum(input+output) used from runs group by role');
	assert.deepEqual(rows.map((row) => row.role).sort(), ['agent', 'pmo', 'qa']); assert.ok(rows.every((row) => row.used > 0));
});

run('42 命令跑不通时，setup 任务不能排在普通任务后面：两边会互相等，保存时就退回并说明怎么改', { autostart: false, leaves: [leaf('修好命令', null, { setup: true })] }, async (p) => {
	const { hub } = p, save = (leaves, more = {}) => refused(() => hub.saveWbs({ leaves, ...more }));
	hub.commandsVerified(false, '集成测试没有通过'); hub.myWork('A'); const [id] = hub.claim('A'); hub.block('A', id, '太大');
	// 原任务太大，拆成一串：只有最后收口的那条标了 setup
	const chain = (...setup) => ['解析', '匹配', '收口'].map((name, n, all) => leaf(name, null, { deps: n > 0 ? [all[n - 1]] : [], setup: setup.includes(name) }));
	assert.match(save(chain('收口')), /Until the project commands pass, only setup tasks are published\. “收口” waits for “解析”, which is not marked setup/);
	assert.match(save(chain('解析', '收口')), /“收口” waits for “匹配”/, '只标第一条，做完它又会停住');
	assert.equal(save(chain('解析', '匹配', '收口')), null);
	assert.equal(refused(() => hub.resolve(id, { action: 'void', note: '拆小' })), null); hub.publish(); assert.equal(p.st('解析'), 'open');
	assert.equal(save([leaf('文档', null, { deps: ['收口'] })]), null, '普通任务排在 setup 后面没有问题');
	// 已有的任务也能补标，不用删掉重建
	assert.equal(save([], { change: { 文档: { setup: true } } }), null); assert.equal(hub.leaf('文档').setup, 1);
	hub.commandsVerified(true); assert.equal(save([leaf('清理'), leaf('打包', null, { setup: true, deps: ['清理'] })]), null, '命令跑通之后不拦');
});

run('43 拆分卡住的 setup 任务：新计划还没理顺，不能先把原任务终止', { autostart: false, leaves: [leaf('修好命令', null, { setup: true })] }, async (p) => {
	const { hub } = p; hub.saveWbs({ leaves: [leaf('解析'), leaf('收口', null, { deps: ['解析'] })] });
	hub.commandsVerified(false, '集成测试没有通过'); hub.myWork('A'); const [id] = hub.claim('A'); hub.block('A', id, '太大');
	assert.match(refused(() => hub.resolve(id, { action: 'void', note: '拆小' })), /needs a task marked setup/); assert.equal(hub.issue(id).status, 'blocked');
	hub.saveWbs({ change: { 解析: { setup: true } } });
	assert.equal(refused(() => hub.resolve(id, { action: 'void', note: '拆小' })), null); hub.publish(); assert.equal(p.st('解析'), 'open');
});

test('44 修命令的活可以拆成几条 setup 依次做：前面几条不要求集成测试已经全部通过，提示词要写明', async (t) => {
	const files = { 甲: { 'src/a.mjs': 'export {};\n' }, 乙: { 'src/b.mjs': 'export {};\n' }, 丙: { 'src/c.mjs': 'export {};\n' } }, seen = [];
	const p = await project({ commands: { ...COMMANDS, integration: `node -e "for(const f of ['a','b'])require('fs').accessSync('src/'+f+'.mjs')"` }, verified: 'real',
		leaves: [leaf('甲', files.甲, { setup: true }), leaf('乙', files.乙, { setup: true, deps: ['甲'] }), leaf('丙', files.丙, { deps: ['乙'] })],
		agent: async (s) => { seen.push([p.hub.issue(s.issue).leaf, p.hub.get('commands_ok')]); await coder(() => p.hub)(s); } });
	t.after(p.close);
	await p.until(() => p.notices('delivered').length === 1, 60_000);
	assert.deepEqual(seen, [['甲', false], ['乙', false], ['丙', true]]);
	assert.match(p.trace.find((row) => row.role === 'pmo').system, /split it into several tasks that follow one another, all marked setup/);
});

/** 集成测试要等 src/b.mjs 出现才通过：只做完 a 的话，项目会停住。 */
const needsB = { files: { ...BASE, 'accept/all.mjs': "import { existsSync } from 'node:fs';\nprocess.exit(existsSync('src/b.mjs') ? 0 : 1);\n" }, commands: { ...COMMANDS, integration: 'node accept/all.mjs' }, leaves: [leaf('a')] };
const quiet = async (p) => { for (let k = 0; k < 3; k += 1) { p.engine.kick(); await p.settle(); } };

test('45 PMO 问了人类，人类也回答了，项目还停着：算新情况，接着催，不会从此没人管', async (t) => {
	let stalled = 0;
	const p = await project({ ...needsB, pmo: async (s) => {
		if (s.kind === 'talk') return '好的，已经安排';                       // 嘴上答应，计划没有动
		if (s.kind !== 'stalled') { s.step(); return '没有缺口'; }
		stalled += 1;
		if (stalled === 1) await s.call('ask_human', { question: '补一条任务，还是改验收？' });
		else await s.call('save_wbs', { leaves: [leaf('b', { 'src/b.mjs': 'export {};\n' })] });
		return '处理了';
	} });
	t.after(p.close);
	await p.until(() => p.notices('question').length === 1 && p.engine.idle);
	await quiet(p); assert.equal(stalled, 1, '等人类回答的时候不催');
	p.engine.say('补一条任务');
	await p.until(() => p.notices('delivered').length === 1, 20_000);
	assert.equal(stalled, 2);
});

test('46 告诉过人类项目停住了，人类发话后 PMO 改了计划但没改对：接着催；计划没动就不再说第二遍', async (t) => {
	let fix = false, seen = 0;
	const p = await project({ ...needsB, pmo: async (s) => {
		if (s.kind === 'talk' && fix) { await s.call('set_commands', { ...needsB.commands, build: 'node -e 0' }); return '计划改好了'; }
		if (s.kind === 'stalled') { seen += 1; if (fix) { await s.call('save_wbs', { leaves: [leaf('b', { 'src/b.mjs': 'export {};\n' }, { setup: true })] }); return '补上了'; } }
		s.step(); return '没有缺口';
	} });
	t.after(p.close);
	await p.until(() => p.notices('stalled').length === 1 && p.engine.idle); assert.equal(seen, 2);
	p.engine.say('进展如何？'); await quiet(p); assert.equal(seen, 2); assert.equal(p.notices('stalled').length, 1);
	fix = true; p.engine.say('按你的想法改');
	await p.until(() => p.notices('delivered').length === 1, 20_000);
	assert.equal(seen, 3);
});

test('47 卡住的任务问过人类，人类回答后 PMO 没有处理：接着催，不会一直挂着', async (t) => {
	const kinds = [], p = await project({ leaves: [leaf('a', null, { detail: JSON.stringify({ stuck: '缺密钥' }) })], pmo: async (s) => {
		kinds.push(s.kind);
		if (s.kind === 'blocked') await s.call('ask_human', { question: '密钥放在哪？' });
		if (s.kind === 'stalled') await s.call('resolve', { issue: 1, action: 'reopen', note: '密钥有了', set: { detail: '{}' } });
		s.step(); return '收到';
	} });
	t.after(p.close);
	await p.until(() => p.notices('question').length === 1 && p.engine.idle);
	await quiet(p); assert.deepEqual(kinds, ['blocked'], '等人类回答的时候不催');
	p.engine.say('放在 .env 里了');
	await p.until(() => p.notices('delivered').length === 1, 20_000);
	assert.deepEqual(kinds.slice(0, 3), ['blocked', 'talk', 'stalled']);
});

test('48 人类说“确认，选 A”：程序不替他拿主意，PMO 读懂以后登记；PMO 不能替人类答应', async (t) => {
	const p = await project({ goals: [], pmo: async (s) => {
		if (/The human has confirmed proposal #1/.test(s.brief)) return '开工了';
		if (!p.hub.pendingProposal()) {
			assert.match(await s.call('propose', { text: '方案 A（推荐）或方案 B', goals: [{ id: 'G1', text: '做 A' }] }), /The program tells you when they do[\s\S]*do not ask them to choose something and agree in the same sentence/);
			return '方案发出来了';
		}
		assert.match(s.brief, /# Proposal #1 is waiting for the human\n[\s\S]*call accept_proposal and put the number of that chat line in said/);
		assert.match(await s.call('pause', { confirm: 1 }), /The human has not confirmed a change of goals/);
		const lines = [...s.brief.matchAll(/chat (\d+), (human|PMO)(?:, not answered yet)?: (.*)/g)].map(([, id, who, text]) => ({ id: Number(id), who, text })), at = (who, text) => lines.find((row) => row.who === who && row.text === text).id;
		assert.match(await s.call('accept_proposal', { said: at('human', '做个工具') }), /said that before they saw proposal #1/);
		assert.match(await s.call('accept_proposal', { said: at('PMO', '方案发出来了') }), /was not said by the human/);
		assert.match(await s.call('accept_proposal', { said: 999 }), /There is no chat 999/);
		if (lines.at(-1).text === 'B 要多久？') { assert.match(await s.call('accept_proposal', { said: lines.at(-1).id }), /does not contain a yes/); return 'B 要两天'; }
		await s.call('accept_proposal', { said: lines.at(-1).id });
		assert.fail('登记了确认，这次会话就结束');
	} });
	t.after(p.close);
	p.engine.say('做个工具');
	await p.until(() => p.hub.pendingProposal() && p.engine.idle);
	assert.match(p.notices('proposal')[0].text, /要改或者要选别的方案，直接说。同意就回复“确认”[^。]*马上开始执行（提案 #1）。$/);
	assert.equal(p.engine.say('B 要多久？'), 'heard');
	await p.until(() => p.hub.unheard().length === 0 && p.engine.idle);
	assert.equal(p.hub.pendingProposal().id, 1);
	assert.equal(p.engine.say('确认，选 A'), 'heard');
	await p.until(() => p.notices('reply').at(-1)?.text === '开工了' && p.engine.idle);
	assert.equal(p.hub.pendingProposal(), undefined); assert.equal(p.hub.one('select state from proposals').state, 'confirmed');
	assert.deepEqual(sessions(p, 'pmo').map((row) => row.kind), ['talk', 'talk', 'talk', 'talk']);
});

/** 前后都是无关的字，要紧的话在正中间。 */
const buried = (word, size) => { const pad = '说明。'.repeat(Math.ceil(size / 6)); return `${pad}${word}${pad}`; };

test('49 人和成员写的话给全：看的人没有别的办法看到原文，截掉的部分等于没说过', async (t) => {
	const briefs = { talk: [], blocked: [] };
	const p = await project({ goals: [], handoff: () => buried('笔记里要紧的', 9000), pmo: async (s) => {
		briefs[s.kind]?.push(s.brief);
		if (s.kind === 'blocked') { await s.call('resolve', { issue: s.issues?.[0] ?? 1, action: 'reopen', note: '接着做' }); return '好'; }
		if (/The human has confirmed proposal/.test(s.brief)) { await s.call('save_wbs', { goals: ['G1'], leaves: [leaf('a')], confirm: 1 }); return '开工'; }
		if (s.kind === 'talk' && !p.hub.pendingProposal() && !p.hub.get('confirmed')) { await s.call('propose', { text: buried('提案里要紧的', 6000), goals: [{ id: 'G1', text: '示例目标' }] }); return '方案已发出'; }
		return '没有缺口';
	}, agent: async (s) => {
		const turn = p.trace.filter((row) => row.role === 'agent').length;
		if (turn === 1) s.full();                                          // 到了模型自己的上限，留下交接笔记
		if (turn === 2) { assert.match(s.brief, /笔记里要紧的/); await s.call('give_up', { kind: 'missing', reason: buried('卡住的原因里要紧的', 5000) }); }
		if (turn === 4) assert.match(s.brief, /审查意见里要紧的/);
		s.put({ [`src/i${turn}.mjs`]: `export const v = ${turn};\n` }); await s.call('finish', { approach: '按要求实现', note: '好了' });
	}, qa: async (s) => {
		if (p.trace.filter((row) => row.role === 'qa').length > 1) return approve(s);
		await s.call('verdict', { pass: false, problems: [{ where: 'src/i3.mjs', now: buried('审查意见里要紧的', 5000), expect: '好', verify: '看' }] });
	} });
	t.after(p.close);
	p.engine.say(buried('人类的要求里要紧的', 5000));
	await p.until(() => p.hub.pendingProposal() && p.engine.idle);
	p.engine.say('方案我再看看'); await p.until(() => briefs.talk.length === 2 && p.engine.idle);
	p.engine.say('确认'); await p.until(() => p.notices('delivered').length === 1, 60_000);
	assert.match(briefs.talk[0], /人类的要求里要紧的/, 'PMO 要看到人类的完整要求');
	assert.match(briefs.talk[1], /# Proposal #1 is waiting for the human\n[\s\S]*提案里要紧的/); assert.match(briefs.talk[2], /The human has confirmed proposal #1:\n[\s\S]*提案里要紧的/, 'PMO 要按人类确认过的完整提案落实');
	assert.match(briefs.blocked[0], /卡住的原因里要紧的/); assert.match(briefs.blocked[0], /笔记里要紧的/, '重新拆任务要用到笔记');
});

test('50 特别长的内容不塞进开场消息，全文存成文件并写明路径，用 read 能看全', async (t) => {
	const seen = {}, full = (brief, word) => { const file = /The full text, \d+ characters, is in (\S+) — use read/.exec(brief)?.[1]; assert.ok(file, `没有写明 ${word} 的全文在哪`); return readFileSync(file, 'utf8'); };
	const huge = buried('日志里要紧的', 90_000), code = `// ${buried('改动里要紧的', 60_000)}\nexport const big = 1;\n`;
	const p = await project({ leaves: [leaf('a')], agent: async (s) => { s.put({ 'src/big.mjs': code }); await s.call('finish', { approach: '写好了', note: '好了' }); }, pmo: async (s) => { if (s.kind === 'talk') seen.talk ??= [s.brief, full(s.brief, '对话')]; return '收到'; },
		qa: async (s) => { seen.qa ??= [s.brief, full(s.brief, '改动')]; return approve(s); } });
	t.after(p.close);
	p.engine.say(huge);
	await p.until(() => p.notices('delivered').length === 1 && seen.talk);
	assert.equal(seen.talk[1], huge); assert.match(seen.qa[1], /改动里要紧的/);
	for (const [brief] of Object.values(seen)) assert.ok(brief.length < 40_000, `开场消息有 ${brief.length} 字`);
});

test('51 确认过的目标只写编号就能写入，原文由程序取：不让 PMO 一字不差地抄几百字', async (t) => {
	const text = `${'每条规则都要落实，'.repeat(60)}以上都做到才算完成`;
	const p = await project({ goals: [], pmo: async (s) => {
		if (!/The human has confirmed proposal/.test(s.brief)) { if (s.kind === 'talk') await s.call('propose', { text: '方案', goals: [{ id: 'G1', text }] }); return '好'; }
		assert.match(s.brief, /When you write the goals, set confirm to 1 and give only their ids/);
		assert.equal(s.tools.find((tool) => tool.name === 'save_wbs').parameters.properties.goals.items.type, 'string', '工具里没有写原文的地方');
		assert.match(await s.call('save_wbs', { goals: ['G2'], leaves: [leaf('a')], confirm: 1 }), /Goal G2 is not what the human confirmed/, '没确认过的目标写不进去');
		assert.match(await s.call('save_wbs', { goals: ['G1'], leaves: [leaf('a')], confirm: 1 }), /^Saved\./);
		return '开工';
	} });
	t.after(p.close);
	p.engine.say('做个工具'); await p.until(() => p.hub.pendingProposal() && p.engine.idle);
	p.engine.say('确认'); await p.until(() => p.notices('delivered').length === 1);
	assert.equal(p.hub.one("select text from goals where id='G1'").text, text);
});

test('52 QA 的打回意见缺了一项，当场退回补全：工程师看到的意见必须是完整的', async (t) => {
	const replies = [], row = { where: 'src/i1.mjs', now: '引号配错了' };
	const p = await project({ leaves: [leaf('a')], qa: async (s) => {
		if (p.hub.issue(s.issue).round > 0) return approve(s);
		// 模型在 JSON 文字里写了没转义的双引号，文字断在那里，后面的内容和后面的项都丢了，整份仍然是合法的 JSON
		replies.push(await s.call('verdict', { pass: false, problems: [{ ...row, expect: '改好', verify: '看代码' }, { ...row, expect: '先识别 `' }] }));
		replies.push(await s.call('verdict', { pass: false, problems: [{ ...row, expect: ' ', verify: '跑一遍' }] }));
		await s.call('verdict', { pass: false, problems: [{ ...row, expect: '先识别 `"工单@柏川"`', verify: '跑第 1967 条' }] });
	} });
	t.after(p.close);
	await p.until(() => p.st('a') === 'closed');
	assert.equal(replies.length, 2, '残缺的意见不能算结论'); assert.match(replies[0], /problems\[1\]\.verify is missing/); assert.match(replies[1], /problems\[0\]\.expect is missing/);
	for (const reply of replies) assert.match(reply, /write double quotes as/, '要告诉模型多半是哪里写错了');
	const said = p.hub.talk(p.id('a')).filter((note) => note.role === 'qa').map((note) => note.body);
	assert.equal(said.length, 1); assert.match(said[0], /Expected: 先识别 `"工单@柏川"`\n   How to verify: 跑第 1967 条/);
});

test('53 每个工具的必填项都在同一处检查，缺了就退回，不会带着残缺的内容执行', async (t) => {
	const seen = new Map(), empty = async (s) => { for (const tool of s.tools) { const need = tool.parameters.required ?? []; if (need.length > 0) seen.set(`${s.role} ${tool.name}`, [need, await tool.run({})]); } };
	const p = await project({ goals: [{ id: 'G1', text: '示例目标' }], leaves: [leaf('a')], agent: async (s) => { await empty(s); await coder(() => p.hub)(s); }, qa: async (s) => { await empty(s); await approve(s); }, pmo: async (s) => { await empty(s); return '没有缺口'; } });
	t.after(p.close);
	await p.until(() => p.notices('delivered').length === 1);
	for (const [name, [need, reply]] of seen) for (const key of need) assert.match(String(reply), new RegExp(`^Not carried out: [^.]*\\b${key}\\b[^.]* (?:is|are) missing\\.`), name);
	for (const name of ['agent finish', 'agent give_up', 'agent declare', 'qa verdict', 'pmo propose', 'pmo set_commands', 'pmo ask_human']) assert.ok(seen.has(name), name);
	assert.equal(p.notices('question').length, 0, '没有写问题就不能发给人类');
});

test('54 对话太长被宿主换成摘要以后，任务原文还找得回来：每个会话都能重新看，不用凭摘要推断要求', async (t) => {
	const seen = new Map(), again = async (s) => {
		// 宿主压缩时只留系统提示词和工具，开场消息会被换成一份摘要
		assert.match(s.system, /call read_task first and read the original again[^\n]*As long as you can still see your opening message there is no need to call read_task/, `${s.role} 不知道去哪找原文，或者一开场就重复读一遍`);
		seen.set(`${s.role} ${s.kind}`, [await s.call('read_task'), s.brief]);
	};
	const p = await project({ goals: [], pmo: async (s) => {
		await again(s);
		if (/The human has confirmed proposal/.test(s.brief)) { await s.call('save_wbs', { goals: ['G1'], leaves: [leaf('a'), leaf('b', null, { kind: 'reply', detail: JSON.stringify({ answer: '用 ISO 8601' }) })], confirm: 1 }); return '开工'; }
		if (s.kind === 'talk') await s.call('propose', { text: '方案', goals: [{ id: 'G1', text: '示例目标' }] });
		return '好';
	}, agent: async (s) => { await again(s); await coder(() => p.hub)(s); }, qa: async (s) => { await again(s); await approve(s); } });
	t.after(p.close);
	p.engine.say('做个工具'); await p.until(() => p.hub.pendingProposal() && p.engine.idle);
	p.engine.say('确认'); await p.until(() => p.notices('delivered').length === 1);
	for (const role of ['pmo', 'agent', 'qa']) assert.ok([...seen.keys()].some((key) => key.startsWith(role)), role);
	for (const [name, [text, brief]] of seen) assert.equal(text, brief, name);
});

test('55 任务的验收标准引用了目标：工程师和 QA 都看得到目标原文，并且知道只做、只验自己这一条', async (t) => {
	const text = '交付时长工具。第一节 单位：支持 ms、s、m。第二节 错误信息：空串报“时长不能为空”。', briefs = new Map();
	const keep = (s) => briefs.set(`${s.role} ${s.kind}`, s.brief);
	const p = await project({ goals: [{ id: 'G1', text }], leaves: [leaf('a', null, { accept: '错误信息符合 G1 第二节' }), leaf('b', null, { kind: 'reply', detail: JSON.stringify({ answer: '用毫秒' }) })],
		agent: async (s) => { keep(s); await coder(() => p.hub)(s); }, qa: async (s) => { keep(s); await approve(s); } });
	t.after(p.close);
	await p.until(() => p.notices('delivered').length === 1);
	assert.deepEqual([...briefs.keys()].sort(), ['agent code', 'agent reply', 'qa review']);
	for (const [name, brief] of briefs) {
		assert.ok(brief.includes(text), `${name} 看不到目标原文`);
		assert.match(brief, /(?:Do|Review) only the task above/, `${name} 会以为要把整个目标做完`);
		assert.ok(brief.indexOf('## Acceptance criteria') < brief.indexOf(text), `${name}：先是自己的任务，目标放在后面作参考`);
	}
});
