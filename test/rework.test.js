import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLedger } from '../lib/ledger/writer.js';
import { TeamService } from '../lib/host/service.js';
import { ERRORS } from '../lib/domain/errors.js';
import { planWakes, describeWake } from '../lib/host/waker.js';
import { waitingForHumanAction } from '../lib/host/pmo.js';
import { consecutiveReturns } from '../lib/host/rework.js';

const checklist = '核对边界';
const checks = [{ item: checklist, passed:true }];
const finding = '空输入应当返回 0，实际返回 1';

async function setup(t, reviewers = ['qa1', 'qa2']) {
	const projectId = 'prj_rework';
	const dir = await mkdtemp(join(tmpdir(), 'ai-team-rework-'));
	let service;
	const restart = () => {
		service?.ledger.close();
		service = new TeamService({ ledger:openLedger({ dir, projectId, fsync:false }) });
	};
	restart();
	t.after(async () => { service.ledger.close(); await rm(dir, { recursive:true, force:true }); });
	const send = (type, payload, memberId = 'h') => service.dispatch({
		type, projectId, payload, actor:{ kind:memberId === 'h' ? 'human' : 'agent', memberId },
	});
	for (const id of ['h', 'lead', 'dev', ...reviewers]) {
		await send('member.add', { id, name:id, kind:id === 'h' ? 'human' : 'agent',
			...(reviewers.includes(id) ? { duty:'qa' } : {}) });
		if (id !== 'h') await send('member.bind', { memberId:id, sessionId:'s-' + id });
	}
	await send('project.create', { name:'重复复验', ownerId:'lead', workspacePath:dir });
	const { task:{ id } } = await send('task.create', {
		title:'核对输出', resultDefinition:'提供结果', assigneeId:'dev', qaRequired:true, qaChecklist:[checklist],
	});
	const task = () => service.state.tasks[id];
	const act = (type, memberId, extra) => send('task.' + type, {
		taskId:id, expectedRevision:task().revision, ...extra,
	}, memberId);
	await act('claim', 'dev');
	const submit = (extra = {}) => act('submit', 'dev', {
		summary:'第 ' + task().revision + ' 版', evidence:['复现记录 ' + task().revision], ...extra,
	});
	const reject = (note = finding, memberId = task().reviewTargetId) => act('request_changes', memberId, { note });
	return {
		restart, task, act, send, submit, reject, get service() { return service; },
		async cycle(note) { await submit(); return reject(note); },
	};
}

test('连续相同退回换独立 QA，三次后仅本轮人工答复解除等待，保留验收门禁', async t => {
	const f = await setup(t);
	for (let i = 1; i <= 3; i++) {
		const result = await f.submit();
		assert.equal(result.task.reviewTargetId, i === 3 ? 'qa2' : 'qa1');
		if (i === 3) await assert.rejects(f.reject(finding, 'qa1'), { code:ERRORS.NOT_ELIGIBLE });
		const { event } = await f.reject(`[2026-12-29T09:0${i}:01Z] ${finding}`);
		const [wake] = planWakes(f.service.state, { event });
		if (i < 3) {
			assert.equal(wake.reason, 'changes_requested');
			assert.equal(wake.repeatedReturns, i === 1 ? undefined : i);
		}
		if (i === 2) assert.match(describeWake(wake, f.service.state), /换一种验证方法/);
		if (i === 3) {
			assert.equal(wake, undefined);
			assert.equal(waitingForHumanAction(f.service.state, f.task()), true);
		}
		f.restart();
	}
	const revision = f.task().revision;
	await assert.rejects(f.submit({ expectedRevision:revision - 1 }));
	await assert.rejects(f.act('submit', 'qa2', { summary:'未经授权', evidence:['记录'] }));
	assert.equal(Object.keys(f.service.state.inbox).length, 1);
	const blocked = await f.submit({ summary:'改写交单摘要' });
	assert.equal(blocked.escalated, true);
	assert.equal(blocked.item.ref.humanOnly, true);
	assert.equal(f.task().status, 'in_progress');
	assert.equal(f.task().revision, revision);
	assert.equal(waitingForHumanAction(f.service.state, f.task()), true);
	const itemId = blocked.item.id;
	assert.deepEqual(await f.service.autoAnswerDecisions(), []);
	await f.send('inbox.ack', { itemId, disposition:'read' });
	f.restart();
	assert.equal((await f.submit()).item.id, itemId);
	assert.equal(Object.keys(f.service.state.inbox).length, 1);
	await f.send('decision.answer', { itemId, answers:[{ id:'q1', value:'核对上游数据，再补空输入测试' }] });
	f.restart();
	assert.equal(waitingForHumanAction(f.service.state, f.task()), false);
	await f.submit();
	assert.equal(f.task().status, 'pending_acceptance');
	await assert.rejects(f.act('accept', 'dev', { checks }));
	await assert.rejects(f.act('accept', f.task().reviewTargetId, { checks:[] }));
	assert.equal((await f.reject(finding)).event.payload.repeatedReturns, undefined);
	await f.submit();
	await f.act('accept', f.task().reviewTargetId, { checks });
	assert.equal(f.task().status, 'done');
});

test('有效新缺陷、人工退回和重开均重新计数，单一独立 QA 仍可复验', async t => {
	const f = await setup(t, ['qa1']);
	await f.cycle();
	assert.equal((await f.cycle()).event.payload.repeatedReturns, 2);
	assert.equal((await f.cycle('空输入应当返回 0，实际返回 2')).event.payload.repeatedReturns, undefined);
	await f.submit();
	await f.reject(finding, 'h');
	assert.equal((await f.cycle()).event.payload.repeatedReturns, undefined);
	await f.cycle();
	await f.submit();
	await f.act('reopen', 'h', { reason:'用户已补充条件' });
	assert.equal((await f.cycle()).event.payload.repeatedReturns, undefined);
	assert.deepEqual(f.service.state.inbox, {});
});

test('复现回执忽略变化的运行编号，保留期望值和实际值', () => {
	const task = { id:'task', reviewRound:1 };
	const events = [{ type:'task/changes-requested', actor:{ kind:'agent' }, payload:{
		taskId:'task', round:1, note:'QA r3 #4 · 退出码 1 · 期望 2 · 观察 limit=1\n缺少边界处理',
	} }];
	const note = 'QA r5 #17 · 退出码 1 · 期望 2 · 观察 limit=1\n缺少边界处理';
	assert.equal(consecutiveReturns(events, task, note), 2);
	assert.equal(consecutiveReturns(events, task, note.replace('limit=1', '[09:10:11] limit=1')), 2);
	assert.equal(consecutiveReturns(events, task, note.replace('limit=1', 'limit=0')), 1);
});

test('候补 QA 忙碌时沿用原验收人。并发升级只挂一项，旧答复不会放行下一轮', async t => {
	const f = await setup(t);
	f.service.inTurn = session => session === 's-qa2';
	let prior;
	for (let cycle = 0; cycle < 2; cycle++) {
		for (let i = 0; i < 3; i++) {
			assert.equal((await f.submit()).task.reviewTargetId, 'qa1');
			await f.reject();
		}
		const [a, b] = await Promise.all([f.submit(), f.submit()]);
		assert.equal(a.item.id, b.item.id);
		assert.notEqual(a.item.id, prior);
		assert.equal(Object.keys(f.service.state.inbox).length, cycle + 1);
		prior = a.item.id;
		await f.send('decision.answer', { itemId:prior, answers:[{ id:'q1', value:'按补充说明核对' }] });
	}
});
