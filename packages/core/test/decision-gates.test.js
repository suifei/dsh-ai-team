/** 会话结束不是业务结论。这里脚本扮演模型，实际跑调度、任务库和集成命令。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { leaf, project, untimed } from './kit.js';

const reply = () => leaf('one', null, { kind: 'reply', detail: JSON.stringify({ answer: '说明' }) });
const pass = (s, summary = '已核对目标，未发现缺口') => s.call('approve_integration', { summary });
const reviews = (p) => p.trace.filter(row => row.role === 'qa').length;

for (const text of ['', '有缺口，不能交付。', '没有缺口']) test(`集成审查不能从普通回复推断通过：${text || '空白'}`, async t => {
	const p = await project({ leaves: [reply()], pmo: async s => { s.step(); return text; } });
	t.after(p.close); await p.settle();
	assert.equal(p.notices('delivered').length, 0); assert.equal(p.hub.list('goals')[0].state, 'open');
	assert.equal(p.notices('stalled').length, 1); assert.equal(p.trace.filter(r => r.kind === 'integrate').length, 3);
	await p.reopen(); await p.settle(); assert.equal(p.notices('stalled').length, 1);
	p.scripts.pmo = async s => s.kind === 'integrate' ? pass(s) : '重审';
	p.engine.say('请重新核对验收'); await p.settle(); assert.equal(p.notices('delivered').length, 1);
});

for (const tool of ['ask_human', 'propose']) test(`集成中 ${tool}：等待决定，重启也不能交付或重复提问`, async t => {
	let calls = 0;
	const p = await project({ leaves: [reply()], pmo: async s => {
		if (s.kind !== 'integrate') {
			if (tool === 'ask_human') await s.call('resume_integration', { said: 1 });
			return '收到';
		}
		if (++calls === 1) {
			await s.call(tool, tool === 'ask_human' ? { question: '验收方式待定' } : { text: '改方向', goals: [] });
			if (s.tools.some(row => row.name === 'approve_integration')) await pass(s);
			return '不能交付';
		}
		return pass(s);
	} });
	t.after(p.close); await p.settle(); await p.reopen(); await p.settle();
	assert.equal(p.notices('delivered').length, 0); assert.equal(calls, 1); assert.equal(p.notices('stalled').length, 0);
	assert.equal(p.notices(tool === 'ask_human' ? 'question' : 'proposal').length, 1);
	p.engine.say(tool === 'ask_human' ? '按原标准验收' : '确认'); await p.settle();
	assert.equal(calls, 2); assert.equal(p.notices('delivered').length, 1);
});

test('只有集成会话能确认；空结论无效，换了验收命令须在新条件下重审', async t => {
	let calls = 0;
	const p = await project({ autostart: false, leaves: [reply()], pmo: async s => {
		if (s.kind !== 'integrate') { assert.ok(!s.tools.some(row => row.name === 'approve_integration')); return '收到'; }
		calls++;
		assert.match(await pass(s, ' '), /missing/);
		if (calls === 1) { p.hub.setCommands({ ...p.hub.commands, integration: 'node -e "process.exit(0)"' }); p.hub.commandsVerified(true); }
		return pass(s, `第 ${calls} 轮通过`);
	} });
	t.after(p.close); p.engine.say('请核对'); p.engine.start(); await p.settle();
	assert.equal(calls, 2); assert.equal(p.notices('delivered').length, 1); assert.match(p.notices('reply').at(-1).text, /第 2 轮通过/);
});

test('QA 无结论按同一份提交计数，换人和重启不清零，复核重新计数', async t => {
	const p = await project({ leaves: [reply()], qas: ['Q1','Q2'], qa: async s => { s.step(); return '未作结论'; } });
	t.after(p.close); await p.settle(); assert.equal(reviews(p), 2); assert.equal(p.st('one'), 'in_review');
	await p.reopen(); await p.settle(); assert.equal(reviews(p), 3); assert.equal(p.st('one'), 'blocked');
	assert.equal(p.hub.issue(1).round, 0); p.hub.resolve(1, { action:'recheck', note:'换人核实' });
	await p.reopen(); await p.settle(); assert.equal(reviews(p), 5); assert.equal(p.st('one'), 'in_review');
});

test('一个 QA 的前两次无结论不能让另一提交第一次就阻塞', async t => {
	let now = Date.now(); const p = await project({ clock: { now: () => now }, leaves:[reply(), { ...reply(), id:'two', deps:['one'] }], qa: async s => { s.step(); return '没有给出结论'; } });
	t.after(p.close); await p.settle(); now += 61000; p.engine.kick(); await p.settle(); assert.equal(reviews(p), 2);
	p.hub.dispatch('other'); const first = p.hub.need(1); p.hub.verdict('other',1,{ pass:true, head:first.head, agreed:p.hub.agreements.live });
	now += 61000; p.engine.kick(); await p.settle(); assert.equal(reviews(p), 3); assert.equal(p.st('two'), 'in_review');
});

test('审查中的提案仍待确认：问进度不能消除待决事项', async t => {
	let calls = 0;
	const p = await project({ leaves: [reply()], pmo: async s => {
		if (s.kind !== 'integrate') return '收到';
		if (++calls === 1) return s.call('propose', { text: '选用另一种验收方法', goals: [] });
		return pass(s);
	} });
	t.after(p.close); await p.settle(); p.engine.say('进度如何？'); await p.settle();
	assert.ok(p.hub.pendingProposal()); assert.equal(calls, 1); assert.equal(p.notices('delivered').length, 0);
	p.engine.say('确认'); await p.settle(); assert.equal(calls, 2); assert.equal(p.notices('delivered').length, 1);
});

test('集成命令启动异常后，事件不能留在 taken 等待重启', async t => {
	let now = Date.now(); const p = await project({ autostart: false, clock: { now: () => now }, leaves:[reply()] });
	t.after(p.close); const run = p.engine.ci.integration.bind(p.engine.ci);
	p.engine.ci.integration = async () => { throw new Error('cannot create temporary directory'); };
	p.engine.start(); await p.settle(); assert.equal(p.notices('delivered').length, 0);
	assert.equal(p.hub.events.has('closed'), true);
	p.engine.ci.integration = run; now += 61000; p.engine.kick(); await p.settle();
	assert.equal(p.notices('delivered').length, 1);
});

test('主分支在跑集成命令时前进：不给 PMO 过期结果，不重复补任务', async t => {
	const p = await project({ autostart:false, leaves:[reply()] }); t.after(p.close);
	let times = 0; const run = p.engine.ci.integration.bind(p.engine.ci);
	p.engine.ci.integration = async signal => { if (++times === 1) p.hub.events.emit('closed'); return run(signal); };
	p.engine.start(); await p.settle(); assert.equal(times, 2);
	assert.equal(p.trace.filter(r => r.kind === 'integrate').length, 1); assert.equal(p.notices('delivered').length, 1);
});

test('集成时提议修订目标，确认尚未执行，不能按旧目标交付', async t => {
	let calls = 0;
	const p = await project({ leaves:[reply()], pmo: async s => {
		if (s.kind !== 'integrate') return '收到';
		if (++calls === 1) return s.call('propose', { acceptance: [{ goal: 'G1', expect: '有说明', verify: '检查说明仍在', command: 'node tests/run.mjs' }], text:'改成第二版', goals:[{ id:'G1', text:'第二版' }] });
		return pass(s);
	} });
	t.after(p.close); await p.settle(); p.engine.say('确认'); await p.settle(); await p.reopen(); await p.settle();
	assert.equal(p.notices('delivered').length, 0); assert.equal(p.notices('stalled').length, 1);
	assert.equal(p.hub.list('goals')[0].state, 'open');
	p.scripts.pmo = async s => {
		if (s.kind === 'integrate') return pass(s);
		await s.call('pause', { confirm:2 }); await s.call('save_wbs', { goals:['G1'], confirm:2 });
		await s.call('resume', { changes:[] }); return '已修订';
	};
	p.engine.say('请落实已批准的修订'); await p.settle(); assert.equal(p.notices('delivered').length, 1);
	assert.equal(p.hub.list('goals')[0].text, '第二版');
});

test('询问验收依据后，问进度不等于答复；不能拿别轮的消息解除等待', async t => {
	let calls = 0;
	const p = await project({ leaves:[reply()], pmo: async s => {
		if (s.kind === 'integrate') return ++calls === 1 ? s.call('ask_human',{question:'以哪个样例为准？'}) : pass(s);
		if (s.brief.includes('以 A 为准')) {
			assert.match(await s.call('resume_integration',{said:1}), /Refused/);
			const said = Number(/chat (\d+), human, not answered yet: 以 A 为准/.exec(untimed(s.brief))[1]);
			assert.match(await s.call('resume_integration', { said }), /new integration review.*not approval/);
		}
		return '收到';
	} });
	t.after(p.close); await p.settle(); p.engine.say('进度如何？'); await p.settle();
	assert.equal(calls,1); assert.equal(p.notices('delivered').length,0);
	p.engine.say('以 A 为准'); await p.settle(); assert.equal(p.notices('delivered').length,1);
});

test('宿主自行取消 QA：不算无结论，也不能接受被取消的结论', async t => {
	let now = Date.now(), n = 0;
	const p = await project({ autostart:false, clock:{now:()=>now}, leaves:[reply()] }); t.after(p.close);
	const run = p.engine.runSession;
	p.engine.runSession = async spec => {
		if (spec.role !== 'qa' || ++n > 4) return run(spec);
		if (n === 4) await spec.tools.find(row=>row.name==='verdict').run({pass:true});
		return { ended:'aborted', text:'' };
	};
	p.engine.start(); for(let i=0;i<4;i++){await p.settle(); assert.equal(p.st('one'),'in_review'); now+=660000; p.engine.kick();}
	await p.settle(); assert.equal(n,5); assert.equal(p.notices('delivered').length,1);
});

test('过期审查不能写提案、问题、补充任务或共识', async t => {
	let calls=0;
	const p = await project({ leaves: [reply()], pmo: async s => {
		if (++calls === 1) {
			p.hub.events.emit('closed');
			for (const [tool, args] of [['ask_human',{question:'过时'}],['propose',{text:'过时',goals:[]}],['save_wbs',{leaves:[{...reply(),id:'extra'}]}],['record_agreement',{kind:'fact',text:'已过时',why:'旧结果'}]]) {
				assert.match(await s.call(tool,args), /out of date/);
			}
		}
		return pass(s);
	} });
	t.after(p.close); await p.settle(); assert.equal(p.hub.count('issues'),1); assert.equal(p.notices('question').length,0);
	assert.equal(p.notices('delivered').length,1); assert.equal(calls,2);
});

test('集成时提出的方案可以明确拒绝，原方案仍须重新审查', async t => {
	let calls=0;
	const p = await project({ leaves:[reply()], pmo: async s => {
		if (s.kind === 'integrate') return ++calls === 1 ? s.call('propose',{text:'新方案',goals:[]}) : pass(s);
		const said=Number(/chat (\d+), human, not answered yet:/.exec(untimed(s.brief))?.[1]);
		await s.call('resume_integration',{said}); return '收到';
	} });
	t.after(p.close); await p.settle(); p.engine.say('不接受'); await p.settle();
	assert.equal(p.hub.pendingProposal(),undefined); assert.equal(calls,2); assert.equal(p.notices('delivered').length,1);
});
