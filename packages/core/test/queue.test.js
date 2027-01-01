/**
 * 人类说的话排着队：PMO 一次处理一句，答完再处理下一句，后面排着的它看不到。
 * 人类可以挑一句“立即发送”（steer）：下一步就送进正在跑的会话，用来改正在处理的那句。收不回来的事，看完了才许做。
 * 一句都不能丢：来晚了的、送进去以后会话断了的，排到最前面重来。工程师和 QA 看不到原话，由 PMO 写成共识转达。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { integrated, coder, Down, leaf, project, untimed } from './kit.js';

const talks = (p) => p.trace.filter((row) => row.role === 'pmo' && row.kind === 'talk').map((row) => ({ ...row, brief: untimed(row.brief), notes: row.notes.map(untimed) })), replies = (p) => p.notices('reply').map((row) => row.text), waiting = (p) => p.hub.chat.queue().map((row) => row.text);
/** 只有 PMO，没有工程师：只看对话。steps 是 PMO 第几次开会话时怎么做。 */
async function chatting(t, steps, more = {}) {
	const p = await project({ agents: [], qas: [], goals: [], pmo: async (s) => { const step = steps[talks(p).length - 1]; return typeof step === 'function' ? step(s) : step ?? '好的'; }, ...more });
	t.after(() => p.close()); return Object.assign(p, { calm: () => p.until(() => p.engine.idle && p.hub.chat.unheard().length === 0), say: (text, more, files = []) => p.engine.say(text, files, '', more), now: (text, files = []) => p.engine.say(text, files, '', { now: true }) });
}
/** 找一个工具来走一步：看记录，什么都不改。 */
const look = (s) => s.call('read_memory', {}), asking = (p) => talks(p).map((row) => [.../^chat \d+, human, not answered yet: (.*)$/gm[Symbol.matchAll](row.brief)].map(([, text]) => text));
const PLAN = { acceptance: [{ goal: 'G1', expect: '重开仍保留记录', verify: '写一条并重新打开' }], text: '用文件存', goals: [{ id: 'G1', text: '做个记事本' }] }, CARRY = /The human has confirmed proposal #1:\n用文件存\nThe goals, word for word:\n- G1: 做个记事本\nCarry the proposal out\. When you write the goals, set confirm to 1/;

test('一句一句按先后处理：一次会话只答一句，后面排着的它看不到，查记录也查不到；轮到的排在上一句的回复后面', async (t) => {
	const p = await chatting(t, [async (s) => {
		assert.equal(p.say('二'), 'queued'); assert.equal(p.say('三'), 'queued'); await look(s); assert.deepEqual(s.notes, [], '没挑的不送进去'); assert.match(await s.call('read_memory', { id: 'conversation' }), /chat 1, human/); assert.doesNotMatch(s.calls ?? '', /二/);
		for (const args of [{ id: 'conversation' }, { find: '二' }, { id: 'chat 2' }]) assert.doesNotMatch((await s.call('read_memory', args)).replace(/“二”/g, ''), /human[^\n]*: ?\n?二/, JSON.stringify(args)); assert.deepEqual(waiting(p), ['二', '三']); return '答一'; }, '答二', '答三']);
	assert.equal(p.say('一'), 'heard'); await p.calm(); assert.deepEqual(asking(p), [['一'], ['二'], ['三']]); assert.deepEqual(replies(p), ['答一', '答二', '答三']);
	assert.match(talks(p)[2].brief, /chat 1, human: 一\nchat 4, PMO: 答一\nchat 2, human: 二\nchat 5, PMO: 答二\nchat 3, human, not answered yet: 三\n/, '编号是说话的先后，位置是处理的先后');
	assert.match(talks(p)[0].brief, /Answer the line marked “not answered yet”\. If it adds, clarifies or corrects a requirement, record that with record_agreement/); await new Promise((resolve) => { setTimeout(resolve, 5); }); assert.equal(p.say('四'), 'heard', '前面都答完了，马上开始'); await p.calm();
	assert.deepEqual(talks(p).map((row) => /They wrote it while you were still busy with an earlier one, so they had not seen the PMO lines right before it\./.test(row.brief)), [false, true, true, false], '说的时候还没看到上一条回复，要写明，不然会当成是在回应它');
});

test('挑一句立即发送：下一步就送进正在跑的会话，同一次里答完，不另开；只给一遍；没挑的照常排队', async (t) => {
	const p = await chatting(t, [async (s) => {
		p.say('排着的'); p.say('先别做导出'); const [, picked] = p.hub.chat.queue(); assert.equal(p.engine.sendNow(picked.id), true); assert.deepEqual(s.notes, []); await look(s); assert.equal(s.notes.length, 1, '工具一返回就送进去'); await look(s); assert.equal(s.notes.length, 1, '只给一遍');
		assert.equal(p.engine.sendNow(picked.id), false, '已经送进去了'); assert.deepEqual(waiting(p), ['排着的']); return '好，导出先不做'; }, '答排着的']);
	p.say('做个待办工具'); await p.calm(); const [row, next] = talks(p); assert.equal(talks(p).length, 2); assert.deepEqual(replies(p), ['好，导出先不做', '答排着的']);
	assert.match(row.notes[0], /^The human wants you to see this now, while you are still working on their message:\nchat 3, human: 先别做导出\n\nIt belongs to what you are doing: it changes or adds to it\. Where it differs from what they said before, this is what counts/); assert.match(row.notes[0], /record that with record_agreement/); assert.match(row.notes[0], /The text you finish with has to answer this as well/); assert.doesNotMatch(row.notes[0], /排着的/);
	assert.match(next.brief, /chat 1, human: 做个待办工具\nchat 3, human: 先别做导出\nchat 4, PMO: 好，导出先不做\nchat 2, human, not answered yet: 排着的/);
	const direct = await chatting(t, [async (s) => { assert.equal(direct.now('不对，是网页版'), 'heard', '说的时候就要求马上送'); await look(s); assert.match(untimed(s.notes[0]), /chat 2, human: 不对，是网页版/); return '好'; }]); direct.say('做个待办工具'); await direct.calm(); assert.equal(talks(direct).length, 1);
});

test('挑了好几句：一起送进去，先后不乱；重看任务说明时也在', async (t) => {
	let again = '';
	const p = await chatting(t, [async (s) => { for (const line of ['二', '三']) p.say(line); for (const row of p.hub.chat.queue().reverse()) p.engine.sendNow(row.id); await look(s); p.now('四'); await look(s); again = untimed(await s.call('read_task')); return '都看到了'; }]);
	p.say('一'); await p.calm(); const [row] = talks(p); assert.equal(talks(p).length, 1);
	assert.match(row.notes[0], /chat 2, human: 二\nchat 3, human: 三\n/); assert.match(row.notes[1], /chat 4, human: 四\n/); assert.doesNotMatch(row.notes[1], /二|三/); assert.match(again, /chat 1, human, not answered yet: 一[\s\S]*chat 2, human: 二\nchat 3, human: 三[\s\S]*chat 4, human: 四/);
});

test('最后一步里才挑的，这次来不及看：接着就处理它，排在别的前面；先前那段回复写明是没看到的时候写的。只是排着队的不用写', async (t) => {
	const p = await chatting(t, [async (s) => { s.step(); p.say('排着的'); p.say('不对，我说的是网页版'); p.engine.sendNow(p.hub.chat.queue()[1].id); return '命令行版的方案是……'; }, '明白，网页版', '答排着的']);
	p.say('做个待办工具'); await p.calm(); assert.deepEqual(talks(p)[0].notes, []); assert.deepEqual(asking(p), [['做个待办工具'], ['不对，我说的是网页版'], ['排着的']]);
	assert.deepEqual(replies(p), ['（写这段的时候还没看到你刚说的话，接着就处理。）\n\n命令行版的方案是……', '明白，网页版', '答排着的']);
});

test('没有会话在跑，或者 PMO 在忙自己的事：挑的那句下一个就处理', async (t) => {
	const p = await chatting(t, [], { autostart: false }); for (const line of ['一', '二', '三']) p.say(line); p.engine.sendNow(3); p.engine.start(); await p.calm(); assert.deepEqual(asking(p).map((rows) => rows[0]), ['三', '一', '二']); assert.equal(p.engine.sendNow(99), false);
});

test('会话断在半路：开场的话算听过，请人类再说；中途送进去的不一定看到了，排到最前面重来。断线的全部重来', async (t) => {
	for (const [name, end, again] of [['出错', () => { throw new Error('坏了'); }, [['一'], ['二'], ['排着的']]], ['到了模型的上限', (s) => s.full(), [['一'], ['二'], ['排着的']]], ['断线', () => { throw new Down('503'); }, [['一'], ['一'], ['排着的']]]]) {
		const clock = { extra: 0, now: () => Date.now() + clock.extra }, p = await chatting(t, [async (s) => { p.say('排着的'); p.now('二'); await look(s); assert.equal(s.notes.length, 1); return end(s); }, async (s) => { await look(s); return '这回好了'; }], { clock });
		p.say('一'); await p.until(() => { if (p.engine.idle && p.hub.chat.unheard().length === 0) return true; clock.extra += 60_000; p.engine.kick(); return false; });
		assert.deepEqual(asking(p), again, name); if (name === '断线') assert.match(talks(p)[1].notes[0], /chat 3, human: 二/, '原来是送进去的，这次也送进去'); else assert.match(replies(p)[0], /这次没能处理完/); assert.equal(replies(p).at(-2), '这回好了'); assert.equal(replies(p).at(-1), '好的'); await p.close();
	}
});

test('断电：处理到一半的、送进去的、排着队的，重新打开以后先后不变，一句不少', async (t) => {
	let stop; const p = await chatting(t, [async (s) => { p.say('排着的'); p.now('二'); await look(s); stop(); await s.wait(60_000); }, async (s) => { await look(s); return '都答了'; }]), cut = new Promise((resolve) => { stop = resolve; });
	p.say('一'); await cut; await p.reopen(); await p.calm(); assert.deepEqual(asking(p), [['一'], ['一'], ['排着的']]); assert.match(talks(p)[1].notes[0], /chat 3, human: 二/); assert.deepEqual(replies(p), ['都答了', '好的']);
});

test('收不回来的事，看完送进来的话才许做：发布计划、提案、认提案、记共识、提问、登记命令。只是排着队的不碍事', async (t) => {
	const binding = { propose: { text: '方案', goals: [{ id: 'G9', text: 'x' }] }, save_wbs: { leaves: [] }, set_commands: { build: '无', test: '无', integration: '无' }, ask_human: { question: '？' }, record_agreement: { kind: 'design', text: '金额存整数分', why: 'x' }, accept_proposal: { said: 1 }, pause: { confirm: 1 }, resume: { changes: [] }, resolve: { issue: 1, action: 'void', note: 'x' } };
	for (const [name, args] of Object.entries(binding)) {
		const p = await chatting(t, [async (s) => { p.now('先等等看'); const state = () => JSON.stringify([p.hub.list('proposals'), p.hub.list('agreements'), p.hub.get('commands'), p.notices('question')]), before = state(); const text = untimed(await s.call(name, args));
			assert.match(text, new RegExp(`^${name} was not carried out yet\\. The human wants you to see this now, while you are still working on their message:\\nchat 2, human: 先等等看[\\s\\S]*Compare what you were about to do with this\\. If it still fits, call ${name} again\\.$`), name); assert.equal(state(), before, name); assert.deepEqual(s.notes, [], '已经在工具的结果里说过，不再说第二遍'); return '好'; }]);
		p.say('做吧'); await p.calm(); assert.equal(talks(p).length, 1, name); await p.close();
	}
	const free = await chatting(t, [async (s) => { free.now('进展如何？'); assert.doesNotMatch(await s.call('run_on_main', { command: 'node --version' }), /not carried out yet/, '只是看看的，照常'); free.say('排着的'); assert.match(await s.call('propose', PLAN), /^Proposal #1 has been sent/); return '好'; }]);
	free.say('做吧'); await free.calm();
});

test('正要认下提案，人类改了主意并且立即发送：认不成，先看到新的话', async (t) => {
	const p = await chatting(t, [async (s) => { await s.call('propose', PLAN); return '看看这个方案'; }, async (s) => {
		p.now('等等，还是用数据库吧'); assert.match(await s.call('accept_proposal', { said: Number(/chat (\d+), human, not answered yet: 可以/.exec(untimed(s.brief))[1]) }), /^accept_proposal was not carried out yet[\s\S]*还是用数据库吧/); return '那我重新提'; }]);
	p.say('做个记事本'); await p.until(() => p.hub.pendingProposal() && p.engine.idle); p.say('可以，不过界面简单点'); await p.calm(); assert.equal(p.hub.pendingProposal().id, 1); assert.equal(talks(p).length, 2);
});

test('点头也排队：提案当场生效，PMO 答完前面的话再照着做；要它立即发送，同一次会话里就接着做', async (t) => {
	const p = await chatting(t, [async (s) => { await s.call('propose', PLAN); p.say('排着的'); assert.equal(p.say('确认'), 'confirmed'); assert.equal(p.hub.pendingProposal(), undefined); await look(s); assert.deepEqual(s.notes, []); return '等你确认'; }, '答排着的', '照提案做了']);
	p.say('做个记事本'); await p.calm(); assert.deepEqual(asking(p), [['做个记事本'], ['排着的'], []], '点头不用回答'); assert.match(talks(p)[2].brief, CARRY); assert.doesNotMatch(talks(p)[1].brief, /The human has confirmed/); assert.match(talks(p)[1].brief, /proposal 1 \(confirmed/);
	assert.deepEqual(replies(p), ['（写这段的时候还没看到你刚说的话，接着就处理。）\n\n等你确认', '（写这段的时候还没看到你刚说的话，接着就处理。）\n\n答排着的', '照提案做了']);
	const quick = await chatting(t, [async (s) => { await s.call('propose', PLAN); quick.now('确认'); await look(s); return '照提案做了'; }]); quick.say('做个记事本'); await quick.calm(); const [{ notes }] = talks(quick); assert.equal(talks(quick).length, 1); assert.deepEqual(replies(quick), ['照提案做了']);
	assert.match(notes[0], /^The human wants you to see this now, while you are still working on their message:\nchat 2, human: 确认\n\n/); assert.match(notes[0], CARRY); assert.doesNotMatch(notes[0], /It belongs to what you are doing/, '程序已经办了，不用它再答');
	const broken = await chatting(t, [async (s) => { await s.call('propose', PLAN); broken.now('确认'); await look(s); throw new Error('坏了'); }, '照提案做了']); broken.say('做个记事本'); await broken.calm(); assert.match(talks(broken)[1].brief, CARRY, '点头以后会话断了，下次接着做');
	const read = await chatting(t, [async (s) => { await s.call('propose', PLAN); return '看看这个方案'; }, async (s) => { read.say('排着的'); await s.call('accept_proposal', { said: Number(/chat (\d+), human, not answered yet: 可以/.exec(untimed(s.brief))[1]) }); }, '照提案做了', '答排着的']);
	read.say('做个记事本'); await read.until(() => read.hub.pendingProposal() && read.engine.idle); read.say('可以，你看着办'); await read.calm(); assert.match(talks(read)[2].brief, CARRY, 'PMO 读出来的点头，接着就做，不排到后面去'); assert.deepEqual(replies(read), ['看看这个方案', '照提案做了', '答排着的']);
});

test('正在说话时人类叫停、又让继续：PMO 马上知道，不会对他说“这就开工”；用按钮点的也一样', async (t) => {
	const p = await chatting(t, [async (s) => { p.say('停'); await look(s); p.engine.proceed(); await look(s); p.engine.halt(); p.engine.proceed(); await look(s); return '好'; }]);
	p.say('做个记事本'); await p.calm(); const [{ notes }] = talks(p); assert.equal(talks(p).length, 1);
	assert.equal(notes[0], 'The work is paused now, because the human wants it so. Nothing new starts until they say “continue”. You can go on planning and answering.'); assert.equal(notes[1], 'The human has let the work continue. New tasks start again.'); assert.equal(notes.length, 2, '停了又马上继续，没有变化，不用说');
	const more = await chatting(t, [async (s) => { assert.equal(more.say('先停一下，我想换个方案'), 'paused'); assert.equal(more.hub.paused, 'human'); await look(s); assert.match(s.notes[0], /^The work is paused now/); assert.doesNotMatch(s.notes[0], /换个方案/); return '好'; }]); more.say('做个记事本'); await more.calm(); assert.deepEqual(asking(more), [['做个记事本'], ['先停一下，我想换个方案']], '停马上生效，话照常排队');
});

test('送进来一句以后，PMO 可以当场回他一句再接着做；没人送话、已经回过，就不能碎嘴。每条回复写明答的是哪几句', async (t) => {
	const got = [], p = await chatting(t, [async (s) => {
		got.push(await s.call('tell_human', { text: '我开始了' })); p.now('进展如何？'); await look(s); got.push(await s.call('tell_human', { text: '计划写了一半' })); assert.deepEqual(replies(p), ['计划写了一半'], '当场就看得到'); got.push(await s.call('tell_human', { text: '还在写' }));
		p.say('停'); await look(s); got.push(await s.call('tell_human', { text: '好的，停了' })); p.say('别忘了帮助', { now: true, ref: '甲' }); await look(s); return '计划写好了'; }]);
	p.say('做个记事本'); await p.calm(); assert.match(got[0], /^Refused: The human has not sent you anything since you started/); assert.match(got[1], /^Sent to the human\. Go on with your work and do not repeat this/); assert.match(got[2], /^Refused: /); assert.match(got[3], /^Refused: /, '停是程序当场办的，已经回过了');
	assert.equal(talks(p).length, 1); assert.deepEqual(p.notices('reply').filter((row) => !/暂停/.test(row.text)).map((row) => [row.text, row.answers]), [['计划写了一半', [2]], ['计划写好了', [1, '甲']]]); assert.deepEqual(p.notices('reply').find((row) => /暂停/.test(row.text)).answers, []);
});

test('还没轮到的可以撤回：PMO 看不到，查也查不到。已经轮到的、已经生效的点头，撤不回来', async (t) => {
	const p = await chatting(t, [async (s) => { p.say('说错了的'); p.say('排着的'); assert.equal(p.hub.chat.withdraw(1), false, '正在处理'); assert.equal(p.hub.chat.withdraw(2), true); assert.equal(p.hub.chat.withdraw(2), false); assert.equal(p.engine.sendNow(2), false); await s.call('propose', PLAN); p.say('确认'); assert.equal(p.hub.chat.withdraw(p.hub.chat.queue().at(-1).id), false); return '好'; }, async (s) => { assert.doesNotMatch(await s.call('read_memory', { id: 'conversation' }), /说错了的/); return '答了'; }]);
	p.say('一'); await p.calm(); assert.deepEqual(asking(p), [['一'], ['排着的'], []]); for (const row of talks(p)) assert.doesNotMatch(row.brief, /说错了的/);
});

test('送进去的图片和文件一起给；另一条路（工具的结果里说的）写明去哪里找', async (t) => {
	const image = { type: 'image', name: '截图.png', path: '/tmp/截图.png' }, file = { type: 'file', name: '数据.csv', path: '/tmp/数据.csv' };
	const p = await chatting(t, [async (s) => { p.now('就是这个界面', [image, file]); await look(s); p.now('还有这个', [file]); assert.match(await s.call('ask_human', { question: '？' }), /\(attached: 1 file \(数据\.csv\)\)[\s\S]*If you cannot see one, read_memory with the id “conversation” shows where it is/); return '看到了'; }]);
	p.say('改一下界面'); await p.calm(); const [row] = talks(p); assert.deepEqual(row.files, [image, file], '宿主自己的字段原样还回去'); assert.match(row.notes[0], /chat 2, human: 就是这个界面\n\(attached: 1 image, 1 file \(数据\.csv\)\)/);
});

test('PMO 在忙自己的事：马上放下，先回应人类；工程师正在做的不受打扰，也看不到原话', async (t) => {
	let busy = true; const p = await project({ leaves: [leaf('a'), leaf('b', null, { deps: ['a'] })], pmo: async (s) => { if (s.kind === 'integrate' && busy) { busy = false; p.engine.say('进展如何？'); await s.wait(60_000); } s.step(); return s.kind === 'talk' ? '快好了' : integrated(s); } });
	t.after(p.close); await p.until(() => p.notices('delivered').length === 1); const rows = p.trace.filter((row) => row.role === 'pmo').map((row) => `${row.kind} ${row.ended}`); assert.deepEqual(rows.slice(0, 3), ['integrate aborted', 'talk done', 'integrate done']);
	assert.ok(replies(p).includes('快好了')); for (const row of p.trace.filter((one) => one.role !== 'pmo')) { assert.equal(row.ended, 'done'); assert.doesNotMatch([row.brief, ...row.notes].join('\n'), /进展如何/); }
	const heard = await project({ leaves: [leaf('a')], pmo: async (s) => { if (s.kind === 'talk') { heard.engine.say('错误信息用中文', [], '', { now: true }); await look(s); await s.call('record_agreement', { kind: 'requirement', text: '错误信息一律用中文', why: '人类说的', said: Number(/chat (\d+), human: 错误信息/.exec(untimed(s.notes[0]))[1]) }); } s.step(); return integrated(s, '好'); },
		agent: async (s) => { while (s.notes.length === 0) { s.shell('node --version'); await new Promise((resolve) => setTimeout(resolve, 5)); } await coder(() => heard.hub)(s); } });
	t.after(heard.close); await heard.until(() => heard.trace.some((row) => row.role === 'agent')); heard.engine.say('你好'); await heard.until(() => heard.notices('delivered').length === 1); const maker = heard.trace.find((row) => row.role === 'agent'); assert.equal(maker.ended, 'done'); assert.match(untimed(maker.notes[0]), /agreement 1 \(requirement, set by the human\): 错误信息一律用中文/, 'PMO 写成共识，正在做的人马上收到');
});

test('程序催 PMO 把事做完，最多两次：做到一半人类说话了、模型服务断了，都不算；真的试过两次才找人类', async (t) => {
	for (const kind of ['项目停住了', '目标改到一半']) {
		const revise = kind === '目标改到一半', clock = { extra: 0, now: () => Date.now() + clock.extra }, mine = (s) => (revise ? s.kind === 'talk' && /still paused for the change of goals/.test(s.brief) : s.kind === 'stalled'); let tries = 0;
		const p = await project({ agents: [], leaves: [leaf('a')], autostart: false, clock, pmo: async (s) => { if (!mine(s)) { s.step(); return '在的'; } tries += 1; if (tries <= 3) { p.engine.say(`在吗 ${tries}`); await s.wait(60_000); } if (tries <= 6) throw new Down('503'); s.step(); return '想不出办法'; } });
		t.after(p.close); if (revise) { p.hub.confirm(p.hub.propose('改', [{ id: 'G1', text: '新的' }])); p.hub.pause({ confirm: 2 }); } p.engine.start(); const told = () => p.notices('stalled').length;
		await p.until(() => { if (told() > 0 && p.engine.idle) return true; if (p.engine.idle) { clock.extra += 60_000; p.engine.kick(); } return false; }); assert.equal(tries, 8, `${kind}：打断 3 次、断线 3 次，还要真的试 2 次`); assert.equal(told(), 1); assert.equal(replies(p).filter((text) => text === '在的').length, 3);
		for (let n = 0; n < 5; n += 1) { clock.extra += 3_600_000; p.engine.kick(); await p.settle(); } assert.equal(tries, 8, '说过了就等人类，不再反复试'); assert.equal(told(), 1); await p.close();
	}
	let asked = 0; const p = await project({ agents: [], leaves: [leaf('a')], autostart: false, pmo: async (s) => { if (s.kind === 'talk' && /still paused/.test(s.brief)) { asked += 1; if (asked === 1) await s.call('ask_human', { question: '旧任务还要不要？' }); } s.step(); return '好'; } });
	t.after(p.close); p.hub.confirm(p.hub.propose('改', [{ id: 'G1', text: '新的' }])); p.hub.pause({ confirm: 2 }); p.engine.start(); await p.until(() => p.notices('question').length === 1 && p.engine.idle); for (let n = 0; n < 5; n += 1) { p.engine.kick(); await p.settle(); } assert.equal(asked, 1, '已经问了人类，等他回答，不再催'); assert.equal(p.notices('stalled').length, 0);
	p.engine.say('不要了'); await p.until(() => asked === 3 && p.engine.idle && p.notices('stalled').length === 1); assert.equal(asked, 3, '人类回答过了，还停着，重新催');
});

test('模型服务断了、刚出过错，在等着重试：人类一说话马上就试，并且告诉他；没有 PMO 也要说清楚', async (t) => {
	let up = false; const p = await chatting(t, [], { pmo: async (s) => { s.step(); if (!up) throw new Down('503'); return '回来了'; } });
	p.say('在吗'); await p.until(() => p.notices('down').length === 1 && p.engine.idle); const tried = talks(p).length; await new Promise((resolve) => { setTimeout(resolve, 200); }); assert.equal(talks(p).length, tried, '自己要隔一阵才再试');
	p.say('好了吗'); await p.until(() => talks(p).length === tried + 1 && p.engine.idle); assert.equal(replies(p).at(-1), '收到。模型服务刚才用不了，我现在就再试一次，通了马上回你。'); assert.equal(p.notices('down').length, 1, '同一次故障不重复报');
	up = true; p.say('现在呢'); await p.calm(); assert.deepEqual(replies(p).slice(-3), ['回来了', '回来了', '回来了'], '三句都答，按先后'); assert.deepEqual(asking(p).slice(-3), [['在吗'], ['好了吗'], ['现在呢']]); p.say('谢谢'); await p.calm(); assert.equal(replies(p).filter((text) => /模型服务/.test(text)).length, 2, '恢复以后不再提');
	const alone = await project({ goals: [], agents: [], qas: [] }); t.after(alone.close); alone.roster.pmo = null; alone.engine.say('有人吗'); assert.equal(replies(alone).at(-1), '记下了，但现在没人能回答：团队里没有 PMO。有了以后，它会接着处理。'); assert.equal(alone.hub.chat.unheard().length, 1);
	alone.roster.pmo = { name: 'PMO', models: [{ provider: 'test', model: 'm1' }] }; alone.engine.kick(); await alone.until(() => alone.hub.chat.unheard().length === 0);
});

test('以前的话只带最近 30 句，正在答的这句总在里面', async (t) => {
	const clock = { extra: 0, now: () => Date.now() + clock.extra }, p = await chatting(t, [], { clock }); for (let n = 1; n <= 20; n += 1) { p.say(`第 ${n} 句`); await p.calm(); clock.extra += 1000; }
	const { brief } = talks(p).at(-1); assert.match(brief, /9 earlier lines left out here/); assert.match(brief, /human, not answered yet: 第 20 句/); assert.equal(asking(p).at(-1).length, 1);
});

test('确认只能依据已经交到当前会话的消息，不能猜排队的编号或用已撤回的同意', async t => {
	let tried=0; const p=await chatting(t,[async s=>{await s.call('propose',PLAN);return '请确认';},async s=>{
		for(const withdraw of [false,true]) {
			const id=p.hub.chat.hear('同意'); if(withdraw)assert.equal(p.hub.chat.withdraw(id),true);
			assert.match(await s.call('accept_proposal',{said:id}),/not been given|withdrawn/); tried++;
			if(!withdraw)assert.equal(p.hub.chat.withdraw(id),true);
		}
		return '没有执行';
	}]);p.say('先做方案');await p.calm();p.say('再解释一下');await p.calm();assert.equal(tried,2);assert.equal(p.hub.pendingProposal()?.id,1);assert.equal(p.hub.count('chat',{state:'withdrawn'}),2);
});
