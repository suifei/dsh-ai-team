/** 工具的参数怎么收。模型会写错，宿主不一定检查：意思清楚的换过来，不清楚的一次说全退回去，没有一样是悄悄丢掉的。 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { boolean, choice, integer, list, params, refusal, take, text } from '../lib/args.js';
import { ISSUE_EDITABLE, LEAF_EDITABLE } from '../lib/hub.js';
import { leaf, project } from './kit.js';

const got = (schema, value) => { const faults = [], out = take(params({ it: schema }), { it: value }, faults); return faults.length > 0 ? faults.join('; ') : out.it; };

test('写法不同、意思清楚的换过来；猜不出的不猜', () => {
	const table = [
		[text(''), 'T1', 'T1'], [text(''), 12, '12'], [text(''), true, 'true'], [text(''), ' 两边的空格照旧 ', ' 两边的空格照旧 '],
		[text(''), { id: 'G1' }, 'it must be text'], [text(''), ['T1'], 'it must be text'],
		[integer(''), 3, 3], [integer(''), -2, -2], [integer(''), '3', 3], [integer(''), ' -2 ', -2], [integer(''), '#3', 3], [integer(''), 'agreement 3', 3], [integer(''), '共识 3', 3], [integer(''), 'chat 37', 37],
		[integer(''), 1.5, 'it must be a whole number'], [integer(''), '1.5', 'it must be a whole number'], [integer(''), '.5', 'it must be a whole number'], [integer(''), '3 或 4', 'it must be a whole number'], [integer(''), '第三条', 'it must be a whole number'], [integer(''), true, 'it must be a whole number'], [integer(''), [3], 'it must be a whole number'],
		[boolean(''), true, true], [boolean(''), false, false], [boolean(''), 'true', true], [boolean(''), ' False ', false], [boolean(''), 'yes', 'it must be true or false'], [boolean(''), 0, 'it must be true or false'],
		[choice(['code', 'reply'], ''), 'code', 'code'], [choice(['code', 'reply'], ''), ' Reply ', 'reply'], [choice(['code', 'reply'], ''), 'codes', 'it must be one of code, reply'], [choice(['code', 'reply'], ''), ['code'], 'it must be one of code, reply'],
		[list(''), ['a', 'b'], ['a', 'b']], [list(''), 'a', ['a']], [list(''), '["a", "b"]', ['a', 'b']], [list(''), '[a, b', ['[a, b']], [list(''), 'null', ['null']], [list(''), '1.0', ['1.0']], [list(''), ['[1]'], ['[1]']], [list(''), [], []], [list(''), ['a', { id: 'b' }], 'it[1] must be text'],
		[list('', integer('')), ['#1', 2], [1, 2]], [list('', params({ id: text('') })), { id: 'T1' }, [{ id: 'T1' }]], [list('', params({ id: text('') })), '[{"id":"T1"}]', [{ id: 'T1' }]],
		[params({ id: text('') }), '{"id":"T1"}', { id: 'T1' }], [params({ id: text('') }), 'T1', 'it must be a set of fields'], [params({ id: text('') }), ['T1'], 'it must be a set of fields'],
	];
	for (const [schema, value, want] of table) assert.deepEqual(got(schema, value), want, `${schema.type} ${JSON.stringify(value)}`);
});

test('写给模型看的参数说明：标准写法，没列的字段不许有', () => {
	assert.deepEqual(params({ id: text('编号'), kind: choice(['a', 'b'], '哪种'), deps: list('依赖', integer('号')), on: boolean('开') }, ['id'], '一条任务'), { type: 'object', description: '一条任务', additionalProperties: false, required: ['id'], properties: {
		id: { type: 'string', description: '编号' }, kind: { type: 'string', enum: ['a', 'b'], description: '哪种' }, deps: { type: 'array', items: { type: 'integer', description: '号' }, description: '依赖' }, on: { type: 'boolean', description: '开' } } });
	assert.deepEqual(params({ a: text(''), b: list('') }), { type: 'object', additionalProperties: false, required: ['a', 'b'], properties: { a: { type: 'string', description: '' }, b: { type: 'array', items: { type: 'string' }, description: '' } } }, '不写哪些必填，就是全都必填；没有说明就不带这一项');
});

test('缺的、多的、放错层的一次全说出来；空着等于没填，只有文字能清空', () => {
	const task = params({ id: text(''), set: params({ title: text(''), prio: integer(''), kind: choice(['code'], ''), deps: list('') }, []) }), of = (value) => { const faults = []; const out = take(task, value, faults); return { out, faults }; };
	assert.deepEqual(of({ id: 'T1', set: { title: '', prio: '', kind: '', deps: null } }), { out: { id: 'T1', set: { title: '' } }, faults: [] });
	assert.deepEqual(of({ id: ' ', set: {} }).faults, ['id is missing']);
	assert.deepEqual(of({ id: 'T1' }).faults, ['set is missing']);
	assert.deepEqual(of({ id: 'T1', title: '新标题', set: { prio: '高' } }).faults, ['set.prio must be a whole number', 'there is no field title (put it into set)']);
	assert.deepEqual(of({ id: 'T1', set: { name: '新标题' } }).faults, ['there is no field set.name (the fields are title, prio, kind, deps)']);
	assert.deepEqual(of({ id: 'T1', set: {}, note: '', action: null }).faults, [], '多出来的一项是空的，没有丢掉什么');
	for (const value of ['T1', null, undefined, 3, [task]]) assert.deepEqual(of(value).faults, ['the whole call must be a set of fields']);
	const none = []; take(params({}), { all: true }, none); assert.deepEqual(none, ['there is no field all (the fields are none)']);
	assert.deepEqual(of(JSON.parse('{"id":"T1","set":{},"__proto__":{"x":1}}')).faults, ['there is no field __proto__ (the fields are id, set)'], '名字特殊的也一样');
	assert.match(refusal(['a is missing']), /^Not carried out: a is missing\. Correct this and submit the whole call again\. Inside a text, write double quotes/);
	assert.match(refusal(['a must be text', 'b must be text']), /^Not carried out: a must be text; b must be text\. Correct this and submit the whole call again\.$/);
});

test('真的工具：PMO 把要改的内容写错了层、漏了、写成别的样子，都有明确的回话，计划只在全对的时候才变', async (t) => {
	const said = {}, p = await project({ goals: [{ id: 'G1', text: '示例目标' }], leaves: [leaf('a'), leaf('b', null, { deps: ['a'] })], autostart: false, pmo: async (s) => {
		const names = (tool, ...path) => Object.keys(path.reduce((at, key) => (at.items ?? at).properties[key], s.tools.find((one) => one.name === tool).parameters).properties);
		said.fields = [names('save_wbs', 'change', 'set'), names('resume', 'changes', 'set'), names('resolve', 'set')];
		said.level = await s.call('save_wbs', { change: [{ id: 'b', title: '写错了层' }] });
		said.unknown = await s.call('save_wbs', { change: [{ id: 'b', set: { name: '没有这一项' } }], drop: ['a'] });
		said.before = p.hub.leaf('b').title;
		said.loose = await s.call('save_wbs', { change: '[{"id":"b","set":{"title":"改好了","prio":"5","deps":"a","setup":"false"}}]' });
		said.wrong = await s.call('resolve', { issue: '#9', action: 'Reopen', note: '再来' });
		return '好';
	} });
	t.after(p.close);
	p.engine.start(); p.engine.say('改一下计划'); await p.until(() => said.wrong);
	assert.deepEqual(said.fields.map((row) => row.toSorted()), [[...LEAF_EDITABLE].sort(), [...ISSUE_EDITABLE].sort(), [...ISSUE_EDITABLE].sort()], '工具里列的，就是接口允许改的');
	assert.match(said.level, /^Not carried out: change\[0\]\.set is missing; there is no field change\[0\]\.title \(put it into change\[0\]\.set\)\./);
	assert.match(said.unknown, /^Not carried out: there is no field change\[0\]\.set\.name \(the fields are title, detail, accept, checks, scope, goal, kind, deps, prio, setup\)\./);
	assert.equal(said.before, 'b'); assert.ok(p.hub.leaf('a'), '有一处不对，删除也不做');
	assert.match(said.loose, /^Saved\./); const row = p.hub.leaf('b'); assert.deepEqual([row.title, row.prio, row.deps, Boolean(row.setup)], ['改好了', 5, ['a'], false]);
	assert.match(said.wrong, /^Refused: There is no task #9/);
	assert.ok(p.logs.some((one) => one.ev === 'core.tool.args' && one.tool === 'save_wbs')); assert.ok(p.logs.some((one) => one.ev === 'core.tool.refused' && one.tool === 'resolve'));
});
