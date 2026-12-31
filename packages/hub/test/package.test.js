/** 库对外的样子：导出什么，类型说明和 README 里写的，和真的一样；自己的句子每种语言都有。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import * as library from '../index.js';
import { after, folder, HEAD, LEAF, opened } from './kit.js';

const { Hub, Refused } = library, read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), DTS = read('index.d.ts'), README = read('README.md'), PACKAGE = JSON.parse(read('package.json')), LIB = readdirSync(new URL('../lib/', import.meta.url)).map((name) => `lib/${name}`);

test('只导出两样；没有依赖；要发布的文件都在', () => {
	assert.deepEqual(Object.keys(library).sort(), ['Hub', 'Refused']); assert.deepEqual([...DTS.matchAll(/^export (?:declare )?(?:function|const|class) (\w+)/gm)].map((row) => row[1]).sort(), ['Hub', 'Refused']);
	for (const kind of ['dependencies', 'peerDependencies', 'optionalDependencies', 'devDependencies']) assert.equal(PACKAGE[kind], undefined, kind);
	for (const file of ['index.js', ...LIB]) for (const [, from] of read(file).matchAll(/^\s*(?:import|export)\b[^;]*?from '([^']+)'/gm)) assert.match(from, /^(?:\.\.?\/|node:)/, `${file} 引用了 ${from}`);
	for (const file of PACKAGE.files.filter((name) => !name.includes('*'))) assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file); assert.deepEqual(PACKAGE.exports['.'], { types: './index.d.ts', default: './index.js' });
});

test('类型说明里的方法和字段，和真的一样多；README 里提到的都真的有', (t) => {
	const members = (kind) => { const body = new RegExp(`^export ${kind}\\b[^{]*\\{([\\s\\S]*?)\\n\\}`, 'm').exec(DTS)[1]; return [...body.matchAll(/^\t(static readonly |static |readonly )?(\w+)(?:<[^>]*>)?(\??[(:])/gm)].map((row) => ({ name: row[2], fixed: Boolean(row[1]?.startsWith('static')) })).filter((row) => row.name !== 'constructor'); }, unique = (rows) => [...new Set(rows)].sort();
	const file = join(folder(t), 'hub.db'), hub = opened(t, file), real = (one) => unique([...Object.getOwnPropertyNames(Object.getPrototypeOf(one)).filter((name) => name !== 'constructor'), ...Object.keys(one)]), inner = ['settle'];      // settle 只给任务中心自己用
	assert.deepEqual(unique(members('class Hub').filter((row) => !row.fixed).map((row) => row.name)), real(hub)); assert.deepEqual(unique(members('class Hub').filter((row) => row.fixed).map((row) => row.name)), Object.getOwnPropertyNames(Hub).filter((name) => !['length', 'name', 'prototype'].includes(name)).sort());
	for (const [name, part] of Object.entries({ Agreements: hub.agreements, Chat: hub.chat, Runs: hub.runs, Events: hub.events })) assert.deepEqual(unique(members(`interface ${name}`).map((row) => row.name)), real(part).filter((one) => !inner.includes(one)), name);
	/** 一个 interface 最外面那层的字段。 */
	const fields = (name) => { const text = DTS.replace(/\/\*\*[\s\S]*?\*\//g, ''), from = text.indexOf('{', text.indexOf(`export interface ${name} {`)); let deep = 0, body = ''; for (const one of text.slice(from)) { if (one === '}') deep -= 1; if (deep === 1) body += one; if (one === '{') deep += 1; if (deep === 0) break; } return unique([...body.matchAll(/(\w+)\??:/g)].map((row) => row[1])); };
	// 每一类记录有哪些字段
	const steps = [...new Set([...read('lib/hub.js').matchAll(/#log\((?:row\.)?id, (?:mode === 'reply' \? null : )?'(\w+)'/g)].map((row) => row[1]))].sort();
	assert.deepEqual([.../^export type Step = (.*);$/m.exec(DTS)[1].matchAll(/'(\w+)'/g)].map((row) => row[1]).sort(), steps, '任务走的每一步，说明里都有');
	const kinds = members('interface Options').map((row) => row.name); assert.deepEqual(kinds.filter((name) => !read('lib/hub.js').includes(name)), [], '说明里有、实际不认的选项');
	hub.propose('示例', [{ id: 'G1', text: '目标' }]); hub.confirm(1); hub.saveWbs({ goals: ['G1'], leaves: [LEAF('T1')], confirm: 1 }); hub.myWork('A'); hub.claim('A'); hub.say(1, 'pmo', 'x'); hub.recordAttempt({ issue: 1, epoch: 0, verdict: 'same' }); hub.agreements.record({ kind: 'fact', text: 'x', why: 'y' }); hub.runs.start({ role: 'pmo', member: 'P', kind: 'talk' }); hub.chat.hear('x');
	for (const [name, row] of Object.entries({ Goal: hub.list('goals')[0], Proposal: hub.list('proposals')[0], Issue: hub.issue(1), Comment: hub.talk(1)[0], Attempt: hub.list('attempts')[0], Run: hub.list('runs')[0], Agreement: hub.agreements.get(1), Message: hub.list('chat')[0], Notice: hub.list('notices')[0], Line: hub.chat.screen()[0] })) {
		assert.deepEqual(fields(name), Object.keys(row).sort(), name);
	}
	for (const [, name] of README.matchAll(/`hub\.(\w+)/g)) assert.ok(name in hub, `README 里的 hub.${name} 没有`); for (const [, name] of README.matchAll(/`(?:agreements\.)(\w+)/g)) assert.ok(name in hub.agreements, name); for (const [, name] of README.matchAll(/^\| `(\w+)` \|/gm)) assert.ok(name === 'status' || DTS.includes(`'${name}'`), name);
});

test('README 里的例子，照抄就能跑', (t) => {
	const blocks = [...README.matchAll(/```js\n([\s\S]*?)```/g)].map((row) => row[1]), said = [], file = join(folder(t), 'team.db'); assert.equal(blocks.length, 5, '多写的例子也要跑');
	const { hub, id } = new Function('Hub', 'file', 'commit', `${blocks[0].replace(/^import .*\n/, '')}; return { hub, id };`)(Hub, file, HEAD); after(t, () => hub.close()); assert.deepEqual(hub.list('issues').map((row) => [row.leaf, row.status]), [['T1', 'closed']]);
	new Function('hub', 'Refused', 'id', 'commit', 'console', blocks[1])({ submit: () => { hub.need(9); } }, Refused, id, HEAD, { log: (text) => said.push(text) }); assert.deepEqual(said, ['There is no task #9']); hub.myWork('青岚'); hub.claim('青岚'); said.length = 0;
	new Function('hub', 'Refused', 'id', 'commit', 'console', blocks[1])(hub, Refused, 2, HEAD, { log: (text) => said.push(text) }); assert.deepEqual(said, [/console\.log\(error\.message\);\s*\/\/ (.*)$/m.exec(blocks[1])[1]]);
	new Function('hub', blocks[2])(hub); assert.deepEqual(hub.agreements.active(hub.issue(2)).map((row) => [row.author, row.text]), [['human', '日期写成 2026-12-31']]);
	new Function('hub', blocks[3])(hub); assert.deepEqual(hub.chat.conversation().slice(-2).map((row) => row.text), ['加一个导出功能', '好，导出成 CSV']); assert.equal(hub.chat.unheard().length, 0);
	const [first, ...rest] = blocks[4].trim().split('\n'); new Function('hub', first)(hub); assert.equal(rest.length, 2); for (const line of rest) { const [, code, want] = /^(.*?);\s*\/\/ → (.*)$/.exec(line); assert.equal(new Function('hub', `return ${code};`)(hub), new Function(`return ${want};`)()); }
});

test('自己的每一句话：两种语言都有，用的参数一样，写出来的内容一样全；每一句都有地方在用', () => {
	const goal = { id: '<oldid>', rule: '<oldrule>', toString: () => '<old>' }, value = { changed: ['<c1>'], scope: ['<s1>'], rows: [{ id: '<id>', old: '<old>', now: '<now>', rule: '<rule>' }], old: goal, by: 'agent', gone: true };
	const probe = (say) => { const used = new Set(), text = say(new Proxy({}, { get: (_, key) => { used.add(key); return key in value ? value[key] : `<${String(key)}>`; } })); return { used: [...used].sort(), marks: [...new Set(text.match(/<\w+>/g) ?? [])].sort(), text }; };
	const { en, zh } = Hub.MESSAGES, code = LIB.filter((file) => !file.endsWith('messages.js')).map(read).join('\n'), used = new Set([...code.matchAll(/\bmsg\('(\w+)'/g)].map((row) => row[1])); assert.deepEqual(Object.keys(zh), Object.keys(en)); assert.deepEqual([...used].sort(), Object.keys(en).sort());
	for (const name of Object.keys(en)) { const here = probe(zh[name]), there = probe(en[name]); assert.deepEqual([here.used, here.marks], [there.used, there.marks], name); assert.doesNotMatch(there.text, /\p{Script=Han}/u, name); assert.match(here.text, /\p{Script=Han}/u, name); }
});
