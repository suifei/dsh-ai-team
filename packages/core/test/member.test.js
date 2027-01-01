/** 成员各有各的岗位、习惯和经验：自己的会话里看得到自己的，PMO 看得到每个人的岗位，任务可以留给合适的人。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { integrated, after, coder, Down, leaf, project } from './kit.js';

const GOAL = [{ id: 'G1', text: '示例目标' }], file = (n) => ({ [`src/${n}.mjs`]: `export const ${n} = 1;\n` });

test('岗位、习惯和经验写进他自己每次会话的开头，别人看不到；PMO 看得到每个人的岗位', async (t) => {
	const p = await project({ agents: ['甲', '乙'], leaves: [leaf('T1', file('a'))], autostart: false }); after(t, p.close);
	const [first, second] = p.roster.agents; Object.assign(first, { post: '后端', about: async () => '先写失败的测试。' }); Object.assign(second, { post: '界面设计' }); Object.assign(p.roster.qas[0], { post: '验收', about: '每条都要自己跑一遍。' });
	p.engine.start(); await p.until(() => p.st('T1') === 'closed'); await p.until(() => p.trace.some((row) => row.role === 'pmo'));
	const of = (role) => p.trace.find((row) => row.role === role).system;
	assert.match(of('agent'), /# Who you are\nYou are 甲, 后端\. The human set you up like this\. [^\n]+\n先写失败的测试。/); assert.doesNotMatch(of('agent'), /界面设计|自己跑一遍|# Team members/);
	assert.match(of('qa'), /You are Q, 验收\.[^\n]*\n每条都要自己跑一遍。/); assert.match(of('pmo'), /# Team members\nEngineers, each of them on up to 3 tasks at the same time: 甲 \(后端\), 乙 \(界面设计\)\nQA: Q \(验收\)/); assert.doesNotMatch(of('pmo'), /先写失败的测试|Who you are/);
});

test('都没有写岗位：提示词里不提；他的设定取不出来，照常干活', async (t) => {
	const p = await project({ leaves: [leaf('T1', file('a'))], autostart: false }); after(t, p.close); p.roster.agents[0].about = () => { throw new Error('读不到'); };
	p.engine.start(); await p.until(() => p.st('T1') === 'closed'); await p.until(() => p.trace.some((row) => row.role === 'pmo')); assert.ok(p.trace.every((row) => !/# Who you are|# Team members/.test(row.system))); assert.equal(p.logs.find((row) => row.ev === 'core.about.fail').message, '读不到');
});

test('PMO 把任务留给合适的人：别人闲着也不领；名字写错的退回去，说有哪些人；计划和看板上写着留给谁', async (t) => {
	const seen = [], p = await project({ agents: ['甲', '乙'], autostart: false, pmo: async (s) => {
		if (s.kind !== 'talk') return integrated(s);
		const leaves = (who) => [leaf('T1', file('a'), { who }), leaf('T2', file('b'), { who: '@乙', deps: ['T1'] })];
		seen.push(await s.call('save_wbs', { goals: ['G1'], leaves: leaves('丙'), confirm: 1 }), await s.call('save_wbs', { goals: ['G1'], leaves: leaves('乙'), confirm: 1 }));
		seen.push(await s.call('save_wbs', { change: [{ id: 'T2', set: { who: '丁' } }] })); return '好了';
	} }); after(t, p.close);
	const plan = p.hub.propose('方案', GOAL); p.engine.start(); assert.equal(p.engine.say(`确认提案 #${plan}`), 'confirmed'); await p.until(() => p.st('T2') === 'closed');
	assert.equal(seen[0], 'Refused: There is no engineer called “丙”. The engineers are: 甲, 乙'); assert.match(seen[1], /T1 “T1”: #1 open, meant for 乙, last change[^\n]+\n- T2 “T2”: not published, meant for 乙, depends on T1/); assert.match(seen[2], /no engineer called “丁”/);
	assert.deepEqual(p.trace.filter((row) => row.role === 'agent').map((row) => row.member), ['乙', '乙'], '甲一直闲着，也没有去领'); assert.equal(p.hub.issueOf('T2').who, '乙');
});

test('留给他的任务，他离开了，或者他的模型连不上，别人接着做；重开的时候可以换人', async (t) => {
	const p = await project({ agents: ['甲', '乙'], leaves: [leaf('T1', file('a'), { who: '乙' }), leaf('T2', file('b'), { who: '乙', deps: ['T1'] })], autostart: false, agent: async (s) => { if (s.member === '乙') throw new Down('没有额度'); return coder(() => p.hub)(s); } }); after(t, p.close);
	const work = () => p.trace.filter((row) => row.role === 'agent').map((row) => `${row.member}${row.issue}`);
	p.engine.start(); await p.until(() => p.hub.get('outage') !== null && p.engine.idle); assert.deepEqual(work(), ['乙1'], '先给他。他手上已经有了的，等他的模型回来');
	p.hub.block('乙', 1, '换个人'); p.hub.resolve(1, { action: 'reopen', note: '交给甲', set: { who: '甲' } }); await p.until(() => p.st('T2') === 'closed'); assert.deepEqual(work(), ['乙1', '甲1', '甲2'], 'T2 留给乙，可是他的模型连不上');
	p.hub.saveWbs({ leaves: [leaf('T3', file('c'), { who: '乙' })] }); p.roster.agents.pop(); await p.until(() => p.st('T3') === 'closed'); assert.equal(work().at(-1), '甲3');
});
