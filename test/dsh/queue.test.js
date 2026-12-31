/** 人类连着说几句：一句一句处理，没轮到的列在旁边，可以插话、可以不要；对话按处理的先后排，回复跟在它答的那句后面。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { conversation } from '../../lib/dsh/project-view.js';
import { call, desk } from './desk.js';

const human = (seq, id = `h${seq}`) => ({ seq, id, kind: 'human_message', body: id }), team = (seq, ...answers) => ({ seq, id: `t${seq}`, kind: 'milestone', ...(answers.length > 0 ? { answers } : {}) });
const open = (ref, state, id = 1) => ({ id, ref, state, text: ref, at: 5 }), order = (stream, queue = []) => conversation(stream, queue).stream.map((row) => row.id + (row.turn ? `:${row.turn}` : '')).join(' ');

test('对话的先后：轮到了才进来，排在上一句的回复后面', () => {
	assert.equal(order([human(1), team(2, 'h1'), human(3), team(4, 'h3')]), 'h1 t2 h3 t4', '一问一答，原样');
	// h2、h3 是在处理 h1 的时候说的；t4 是处理 h1 时程序说的事，比如发来一份提案
	const said = [human(1), human(2), human(3), team(4), team(5, 'h1')];
	assert.equal(order(said.slice(0, 4), [open('h1', 'working'), open('h2', 'waiting'), open('h3', 'waiting')]), 'h1:working t4', '没轮到的不在对话里');
	assert.equal(order(said, [open('h2', 'working'), open('h3', 'waiting')]), 'h1 t4 t5 h2:working');
	assert.equal(order([...said, team(6), team(7, 'h2'), team(8, 'h3')]), 'h1 t4 t5 h2 t6 t7 h3 t8', '处理 h2 时说的事，排在 h2 和它的回复中间');
	assert.equal(order(said.slice(0, 4), [open('h2', 'working'), open('h3', 'waiting')]), 'h1 h2:working t4', '上一句的回复还在路上：先照说的先后排');
	// 挑出来插话的 h3 和 h1 一起答了，h2 后答
	assert.equal(order(said.slice(0, 4), [open('h1', 'working'), open('h3', 'now'), open('h2', 'waiting')]), 'h1:working h3:now t4');
	assert.equal(order([human(1), human(2), human(3), team(4, 'h1', 'h3'), team(5, 'h2')]), 'h1 h3 t4 h2 t5');
	assert.equal(order([human(1), human(2), team(3, 'h1'), team(4, 'h2'), team(5, 'h2')]), 'h1 t3 h2 t4 t5', '一句答了两次，按第一次排');
	assert.equal(order([human(1), team(2), human(3), team(4)]), 'h1 t2 h3 t4', '以前的记录没有写答的是哪句：照说的先后');
	assert.equal(order([human(8), team(9, 'h1', 'h8'), human(10)], [open('h10', 'working')]), 'h8 t9 h10:working', '答的那句已经不在这一页里');
});

test('没轮到的列出来：先插话的在前；带着原文和附件；不是从界面来的话只有文字', () => {
	const file = { type: 'file', attachment: { name: '样子.png' } }, stream = [human(1), { ...human(2), body: '原文', attachments: [file], projectId: 'p' }];
	assert.deepEqual(conversation(stream, [open('h1', 'working', 1), open('h2', 'waiting', 7), { id: 8, ref: null, state: 'waiting', text: '导入的', at: 6 }]).queue, [
		{ id: 7, messageId: 'h2', body: '原文', attachments: [file], seq: 2, projectId: 'p', at: 5 }, { id: 8, messageId: null, body: '导入的', attachments: [], seq: null, projectId: null, at: 6 }]);
	assert.deepEqual(conversation(stream, []), { talking: false, stream, queue: [] });
	assert.equal(conversation(stream, [{ id: 1, ref: null, state: 'working', text: '项目目标', at: 1 }]).talking, true, '正在处理的那句不在对话里，也算手上有一句');
});

test('从界面走一遍：排队、插话、删除；轮到了就来不及；重开以后还是这个样子', { timeout: 60_000 }, async (t) => {
	const gates = [], seen = [], wait = () => new Promise((resolve) => { gates.push(resolve); }); t.after(() => { for (const open of gates) open(); });
	let notes;
	const d = await desk(t, { pmo: async (s) => { seen.push(s.brief); await wait(); if (seen.length === 1) { await s.call('read_memory', {}); await s.call('read_memory', {}); notes = s.notes; } return `答完第 ${seen.length} 次`; }, agent: async () => '', qa: async () => '' });
	const say = (body) => d.send('stream.post', { body }), talk = async () => { const now = await d.state(); return [now.stream.filter((row) => !row.refs?.length && !/^团队守则/.test(row.body)).map((row) => row.body + (row.turn ? `（${row.turn}）` : '')), now.queue.map((row) => row.body)]; };
	const pick = async (type, body) => { const row = (await d.state()).queue.find((one) => one.body === body); return call(d.host, 'POST', 'projects/prj_main/commands', { type, payload: { id: row.id } }); };
	await say('做个待办工具'); await d.until(() => gates.length === 1, '开始处理第一句'); for (const body of ['再加个导出', '写错了', '不要数据库', '最后一句']) await say(body);
	assert.deepEqual(await talk(), [['做个待办工具（working）'], ['再加个导出', '写错了', '不要数据库', '最后一句']]);

	assert.equal((await pick('message.withdraw', '写错了')).status, 200); assert.deepEqual((await talk())[1], ['再加个导出', '不要数据库', '最后一句']);
	assert.equal((await pick('message.send_now', '不要数据库')).status, 200); assert.deepEqual(await talk(), [['做个待办工具（working）', '不要数据库（now）'], ['再加个导出', '最后一句']]);
	gates[0](); await d.until(() => gates.length === 2, '轮到排在前面的');
	assert.deepEqual(await talk(), [['做个待办工具', '不要数据库', '答完第 1 次', '再加个导出（working）'], ['最后一句']]);
	assert.equal(notes.length, 1); assert.match(notes[0], /human, [\d :.-]+: 不要数据库/, '插话的那句，下一步就看到'); assert.doesNotMatch(notes[0], /再加个导出|最后一句/);
	const now = await d.state(), [first, second] = now.stream.filter((row) => ['做个待办工具', '不要数据库'].includes(row.body)); assert.deepEqual(now.stream.find((row) => row.body === '答完第 1 次').answers, [first.id, second.id], '回复写明答的是哪几句');

	const working = d.host.sessions.length, late = await call(d.host, 'POST', 'projects/prj_main/commands', { type: 'message.withdraw', payload: { id: now.queue[0].id - 100 } });
	assert.deepEqual([late.status, late.body.error.message], [409, '这条消息已经轮到了，正在处理。']); assert.equal((await call(d.host, 'POST', 'projects/prj_main/commands', { type: 'message.send_now', payload: { id: 999 } })).status, 409); assert.equal(d.host.sessions.length, working);
	gates[1](); await d.until(() => gates.length === 3, '轮到最后一句'); gates[2](); await d.until((row) => row.queue.length === 0 && !row.stream.some((one) => one.turn), '都答完了');
	assert.deepEqual(await talk(), [['做个待办工具', '不要数据库', '答完第 1 次', '再加个导出', '答完第 2 次', '最后一句', '答完第 3 次'], []]);
	assert.equal(seen.some((brief) => brief.includes('写错了')), false, '删掉的那句，谁都没看到');
	const before = await talk(); await d.reopen(); await d.until((row) => row.stream.length > 0, '重开'); assert.deepEqual(await talk(), before);
});
