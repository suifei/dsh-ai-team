/** changed 在最外层事务已经提交后调用。这里看到的每一个状态，都是恰好在此断电后，重启可能看到的状态。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { integrated, leaf, project } from './kit.js';

async function watch(t, options, inspect) {
	let p; const bad = new Set();
	p = await project({ ...options, autostart: false, changed() {
		if (!p) return;
		const why = inspect(p.hub); if (why) bad.add(why);
	} });
	t.after(p.close); return { p, bad };
}

test('断电：末次集成、关闭目标、回复和交付信号之间不存在中间存盘状态', async t => {
	const { p, bad } = await watch(t, { leaves: [leaf('one')] }, hub => {
		if (!hub.count('events', { type:'closed', state:'done' })) return;
		if (hub.count('goals', { state:'open' })) return '已确认事件，目标尚未关闭';
		if (!hub.count('notices', { kind:'reply' })) return '已关目标，交付答复尚未写入';
		if (!hub.count('notices', { kind:'delivered' })) return '已关目标，交付信号尚未写入';
	});
	p.engine.start(); await p.until(() => p.notices('delivered').length === 1); assert.deepEqual([...bad], []);
	await p.reopen(); await p.settle(); assert.equal(p.notices('delivered').length, 1); assert.equal(p.notices('reply').length, 1);
});

test('断电：话已答完必须有回复，提案已生效必须有对应的确认提示', async t => {
	const { p, bad } = await watch(t, { pmo: async s => {
		if (s.brief.includes('给个方案')) { await s.call('propose', { acceptance: [{ goal: 'G1', expect: '可以导出', verify: '打开导出的文件核对内容' }], text:'做导出', goals:[{ id:'G1', text:'导出' }] }); return ''; }
		s.step(); return '第一条回复';
	} }, hub => {
		if (hub.count('chat',{ who:'human', text:'第一句话', state:'done' }) && !hub.count('notices',{ kind:'reply' })) return '已从队列移出，未保存回复';
		if (hub.pendingProposal() && !hub.count('notices',{ kind:'proposal' })) return '有提案，没有确认提示';
	});
	p.engine.start(); p.engine.say('第一句话'); await p.until(() => p.notices('reply').length === 1); p.engine.say('给个方案'); await p.until(() => p.notices('proposal').length === 1); assert.deepEqual([...bad], []);
});

test('断电：阻塞事件办完的同时，必须已留下下一次尝试或给人类的提示', async t => {
	const { p, bad } = await watch(t, { leaves: [leaf('one')], agent: s => s.call('give_up', { kind:'missing', reason:'条件不足' }) }, hub => {
		if (hub.count('events', { type:'blocked', state:'done' }) && !hub.count('events', { type:'blocked', state:['taken','new'] }) && !hub.count('notices', { kind:'stalled' })) return '无后续动作';
	});
	p.engine.start(); await p.until(() => p.notices('stalled').length > 0); assert.deepEqual([...bad], []);
});

test('审查期间又有成果进主分支：只允许最后一轮集成审查发出交付通知', async t => {
	let rounds = 0;
	const p = await project({ leaves: [leaf('one')], pmo: async s => {
		if (s.kind !== 'integrate') return '';
		s.step(); rounds += 1; if (rounds === 1) p.hub.events.emit('closed', 0);
		return integrated(s, `第 ${rounds} 轮集成审查`);
	} });
	t.after(p.close); await p.until(() => rounds >= 2 && p.engine.idle); assert.equal(p.notices('delivered').length, 1);
	assert.match(p.notices('reply').at(-1).text, /第 2 轮集成审查/);
});
