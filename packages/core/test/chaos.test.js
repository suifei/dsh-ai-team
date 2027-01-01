/** 压力测试：模型随机犯各种错，加上断电、断网、人类插话和改目标，核对协同规则始终成立，并且一定能收场。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { integrated, approve, BASE, Down, git, leaf, M, most, project } from './kit.js';

const rng = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const seeds = (process.env.CHAOS_SEEDS ?? '1,2').split(',').map(Number);

for (const seed of seeds) test(`混乱测试 ${seed}`, { timeout: most(540_000) }, async (t) => {
	const r = rng(seed), chance = (p) => r() < p, count = 8;
	const clock = { extra: 0, now: () => Date.now() + clock.extra };
	const leaves = Array.from({ length: count }, (_, k) => leaf(`T${k}`, {}, { deps: k > 2 && chance(0.5) ? [`T${Math.floor(r() * k)}`] : [], checks: [`node -e "import('./src/t${k}.mjs').then(m=>process.exit(m.v===${k}?0:1))"`], prio: Math.floor(r() * 3) }));
	const p = await project({ files: { ...BASE, 'src/shared.mjs': 'export const all = [];\n' }, clock, leaves, agents: ['A', 'B'], qas: ['Q1', 'Q2'], models: M('弱', '强'), verified: 'real', config: { quota: 2, max_sessions: 5, retry_minutes: 1, max_reopen: 3 },
		agent: async (s) => {
			const k = Number(p.hub.issue(s.issue).leaf.slice(1)), roll = r();
			if (roll < 0.08) throw new Down();
			if (roll < 0.14) throw new Error('会话异常退出');
			if (roll < 0.18) await s.call('give_up', { kind: 'missing', reason: '我不会' });
			if (roll < 0.24) return '什么都没做';
			if (roll < 0.30) s.put({ 'src/core.mjs': '语法错误 {{{\n' });
			if (roll < 0.36) s.put({ 'tests/core.t.mjs': null });
			if (chance(0.4)) s.put({ 'src/shared.mjs': `export const all = [${s.issue}, ${Math.floor(r() * 99)}];\n` });      // 制造冲突
			s.put({ [`src/t${k}.mjs`]: `export const v = ${chance(s.model.model === '强' ? 0.8 : 0.5) ? k : -1};\n` });
			if (chance(0.7)) await s.call('check');
			await s.call('finish', { approach: `随机做法 ${Math.floor(r() * 1000)}`, note: '完成' });
		},
		qa: async (s) => {
			const roll = r();
			if (roll < 0.08) throw new Down();
			if (roll < 0.16) return '忘了给结论';
			if (roll < 0.3) await s.call('verdict', { pass: false, problems: [{ where: 'x', now: '有问题', expect: '没问题', verify: '看' }] });
			await approve(s);
		},
		pmo: async (s) => {
			s.step();
			if (chance(0.05)) throw new Down();
			if (/The human has confirmed proposal #(\d+)/.test(s.brief) && Number(/The human has confirmed proposal #(\d+)/.exec(s.brief)[1]) > 1) {
				const id = Number(/The human has confirmed proposal #(\d+)/.exec(s.brief)[1]);
				if (!p.hub.paused) await s.call('pause', { confirm: id });
				await s.call('save_wbs', { goals: p.hub.list('proposals', { id })[0].goals.map(goal => goal.id), confirm: id });
				await s.call('resume', { changes: p.hub.list('issues').filter((row) => row.status !== 'closed').map((row) => ({ issue: row.id, action: row.id % 3 === 0 ? 'rewrite' : 'keep', note: '调整' })) });
				return '已调整';
			}
			if (s.kind === 'blocked' || s.kind === 'stalled') for (const row of p.hub.list('issues', { status: 'blocked' })) await s.call('resolve', { issue: row.id, action: 'reopen', note: '换个做法再来', restart: chance(0.5) });
			return s.kind === 'talk' ? '好的' : integrated(s);
		} });
	t.after(p.close);

	const ends = () => p.notices('delivered').length > 0 || (p.engine.idle && p.notices('stalled').length > 0 && !p.hub.events.has('blocked') && !p.hub.events.has('closed'));
	/** 卡住：闲着，时钟又走了一小时，还是没有新的活。没完没了：一千次会话也没做完。不看测试跑了多久：返工多的一次、机器忙的时候，要多花几倍时间。 */
	const HOUR = 60, MOST = 1000, working = () => p.hub.list('runs').filter((row) => row.kind !== 'talk').length;
	let restarts = 0, adjusted = false, idle = 0, started = 0;
	while (!ends() && idle < HOUR && started < MOST) {
		await new Promise((resolve) => setTimeout(resolve, 60 + r() * 300));
		const roll = r();
		if (roll < 0.05 && restarts < 4) { restarts += 1; await p.reopen(); }
		else if (roll < 0.10) p.engine.say('进展如何？');
		else if (roll < 0.12) { p.engine.say('停'); await new Promise((resolve) => setTimeout(resolve, 100)); p.engine.say('继续'); }
		else if (roll < 0.15 && !adjusted) { adjusted = true; const id = p.hub.propose('改目标', [{ id: 'G1', text: '新的说法' }]); p.engine.say(`确认 #${id}`); }
		const now = working(); idle = p.engine.idle && now === started ? idle + 1 : 0; started = now;
		clock.extra += 61_000; p.engine.kick();                   // 时间走快一点，冷却和重试不用真等
	}
	await p.settle(60_000);

	const issues = p.hub.list('issues'), where = `种子 ${seed}，重启 ${restarts} 次`;
	assert.ok(ends(), `${where}：${idle >= HOUR ? '卡住了' : `${started} 次会话还没做完`}\n${issues.map((row) => `#${row.id} ${row.status} ${row.owner}`).join('\n')}`);
	for (const row of issues.filter((item) => item.result === 'done' && item.mode === 'code')) {
		const k = Number(row.leaf.slice(1)); assert.match(p.main(`src/t${k}.mjs`) ?? '', new RegExp(`v = ${k};`), `${where}：${row.leaf} 说完成了，主分支上却不对`);
		for (const dep of p.hub.leaf(row.leaf).deps) assert.equal(p.hub.leaf(dep).state, 'done', '依赖没完成就不该完成');
	}
	assert.ok(p.main('tests/core.t.mjs') !== null, '没有人能把测试删进主分支'); assert.doesNotMatch(p.main('src/core.mjs'), /语法错误/); assert.doesNotMatch(p.main('src/shared.mjs') ?? '', /<{7}/);
	assert.equal(p.hub.get('outside'), null, '没有误报外来提交');
	const stuck = issues.filter((row) => row.status !== 'closed');
	if (p.notices('delivered').length > 0) assert.equal(stuck.length, 0); else assert.ok(stuck.every((row) => row.status === 'blocked'), `${where}：停下来时只应该剩卡住的任务\n${stuck.map((row) => `#${row.id} ${row.status}`).join('\n')}`);
	assert.equal(git(p.root, 'status', '--porcelain'), '', '人类的主目录是干净的'); assert.equal(git(p.root, 'fsck', '--connectivity-only', '--no-dangling'), '');
	assert.equal(git(p.root, 'worktree', 'list').split('\n').length - 1, stuck.filter((row) => existsSync(p.engine.repo.path(row.id))).length, '没有遗留目录');
	const used = p.hub.count('runs');
	if (process.env.CHAOS_DUMP) { for (const by of [(row) => `${row.role} ${row.kind} ${row.outcome}`, (row) => `#${row.issue}`]) console.error([...Map.groupBy(p.hub.list('runs'), by)].map(([name, rows]) => `${name}: ${rows.length}`).join('\n')); for (const row of stuck) console.error(p.hub.talk(row.id).map((x) => `${x.role}: ${x.body.slice(0, 160)}`).join('\n')); }
	t.diagnostic(`${where}，会话 ${used} 次，${p.notices('delivered').length > 0 ? '交付' : `剩 ${stuck.length} 条等人类`}`);
});
