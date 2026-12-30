import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle, setTimeout as delay } from 'node:timers/promises';
import { applyEvent, initialState } from '../lib/ledger/fold.js';
import { pairedReviewer } from '../lib/domain/policy.js';
import { createProgressTracker, deliveryBook } from '../lib/host/delivery-progress.js';
import { emptyReviewRecovery } from '../lib/host/coordination.js';
import { describeWake } from '../lib/host/waker.js';
import { createReviewPreparation } from '../lib/host/review-preparation.js';

const groups = [
	{ risk: '转义字符', checks: [['a\\,b', '单字段 a,b'], ['a,b', '两个字段']] },
	{ risk: '空字段', checks: [[',x', '首字段为空'], ['z,', '末字段为空']] },
];
const route = { provider: 'mock', model: 'mock-qa', reasoningEffort: 'low' };
const files = ['parse.js', 'parse.test.js'];
const taskId = 'task_1';

function project(id = 'prj_prepare') {
	const service = { state: initialState(), inTurn: () => false, delivery: deliveryBook() };
	const runtime = { id, service };
	const task = () => service.state.tasks[taskId];
	function append(type, payload, memberId) {
		const seq = service.state.lastSeq + 1;
		const event = { type, payload, seq, at: Date.now(), id: 'e' + seq, projectId: id,
			actor: memberId ? { kind: 'agent', memberId } : { kind: 'system' } };
		service.state = applyEvent(service.state, event);
		return event;
	}
	append('project/created', { ownerId: 'lead', name: '测试项目', workspacePath: '/mock/project' });
	for (const [memberId, duty, role] of [['lead','lead','主理人'], ['dev','executor','工程师'], ['qa','qa','验收']]) {
		append('project/member-added', { id: memberId, kind: 'agent', name: memberId, duty, role,
			status: 'running', sessionId: 's' + memberId });
	}
	append('task/created', { taskId, number: 1, ownerId: 'lead', assigneeId: 'dev', revision: 1,
		title: '修复 parse.js 的转义解析', resultDefinition: '只改 parse.js 和 parse.test.js，补回归，运行 node --test parse.test.js。',
		codeDelivery: true, deliveryBase: 'a'.repeat(40), deliveryDepth: 'checked', writeScopes: files,
		qaRequired: true, qaChecklist: ['独立复跑并核对转义和空字段'] });
	return { runtime, service, task, append,
		wake: (memberId = 'dev') => append('wake/delivered', { taskId, reason: 'task_assigned', memberId,
			planKey: 'task_assigned:' + taskId + ':' + memberId + ':' + id }),
		claim: () => append('task/claimed', { taskId, assigneeId: 'dev', revision: 2, claimHistory: ['dev'] }, 'dev'),
		submit: (reviewTargetId = 'qa') => append('task/submitted', { taskId, revision: 3, reviewTargetId,
			summary: '已修复', evidence: files.map(label => ({ kind: 'artifact', label })) }, 'dev'),
	};
}

// Hold the stream open until the test decides whether the engineer or QA finishes first.
function prepare(t, options = {}) {
	const gate = Promise.withResolvers();
	const calls = [], logs = [];
	const api = createReviewPreparation({
		selectionFor: qa => qa.id === 'qa' ? route : undefined,
		modelFor: (runtime, task, qa) => ({
			async *stream(request) {
				calls.push({ projectId: runtime.id, taskId: task.id, memberId: qa.id, request });
				const value = await gate.promise;
				if (value instanceof Error) throw value;
				const text = typeof value === 'string' ? value : JSON.stringify(value);
				yield { type: 'text-delta', text: text.slice(0, 10) };
				yield { type: 'text-delta', text: text.slice(10) };
				yield { type: 'finish', reason: { kind: 'stop' } };
			},
		}),
		diag: { append: row => logs.push(row) }, ...options,
	});
	t.after(() => { api.dispose(); gate.resolve(); });
	return { ...api, calls, logs, finish: async (value = { groups }) => { gate.resolve(value); await settle(); } };
}

test('已确认的同需求回归集替代推测性准备，不产生候选模型调用或冒充验收回执',async t=>{
	const api=prepare(t);
	const {runtime,service,wake,claim,submit,task}=project();
	service.reviewRuns={contract:(card,id)=>card===task() && id==='dev' && {fn:'parse',count:4}};
	api.observe(runtime,wake());
	api.observe(runtime,claim());
	await settle();
	assert.equal(api.calls.length,0);
	assert.equal(api.takeHint(runtime,task(),'dev'),undefined);
	submit();
	assert.equal(api.casesFor(runtime,task(),'qa'),undefined);
	assert.throws(()=>service.delivery.requireTest(task(),'sqa'),/node --test/);
});

test('投递和认领重叠只准备一次，工程师仅能取一次主题，原 QA 独享预案且仍需复跑', async t => {
	const api = prepare(t);
	const { runtime, service, task, wake, claim, submit } = project();
	service.state.members.dev.notes = ['private-developer-note'];
	service.state.stream.push({ kind: 'human_message', body: 'private-conversation' });
	service.state.pmoAdvice = { text: 'private-advice' };
	task().evidence = [{ kind: 'artifact', label: 'private-delivery' }];
	task().summary = 'private-summary';
	const assignment = wake();
	assert.equal(api.observe(runtime, assignment)?.then, undefined);
	api.observe(runtime, assignment);
	await settle();
	assert.equal(api.calls.length, 1);
	const { projectId, taskId: target, memberId, request } = api.calls[0];
	assert.deepEqual([projectId, target, memberId], [runtime.id, taskId, 'qa']);
	for (const [key, value] of Object.entries(route)) assert.equal(request[key], value);
	assert.ok(request.tools == null || (Array.isArray(request.tools) && request.tools.length === 0));
	assert.deepEqual(request.messages.map(m => m.role), ['system', 'user']);
	const { title, resultDefinition, qaChecklist, writeScopes } = task();
	assert.deepEqual(JSON.parse(request.messages[1].content[0].text), { title, resultDefinition, qaChecklist, writeScopes });
	assert.doesNotMatch(JSON.stringify(request), /private-/);
	const claimed = claim();
	api.observe(runtime, claimed);
	api.observe(runtime, claimed);
	assert.equal(api.takeHint(runtime, task(), 'dev'), undefined);
	await api.finish();
	api.observe(runtime, claimed);
	await settle();
	assert.equal(api.calls.length, 1);
	assert.equal(api.casesFor(runtime, task(), 'qa'), undefined);
	for (const id of ['qa', 'lead']) assert.equal(api.takeHint(runtime, task(), id), undefined);
	const hint = api.takeHint(runtime, task(), 'dev');
	for (const { risk } of groups) assert.ok(hint.includes(risk));
	assert.doesNotMatch(hint, /单字段|首字段|末字段/);
	assert.equal(api.takeHint(runtime, task(), 'dev'), undefined);
	api.observe(runtime, submit());
	for (const id of ['dev', 'lead', 'other']) assert.equal(api.casesFor(runtime, task(), id), undefined);
	assert.deepEqual(api.casesFor(runtime, task(), 'qa'), groups);
	assert.equal(pairedReviewer(service.state, task()).id, 'qa');
	assert.throws(() => service.delivery.requireTest(task(), 'sqa'), /本人.*node --test/);
	assert.equal(task().status, 'pending_acceptance');
	assert.doesNotMatch(JSON.stringify(api.logs), /单字段|首字段|末字段/);
});

test('首次绑定前已选模型可准备，正式投递仅给本版独立 QA，仍需逐项实测', async t => {
	const p = project();
	const qa = p.service.state.members.qa;
	qa.status = 'idle';
	delete qa.sessionId;
	p.append('member/config-updated', { memberId:'qa', config:route, routeChanged:true, configVersion:1 });
	assert.ok(p.service.state.members.qa.routeStale);
	const api = prepare(t);
	api.observe(p.runtime,p.wake());
	api.observe(p.runtime,p.claim());
	await api.finish();
	api.observe(p.runtime,p.submit());
	api.observe(p.runtime,p.append('member/session-bound',{memberId:'qa',sessionId:'sqa',requestedRoute:route}));
	const preparedCases = api.casesFor(p.runtime,p.task(),'qa');
	assert.deepEqual(preparedCases, groups);
	const review = {reason:'review_requested', memberId:'qa', taskId, prompt:'验收', revision:3};
	const text = describeWake(review,p.service.state,{preparedCases});
	assert.match(text,/QA 预备用例.*候选数据.*全部失败/);
	assert.match(text,/单独复跑指定测试/);
	assert.match(text,/首字段为空/);
	assert.doesNotMatch(describeWake({...review, memberId:'dev'},p.service.state,{preparedCases}),/首字段为空/);
	assert.doesNotMatch(describeWake(review,p.service.state),/首字段为空/);
});

test('嵌套解析首轮就覆盖重复、不同顺序及跨段边界，开发与 QA 分别取样', async t => {
	const p = project();
	const api = prepare(t);
	p.task().resultDefinition = '修复 Markdown 嵌套段落解析，保留跨行输入。';
	const assignment = p.wake();
	const dev = describeWake({...assignment.payload,prompt:'执行'},p.service.state);
	api.observe(p.runtime, assignment);
	api.observe(p.runtime, p.claim());
	await api.finish();
	api.observe(p.runtime, p.submit());
	const qa = describeWake({taskId,memberId:'qa',reason:'review_requested',prompt:'验收'},p.service.state,{
		preparedCases:api.casesFor(p.runtime,p.task(),'qa'),
	});
	for (const text of [dev,api.calls[0].request.messages[0].content[0].text,qa])
		assert.match(text,/AA、AB、BA、ABA.*省略前缀.*新块中断/);
	assert.match(qa,/首字段为空/);
	assert.doesNotMatch(dev,/首字段为空/);
	const next = project('prj_format');
	next.task().resultDefinition = '修复文件大小显示。';
	assert.doesNotMatch(describeWake({...next.wake().payload,prompt:'执行'},next.service.state),/ABA/);
});

test('换模型、换配置和临时取消都不重复计费，输出遵守 QA 的上限', async t => {
	for (const changed of ['route','config','pause']) {
		const p = project();
		let current = {...route, maxTokens:500};
		const api = prepare(t,{selectionFor:()=>current});
		api.observe(p.runtime,p.wake());
		await settle();
		assert.equal(api.calls[0].request.maxTokens,500);
		if (changed === 'route') current = {...current,model:'new'};
		if (changed === 'config') api.observe(p.runtime,p.append('member/config-updated',
			{memberId:'qa',config:route,configVersion:2}));
		if (changed === 'pause') {
			api.observe(p.runtime,p.append('project/run-state',{runState:'stopped'}));
			api.observe(p.runtime,p.append('project/run-state',{runState:'running'}));
		}
		api.observe(p.runtime,p.claim());
		await api.finish();
		assert.equal(api.calls.length,1);
		assert.equal(api.takeHint(p.runtime,p.task(),'dev'),undefined);
		api.observe(p.runtime,p.submit());
		assert.equal(api.casesFor(p.runtime,p.task(),'qa'),undefined);
	}
});

test('认领也可独立触发，交单不等待尚未完成的准备，迟到结果不能污染返工', async t => {
	const api = prepare(t);
	const { runtime, task, claim, submit, append } = project();
	api.observe(runtime, claim());
	await settle();
	assert.equal(api.calls.length, 1);
	api.observe(runtime, submit());
	assert.equal(api.calls[0].request.signal.aborted, true);
	assert.equal(api.casesFor(runtime, task(), 'qa'), undefined);
	assert.equal(api.takeHint(runtime, task(), 'dev'), undefined);
	api.observe(runtime, append('task/changes-requested', { taskId, revision: 4, reviewerId: 'qa', round: 1, note: '缺少边界' }, 'qa'));
	await api.finish();
	assert.equal(api.takeHint(runtime, task(), 'dev'), undefined);
	api.observe(runtime, append('task/submitted', { taskId, revision: 5, reviewTargetId: 'qa' }, 'dev'));
	assert.equal(api.casesFor(runtime, task(), 'qa'), undefined);
	assert.equal(api.calls.length, 1);
});

test('准备完成时仍未认领，需等认领才能取提示；换验收人和跨项目不可复用', async t => {
	const api = prepare(t);
	const p = project(), other = project('prj_other');
	api.observe(p.runtime, p.wake());
	await api.finish();
	assert.equal(api.takeHint(p.runtime, p.task(), 'dev'), undefined);
	api.observe(p.runtime, p.claim());
	other.claim();
	assert.equal(api.takeHint(other.runtime, other.task(), 'dev'), undefined);
	assert.match(api.takeHint(p.runtime, p.task(), 'dev'), /转义字符/);
	p.append('project/member-added', { id: 'qa2', kind: 'agent', duty: 'qa', status: 'idle' });
	api.observe(p.runtime, p.submit('qa2'));
	for (const id of ['qa', 'qa2']) assert.equal(api.casesFor(p.runtime, p.task(), id), undefined);
});

test('已完成的预案在任务取消后失效，不能凭旧卡继续读取', async t => {
	const api = prepare(t);
	const p = project();
	api.observe(p.runtime, p.claim());
	await api.finish();
	api.observe(p.runtime, p.submit());
	const submitted = p.task();
	assert.deepEqual(api.casesFor(p.runtime, submitted, 'qa'), groups);
	api.observe(p.runtime, p.append('task/cancelled', { taskId, revision: 4, reason: '取消' }));
	assert.equal(p.task().status, 'cancelled');
	assert.equal(api.casesFor(p.runtime, submitted, 'qa'), undefined);
	assert.equal(api.casesFor(p.runtime, p.task(), 'qa'), undefined);
});

test('手动关闭时不启动预案，运行中关停则取消请求，重新开启不采用迟到结果', async t => {
	let enabled = false;
	const api = prepare(t, { enabled: () => enabled });
	const p = project();
	api.observe(p.runtime, p.wake());
	await settle();
	assert.equal(api.calls.length, 0);
	enabled = true;
	api.observe(p.runtime, p.claim());
	await settle();
	assert.equal(api.calls.length, 1);
	enabled = false;
	api.observe(p.runtime, p.append('project/pmo-updated', { pmoAuto: false }));
	assert.equal(api.calls[0].request.signal.aborted, true);
	enabled = true;
	await api.finish();
	assert.equal(api.takeHint(p.runtime, p.task(), 'dev'), undefined);
	api.observe(p.runtime, p.submit());
	assert.equal(api.casesFor(p.runtime, p.task(), 'qa'), undefined);
});

test('非目标投递、非独立或忙碌 QA、其他活跃卡和不受限任务均不启动准备', async t => {
	const api = prepare(t);
	const skip = [
		p => { p.service.inTurn = id => id === 'sqa'; },
		p => { p.service.state.members.qa.status = 'failed'; },
		p => { p.service.state.members.qa.duty = 'lead'; },
		p => { p.task().claimHistory = ['qa']; },
		p => p.append('task/created', { taskId: 'other', number: 2, ownerId: 'lead' }),
		p => { p.service.state.projects[p.runtime.id].runState = 'stopped'; },
		p => { p.service.state.projects[p.runtime.id].status = 'archived'; },
		...[{ deliveryDepth: 'focused' }, { deliveryBase: undefined }, { writeScopes: [files[0]] },
			{ qaRequired: false }, { gitAttempt: { state: 'active' } }, { handoff: {} }, { irreversible: true }]
			.map(fields => p => Object.assign(p.task(), fields)),
	];
	for (const [i, alter] of skip.entries()) {
		const p = project('prj_skip_' + i);
		const event = p.claim();
		alter(p);
		api.observe(p.runtime, event);
	}
	const p = project();
	api.observe(p.runtime, p.wake('qa'));
	api.observe(p.runtime, p.append('wake/delivered', { memberId: 'dev', taskId, reason: 'startup_resume' }));
	await api.finish();
	assert.equal(api.calls.length, 0);
});

test('错误、畸形 JSON 和越界预案均不重试，不干预正式审核', async t => {
	for (const result of [new Error('mock failure'), 'not-json', { groups: [groups[0]] },
		{ groups: Array.from({ length: 7 }, (_, i) => groups[i % 2]) },
		{ groups: [groups[0], { ...groups[1], checks: Array(3).fill(groups[1].checks).flat() }] },
		{ groups: [groups[0], { ...groups[1], checks: [] }] },
		{ groups: [groups[0], { ...groups[1], checks: [['没有期望值'], ['只有一项']] }] },
		{ groups: groups.map(g => ({ ...g, checks: g.checks.slice(0, 1) })) }]) {
		const api = prepare(t);
		const p = project();
		const event = p.claim();
		api.observe(p.runtime, event);
		await api.finish(result);
		api.observe(p.runtime, event);
		await settle();
		assert.equal(api.calls.length, 1);
		assert.equal(api.takeHint(p.runtime, p.task(), 'dev'), undefined);
		api.observe(p.runtime, p.submit());
		assert.equal(api.casesFor(p.runtime, p.task(), 'qa'), undefined);
		assert.equal(pairedReviewer(p.service.state, p.task()).id, 'qa');
	}
});

test('超时或停机终止后台请求，不接受忽略取消信号的迟到输出', async t => {
	for (const stop of ['timeout', 'dispose', 'signal']) {
		const controller = new AbortController();
		const api = prepare(t, { timeoutMs: stop === 'timeout' ? 15 : 2000, signal: () => controller.signal });
		const p = project();
		api.observe(p.runtime, p.claim());
		await settle();
		const { signal } = api.calls[0].request;
		if (stop === 'timeout') await delay(45);
		else if (stop === 'signal') controller.abort();
		else api.dispose();
		assert.equal(signal.aborted, true);
		await api.finish();
		assert.equal(api.takeHint(p.runtime, p.task(), 'dev'), undefined);
		api.observe(p.runtime, p.submit());
		assert.equal(api.casesFor(p.runtime, p.task(), 'qa'), undefined);
	}
});

test('只有本版恢复消息收件人空答才在回合内补一次，私聊、已执行工具或暂停不触发', () => {
	const p = project();
	p.claim();
	p.submit();
	const wake = p.append('wake/delivered',{taskId,memberId:'qa',reason:'pmo_recover',nudgeRevision:3,messageId:'m'});
	p.runtime.ledger = {events:[wake]};
	const scope = {task:p.task(), memberId:'qa'};
	const tracker = createProgressTracker();
	const check = (turn, ids=['m'])=>tracker.reviewCorrection('sqa',turn,scope,
		(task,id)=>emptyReviewRecovery(p.runtime,task,id,new Set(ids)));
	tracker.observe('sqa',{type:'turn/start',data:{turn:1}});
	assert.equal(check(1,['private']),undefined);
	assert.equal(check(1,['m','private']),undefined);
	wake.payload.nudgeRevision = 1;
	assert.equal(check(1),undefined);
	wake.payload.nudgeRevision = 3;
	assert.match(check(1),/checkpoint.*diff.*独立复跑.*accept 或 requestChanges/);
	assert.equal(check(1),undefined);
	tracker.observe('sqa',{type:'turn/start',data:{turn:2}});
	tracker.observe('sqa',{type:'tool/call',data:{turn:2,name:'team',arguments:{action:'tasks'}}});
	assert.equal(check(2),undefined);
	tracker.observe('sqa',{type:'turn/start',data:{turn:3}});
	p.append('project/run-state',{runState:'stopped'});
	assert.equal(check(3),undefined);
});
