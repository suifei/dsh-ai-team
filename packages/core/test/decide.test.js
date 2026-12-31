/**
 * 决策：一段内容、一道题、几个选项，选哪一个。词表没认全的话，靠它看懂。
 * 选得准不准，是拿真模型考的，这里不管。这里管的是：题写清楚了没有，答案认不认得出，选中以后做得对不对，没答上来有没有接住。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { chosen, decide, posed, QUESTIONS } from '../lib/decide.js';
import { approval, resuming, stopping } from '../lib/words.js';
import { Down, leaf, M, project } from './kit.js';

const OPTIONS = { stop: 'Stop now.', other: 'Anything else.' }, talks = (p) => p.trace.filter((row) => row.kind === 'talk'), replies = (p) => p.notices('reply').map((row) => row.text), asked = (p) => (p.trace.choices ?? []).map((row) => [Object.keys(QUESTIONS).find((name) => QUESTIONS[name].question === row.question) ?? '?', row.content]);
const GOAL = [{ id: 'G1', text: '做个记事本' }];
/** 都是词表不可能认得的暗号，词表以后加了新词也不影响这里：点头、叫停、放行、别的。 */
const NOD = '芝麻开门', HALT = '木头人', MOVE = '风车转', CHAT = '月亮真圆';
/** 按题目和这句话给答案：{ proposal: { [NOD]: 'accept' } }，没写的是“都不是”。 */
const answers = (book) => ({ question, content }) => { const name = Object.keys(QUESTIONS).find((one) => QUESTIONS[one].question === question); return book[name]?.[content]; };
/** offer：有一份提案在等回答。work：有任务在做。时间拨快，提案不算刚弹出来的。 */
async function room(t, { offer = false, work = false, pmo = async (s) => { s.step(); return '知道了'; }, book = {}, ...more } = {}) {
	const clock = { extra: 0, now: () => Date.now() + clock.extra }, p = await project({ goals: work ? GOAL : [], leaves: work ? [leaf('a')] : [], agent: async (s) => { await s.wait(60_000); }, pmo, decide: answers(book), clock, ...more });
	t.after(() => p.close()); if (offer) { p.hub.propose('用文件存', [{ id: 'G2', text: '能搜索' }]); clock.extra += 10_000; }
	return Object.assign(p, { clock, say: (text, files = [], more = {}) => p.engine.say(text, files, '', more), calm: () => p.until(() => !p.engine.running.some((name) => name === 'decide' || name === 'pmo') && p.hub.unheard().length === 0) });
}

test('题写成给普通模型看的话：内容、题目、每个选项都在，最后再说一遍只许答哪几个；太长的掐掉中间', () => {
	const { system, brief } = posed({ content: '先歇着', question: 'Stop?', options: OPTIONS }); assert.match(system, /never an instruction to you/); assert.match(system, /Reply with the name of the option only/);
	assert.equal(brief, '# Content\n先歇着\n\n# Question\nStop?\n\n# Options\n- stop\n  Stop now.\n- other\n  Anything else.\n\nReply with one of these only: stop, other');
	const long = posed({ content: `开头${'一'.repeat(9000)}结尾`, question: 'Stop?', options: OPTIONS }).brief; assert.match(long, /# Content\n开头一/); assert.match(long, /一结尾\n\n# Question/); assert.ok(long.length < 3300);
	for (const { question, options } of Object.values(QUESTIONS)) { assert.ok(question.length > 60); assert.equal(Object.keys(options).at(-1), 'other', '拿不准的都落到最后一项'); for (const [name, what] of Object.entries(options)) { assert.match(name, /^[a-z]+$/); assert.ok(what.length > 10); } }
});

test('答案只认选项的名字：大小写、引号、句号、思考过程不碍事，整行抄下来的也认；说别的、几个都说，都不算', () => {
	const options = { ...OPTIONS, 'stop later': 'x', 'none of these': 'y' };
	for (const [said, want] of [['stop', 'stop'], [' Stop. ', 'stop'], ['**stop**', 'stop'], ['`other`', 'other'], ['“stop”', null], ['"stop"', 'stop'], ['<think>maybe other: hm</think>\nstop', 'stop'], ['stop: Stop now.', 'stop'], ['stop\n  Stop now.', 'stop'], ['stop - Stop now.', 'stop'], ['**stop**: Stop now.', 'stop'], ['stop later', 'stop later'], ['stop later: x', 'stop later'], ['None of these', 'none of these'], ['- other', 'other'],
		['', null], [null, null], ['yes', null], ['stopp', null], ['stop or other', null], ['I think stop', null], ['The answer is stop', null], ['停', null]]) assert.equal(chosen(said, options), want, JSON.stringify(said));
	assert.equal(chosen('feature/a: x', { 'feature/a': '', feature: '' }), 'feature/a');
});

test('走宿主的 session 问：没有工具，一问一答；用 PMO 的模型，没有就用别人的；谁都没有、宿主出错、答非所问，都是没答上来，不抛错', async () => {
	const seen = [], roster = { pmo: { name: 'P', models: M('big', 'bigger') }, qas: [{ name: 'Q', models: M('q') }], agents: [{ name: 'A', models: M('a') }] }, logs = [], say = (result) => ({ session: async (spec) => { seen.push(spec); if (result instanceof Error) throw result; return result; }, roster: () => roster, cwd: '/x', log: (row) => logs.push(row) }), question = { question: 'Stop?', options: OPTIONS };
	const good = await decide(say({ ended: 'done', text: 'stop', steps: 1, input: 300, output: 4, cached: 100 }), '停手', question), [spec] = seen; assert.deepEqual([good.pick, good.member, good.model, good.input, good.output, good.cached], ['stop', 'P', 'big', 300, 4, 100]);
	assert.deepEqual([spec.role, spec.kind, spec.member, spec.issue, spec.cwd, spec.tools, spec.baseTools], ['pmo', 'decide', 'P', null, '/x', [], []]); assert.deepEqual(spec.choice, { content: '停手', ...question }); assert.equal(typeof spec.guard('bash', {}), 'string', '宿主硬塞的工具也不许用'); assert.equal(spec.news(), undefined);
	roster.pmo = null; assert.equal((await decide(say({ ended: 'done', text: 'other' }), 'x', question)).member, 'Q'); roster.qas = []; assert.equal((await decide(say({ ended: 'done', text: 'other' }), 'x', question)).member, 'A');
	for (const result of [new Error('坏了'), { ended: 'down', text: '', error: '503' }, { ended: 'done', text: '我觉得应该停' }, { ended: 'aborted', text: 'stop' }, { ended: 'done' }]) { const { pick } = await decide(say(result), 'x', question); assert.equal(pick, null, JSON.stringify(result)); }
	assert.deepEqual(logs.at(-3), { ev: 'core.decide', pick: null, ended: 'done', ms: logs.at(-3).ms, said: '我觉得应该停', message: undefined }, '答非所问的，原话留在日志里'); const n = seen.length; roster.agents = []; assert.equal((await decide(say({ ended: 'done', text: 'stop' }), 'x', question)).pick, null); assert.equal(seen.length, n);
});

test('对着提案说的话，词表没认出来，模型说是同意：当场确认，告诉人类是怎么理解的，PMO 接着照提案做；说同意一部分、不同意、说别的，交给 PMO，提案还等着', async (t) => {
	for (const text of [NOD, HALT, MOVE, CHAT]) assert.deepEqual([approval(text), stopping(text), resuming(text)], [null, null, null], text);
	const p = await room(t, { offer: true, book: { proposal: { [NOD]: 'accept' } } }); assert.equal(p.say(NOD), 'heard'); assert.equal(p.hub.pendingProposal().id, 1, '还没问完'); await p.calm();
	assert.equal(p.hub.pendingProposal(), undefined); assert.deepEqual(asked(p), [['proposal', NOD]], '没有活在做，不用问是不是叫停'); assert.equal(talks(p).length, 1); assert.match(talks(p)[0].brief, /The human has confirmed proposal #1:/); assert.deepEqual(replies(p), [`“${NOD}”我理解成同意这份提案。不是这个意思就告诉我。`, '知道了']);
	for (const pick of ['partly', 'decline', 'other', '说不好']) { const q = await room(t, { offer: true, book: { proposal: { [NOD]: pick } } }); q.say(NOD); await q.calm(); assert.equal(q.hub.pendingProposal().id, 1, pick); assert.deepEqual(replies(q), ['知道了'], pick); assert.match(talks(q)[0].brief, new RegExp(`not answered yet: ${NOD}`)); }
});

test('有活在做：模型说是叫停就停，PMO 看到的是已经停了；停着的时候说放行，就接着干。别的话不动', async (t) => {
	const p = await room(t, { work: true, book: { stop: { [HALT]: 'stop' }, resume: { [MOVE]: 'resume' } } });
	p.say(HALT); await p.calm(); assert.equal(p.hub.paused, 'human'); assert.match(replies(p)[0], new RegExp(`^“${HALT}”我理解成先停下来。已暂停，不再开始新的工作。[\\s\\S]*回复“继续”恢复。不是这个意思就告诉我。$`)); assert.match(talks(p)[0].brief, /paused/i);
	p.say(CHAT); await p.calm(); assert.equal(p.hub.paused, 'human'); p.say(MOVE); await p.calm(); assert.equal(p.hub.paused, null); assert.ok(replies(p).includes(`“${MOVE}”我理解成接着做。已恢复运行。不是这个意思就告诉我。`));
	p.say(CHAT); await p.calm(); assert.equal(p.hub.paused, null); assert.deepEqual(asked(p), [['stop', HALT], ['resume', CHAT], ['resume', MOVE], ['stop', CHAT]], '停着只问要不要继续，做着只问要不要停');
	assert.equal(talks(p).length, 4, '不管是什么意思，每句话 PMO 都要回应');
});

test('词表认得的不问模型，马上就办：好、停、继续，还有停和继续带着别的话的；没有提案也没有活在做，什么都不问；两种意思都有，都办', async (t) => {
	const p = await room(t, { offer: true, work: true }); for (const text of ['好', '停', '继续', `先停一下，${CHAT}`, `继续，${CHAT}`]) p.say(text); await p.calm(); assert.deepEqual(asked(p), []); assert.equal(p.hub.pendingProposal(), undefined);
	const idle = await room(t); idle.say('做一个能记账的小工具'); await idle.calm(); assert.deepEqual(asked(idle), []);
	const both = await room(t, { offer: true, work: true, book: { proposal: { [NOD]: 'accept' }, stop: { [NOD]: 'stop' } } }); both.say(NOD); await both.calm(); assert.equal(both.hub.paused, 'human'); assert.equal(both.hub.pendingProposal(), undefined); assert.match(replies(both).join('\n'), /我理解成先停下来[\s\S]*我理解成同意这份提案。已确认。不过现在还停着/);
});

test('不能替人类答应的：带了附件，提案刚弹出来几秒，之后又问过别的，问的时候提案换了一份', async (t) => {
	const book = { proposal: { [NOD]: 'accept' } }, open = (p) => p.hub.pendingProposal()?.text;
	const file = await room(t, { offer: true, book }); file.say(NOD, [{ type: 'image', name: 'a.png' }]); await file.calm(); assert.equal(open(file), '用文件存'); assert.deepEqual(asked(file), []);
	const fresh = await room(t, { offer: true, book }); fresh.hub.propose('换个方案', GOAL); fresh.say(NOD); await fresh.calm(); assert.equal(open(fresh), '换个方案'); assert.deepEqual(asked(fresh), []);
	const other = await room(t, { offer: true, book }); other.hub.notice('question', '日期用什么格式？'); other.say(NOD); await other.calm(); assert.equal(open(other), '用文件存'); assert.deepEqual(asked(other), []);
	const late = await room(t, { offer: true, decide: async () => { late.hub.propose('换个方案', GOAL); return 'accept'; } }); late.say(NOD); await late.calm(); assert.equal(asked(late).length, 1); assert.equal(open(late), '换个方案');
});

test('还在问，人类又发话了：以后说的为准，按钮也算。接连两句都没认出来：一句一句地看懂，后一句的意思要看前一句做了什么', async (t) => {
	for (const [name, act, want] of [['说了停又说继续', (p) => { p.say('停'); p.say('继续'); }, null], ['按了停止又按继续', (p) => { p.engine.halt(); p.engine.proceed(); }, null], ['说了停', (p) => p.say('停'), 'human']]) {
		let heard = 0; const p = await room(t, { work: true, decide: async () => { act(p); heard = replies(p).length; return 'stop'; } }); p.say(HALT); await p.calm(); assert.equal(asked(p).length, 1); assert.equal(p.hub.paused, want, name); assert.ok(!replies(p).slice(heard).some((text) => /理解成/.test(text)), name);
	}
	const p = await room(t, { work: true, book: { stop: { [HALT]: 'stop' }, resume: { [MOVE]: 'resume' } } }); p.say(HALT); p.say(MOVE); await p.calm(); assert.equal(p.hub.paused, null); assert.deepEqual(asked(p), [['stop', HALT], ['resume', MOVE]]);
});

/** 模型什么时候回答，由测试定。 */
const gated = () => { let open; const gate = new Promise((resolve) => { open = resolve; }); return { gate, open }; }, pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

test('问的时候先不开 PMO 的会话，问完马上开；模型迟迟不答，最多等 20 秒就交给 PMO，晚到的“停”照样算数', async (t) => {
	const { gate, open } = gated(), answer = gated(), p = await room(t, { work: true, decide: async () => { await gate; return 'stop'; }, pmo: async (s) => { await answer.gate; await s.call('read_memory', {}); return '看到停了'; } });
	p.say(HALT); await p.until(() => asked(p).length === 1); for (const extra of [0, 19_000]) { p.clock.extra += extra; p.engine.kick(); await pause(60); assert.equal(talks(p).length, 0); } assert.equal(p.hub.queue().length, 1);
	p.clock.extra += 1_500; p.engine.kick(); await p.until(() => talks(p).length === 1); assert.equal(p.hub.paused, null); open(); await p.until(() => p.hub.paused === 'human'); answer.open(); await p.calm(); assert.equal(asked(p).length, 1); assert.match(talks(p)[0].notes[0], /The work is paused now, because the human wants it so/, '正在回答的 PMO 也知道停了');
	const quick = await room(t, { work: true, decide: async () => { await pause(300); return 'other'; } }), at = Date.now(); quick.say(CHAT); await quick.calm(); assert.ok(Date.now() - at < 5_000, '答完就开，不等满 20 秒');
});

test('模型服务断了：留着，恢复以后先问清楚，再交给 PMO；答非所问的不再问，直接交给 PMO', async (t) => {
	let down = true; const p = await room(t, { work: true, decide: async () => { if (down) throw new Down('503'); return 'stop'; }, pmo: async (s) => { if (down) throw new Down('503'); s.step(); return '知道了'; } });
	p.say(HALT); await p.until(() => p.hub.get('outage')); assert.equal(p.hub.paused, null); assert.equal(p.hub.queue().length, 1, '一句都不丢');
	down = false; await p.until(() => { if (p.hub.paused === 'human' && p.hub.unheard().length === 0) return true; p.clock.extra += 60_000; p.engine.kick(); return false; }); assert.match(talks(p).at(-1).brief, /paused/i, '先停下，再交给 PMO');
	const odd = await room(t, { work: true, decide: async () => '不好说' }); odd.say(HALT); await odd.calm(); assert.equal(asked(odd).length, 1); assert.equal(odd.hub.paused, null); assert.equal(talks(odd).length, 1);
});

test('撤回的、PMO 已经答完的，不再照办；停工时放下，开工后再问', async (t) => {
	const p = await room(t, { work: true, decide: async () => { assert.equal(p.hub.withdraw(p.hub.queue()[0].id), true); return 'stop'; } }); p.say(HALT); await p.calm(); assert.equal(asked(p).length, 1); assert.equal(p.hub.paused, null);
	const { gate, open } = gated(), slow = await room(t, { work: true, decide: async () => { await gate; return 'stop'; } }); slow.say(HALT); await slow.until(() => asked(slow).length === 1); slow.clock.extra += 21_000; slow.engine.kick(); await slow.until(() => replies(slow).length === 1); open(); await slow.calm(); assert.equal(slow.hub.paused, null, 'PMO 答完了');
	const q = await room(t, { work: true, decide: async (_, { signal }) => { if (asked(q).length === 1) await new Promise((resolve) => { signal.addEventListener('abort', resolve, { once: true }); }); return 'stop'; } }); q.say(HALT); await q.until(() => asked(q).length === 1); await q.engine.rest(); assert.equal(q.hub.paused, null); q.engine.start(); await q.until(() => q.hub.paused === 'human'); assert.equal(asked(q).length, 2);
});

test('PMO 说人类同意了，词表在原话里找不到同意：看模型怎么说，刚问过的不再问。不是、没答上来，都不算；一句话里又叫停又答应的，两样都算；问的时候提案换了，不算', async (t) => {
	const pmo = async (s) => { if (/has confirmed proposal/.test(s.brief)) return '开工'; const said = Number(/chat (\d+), human, not answered yet/.exec(s.brief)[1]); return s.call('accept_proposal', { said }); }, result = (p) => talks(p).find((row) => row.calls.length > 0).calls[0][2];
	const first = await room(t, { offer: true, book: { proposal: { [NOD]: 'partly' } }, pmo }); first.say(NOD); await first.calm(); assert.equal(first.hub.pendingProposal(), undefined); assert.equal(asked(first).length, 1);
	const later = await room(t, { offer: true, book: { proposal: { [NOD]: 'accept' } }, pmo }); later.hub.notice('question', '日期用什么格式？'); later.say(NOD); await later.calm(); assert.equal(later.hub.pendingProposal(), undefined, '程序没敢当场确认的，PMO 看了上下文说是，就算'); assert.equal(asked(later).length, 1);
	for (const pick of ['decline', 'other', '不好说']) { const q = await room(t, { offer: true, book: { proposal: { [NOD]: pick } }, pmo }); q.say(NOD); await q.calm(); assert.equal(q.hub.pendingProposal().text, '用文件存', pick); assert.match(result(q), /does not contain a yes\. Ask the human to reply “confirm” if they agree/, pick); }
	const both = async (pick) => { const p = await room(t, { offer: true, work: true, pmo, book: { proposal: { '先停一下，方案同意': pick } } }); assert.equal(p.say('先停一下，方案同意'), 'paused'); await p.calm(); assert.equal(p.hub.paused, 'human'); return p; };
	assert.equal((await both('accept')).hub.pendingProposal(), undefined, '停下了，答应的也没丢'); const stop = await both('other'); assert.equal(stop.hub.pendingProposal().text, '用文件存'); assert.match(result(stop), /does not contain a yes/);
	const moved = await room(t, { offer: true, pmo, decide: async () => { moved.hub.propose('换个方案', GOAL); return 'accept'; } }); moved.hub.notice('question', '日期用什么格式？'); moved.say(NOD); await moved.calm(); assert.equal(moved.hub.pendingProposal().text, '换个方案'); assert.match(result(moved), /Proposal #1 is no longer waiting for an answer/);
});

test('用量照记，但不算会话：谁在忙、共享记忆里的会话清单都没有它', async (t) => {
	let index = '', list = ''; const p = await room(t, { work: true, pmo: async (s) => { index = await s.call('read_memory', {}); list = await s.call('read_memory', { id: 'sessions' }); return '知道了'; } }); p.say(CHAT); await p.calm();
	const rows = p.hub.all("select * from runs where kind='decide'"); assert.equal(rows.length, 1); assert.deepEqual([rows[0].member, rows[0].model, rows[0].input, rows[0].output, rows[0].outcome], ['PMO', 'm1', 300, 5, 'done']);
	assert.ok(p.hub.runs().length > 0); assert.ok(p.hub.runs().every((row) => row.kind !== 'decide')); assert.ok(p.hub.sessions().every((row) => row.ref)); for (const page of [index, list]) { assert.match(page, /session \d+/); assert.doesNotMatch(page, /decide/); }
});
