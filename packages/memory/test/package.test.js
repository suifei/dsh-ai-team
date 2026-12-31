/** 库对外的样子：导出什么，类型说明和 README 里写的，和真的一样。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import * as library from '../index.js';
import { after, folder, note, notes, open } from './kit.js';

const { Memory } = library, read = (file) => readFileSync(new URL(`../${file}`, import.meta.url), 'utf8'), DTS = read('index.d.ts'), README = read('README.md'), PACKAGE = JSON.parse(read('package.json')), LIB = readdirSync(new URL('../lib/', import.meta.url)).map((name) => `lib/${name}`);
const unique = (rows) => [...new Set(rows)].sort();
/** 类型说明里，一个 interface 或者 class 最外面那层有哪些名字。 */
function members(name) {
	const text = DTS.replace(/\/\*\*[\s\S]*?\*\//g, ''), head = new RegExp(`^export (?:declare )?(?:interface|class) ${name}\\b[^{]*`, 'm').exec(text), from = head.index + head[0].length; let deep = 0, body = '';
	for (const one of text.slice(from)) { if (/[})\]]/.test(one)) deep -= 1; if (deep === 1) body += one; if (/[{([]/.test(one)) deep += 1; if (deep === 0) break; }
	return unique([...body.matchAll(/(\w+)\??(?:\(\))?:/g)].map((row) => row[1]).concat(/ extends (\w+)/.exec(head[0])?.slice(1).flatMap(members) ?? []));
}

test('只导出一样；没有依赖；要发布的文件都在', () => {
	assert.deepEqual(Object.keys(library), ['Memory']); assert.deepEqual([...DTS.matchAll(/^export (?:declare )?(?:function|const|class) (\w+)/gm)].map((row) => row[1]), ['Memory']);
	for (const kind of ['dependencies', 'peerDependencies', 'optionalDependencies', 'devDependencies']) assert.equal(PACKAGE[kind], undefined, kind);
	for (const file of ['index.js', ...LIB]) for (const [, from] of read(file).matchAll(/^\s*(?:import|export)\b[^;]*?from '([^']+)'/gm)) assert.match(from, /^(?:\.\.?\/|node:)/, `${file} 引用了 ${from}`);
	for (const file of PACKAGE.files.filter((name) => !name.includes('*'))) assert.ok(existsSync(new URL(`../${file}`, import.meta.url)), file); assert.deepEqual(PACKAGE.exports['.'], { types: './index.d.ts', default: './index.js' });
});

test('类型说明里的方法和字段，和真的一样多', async (t) => {
	const memory = open(t, notes([note(1, '日期'), note(2, '日期'), note(3, '金额和费用', { parts: [{ text: '金额和费用，要照做的内容', rule: true }] })]), { vectors: { embed: async (texts) => texts.map((text) => [text.length, 1]) } }); await memory.sync();
	assert.deepEqual(members('Memory'), Object.getOwnPropertyNames(Memory.prototype).filter((name) => name !== 'constructor').sort());
	const { named, rows, close, ...rest } = await memory.search('笔记 3 日期'); assert.deepEqual(members('Found'), ['named', 'rows', 'close', ...Object.keys(rest)].sort()); assert.deepEqual(members('Row'), Object.keys(rows[0]).sort()); assert.deepEqual(members('Hit'), Object.keys(rows[0].parts[0]).sort());
	assert.deepEqual(Object.keys(named[0]).sort(), members('Row').filter((name) => name !== 'parts')); assert.deepEqual(Object.keys(close[0]).sort(), members('Row')); assert.deepEqual(Object.keys((await memory.similar('金额和费用，要照做'))[0]).sort(), unique([.../similar\([^)]*\{[^}]*\}\): Promise<\{([^}]*)\}/.exec(DTS)[1].matchAll(/(\w+):/g)].map((row) => row[1])));
	// 选项和记录的字段，实际都有人认
	const code = LIB.map(read).join('\n'); for (const name of ['Options', 'Source', 'MemoryRecord', 'Part', 'Vectors']) for (const field of members(name)) assert.match(code, new RegExp(`\\b${field}\\b`), `${name}.${field}`);
	const options = /constructor\(file, \{(.*?) \}\) \{/.exec(read('lib/memory.js'))[1].split(',').map((one) => one.trim().split(' ')[0]).sort(); assert.deepEqual(members('Options'), options);
});

test('README 里的例子，照抄就能跑，结果和写的一样', async (t) => {
	const blocks = [...README.matchAll(/```(\w+)\n([\s\S]*?)```/g)].map(([, kind, text]) => ({ kind, text })); assert.deepEqual(blocks.map((row) => row.kind), ['js', 'text', 'js', 'js'], '多写的例子也要跑');
	const dir = folder(t), run = (text, given) => new Function(...Object.keys(given), `return (async () => { ${text}; return { ${/const memory/.test(text) ? 'memory' : ''} }; })();`)(...Object.values(given)); mkdirSync(join(dir, 'docs')); writeFileSync(join(dir, 'docs/存储.md'), '# 存储\n\n数据存在 data.json，日期一律写成 2026-12-31。\n版本号写在开头。\n');
	const time = (text) => new Date(text), now = () => time('2027-01-01T09:30').getTime(), tasks = [{ id: 1, title: '画图', detail: '画一张架构图', changed: time('2026-12-30T10:00') }, { id: 2, title: '导出', detail: '导出成 CSV，日期用斜杠，不用横线', changed: time('2026-12-31T16:20:05.123') }], answers = [], Kept = class extends Memory { constructor(at_, options) { super(at_, { ...options, now }); } async read(...args) { const text = await super.read(...args); answers.push(text); return text; } }, at = (path) => join(dir, path);
	const { memory } = await run(blocks[0].text.replace(/^import .*\n/, ''), { Memory: Kept, file: join(dir, 'memory.db'), tasks, docs: ['docs/存储.md'], statSync: (path) => { utimesSync(at(path), time('2026-12-29T08:00'), time('2026-12-29T08:00')); return statSync(at(path)); }, readFileSync: (path, how) => readFileSync(at(path), how) }); after(t, () => memory.close());
	assert.equal(answers[0], blocks[1].text.trimEnd()); assert.equal(answers[1], '# 导出\nLast changed 2026-12-31 16:20:05.123. It is now 2027-01-01 09:30:00.000.\n\n## 要做什么\n导出成 CSV，日期用斜杠，不用横线'); assert.equal(answers[2], 'Found in 1 place in docs/存储.md (last changed 2026-12-29 08:00:00.000, it is now 2027-01-01 09:30:00.000):\n\n## lines 1–4\n# 存储\n\n数据存在 data.json，日期一律写成 2026-12-31。\n版本号写在开头。\n'); assert.match(answers[3], /^It is now 2027-01-01 09:30:00\.000\.\n\n## task \(2\)\n- task 1 \| 2026-12-30 10:00:00\.000, 画图\n- task 2 \| 2026-12-31 16:20:05\.123, 导出\n\n## document \(1\)\n- docs\/存储\.md \| 2026-12-29 08:00:00\.000, docs\/存储\.md$/);
	for (const id of ['任务 2', 'task #2', 'Task 2']) assert.equal(await memory.read({ id }), answers[1], id); assert.match(await memory.read({ id: '任务' }), /- task 1 \| [\d:. -]+, 画图\n- task 2 \| [\d:. -]+, 导出/);
	let asked = 0; const { memory: near } = await run(blocks[2].text, { Memory, file: null, sources: [notes([note(1, '费用')])], askMyService: async (texts, { query, signal }) => { asked += 1; assert.equal(typeof query, 'boolean'); assert.ok(signal instanceof AbortSignal); return texts.map(() => [1, 2]); } }); after(t, () => near.close()); await near.sync(); assert.equal((await near.search('价钱')).close.length, 1); assert.equal(asked, 2);
	const rules = open(t, [{ name: 'document', records: () => [{ id: 'docs/存储.md', title: '存储', parts: [{ text: '数据存在 data.json，日期一律写成 2026-12-31。', rule: true }] }] }]), [first, ...rest] = blocks[3].text.trim().split('\n'), [, code, want] = /^(.*?);\s*\/\/ → (.*)$/.exec(rest.join('\n')); assert.equal(await new Function('memory', `return (async () => { ${first} return ${code}; })();`)(rules), new Function(`return ${want};`)());
});

test('写给模型看的一律英文', () => { for (const file of LIB) { const code = read(file).replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/ ?.*$/gm, '$1'); for (const [text] of code.matchAll(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g)) assert.doesNotMatch(text.replace(/[“”‘’「」『』《》…–ー␀]/g, ''), /\p{Script=Han}/u, `${file}：${text.slice(0, 80)}`); } });
