/** 宿主只和 Project 打交道：话送进去，要说的话拿出来。这里就是一个什么都没有的宿主，证明核心不靠任何别的软件。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Project } from '../index.js';
import { integrated, actor, after, approve, BASE, COMMANDS, Down, git, leaf, M, most, put, repo, transcriptOf, untimed, WAIT } from './kit.js';

/** 新目录，身份写在单独的 git 设置里，不碰用这台电脑的人的设置。 */
function folder(t, files = BASE, identity = '[user]\nname = 张三\nemail = zhang@example.com\n') {
	const home = mkdtempSync(join(tmpdir(), 'ai-team-core-')), root = join(home, 'proj'), before = process.env.GIT_CONFIG_GLOBAL;
	mkdirSync(root); put(root, files); writeFileSync(join(home, 'gitconfig'), identity); process.env.GIT_CONFIG_GLOBAL = join(home, 'gitconfig');
	after(t, () => { if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = before; rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); });
	return { home, root };
}
const engineer = async (s) => { const { files } = JSON.parse(/^\{.*\}$/m.exec(s.brief)[0]); s.put(files); await s.call('check'); await s.call('finish', { approach: '按要求实现', note: '写好了' }); };
/** 收到要求就提案，确认以后写计划。 */
const planner = (leaves) => async (s) => {
	if (/The human has confirmed proposal/.test(s.brief)) { await s.call('set_commands', COMMANDS); await s.call('save_wbs', { goals: ['G1'], confirm: Number(/set confirm to (\d+)/.exec(s.brief)[1]), leaves }); return '开工了。'; }
	if (s.kind === 'talk' && !/Goal G1/.test(s.brief)) { await s.call('propose', { acceptance: [{ goal: 'G1', expect: '现有功能仍可用', verify: '重跑项目回归，全部通过', command: 'node tests/run.mjs' }], text: '方案：加两个常量', goals: [{ id: 'G1', text: '加两个常量' }] }); return ''; }
	s.step(); return s.kind === 'talk' ? '收到。' : integrated(s, '没有缺口。');
};
function desk(t, { root, home, pmo = async (s) => { s.step(); return '收到。'; }, agent = engineer, decide, tell = () => {}, ...more }) {
	const trace = [], logs = [], said = [], d = { trace, logs, said };
	const make = (extra = {}) => new Project({ root, home, language: 'zh', session: actor({ pmo, agent, qa: approve, decide }, trace), roster: () => ({ pmo: { name: 'PMO', models: M('m1') }, agents: [{ name: 'A', models: M('m1') }], qas: [{ name: 'Q', models: M('m1') }] }),
		library: { transcript: transcriptOf(trace) }, log: (row) => logs.push(row), tell: async (text, about) => { await tell(text, about); said.push({ text, ...about }); }, ...more, ...extra });
	/** 要说的话不耽误干活，会晚一点点到。等它到了再看。 */
	const calm = (project) => { for (const name of ['open', 'say']) { const run = project[name].bind(project); project[name] = async (...args) => { const out = await run(...args); await new Promise((resolve) => { setImmediate(resolve); }); return out; }; } return project; };
	d.project = calm(make()); after(t, () => d.project.close());
	d.restart = async (extra) => { await d.project.close(); d.project = calm(make(extra)); await d.project.open(); };
	d.until = async (check, what) => { for (let n = 0; n < WAIT / 20; n += 1) { if (check()) return; const bad = trace.find((row) => row.error); if (bad) throw bad.error; await new Promise((resolve) => setTimeout(resolve, 20)); } assert.fail(`等不到：${what}\n${JSON.stringify({ said: said.map((row) => row.text), logs: logs.slice(-5) }, null, 1)}`); };
	d.heard = (text) => said.some((row) => row.text.includes(text));
	/** PMO 最近一次看到的对话，它自己的“收到。”不算。哪几句还没答，在 queue.test.js 里核对。 */
	d.chat = () => (/# The latest conversation\n([\s\S]*?)\n\n#/.exec(untimed(trace.findLast((row) => row.kind === 'talk')?.brief ?? ''))?.[1] ?? '').replaceAll(', not answered yet:', ':').split('\n').filter((line) => line && !/, PMO: 收到。$|^\(The human’s messages are answered one by one\./.test(line));
	/** 说的话都答完了。 */
	d.answered = (what = 'PMO') => d.until(() => d.chat().length > 0 && d.project.view().queue.length === 0, what);
	return d;
}

test('从一个普通文件夹走到交付，只靠这一个入口：建仓库、提案、说声“好”、开发、审查、交付；关掉重开，说过的不再说一遍', { timeout: most(60_000) }, async (t) => {
	const place = folder(t), d = desk(t, { ...place, pmo: planner([leaf('a', { 'src/a.mjs': 'export {};\n' }), leaf('b', { 'src/b.mjs': 'export {};\n' }, { deps: ['a'] })]) }), { project } = d;
	assert.deepEqual(project.view(), { ready: false, paused: null, goals: [], tasks: [], agreements: [], proposal: null, waiting: [], queue: [], sessions: [] }); assert.deepEqual([project.task('a'), project.sessions()], [null, []]);
	assert.equal(await project.open(), false); assert.match(d.said[0].text, /不是 git 仓库[\s\S]*4 个文件[\s\S]*- src\/core\.mjs[\s\S]*回复“创建仓库”/); assert.equal(d.said[0].setup, true);
	assert.equal(await project.say('加两个常量'), 'setup'); assert.match(d.said[1].text, /^已记下[\s\S]*创建仓库/); assert.equal(existsSync(join(place.root, '.git')), false, '人类没同意之前不创建仓库');
	assert.equal(await project.say('好，创建吧'), 'setup'); assert.equal(project.ready, true);
	await d.until(() => d.heard('回复“确认”'), '提案'); assert.deepEqual(d.chat(), ['chat 1, human: 加两个常量'], '建仓库的一问一答不交给 PMO');
	const view = project.view(), asked = d.said.at(-1); assert.deepEqual(view.waiting.map(({ id, kind, proposal, issue }) => [id, kind, proposal, issue]), [[asked.id, 'proposal', 1, null]]); assert.equal(asked.kind, 'proposal'); assert.equal(view.proposal.text, '方案：加两个常量'); assert.deepEqual(view.proposal.goals, [{ id: 'G1', text: '加两个常量' }]); assert.deepEqual(view.tasks, []);
	assert.equal(await project.say('确认'), 'confirmed'); await d.until(() => d.heard('全部目标已完成，可以验收'), '交付');
	const done = project.view(); assert.deepEqual(done.waiting, []); assert.deepEqual(done.goals.map(({ at, ...row }) => [row, at >= view.proposal.at]), [[{ id: 'G1', text: '加两个常量', state: 'closed' }, true]]); assert.deepEqual(done.tasks.map((row) => [row.id, row.number, row.status, row.owner, row.deps]), [['a', 1, 'done', 'A', []], ['b', 2, 'done', 'A', ['a']]]);
	assert.deepEqual(done.tasks[0].comments.map((row) => [row.role, row.member]), [['agent', 'A'], ['system', null]]); assert.match(done.tasks[0].comments[1].text, /^已合并到主分支/, '留言用人类的语言写');
	const one = project.task('a'), all = project.sessions(), sum = (rows, key) => rows.reduce((n, row) => n + row[key], 0); assert.deepEqual(one.history.map((row) => row.step), ['published', 'claimed', 'submitted', 'approved', 'merged']); assert.deepEqual([one.approved, one.tries, one.stuck, one.round], ['Q', 1, null, 0]); assert.ok(git(place.root, 'merge-base', '--is-ancestor', one.commit, 'HEAD') === '');
	assert.deepEqual(one.attempts.map((row) => [row.n, row.verdict, row.approach, row.after, row.current]), [[1, 'solved', '按要求实现', '全部通过（1 个测试）', true]]); assert.deepEqual(one.sessions.map((row) => [row.member, row.kind, row.task, row.outcome]), [['Q', 'review', 'a', 'done'], ['A', 'code', 'a', 'done']]); assert.ok(one.claimed >= one.created && one.closed >= one.claimed);
	assert.equal(all.length, d.trace.length); assert.ok(all.every((row) => row.ref) && all.some((row) => row.task === null)); assert.equal(sum(all, 'steps'), sum(d.trace, 'steps')); assert.equal(sum(all.filter((row) => row.task === 'a'), 'input'), sum(one.sessions, 'input'));
	assert.deepEqual([...new Set(done.sessions.map((row) => row.member))].sort(), ['A', 'PMO', 'Q']); assert.ok(done.sessions.every((row) => !row.running && row.ref)); assert.deepEqual(project.load, { running: 0, limit: 8, max: 8 });
	assert.ok(!d.said.some((row) => row.kind === 'delivered'), '“交付”只是信号，不用说给人类听');
	const told = d.said.length; await d.restart(); assert.equal(d.project.ready, true); await new Promise((resolve) => setTimeout(resolve, 200)); assert.equal(d.said.length, told); assert.equal(d.project.view().tasks.length, 2);
});

test('还不能开工的每一种情况：说清楚差什么、怎么办；弄好以后说一声就接着来，不用重启', { timeout: most(60_000) }, async (t) => {
	const { home, root } = folder(t, {}, '[user]\nuseConfigOnly = true\n'), put_ = (text) => writeFileSync(join(home, 'gitconfig'), text), first = async (dir, more = {}) => { const d = desk(t, { root: dir, home, ...more }); await d.project.open(); return d; };
	assert.match((await first(join(home, '没有'))).said[0].text, /^项目目录 .*没有 不存在。处理好之后/); assert.match((await first(homedir())).said[0].text, existsSync(join(homedir(), '.git')) ? /./ : /太大了，不能整个建成一个项目的仓库/);
	const empty = await first(root); assert.match(empty.said[0].text, /^git 还没有设置提交身份/, '建仓库要提交一次，没有身份建不成，所以先说这个'); await empty.project.close();
	git(root, 'init', '-q', '-b', 'main'); const d = await first(root); assert.match(d.said[0].text, /^git 还没有设置提交身份/); assert.equal(await d.project.say('设好了'), 'setup'); assert.match(d.said[1].text, /^已记下.*问题还没解决/, '没弄好就说没弄好');
	put_('[user]\nname = 张三\nemail = zhang@example.com\n'); await d.project.say('这回设好了'); assert.match(d.said[2].text, /^仓库还没有任何提交/); await d.project.say('行'); assert.equal(d.project.ready, true); assert.match(git(root, 'log', '--format=%an %s'), /张三 Initial commit/);
	mkdirSync(join(root, 'sub')); assert.match((await first(join(root, 'sub'))).said[0].text, /^项目目录在另一个仓库/);
	git(root, 'worktree', 'add', '-q', '-b', '另一条', join(home, '另一个目录')); assert.match((await first(join(home, '另一个目录'))).said[0].text, /^主分支 main 正在另一个目录 .*proj 里开着/);
	const bad = join(home, '坏的'); mkdirSync(bad); writeFileSync(join(bad, '.git'), 'gitdir: /没有这个地方\n'); assert.match((await first(bad)).said[0].text, /^仓库在，但是 git 用不了。git 的原话：\n.*(?:not a git repository|does not point to a valid repository)[\s\S]*处理好之后/);
	await d.answered('PMO 看到之前的话'); assert.deepEqual(d.chat(), ['chat 1, human: 设好了', 'chat 2, human: 这回设好了']);
});

test('问过要不要建仓库以后，人类自己建好了：再说一声“好”就开工，他没提交的东西不替他提交；打不开时说明原因', { timeout: most(30_000) }, async (t) => {
	const { home } = folder(t);
	for (const broken of [false, true]) {
		const root = join(home, broken ? 'b' : 'a'); mkdirSync(root); put(root, BASE); const d = desk(t, { root, home }); await d.project.open(); assert.match(d.said[0].text, /回复“创建仓库”/);
		git(root, 'init', '-q', '-b', 'main'); git(root, 'add', 'src'); git(root, 'commit', '-qm', '我自己建的'); put(root, { '草稿.txt': '还没想好', ...broken ? { '.ai-team/hub.db': '坏的'.repeat(500) } : {} });
		await d.project.say('好'); if (broken) await d.project.say('好');
		assert.equal(d.project.ready, !broken); assert.equal(git(root, 'log', '--reverse', '--format=%s').split('\n')[0], '我自己建的'); assert.doesNotMatch(git(root, 'log', '--all', '--name-only', '--format=%s'), /草稿|Initial commit/); assert.match(git(root, 'status', '--porcelain'), /草稿/);
		if (broken) assert.deepEqual(d.said.slice(1).map((row) => row.text.slice(0, 7)), ['团队没能开工：', '团队没能开工：'], '只说出了什么错'); assert.equal(d.logs.filter((row) => row.ev === 'core.open').length, broken ? 0 : 1);
	}
});

test('认不出主分支：问人类，怎么回答都认得；写进设置，原来的设置和注释都在；设置里写的分支不存在，也问', { timeout: most(60_000) }, async (t) => {
	const { home } = folder(t), root = repo(BASE, { branch: 'develop' }), file = join(root, '.ai-team', 'config.yaml'); git(root, 'branch', 'feature/x'); git(root, 'branch', 'issue/7');
	put(root, { '.ai-team/config.yaml': '# 我们组的设置\nmain: gone   # 以前叫这个\nquota: 2\n' });
	const d = desk(t, { root, home }); await d.project.open(); assert.match(d.said[0].text, /^设置里写的主分支是 gone，但没有这个分支。现有分支：develop、feature\/x。/); assert.doesNotMatch(d.said[0].text, /issue/);
	await d.project.say('先做导出功能'); assert.match(d.said[1].text, /^已记下.*主分支的名字/); await d.project.say('用 develop 吧'); assert.equal(d.project.ready, true); assert.match(d.said[2].text, /^主分支用 develop，已经写进/);
	const text = readFileSync(file, 'utf8'); assert.match(text, /^# 我们组的设置\nmain: develop/); assert.match(text, /quota: 2/); assert.equal(d.project.load.limit, 8);
	await d.until(() => d.chat().length > 0, 'PMO'); assert.deepEqual(d.chat(), ['chat 1, human: 先做导出功能']);
});

test('开工前的问答，词表没认出来的问一次模型：建不建仓库、哪个是主分支；没答上来、没有成员、宿主不让开会话，都照没认出来办，话留给 PMO', { timeout: most(60_000) }, async (t) => {
	const { home } = folder(t), book = { 芝麻开门: 'create', 木头人: 'no', 月亮真圆: 'other', 有年头的那条: 'trunk', 新的那条: 'none of these' }, decide = async ({ message }) => book[message] ?? '说不好', asked = (d) => (d.trace.choices ?? []).map((row) => row.message);
	const make = async (name, more = {}, branches = []) => { const root = join(home, name); mkdirSync(root); put(root, BASE); if (branches.length > 0) { git(root, 'init', '-q', '-b', branches[0]); git(root, 'add', '-A'); git(root, 'commit', '-qm', '起点'); for (const branch of branches.slice(1)) git(root, 'branch', branch); } const d = desk(t, { root, home, decide, ...more }); await d.project.open(); return d; };
	const d = await make('a'); for (const text of ['木头人', '月亮真圆', '不好说']) { assert.equal(await d.project.say(text), 'setup'); assert.equal(d.project.ready, false, text); assert.match(d.said.at(-1).text, /^已记下[\s\S]*创建仓库/); }
	await d.project.say('芝麻开门'); assert.equal(d.project.ready, true); assert.deepEqual(asked(d), ['木头人', '月亮真圆', '不好说', '芝麻开门']); assert.match(git(join(home, 'a'), 'log', '--format=%s'), /Initial commit/); await d.answered(); assert.deepEqual(d.chat(), ['chat 1, human: 木头人', 'chat 2, human: 月亮真圆', 'chat 3, human: 不好说'], '回答程序的那句不交给 PMO');
	const plain = await make('b'); await plain.project.say('好'); assert.equal(plain.project.ready, true); assert.deepEqual(asked(plain), [], '词表认得的不问');
	const m = await make('c', {}, ['trunk', 'develop']); assert.match(m.said[0].text, /trunk[\s\S]*develop|develop[\s\S]*trunk/); await m.project.say('新的那条'); assert.equal(m.project.ready, false); await m.project.say('有年头的那条'); assert.equal(m.project.ready, true); assert.match(readFileSync(join(home, 'c', '.ai-team', 'config.yaml'), 'utf8'), /main: trunk/);
	const [row] = m.trace.choices; assert.deepEqual(Object.keys(row.criteria), ['develop', 'trunk', 'none of these']); assert.match(row.instructions, /main branch/);
	for (const [name, more, n] of [['d', { roster: () => ({ pmo: null, agents: [], qas: [] }) }, 0], ['e', { held: () => true }, 0], ['f', { decide: async () => { throw new Down('503'); } }, 1]]) { const off = await make(name, more); await off.project.say('芝麻开门'); assert.equal(off.project.ready, false, name); assert.equal(asked(off).length, n, name); assert.match(off.said.at(-1).text, /^已记下/); }
});

test('设置写错、任务库坏了：说明原因，文件一个字节都不动；改好以后再说一句就能开工', { timeout: most(30_000) }, async (t) => {
	const { home } = folder(t), root = repo(), file = join(root, '.ai-team', 'config.yaml'); put(root, { '.ai-team/config.yaml': 'quota: [2\n' });
	const d = desk(t, { root, home }); assert.equal(await d.project.open(), false); assert.match(d.said[0].text, /^团队没能开工：.*config\.yaml 不是正确的 YAML/);
	writeFileSync(file, 'loop: 3\n'); await d.project.say('改好了'); assert.match(d.said[1].text, /^团队没能开工：.*不认识的配置项 loop/); writeFileSync(file, 'quota: 2\n');
	const junk = '这不是数据库'.repeat(200); put(root, { '.ai-team/hub.db': junk }); await d.project.say('再试'); assert.match(d.said[2].text, /^团队没能开工：/); assert.equal(readFileSync(join(root, '.ai-team', 'hub.db'), 'utf8'), junk);
	rmSync(join(root, '.ai-team', 'hub.db')); await d.project.say('这回好了'); assert.equal(d.project.ready, true); await d.answered(); assert.deepEqual(d.chat(), ['改好了', '再试', '这回好了'].map((text, n) => `chat ${n + 1}, human: ${text}`), '说过的话一句都不丢，先后也不乱');
});

test('同一个项目不能让两个程序一起带：后来的说清楚，不碰任何东西；先来的关掉以后，说一声就接上，刚才说的话都在', { timeout: most(30_000) }, async (t) => {
	const { home } = folder(t), root = repo(), one = desk(t, { root, home }), two = desk(t, { root, home }); await one.project.open(); await one.project.say('先做导出'); await one.until(() => one.chat().length > 0, 'PMO');
	assert.equal(await two.project.open(), false); assert.match(two.said[0].text, /^团队没能开工：这个项目正由另一个程序（或者另一个窗口）带着/); assert.equal(await two.project.say('再做导入'), 'failed'); assert.equal(two.trace.length, 0); assert.equal(one.project.view().ready, true);
	await one.project.close(); await two.project.say('那边关掉了'); assert.equal(two.project.ready, true); await two.answered(); assert.deepEqual(two.chat().filter((row) => row.includes('human')).map((row) => row.split(': ')[1]), ['先做导出', '再做导入', '那边关掉了']);
});

test('程序说话用人类的语言：还没说过话看宿主，说过话看他说的；中途换了也跟着换', { timeout: most(30_000) }, async (t) => {
	const { home, root } = folder(t), d = desk(t, { root, home, language: 'zh' }); await d.project.open(); assert.match(d.said[0].text, /项目目录不是 git 仓库/);
	await d.project.say('Build me a small to-do app'); assert.match(d.said[1].text, /^Noted\. I will take care of it once work starts\./); await d.project.say('yes, go ahead'); assert.equal(d.project.ready, true); await d.until(() => d.heard('The team rules are ready'), '英文的说明'); assert.equal(d.project.language, 'en');
	await d.project.halt(); await d.until(() => d.heard('Paused. No new work will start.'), '英文的暂停'); await d.project.say('继续吧'); await d.until(() => d.heard('已恢复运行。'), '改说中文'); assert.equal(d.project.language, 'zh');
});

test('宿主没接住的话再给一次，不会丢；没接住的时候后面的先等着，先后不乱', { timeout: most(30_000) }, async (t) => {
	const { home } = folder(t), root = repo(); let broken = 3; const d = desk(t, { root, home, tell: async () => { if (broken-- > 0) throw new Error('界面还没起来'); } });
	await d.project.open(); await d.project.say('在吗'); await d.until(() => d.heard('收到。'), 'PMO 的回复'); assert.equal(d.logs.filter((row) => row.ev === 'core.tell.fail').length, 3); assert.match(d.said[0].text, /^团队守则写好了/); assert.deepEqual(d.said.map((row) => row.kind), ['team', 'reply']);
	// 说到一半关掉：等它说完再关，下次打开不重复
	await d.project.close();
	let release; const hold = new Promise((resolve) => { release = resolve; }), slow = desk(t, { root, home, tell: () => hold }); await slow.project.open(); await slow.project.say('还在吗'); await slow.until(() => slow.trace.some((row) => row.ended), 'PMO 答完'); const closing = slow.project.close(); await new Promise((resolve) => setTimeout(resolve, 100)); release(); await closing;
	assert.equal(slow.said.length, 1); await slow.restart(); await new Promise((resolve) => setTimeout(resolve, 200)); assert.equal(slow.said.length, 1);
});

test('宿主的界面卡住了，或者正等着 say 返回才显示下一句：活照干，话照收，关也关得掉；没接住的下次打开再说', { timeout: most(30_000) }, async (t) => {
	const { home, root: bare } = folder(t), root = repo(), order = []; let showing = Promise.resolve();
	// 有的软件收话和显示排在同一个队里：say 没返回，显示就排不上
	const d = desk(t, { root: bare, home, tell: (text) => showing.then(() => { order.push(text.slice(0, 5)); }) }), type = (text) => { showing = d.project.say(text); return showing; }; showing = d.project.open(); await showing;
	await type('加两个常量'); await type('好'); assert.equal(d.project.ready, true); await d.until(() => d.heard('收到。'), 'PMO 的回复'); assert.deepEqual(order, ['项目目录不', '已记下，开', '团队守则写', '收到。']);
	const stuck = desk(t, { root, home, tell: () => new Promise(() => {}) }); await stuck.project.open(); assert.equal(await stuck.project.say('在吗'), 'heard'); assert.equal(await stuck.project.say('停'), 'paused'); await stuck.until(() => stuck.trace.some((row) => row.ended), 'PMO 照样在答'); const at = Date.now(); await stuck.project.close(); assert.ok(Date.now() - at < 8000);
	const next = desk(t, { root, home }); await next.project.open(); await next.until(() => next.heard('收到。') && next.heard('已暂停'), '没接住的话');
});

test('连着说几句，先后不乱；界面把目标又发一遍，不交给 PMO 两次；第一次接管时，以前的对话只当背景', { timeout: most(60_000) }, async (t) => {
	const at = Date.now(), human = (text, more) => ({ who: 'human', text, at, ...more }), team = (text, more) => ({ who: 'team', text, at, ...more }), { home, root: bare } = folder(t);
	const seen = async (history, words = [], root = repo()) => { const d = desk(t, { root, home, history: () => history }); const opening = d.project.open(), said = words.map((text) => d.project.say(text)); await opening; await Promise.all(said); await d.answered(); await d.until(() => d.project.load.running === 0, '说完'); await d.project.close(); return d.chat(); };
	assert.deepEqual(await seen({}, ['一', '二', '三']), ['chat 1, human: 一', 'chat 2, human: 二', 'chat 3, human: 三']);
	assert.deepEqual(await seen({ goal: '做个相册' }), ['chat 1, human: Project goal: 做个相册']); assert.deepEqual(await seen({ goal: '做个相册' }, ['做个相册', '要能搜索']), ['chat 1, human: 做个相册', 'chat 2, human: 要能搜索']);
	assert.deepEqual(await seen({ goal: '做个相册', rows: [human('做个相册')] }, ['做个相册']), ['chat 1, human: 做个相册'], '对话里有、又直接送来的，只算一次');
	assert.deepEqual(await seen({ goal: '做个相册', rows: [human('以前的要求'), team('做完了'), human('好'), team('还有别的吗'), human('加个导出')], leftovers: ['没做完的'] }), ['chat 1, human: 以前的要求', 'chat 2, team: 做完了', 'chat 3, human: 好', 'chat 4, team: 还有别的吗', 'chat 5, program: Tasks that were not finished before. They were not carried over and are listed for reference only:', '- 没做完的', 'chat 6, human: 加个导出'], '平时说的“好”要留着；做过事的项目，目标不再当新要求');
	assert.deepEqual(await seen({ rows: [team('要不要建仓库？', { setup: true }), human('支持农历'), team('已记下', { setup: true }), human('创建仓库')] }), ['chat 1, human: 支持农历'], '开工前重启过：没人回应的话补回来，建仓库的一问一答不算');
	const old = desk(t, { root: repo(), home, history: () => ({ rows: [{ ...human('很久以前说的'), at: at - 3 * 86400_000 }], stopped: true }) }); await old.project.open(); assert.equal(old.project.paused, 'human', '本来停着的保持停着'); assert.equal(old.trace.length, 0); assert.equal(existsSync(join(bare, '.git')), false);
});

test('排着队的话，界面看得到、挑得出：先后、轮到没有、宿主自己的编号和附件；挑一句立即发送，撤回一句；回复写明答的是哪几句', { timeout: most(30_000) }, async (t) => {
	const { home } = folder(t), root = repo(), file = { type: 'file', name: '数据.csv', from: '宿主自己的' }; let go; const wait = new Promise((resolve) => { go = resolve; }), queue = () => d.project.view().queue.map(({ text, state }) => `${text} ${state}`);
	const d = desk(t, { root, home, pmo: async (s) => { if (d.trace.length === 1) { await wait; await s.call('read_memory', {}); assert.match(untimed(s.notes[0]), /chat 3, human: 三/); } s.step(); return `答${d.trace.length}`; } }); await d.project.open(); assert.equal(await d.project.sendNow(1), false); assert.equal(await d.project.withdraw(1), false);
	assert.equal(await d.project.say('一', { ref: '甲' }), 'heard'); await d.until(() => d.trace.length === 1, 'PMO'); assert.equal(await d.project.say('二', { files: [file] }), 'queued'); assert.equal(await d.project.say('三', { ref: '丙' }), 'queued'); await d.project.say('四'); assert.equal(await d.project.say('五', { ref: '戊', now: true }), 'heard');
	assert.deepEqual(queue(), ['一 working', '五 now', '二 waiting', '三 waiting', '四 waiting']); const [, , second, third, fourth] = d.project.view().queue; assert.deepEqual({ ...second, at: 0 }, { id: 2, ref: null, text: '二', files: [file], at: 0, state: 'waiting' }); assert.ok(second.at > 0); assert.equal(third.ref, '丙');
	assert.equal(await d.project.sendNow(third.id), true); assert.equal(await d.project.withdraw(fourth.id), true); assert.equal(await d.project.withdraw(fourth.id), false); assert.deepEqual(queue(), ['一 working', '三 now', '五 now', '二 waiting']); go(); await d.until(() => d.heard('答2'), '回复');
	assert.deepEqual(d.said.filter((row) => row.kind === 'reply').map(({ text, answers }) => [text, answers]), [['答1', ['甲', '丙', '戊']], ['答2', [2]]]); assert.deepEqual(d.project.view().queue, []); assert.doesNotMatch(d.chat().join(), /四/); await d.project.halt(); await d.until(() => d.heard('已暂停'), '暂停'); assert.equal('answers' in d.said.at(-1), false, '程序自己说的，没有回答谁');
});

test('停和继续、歇下和接着做、关掉：什么时候点都行，还没开工也算数；宿主的回调出错，不影响干活', { timeout: most(60_000) }, async (t) => {
	const { home, root } = folder(t), d = desk(t, { root, home, changed: () => { throw new Error('界面刷新失败'); }, history: () => { throw new Error('读不到'); } });
	await d.project.open(); await d.project.halt(); assert.equal(d.project.paused, 'human'); await d.project.say('做个小工具'); await d.project.say('创建仓库'); assert.equal(d.project.ready, true); assert.equal(d.project.paused, 'human'); assert.ok(!d.heard('已暂停'), '开工前就停着的，不用再说一遍');
	await d.until(() => d.heard('收到。'), '停着也要回应人类'); await d.project.proceed(); await d.project.proceed(); await d.until(() => d.heard('已恢复运行。'), '继续'); assert.equal(d.said.filter((row) => row.text === '已恢复运行。').length, 1); assert.ok(d.logs.some((row) => row.ev === 'core.changed.fail') && d.logs.some((row) => row.ev === 'core.history.fail'));
	await d.project.rest(); const runs = d.trace.length; await d.project.say('还在吗'); await new Promise((resolve) => setTimeout(resolve, 150)); assert.equal(d.trace.length, runs, '歇下以后不开会话'); assert.equal(d.project.view().ready, true, '还能看');
	await d.project.start(); await d.until(() => d.trace.length > runs, '接着做'); await d.project.close(); await d.project.close(); assert.equal(d.project.ready, false); assert.equal(await d.project.say('喂'), undefined); assert.deepEqual(d.project.view().tasks, []);
	const quick = desk(t, { root, home }), opening = quick.project.open(); await quick.project.close(); assert.equal(await opening, false, '还在打开就关掉'); const asleep = desk(t, { root, home }); void asleep.project.rest(); await asleep.project.open(); await asleep.project.say('有人吗'); await new Promise((resolve) => setTimeout(resolve, 150)); assert.equal(asleep.trace.length, 0, '归档的项目打开也不开工');
});

test('设置里给角色指定了模型，以设置为准；没指定的用宿主给的；没写服务商，就用成员平时那个', { timeout: most(30_000) }, async (t) => {
	const { home } = folder(t), root = repo(); put(root, { '.ai-team/config.yaml': 'roles:\n  pmo:\n    models:\n      - provider: other\n        model: 大模型\n  qa:\n    models:\n      - model: 细心的\n' }); const d = desk(t, { root, home, pmo: planner([leaf('a', { 'src/a.mjs': 'export {};\n' })]) });
	await d.project.open(); await d.project.say('加常量'); await d.until(() => d.heard('回复“确认”'), '提案'); await d.project.say('确认'); await d.until(() => d.heard('可以验收'), '交付'); assert.deepEqual([...new Set(d.trace.map((row) => `${row.role} ${row.provider} ${row.model}`))].sort(), ['agent test m1', 'pmo other 大模型', 'qa test 细心的']);
});

const previous = [
	{ number: 2, title: '导入书签', state: 'done', text: '原来的格式是 JSON', time: 1700000000000 },
	{ number: 5, title: '导出书签', state: 'open', text: '上次还差 CSV 表头', time: 1700000000100 },
	{ number: 8, title: '备选', state: 'cancelled', text: '不再需要' },
];
const earlier = () => previous;
test('旧项目：没提交的先问，看过以后又改了就重新问；任务、讨论可查，接着编号，重开不重复导入也不自己开工', async (t) => {
	const root = repo(), { home } = folder(t), seen = [], plan = planner([leaf('T1', { 'src/new.mjs': 'export const n = 1;\n' })]);
	put(root, { 'old.txt': 'old' });
	const d = desk(t, { root, home, library: { earlier }, history: () => ({ goal: '旧的项目目标' }), pmo: async (s) => {
		if (!seen.length) for (const id of ['', '#2', 'task 5', '任务 8']) seen.push(await s.call('read_memory', { id }));
		return plan(s);
	} });
	assert.equal(await d.project.open(), false); const first = d.project.view().waiting[0]; assert.deepEqual(first.options, ['提交', '直接开工']); assert.match(first.text, /old.txt/);
	await d.project.say('先不要提交'); assert.equal(d.project.ready, false); assert.equal(git(root, 'rev-list', '--count', 'HEAD'), '1');
	put(root, { 'new.txt': 'new' }); await d.project.say('提交'); const changed = d.project.view().waiting[0]; assert.notEqual(changed.id, first.id); assert.match(changed.text, /new.txt/); assert.equal(git(root, 'rev-list', '--count', 'HEAD'), '1');
	await d.restart(); assert.equal(d.project.ready, false); await d.project.say('提交'); assert.equal(d.project.ready, true); assert.equal(git(root, 'show', 'HEAD:old.txt'), 'old');
	assert.equal(d.trace.length, 0); assert.equal(d.project.view().waiting.length, 1); assert.match(d.project.view().waiting[0].text, /#5 导出书签/);
	await d.restart(); assert.equal(d.said.filter(r => r.kind === 'question').length, 1); assert.equal(d.trace.length, 0);
	await d.project.say('接着做'); await d.until(() => d.project.view().proposal, '新方案'); assert.match(seen[0], /#5.*导出书签/); assert.match(seen[1], /原来的格式是 JSON/); assert.match(seen[2], /not carried over/); assert.match(seen[2], /上次还差 CSV 表头/); assert.match(seen[3], /cancelled/);
	await d.project.say('确认提案 #1'); await d.until(() => d.project.view().tasks[0]?.number, '发布第一条'); assert.equal(d.project.view().tasks[0].number, 9);
});

test('接管时可以跳过提交；开着另一分支先选，选完才知道哪些文件能收', async (t) => {
	const root = repo(), { home } = folder(t); git(root, 'checkout', '-qb', 'dev'); put(root, { 'draft.txt': 'private' });
	const d = desk(t, { root, home, library: { earlier } }); assert.equal(await d.project.open(), false); assert.deepEqual(d.project.view().waiting[0].options.sort(), ['dev', 'main']);
	await d.project.say('dev'); assert.deepEqual(d.project.view().waiting[0].options, ['提交', '直接开工']); await d.project.say('直接开工'); assert.equal(d.project.ready, true);
	assert.equal(git(root, 'rev-list', '--count', 'dev'), '1'); assert.match(git(root, 'status', '--porcelain'), /draft.txt/); assert.equal(d.trace.length, 0);
});

test('旧集成分支：按问过的提交试合并，有冲突不改两边，没有冲突才前进；已合入的不再问', async (t) => {
	const { home } = folder(t);
	for (const bad of [true, false]) {
		const root = repo(), branch = 'older/integration'; git(root, 'checkout', '-qb', branch); put(root, { 'README.md': 'old team\n' }); git(root, 'commit', '-qam', 'old'); git(root, 'checkout', '-q', 'main');
		if (bad) { put(root, { 'README.md': 'my code\n' }); git(root, 'commit', '-qam', 'mine'); }
		const before = git(root, 'rev-parse', 'HEAD'), old = git(root, 'rev-parse', branch), d = desk(t, { root, home, library: { earlier }, history: () => ({ branch }) });
		assert.equal(await d.project.open(), false); assert.deepEqual(d.project.view().waiting[0].options, ['合并', '直接开工']); await d.project.say('合并'); assert.equal(git(root, 'rev-parse', branch), old);
		if (bad) { assert.equal(d.project.ready, false); assert.match(d.project.view().waiting[0].text, /冲突[\s\S]*README.md/); assert.equal(git(root, 'rev-parse', 'HEAD'), before); await d.project.say('直接开工'); }
		assert.equal(d.project.ready, true); assert.equal(readFileSync(join(root,'README.md'),'utf8'), bad ? 'my code\n' : 'old team\n'); await d.restart(); assert.equal(d.project.ready, true);
	}
});

test('模型把“只提交其中两个文件”误判为提交，或者用户点的是上一份清单：都不动仓库', async (t) => {
	const { home } = folder(t), root = repo(), d = desk(t, { root, home, library: { earlier }, decide: () => 'commit' }); put(root, { draft: 'v1' });
	await d.project.open(); await d.project.say('只提交其中两个文件'); assert.equal(d.project.ready, false); assert.equal(git(root, 'rev-list', '--count', 'HEAD'), '1');
	put(root, { draft: 'v2' }); await Promise.all([d.project.say('提交'), d.project.say('提交')]); assert.equal(d.project.ready, false); assert.equal(git(root, 'rev-list', '--count', 'HEAD'), '1');
});

test('带引号、引用前缀或限制条件的提交与合并不是授权，原样点按钮才办理', async t => {
	const {home}=folder(t);
	for(const action of ['提交','合并']) {
		const root=repo(), branch='previous'; if(action==='提交') put(root,{file:'uncommitted'});
		else { git(root,'checkout','-qb',branch); git(root,'commit','-qm','previous','--allow-empty'); git(root,'checkout','-q','main'); }
		const d=desk(t,{root,home,library:{earlier},history:()=>({branch}),decide:()=>action==='提交'?'commit':'merge'}); const before=git(root,'rev-parse','HEAD'); await d.project.open();
		for(const text of [`“${action}”`,`> ${action}`,`\`${action}\``,`${action}前先等一下`]) { await d.project.say(text); assert.equal(git(root,'rev-parse','HEAD'),before,text); assert.equal(d.project.ready,false); }
		await d.project.say(action); assert.equal(d.project.ready,true); assert.notEqual(git(root,'rev-parse','HEAD'),before);
	}
});

test('旧任务不吞掉准备期间的新要求：重启恢复宿主编号、顺序和附件，接管过程只入队一次', async t => {
	const { home }=folder(t),at=Date.now(),files=[{type:'file',name:'a.txt'}];
	for(const tasks of [previous.slice(0,1),previous]) {
		const root=repo(); put(root,{draft:'old'});const rows=[{who:'human',at,text:'已派过的旧任务',ref:'old'}, {who:'team',at,text:'是否提交',setup:true}, {who:'human',at,text:'新要求',ref:'new1',files},{who:'team',at,text:'已记下',setup:true},{who:'human',at,text:'新要求',ref:'new2'}];
		const d=desk(t,{root,home,library:{earlier:()=>tasks},history:()=>({rows}),held:()=>true});await d.project.open();await d.project.say('直接开工'); await d.restart();
		assert.deepEqual(d.project.view().queue.map(r=>[r.ref,r.text,r.files]),[['new1','新要求',files],['new2','新要求',[]]]);
	}
});

test('首次建仓：引用和代码块不是授权，即便模型误判为同意也不修改文件', async t => {
	const {home,root}=folder(t),d=desk(t,{home,root,decide:()=> 'create'});await d.project.open();
	for(const text of ['> 创建仓库','“创建仓库”','`git init`','```\ncreate repository\n```','「创建仓库」','> create repository']) {
		await d.project.say(text);assert.equal(existsSync(join(root,'.git')),false,text);assert.equal(d.project.ready,false);
	}
	assert.equal(d.trace.choices?.length??0,0);await d.project.say('创建仓库');assert.equal(d.project.ready,true);
});

test('已经接管后重新选分支：重启补收待办而不重放选分支操作，按原编号去重', async t => {
	const {home}=folder(t),root=repo(),rows=[],d=desk(t,{home,root,held:()=>true,history:()=>({rows})});await d.project.open();
	put(root,{'.ai-team/config.yaml':'main: absent\n'}); await d.restart();assert.equal(d.project.ready,false);
	const at=Date.now();rows.push({who:'team',text:'选择分支',at,setup:true,options:['main']},{who:'human',text:'增加 CSV 导出',at,pending:true,ref:'new'});
	await d.project.say('增加 CSV 导出',{ref:'new'});await d.restart();rows.push({who:'human',text:'main',at,pending:true,ref:'choice'});await d.project.say('main',{ref:'choice'});
	for(let n=0;n<2;n++) {assert.deepEqual(d.project.view().queue.map(r=>[r.ref,r.text]),[['new','增加 CSV 导出']]);await d.restart();}
});

test('等待提交时说接着做，不能在重启后套用建仓授权词表丢掉这句指令', async t => {
	const {home}=folder(t),root=repo(),at=Date.now();put(root,{draft:'draft'});
	const rows=[{who:'team',text:'提交吗',at,setup:true,options:['提交','直接开工']},{who:'human',text:'接着做',at,ref:'keep',pending:true}];
	const d=desk(t,{home,root,library:{earlier},history:()=>({rows}),held:()=>true});await d.project.open();await d.project.say('直接开工');
	assert.deepEqual(d.project.view().queue.map(row=>row.text),['接着做']);
});
