import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryQuality } from '../lib/host/delivery-quality.js';
import { sessionUsageReader } from '../lib/host/delivery-usage.js';

test('notice observation joins only later calls from the recipient session and respects period cutoffs', () => {
	const week = 7 * 86400_000;
	const now = week * 2;
	const row = (seq, at, payload) => ({ seq, at, type: 'wake/delivered', payload: { memberId: 'm', taskId: 'b', reason: 'thread_reply', ...payload } });
	const events = [
		{ seq: 1, type: 'member/session-bound', payload: { memberId: 'm', sessionId: 'old' } },
		row(2, week - 3, {}), row(3, week - 2, {}),
		{ seq: 4, type: 'member/session-bound', payload: { memberId: 'm', sessionId: 'new' } },
		row(5, now - 10, {notice: {at: now - 15, inTurn:true, lastTaskId:'a', assignedTaskId:'a', dependenciesDone:true, sessionId:'new'}}),
		row(6, now, {reason:'pmo_dispatch',notice: {at:now, sessionId:'absent', unblockedBy:'a'}}),
	];
	const actionsBySession = new Map([['new', [
		{taskId:'b', action:'thread', at:now - 15}, {taskId:'b', action:'claim', at:now - 4},
	]], ['old',[{taskId:'b',action:'reply',at:week + 5}]]]);
	const quality = deliveryQuality({a:{number:12},b:{number:20}}, events, {turns:[],actionsBySession}, now);
	assert.equal(quality.week.notices.crossCard, 1);
	assert.equal(quality.week.notices.knownFocus, 1);
	assert.equal(quality.week.notices.missingSession, 1);
	assert.equal(quality.week.notices.recent[0].unblockedBy, 'a');
	assert.equal(quality.week.notices.recent[1].lastTaskNumber, 12);
	assert.deepEqual(quality.week.notices.recent[1].firstAction,{action:'claim',at:now-4});
	assert.equal(quality.previous.notices.withAction,0);
	assert.equal(quality.lifetime.notices.withAction,3);
	assert.equal(quality.lifetime.notices.recent[3].inTurn,null);
	assert.ok(!Object.hasOwn(quality.sessions, 'actionsBySession'));
});

test('notice tool history excludes inherited and display-only calls and keeps the current turn visible', () => {
	const r=sessionUsageReader();
	const call={type:'tool/call',time:14,data:{turn:1,name:'team',arguments:{action:'thread',taskId:'a'}}};
	r.observe({type:'turn/start',data:{turn:1}}); r.observe(call);
	r.observe({type:'session/end-seed',data:{inherited:true}});
	r.observe({type:'turn/start',data:{turn:1}});
	r.observe({...call,surfaceOp:{op:'replace'}}); r.observe(call);
	assert.deepEqual(r.taskActions,[{taskId:'a',action:'thread',at:14}]);
});
