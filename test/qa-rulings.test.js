import test from 'node:test';
import assert from 'node:assert/strict';
import { applyConfirmed, confirmedRows, rulingAnswer, rulingRequest } from '../lib/host/qa-rulings.js';

const key='same-contract', stamp={digest:'journal-v1'};
const confirm='确认登记预期并复用', defer='暂不确认';
const change=value=>'更正并复用 '+JSON.stringify(value);
const answer=(index,value)=>({id:'case'+index,value});
const invalid={code:'E_INVALID_STATE'};

function fixture(indices=[2,3,4],id='one') {
	const task={id,revision:4,qaSuite:{count:1}};
	const record={target:{fn:'probe'},suites:[
		{fn:'probe',args:[],cases:[['private',0],['sealed',1]]},
		{fn:'probe',args:[['a','b']],cases:[['x',['a'],{leading:true}],['x',[],{leading:false}]]},
	]};
	const proposal=rulingRequest(record,indices,stamp,task,key);
	const item={memberId:'owner',state:'resolved',ref:{humanOnly:true,taskId:id,...proposal}};
	const reply=(...answers)=>rulingAnswer(record,task,stamp,key,item,answers);
	return {task,record,item,reply};
}

test('争议申请只展示指定的全局编号，实参保留固定参数和逐行尾参，封存项不可更正',()=>{
	const {item:{ref},reply}=fixture([4,2,3]);
	assert.deepEqual(ref.qaRuling,{revision:4,key,digest:stamp.digest,indices:[2,3,4],editable:['case3','case4']});
	assert.deepEqual(ref.questions.map(q=>q.id),['case2','case3','case4']);
	assert.ok(ref.questions.every(q=>!q.text.includes('private')));
	assert.match(ref.questions[0].text,/已封存/);
	assert.ok(ref.questions[1].text.includes(JSON.stringify(['x',['a','b'],{leading:true}])));
	assert.deepEqual(ref.questions[1].options,[confirm,defer]);
	assert.deepEqual(reply(answer(4,defer),answer(2,confirm),answer(3,change(['b']))),{
		key,taskId:'one',rows:[{index:2,argv:['sealed'],expected:1},
			{index:3,argv:['x',['a','b'],{leading:true}],expected:['b']}],
	});
	assert.throws(()=>reply(answer(2,change(0)),answer(3,defer),answer(4,defer)),invalid);
});

test('申请限量，按完整数据的 UTF-8 大小分页，单条过长或编号失效则拒绝',()=>{
	const {record,task}=fixture();
	const indices=Array.from({length:15},(_,i)=>i+1);
	const request=()=>rulingRequest(record,indices,stamp,task,key);
	record.suites=[{fn:'probe',args:[],cases:indices.map(i=>[i,0])}];
	assert.deepEqual(request().qaRuling.indices,indices.slice(0,12));
	record.suites[0].cases=indices.map(i=>['测'.repeat(950)+i,0]);
	const {questions,qaRuling}=request();
	assert.deepEqual(qaRuling.indices,[1,2,3,4,5]);
	assert.equal(questions.length,5);
	assert.ok(questions.at(-1).text.includes('测'.repeat(950)+'5'));
	record.suites[0].cases[0][0]='x'.repeat(2401);
	assert.throws(request,invalid);
	for (const blocked of [[],[0],[16],[2,16]]) assert.throws(()=>rulingRequest(record,blocked,stamp,task,key),invalid);
});

test('拒绝、漏答、重复答复、任意文字和无法持久化的 JSON 都不能产生确认记录',()=>{
	const {reply}=fixture([3]);
	assert.deepEqual(reply(answer(3,defer)).rows,[]);
	assert.deepEqual(reply(answer(3,change(null))).rows[0].expected,null);
	assert.throws(()=>reply(),invalid);
	assert.throws(()=>reply(answer(3,'按实际输出通过')),invalid);
	assert.throws(()=>reply(answer(3,{value:confirm})),invalid);
	assert.throws(()=>fixture([3,4]).reply(answer(3,confirm),answer(3,confirm)),invalid);
	for (const body of ['[','1e999','-0','{"x":[1e999]}','[-0]',JSON.stringify('x'.repeat(16384))])
		assert.throws(()=>reply(answer(3,'更正并复用 '+body)),{code:'E_INVALID_ARGUMENT'});
});

test('作答时从原始记录重建申请，拒绝改动过的题面、实参、预期、需求和版本',()=>{
	for (const alter of [
		({task})=>task.revision++,
		({task})=>task.qaSuite.count++,
		({item})=>item.ref.questions[0].text+='修改',
		({item})=>item.ref.qaRuling.digest='other',
		({item})=>item.ref.qaRuling.key='other',
		({record})=>record.suites[1].args[0].reverse(),
		({record})=>record.suites[1].cases[0][1]=['b'],
	]) {
		const f=fixture([3]);
		alter(f);
		assert.throws(()=>f.reply(answer(3,confirm)),invalid);
	}
});

function ledger() {
	const events=[], inbox={};
	const runtime={id:'p',service:{state:{inbox},ledger:{events}}};
	function recordAnswer(id,value=confirm) {
		const {item,reply}=fixture([3],id);
		const itemId='answer'+events.length;
		inbox[itemId]=item;
		const event={type:'inbox/acked',projectId:'p',actor:{kind:'human',memberId:'owner'},
			payload:{itemId,state:'resolved',qaRulings:reply(answer(3,value))}};
		events.push(event);
		return {event,item};
	}
	const read=(taskId='next',own=false)=>confirmedRows(runtime,key,taskId,own);
	return {runtime,events,recordAnswer,read};
}

test('只允许原收件人显式裁决，自动答复、未决、普通收件箱和跨项目事件均被隔离',()=>{
	for (const alter of [
		({event})=>event.actor.kind='agent',
		({event})=>event.actor.memberId='other',
		({event})=>event.projectId='other',
		({event})=>event.type='inbox/created',
		({event})=>event.payload.state='pending',
		({event})=>event.payload.decision={auto:true},
		({event})=>delete event.payload.qaRulings,
		({item})=>item.decision={auto:true},
		({item})=>item.state='pending',
		({item})=>item.ref.humanOnly=false,
		({item})=>item.ref.taskId='other',
		({item})=>delete item.ref.qaRuling,
	]) {
		const {recordAnswer,read}=ledger();
		const entry=recordAnswer('one');
		assert.equal(read().size,1);
		alter(entry);
		assert.equal(read().size,0);
	}
});

test('本卡修正与跨卡复用分开读取，限定同一需求、同一工作区时期和完整参数',()=>{
	const {runtime,recordAnswer,events,read}=ledger();
	recordAnswer('one',change(['b']));
	recordAnswer('two',defer);
	assert.equal(read('one').size,0);
	assert.equal(read('two',true).size,0);
	assert.equal(confirmedRows(runtime,'other','next',false).size,0);
	events.push({projectId:'elsewhere',type:'project/workspace-changed'});
	const facts=read('two');
	assert.deepEqual(facts,read('one',true));
	assert.deepEqual(facts.get(JSON.stringify(['x',['a','b'],{leading:true}])).expected,['b']);
	assert.equal(facts.has(JSON.stringify(['x',['a','b'],{leading:false}])),false);
	events.push({projectId:'p',type:'project/workspace-changed'});
	assert.equal(read().size,0);
	assert.equal(read('one',true).size,0);
	recordAnswer('three');
	assert.equal(read().size,1);
});

test('相同裁决去重，同实参出现不同结论时中止复用，不以最新一次覆盖',()=>{
	const {recordAnswer,read}=ledger();
	recordAnswer('one');
	recordAnswer('two',change(['a']));
	assert.equal(read().size,1);
	recordAnswer('three',change([]));
	assert.throws(()=>read(),invalid);
});

test('只改本卡未封存的原始用例，不改历史、相邻用例或裁决证据',()=>{
	const {recordAnswer,read}=ledger();
	recordAnswer('one',change(['b']));
	const facts=read('one',true);
	const {record}=fixture();
	const expected=structuredClone(record);
	expected.suites[1].cases[0][1]=['b'];
	assert.deepEqual(applyConfirmed(record,facts,1),new Set([3]));
	assert.deepEqual(record,expected);
	assert.deepEqual(applyConfirmed(record,facts,2),new Set([3]));
	record.suites[1].cases[0][1].push('c');
	assert.deepEqual([...facts.values()][0].expected,['b']);
	for (const alter of [
		r=>r.inherited=2,
		r=>r.suites[1].cases.reverse(),
		r=>r.suites[1].cases.shift(),
		r=>r.suites[1].args[0].reverse(),
	]) {
		const r=fixture().record;
		alter(r);
		assert.throws(()=>applyConfirmed(r,facts,1),invalid);
	}
	const r=fixture().record;
	assert.throws(()=>applyConfirmed(r,facts,2),invalid);
	assert.deepEqual(r,fixture().record);
});
