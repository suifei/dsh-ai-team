import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { deliveryQuality } from '../lib/host/delivery-quality.js';

test('协作预算按卡累计，保留未计量步骤，跨卡用量仅计入项目', () => {
	const now = 20 * 86400_000;
	const tasks = {
		first: { id: 'first', number: 1, status: 'done', createdAt: 1000, acceptedAt: 5000, summary: 'private evidence' },
		open: { id: 'open', number: 2, status: 'in_progress', createdAt: now - 3000 },
		deleted: { id: 'deleted', number: 3, status: 'deleted', tombstone: true },
	};
	const events = [
		{ type: 'wake/delivered', at: 1500, payload: { taskId: 'first', memberId: 'author' } },
		{ type: 'wake/delivered', at: 2500, payload: { taskId: 'first', memberId: 'author', reason: 'pmo_recover' } },
		{ type: 'task/submitted', at: 4000, payload: { taskId: 'first', summary: 'private evidence' } },
		{ type: 'wake/delivered', at: 4500, payload: { taskId: 'first', memberId: 'reviewer' } },
		{ type: 'task/accepted', at: 5000, payload: { taskId: 'first' } },
	];
	const step = { at: 2000, input: 3, output: 2, cached: 11, total: 16 };
	const turns = [
		{ at: 3000, taskId: 'first', taskRefCount: 1, steps: [step] },
		{ at: 6100, taskId: 'first', taskRefCount: 1, steps: [{ at: 6000, input: 1, output: 3, cached: 2 }] },
		{ at: now, taskId: 'open', taskRefCount: 1, steps: [{ at: now - 100, input: null, output: null, total: null }] },
		{ at: now, taskId: null, taskIds: ['first', 'open'], taskRefCount: 2, steps: [{ ...step, at: now - 10 }] },
	];
	const { week, previous, lifetime } = deliveryQuality(tasks, events, { turns }, now);
	assert.equal(week.coordination, undefined);
	assert.equal(previous.coordination, undefined);
	assert.equal(week.accepted, 0);
	assert.deepEqual(lifetime.coordination.map(row => row.id), ['open', 'first']);
	const [open, first] = lifetime.coordination;
	assert.equal(first.tokens, 22);
	assert.equal(first.elapsedMs, 4000);
	assert.equal(first.status, 'done');
	assert.equal(first.submissions, 1);
	assert.equal(first.handoffs, 1);
	assert.equal(first.recoveries, 1);
	assert.equal(open.tokens, null);
	assert.equal(open.missingSteps, 1);
	assert.equal(open.elapsedMs, 3000);
	assert.equal(lifetime.usage.reasons.multipleTasks.total, 16);
	assert.equal(lifetime.usage.project.total, 38);
	assert.doesNotMatch(JSON.stringify(lifetime.coordination), /private evidence|author|reviewer/);
});

test('协作表可折叠、按编号打开任务，区分零用量、缺失和跨卡用量，兼容旧版统计', () => {
	const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
	const start = source.indexOf('function CoordinationReport(');
	const component = source.slice(start, source.indexOf('\n\t\t}', start) + 4);
	const render = vm.runInNewContext(component + '\nCoordinationReport', {
		React: { useState: initial => [initial, () => {}] },
		h: (type, props, ...children) => ({ type, props, children: children.flat().filter(value => value != null) }),
		taskNo: row => row.number, statusMeta: () => ({ label: 'stInProgress' }),
		tf: (t, key, values) => t(key) + '-' + values.n,
	});
	const props = {
		t: key => key, taskLink: (id, label) => ({ type: 'link', id, label }),
		numeric: value => value == null ? '—' : String(value), minutes: ms => ms / 60000 + ' min',
	};
	assert.equal(render(props), null);
	assert.equal(render({ ...props, lifetime: { coordination: [] } }), null);
	const rows = [
		{ id: 'x', number: 7, status: 'done', elapsedMs: 90000, tokens: 0, handoffs: 2, submissions: 3, recoveries: 1 },
		{ id: 'y', number: 6, status: 'in_progress', elapsedMs: 8500, tokens: null, missingSteps: 2 },
	];
	const panel = render({ ...props, lifetime: { coordination: rows, usage: { reasons: { multipleTasks: { total: 41 } } } } });
	assert.equal(panel.type, 'details');
	const [summary, caption, scroll] = panel.children;
	assert.equal(summary.children[0], 'coordinationTitle-2');
	assert.match(caption.children.join(''), /coordinationShared-41/);
	const [first, second] = scroll.children[0].children[1].children;
	assert.deepEqual(first.children[0].children[0], { type: 'link', id: 'x', label: '#7' });
	assert.deepEqual(first.children.slice(1).map(cell => cell.children[0]), ['replayAccepted', '1.5 min', '0', '2', '3', '1']);
	assert.equal(second.children[2].children[0], 'coordinationSeconds-8.5');
	assert.equal(second.children[3].children[0], '—');
	assert.equal(second.children[3].children[1].children[0], 'qualityPartial-2');
});
