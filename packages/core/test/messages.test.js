/** 程序说的每一句话：每种语言都有，说的是同一件事，参数一个不漏。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MESSAGES, msg, Problem, reasonOf, render, spoken } from '../lib/messages.js';

const HERE = fileURLToPath(new URL('..', import.meta.url)), HAN = /\p{Script=Han}/u;
/** 记下一句话用到了哪些参数。每个参数都给一个认得出来的值。 */
function probe(say) {
	const used = new Set(), goal = (n) => ({ id: `<goal${n}>`, text: `<text${n}>` });
	const value = { files: ['<f1>', '<f2>'], branches: ['<b1>'], reasons: ['<r1>'], goals: [goal(1), goal(2)], changed: ['<c1>'], attempts: ['<a1>'], note: ['<n1>'], scope: ['<s1>'], rows: [{ id: '<id>', old: '<old>', now: '<now>', rule: '<rule>', where: '<where>', expect: '<expect>', verify: '<verify>' }], old: { id: '<oldid>', rule: '<oldrule>', toString: () => '<old>' }, by: 'agent', failing: true, gone: true };
	const text = say(new Proxy({}, { get: (_, key) => { used.add(key); return key in value ? value[key] : `<${String(key)}>`; } }));
	return { used: [...used].sort(), text, marks: [...new Set(text.match(/<\w+>/g) ?? [])].sort() };
}

test('每种语言的句子一样多、用的参数一样、写出来的内容一样全', () => {
	const { en } = MESSAGES, count = Object.keys(en).length;
	assert.ok(count > 70);
	for (const [language, table] of Object.entries(MESSAGES)) {
		assert.deepEqual(Object.keys(table).sort(), Object.keys(en).sort(), language);
		for (const [name, say] of Object.entries(table)) {
			const here = probe(say), there = probe(en[name]);
			assert.deepEqual(here.used, there.used, `${language}.${name} 用的参数`); assert.deepEqual(here.marks, there.marks, `${language}.${name} 写出来的内容`);
			assert.ok(here.text.trim().length > 0, `${language}.${name}`); if (language === 'en') assert.doesNotMatch(here.text, HAN, name);
		}
	}
});

test('每一句都有地方在用，用到的每一句都写了', () => {
	const source = globSync(['lib/**/*.js'], { cwd: HERE }).filter((file) => !file.endsWith('messages.js')).map((file) => readFileSync(`${HERE}${file}`, 'utf8')).join('\n');
	const used = new Set([...source.matchAll(/\bmsg\(\s*'(\w+)'/g)].map((row) => row[1]));
	assert.deepEqual([...used].filter((name) => !(name in MESSAGES.en)), [], '没有写的句子');
	assert.deepEqual(Object.keys(MESSAGES.en).filter((name) => !used.has(name) && !source.includes(`'${name}'`)), [], '没有地方用的句子');
});

test('句子里可以再套句子，整句写成同一种语言；没有的语言用英文；普通文字原样', () => {
	const why = msg('stronger', { why: msg('unsolved', { why: '人写的原因' }), model: 'm2' });
	assert.equal(render(why), 'Not solved: 人写的原因. A stronger model takes over: m2.'); assert.equal(render(why, 'zh'), '没能解决：人写的原因。换用更强的模型 m2。'); assert.equal(render(why, 'fr'), render(why, 'en'));
	assert.equal(render(msg('project_stuck', { reasons: [msg('no_reviewers'), msg('task_stuck', { id: 3, title: 'x' })] }), 'zh'), '项目停住了，需要你决定：\n- 有产物等审查，但没有 QA。\n- #3「x」卡住了。');
	assert.equal(render('原样'), '原样'); assert.equal(render(null), null); assert.deepEqual(render(['a', msg('done')], 'zh'), ['a', '已完成。']);
	assert.equal(spoken('zh'), 'zh'); assert.equal(spoken('ja'), 'en'); assert.equal(spoken(null), 'en'); assert.equal(spoken('constructor'), 'en');
});

test('要给人类看的错误，能换成人类的语言；别处来的错误原样', () => {
	const error = new Problem(msg('config_unknown', { file: 'config.yaml', at: 'qouta' }));
	assert.equal(error.message, 'config.yaml: unknown setting qouta.'); assert.equal(reasonOf(error, 'zh'), 'config.yaml：不认识的配置项 qouta。'); assert.equal(reasonOf(new Error('EACCES'), 'zh'), 'EACCES'); assert.equal(reasonOf('坏了', 'zh'), '坏了');
});
