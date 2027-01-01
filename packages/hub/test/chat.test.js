/** 和人类的对话：排队、立即发送、撤回、点头；一句都不能丢，也不能乱。要让他看到的话，送到了才算。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { Hub } from '../index.js';
import { center } from './kit.js';

const texts = (rows) => rows.map((row) => row.text), fresh = (options) => { let now = 1000; const hub = new Hub(':memory:', { now: () => (now += 1), ...options }); return hub; };

test('按先后一句一句处理：交出去的才在给模型看的对话里，排在当时的位置；人类眼前的对话，说了就在', () => {
	const { chat } = fresh(), [one] = ['一', '二', '三'].map((text) => chat.hear(text)); assert.deepEqual(texts(chat.queue()), ['一', '二', '三']); assert.deepEqual(chat.conversation(), []); assert.deepEqual(texts(chat.screen()), ['一', '二', '三']);
	const rows = chat.hand([chat.queue()[0]]); assert.equal(rows[0].id, one); assert.deepEqual(chat.conversation().map((row) => [row.text, Boolean(row.fresh)]), [['一', true]]); assert.deepEqual(texts(chat.queue()), ['二', '三']); assert.deepEqual(texts(chat.unheard()), ['一', '二', '三']);
	chat.reply('答一', rows); chat.heard(rows); assert.deepEqual(texts(chat.unheard()), ['二', '三']); chat.hand([chat.queue()[0]]);
	assert.deepEqual(chat.conversation().map((row) => [row.who, row.text, Boolean(row.fresh)]), [['human', '一', false], ['pmo', '答一', false], ['human', '二', true]], '第二句是第一句答完才轮到的'); assert.deepEqual(texts(chat.screen()), ['一', '二', '三', '答一']); assert.deepEqual(texts(chat.conversation(2)), ['答一', '二'], '只要最后几条');
});

test('轮到、答完、再轮到下一句，都在同一毫秒里：问和答照样不会颠倒', () => {
	const { chat } = new Hub(':memory:', { now: () => 1000 }); for (const text of ['一', '二', '三']) chat.hear(text);
	for (const text of ['一', '二', '三']) { const rows = chat.hand([chat.queue()[0]]); chat.reply(`答${text}`, rows); chat.heard(rows); }
	chat.hear('停', 'done'); chat.reply('停了'); assert.deepEqual(texts(chat.conversation()), ['一', '答一', '二', '答二', '三', '答三', '停', '停了']); assert.deepEqual(texts(chat.screen()), ['一', '二', '三', '答一', '答二', '答三', '停', '停了']);
});

test('挑一句立即发送，排到最前面；已经轮到的、撤回了的挑不了。没轮到的能撤回，点了头的撤不回', () => {
	const { chat } = fresh(); for (const text of ['一', '二', '三']) chat.hear(text); chat.hear('四', 'new', [], { now: true }); assert.deepEqual(texts(chat.queue()), ['四', '一', '二', '三']); assert.equal(chat.sendNow(3), true); assert.deepEqual(texts(chat.queue()), ['三', '四', '一', '二']);
	chat.hand([chat.queue()[0]]); assert.equal(chat.sendNow(3), false); assert.equal(chat.withdraw(3), false); assert.equal(chat.withdraw(1), true); assert.equal(chat.withdraw(1), false); assert.equal(chat.sendNow(1), false); assert.equal(chat.sendNow(99), false); assert.deepEqual(texts(chat.queue()), ['四', '二']); assert.deepEqual(texts(chat.screen()), ['二', '三', '四'], '撤回的不再显示');
	chat.proceed(2, 7); assert.deepEqual(chat.queue().map((row) => [row.text, row.offer]), [['二', 7], ['四', null]]); assert.equal(chat.withdraw(2), false, '提案已经生效了');
});

test('没做完就断了：放回去，排在最前面；重复放回去、重复打勾都不会弄乱', () => {
	const { chat } = fresh(); for (const text of ['一', '二', '三']) chat.hear(text); const rows = chat.hand(chat.queue().slice(0, 2)); chat.unhand(rows); chat.unhand(rows); assert.deepEqual(texts(chat.queue()), ['一', '二', '三']); assert.deepEqual(chat.conversation(), []);
	const again = chat.hand([chat.queue()[0]]); chat.heard(again); chat.unhand(again); assert.deepEqual(texts(chat.queue()), ['二', '三'], '答过的不会又回到队里'); assert.deepEqual(chat.hand([]), []);
});

test('一句话要么整句存下，要么没有；附件、自己的编号跟着走；回话写明答的是哪几句', () => {
	const hub = fresh(), { chat } = hub, files = [{ name: '草图.png', id: 'f1' }]; chat.hear('照这张图做', 'new', files, { ref: 'evt-9' }); chat.hear('快一点'); assert.deepEqual(chat.queue()[0].files, files); assert.equal(chat.queue()[1].files, null);
	const rows = chat.hand(chat.queue()); chat.reply('收到', rows); assert.deepEqual(hub.list('notices')[0].answers, ['evt-9', 2], '没有自己的编号，就用这里的'); assert.equal(chat.last, 3);
	chat.recall('team', '以前的回复', files, 5); assert.deepEqual([chat.conversation()[0].text, chat.conversation()[0].at], ['以前的回复', 5], '以前说过的排在前面，时间照旧'); assert.equal(chat.queue().length, 0);
});

test('给模型看的对话里有提案和提问，不然看不懂人类在答什么；不是说给他听的那几类不混进来', () => {
	const hub = fresh({ quiet: ['signal'] }), { chat } = hub; hub.propose('用文件存', [{ id: 'G1', text: '记事本' }]); chat.notice('proposal', '提案发出来了'); chat.notice('question', '要不要导出？'); chat.notice('signal', '完成了'); chat.notice('agreed', '共识变了'); chat.hear('要', 'taken');
	assert.deepEqual(chat.conversation().map((row) => [row.who, row.kind, row.state, row.text]), [['pmo', 'proposal', 'pending', '用文件存'], ['program', 'question', null, '要不要导出？'], ['human', null, null, '要']]); assert.equal(chat.untold().text, '提案发出来了', '该告诉人类的一条都不少');
});

test('要告诉人类的话：送到了才划掉，按先后一条一条来；没送到的，下次打开还在', () => {
	const { chat } = fresh(); chat.notice('a', '第一条', 5); chat.notice('b', '第二条'); const first = chat.untold(); assert.deepEqual([first.kind, first.text, first.issue], ['a', '第一条', 5]); assert.equal(chat.untold().id, first.id, '没划掉就一直是它'); chat.told(first.id); assert.equal(chat.untold().text, '第二条'); chat.told(chat.untold().id); assert.equal(chat.untold(), undefined);
});

test('程序的话用人类的语言写：看他最近说的二十句；句子可以自己换，没有的句子交给你的写法', () => {
	const seen = [], hub = fresh({ language: (lines) => { seen.push(lines); return lines.some((one) => /[一-龥]/.test(one)) ? 'zh' : 'en'; }, render: (what, language) => typeof what === 'string' ? what : `${language}:${what.say}:${what.n ?? ''}` }), { chat } = hub;
	assert.equal(chat.language, 'en'); for (let k = 1; k <= 25; k += 1) chat.hear(`line ${k}`); chat.reply({ say: 'greeting', n: 3 }); assert.equal(hub.list('notices')[0].text, 'en:greeting:3'); assert.deepEqual([seen.at(-1).length, seen.at(-1)[0]], [20, 'line 25']);
	chat.hear('用中文'); chat.reply({ say: 'greeting' }); assert.equal(hub.list('chat').at(-1).text, 'zh:greeting:'); chat.reply('模型写的原样给'); assert.equal(hub.list('chat').at(-1).text, '模型写的原样给');
	const { hub: work } = center(); work.myWork('A'); work.claim('A'); work.block('A', 1, '缺接口'); assert.deepEqual([work.talk(1)[0].body, work.talk(1, 'zh')[0].body, work.talk(1, 'fr')[0].body], ['Gave up: 缺接口', '放弃：缺接口', 'Gave up: 缺接口'], '没有的语言用英文');
});

test('已经撤回或处理过的消息不能通过确认动作重新入队', () => {
	const { chat } = fresh();const id=chat.hear('旧的同意');chat.withdraw(id);chat.proceed(id, 3);chat.proceed(chat.hear('说过的', 'done'), 3);assert.deepEqual(chat.queue(),[]);
});
