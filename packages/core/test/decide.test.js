/**
 * 人类的一句话，程序听出了什么，做得对不对。怎么听、怎么问模型，在意图库里测；这里测核心自己的题目，还有：该问模型的时候才问，选中以后做得对不对，没答上来有没有接住。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { decide as hear } from '#intent';
import { QUESTIONS } from '../../intent/exam/questions.js';
import { decide } from '../lib/decide.js';
import { agreement, APPROVAL, CREATING, IMPORTING, mainBranch, nothing, RESUMING, STOPPING, waiting } from '../lib/questions.js';
import { Down, leaf, M, project, untimed } from './kit.js';

const talks = (p) => p.trace.filter((row) => row.kind === 'talk'), replies = (p) => p.notices('reply').map((row) => row.text), asked = (p) => (p.trace.choices ?? []).map((row) => [row.question, row.message]);
const GOAL = [{ id: 'G1', text: '做个记事本' }];
/** 都是词表不可能认得的暗号，词表以后加了新词也不影响这里：点头、叫停、放行、别的。 */
const NOD = '芝麻开门', HALT = '木头人', MOVE = '风车转', CHAT = '月亮真圆';
/** 按题目和这句话给答案：{ approval: { [NOD]: 'accept' } }，没写的是“都不是”。 */
const answers = (book) => ({ question, message }) => book[question]?.[message];
/** offer：有一份提案在等回答。work：有任务在做。时间拨快，提案不算刚弹出来的。 */
async function room(t, { offer = false, work = false, pmo = async (s) => { s.step(); return '知道了'; }, book = {}, ...more } = {}) {
	const clock = { extra: 0, now: () => Date.now() + clock.extra }, p = await project({ goals: work ? GOAL : [], leaves: work ? [leaf('a')] : [], agent: async (s) => { await s.wait(60_000); }, pmo, decide: answers(book), clock, ...more });
	t.after(() => p.close()); if (offer) { p.hub.propose('用文件存', [{ id: 'G2', text: '能搜索' }]); clock.extra += 10_000; }
	return Object.assign(p, { clock, say: (text, files = [], more = {}) => p.engine.say(text, files, '', more), calm: () => p.until(() => !p.engine.running.some((name) => name === 'decide' || name === 'pmo') && p.hub.chat.unheard().length === 0) });
}

/** 过一会儿就叫停。AbortSignal.timeout 不占住进程，Node 22 会以为测试已经没事可做，把后面的全部取消。 */
const soon = (ms) => { const stop = new AbortController(); setTimeout(() => stop.abort(new Error('等太久了')), ms); return stop.signal; };

test('走宿主的 session 问：没有工具，一问一答；用 PMO 的模型，没有就用别人的；谁都没有、宿主出错、答非所问，都是没答上来，不抛错', async () => {
	const seen = [], roster = { pmo: { name: 'P', models: M('big', 'bigger') }, qas: [{ name: 'Q', models: M('q') }], agents: [{ name: 'A', models: M('a') }] }, logs = [], stop = { instructions: 'Stop?', criteria: { stop: 'Stop now.', other: 'Anything else.' } };
	const ask = (result, text = 'x', questions = { stop }, more = {}) => decide({ session: async (spec) => { seen.push(spec); if (result instanceof Error) throw result; return typeof result === 'function' ? result(spec) : result; }, roster: () => roster, cwd: '/x', log: (row) => logs.push(row), ...more }, text, questions);
	const { stop: good } = await ask({ ended: 'done', text: 'stop', steps: 1, input: 300, output: 4, cached: 100 }, '停手', { stop }, { about: 7 }), [spec] = seen; assert.deepEqual([good.pick, good.asked, good.member, good.model, good.input, good.output, good.cached], ['stop', true, 'P', 'big', 300, 4, 100]);
	assert.deepEqual([spec.role, spec.kind, spec.member, spec.issue, spec.cwd, spec.tools, spec.baseTools], ['pmo', 'decide', 'P', null, '/x', [], []]); assert.deepEqual(spec.choice, { state: { message: '停手' }, questions: { stop: { type: 'choice', ...stop } } }); assert.match(spec.brief, /停手[\s\S]*Stop\?/); assert.match(spec.system, /Choose the option/); assert.equal(typeof spec.guard('bash', {}), 'string', '宿主硬塞的工具也不许用'); assert.equal(spec.news(), undefined);
	assert.deepEqual(logs, [{ ev: 'core.decide', about: 7, question: 'stop', pick: 'stop', model: 'big', ended: 'done', ms: good.ms }], '哪句话、哪道题、哪个模型、选了什么、用了多久');
	roster.pmo = null; assert.equal((await ask({ ended: 'done', text: 'other' })).stop.member, 'Q'); roster.qas = []; assert.equal((await ask({ ended: 'done', text: 'other' })).stop.member, 'A');
	for (const [result, ended, error] of [[new Error('坏了'), 'error', '坏了'], [{ ended: 'down', text: '', error: '503' }, 'down', '503'], [{ ended: 'aborted', text: 'stop' }, 'aborted', 'aborted'], [{ ended: 'done', text: '我觉得应该停' }, 'done'], [{ ended: 'done' }, 'done']]) { const { stop: got } = await ask(result); assert.deepEqual([got.pick, got.ended, got.error], [null, ended, error], JSON.stringify(result)); }
	assert.deepEqual([logs.at(-2).said, logs.at(-3).message, logs.at(-4).message], ['我觉得应该停', 'aborted', '503'], '没答上来的，原话和原因留在日志里');
	const both = await ask(({ brief }) => ({ ended: 'done', text: /Urgent\?/.test(brief) ? 'yes' : 'stop' }), 'x', { stop, urgent: { instructions: 'Urgent?', criteria: { yes: 'Now.', no: 'Later.' } }, known: { ...stop, words: { stop: 'x' } } }); assert.deepEqual([both.stop.pick, both.urgent.pick, both.known], ['stop', 'yes', { pick: 'stop', asked: false }], '几道题各问各的，词表认得的不问');
	const slow = await ask(() => new Promise(() => {}), 'x', { stop }, { signal: soon(50) }); assert.deepEqual([slow.stop.pick, slow.stop.ended], [null, 'error'], '宿主不理 signal，也不跟着等');
	const n = seen.length; roster.agents = []; assert.deepEqual(await ask({ ended: 'done', text: 'stop' }), { stop: { pick: null, asked: false } }); assert.deepEqual(await decide({ roster: () => ({ pmo: { name: 'P', models: M('m') }, qas: [], agents: [] }), cwd: '/x' }, 'x', { stop }), { stop: { pick: null, asked: false } }, '不给 session，就只查词表'); assert.equal(seen.length, n);
});

test('对着提案说的话，词表没认出来，模型说是同意：当场确认，告诉人类是怎么理解的，PMO 接着照提案做；说同意一部分、不同意、说别的，交给 PMO，提案还等着', async (t) => {
	for (const text of [NOD, HALT, MOVE, CHAT]) assert.deepEqual([APPROVAL, STOPPING, RESUMING].map((question) => hear(text, question).pick), [null, null, null], text);
	const p = await room(t, { offer: true, book: { approval: { [NOD]: 'accept' } } }); assert.equal(p.say(NOD), 'heard'); assert.equal(p.hub.pendingProposal().id, 1, '还没问完'); await p.calm();
	assert.equal(p.hub.pendingProposal(), undefined); assert.deepEqual(asked(p), [['approval', NOD]], '没有活在做，不用问是不是叫停'); assert.equal(talks(p).length, 1); assert.match(untimed(talks(p)[0].brief), /The human has confirmed proposal #1:/); assert.deepEqual(replies(p), [`“${NOD}”我理解成同意这份提案。不是这个意思就告诉我。`, '知道了']);
	for (const pick of ['partly', 'decline', 'other', '说不好']) { const q = await room(t, { offer: true, book: { approval: { [NOD]: pick } } }); q.say(NOD); await q.calm(); assert.equal(q.hub.pendingProposal().id, 1, pick); assert.deepEqual(replies(q), ['知道了'], pick); assert.match(talks(q)[0].brief, new RegExp(`not answered yet: ${NOD}`)); }
});

test('有活在做：模型说是叫停就停，PMO 看到的是已经停了；停着的时候说放行，就接着干。别的话不动', async (t) => {
	const p = await room(t, { work: true, book: { stopping: { [HALT]: 'stop' }, resuming: { [MOVE]: 'resume' } } });
	p.say(HALT); await p.calm(); assert.equal(p.hub.paused, 'human'); assert.match(replies(p)[0], new RegExp(`^“${HALT}”我理解成先停下来。已暂停，不再开始新的工作。[\\s\\S]*回复“继续”恢复。不是这个意思就告诉我。$`)); assert.match(talks(p)[0].brief, /paused/i);
	p.say(CHAT); await p.calm(); assert.equal(p.hub.paused, 'human'); p.say(MOVE); await p.calm(); assert.equal(p.hub.paused, null); assert.ok(replies(p).includes(`“${MOVE}”我理解成接着做。已恢复运行。不是这个意思就告诉我。`));
	p.say(CHAT); await p.calm(); assert.equal(p.hub.paused, null); assert.deepEqual(asked(p), [['stopping', HALT], ['resuming', CHAT], ['resuming', MOVE], ['stopping', CHAT]], '停着只问要不要继续，做着只问要不要停');
	assert.equal(talks(p).length, 4, '不管是什么意思，每句话 PMO 都要回应');
});

test('词表认得的不问模型，马上就办：好、停、继续，还有停和继续带着别的话的；没有提案也没有活在做，什么都不问；两种意思都有，都办', async (t) => {
	const p = await room(t, { offer: true, work: true }); for (const text of ['好', '停', '继续', `先停一下，${CHAT}`, `继续，${CHAT}`]) p.say(text); await p.calm(); assert.deepEqual(asked(p), []); assert.equal(p.hub.pendingProposal(), undefined);
	const idle = await room(t); idle.say('做一个能记账的小工具'); await idle.calm(); assert.deepEqual(asked(idle), []);
	const both = await room(t, { offer: true, work: true, book: { approval: { [NOD]: 'accept' }, stopping: { [NOD]: 'stop' } } }); both.say(NOD); await both.calm(); assert.equal(both.hub.paused, 'human'); assert.equal(both.hub.pendingProposal(), undefined); assert.match(replies(both).join('\n'), /我理解成先停下来[\s\S]*我理解成同意这份提案。已确认。不过现在还停着/);
});

test('不能替人类答应的：带了附件，提案刚弹出来几秒，之后又问过别的，问的时候提案换了一份', async (t) => {
	const book = { approval: { [NOD]: 'accept' } }, open = (p) => p.hub.pendingProposal()?.text;
	const file = await room(t, { offer: true, book }); file.say(NOD, [{ type: 'image', name: 'a.png' }]); await file.calm(); assert.equal(open(file), '用文件存'); assert.deepEqual(asked(file), []);
	const fresh = await room(t, { offer: true, book }); fresh.hub.propose('换个方案', GOAL); fresh.say(NOD); await fresh.calm(); assert.equal(open(fresh), '换个方案'); assert.deepEqual(asked(fresh), []);
	const other = await room(t, { offer: true, book }); other.hub.chat.notice('question', '日期用什么格式？'); other.say(NOD); await other.calm(); assert.equal(open(other), '用文件存'); assert.deepEqual(asked(other), []);
	const late = await room(t, { offer: true, decide: async () => { late.hub.propose('换个方案', GOAL); return 'accept'; } }); late.say(NOD); await late.calm(); assert.equal(asked(late).length, 1); assert.equal(open(late), '换个方案');
});

test('还在问，人类又发话了：以后说的为准，按钮也算。接连两句都没认出来：一句一句地看懂，后一句的意思要看前一句做了什么', async (t) => {
	for (const [name, act, want] of [['说了停又说继续', (p) => { p.say('停'); p.say('继续'); }, null], ['按了停止又按继续', (p) => { p.engine.halt(); p.engine.proceed(); }, null], ['说了停', (p) => p.say('停'), 'human']]) {
		let heard = 0; const p = await room(t, { work: true, decide: async () => { act(p); heard = replies(p).length; return 'stop'; } }); p.say(HALT); await p.calm(); assert.equal(asked(p).length, 1); assert.equal(p.hub.paused, want, name); assert.ok(!replies(p).slice(heard).some((text) => /理解成/.test(text)), name);
	}
	const p = await room(t, { work: true, book: { stopping: { [HALT]: 'stop' }, resuming: { [MOVE]: 'resume' } } }); p.say(HALT); p.say(MOVE); await p.calm(); assert.equal(p.hub.paused, null); assert.deepEqual(asked(p), [['stopping', HALT], ['resuming', MOVE]]);
});

/** 模型什么时候回答，由测试定。 */
const gated = () => { let open; const gate = new Promise((resolve) => { open = resolve; }); return { gate, open }; }, pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

test('问的时候先不开 PMO 的会话，问完马上开；模型迟迟不答，最多等 20 秒就交给 PMO，晚到的“停”照样算数', async (t) => {
	const { gate, open } = gated(), answer = gated(), p = await room(t, { work: true, decide: async () => { await gate; return 'stop'; }, pmo: async (s) => { await answer.gate; await s.call('read_memory', {}); return '看到停了'; } });
	p.say(HALT); await p.until(() => asked(p).length === 1); for (const extra of [0, 19_000]) { p.clock.extra += extra; p.engine.kick(); await pause(60); assert.equal(talks(p).length, 0); } assert.equal(p.hub.chat.queue().length, 1);
	p.clock.extra += 1_500; p.engine.kick(); await p.until(() => talks(p).length === 1); assert.equal(p.hub.paused, null); open(); await p.until(() => p.hub.paused === 'human'); answer.open(); await p.calm(); assert.equal(asked(p).length, 1); assert.match(talks(p)[0].notes[0], /The work is paused now, because the human wants it so/, '正在回答的 PMO 也知道停了');
	const quick = await room(t, { work: true, decide: async () => { await pause(300); return 'other'; } }), at = Date.now(); quick.say(CHAT); await quick.calm(); assert.ok(Date.now() - at < 5_000, '答完就开，不等满 20 秒');
});

test('模型服务断了：留着，恢复以后先问清楚，再交给 PMO；答非所问的不再问，直接交给 PMO', async (t) => {
	let down = true; const p = await room(t, { work: true, decide: async () => { if (down) throw new Down('503'); return 'stop'; }, pmo: async (s) => { if (down) throw new Down('503'); s.step(); return '知道了'; } });
	p.say(HALT); await p.until(() => p.hub.get('outage')); assert.equal(p.hub.paused, null); assert.equal(p.hub.chat.queue().length, 1, '一句都不丢');
	down = false; await p.until(() => { if (p.hub.paused === 'human' && p.hub.chat.unheard().length === 0) return true; p.clock.extra += 60_000; p.engine.kick(); return false; }); assert.match(talks(p).at(-1).brief, /paused/i, '先停下，再交给 PMO');
	const odd = await room(t, { work: true, decide: async () => '不好说' }); odd.say(HALT); await odd.calm(); assert.equal(asked(odd).length, 1); assert.equal(odd.hub.paused, null); assert.equal(talks(odd).length, 1);
});

test('撤回的、PMO 已经答完的，不再照办；停工时放下，开工后再问', async (t) => {
	const p = await room(t, { work: true, decide: async () => { assert.equal(p.hub.chat.withdraw(p.hub.chat.queue()[0].id), true); return 'stop'; } }); p.say(HALT); await p.calm(); assert.equal(asked(p).length, 1); assert.equal(p.hub.paused, null);
	const { gate, open } = gated(), slow = await room(t, { work: true, decide: async () => { await gate; return 'stop'; } }); slow.say(HALT); await slow.until(() => asked(slow).length === 1); slow.clock.extra += 21_000; slow.engine.kick(); await slow.until(() => replies(slow).length === 1); open(); await slow.calm(); assert.equal(slow.hub.paused, null, 'PMO 答完了');
	const q = await room(t, { work: true, decide: async (_, { signal }) => { if (asked(q).length === 1) await new Promise((resolve) => { signal.addEventListener('abort', resolve, { once: true }); }); return 'stop'; } }); q.say(HALT); await q.until(() => asked(q).length === 1); await q.engine.rest(); assert.equal(q.hub.paused, null); q.engine.start(); await q.until(() => q.hub.paused === 'human'); assert.equal(asked(q).length, 2);
});

test('PMO 说人类同意了，词表在原话里找不到同意：看模型怎么说，刚问过的不再问。不是、没答上来，都不算；一句话里又叫停又答应的，两样都算；问的时候提案换了，不算', async (t) => {
	const pmo = async (s) => { if (/has confirmed proposal/.test(s.brief)) return '开工'; const said = Number(/chat (\d+), human, not answered yet/.exec(untimed(s.brief))[1]); return s.call('accept_proposal', { said }); }, result = (p) => talks(p).find((row) => row.calls.length > 0).calls[0][2];
	const first = await room(t, { offer: true, book: { approval: { [NOD]: 'partly' } }, pmo }); first.say(NOD); await first.calm(); assert.equal(first.hub.pendingProposal(), undefined); assert.equal(asked(first).length, 1);
	const later = await room(t, { offer: true, book: { approval: { [NOD]: 'accept' } }, pmo }); later.hub.chat.notice('question', '日期用什么格式？'); later.say(NOD); await later.calm(); assert.equal(later.hub.pendingProposal(), undefined, '程序没敢当场确认的，PMO 看了上下文说是，就算'); assert.equal(asked(later).length, 1);
	for (const pick of ['decline', 'other', '不好说']) { const q = await room(t, { offer: true, book: { approval: { [NOD]: pick } }, pmo }); q.say(NOD); await q.calm(); assert.equal(q.hub.pendingProposal().text, '用文件存', pick); assert.match(result(q), /does not contain a yes\. Ask the human to reply “confirm” if they agree/, pick); }
	const both = async (pick) => { const p = await room(t, { offer: true, work: true, pmo, book: { approval: { '先停一下，方案同意': pick } } }); assert.equal(p.say('先停一下，方案同意'), 'paused'); await p.calm(); assert.equal(p.hub.paused, 'human'); return p; };
	assert.equal((await both('accept')).hub.pendingProposal(), undefined, '停下了，答应的也没丢'); const stop = await both('other'); assert.equal(stop.hub.pendingProposal().text, '用文件存'); assert.match(result(stop), /does not contain a yes/);
	const moved = await room(t, { offer: true, pmo, decide: async () => { moved.hub.propose('换个方案', GOAL); return 'accept'; } }); moved.hub.chat.notice('question', '日期用什么格式？'); moved.say(NOD); await moved.calm(); assert.equal(moved.hub.pendingProposal().text, '换个方案'); assert.match(result(moved), /Proposal #1 is no longer waiting for an answer/);
});

test('用量照记，但不算会话：谁在忙、共享记忆里的会话清单都没有它', async (t) => {
	let index = '', list = ''; const p = await room(t, { work: true, pmo: async (s) => { index = await s.call('read_memory', {}); list = await s.call('read_memory', { id: 'sessions' }); return '知道了'; } }); p.say(CHAT); await p.calm();
	const rows = p.hub.list('runs', { kind: 'decide' }); assert.equal(rows.length, 1); assert.deepEqual([rows[0].member, rows[0].model, rows[0].input, rows[0].output, rows[0].outcome, rows[0].text], ['PMO', 'm1', 300, 5, 'done', 'chat 1, stopping: other']);
	assert.ok(p.hub.runs.all().length > 0); assert.ok(p.hub.runs.all().every((row) => row.kind !== 'decide')); assert.ok(p.hub.runs.latest().every((row) => row.ref)); for (const page of [index, list]) { assert.match(page, /session \d+/); assert.doesNotMatch(page, /decide/); }
});

test('长的话一律先给 PMO 读：里面一定还有别的内容，不能只当成一句“停”或者“好”。PMO 说人类同意了，再问模型核对，多长都问', async (t) => {
	const long = `${'这一段说的是页面上每个按钮的颜色和位置。'.repeat(3)}${NOD}`, p = await room(t, { offer: true, work: true, decide: async () => 'accept', pmo: async (s) => { if (/has confirmed proposal/.test(s.brief)) return '开工'; return s.call('accept_proposal', { said: Number(/chat (\d+), human, not answered yet/.exec(untimed(s.brief))[1]) }); } });
	p.say(long); await p.calm(); assert.deepEqual(asked(p), [['approval', long]], '只在核对的时候问，不问是不是叫停'); assert.equal(p.hub.pendingProposal(), undefined); assert.equal(p.hub.paused, null);
});

test('题目的说明和选项，和考过的一字不差：改了就要重新考一次', () => {
	for (const [name, question] of Object.entries({ approval: APPROVAL, stopping: STOPPING, resuming: RESUMING, creating: CREATING, importing: IMPORTING })) { const { instructions, criteria } = QUESTIONS[name]; assert.deepEqual({ instructions: question.instructions, criteria: question.criteria }, { instructions, criteria }, name); }
	assert.deepEqual(Object.keys(mainBranch(['a', 'b']).criteria), ['a', 'b', 'none of these']);
});

test('答复提案：编号写在前面后面都认；只写数字的，要跟在“确认、批准”后面；点名别的提案、点了好几个，都看得出来', () => {
	const is = (texts, want) => { for (const text of texts) { const { leading, ...got } = agreement(text); assert.deepEqual(got, want, text); if (want.yes) assert.equal(leading, true, text); } };
	is(['确认 3', '确认#3', '确认 ＃３', '确认提案 #3', '同意提案3', '提案 3 确认', 'approve 3', 'Confirm proposal #3', 'proposal 3 approved', 'ok to proposal 3', '提案3を承認します', '제안 3을 승인합니다', 'Confirmo la propuesta 3', "J'approuve la proposition 3", 'Согласен с предложением 3', '提案 3，同意', '@小王2 确认 3', '@PMO @bot7 approve #3', '好，就按提案 3 做'], { id: 3, yes: true, sure: true });
	is(['确认', '批准', '我同意', '确认提案', '同意这份提案', 'confirm the proposal', '按提案做', '同意 请开始工作', '同意这个方案', '同意这份提案，谢谢'], { id: null, yes: true, sure: true });
	is(['好', '好的，继续', 'ok', 'implement the plan', '可以，就按这个方案来', '没问题', 'sure', '👍'], { id: null, yes: true, sure: false });
	is(['提案', '3', '继续 3', '好 2', '1 同意 2 同意', '确认 3 点前完成', '选方案二', '同意方案 2', '按计划 2 做', 'approve plan 2', "let's do 2", '好的，日期用斜杠', '行了行了，别往下做了', '不同意', '不要 确认', ''], { id: null, yes: false, sure: false });
	is(['提案 3', '#3', '不同意提案 3', '提案 3 不行'], { id: 3, yes: false, sure: false }); is(['同意提案 3 和提案 4', '提案 3 不行，提案 4 同意'], { id: NaN, yes: false, sure: false });
	for (const [text, want] of Object.entries({ '好的，日期用斜杠': true, 'ok, but use slashes': true, '同意，已经准备好了': true, '日期用斜杠': false, '不行，换一个': false, '看完了': false })) assert.equal(agreement(text).leading, want, text);
});

test('建仓库、选主分支、没有这条命令、等一下，二十种语言都认得；说的是别的事，不认', () => {
	const pick = (text, question) => hear(text, question).pick;
	for (const text of ['创建 git 仓库', '创建', '好', '好的，创建吧', '可以', 'yes', 'ok create it', '确认', 'go ahead', 'はい、作成してください', '만들어주세요', 'crea el repositorio', 'crée le dépôt', 'создай репозиторий', 'tạo repo', 'buatkan', 'إنشاء', 'बनाओ']) assert.equal(pick(text, CREATING), 'create', text);
	for (const text of ['好的，等一下', '创建，停', '先别创建', '不创建', '创建之前先备份', '等一下', '停', 'no', 'Can you create it later', '创建吗？', '好的，不过先等等', '', 'I want to create a todo app']) assert.notEqual(pick(text, CREATING), 'create', text);
	const which = mainBranch(['main', 'default', 'dev', 'feature/login', 'release-1.2', 'v2.0']);
	for (const [text, want] of Object.entries({ dev: 'dev', '用 dev 吧': 'dev', '用dev吧': 'dev', '好的，用 dev': 'dev', '主分支是 dev': 'dev', 'dev 分支': 'dev', '用 dev 作为主分支': 'dev', 'the main branch is dev': 'dev', 'main branch: dev': 'dev', 'use feature/login please': 'feature/login', 'release-1.2': 'release-1.2', main: 'main', 'use main': 'main', 'dev を使って': 'dev', 'dev 브랜치로': 'dev', 'usa dev por favor': 'dev', 'main 还是 dev': null, 'dev?': null, '不要 dev': null, 'not dev': null, 'login': null, develop: null, '好': null, 'dev 分支上有三个文件要先改': null })) assert.equal(pick(text, which), want, text);
	for (const text of ['无。', 'N/A', 'n/a', '没有', '不需要', 'nope', 'none', 'なし', 'нет']) assert.equal(nothing(text), true, text); for (const text of ['-', '', 'npm run none', '没有安装', 'nothing.sh', 'npm test']) assert.equal(nothing(text), false, text);
	for (const text of ['等一下', '好，等一下', 'hold on', 'wait']) assert.equal(waiting(text), true, text); for (const text of ['停', '先停一下', '等一下，为什么', 'stop']) assert.equal(waiting(text), false, text);
});

test('PMO 说人类同意了，原话是“行了行了，别往下做了”：模型说不是，就不算；问不到模型，开头说了“好”才算', async (t) => {
	const pmo = async (s) => { if (/has confirmed proposal/.test(s.brief)) return '开工'; return s.call('accept_proposal', { said: Number(/chat (\d+), human, not answered yet/.exec(untimed(s.brief))[1]) }); }, no = '行了行了，别往下做了';
	const wise = await room(t, { offer: true, pmo, book: { approval: { [no]: 'decline' } } }); wise.say(no); await wise.calm(); assert.equal(wise.hub.pendingProposal().text, '用文件存');
	const lost = async (text) => { const p = await room(t, { offer: true, pmo, decide: async () => '说不好' }); p.say(text); await p.calm(); return p.hub.pendingProposal()?.text; }; assert.equal(await lost('好的，日期用斜杠'), undefined); assert.equal(await lost('日期用斜杠'), '用文件存');
	const other = await room(t, { offer: true, pmo, decide: async () => 'accept' }); other.say('同意提案 7'); await other.calm(); assert.equal(other.hub.pendingProposal().text, '用文件存', '点名的是别的提案'); assert.deepEqual(asked(other), [], '也不用问模型');
});
