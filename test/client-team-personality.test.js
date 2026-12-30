import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source = readFileSync(new URL('../client.js', import.meta.url), 'utf8');
const block = tag => source.slice(source.indexOf('// <' + tag + '>'), source.indexOf('// </' + tag + '>'));
function component(name) {
	const start = source.indexOf('function ' + name + '(');
	return source.slice(start, source.indexOf('\n\t\t}', start) + 4);
}
const talents = [
	{ id: 'author', name: '青岚', role: '执行', personality: '先读后改' },
	{ id: 'review', name: '白砚', role: '验收', personality: '独立复核' },
];
const preset = {
	id: 'drafts', source: 'user', name: '稿件组', lead: 'mem_review', members: [
		{ id: 'mem_one', talent: 'author', name: '撰稿', nameOverride: '撰稿', personality: '先列提纲', personalityOverride: '先列提纲' },
		{ id: 'mem_review', talent: 'review', name: '白砚', nameOverride: '', personality: '独立复核', personalityOverride: '' },
	],
};
const t = key => key;
const flatten = node => node && typeof node === 'object' ? [node, ...node.children.flatMap(flatten)] : [];
const change = (field, value) => field.props.onChange({ target: { value } });

// Exercise the browser component's actual callbacks, including the JSON sent on save.
function composer(team) {
	const state = [], requests = [];
	let slot;
	const React = { useState(initial) {
		const index = slot++;
		if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
		return [state[index], next => { state[index] = typeof next === 'function' ? next(state[index]) : next; }];
	} };
	const names = ['TeamComposer', 'editPresetButton', 'TeamPreview'];
	const api = vm.runInNewContext([block('form-controls'), block('member-copy'), ...names.map(component), '({' + names + '})'].join('\n'), {
		React, h: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
		tf: (t, key, values) => key + '-' + Object.values(values).join(), withIco: (_, text) => text,
		ModalBack: 'modal', Avatar: 'avatar', TalentInfo: 'talent', Ico: 'icon', avatarSeed: x => x,
		fetch: async (path, init) => {
			requests.push({ path, method: init.method, body: JSON.parse(init.body) });
			return { ok: true, json: async () => ({ team: { id: 'saved' } }) };
		},
	});
	function render(list = talents) {
		slot = 0;
		return flatten(api.TeamComposer({ team, t, talents: list, onSaved() {} }));
	}
	return {
		...api, requests, render,
		button: key => render().find(node => node.type === 'button' && node.children.includes(key)),
		fields: () => render().filter(node => node.type === 'textarea'),
	};
}

test('新组队按成员预填人才个性，重复招聘、选择另一岗位和换负责人不串提示词', async () => {
	const ui = composer();
	change(ui.render().find(n => n.props['data-modal-autofocus']), '写作组');
	ui.button('teamAdd').props.onClick();
	ui.button('teamAdd').props.onClick();
	assert.deepEqual(ui.fields().map(n => n.props.value), ['先读后改', '先读后改']);
	change(ui.fields()[0], ' 先提问\n再动笔 ');
	ui.render().find(n => n.props.key === 'review').props.onClick();
	ui.button('teamAdd').props.onClick();
	ui.render().filter(n => n.props.type === 'radio')[2].props.onChange();
	assert.deepEqual(ui.fields().map(n => n.props.value), [' 先提问\n再动笔 ', '先读后改', '独立复核']);
	await ui.button('teamSave').props.onClick();
	assert.deepEqual(ui.requests, [{ path: '/ai-team/api/teams', method: 'POST', body: {
		name: '写作组', description: '', lead: 2, members: [
			{ talent: 'author', personality: '先提问\n再动笔' }, { talent: 'author' }, { talent: 'review' },
		],
	} }]);
});

test('自建预设原位编辑，清空或恢复默认不固化人才默认值，原有成员身份保留', async () => {
	const ui = composer(preset);
	let selected;
	const edit = ui.editPresetButton(t, preset, team => { selected = team; });
	assert.deepEqual(edit.children, ['teamEdit']);
	edit.props.onClick();
	assert.equal(selected, preset);
	assert.deepEqual(ui.render(null).filter(n => n.type === 'textarea').map(n => n.props.value), ['先列提纲', '独立复核']);
	ui.button('teamStyleReset').props.onClick();
	assert.equal(ui.fields()[0].props.value, '先读后改');
	change(ui.fields()[0], '    ');
	change(ui.fields()[1], '核对引用');
	await ui.button('teamSave').props.onClick();
	assert.deepEqual(ui.requests[0].body, {
		id: 'drafts', overwrite: true, name: '稿件组', description: '', lead: 1,
		members: [{ id: 'mem_one', talent: 'author', name: '撰稿' }, { id: 'mem_review', talent: 'review', personality: '核对引用' }],
	});
	assert.equal(preset.members[0].personalityOverride, '先列提纲');
	const preview = flatten(ui.TeamPreview({ t, team: preset }));
	assert.ok(preview.some(n => n.type === 'summary' && n.children.includes('teamStyleCustom')));
	assert.ok(preview.some(n => n.children.includes('先列提纲')));
});

test('内置及在线团队只另存副本，旧版成员无覆盖字段时仍能编辑，移除前一位不影响后续成员', async () => {
	const base = { ...preset, source: 'bundled', members: [preset.members[0], { id: 'mem_review', talent: 'review' }] };
	const ui = composer(base);
	assert.deepEqual(ui.editPresetButton(t, base).children, ['teamCopy']);
	assert.deepEqual(ui.editPresetButton(t, { ...base, source: 'official' }).children, ['teamCopy']);
	assert.equal(ui.editPresetButton(t, { ...base, broken: true }), null);
	assert.equal(ui.fields()[1].props.value, '独立复核');
	change(ui.fields()[1], '复核两次');
	ui.render().find(n => n.props['aria-label'] === 'tcRemove').props.onClick();
	assert.deepEqual(ui.fields().map(n => n.props.value), ['复核两次']);
	await ui.button('teamSave').props.onClick();
	assert.deepEqual(ui.requests[0].body, {
		sourceTeam: 'drafts', name: 'teamCopyName-稿件组', description: '', lead: 0,
		members: [{ id: 'mem_review', talent: 'review', personality: '复核两次' }],
	});
});

test('超过 2000 字时保留输入并提示，修正后可以保存', async () => {
	const ui = composer(preset);
	const text = '甲'.repeat(2000);
	change(ui.fields()[0], text + '乙');
	assert.equal(ui.fields()[0].props.value, text + '乙');
	assert.ok(ui.render().some(n => n.props.role === 'alert' && n.children.includes('teamStyleLong')));
	assert.equal(ui.button('teamSave').props.disabled, true);
	await ui.button('teamSave').props.onClick();
	assert.equal(ui.requests.length, 0);
	change(ui.fields()[0], text);
	await ui.button('teamSave').props.onClick();
	assert.equal(ui.requests[0].body.members[0].personality, text);
});
