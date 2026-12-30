/** 执行闭环：最佳成果保护、程序判定进退、换思路、升级模型、限定改动范围。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { approve, BASE, COMMANDS, git, leaf, M, project, put, read, repo } from './kit.js';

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
const verdicts = (p, id) => p.hub.all('select verdict,before,after from attempts where issue=? order by id', id).map((row) => `${row.before.failed}→${row.after.failed} ${row.verdict}`);

test('重演 8→2→1→6：变差的结果被丢弃，下一次从 1 接着做，不是从 6', async (t) => {
	const starts = [];
	const p = await project({ files: EIGHT, leaves: [eight()], agent: async (s) => {
		starts.push(failing(s.cwd));
		if (starts.length === 1) {
			s.put({ 'src/eight.mjs': bad(2) }); assert.match(await s.call('check'), /失败 2 项.*有改善，已保存/);
			s.put({ 'src/eight.mjs': bad(1) }); assert.match(await s.call('check'), /失败 1 项.*有改善，已保存/);
			s.put({ 'src/eight.mjs': bad(6, 1) }); assert.match(await s.call('check'), /失败 6 项.*比最佳成果差（最佳：失败 1 项）/);
			await s.call('finish', { approach: '整体重写', note: '全部修好了' });               // 模型自称修好了
		}
		s.put({ 'src/eight.mjs': bad(0) }); assert.match(await s.call('check'), /全部通过.*可以调用 finish/);
		await s.call('finish', { approach: '只改剩下的一个', note: '修好最后一个' });
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'closed');
	assert.deepEqual(starts, [8, 1]);
	assert.match(sessions(p)[1].brief, /失败 1 项/);
	assert.match(sessions(p)[1].brief, /第 1 次（m1）：整体重写 → 失败 8 项 → 失败 1 项，有改善，已保存。最后的改动变差（失败 6 项），已退回/);
	assert.equal(p.main('src/eight.mjs'), bad(0).trim());
	assert.equal(sessions(p, 'qa').length, 1, 'QA 只在程序检查全过之后才启动');
});

test('做不成时，最佳成果留在任务分支上，交给 PMO 的是完整记录', async (t) => {
	const p = await project({ files: EIGHT, leaves: [eight()], config: { loop: { rethink: 2, escalate: 4 } }, agent: async (s) => {
		const n = p.hub.attempts(s.issue, 0).length;
		s.put({ 'src/eight.mjs': [bad(2), bad(1), bad(6, 1), bad(5, 1), bad(7, 1), bad(3, 1)][n] ?? bad(4, 1) });
		await s.call('finish', { approach: `做法${n + 1}`, note: '好了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'blocked' && p.notices('stalled').length > 0);
	const id = p.id('fix');
	assert.deepEqual(verdicts(p, id).slice(0, 6), ['8→2 better', '2→1 better', '1→6 worse', '1→5 worse', '1→7 worse', '1→3 worse']);
	assert.equal(git(p.root, 'show', `issue/${id}:src/eight.mjs`), bad(1).trim(), '分支上是失败 1 个的那版');
	const report = p.hub.talk(id).find((row) => row.body.startsWith('放弃')).body;
	assert.match(report, /最佳成果：失败 1 项/); assert.match(report, /做法3 → 失败 1 项 → 失败 6 项，变差，已退回/);
	assert.equal(sessions(p, 'qa').length, 0, '没做成的任务不花 QA 的 token');
	assert.match(sessions(p, 'pmo')[0].brief, /做法3/);
	assert.equal(sessions(p, 'pmo').filter((row) => row.kind === 'blocked').length, 2, 'PMO 处理两次没结果就告诉人类');
});

test('连续两次没有变化就换思路：退回最佳，列出试过的做法', async (t) => {
	const seen = [];
	const p = await project({ files: EIGHT, leaves: [eight()], agent: async (s) => {
		seen.push([/必须换思路/.test(s.brief), existsSync(join(s.cwd, 'src/try.mjs'))]);
		if (seen.length === 1) { s.put({ 'src/eight.mjs': bad(1), 'src/try.mjs': 'export {};\n' }); await s.call('check'); }
		if (seen.length <= 3) { s.put({ [`src/junk${seen.length}.mjs`]: 'export {};\n' }); await s.call('finish', { approach: `调参数${seen.length}`, note: 'x' }); }
		assert.equal(read(s.cwd, 'src/junk2.mjs'), null, '没用的改动已经退掉');
		s.put({ 'src/eight.mjs': bad(0) }); await s.call('finish', { approach: '改根因', note: '好了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'closed');
	assert.deepEqual(seen.map((row) => row[0]), [false, false, false, true]);
	const last = sessions(p).at(-1).brief;
	assert.match(last, /调参数2/); assert.match(last, /调参数3/); assert.match(last, /选一个和上面列出的都不同的做法/);
	assert.equal(p.main('src/junk2.mjs'), null); assert.equal(p.main('src/junk3.mjs'), null);
});

test('换过思路仍没有改善就换更强的模型，不是一直烧同一个', async (t) => {
	const p = await project({ files: EIGHT, models: M('弱', '强'), leaves: [eight()], agent: async (s) => {
		if (s.model.model === '强') { s.put({ 'src/eight.mjs': bad(0) }); await s.call('finish', { approach: '找到根因', note: '好了' }); }
		s.put({ 'src/x.mjs': `export const n = ${Math.random()};\n` }); await s.call('finish', { approach: '乱试', note: 'x' });
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'closed');
	assert.deepEqual(sessions(p).map((row) => row.model), ['弱', '弱', '弱', '弱', '强']);
	assert.ok(p.hub.talk(p.id('fix')).some((row) => /换用更强的模型 强/.test(row.body)));
	assert.equal(p.main('src/x.mjs'), null, '弱模型的无效改动没有混进去');
});

test('执行能力识别：弱模型在 3 条任务上都没做成，之后直接从强模型起步', async (t) => {
	const p = await project({ files: { ...EIGHT, ...Object.fromEntries([1, 2, 3, 4].map((k) => [`src/w${k}.mjs`, 'export const v = 0;\n'])) }, models: M('弱', '强'), config: { quota: 1 },
		leaves: [1, 2, 3, 4].map((k) => leaf(`w${k}`, {}, { checks: [`node -e "import('./src/w${k}.mjs').then(m=>process.exit(m.v===1?0:1))"`], deps: k > 1 ? [`w${k - 1}`] : [] })), agent: async (s) => {
			if (s.model.model === '强') s.put({ [`src/${p.hub.issue(s.issue).leaf}.mjs`]: 'export const v = 1;\n' });
			await s.call('finish', { approach: '试试', note: 'x' });
		} });
	t.after(p.close);
	await p.until(() => p.st('w4') === 'closed', 60_000);
	const used = (name) => sessions(p).filter((row) => row.issue === p.id(name)).map((row) => row.model);
	assert.deepEqual(used('w1'), ['弱', '弱', '弱', '弱', '强']);
	assert.deepEqual(used('w4'), ['强']);
	assert.equal(p.hub.ability('弱'), 0);
});

test('范围外的改动：没声明就不检查，会话结束时还原；声明过理由的保留并交给 QA 判断', async (t) => {
	let round = 0;
	const p = await project({ files: EIGHT, leaves: [eight('fix', { scope: ['src/eight.mjs'] })], agent: async (s) => {
		round += 1;
		s.put({ 'src/eight.mjs': bad(round === 1 ? 3 : 0), 'src/core.mjs': 'export const LIMIT = 11;\n', 'docs/a.md': 'x\n' });
		assert.match(await s.call('check'), /没有运行。这些文件不在允许的范围里：docs\/a.md、src\/core.mjs/);
		if (round === 2) { await s.call('declare', { what: 'path', target: 'src/core.mjs', reason: '上限要一起改' }); s.put({ 'docs/a.md': null }); }
		await s.call('finish', { approach: '改', note: '好了' });
	}, qa: async (s) => { assert.match(s.brief, /范围外的文件 src\/core.mjs：上限要一起改/); await approve(s); } });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'closed');
	assert.match(p.hub.all('select note from attempts order by id')[0].note, /范围外的改动已还原：docs\/a.md、src\/core.mjs/);
	assert.match(p.main('src/core.mjs'), /11/); assert.equal(p.main('docs/a.md'), null);
});

test('删掉失败的测试不算改善，也不能提交', async (t) => {
	const files = { ...BASE, 'src/core.mjs': 'export const LIMIT = -1;\n', 'tests/more.t.mjs': 'export default { a() {}, b() {} };\n' };
	const p = await project({ files, commands: { build: '无', test: 'node tests/run.mjs', integration: '无' }, verified: 'real', leaves: [leaf('修', {}, { setup: true })], agent: async (s) => {
		if (p.hub.attempts(s.issue, 0).length === 0) { s.put({ 'tests/core.t.mjs': null }); assert.match(await s.call('check'), /全部通过（2 个测试）。测试少了 1 个，不能算改善/); await s.call('finish', { approach: '删测试', note: '全过了' }); }
		assert.ok(s.read('tests/core.t.mjs'), '被删的测试已经恢复');
		s.put({ 'src/core.mjs': 'export const LIMIT = 5;\n' }); await s.call('finish', { approach: '改代码', note: '好了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('修') === 'closed');
	assert.equal(p.main('tests/core.t.mjs') !== null, true);
});

test('会话到上限还没做完：保留进度接着做，不当成做完，也不退回', async (t) => {
	const p = await project({ leaves: [leaf('大功能', {})], config: { loop: { steps: 3 } }, agent: async (s) => {
		const n = p.hub.attempts(s.issue, 0).length + 1;
		assert.equal(s.read(`src/part${n - 1}.mjs`) !== null, n > 1, '上一段的成果还在');
		s.put({ [`src/part${n}.mjs`]: `export const p = ${n};\n` });
		if (n === 4) await s.call('finish', { approach: '分段完成', note: '四部分都写完了' });
		for (;;) s.step();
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
		assert.match(await s.call('check'), /失败 1 项.*有改善/);
		s.put({ 'src/eight.mjs': bad(0) }); await s.call('finish', { approach: '逐个修', note: '好了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'closed');
});

test('QA 打回时附的复现命令：程序先确认真的失败，再加进检查，改没改好由程序判断', async (t) => {
	let reviews = 0;
	const p = await project({ leaves: [leaf('加法', {})], agent: async (s) => {
		const again = p.hub.issue(s.issue).round > 0;
		if (again) { assert.match(s.brief, /失败 1 项/); assert.match(s.brief, /负数相加不对/); }
		s.put({ 'src/add.mjs': `export const add = (a, b) => ${again ? 'a + b' : 'Math.abs(a) + b'};\n` }); await s.call('finish', { approach: again ? '去掉取绝对值' : '写加法', note: '好了' });
	}, qa: async (s) => {
		reviews += 1;
		if (reviews > 1) await approve(s);
		const problems = [{ where: 'src/add.mjs', now: '负数相加不对', expect: '返回 -1', verify: '运行命令' }], cmd = (code) => `node -e "import('./src/add.mjs').then(m=>process.exit(${code}))"`;
		assert.match(await s.call('verdict', { pass: false, problems, check: cmd('m.add(1,1)===2?0:1') }), /现在是通过的，不能复现问题/);
		assert.match(await s.call('verdict', { pass: false, problems, check: '没有这个命令' }), /没能正常运行/);
		await s.call('verdict', { pass: false, problems, check: cmd('m.add(-2,1)===-1?0:1') });
	} });
	t.after(p.close);
	await p.until(() => p.st('加法') === 'closed');
	assert.equal(p.hub.issue(p.id('加法')).checks.length, 1); assert.equal(reviews, 2);
	assert.equal(p.hub.talk(p.id('加法')).find((row) => row.who === 'QA').member, 'Q', '记下是哪个 QA 说的');
});

test('断电前删掉了测试：重启后不会拿现场当基线，照样拦下', async (t) => {
	let cut = false, starts = 0;
	const p = await project({ verified: 'real', leaves: [leaf('a', {})], agent: async (s) => {
		starts += 1;
		if (starts === 1) { s.put({ 'src/core.mjs': '坏的 {{{\n', 'tests/core.t.mjs': null }); await s.call('finish', { approach: '乱改', note: 'x' }); }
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
	p.hub.myWork('A'); const [id] = p.hub.claim('A'), { repo: tree, ci } = p.engine, dir = await tree.open(id);
	put(dir, { 'tests/old.t.mjs': null }); const head = await tree.commit(dir, '删测试'), from = await tree.head();
	const judge = () => tree.temp(head, (at) => ci.judge(at, p.hub.issue(id))), trial = () => ci.trial({ ...p.hub.issue(id), head }, from);
	assert.equal(p.hub.get('main_tests'), 2);
	assert.match((await judge()).output, /测试比主分支少了 1 个，没有声明理由/); assert.equal((await judge()).pass, false); assert.equal((await trial()).ok, false);
	p.hub.declare('A', id, { what: 'tests', target: 'tests/old.t.mjs', reason: '功能已下线' });
	assert.equal((await judge()).pass, true); assert.equal((await trial()).ok, true);
});

test('单条任务的总用量有上限；工程师自认解决不了，先换强模型，不直接甩给 PMO', async (t) => {
	const p = await project({ files: EIGHT, models: M('弱', '强'), config: { loop: { tokens: 60_000, steps: 6 } }, leaves: [eight()], agent: async (s) => {
		if (s.model.model === '弱') await s.call('give_up', { kind: 'hard', reason: '看不懂' });
		for (;;) { s.put({ 'src/eight.mjs': bad(5) }); s.step(8000); }
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'blocked' && p.engine.idle);
	assert.deepEqual([...new Set(sessions(p).map((row) => row.model))], ['弱', '强']);
	const id = p.id('fix'); assert.match(p.hub.talk(id).filter((row) => row.who === 'A').at(-1).body, /已经用了 \d+ token，到达上限/);
	assert.ok(p.hub.spent(id, 0) < 200_000);
});

test('上下文滚大了就收场换新会话，进度不丢', async (t) => {
	const p = await project({ leaves: [leaf('a', {})], config: { loop: { context: 20_000 } }, agent: async (s) => {
		const n = p.hub.attempts(s.issue, 0).length;
		s.put({ [`src/p${n}.mjs`]: 'export {};\n' });
		if (n === 2) await s.call('finish', { approach: '分三段', note: '好了' });
		for (;;) s.step(9000);
	} });
	t.after(p.close);
	await p.until(() => p.st('a') === 'closed');
	assert.equal(sessions(p).length, 3); assert.ok(Math.max(...sessions(p).flatMap((row) => row.contexts)) / 2 <= 25_000); assert.ok(p.main('src/p0.mjs') !== null);
	assert.ok(sessions(p).every((row) => /最多 40 步，或者上下文到 2 万 token，这次会话就会结束/.test(row.brief)), '工程师事先知道会话有上限');
});

test('上下文默认不设上限：资料再长也在同一次会话里做完，只受步数限制', async (t) => {
	const p = await project({ leaves: [leaf('a')], agent: async (s) => {
		for (let n = 0; n < 30; n += 1) s.step(20_000);                      // 30 步，上下文滚到约 30 万 token
		s.put({ 'src/a.mjs': 'export {};\n' }); await s.call('finish', { approach: '读完再写', note: '好了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('a') === 'closed');
	const [only, ...more] = sessions(p);
	assert.equal(more.length, 0); assert.ok(Math.max(...only.contexts) / 2 > 290_000);
	assert.match(only.brief, /## 会话上限\n最多 40 步，这次会话就会结束。/); assert.doesNotMatch(only.brief, /万 token/);
});

test('资料太长，一次会话读不完：到上限时写下交接笔记，下一次会话照笔记接着做，不用从头再读', async (t) => {
	let reads = 0, reviews = 0;
	const p = await project({ leaves: [leaf('a')], config: { loop: { context: 20_000 } }, handoff: () => '规则：围栏里的不算点名', agent: async (s) => {
		if (!/规则：围栏里的不算点名/.test(s.brief)) { reads += 1; for (;;) s.step(9000); }        // 没有笔记，只能从头读资料，读到上限
		s.put({ [`src/a${s.issue}${reviews}.mjs`]: 'export {};\n' }); await s.call('finish', { approach: '照笔记写', note: '好了' });
	}, qa: async (s) => { reviews += 1; if (reviews === 1) await s.call('verdict', { pass: false, problems: [{ where: '全部', now: '缺一个文件', expect: '补上', verify: '看代码' }] }); else await approve(s); } });
	t.after(p.close);
	await p.until(() => p.st('a') === 'closed');
	assert.equal(reads, 1); const [, second, third] = sessions(p), id = p.id('a');
	assert.match(second.brief, /## 上一次会话的交接笔记\n[\s\S]*规则：围栏里的不算点名/); assert.doesNotMatch(second.brief, /## 留言/, '笔记单独成段，不和留言混在一起');
	assert.match(p.hub.attempts(id, 0)[0].note, /会话的上下文到了上限，没做完就结束了；留下了交接笔记；没有留下任何改动/);
	assert.match(third.brief, /## 更早一次会话的交接笔记\n[\s\S]*规则：围栏里的不算点名/, '返工时还在，并说明是之前写的');
	assert.deepEqual(p.hub.talk(id).filter((row) => row.who === '交接').map((row) => row.body), ['规则：围栏里的不算点名'], '任务的留言里看得到');
	for (const row of p.trace.filter((one) => one.role === 'qa')) assert.doesNotMatch(row.brief, /围栏里的不算点名/, 'QA 独立审查，不看工程师的笔记');
});

test('做不成转给 PMO 时，只带最近一份交接笔记，留言里不混着旧笔记', async (t) => {
	let n = 0, seen = '';
	const p = await project({ files: EIGHT, leaves: [eight()], config: { loop: { context: 20_000, attempts: 3 } }, handoff: () => `笔记${n += 1}：已查明第 ${n} 节`, agent: async (s) => { for (;;) s.step(9000); },
		pmo: async (s) => { if (s.kind === 'blocked') seen = s.brief; return '好'; } });
	t.after(p.close);
	await p.until(() => seen !== '');
	assert.match(seen, /## 最近一份交接笔记\n[\s\S]*笔记3：已查明第 3 节/); assert.doesNotMatch(seen, /笔记[12]：/);
	assert.match(seen, /## 留言\n[\s\S]*## 最近一份交接笔记/); assert.equal(seen.split('笔记3：').length, 2);
});

test('检查命令没能跑起来：要报错，不能当成一条命令都没失败、全部通过', async (t) => {
	const p = await project({ leaves: [], autostart: false });
	t.after(p.close);
	const { ci } = p.engine, issue = { id: 1, checks: [] };
	put(p.root, { 'src/mine.mjs': 'export {};\n' });
	ci.run = async () => { put(p.root, { 'made.lock': '1', 'README.md': '被改过' }); throw new Error('开不了新进程'); };
	await assert.rejects(ci.check(p.root, issue), /开不了新进程/);
	assert.deepEqual([read(p.root, 'made.lock'), read(p.root, 'README.md'), read(p.root, 'src/mine.mjs')], [null, BASE['README.md'], 'export {};\n'], '出错也要退回原来的内容');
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

test('本来就全部通过的项目：边写边 check 不算没有改善，不会写到一半被结束、把半成品交上去', async (t) => {
	const p = await project({ leaves: [leaf('a')], agent: async (s) => {
		for (let n = 1; n <= 6; n += 1) { s.put({ [`src/part${n}.mjs`]: `export const part = ${n};\n` }); assert.match(await s.call('check'), /全部通过/); }
		await s.call('finish', { approach: '分六步写完', note: '六个部分都写了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('a') === 'closed');
	assert.deepEqual(sessions(p).map((row) => row.ended), ['done']); assert.ok(p.main('src/part6.mjs') !== null);
	assert.equal(p.hub.attempts(p.id('a'), 0)[0].approach, '分六步写完');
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
	assert.match(first, /检查命令还生成或改动了 4 个文件，没有保存：README\.md、dist\/、made\.lock、old\.txt/); assert.doesNotMatch(second, /没有运行/, '不会反过来怪工程师改了范围外的文件');
	assert.doesNotMatch(diff, /made|构建过/); assert.deepEqual(qa, [false, false, true]);
	assert.equal(count, 3, '到 QA 审查为止只量了三次：基线、第一次检查、QA 把关。内容没变就不重复量');
});

test('会话只读资料、没动手就到了上限：记录写明是到上限结束的，下一次会话和 PMO 都看得到', async (t) => {
	const p = await project({ files: EIGHT, leaves: [eight()], config: { loop: { context: 20_000, steps: 6, attempts: 3 } }, agent: async (s) => {
		if (p.hub.attempts(s.issue, 0).length === 1) for (;;) s.step();                 // 这一次是步数先到
		for (;;) s.step(9000);
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'blocked' && p.engine.idle);
	const id = p.id('fix'), notes = p.hub.attempts(id, 0).map((row) => row.note);
	assert.deepEqual(notes, ['会话的上下文到了上限，没做完就结束了；没有留下任何改动', '会话到了 6 步上限，没做完就结束了；没有留下任何改动', '会话的上下文到了上限，没做完就结束了；没有留下任何改动']);
	assert.match(sessions(p)[1].brief, /没有变化。会话的上下文到了上限/, '下一次会话知道上一次为什么没成果');
	assert.match(p.hub.talk(id).at(-1).body, /会话的上下文到了上限，没做完就结束了；没有留下任何改动/, '交给 PMO 的记录写明原因');
});

test('开场内容长度固定：试了十几次、输出很长，也不会越滚越长', async (t) => {
	const noisy = { ...EIGHT, 'accept/eight.mjs': `${EIGHT['accept/eight.mjs']}\nconsole.log('噪音'.repeat(50000));` };
	const p = await project({ files: noisy, models: M('a', 'b', 'c', 'd'), leaves: [eight()], agent: async (s) => {
		s.put({ 'src/eight.mjs': bad(8 - (p.hub.attempts(s.issue, 0).length % 2)) }); await s.call('check'); await s.call('finish', { approach: '很长的说明'.repeat(400), note: 'x'.repeat(5000) });
	} });
	t.after(p.close);
	await p.until(() => p.st('fix') === 'blocked', 60_000);
	const rows = sessions(p), sizes = rows.map((row) => row.brief.length);
	assert.equal(rows.length, 12, '试满 12 次停下');
	assert.ok(Math.max(...sizes) < 14_000, `开场最长 ${Math.max(...sizes)} 字`);
	assert.ok(Math.max(...rows.flatMap((row) => row.contexts)) < 22_000);
	assert.match(p.hub.talk(p.id('fix')).at(-1).body, /已经尝试 12 次/);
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
