/** 程序不替模型喊停：不按步数、次数、用量、时间打断还在做的任务。只有会话本身出问题才歇一会儿再试，连续 3 次交给 PMO。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../lib/config.js';
import { approve, BASE, git, leaf, M, project, repo } from './kit.js';

const sessions = (p, role = 'agent') => p.trace.filter((row) => row.role === role);
const ticker = () => { const clock = { extra: 0, now: () => Date.now() + clock.extra, add: (minutes) => { clock.extra += minutes * 60_000; } }; return clock; };
const reject = (s) => s.call('verdict', { pass: false, problems: [{ where: 'src', now: '不对', expect: '对', verify: '看代码' }] });
/** 一轮一轮地把冷却时间走完，返回每一轮之后开过几次会话。 */
const rounds = async (p, clock, role, count) => { const seen = []; for (let k = 0; k < count; k += 1) { await p.settle(); seen.push(sessions(p, role).length); clock.add(11); p.engine.kick(); await new Promise((r) => setTimeout(r, 20)); } await p.settle(); return seen; };

test('一次会话 100 步、一条任务试 15 次、处理几千万 token，都接着做，直到做完', async (t) => {
	const p = await project({ leaves: [leaf('大任务', {}, { checks: [`node -e "import('./src/n.mjs').then(m=>process.exit(m.n>=16?0:1),()=>process.exit(1))"`] })], agent: async (s) => {
		const n = p.hub.list('attempts', { issue: s.issue, epoch: 0 }).length + 1;
		if (n === 1) for (let k = 0; k < 100; k += 1) s.step(9000);
		for (let k = 0; k < (n === 1 ? 6 : 1); k += 1) { s.put({ 'src/n.mjs': `export const n = ${n}; // ${k}\n` }); await s.call('check'); }        // 连着几次检查都没有改善，也不结束会话
		await s.call('finish', { approach: `第 ${n} 段`, note: '好了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('大任务') === 'closed', 60_000);
	const all = sessions(p), id = p.id('大任务');
	assert.equal(all.length, 16); assert.ok(all.every((row) => row.ended === 'done')); assert.ok(all[0].steps > 100);
	assert.ok(p.hub.list('runs', { role: 'agent' }).reduce((sum, row) => sum + row.input + row.output, 0) > 40_000_000);
	assert.ok(all.every((row) => !/You are taking over|limit/.test(row.brief))); assert.equal(p.hub.issue(id).tier, 0);
});

test('QA 打回多少次都接着返工，不转给 PMO', async (t) => {
	let reviews = 0;
	const p = await project({ leaves: [leaf('a')], qa: async (s) => { reviews += 1; if (reviews <= 7) await reject(s); await approve(s); }, agent: async (s) => { s.put({ 'src/a.mjs': `export const v = ${reviews};\n` }); await s.call('finish', { approach: '改', note: '改了' }); } });
	t.after(p.close);
	await p.until(() => p.st('a') === 'closed');
	assert.equal(reviews, 8); assert.equal(p.hub.issue(p.id('a')).round, 7); assert.equal(sessions(p, 'pmo').filter((row) => row.kind === 'blocked').length, 0);
});

for (const [name, broken, why] of [
	['会话报错', async () => { throw new Error('模型返回了看不懂的内容'); }, /模型返回了看不懂的内容/],
	['会话什么都没做就结束', async () => '我看完了', /the session ended without changing any file or giving a reason/],
]) test(`${name}：歇一会儿再试，不会马上重来空转；连续 3 次带着原因交给 PMO`, async (t) => {
	const clock = ticker(), p = await project({ clock, leaves: [leaf('a')], agent: broken });
	t.after(p.close);
	assert.deepEqual(await rounds(p, clock, 'agent', 3), [1, 2, 3]);
	assert.equal(p.st('a'), 'blocked'); assert.match(p.hub.talk(p.id('a')).filter((row) => row.member === 'A').at(-1).body, why);
});

test('隔几次才出一回错不算连续：中间做得好好的，次数重新算', async (t) => {
	let n = 0;
	const clock = ticker(), p = await project({ clock, leaves: [leaf('a', {}, { checks: [`node -e "import('./src/n.mjs').then(m=>process.exit(m.n>=9?0:1),()=>process.exit(1))"`] })], agent: async (s) => {
		n += 1; s.put({ 'src/n.mjs': `export const n = ${n};\n` });
		if (n % 2 === 0) throw new Error('偶尔出错');
		await s.call('finish', { approach: `第 ${n} 次`, note: '好了' });
	} });
	t.after(p.close);
	for (let k = 0; k < 12 && p.st('a') !== 'closed'; k += 1) { await p.settle(); clock.add(11); p.engine.kick(); await new Promise((r) => setTimeout(r, 20)); }
	await p.until(() => p.st('a') === 'closed'); assert.equal(n, 9);
});

test('项目本来就全部通过，会话写到一半报错：半成品留着接着做，不能当成做完交上去', async (t) => {
	let n = 0;
	const clock = ticker(), p = await project({ clock, leaves: [leaf('a')], agent: async (s) => {
		n += 1;
		if (n === 1) { s.put({ 'src/half.mjs': 'export const half = 1;\n' }); throw new Error('断了'); }
		assert.ok(s.read('src/half.mjs'), '上一次写的还在'); s.put({ 'src/rest.mjs': 'export const rest = 1;\n' }); await s.call('finish', { approach: '接着写完', note: '好了' });
	} });
	t.after(p.close);
	await p.settle(); assert.equal(sessions(p, 'qa').length, 0); assert.equal(p.st('a'), 'claimed');
	clock.add(11); p.engine.kick(); await p.until(() => p.st('a') === 'closed'); assert.ok(p.main('src/half.mjs') && p.main('src/rest.mjs'));
});

test('审查报错或没给结论：歇一会儿再审；连续 3 次带着原因交给 PMO，不无声地一直重试', async (t) => {
	let n = 0;
	const clock = ticker(), p = await project({ clock, leaves: [leaf('a')], qa: async () => { n += 1; if (n === 2) throw new Error('审查会话断了'); return '忘了给结论'; } });
	t.after(p.close);
	assert.deepEqual(await rounds(p, clock, 'qa', 3), [1, 2, 3]);
	assert.equal(p.st('a'), 'blocked'); assert.ok(p.hub.talk(1).some((row) => /The review went wrong 3 times in a row: the QA session ended without a verdict/.test(row.body)));
});

test('工程师说解决不了：先换更强的模型；没有更强的才交给 PMO。分支上留的是最佳成果，不是最后那版', async (t) => {
	const checks = [`node -e "import('./src/n.mjs').then(m=>{console.log('AI_TEAM_RESULT passed='+m.n+' failed='+(9-m.n));process.exit(m.n>=9?0:1)},()=>{console.log('AI_TEAM_RESULT passed=0 failed=9');process.exit(1)})"`];
	const p = await project({ models: M('弱', '强'), leaves: [leaf('a', {}, { checks })], agent: async (s) => {
		if (s.model.model === '强') assert.match(s.brief, /看不懂/);
		s.put({ 'src/n.mjs': `export const n = ${s.model.model === '弱' ? 3 : 6};\n` }); await s.call('check');
		s.put({ 'src/n.mjs': 'export const n = 1;\n' }); await s.call('give_up', { kind: 'hard', reason: '看不懂' });
	} });
	t.after(p.close);
	await p.until(() => p.st('a') === 'blocked');
	const id = p.id('a'); assert.deepEqual(sessions(p).map((row) => row.model), ['弱', '强']);
	assert.equal(git(p.root, 'show', `issue/${id}:src/n.mjs`), 'export const n = 6;');
	const report = p.hub.talk(id).filter((row) => row.member === 'A').at(-1).body;
	assert.match(report, /Best result so far: 3 failing \(tests: all pass\)\./); assert.match(report, /Attempt 1 \(弱\)[\s\S]*Attempt 2 \(强\)/, '两次都记在案');
	assert.equal(p.hub.list('attempts').length, 2);
});

test('配置里只剩程序运转要用的数；写了已经取消的限制会报错，不会悄悄忽略', () => {
	const home = repo(BASE), config = (text) => loadConfig(repo({ ...BASE, '.ai-team/config.yaml': text }), home);
	assert.deepEqual(Object.keys(config('quota: 3\n')), ['main', 'quota', 'max_sessions', 'poll_seconds', 'lease_minutes', 'command_minutes', 'retry_minutes', 'roles']);
	for (const key of ['loop', 'session_minutes', 'review_minutes', 'max_tries', 'max_round', 'max_reopen', 'remind_extra', 'max_extra']) assert.throws(() => config(`${key}: 3\n`), new RegExp(`unknown setting ${key}\\.`));
});

test('没有全部通过就交付：当场退回，写明差什么；工程师说明做不到就交给 PMO，不会换个会话从头再来', async (t) => {
	let reply = '';
	const p = await project({ leaves: [leaf('矛盾', {}, { checks: [`node -e "console.log('一和二不能同时成立');process.exit(1)"`] })], agent: async (s) => {
		s.put({ 'src/a.mjs': `export const a = ${p.hub.list('attempts', { issue: s.issue, epoch: 0 }).length};\n` });
		reply = await s.call('finish', { approach: '写了证明', note: '两条要求互相矛盾' });
		await s.call('give_up', { kind: 'missing', reason: '两条要求互相矛盾，怎么改都做不到' });
	} });
	t.after(p.close);
	await p.until(() => p.st('矛盾') === 'blocked', 6000);
	assert.equal(sessions(p).length, 1, '同一次会话里就说清楚了');
	assert.match(reply, /^This cannot be handed in yet/); assert.match(reply, /一和二不能同时成立/); assert.match(reply, /give_up/);
	assert.match(p.hub.talk(p.id('矛盾')).at(-1).body, /两条要求互相矛盾，怎么改都做不到/);
});

test('什么都没改就交付：当场退回，写明该用哪个工具；不会一直重开会话', async (t) => {
	let reply = '';
	const p = await project({ leaves: [leaf('不用改')], agent: async (s) => {
		reply = await s.call('finish', { approach: '看过了，不用改', note: '已经满足' });
		await s.call('give_up', { kind: 'missing', reason: '要求已经满足，不需要改文件' });
	} });
	t.after(p.close);
	await p.until(() => p.st('不用改') === 'blocked', 6000);
	assert.equal(sessions(p).length, 1);
	assert.match(reply, /the task has not changed anything/); assert.match(reply, /already_solved/); assert.match(reply, /give_up/);
});

test('交付被退回后没有接着处理就结束：记录里写明，下一次会话看得到', async (t) => {
	const p = await project({ leaves: [leaf('两步', {}, { checks: [`node -e "import('./src/n.mjs').then(m=>process.exit(m.n===2?0:1),()=>process.exit(1))"`] })], agent: async (s) => {
		s.put({ 'src/n.mjs': `export const n = ${p.hub.list('attempts', { issue: s.issue, epoch: 0 }).length + 1};\n` });
		await s.call('finish', { approach: '自称修好了', note: '好了' });
	} });
	t.after(p.close);
	await p.until(() => p.st('两步') === 'closed', 15_000);
	assert.equal(sessions(p).length, 2);
	assert.match(sessions(p)[1].brief, /自称修好了.*no change\. handed in while the checks were failing and was sent back/);
});
