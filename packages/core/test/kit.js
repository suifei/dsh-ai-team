/** 核心测试台：git 仓库、项目命令、任务库都是真的，只有模型由脚本扮演。 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Engine } from '../lib/engine.js';
import { DEFAULTS } from '../lib/config.js';
import { agreement } from '../lib/questions.js';

// 在 git 钩子里跑测试时，这些变量会让下面的 git init 写到外层仓库上
for (const name of Object.keys(process.env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR|OBJECT_DIRECTORY)$/.test(name)) delete process.env[name];

const roots = [];
process.on('exit', () => { for (const root of roots) rmSync(root, { recursive: true, force: true }); });
process.env.GIT_TEST_FSYNC ??= '0';                                     // git 自己的测试也这样关：每次都等落盘，慢好几倍。落没落盘，git 库里有测试看
process.env.GIT_CONFIG_NOSYSTEM ??= '1';                                // 这台机器上的 git 设置不算数：换行符怎么转、谁提交，各台机器都不一样
if (!process.env.GIT_CONFIG_GLOBAL) { const at = mkdtempSync(join(tmpdir(), 'ai-team-core-')); roots.push(at); process.env.GIT_CONFIG_GLOBAL = join(at, 'gitconfig'); writeFileSync(process.env.GIT_CONFIG_GLOBAL, '[user]\n\tname = 张三\n\temail = zhang@example.com\n'); }

export const put = (root, files) => { for (const [file, body] of Object.entries(files)) { const path = join(root, file); if (body === null) rmSync(path, { force: true }); else { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, body); } } };
export const read = (root, file) => existsSync(join(root, file)) ? readFileSync(join(root, file), 'utf8') : null;
/** 给模型看的内容里写的时间；masked：把它们都换成同一个记号，除了时间都一样的两份就相等。 */
export const TIME = '\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d:\\d\\d\\.\\d{3}', masked = (text) => text.replace(new RegExp(TIME, 'g'), '〔时间〕');
/** 去掉时间：只看写了什么、先后对不对的地方用。每一行都带时间，在 time.test.js 里核对。 */
export const untimed = (text) => [`, ${TIME}`, `(?<=[-|] )${TIME}, `, ` ?${TIME}`].reduce((rest, one) => rest.replace(new RegExp(one, 'g'), ''), text);
export const git = (root, ...args) => execFileSync('git', ['-c', 'core.quotepath=false', ...args], { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** 小型测试程序：逐个运行 tests/ 下的用例，打印通过和失败数。 */
const RUNNER = `import { readdirSync } from 'node:fs'; import { pathToFileURL } from 'node:url'; import { resolve } from 'node:path';
let passed = 0, failed = 0;
for (const file of readdirSync('tests').filter((name) => name.endsWith('.t.mjs')).sort()) {
	const cases = (await import(pathToFileURL(resolve('tests', file)))).default;
	for (const [name, run] of Object.entries(cases)) try { await run(); passed += 1; } catch (error) { failed += 1; console.log('not ok ' + failed + ' - ' + name + '\\n  ' + error.message); }
}
console.log('AI_TEAM_RESULT passed=' + passed + ' failed=' + failed); process.exitCode = failed ? 1 : 0;`;
export const BASE = { 'src/core.mjs': 'export const LIMIT = 10;\n', 'tests/run.mjs': RUNNER, 'tests/core.t.mjs': "import { LIMIT } from '../src/core.mjs';\nexport default { limit() { if (!(LIMIT > 0)) throw new Error('LIMIT 不对'); } };\n", 'README.md': '示例\n' };
const syntax = `node -e "const{readdirSync}=require('fs'),{execFileSync}=require('child_process');for(const f of readdirSync('src'))if(f.endsWith('.mjs'))execFileSync(process.execPath,['--check','src/'+f],{stdio:'inherit'})"`;
export const COMMANDS = { build: syntax, test: 'node tests/run.mjs', integration: 'node tests/run.mjs' };

export function repo(files = BASE, { branch = 'main' } = {}) {
	const root = mkdtempSync(join(tmpdir(), 'ai-team-core-'));
	roots.push(root);
	git(root, 'init', '-q', '-b', branch);
	git(root, 'config', 'user.name', '张三'); git(root, 'config', 'user.email', 'zhang@example.com');
	put(root, { '.gitignore': '.ai-team/\n', ...files });
	git(root, 'add', '-A'); git(root, 'commit', '-qm', '起点');
	return root;
}

class End extends Error { constructor(kind) { super(kind); this.kind = kind; } }
export class Down extends Error {}

/** 把脚本变成会话。window 是模型自己的上下文窗口，s.full() 是单次回复到了模型的上限。脚本拿到 s：s.call(工具, 参数)、s.put(文件)、s.read(文件)、s.issue、s.brief。用量按上下文长度估算。 */
export function actor(scripts, trace = []) {
	/** 选择题不算会话，另外记在 trace.choices 里：{ question: 题目的名字, message: 人类的话, instructions, criteria, spec }。scripts.decide(这一条, spec) 返回选哪一项。没写的选最后一项，也就是“都不是”；对着提案说的话，开头说了“好、行”的，像真的模型那样，算答应了一部分。 */
	const choose = async (spec) => {
		const [[question, about]] = Object.entries(spec.choice.questions), row = { question, message: spec.choice.state.message, ...about, spec }; (trace.choices ??= []).push(row);
		const last = question === 'approval' && agreement(row.message).leading ? 'partly' : Object.keys(about.criteria).at(-1), cut = new Promise((resolve) => { spec.signal?.addEventListener('abort', () => resolve({ ended: 'aborted', text: '' }), { once: true }); });
		const answer = async () => { try { return { ended: 'done', text: await scripts.decide?.(row, spec) ?? last, steps: 1, input: 300, output: 5 }; } catch (error) { if (error instanceof Down) return { ended: 'down', text: '', error: error.message }; throw error; } };
		return spec.signal?.aborted ? { ended: 'aborted', text: '' } : Promise.race([answer(), cut]);
	};
	return async (spec) => {
		if (spec.choice) return choose(spec);
		const script = scripts[spec.role], tools = new Map(spec.tools.map((tool) => [tool.name, tool]));
		let steps = 0, input = 0, output = 0, context = spec.system.length + spec.brief.length;
		const row = { role: spec.role, kind: spec.kind, member: spec.member, issue: spec.issue, model: spec.model?.model, provider: spec.model?.provider, brief: spec.brief, system: spec.system, calls: [], notes: [], files: [], contexts: [] };
		trace.push(row); row.ref = `test-session-${trace.length}`; spec.begun?.(row.ref);
		const step = (out = 200) => { if (spec.signal?.aborted) throw new End('aborted'); steps += 1; input += context; output += out; row.contexts.push(context); context += out; if (context / 2 > (scripts.window ?? Infinity)) throw new End('steps'); };
		/** 宿主在每个工具结果之后把程序的通知插进会话，模型下一步就看到。 */
		const news = () => { const fresh = spec.news?.(); if (fresh) { row.notes.push(fresh.text); row.files.push(...fresh.attachments ?? []); context += fresh.text.length; } };
		const s = {
			...spec, step, notes: row.notes,
			full: () => { step(); throw new End('steps'); },
			put: (files) => { for (const file of Object.keys(files)) { const no = spec.guard('write', { file_path: join(spec.cwd, file) }); if (no) throw new Error(no); } step(); put(spec.cwd, files); news(); },
			read: (file) => read(spec.cwd, file),
			shell: (command) => { step(); const text = spec.guard('bash', { command }) ?? execFileSync(command, { cwd: spec.cwd, shell: true, encoding: 'utf8' }); news(); return text; },
			async call(name, args = {}) {
				step();
				const tool = tools.get(name);
				if (!tool) throw new Error(`没有工具 ${name}`);
				const value = await tool.run(args), text = typeof value === 'string' ? value : value.text;
				row.calls.push([name, args, text]);
				context += text.length;
				if (value?.end) throw new End(value.end);
				news();
				return text;
			},
			wait: (ms) => new Promise((resolve, reject) => { const t = setTimeout(resolve, ms); spec.signal?.addEventListener('abort', () => { clearTimeout(t); reject(new End('aborted')); }); }),
		};
		let ended = 'done', text = '';
		const cut = new Promise((resolve, reject) => spec.signal?.addEventListener('abort', () => reject(new End('aborted')), { once: true }));      // 宿主说停就停，不等脚本
		cut.catch(() => {});
		try { text = await Promise.race([script?.(s), cut]) ?? ''; }
		catch (error) { if (error instanceof End) ended = error.kind; else if (error instanceof Down) ended = 'down'; else { row.error = error; ended = 'error'; text = error.message; } }
		if (spec.signal?.aborted) ended = 'aborted';
		const handoff = ended === 'steps' && spec.handoff ? await scripts.handoff?.(s) : undefined;
		row.ended = ended; row.steps = steps; row.input = input; row.output = output;
		return { ended, text, steps, input, output, handoff, error: ended === 'error' ? text : undefined };
	};
}

/** 会话存在宿主里，核心按编号去取。这里由脚本的调用记录代替。 */
export const transcriptOf = (trace, steps = {}) => async (ref) => {
	if (steps[ref]) return steps[ref];
	const row = trace.find((one) => one.ref === ref);
	if (!row) throw new Error(`没有会话 ${ref}`);
	return row.calls.flatMap(([name, args, text]) => [{ at: 1, kind: `called ${name}`, text: Object.entries(args).map(([key, value]) => `${key}: ${value}`).join('\n') }, { at: 1, kind: 'result', text }]);
};

/** 等一件事最多等多久；一条测试最多跑多久。慢的机器用 CORE_TEST_WAIT 放宽，找得出毛病的测试不受影响。 */
export const WAIT = Number(process.env.CORE_TEST_WAIT) || 30_000, most = (ms) => Math.max(ms, 3 * WAIT);

/** 测试完要收拾的，后来的先收：先关数据库，再删文件夹。测试工具自己是先登记的先做，Windows 上开着的文件删不掉。 */
const jobs = new WeakMap();
export function after(t, work) {
	if (!jobs.has(t)) { jobs.set(t, []); t.after(async () => { const bad = []; for (const one of jobs.get(t).reverse()) try { await one(); } catch (error) { bad.push(error); } if (bad.length > 0) throw bad[0]; }); }
	jobs.get(t).push(work);
}

export const M = (...names) => names.map((model) => ({ provider: 'test', model }));
/** 按任务说明里的 JSON 写文件的工程师：detail 是 {files, stuck, answer}。 */
export const plan = (issue) => { try { return JSON.parse(issue.detail); } catch { return {}; } };
export const coder = (hub, { approach = '按要求实现', note = '已完成，自测通过' } = {}) => async (s) => {
	const row = plan(hub().issue(s.issue));
	if (row.stuck) await s.call('give_up', { kind: 'missing', reason: row.stuck });
	if (row.answer) await s.call('answer', { text: row.answer });
	s.put(row.files ?? { [`src/i${s.issue}.mjs`]: `export const v = ${s.issue};\n` });
	await s.call('check');
	await s.call('finish', { approach, note });
};
/** 脚本明确确认本次集成；普通会话仍然只回复文字。 */
export const integrated = (s, summary = '没有缺口') => s.kind === 'integrate' ? s.call('approve_integration', { summary }) : summary;
export const approve = async (s) => { await s.call('verdict', { pass: true }); };
export const leaf = (id, files, more = {}) => ({ id, goal: 'G1', title: id, accept: '检查全部通过', detail: JSON.stringify(files ? { files } : {}), ...more });

/** 开一个项目。goals/leaves 直接以“人类已确认”的方式写入。language：人类用的语言，程序说给人类听的话按它来。 */
export async function project({ files, root = repo(files), leaves = [], goals = [{ id: 'G1', text: '示例目标' }], config = {}, agent, handoff, window, decide, qa = approve, pmo = integrated, agents = ['A'], qas = ['Q'], models = M('m1'), commands = COMMANDS, verified = true, autostart = true, clock, steps = {}, library = {}, vectors = null, language = 'zh', offer = '示例', changed, limit } = {}) {
	const trace = [], logs = [], roster = { pmo: { name: 'PMO', models: M('m1') }, agents: agents.map((name) => ({ name, models })), qas: qas.map((name) => ({ name, models: M('m1') })) };
	const scripts = { pmo, qa, handoff, window, decide };
	const engine = await Engine.open({ root, roster: () => roster, session: actor(scripts, trace), library: { transcript: transcriptOf(trace, steps), ...library }, vectors, config: { ...DEFAULTS, ...config }, language, now: clock?.now ?? Date.now, log: (row) => logs.push(row), changed, limit });
	const { hub } = engine;
	const p = { engine, hub, root, trace, logs, roster, scripts,
		id: (name) => p.hub.issueOf(name)?.id, st: (name) => { const row = p.hub.issueOf(name); return row ? row.status : p.hub.leaf(name)?.state; },
		main: (file) => { try { return git(root, 'show', `${engine.repo.main}:${file}`); } catch { return null; } },
		notices: (kind) => p.hub.list('notices', kind ? { kind } : {}),
		/** 把几张表清空，不用另开一个项目。 */
		wipe: (...tables) => { const db = new DatabaseSync(join(root, '.ai-team', 'hub.db')); try { for (const table of tables) db.exec(`delete from ${table}`); } finally { db.close(); } },
		until: (test, ms = 30_000) => until(p, test, ms), settle: (ms) => until(p, () => p.engine.idle, ms), close: () => p.engine.stop(),
		/** 停掉再重新打开，相当于断电重启。 */
		reopen: async () => { await p.engine.stop(); p.engine = await Engine.open({ root, roster: () => roster, session: actor(scripts, trace), library: { transcript: transcriptOf(trace, steps), ...library }, vectors, config: engine.config, language, now: clock?.now ?? Date.now, log: (row) => logs.push(row), changed, limit }); p.hub = p.engine.hub; p.engine.start(); } };
	scripts.agent = agent ?? coder(() => p.hub);
	if (commands) { hub.setCommands(commands); if (verified === 'real') { await engine.verifyCommands(); } else if (verified) hub.commandsVerified(true); }
	if (goals.length > 0 && leaves.length > 0) { const ok = hub.propose(offer, goals); hub.confirm(ok); hub.saveWbs({ goals: goals.map((goal) => goal.id), leaves, confirm: ok }); }
	if (autostart) engine.start();
	return p;
}

export async function until(p, test, ms = 30_000) {
	ms = Number(process.env.CORE_TEST_WAIT) || ms;
	const end = Date.now() + ms;
	for (;;) {
		const broken = p.trace.find((row) => row.error?.code === 'ERR_ASSERTION');      // 脚本里的断言失败要立刻报出来
		if (broken) throw broken.error;
		if (await test()) { await new Promise((resolve) => setImmediate(resolve)); if (await test()) return; }
		if (Date.now() > end) {
			const fails = p.logs.filter((row) => /fail/.test(row.ev)).slice(-3).map((row) => `${row.ev} ${row.name ?? row.tool} ${row.message}`);
			throw new Error(`等待超时。运行中：${p.engine.running.join(',') || '无'}\n${p.hub.list('issues').map((row) => JSON.stringify(row)).join('\n')}\n${fails.join('\n')}\n${p.trace.filter((row) => row.error).slice(-2).map((row) => row.error.stack).join('\n')}`);
		}
		await new Promise((resolve) => setTimeout(resolve, 15));
	}
}
export const refused = (work) => { try { work(); return null; } catch (error) { return error.message; } };
