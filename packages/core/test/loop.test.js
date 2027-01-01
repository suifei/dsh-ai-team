/** 执行闭环：最佳成果保护、程序判定进退、换模型接手、限定改动范围。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { solve } from '../lib/loop.js';
import { render } from '../lib/messages.js';
import { clip, describe } from '../lib/score.js';
import { approve, BASE, COMMANDS, Down, git, leaf, M, project, put, read, repo, untimed } from './kit.js';

/** 8 个函数各有一个错误，8 个用例各测一个。写 bad(n) 就能精确得到 n 个失败。 */
const N = 8;
const source = (wrong) => Array.from({ length: N }, (_, k) => `export const f${k} = () => ${wrong.includes(k) ? -1 : k};\n`).join('');
const bad = (count, from = 0) => source(Array.from({ length: count }, (_, k) => (k + from) % N));
const EIGHT = { ...BASE, 'src/eight.mjs': bad(8), 'tests/run.mjs': BASE['tests/run.mjs'],
	'accept/eight.mjs': `import * as m from '../src/eight.mjs'; let failed = 0; for (let k = 0; k < ${N}; k += 1) if (m['f' + k]() !== k) { failed += 1; console.log('not ok ' + failed + ' - f' + k); } console.log('AI_TEAM_RESULT passed=' + (${N} - failed) + ' failed=' + failed); process.exitCode = failed ? 1 : 0;` };
const CHECK = 'node accept/eight.mjs';
const eight = (id = 'fix', more = {}) => leaf(id, {}, { title: '修好 8 个函数', checks: [CHECK], ...more });
const failing = (root) => { try { git(root, 'status'); } catch { return null; } return (read(root, 'src/eight.mjs')?.match(/=> -1/g) ?? []).length; };
const sessions = (p, role = 'agent') => p.trace.filter((row) => row.role === role);
const verdicts = (p, id) => p.hub.list('attempts', { issue: id }).map((row) => `${row.before.failed}→${row.after.failed} ${row.verdict}`);

test('重演 8→2→1→6：变差的结果被丢弃，下一次从 1 接着做，不是从 6', async (t) => {
	const starts = [];
	const p = await project({ files: EIGHT, leaves: [eight()], agent: async (s) => {
		starts.push(failing(s.cwd));
		if (starts.length === 1) {
			s.put({ 'src/eight.mjs': bad(2) }); assert.match(await s.call('check'), /^Result: 2 failing \(tests: all pass\)\. Better than before, saved as the best result/);
			s.put({ 'src/eight.mjs': bad(1) }); assert.match(await s.call('check'), /^Result: 1 failing \(tests: all pass\)\. Better than before, saved as the best result/);
			s.put({ 'src/eight.mjs': bad(6, 1) }); assert.match(await s.call('check'), /^Result: 6 failing \(tests: all pass\)\. Worse than the best result so far, 1 failing \(tests: all pass\)\. Go back with restore_best/);
			assert.match(await s.call('finish', { approach: '整体重写', note: '全部修好了' }), /^This cannot be handed in yet, because not everything passes\. Result: 6 failing/); return;               // 模型自称修好了
		}
		s.put({ 'src/eight.mjs': bad(0) }); assert.match(await s.call('check'), /^Result: everything passes.*You can call finish now\./);
		await s.call('finish', { approach: '只改剩下的一个', note: '修好最后一个' });
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'closed');
	assert.deepEqual(starts, [8, 1]);
	assert.match(sessions(p)[1].brief, /## Best result so far\n1 failing \(tests: all pass\)/);
	assert.match(sessions(p)[1].brief, /Attempt 1 \(m1\): 整体重写 → 8 failing \(tests: all pass\) → 1 failing \(tests: all pass\), better, saved\. the last change made it worse, 6 failing \(tests: all pass\), so the best result saved on the way was restored; handed in while the checks were failing/);
	assert.equal(p.main('src/eight.mjs'), bad(0).trim());
	assert.equal(sessions(p, 'qa').length, 1, 'QA 只在程序检查全过之后才启动');
});

test('做不成时，最佳成果留在任务分支上，交给 PMO 的是完整记录', async (t) => {
	const p = await project({ files: EIGHT, leaves: [eight()], agent: async (s) => {
		const n = p.hub.list('attempts', { issue: s.issue, epoch: 0 }).length;
		s.put({ 'src/eight.mjs': [bad(2), bad(1), bad(6, 1), bad(5, 1), bad(7, 1), bad(3, 1)][n] ?? bad(4, 1) });
		if (n === 6) await s.call('give_up', { kind: 'hard', reason: '六种做法都不行' });
		await s.call('finish', { approach: `做法${n + 1}`, note: '好了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'blocked' && p.notices('stalled').length > 0);
	const id = p.id('fix');
	assert.deepEqual(verdicts(p, id).slice(0, 6), ['8→2 better', '2→1 better', '1→6 worse', '1→5 worse', '1→7 worse', '1→3 worse']);
	assert.equal(git(p.root, 'show', `issue/${id}:src/eight.mjs`), bad(1).trim(), '分支上是失败 1 个的那版');
	const report = p.hub.talk(id).find((row) => row.body.startsWith('Gave up: ')).body;
	assert.match(report, /Best result so far: 1 failing \(tests: all pass\)\./); assert.match(report, /做法3 → 1 failing \(tests: all pass\) → 6 failing \(tests: all pass\), worse, reverted/);
	assert.match(p.hub.talk(id, 'zh').find((row) => row.role === 'agent').body, /^放弃：六种做法都不行\n最佳成果：失败 1 项（测试全过），已保留在任务分支上。\n尝试记录：\n[\s\S]*做法3 → 失败 1 项（测试全过） → 失败 6 项（测试全过），变差，已退回/, '同一条留言，人类看到的是中文');
	assert.equal(sessions(p, 'qa').length, 0, '没做成的任务不花 QA 的 token');
	assert.match(sessions(p, 'pmo')[0].brief, /做法3/);
	assert.equal(sessions(p, 'pmo').filter((row) => row.kind === 'blocked').length, 2, 'PMO 处理两次没结果就告诉人类');
});

test('工程师说解决不了就换更强的模型接手，弱模型的无效改动不带过去', async (t) => {
	const p = await project({ files: EIGHT, models: M('弱', '强'), leaves: [eight()], agent: async (s) => {
		if (s.model.model === '强') { s.put({ 'src/eight.mjs': bad(0) }); await s.call('finish', { approach: '找到根因', note: '好了' }); }
		s.put({ 'src/x.mjs': 'export const n = 1;\n' }); await s.call('give_up', { kind: 'hard', reason: '乱试没有用' });
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'closed');
	assert.deepEqual(sessions(p).map((row) => row.model), ['弱', '强']);
	assert.match(sessions(p)[1].brief, /## You are taking over\n[\s\S]*choose an approach that differs from all those listed above/); assert.match(sessions(p)[1].brief, /Not solved: 乱试没有用\. A stronger model takes over: 强\./);
	assert.equal(p.main('src/x.mjs'), null, '弱模型的无效改动没有混进去');
});

test('执行能力识别：弱模型在 3 条任务上都没做成，之后直接从强模型起步', async (t) => {
	const p = await project({ files: { ...EIGHT, ...Object.fromEntries([1, 2, 3, 4].map((k) => [`src/w${k}.mjs`, 'export const v = 0;\n'])) }, models: M('弱', '强'), config: { quota: 1 },
		leaves: [1, 2, 3, 4].map((k) => leaf(`w${k}`, {}, { checks: [`node -e "import('./src/w${k}.mjs').then(m=>process.exit(m.v===1?0:1))"`], deps: k > 1 ? [`w${k - 1}`] : [] })), agent: async (s) => {
			if (s.model.model === '弱') await s.call('give_up', { kind: 'hard', reason: '做不出来' });
			s.put({ [`src/${p.hub.issue(s.issue).leaf}.mjs`]: 'export const v = 1;\n' });
			await s.call('finish', { approach: '试试', note: 'x' });
		} });
	t.after(p.close);
	await p.until(() => p.st('w4') === 'closed', 60_000);
	const used = (name) => sessions(p).filter((row) => row.issue === p.id(name)).map((row) => row.model);
	assert.deepEqual(used('w1'), ['弱', '强']);
	assert.deepEqual(used('w4'), ['强']);
	assert.equal(p.hub.ability('弱'), 0);
});

test('范围外的改动：没声明就不检查，会话结束时还原；声明过理由的保留并交给 QA 判断', async (t) => {
	let round = 0;
	const p = await project({ files: EIGHT, leaves: [eight('fix', { scope: ['src/eight.mjs'] })], agent: async (s) => {
		round += 1;
		s.put({ 'src/eight.mjs': bad(round === 1 ? 3 : 0), 'src/core.mjs': 'export const LIMIT = 11;\n', 'docs/a.md': 'x\n' });
		assert.match(await s.call('check'), /^Not run\. These files are outside the scope of the task: docs\/a\.md, src\/core\.mjs\./);
		if (round === 2) { await s.call('declare', { what: 'path', target: 'src/core.mjs', reason: '上限要一起改' }); s.put({ 'docs/a.md': null }); }
		await s.call('finish', { approach: '改', note: '好了' });
	}, qa: async (s) => { assert.match(s.brief, /## Exceptions the engineer declared\n- a file outside the scope, src\/core\.mjs: 上限要一起改/); await approve(s); } });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'closed');
	assert.deepEqual(p.hub.list('attempts')[0].note[0], { say: 'reverted_outside', files: ['docs/a.md', 'src/core.mjs'] });
	assert.match(p.main('src/core.mjs'), /11/); assert.equal(p.main('docs/a.md'), null);
});

test('删掉失败的测试不算改善，也不能提交', async (t) => {
	const files = { ...BASE, 'src/core.mjs': 'export const LIMIT = -1;\n', 'tests/more.t.mjs': 'export default { a() {}, b() {} };\n' };
	const p = await project({ files, commands: { build: '无', test: 'node tests/run.mjs', integration: '无' }, verified: 'real', leaves: [leaf('修', {}, { setup: true })], agent: async (s) => {
		if (p.hub.list('attempts', { issue: s.issue, epoch: 0 }).length === 0) { s.put({ 'tests/core.t.mjs': null }); assert.match(await s.call('check'), /^Result: everything passes \(2 tests\)\. 1 test is missing compared with the main branch, so this does not count as better\./); assert.match(await s.call('finish', { approach: '删测试', note: '全过了' }), /^This cannot be handed in yet.*1 test is missing/); return; }
		assert.ok(s.read('tests/core.t.mjs'), '被删的测试已经恢复');
		s.put({ 'src/core.mjs': 'export const LIMIT = 5;\n' }); await s.call('finish', { approach: '改代码', note: '好了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('修') === 'closed');
	assert.equal(p.main('tests/core.t.mjs') !== null, true);
});

test('回复到了模型自己的上限还没做完：保留进度接着做，不当成做完，也不退回', async (t) => {
	const p = await project({ leaves: [leaf('大功能', {})], agent: async (s) => {
		const n = p.hub.list('attempts', { issue: s.issue, epoch: 0 }).length + 1;
		assert.equal(s.read(`src/part${n - 1}.mjs`) !== null, n > 1, '上一段的成果还在');
		s.put({ [`src/part${n}.mjs`]: `export const p = ${n};\n` });
		if (n === 4) await s.call('finish', { approach: '分段完成', note: '四部分都写完了' });
		s.full();
	} });
	t.after(p.close);
	await p.until(() => p.st('大功能') === 'closed');
	assert.equal(sessions(p).length, 4); assert.match(p.main('src/part1.mjs'), /1/); assert.match(p.main('src/part4.mjs'), /4/);
});

test('改到一半断电：重启后先和最佳成果比，变差的半成品退掉', async (t) => {
	let hang = true;
	const p = await project({ files: EIGHT, leaves: [eight()], agent: async (s) => {
		if (!hang) { assert.equal(failing(s.cwd), 1); s.put({ 'src/eight.mjs': bad(0) }); await s.call('finish', { approach: '接着做', note: '好了' }); }
		s.put({ 'src/eight.mjs': bad(1) }); await s.call('check'); s.put({ 'src/eight.mjs': bad(6, 1) }); hang = false; await s.wait(60_000);
	} });
	t.after(p.close);
	await p.until(() => !hang);
	const dir = p.engine.repo.path(p.id('fix'));
	assert.equal(failing(dir), 6, '断电时目录里是变差的半成品');
	await p.reopen();
	await p.until(() => p.st('fix') === 'closed');
	assert.equal(p.main('src/eight.mjs'), bad(0).trim());
});

test('被别的程序干扰造成的失败：独占重跑确认，不误判成变差', async (t) => {
	const root = repo({ ...EIGHT, 'accept/flaky.mjs': `import { existsSync, rmSync } from 'node:fs'; const f = process.env.AI_TEAM_TRIP; if (existsSync(f)) { rmSync(f); console.log('AI_TEAM_RESULT passed=0 failed=9'); process.exit(1); }` });
	process.env.AI_TEAM_TRIP = join(root, '.git', 'trip');
	const p = await project({ root, leaves: [eight('fix', { checks: [CHECK, 'node accept/flaky.mjs'] })], agent: async (s) => {
		s.put({ 'src/eight.mjs': bad(3) }); await s.call('check');
		put(root, { '.git/trip': 'x' }); s.put({ 'src/eight.mjs': bad(1) });                    // 环境突然捣乱一次
		assert.match(await s.call('check'), /^Result: 1 failing \(tests: all pass\)\. Better than before/);
		s.put({ 'src/eight.mjs': bad(0) }); await s.call('finish', { approach: '逐个修', note: '好了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'closed');
});

/** 5 个函数各有一个测试，跟着项目的测试命令一起跑。加上原有的一个，主分支一共 6 个测试。 */
const five = (wrong) => Array.from({ length: 5 }, (_, k) => `export const g${k} = () => ${k < wrong ? -1 : k};\n`).join('');
const FIVE = { ...BASE, 'src/five.mjs': five(3), 'tests/five.t.mjs': "import * as m from '../src/five.mjs';\nexport default Object.fromEntries([0, 1, 2, 3, 4].map((k) => ['g' + k, () => { if (m['g' + k]() !== k) throw new Error('g' + k + ' 不对'); }]));\n" };
const TESTS_ONLY = { build: '无', test: 'node tests/run.mjs', integration: '无' };

test('语法写坏了，测试一个都跑不起来：这不是“只剩一处失败”，不能存成最佳成果', async (t) => {
	const p = await project({ files: FIVE, commands: TESTS_ONLY, verified: 'real', leaves: [leaf('修', {}, { setup: true })], agent: async (s) => {
		assert.match(s.brief, /3 failing \(tests: 3 of 6 pass\)/);
		s.put({ 'src/five.mjs': 'export const g0 = () => {{\n' });
		assert.match(await s.call('check'), /^Result: 1 failing \(tests: no result reported\)\. Worse than the best result so far, 3 failing \(tests: 3 of 6 pass\)\. Go back with restore_best/);
		s.put({ 'src/five.mjs': five(1) });
		assert.match(await s.call('check'), /^Result: 1 failing \(tests: 5 of 6 pass\)\. Better than before, saved as the best result\./);
		s.put({ 'tests/core.t.mjs': null });
		assert.match(await s.call('check'), /^Result: 1 failing \(tests: 4 of 5 pass\)\. The main branch has 6 tests, but only 5 reported a result here: one was removed, or something keeps it from running, a syntax error for example\. Worse than the best result so far/);
		assert.equal(await s.call('restore_best'), 'Back at the best result: 1 failing (tests: 5 of 6 pass)');
		assert.ok(s.read('tests/core.t.mjs')); assert.equal(s.read('src/five.mjs'), five(1));
		assert.match(await s.call('check'), /^Result: 1 failing \(tests: 5 of 6 pass\)\. No improvement over the best result\.\nFailing: g0\n/);
		s.put({ 'src/five.mjs': five(0) });
		assert.match(await s.call('check'), /^Result: everything passes \(6 tests\)\. Better than before, saved as the best result\. You can call finish now\./);
		await s.call('finish', { approach: '逐个修', note: '好了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('修') === 'closed');
	assert.deepEqual(p.hub.list('attempts').map((row) => row.verdict), ['solved']); assert.equal(p.main('src/five.mjs'), five(0).trim());
});

test('写坏了又断电：重启后拿现场和最佳成果比，跑不起来的半成品退掉', async (t) => {
	let broken = false;
	const p = await project({ files: FIVE, commands: TESTS_ONLY, verified: 'real', leaves: [leaf('修', {}, { setup: true })], agent: async (s) => {
		if (broken) { assert.equal(s.read('src/five.mjs'), five(1), '回到失败 1 个的那版，不是跑不起来的那版'); s.put({ 'src/five.mjs': five(0) }); await s.call('finish', { approach: '接着修', note: '好了' }); return; }
		s.put({ 'src/five.mjs': five(1) }); await s.call('check'); s.put({ 'src/five.mjs': '写到一半 {{\n' }); broken = true; await s.wait(60_000);
	} });
	t.after(p.close);
	await p.until(() => broken);
	await p.reopen();
	await p.until(() => p.st('修') === 'closed');
});

test('失败是被别的程序干扰的，又不算变差：同样的内容再查一次，单独重跑，以那次为准；真失败的只重跑一次', async (t) => {
	const root = repo({ ...EIGHT, 'accept/flaky.mjs': `import { appendFileSync, existsSync, rmSync } from 'node:fs'; const f = process.env.AI_TEAM_TRIP2; appendFileSync(f + '.log', 'x'); if (existsSync(f)) { rmSync(f); console.log('AI_TEAM_RESULT passed=0 failed=1'); process.exit(1); }` });
	const trip = process.env.AI_TEAM_TRIP2 = join(root, '.git', 'trip'), runs = () => read(root, '.git/trip.log').length;
	const p = await project({ root, leaves: [eight('fix', { checks: [CHECK, 'node accept/flaky.mjs'] })], agent: async (s) => {
		let from = runs();
		s.put({ 'src/eight.mjs': bad(2) });
		for (const n of [1, 2, 2, 2]) { assert.match(await s.call('check'), /^Result: 2 failing/); assert.equal(runs() - from, n, '第一次和别的命令一起跑，第二次单独跑，再问就不跑了'); }
		put(root, { '.git/trip': 'x' }); from = runs();
		s.put({ 'src/eight.mjs': bad(0) });
		assert.match(await s.call('check'), /^Result: 1 failing \(tests: all pass\)\. Better than before[\s\S]*Failing: node accept\/flaky\.mjs/, '环境捣乱，从失败 8 个到失败 1 个，算有改善，没有触发重跑');
		assert.match(await s.call('check'), /^Result: everything passes \(1 test\)\. Better than before[\s\S]*You can call finish now\./, '内容没变，再问一次就查清楚了'); assert.equal(runs() - from, 2);
		await s.call('finish', { approach: '全改了', note: '好了' }); assert.equal(runs() - from, 2, '通过的不用再跑');
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'closed');
	assert.equal(existsSync(trip), false); assert.equal(sessions(p).length, 1);
});

test('QA 打回时附的复现命令：程序先确认真的失败，再加进检查，改没改好由程序判断', async (t) => {
	let reviews = 0;
	const p = await project({ leaves: [leaf('加法', {})], agent: async (s) => {
		const again = p.hub.issue(s.issue).round > 0;
		if (again) { assert.match(s.brief, /## Best result so far\n1 failing \(tests: all pass\)/); assert.match(s.brief, /Now: 负数相加不对\n   Expected: 返回 -1\n   How to verify: 运行命令\nCommand that reproduces it \(confirmed to fail now, added to the checks\): node -e/); }
		s.put({ 'src/add.mjs': `export const add = (a, b) => ${again ? 'a + b' : 'Math.abs(a) + b'};\n` }); await s.call('finish', { approach: again ? '去掉取绝对值' : '写加法', note: '好了' });
	}, qa: async (s) => {
		reviews += 1;
		if (reviews > 1) await approve(s);
		const problems = [{ where: 'src/add.mjs', now: '负数相加不对', expect: '返回 -1', verify: '运行命令' }], cmd = (code) => `node -e "import('./src/add.mjs').then(m=>process.exit(${code}))"`;
		assert.match(await s.call('verdict', { pass: false, problems, check: cmd('m.add(1,1)===2?0:1') }), /^This command passes now, so it does not reproduce the problem/);
		assert.match(await s.call('verdict', { pass: false, problems, check: '没有这个命令' }), /^This command could not be run properly/);
		await s.call('verdict', { pass: false, problems, check: cmd('m.add(-2,1)===-1?0:1') });
	} });
	t.after(p.close);
	await p.until(() => p.st('加法') === 'closed');
	assert.equal(p.hub.issue(p.id('加法')).checks.length, 1); assert.equal(reviews, 2);
	assert.equal(p.hub.talk(p.id('加法')).find((row) => row.role === 'qa').member, 'Q', '记下是哪个 QA 说的');
});

test('断电前删掉了测试：重启后不会拿现场当基线，照样拦下', async (t) => {
	let cut = false, starts = 0;
	const p = await project({ verified: 'real', leaves: [leaf('a', {})], agent: async (s) => {
		starts += 1;
		if (starts === 1) { s.put({ 'src/core.mjs': '坏的 {{{\n', 'tests/core.t.mjs': null }); await s.call('finish', { approach: '乱改', note: 'x' }); return; }
		if (starts === 2) { s.put({ 'src/a.mjs': 'export {};\n', 'tests/core.t.mjs': null }); cut = true; await s.wait(60_000); }
		assert.ok(s.read('tests/core.t.mjs'), '测试已经恢复'); s.put({ 'src/b.mjs': 'export {};\n' }); await s.call('finish', { approach: '重做', note: '好了' });
	} });
	t.after(p.close);
	await p.until(() => cut);
	await p.reopen();
	await p.until(() => p.st('a') === 'closed');
	assert.ok(p.main('tests/core.t.mjs') !== null);
});

test('审查和合并前再把一道关：就算闭环漏了，少了测试也过不去；声明过的可以', async (t) => {
	const p = await project({ verified: 'real', files: { ...BASE, 'tests/old.t.mjs': 'export default { old() {} };\n' }, leaves: [leaf('a', {})], autostart: false });
	t.after(p.close);
	p.hub.myWork('A'); const [id] = p.hub.claim('A'), { repo: tree, ci } = p.engine, copy = await tree.open(id);
	put(copy.dir, { 'tests/old.t.mjs': null }); const head = await copy.commit('删测试'), from = await tree.head();
	const judge = () => tree.temp(head, (at) => ci.judge(at, p.hub.issue(id))), trial = () => ci.trial({ ...p.hub.issue(id), head }, from);
	assert.equal(p.hub.get('main_tests'), 2);
	const less = await judge(), merged = await trial(); assert.equal(less.pass, false); assert.equal(render(describe(less)), 'there is 1 test fewer than on the main branch, and nobody declared a reason'); assert.equal(render(describe(less), 'zh'), '测试比主分支少了 1 个，没有声明理由');
	assert.equal(merged.ok, false); assert.match(render(merged.why, 'zh'), /^合并后检查没有通过：测试比主分支少了 1 个，没有声明理由/);
	p.hub.declare('A', id, { what: 'tests', target: 'tests/old.t.mjs', reason: '功能已下线' });
	assert.equal((await judge()).pass, true); assert.equal((await trial()).ok, true);
});

test('资料太长，超出模型的上下文窗口：到上限时写下交接笔记，下一次会话照笔记接着做，不用从头再读', async (t) => {
	let reads = 0, reviews = 0;
	const p = await project({ leaves: [leaf('a')], window: 20_000, handoff: () => '规则：围栏里的不算点名', agent: async (s) => {
		if (!/规则：围栏里的不算点名/.test(s.brief)) { reads += 1; for (;;) s.step(9000); }        // 没有笔记，只能从头读资料，读到上限
		s.put({ [`src/a${s.issue}${reviews}.mjs`]: 'export {};\n' }); await s.call('finish', { approach: '照笔记写', note: '好了' });
	}, qa: async (s) => { reviews += 1; if (reviews === 1) await s.call('verdict', { pass: false, problems: [{ where: '全部', now: '缺一个文件', expect: '补上', verify: '看代码' }] }); else await approve(s); } });
	t.after(p.close);
	await p.until(() => p.st('a') === 'closed');
	assert.equal(reads, 1); const [, second, third] = sessions(p), id = p.id('a');
	assert.match(untimed(second.brief), /## Handoff note from the last session\n[\s\S]*规则：围栏里的不算点名/); assert.doesNotMatch(second.brief, /## Comments/, '笔记单独成段，不和留言混在一起');
	assert.deepEqual(p.hub.list('attempts', { issue: id, epoch: 0 })[0].note.map((row) => row.say), ['session_limit', 'left_note', 'left_nothing']);
	assert.match(untimed(third.brief), /## Handoff note from an earlier session\n[\s\S]*may already be done\.\n规则：围栏里的不算点名/, '返工时还在，并说明是之前写的');
	assert.deepEqual(p.hub.talk(id).filter((row) => row.role === 'handoff').map((row) => row.body), ['规则：围栏里的不算点名'], '任务的留言里看得到');
	for (const row of p.trace.filter((one) => one.role === 'qa')) assert.doesNotMatch(row.brief, /围栏里的不算点名/, 'QA 独立审查，不看工程师的笔记');
});

test('做不成转给 PMO 时，只带最近一份交接笔记，留言里不混着旧笔记', async (t) => {
	let n = 0, seen = '';
	const p = await project({ files: EIGHT, leaves: [eight()], window: 20_000, handoff: () => `笔记${n += 1}：已查明第 ${n} 节`, agent: async (s) => { if (n === 3) await s.call('give_up', { kind: 'missing', reason: '资料前后矛盾' }); for (;;) s.step(9000); },
		pmo: async (s) => { if (s.kind === 'blocked') seen = s.brief; return '好'; } });
	t.after(p.close);
	await p.until(() => seen !== '');
	assert.match(untimed(seen), /## Latest handoff note\n[\s\S]*笔记3：已查明第 3 节/); assert.doesNotMatch(seen, /笔记[12]：/);
	assert.match(seen, /## Comments\n[\s\S]*## Latest handoff note/); assert.equal(seen.split('笔记3：').length, 2);
});

test('检查命令没能跑起来：要报错，不能当成一条命令都没失败、全部通过', async (t) => {
	const p = await project({ leaves: [], autostart: false });
	t.after(p.close);
	const { ci, repo: tree } = p.engine, issue = { id: 1, checks: [] }, copy = await tree.open(1), { dir } = copy;
	put(dir, { 'src/mine.mjs': 'export {};\n' });
	ci.run = async () => { put(dir, { 'made.lock': '1', 'README.md': '被改过' }); throw new Error('开不了新进程'); };
	await assert.rejects(ci.check(copy, issue), /开不了新进程/);
	assert.deepEqual([read(dir, 'made.lock'), read(dir, 'README.md'), read(dir, 'src/mine.mjs')], [null, BASE['README.md'], 'export {};\n'], '出错也要退回原来的内容');
});

test('别的任务先合进主分支后，diff 只显示这条任务自己的改动，不会把别人新增的显示成被删掉', async (t) => {
	let seen = '';
	const p = await project({ agents: ['A', 'B'], leaves: [leaf('先', { 'src/first.mjs': 'export const first = 1;\n' }), leaf('后')], agent: async (s) => {
		if (s.issue === p.id('先')) { s.put({ 'src/first.mjs': 'export const first = 1;\n' }); await s.call('finish', { approach: '写', note: '好了' }); }
		s.put({ 'src/second.mjs': 'export const second = 2;\n' });
		for (let n = 0; n < 400 && p.main('src/first.mjs') === null; n += 1) await s.wait(20);
		seen = await s.call('diff');
		await s.call('finish', { approach: '写', note: '好了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('先') === 'closed' && p.st('后') === 'closed');
	assert.match(seen, /\+export const second = 2;/); assert.doesNotMatch(seen, /first/);
});

test('合不到一起、文件里又看不出来的冲突（图片、一边删了一边改了）：git 留了哪一边，写进任务，工程师和 QA 都看得到；已经说过的不重复', async (t) => {
	const image = (text) => `\0图${text}`, mine = { 'img.bin': image('乙'), 'old.txt': '一\n乙改的\n' };
	const p = await project({ agents: ['A', 'B'], files: { ...BASE, 'img.bin': image('旧'), 'old.txt': '一\n二\n' }, leaves: [leaf('甲'), leaf('乙')], agent: async (s) => {
		if (s.issue === p.id('甲')) { s.put({ 'img.bin': image('甲'), 'old.txt': null }); await s.call('finish', { approach: '换图', note: '好了' }); }
		if (p.hub.issue(s.issue).status === 'changes_requested') { assert.equal(s.read('img.bin'), mine['img.bin']); await s.call('finish', { approach: '看过了，都要留', note: '看过了' }); }
		s.put(mine); await p.until(() => p.st('甲') === 'closed'); await s.call('finish', { approach: '也换图', note: '好了' });
	} });
	t.after(p.close); await p.until(() => p.st('乙') === 'closed'); await p.settle();
	const told = /git could not combine these files, so it kept one side[\s\S]*- img\.bin: both sides changed it; the version of this task was kept\n- old\.txt: deleted on the main branch, changed in this task; it was kept/, id = p.id('乙');
	const [first, again] = sessions(p).filter((row) => row.issue === id); assert.doesNotMatch(first.brief, told); assert.match(again.brief, told); assert.doesNotMatch(again.brief, /Resolve the conflicts first/, '没有标记可删'); assert.match(sessions(p, 'qa').findLast((row) => row.issue === id).brief, told);
	assert.equal(p.hub.talk(id).filter((row) => told.test(row.body)).length, 1); assert.equal(p.hub.issue(id).round, 0); assert.match(p.hub.talk(id, 'zh').map((row) => row.body).join('\n'), /只留了一边[\s\S]*- img\.bin：两边都改了，留的是这条任务的\n- old\.txt：主分支删了，这条任务改过，留了下来/);
	assert.equal(p.main('img.bin'), mine['img.bin']); assert.equal(p.main('old.txt'), mine['old.txt'].trim());
});

test('写的东西有收不进去的（目录里另有一个仓库）：当场说清是哪个、怎么办，不处理就交不上去；处理了照样收下', async (t) => {
	const got = [], inner = (cwd) => { mkdirSync(join(cwd, 'src/lib')); git(join(cwd, 'src/lib'), 'init', '-q'); put(cwd, { 'src/lib/x.mjs': 'export {};\n' }); };
	const p = await project({ leaves: [leaf('a')], agent: async (s) => {
		if (got.length === 0) { inner(s.cwd); got.push(await s.call('check'), await s.call('finish', { approach: '抄来一个库', note: '好了' })); return ''; }      // 不理会，就这样结束
		got.push(s.brief); rmSync(join(s.cwd, 'src/lib/.git'), { recursive: true }); await s.call('finish', { approach: '去掉里面的 .git', note: '好了' });
	} });
	t.after(p.close); await p.until(() => p.st('a') === 'closed'); const id = p.id('a');
	for (const text of got.slice(0, 2)) assert.match(text, /part of your work cannot be saved:\n- src\/lib\/ is a git repository of its own, so nothing in it becomes part of your work\. If its files belong to the project, delete the \.git folder inside it/); assert.match(got[1], /^This cannot be handed in yet/);
	assert.deepEqual(p.hub.list('attempts', { issue: id, epoch: 0 }).map((row) => row.verdict), ['same', 'solved']); assert.match(got[2], /these could not be saved: src\/lib\//, '下一次会话也知道'); assert.equal(p.main('src/lib/x.mjs'), 'export {};');
});

test('做完的任务，目录删不掉（容器里的程序留下的文件）：记一次，不会一直重试、别的照样做；下次打开再试', async (t) => {
	const p = await project({ leaves: [leaf('a'), leaf('b', null, { deps: ['a'] })], autostart: false }), { repo: tree } = p.engine, close = tree.close.bind(tree), tried = []; t.after(p.close);
	tree.close = async (name, options) => { tried.push(name); return name === 1 ? false : close(name, options); };
	p.engine.start(); await p.until(() => p.notices('delivered').length === 1 && p.engine.idle); for (let n = 0; n < 5; n += 1) { p.engine.kick(); await p.settle(); }
	assert.deepEqual(tried, [1, 2]); assert.equal(p.logs.filter((row) => row.ev === 'core.reap.left').length, 1); assert.deepEqual(tree.copies(), ['1']);
	await p.reopen(); await p.until(() => p.engine.repo.copies().length === 0);
});

test('本来就全部通过的项目：边写边 check 不算没有改善，不会写到一半被结束、把半成品交上去', async (t) => {
	const p = await project({ leaves: [leaf('a')], agent: async (s) => {
		for (let n = 1; n <= 6; n += 1) { s.put({ [`src/part${n}.mjs`]: `export const part = ${n};\n` }); assert.match(await s.call('check'), /^Result: everything passes/); }
		await s.call('finish', { approach: '分六步写完', note: '六个部分都写了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('a') === 'closed');
	assert.deepEqual(sessions(p).map((row) => row.ended), ['done']); assert.ok(p.main('src/part6.mjs') !== null);
	assert.equal(p.hub.list('attempts', { issue: p.id('a'), epoch: 0 })[0].approach, '分六步写完');
});

test('检查命令顺手生成、改动的文件不算成果：不进提交，也不留在 QA 的目录里；工程师自己写的照常保存', async (t) => {
	const said = [];
	const commands = { ...COMMANDS, build: `node -e "const fs=require('fs');fs.mkdirSync('dist',{recursive:true});fs.writeFileSync('dist/made.js','1');fs.writeFileSync('made.lock',String(Math.random()));fs.appendFileSync('README.md','构建过');fs.rmSync('old.txt',{force:true})"` };
	const p = await project({ files: { ...BASE, 'old.txt': '留着' }, commands, leaves: [leaf('a', null, { scope: ['src/', 'tests/'] })], agent: async (s) => {
		assert.deepEqual([s.read('made.lock'), s.read('old.txt')], [null, '留着'], '量基线时生成的也不留下');
		s.put({ 'src/a.mjs': 'export {};\n', 'tests/a.t.mjs': 'export default { a() {} };\n' });
		said.push(await s.call('check'), await s.call('check'), await s.call('diff'));
		await s.call('finish', { approach: '写了一个模块', note: '好了' });
	}, qa: async (s) => { said.push(['made.lock', 'dist/made.js', 'old.txt'].map((file) => existsSync(join(s.cwd, file))), runs()); await approve(s); } });
	t.after(p.close);
	const runs = () => p.logs.filter((row) => row.ev === 'core.command' && row.command === commands.test).length, readme = p.main('README.md');
	await p.until(() => p.st('a') === 'closed');
	assert.deepEqual([p.main('made.lock'), p.main('dist/made.js'), p.main('README.md'), p.main('old.txt')], [null, null, readme, '留着']); assert.ok(p.main('src/a.mjs') !== null);
	assert.deepEqual(git(p.root, 'diff', '--name-only', `${p.hub.issue(p.id('a')).head}~1`, p.hub.issue(p.id('a')).head).split('\n').filter((file) => !/^(src|tests)\//.test(file)), []);
	const [first, second, diff, qa, count] = said;
	assert.match(first, /Also created or changed by the commands, and not saved: README\.md, dist\/, made\.lock, old\.txt\./); assert.doesNotMatch(second, /Not run/, '不会反过来怪工程师改了范围外的文件');
	assert.doesNotMatch(diff, /made|构建过/); assert.deepEqual(qa, [false, false, true]);
	assert.equal(count, 3, '到 QA 审查为止只量了三次：基线、第一次检查、QA 把关。内容没变就不重复量');
});

test('会话只读资料、没动手就到了上限：记录写明是到上限结束的，下一次会话和 PMO 都看得到', async (t) => {
	const p = await project({ files: EIGHT, leaves: [eight()], window: 20_000, agent: async (s) => {
		if (p.hub.list('attempts', { issue: s.issue, epoch: 0 }).length === 2) await s.call('give_up', { kind: 'missing', reason: '资料太多，读不完' });
		for (;;) s.step(9000);
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'blocked' && p.engine.idle);
	const id = p.id('fix'), note = 'the session reached the limit of the model before it was finished; left no changes';
	assert.deepEqual(p.hub.list('attempts', { issue: id, epoch: 0 }).map((row) => render(row.note).join('; ')), [note, note], '缺资料不是做得不好，不算一次尝试');
	assert.match(sessions(p)[1].brief, /no change\. the session reached the limit of the model/, '下一次会话知道上一次为什么没成果');
	assert.ok(p.hub.talk(id).at(-1).body.includes(note), '交给 PMO 的记录写明原因');
});

test('开场内容长度固定：试了十几次、输出很长，也不会越滚越长', async (t) => {
	const noisy = { ...EIGHT, 'accept/eight.mjs': `${EIGHT['accept/eight.mjs']}\nconsole.log('噪音'.repeat(50000));` };
	const p = await project({ files: noisy, leaves: [eight()], agent: async (s) => {
		const n = p.hub.list('attempts', { issue: s.issue, epoch: 0 }).length; if (n === 15) await s.call('give_up', { kind: 'missing', reason: '到此为止' });
		s.put({ 'src/eight.mjs': bad(8 - (n % 2)), 'src/n.mjs': `export const n = ${n};\n` }); await s.call('check'); await s.call('finish', { approach: '很长的说明'.repeat(400), note: 'x'.repeat(5000) });
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'blocked', 60_000);
	const rows = sessions(p), sizes = rows.map((row) => row.brief.length);
	assert.equal(rows.length, 16);
	assert.ok(Math.max(...sizes) < 14_000, `开场最长 ${Math.max(...sizes)} 字`);
	const peaks = rows.slice(0, 15).map((row) => Math.max(...row.contexts) - row.system.length), grown = (list) => Math.max(...list.slice(10)) - Math.min(...list.slice(10));       // 系统提示词是固定的，不算
	assert.ok(Math.max(...peaks) < 16_000, `整个会话最长 ${Math.max(...peaks)} 字`);
	assert.ok(grown(sizes) < 100 && grown(peaks) < 400, `第 10 次以后还在变长：${sizes}；${peaks}`);
});

test('会话里不能用 git，不能碰任务目录以外的项目文件', async (t) => {
	const got = [];
	const p = await project({ leaves: [leaf('a', {})], agent: async (s) => {
		for (const command of ['git status', 'cd src && git commit -am x', 'echo hi; /usr/bin/git push', '$(git log)', `cat ${p.root}/README.md`, 'ls src', 'cat .gitignore', 'echo digit']) got.push(s.guard('bash', { command }) !== undefined);
		got.push(s.guard('write', { file_path: join(p.root, 'src/x.mjs') }) !== undefined, s.guard('edit', { file_path: '../../../x' }) !== undefined, s.guard('write', { file_path: 'src/x.mjs' }) !== undefined);
		s.put({ 'src/a.mjs': 'export {};\n' }); await s.call('finish', { approach: 'x', note: 'x' });
	}, qa: async (s) => { got.push(s.guard('write', { file_path: 'src/x.mjs' }) !== undefined); await approve(s); } });
	t.after(p.close);
	await p.until(() => p.st('a') === 'closed');
	assert.deepEqual(got, [true, true, true, true, true, false, false, false, true, true, false, true]);
});

test('同一人两次正常写完都没交，第三次截断留笔记：只给核对第二份，明确提交后才送审', async (t) => {
	const drafts = ['第一份原稿', '第二份原稿'], reviews = [];
	let turn = 0;
	const p = await project({ autostart: false, clock: { now: () => 1000 }, leaves: [leaf('说明', null, { kind: 'reply' })], handoff: () => '交接笔记', agent: async (s) => {
		turn += 1;
		if (turn <= 2) { s.step(); return drafts[turn - 1]; }
		if (turn === 3) s.full();
		const [first, second, cut] = p.hub.list('runs', { issue: s.issue, role: 'agent' });
		assert.deepEqual([first.outcome, second.outcome, cut.outcome], ['done', 'done', 'steps']);
		assert.deepEqual(p.hub.list('attempts').map(row => row.note[0].say), ['no_answer', 'no_answer', 'no_answer']);
		assert.equal(p.st('说明'), 'claimed'); assert.deepEqual(reviews, []);
		assert.match(s.brief, /交接笔记/); assert.match(s.brief, new RegExp(`Unsubmitted draft from session ${second.id}\\b[\\s\\S]*第二份原稿`));
		for (const session of [first.id, cut.id]) assert.match(await s.call('submit_draft', { session }), /not the offered draft/);
		await s.call('submit_draft', { session: second.id });
	}, qa: async (s) => { reviews.push(p.hub.history(s.issue).find(row => row.step === 'submitted').body); await approve(s); } });
	t.after(p.close);
	p.engine.start();
	for (const n of [1, 2]) { await p.until(() => p.logs.filter(row => row.ev === 'core.job.fail').length === n); await p.reopen(); }
	await p.until(() => p.st('说明') === 'closed');
	assert.deepEqual(reviews, [drafts[1]]);
});

/** 不等调度重试，逐轮开答复会话。钟不走，故意使会话、尝试、退回记录落在同一毫秒。 */
async function replies(t) {
	let now = 1000;
	const p = await project({ autostart: false, clock: { now: () => now }, leaves: [leaf('说明', null, { kind: 'reply' })] });
	t.after(p.close);
	const { hub } = p;
	hub.myWork('A'); hub.claim('A');
	const run = (agent) => { p.scripts.agent = agent; return solve(p.engine.kit, p.roster.agents[0], 1, new AbortController().signal); };
	const offered = async () => {
		let opened;
		assert.equal(await run(s => { opened = s; throw new Down(); }), 'down');
		const id = /Unsubmitted draft from session (\d+)/.exec(opened.brief)?.[1];
		assert.equal(opened.tools.some(tool => tool.name === 'submit_draft'), Boolean(id));
		return Number(id ?? 0);
	};
	const write = async text => { await assert.rejects(run(() => text), /answer/); return hub.list('runs').at(-1).id; };
	return { hub, offered, write, run, later: () => { now += 1; }, expire: () => { now += 3_600_000; hub.sweep(); } };
}

test('旧记录也能跨连续截断、断电、断线找回原稿；换人、错误、摘要不符则不能穿过去找旧稿', async (t) => {
	const { hub, offered, later } = await replies(t);
	const old = (outcome, text, member = 'A', approach = clip(text, 300)) => {
		const id = hub.runs.start({ issue: 1, role: 'agent', member, kind: 'reply' });
		hub.runs.end(id, { outcome, text });
		if (!['aborted', 'down'].includes(outcome)) hub.recordAttempt({ issue: 1, epoch: 0, verdict: 'same', approach, note: [{ say: 'no_answer' }] });
		return id;
	};
	const draft = old('done', '可核对的原稿');
	old('steps', '半句话'); old('steps', ''); old('aborted', '未完成'); old('down', '断线');
	assert.equal(await offered(), draft);
	old('steps', '他人的半句话', 'B'); assert.equal(await offered(), 0);
	old('done', '新的原稿'); old('error', '会话报错'); old('steps', ''); assert.equal(await offered(), 0);
	old('done', '未记账的文字', 'A', '另一次的摘要'); old('steps', ''); assert.equal(await offered(), 0);
	old('done', '核对前'); old('done', ''); assert.equal(await offered(), 0, '不能越过没有正文的正常会话');
	const running = hub.runs.start({ issue: 1, role: 'agent', member: 'A', kind: 'reply' });
	later();
	hub.runs.end(running, { outcome: 'done', text: '同一段文字' });
	hub.recordAttempt({ issue: 1, epoch: 0, verdict: 'same', approach: '同一段文字', note: [{ say: 'no_answer' }] });
	const orphan = hub.runs.start({ issue: 1, role: 'agent', member: 'A', kind: 'reply' });
	hub.runs.end(orphan, { outcome: 'done', text: '同一段文字' });
	assert.equal(await offered(), 0, '上一轮刚记账就打开新会话，不得挪用同刻的旧凭据');
});

test('同刻同摘要不能错配，退回后只认返工新稿；不计轮次的退回也会使已给出的编号失效', async (t) => {
	const { hub, offered, write, run } = await replies(t);
	const long = middle => '起'.repeat(300) + middle + '末'.repeat(300);
	await write(long('甲'));
	const orphan = hub.runs.start({ issue: 1, role: 'agent', member: 'A', kind: 'reply' });
	hub.runs.end(orphan, { outcome: 'done', text: long('乙') }); // 会话结束后、写尝试之前断电
	assert.equal(await offered(), 0);
	await write('退回前的原稿'); hub.submit('A', 1, { mode: 'reply', head: '交付' }); hub.sendBack(1, '重做', true);
	assert.equal(await offered(), 0);
	const updated = await write('返工后的新稿'); assert.equal(await offered(), updated);
	const note = hub.list('attempts').at(-1).note[0];
	const wrong = hub.runs.start({ issue: 1, role: 'agent', member: 'A', kind: 'reply' });
	hub.runs.end(wrong, { outcome: 'done', text: '记错轮次' });
	hub.recordAttempt({ issue: 1, epoch: 0, verdict: 'same', approach: '记错轮次', note: [{ ...note, runId: wrong, round: 0 }] });
	assert.equal(await offered(), 0);
	const fresh = await write('核过轮次的稿件');
	let refusal;
	await run(async s => { hub.sendBack(1, '共识变了', false); refusal = await s.call('submit_draft', { session: fresh }); throw new Down(); });
	assert.match(refusal, /not the offered draft/); assert.equal(await offered(), 0);
});

test('执行人换走又换回、要求重写、任务重开都不能复用之前的原稿', async (t) => {
	const { hub, offered, write, expire } = await replies(t);
	await write('换人前'); expire(); hub.myWork('B'); hub.claim('B'); expire(); hub.myWork('A'); hub.claim('A');
	assert.equal(await offered(), 0);
	await write('改要求前'); const confirm = hub.propose('修改要求'); hub.confirm(confirm); hub.pause({ confirm });
	hub.resume({ changes: [{ issue: 1, action: 'rewrite', note: '说明理由', set: { detail: '附理由' } }] });
	assert.equal(await offered(), 0);
	await write('重开前'); hub.block('A', 1, '缺材料'); hub.resolve(1, { action: 'reopen', note: '已补齐' }); hub.claim('A');
	assert.equal(await offered(), 0);
});

test('答复写完但未交单：重启后可核对并明确交原稿，不能借别的会话或把退回的原文再交一次', async t => {
	const draft = `开始\n${'证据和判断。'.repeat(39000)}\n最后一行`, copied=[], reviews=[]; let turns=0;
	const p = await project({ autostart:false,leaves:[leaf('table',null,{kind:'reply'})],agent:async s=>{
		turns++;
		if(turns===1){s.step();return draft;}
		if(turns===2){
			assert.match(s.brief,/Unsubmitted draft from session/); assert.doesNotMatch(s.brief,/(?:证据和判断。){2000}/); assert.match(s.brief,/The full text, \d+ characters, is in .*draft-/);
			const previous = p.hub.list('runs',{role:'agent'})[0]; assert.equal(previous.text,draft);
			assert.match(await s.call('submit_draft',{session:previous.id+1}),/not the offered draft/);
			await s.call('submit_draft',{session:previous.id});
		}
		assert.ok(!s.tools.some(tool=>tool.name==='submit_draft'),'打回后必须重新回答');await s.call('answer',{text:'补过的答复'});
	},qa:async s=>{
		reviews.push(s.brief);const submitted=p.hub.history(s.issue).filter(r=>r.step==='submitted').at(-1);copied.push(submitted.body);
		if(reviews.length===1)await s.call('verdict',{pass:false,problems:[{where:'line 2',now:'缺说明',expect:'加说明',verify:'核查原文'}]});await approve(s);
	}});t.after(p.close);p.engine.start();await p.until(()=>p.logs.some(r=>r.ev==='core.job.fail'));
	assert.equal(p.st('table'),'claimed');assert.equal(reviews.length,0,'文字不是交付');
	// 下一次会话刚开始就断电：仅有运行登记，不等于已产出新版本。
	p.hub.runs.start({issue:1,role:'agent',kind:'reply',member:'A'});await p.reopen();await p.until(()=>p.st('table')==='closed');
	assert.deepEqual(copied,[draft,'补过的答复']);assert.equal(reviews.length,2);assert.equal(p.hub.issue(1).round,1);
});
