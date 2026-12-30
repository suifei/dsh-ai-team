/** 给模型看的一律用英文，说给人类听的用人类的语言。一边查源码，一边把整个项目跑一遍，看真正送出去的每一段文字。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { coder, COMMANDS, Down, git, leaf, plan, project, put, repo } from './kit.js';

const HAN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
test('源码里除了词表和说给人类听的话，没有写死的中文；老任务库里原来存的那几个词除外', () => {
	const root = join(import.meta.dirname, '..'), left = [];
	for (const file of globSync('lib/*.js', { cwd: root })) {
		if (/(messages|words|languages)\.js$/.test(file)) continue;
		const code = readFileSync(join(root, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, (all) => all.replace(/[^\n]/g, '')).replace(/(^|\s)\/\/.*$/gm, '$1'), old = file.endsWith('hub.js') ? code.slice(code.indexOf('const STEPS'), code.indexOf('const JSON_COLUMNS')) : '';
		for (const [at, line] of code.replace(old, () => old.replace(/[^\n]/g, '')).split('\n').entries()) if (HAN.test(line)) left.push(`${file}:${at + 1} ${line.trim().slice(0, 120)}`);
	}
	assert.deepEqual(left, []);
});

/** 一个什么都会发生的项目：返工、到了模型上限留笔记、做不下去、合并冲突、定下约定又改掉、守则和项目规则中途变了、人类叫停、模型服务断了。w 是人和成员写的字。 */
async function busy(t, language, w) {
	const root = repo({ 'src/core.mjs': 'export const LIMIT = 10;\n', 'README.md': `${w.readme}\n`, 'AGENTS.md': `# Rules\n- ${w.rule}\n`, 'tests/run.mjs': "import { existsSync } from 'node:fs';\nconst bad = existsSync('src/bad.mjs') ? 1 : 0;\nif (bad) console.log('not ok 1 - bad file');\nconsole.log('AI_TEAM_RESULT passed=' + (3 - bad) + ' failed=' + bad); process.exitCode = bad;\n" });
	git(root, 'config', 'user.name', 'Sam'); git(root, 'commit', '-q', '--amend', '--reset-author', '-m', 'Start');
	const tools = new Map(), once = new Set(), first = (name) => !once.has(name) && Boolean(once.add(name)), meet = (s) => { for (const tool of s.tools) tools.set(`${s.role} ${tool.name}`, tool); }, one = (id, files, more) => leaf(id, files, { accept: w.accept, ...more }); let down = false;
	const p = await project({ root, language, offer: w.offer, goals: [{ id: 'G1', text: w.goal }], agents: ['Ann', 'Bob'], qas: ['Cy'], library: { standing: () => [{ category: 'instruction', body: w.standing }], pages: async () => [{ id: 'skill release', about: w.readme, load: async () => w.note }] },
		leaves: [one('a', { 'src/a.mjs': 'export const a = 1;\n' }), one('b', { 'src/a.mjs': 'export const b = 2;\n' }), one('c', { 'src/c.mjs': 'export const c = 3;\n' }), one('d', null, { kind: 'reply', deps: ['a'], detail: JSON.stringify({ answer: w.answer }) })],
		agent: async (s) => {
			meet(s); const issue = p.hub.issue(s.issue);
			if (issue.leaf === 'a' && first('a')) {
				await s.call('record_agreement', { kind: 'convention', text: w.agreed, why: w.why }); await s.call('record_agreement', { kind: 'convention', text: w.agreed, why: w.why });
				for (const args of [{}, { query: 'LIMIT' }, { query: `${w.readme} LIMIT zzz` }, { id: 'nothing here' }, { id: 'task a' }, { id: 'G1' }, { id: 'README.md' }, { id: 'documents' }, { id: 'conversation' }, { id: 'proposal 1' }, { id: 'agreements' }, { id: 'agreement 1' }, { id: 'project' }, { id: 'skill release' }]) await s.call('read_memory', args);
				await s.call('read_task'); await s.call('finish', { approach: w.approach }); s.put({ 'src/bad.mjs': '' }); await s.call('check'); await s.call('finish', { approach: w.approach, note: w.note }); s.put({ 'src/bad.mjs': null }); s.full();
			}
			if (issue.leaf === 'c' && first('c')) { await s.call('declare', { what: 'path', target: 'docs', reason: w.why }).catch(() => {}); await s.call('give_up', { kind: 'missing', reason: w.stuck }); }
			if (issue.leaf === 'b' && first('b')) { s.put({ 'src/a.mjs': 'export const b = 2;\n' }); await p.until(() => p.st('a') === 'closed'); }
			await coder(() => p.hub, w)(s);
		}, handoff: async () => w.handoff,
		qa: async (s) => { meet(s); if (p.hub.issue(s.issue).leaf === 'a' && first('qa')) { await s.call('verdict', { pass: false }); await s.call('verdict', { pass: false, problems: [{ where: 'src/a.mjs', now: w.now, expect: w.expect, verify: 'node tests/run.mjs' }] }); } await s.call('verdict', { pass: true, note: w.fine }); },
		pmo: async (s) => {
			meet(s); if (down) throw new Down('503');
			if (s.kind === 'blocked') { await s.call('resolve', { issue: p.id('c'), action: 'reopen', note: w.retry }); return w.done; }
			if (s.kind === 'talk' && s.brief.includes(w.ask)) return w.done;
			if (s.kind === 'talk' && first('ask')) { await s.call('ask_human', { question: w.ask }); return w.done; }
			if (s.kind === 'talk' && first('said')) { await s.call('record_agreement', { kind: 'requirement', text: w.extra, why: w.why, said: Number(/chat (\d+), human: (?!.*chat \d+, human)/s.exec(s.brief)[1]) }); await s.call('pause', { confirm: 7 }); await s.call('save_wbs', { leaves: [] }); return w.done; }
			s.step(); return w.done;
		} });
	t.after(p.close); const { engine, hub } = p, done = (n) => p.until(() => p.notices('delivered').length === n && engine.idle);
	engine.say(w.hello); await p.until(() => p.notices('question').length === 1); engine.say(w.extra); await p.until(() => hub.unheard().length === 0); engine.say(w.stop); engine.say(w.go); await done(1);
	put(root, { 'AGENTS.md': `# Rules\n- ${w.rule}\n- ${w.extra}\n`, 'notes.txt': `${w.readme}\n` }); git(root, 'commit', '-qam', 'New rule'); const ok = hub.propose(w.offer, [{ id: 'G2', text: w.goal }]); engine.say(`${w.yes} #${ok}`); hub.saveWbs({ goals: [{ id: 'G2' }], leaves: [one('e', { 'src/e.mjs': 'export const e = 5;\n' }, { goal: 'G2' })], confirm: ok }); engine.kick(); await done(2);
	down = true; engine.say(w.hello); await p.until(() => p.notices('down').length === 1);
	return { p, tools };
}
const EN = { readme: 'Sample', rule: 'Every command supports --help', accept: 'All checks pass', offer: 'Plan A', goal: 'Build a small tool', stuck: 'The interface is missing', answer: 'Use a file', standing: 'Keep answers short', agreed: 'Keep all amounts in cents', why: 'No rounding errors', approach: 'Write the file', note: 'Done and tested', handoff: 'The rules are clear', now: 'one', expect: 'two', fine: 'Good work', retry: 'Try again', done: 'All good.', ask: 'Comma or tab?', hello: 'How is it going?', extra: 'Dates look like 2026-12-31', stop: 'stop', go: 'continue', yes: 'confirm' };
const ZH = { readme: '示例', rule: '每个命令都要支持 --help', accept: '检查全部通过', offer: '方案甲', goal: '做一个小工具', stuck: '缺少接口', answer: '用文件存', standing: '回答要短', agreed: '金额一律存整数分', why: '没有舍入误差', approach: '写文件', note: '做完也测过了', handoff: '规则都查清了', now: '一', expect: '二', fine: '写得好', retry: '再试一次', done: '没有问题。', ask: '用逗号还是制表符？', hello: '进展如何？', extra: '日期写成 2026-12-31', stop: '停', go: '继续', yes: '确认' };
/** 真正送出去的每一段文字：来自哪里、内容。 */
const seen = ({ p, tools }) => ({ model: [...p.trace.flatMap((row) => [['system', row.system], ['brief', row.brief], ...row.notes.map((text) => ['notice', text]), ...row.calls.map(([name, , text]) => [`result of ${name}`, text])]), ...[...tools].map(([name, tool]) => [name, JSON.stringify([tool.description, tool.parameters])])], human: [...p.notices().map((row) => [`to the human: ${row.kind}`, row.text]), ...p.trace.map((row) => ['title', row.title])] });

test('整个项目都用英文时，模型看到的、人类看到的，从头到尾一个汉字都没有', { timeout: 90_000 }, async (t) => {
	const run = await busy(t, 'en', EN), { model, human } = seen(run), all = [...model, ...human], bad = all.filter(([, text]) => HAN.test(text ?? '')).map(([where, text]) => `${where}: ${/.{0,60}[\p{Script=Han}].{0,60}/u.exec(text)[0]}`);
	assert.deepEqual([...new Set(bad)], []); assert.ok(run.tools.size >= 25 && all.length > 150, `样本太少：${run.tools.size} 个工具，${all.length} 段`);
});

test('人类说中文时，说给他听的全是中文；模型看到的，除了人和成员自己写的字，全是英文', { timeout: 90_000 }, async (t) => {
	const run = await busy(t, 'zh', ZH), { model, human } = seen(run), own = [...Object.values(ZH), '起点', '张三', ...run.p.notices().map((row) => row.text)].sort((a, b) => b.length - a.length), strip = (text) => own.reduce((now, word) => now.replaceAll(word, ''), text ?? '');
	const bad = model.map(([where, text]) => [where, strip(text)]).filter(([, text]) => HAN.test(text)).map(([where, text]) => `${where}: ${/.{0,60}[\p{Script=Han}].{0,60}/u.exec(text)[0]}`); assert.deepEqual([...new Set(bad)], [], '模型看到的');
	const english = human.map(([where, text]) => [where, strip(text === undefined ? '' : where.startsWith('to') ? text.replace(/\/\S+/g, '') : text)]).filter(([, text]) => /[A-Za-z]{2,}(?:[ ,]+[A-Za-z]{2,}){3,}/.test(text)).map(([where, text]) => `${where}: ${text.slice(0, 160)}`); assert.deepEqual([...new Set(english)], [], '人类看到的');
});
