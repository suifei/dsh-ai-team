import test from 'node:test';
import assert from 'node:assert/strict';
import { watchHeap } from '../lib/runtime/heap-guard.js';
import { isErrorEvent } from '../lib/diaglog.js';

test('V8 堆按宿主上限判定，过滤尖峰，持续低水位才自动恢复', t => {
	let used = 0;
	const changes = [], rows = [];
	const unit = 2 * 1024 * 1024;
	const heap = watchHeap({ read: () => ({ used_heap_size: used * unit, heap_size_limit: 1000 * unit }),
		diag: {append: row => rows.push(row)}, onChange: active => changes.push(active) });
	t.after(()=>heap.dispose());
	function sample(...values) { for (used of values) heap.sample(); }
	const first = heap.signal;
	sample(750,740,849);
	assert.equal(heap.active,false);
	sample(750,930,710,700,700,701,690,700);
	assert.equal(heap.active,true);
	assert.equal(first.aborted,true);
	sample(700);
	assert.equal(heap.active,false);
	assert.equal(heap.signal.aborted,false);
	sample(850);
	assert.deepEqual(changes,[true,false,true]);
	assert.deepEqual(rows.map(row=>row.ev),['heap.pressure','heap.recovered','heap.pressure']);
	assert.ok(rows.every(row=>row.limit===1000 * unit && isErrorEvent(row.ev)));
});

test('#168 大堆长会话从 80% 回落到 65%，连续三次采样恢复派发', t => {
	t.mock.timers.enable({apis:['setInterval']});
	const limit = 4395630592;
	let ratio = 0.80;
	const changes = [];
	const heap = watchHeap({ read:()=>({used_heap_size:Math.round(limit*ratio),heap_size_limit:limit}),
		diag:{append(){}}, onChange:active=>changes.push(active) });
	t.after(()=>heap.dispose());
	t.mock.timers.tick(10_000);
	assert.deepEqual(heap.usage,{used:3354,limit:4192,percent:80,recovery:70});
	ratio = 0.65;
	t.mock.timers.tick(14_999);
	assert.equal(heap.checkBeforeStart(),false);
	t.mock.timers.tick(1);
	assert.equal(heap.checkBeforeStart(),true);
	assert.equal(heap.usage,null);
	assert.deepEqual(changes,[true,false]);
});

test('1100 MiB 堆提前暂停，派发检查不能替代定时采样或刷出恢复', t => {
	t.mock.timers.enable({apis:['setInterval']});
	const mib = 1024 * 1024;
	let used = 715;
	const changes = [];
	const heap = watchHeap({read:()=>({used_heap_size:used*mib,heap_size_limit:1100*mib}),
		diag:{append(){}},onChange: active => changes.push(active)});
	t.after(()=>heap.dispose());
	const first = heap.signal;
	t.mock.timers.tick(2_000);
	for (let i=0;i<100;i++) assert.equal(heap.checkBeforeStart(),true);
	t.mock.timers.tick(1_999);
	assert.equal(heap.active,false);
	t.mock.timers.tick(1);
	assert.equal(first.aborted,true);
	used = 605;
	t.mock.timers.tick(4_000);
	for (let i=0;i<100;i++) assert.equal(heap.checkBeforeStart(),false);
	used = 606;
	t.mock.timers.tick(2_000);
	used = 605;
	t.mock.timers.tick(5_999);
	assert.equal(heap.active,true);
	t.mock.timers.tick(1);
	const resumed = heap.signal;
	assert.equal(resumed.aborted,false);
	used = 791;
	assert.equal(heap.checkBeforeStart(),true);
	used = 792;
	assert.equal(heap.checkBeforeStart(),false);
	assert.equal(resumed.aborted,true);
	for (let i=0;i<100;i++) assert.equal(heap.checkBeforeStart(),false);
	assert.deepEqual(changes,[true,false,true]);
});

test('1.5 GiB 为小堆边界，更大堆保留原采样间隔和紧急线',t=>{
	t.mock.timers.enable({apis:['setInterval']});
	const boundary = 1536 * 1024 * 1024;
	const guard = limit => watchHeap({read:()=>({heap_size_limit:limit,used_heap_size:Math.ceil(limit*0.80)}),
		diag:{append(){}},onChange(){}});
	const small = guard(boundary);
	const normal = guard(boundary+1);
	t.after(()=>{small.dispose();normal.dispose();});
	assert.equal(small.checkBeforeStart(),false);
	assert.equal(normal.checkBeforeStart(),true);
	t.mock.timers.tick(9_999);
	assert.equal(normal.active,false);
	t.mock.timers.tick(1);
	assert.equal(normal.active,true);
});

test('仅紧急保护在 85% 立即暂停，持续三次不超过 70% 才恢复', t => {
	let used = 849;
	const changes = [];
	const heap = watchHeap({ strategy:'emergency', read:()=>({used_heap_size:used, heap_size_limit:1000}),
		diag:{append(){}}, onChange:active=>changes.push(active) });
	t.after(()=>heap.dispose());
	for (let i=0; i<10; i++) heap.sample();
	assert.equal(heap.checkBeforeStart(),true);
	used = 850;
	assert.equal(heap.checkBeforeStart(),false);
	used = 700;
	heap.sample(); heap.sample();
	used = 701;
	heap.sample();
	used = 700;
	heap.sample();
	for (let i=0; i<100; i++) {
		heap.setStrategy('emergency');
		assert.equal(heap.checkBeforeStart(),false);
	}
	heap.sample();
	assert.equal(heap.active,true);
	heap.sample();
	assert.equal(heap.active,false);
	assert.deepEqual(changes,[true,false]);
});

test('热切换只释放内存门禁，重判当前堆，不沿用旧计数或重复发出暂停/恢复', t => {
	let used = 800;
	const changes = [];
	const heap = watchHeap({ strategy:'off', read:()=>({used_heap_size:used, heap_size_limit:1000}),
		diag:{append(){}},onChange:active=>changes.push(active) });
	t.after(()=>heap.dispose());
	assert.equal(heap.strategy,'off');
	const initial = heap.signal;
	heap.setStrategy('auto');
	assert.equal(initial.aborted,true);
	heap.setStrategy('emergency');
	assert.equal(heap.active,false);
	const resumed = heap.signal;
	assert.equal(resumed.aborted,false);
	used = 900;
	heap.sample();
	assert.equal(resumed.aborted,true);
	heap.setStrategy('auto');
	heap.setStrategy('emergency');
	assert.equal(heap.active,true);
	heap.setStrategy('off');
	const disabled = heap.signal;
	used = 990;
	for (let i=0; i<5; i++) {
		heap.sample();
		assert.equal(heap.checkBeforeStart(),true);
		assert.equal(disabled.aborted,false);
	}
	heap.setStrategy('emergency');
	assert.equal(heap.active,true);
	assert.equal(disabled.aborted,true);
	heap.setStrategy('off');
	used = 660;
	heap.setStrategy('invalid');
	assert.equal(heap.strategy,'auto');
	assert.equal(heap.active,false);
	heap.setStrategy('emergency');
	heap.setStrategy('auto');
	assert.equal(heap.active,false);
	heap.sample();
	assert.equal(heap.active,true);
	assert.deepEqual(changes,[true,false,true,false,true,false,true]);
});
