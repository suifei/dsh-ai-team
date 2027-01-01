/**
 * index.d.ts 是接这个库的人唯一会看的说明，写错了比没有更糟。这里拿真跑起来的对象和它逐项对照：
 * 声明了的必须真有，真有的必须声明过，值的类型也要对得上。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as core from '../index.js';
import * as contract from '../contract/index.js';
import { integrated, actor, approve, COMMANDS, leaf, M, most, repo, transcriptOf } from './kit.js';

const text = (file) => readFileSync(new URL(file, import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, ''), DTS = text('../index.d.ts');
/** 按分隔符拆开，括号里面的不拆。 */
function split(source, mark) {
	const parts = ['']; let depth = 0;
	for (const c of source) { if ('({[<'.includes(c)) depth += 1; if (')}]'.includes(c) || (c === '>' && !parts.at(-1).endsWith('='))) depth -= 1; if (depth === 0 && mark.includes(c)) parts.push(''); else parts[parts.length - 1] += c; }
	return parts.map((one) => one.trim()).filter(Boolean);
}
/** { a: string; b?(): void } → Map(名字 → { optional, type })。方法的类型记成 function。 */
const fields = (body) => new Map(split(body, ';').flatMap((row) => { const [, name, optional, rest] = /^(?:readonly\s+)?(\w+)(\??)\s*([\s\S]*)$/.exec(row) ?? []; return name && name !== 'constructor' ? [[name, { optional: optional === '?', type: rest.startsWith(':') ? rest.slice(1).trim() : 'function' }]] : []; }));
const block = (name) => { const from = new RegExp(`export (?:interface|class) ${name}\\b(?: extends (\\w+))?[^{]*\\{`).exec(DTS); assert.ok(from, name); let depth = 1, at = from.index + from[0].length; const start = at; while (depth > 0) { if (DTS[at] === '{') depth += 1; if (DTS[at] === '}') depth -= 1; at += 1; } return new Map([...(from[1] ? block(from[1]) : []), ...fields(DTS.slice(start, at - 1))]); };
const OPEN = new Set(['Model', 'HostFile']);                                  // 宿主自己可以加字段的

/** 值是不是这个类型。返回哪里不对，对就返回空。 */
function wrong(value, type, at) {
	const options = split(type, '|'); if (options.length > 1) return options.some((one) => wrong(value, one, at) === null) ? null : `${at} 不是 ${type}：${JSON.stringify(value)}`;
	const no = (ok) => ok ? null : `${at} 不是 ${type}：${JSON.stringify(value)}`;
	if (['string', 'number', 'boolean', 'function', 'object', 'undefined'].includes(type)) return no(typeof value === type && value !== null); if (type === 'null') return no(value === null); if (type === 'unknown') return null;
	if (/^\(.*\)$/.test(type)) return wrong(value, type.slice(1, -1), at); if (/^'.*'$/.test(type)) return no(value === type.slice(1, -1)); if (type === 'AbortSignal') return no(value instanceof AbortSignal);
	if (type.endsWith('[]')) return Array.isArray(value) ? value.map((one, n) => wrong(one, type.slice(0, -2), `${at}[${n}]`)).find(Boolean) ?? null : no(false);
	const [, each] = /^Record<string, (.+)>$/.exec(type) ?? []; if (each) return no(typeof value === 'object' && value !== null) ?? Object.entries(value).map(([key, one]) => wrong(one, each, `${at}.${key}`)).find(Boolean) ?? null;
	const want = type.startsWith('{') ? fields(type.slice(1, -1)) : block(type); return typeof value === 'object' && value !== null ? same(value, want, `${at}（${type.startsWith('{') ? '' : type}）`, OPEN.has(type)) : no(false);
}
function same(value, want, at, open = false) {
	for (const key of Object.keys(value)) if (!want.has(key) && !open) return `${at} 多了没有声明的 ${key}`;
	for (const [key, { optional, type }] of want) { if (value[key] === undefined) { if (!optional) return `${at} 少了 ${key}`; continue; } const bad = wrong(value[key], type, `${at}.${key}`); if (bad) return bad; }
	return null;
}
const fits = (value, name) => assert.equal(wrong(value, name, name), null);

test('会话、工具、界面：真跑一个项目，每个对象都和声明的一样', { timeout: most(60_000) }, async (t) => {
	const root = repo(), home = mkdtempSync(join(tmpdir(), 'ai-team-types-')), specs = [], results = [], trace = []; t.after(() => rmSync(home, { recursive: true, force: true }));
	const leaves = [leaf('T1', { 'src/a.mjs': 'export const a = 1;\n' }, { checks: ['node tests/run.mjs'], scope: ['src/'] }), leaf('T2', null, { kind: 'reply' }), leaf('T3', { 'src/b.mjs': '' }, { deps: ['T1'] })], one = (name) => ({ name, models: M('m1') });
	const play = actor({ qa: approve, agent: async (s) => {
		if (s.kind === 'reply') return s.call('answer', { text: '答案' }); s.put(JSON.parse(/^\{.*\}$/m.exec(s.brief)[0]).files); await s.call('record_agreement', { kind: 'fact', text: `第 ${s.issue} 条的事实`, why: '看过' }); return s.call('finish', { approach: 'a', note: 'b' });
	}, pmo: async (s) => {
		if (/The human has confirmed proposal/.test(s.brief)) { await s.call('set_commands', COMMANDS); await s.call('save_wbs', { goals: ['G1'], confirm: 1, leaves }); return '开工了。'; }
		if (s.kind === 'talk') await s.call('propose', { acceptance: [{ goal: /Goal G1/.test(s.brief) ? 'G2' : 'G1', expect: '现有功能仍可用', verify: '重跑项目回归，全部通过', command: 'node tests/run.mjs' }], text: '方案', goals: [{ id: /Goal G1/.test(s.brief) ? 'G2' : 'G1', text: '做一点事' }] }); s.step(); return integrated(s, '好。');
	} }, trace);
	const abouts = [], project = new core.Project({ root, home, language: 'zh', tell: (_text, about) => { abouts.push(about); }, roster: () => ({ pmo: one('PMO'), agents: [one('A')], qas: [one('Q')] }), library: { transcript: transcriptOf(trace) }, session: async (spec) => { specs.push(spec); const result = await play(spec); results.push(result); return result; } }); t.after(() => project.close());
	const until = async (check) => { for (let n = 0; n < 1500; n += 1) { const bad = trace.find((row) => row.error); if (bad) throw bad.error; if (check(project.view())) return fits(project.view(), 'ProjectView'); await new Promise((done) => { setTimeout(done, 20); }); } assert.fail(JSON.stringify(project.view())); };
	fits(project.view(), 'ProjectView'); assert.equal(await project.open(), true); fits(project.view(), 'ProjectView');
	await project.say('做一点事', { files: [{ type: 'image', name: 'a.png', id: 7 }] }); await until((view) => view.proposal !== null); await project.say('确认'); await until((view) => view.tasks.some((row) => row.status === 'in_review')); await until((view) => view.tasks.length === 3 && view.tasks.every((row) => row.status === 'done'));
	for (const { id } of project.view().tasks) fits(project.task(id), 'TaskStory'); assert.equal(project.task('没有'), null); const sessions = project.sessions(); assert.ok(sessions.length > 6); for (const row of sessions) fits(row, 'SessionView');
	const both = [project.say('再来一点', { ref: '甲' }), project.say('排着的')]; await Promise.all(both); fits(project.view(), 'ProjectView'); assert.deepEqual(project.view().queue.map((row) => row.ref), ['甲', null]); await until((view) => view.proposal !== null && view.agreements.length > 0 && view.sessions.length === 3);
	assert.deepEqual([...new Set(specs.map((spec) => spec.kind))].sort(), ['code', 'decide', 'integrate', 'reply', 'review', 'talk']); for (const spec of specs) fits(spec, 'SessionSpec'); for (const result of results) fits(result, 'SessionResult');
	for (const about of abouts) fits(about, 'About'); assert.ok(abouts.some((about) => about.answers?.includes('甲')));
	const given = new Set(specs.flatMap((spec) => Object.keys(spec))); for (const key of block('SessionSpec').keys()) assert.ok(given.has(key), `声明了 ${key}，从来没给过`); assert.deepEqual(specs.flatMap((spec) => spec.attachments ?? []).slice(0, 1), [{ type: 'image', name: 'a.png', id: 7 }]);
});

test('入口：类的方法、构造参数、导出的名字、默认设置，和声明的一样', () => {
	const methods = (type) => Object.getOwnPropertyNames(type.prototype).filter((name) => name !== 'constructor').sort(); assert.deepEqual([...block('Project').keys()].sort(), methods(core.Project));
	const source = readFileSync(new URL('../lib/project.js', import.meta.url), 'utf8'), names = (body) => split(body, ',').map((one) => /^\w+/.exec(one)[0]).sort();
	assert.deepEqual([...block('ProjectOptions').keys()].sort(), names(/constructor\(\{([\s\S]*?)\}\) \{/.exec(source)[1])); assert.deepEqual([...block('History').keys()].sort(), names(/const \{([^}]*)\} = this\.#host\.history\(\)/.exec(source)[1]));
	const exported = (dts) => [...dts.matchAll(/export (?:declare )?(?:class|const|function) (\w+)/g)].map(([, name]) => name).sort(); assert.deepEqual(exported(DTS), Object.keys(core).sort()); assert.deepEqual(exported(text('../contract/index.d.ts')), Object.keys(contract).sort());
	assert.deepEqual([...block('Config').keys()].sort(), Object.keys(core.DEFAULTS).sort()); for (const check of contract.CHECKS) { assert.equal(typeof check.id, 'string'); assert.equal(typeof check.name, 'string'); }
	assert.equal(wrong({ name: 'A', models: M('m') }, 'Member', '成员'), null); assert.match(wrong({ name: 'A', models: [{}] }, 'Member', '成员'), /少了 model/, '这套对照本身认得出错'); assert.match(wrong({ name: 1, models: [] }, 'Member', '成员'), /不是 string/); assert.match(wrong({ name: 'A', models: [], extra: 1 }, 'Member', '成员'), /没有声明的 extra/);
});
