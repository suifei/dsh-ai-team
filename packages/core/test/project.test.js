/** 宿主只和 Project 打交道：话送进去，要说的话拿出来。这里就是一个什么都没有的宿主，证明核心不靠任何别的软件。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Project } from '../index.js';
import { actor, approve, BASE, COMMANDS, git, leaf, M, put, repo, transcriptOf } from './kit.js';

/** 新目录，身份写在单独的 git 设置里，不碰用这台电脑的人的设置。 */
function folder(t, files = BASE, identity = '[user]\nname = 张三\nemail = zhang@example.com\n') {
	const home = mkdtempSync(join(tmpdir(), 'ai-team-core-')), root = join(home, 'proj'), before = process.env.GIT_CONFIG_GLOBAL;
	mkdirSync(root); put(root, files); writeFileSync(join(home, 'gitconfig'), identity); process.env.GIT_CONFIG_GLOBAL = join(home, 'gitconfig');
	t.after(() => { if (before === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = before; rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); });
	return { home, root };
}
const engineer = async (s) => { const { files } = JSON.parse(/^\{.*\}$/m.exec(s.brief)[0]); s.put(files); await s.call('check'); await s.call('finish', { approach: '按要求实现', note: '写好了' }); };
/** 收到要求就提案，确认以后写计划。 */
const planner = (leaves) => async (s) => {
	if (/The human has confirmed proposal/.test(s.brief)) { await s.call('set_commands', COMMANDS); await s.call('save_wbs', { goals: [{ id: 'G1' }], confirm: Number(/set confirm to (\d+)/.exec(s.brief)[1]), leaves }); return '开工了。'; }
	if (s.kind === 'talk' && !/Goal G1/.test(s.brief)) { await s.call('propose', { text: '方案：加两个常量', goals: [{ id: 'G1', text: '加两个常量' }] }); return ''; }
	s.step(); return s.kind === 'talk' ? '收到。' : '没有缺口。';
};
function desk(t, { root, home, pmo = async (s) => { s.step(); return '收到。'; }, agent = engineer, tell = () => {}, ...more }) {
	const trace = [], logs = [], said = [], d = { trace, logs, said };
	const make = (extra = {}) => new Project({ root, home, language: 'zh', session: actor({ pmo, agent, qa: approve }, trace), roster: () => ({ pmo: { name: 'PMO', models: M('m1') }, agents: [{ name: 'A', models: M('m1') }], qas: [{ name: 'Q', models: M('m1') }] }),
		library: { transcript: transcriptOf(trace) }, log: (row) => logs.push(row), tell: async (text, about) => { await tell(text, about); said.push({ text, ...about }); }, ...more, ...extra });
	d.project = make(); t.after(() => d.project.close());
	d.restart = async (extra) => { await d.project.close(); d.project = make(extra); await d.project.open(); };
	d.until = async (check, what) => { for (let n = 0; n < 1500; n += 1) { if (check()) return; const bad = trace.find((row) => row.error); if (bad) throw bad.error; await new Promise((resolve) => setTimeout(resolve, 20)); } assert.fail(`等不到：${what}\n${JSON.stringify({ said: said.map((row) => row.text), logs: logs.slice(-5) }, null, 1)}`); };
	d.heard = (text) => said.some((row) => row.text.includes(text));
	/** PMO 最近一次看到的对话。 */
	d.chat = () => /# The latest conversation\n([\s\S]*?)\n\n#/.exec(trace.findLast((row) => row.kind === 'talk')?.brief ?? '')?.[1].split('\n') ?? [];
	return d;
}

test('从一个普通文件夹走到交付，只靠这一个入口：建仓库、提案、说声“好”、开发、审查、交付；关掉重开，说过的不再说一遍', { timeout: 60_000 }, async (t) => {
	const place = folder(t), d = desk(t, { ...place, pmo: planner([leaf('a', { 'src/a.mjs': 'export {};\n' }), leaf('b', { 'src/b.mjs': 'export {};\n' }, { deps: ['a'] })]) }), { project } = d;
	assert.deepEqual(project.view(), { ready: false, paused: null, goals: [], tasks: [], agreements: [], proposal: null, sessions: [] });
	assert.equal(await project.open(), false); assert.match(d.said[0].text, /不是 git 仓库[\s\S]*4 个文件[\s\S]*- src\/core\.mjs[\s\S]*回复“创建仓库”/); assert.equal(d.said[0].setup, true);
	assert.equal(await project.say('加两个常量'), 'setup'); assert.match(d.said[1].text, /^已记下[\s\S]*创建仓库/); assert.equal(existsSync(join(place.root, '.git')), false, '人类没同意之前不创建仓库');
	assert.equal(await project.say('好，创建吧'), 'setup'); assert.equal(project.ready, true);
	await d.until(() => d.heard('回复“确认”'), '提案'); assert.deepEqual(d.chat(), ['chat 1, human: 加两个常量'], '建仓库的一问一答不交给 PMO');
	const view = project.view(); assert.equal(view.proposal.text, '方案：加两个常量'); assert.deepEqual(view.proposal.goals, [{ id: 'G1', text: '加两个常量' }]); assert.deepEqual(view.tasks, []);
	assert.equal(await project.say('确认'), 'confirmed'); await d.until(() => d.heard('全部目标已完成，可以验收'), '交付');
	const done = project.view(); assert.deepEqual(done.goals, [{ id: 'G1', text: '加两个常量', state: 'closed' }]); assert.deepEqual(done.tasks.map((row) => [row.id, row.number, row.status, row.owner, row.deps]), [['a', 1, 'done', 'A', []], ['b', 2, 'done', 'A', ['a']]]);
	assert.deepEqual(done.tasks[0].comments.map((row) => [row.role, row.member]), [['agent', 'A'], ['system', null]]); assert.match(done.tasks[0].comments[1].text, /^已合并到主分支/, '留言用人类的语言写');
	assert.deepEqual([...new Set(done.sessions.map((row) => row.member))].sort(), ['A', 'PMO', 'Q']); assert.ok(done.sessions.every((row) => !row.running && row.ref)); assert.deepEqual(project.load, { running: 0, limit: 8 });
	assert.ok(!d.said.some((row) => row.kind === 'delivered'), '“交付”只是信号，不用说给人类听');
	const told = d.said.length; await d.restart(); assert.equal(d.project.ready, true); await new Promise((resolve) => setTimeout(resolve, 200)); assert.equal(d.said.length, told); assert.equal(d.project.view().tasks.length, 2);
});

test('还不能开工的每一种情况：说清楚差什么、怎么办；弄好以后说一声就接着来，不用重启', { timeout: 60_000 }, async (t) => {
	const { home, root } = folder(t, {}, '[user]\nuseConfigOnly = true\n'), put_ = (text) => writeFileSync(join(home, 'gitconfig'), text), first = async (dir, more = {}) => { const d = desk(t, { root: dir, home, ...more }); await d.project.open(); return d; };
	assert.match((await first(join(home, '没有'))).said[0].text, /^项目目录 .*没有 不存在。处理好之后/); assert.match((await first(homedir())).said[0].text, existsSync(join(homedir(), '.git')) ? /./ : /太大了，不能整个建成一个项目的仓库/);
	const empty = await first(root); assert.match(empty.said[0].text, /不是 git 仓库/); await empty.project.close();
	git(root, 'init', '-q', '-b', 'main'); const d = await first(root); assert.match(d.said[0].text, /^git 还没有设置提交身份/); assert.equal(await d.project.say('设好了'), 'setup'); assert.match(d.said[1].text, /^已记下.*问题还没解决/, '没弄好就说没弄好');
	put_('[user]\nname = 张三\nemail = zhang@example.com\n'); await d.project.say('这回设好了'); assert.match(d.said[2].text, /^仓库还没有任何提交/); await d.project.say('行'); assert.equal(d.project.ready, true); assert.match(git(root, 'log', '--format=%an %s'), /张三 Initial commit/);
	mkdirSync(join(root, 'sub')); assert.match((await first(join(root, 'sub'))).said[0].text, /^项目目录在另一个仓库/);
	await d.until(() => d.chat().length > 0, 'PMO 看到之前的话'); assert.deepEqual(d.chat(), ['chat 1, human: 设好了', 'chat 2, human: 这回设好了']);
});

test('认不出主分支：问人类，怎么回答都认得；写进设置，原来的设置和注释都在；设置里写的分支不存在，也问', { timeout: 60_000 }, async (t) => {
	const { home } = folder(t), root = repo(BASE, { branch: 'develop' }), file = join(root, '.ai-team', 'config.yaml'); git(root, 'branch', 'feature/x'); git(root, 'branch', 'issue/7');
	put(root, { '.ai-team/config.yaml': '# 我们组的设置\nmain: gone   # 以前叫这个\nquota: 2\n' });
	const d = desk(t, { root, home }); await d.project.open(); assert.match(d.said[0].text, /^设置里写的主分支是 gone，但没有这个分支。现有分支：develop、feature\/x。/); assert.doesNotMatch(d.said[0].text, /issue/);
	await d.project.say('先做导出功能'); assert.match(d.said[1].text, /^已记下.*主分支的名字/); await d.project.say('用 develop 吧'); assert.equal(d.project.ready, true); assert.match(d.said[2].text, /^主分支用 develop，已经写进/);
	const text = readFileSync(file, 'utf8'); assert.match(text, /^# 我们组的设置\nmain: develop/); assert.match(text, /quota: 2/); assert.equal(d.project.load.limit, 8);
	await d.until(() => d.chat().length > 0, 'PMO'); assert.deepEqual(d.chat(), ['chat 1, human: 先做导出功能']);
});

test('设置写错、任务库坏了：说明原因，文件一个字节都不动；改好以后再说一句就能开工', { timeout: 30_000 }, async (t) => {
	const { home } = folder(t), root = repo(), file = join(root, '.ai-team', 'config.yaml'); put(root, { '.ai-team/config.yaml': 'quota: [2\n' });
	const d = desk(t, { root, home }); assert.equal(await d.project.open(), false); assert.match(d.said[0].text, /^团队没能开工：.*config\.yaml 不是正确的 YAML/);
	writeFileSync(file, 'loop: 3\n'); await d.project.say('改好了'); assert.match(d.said[1].text, /^团队没能开工：.*不认识的配置项 loop/); writeFileSync(file, 'quota: 2\n');
	const junk = '这不是数据库'.repeat(200); put(root, { '.ai-team/hub.db': junk }); await d.project.say('再试'); assert.match(d.said[2].text, /^团队没能开工：/); assert.equal(readFileSync(join(root, '.ai-team', 'hub.db'), 'utf8'), junk);
	rmSync(join(root, '.ai-team', 'hub.db')); await d.project.say('这回好了'); assert.equal(d.project.ready, true); await d.until(() => d.chat().length > 0, 'PMO'); assert.deepEqual(d.chat(), ['改好了', '再试', '这回好了'].map((text, n) => `chat ${n + 1}, human: ${text}`), '说过的话一句都不丢，先后也不乱');
});

test('程序说话用人类的语言：还没说过话看宿主，说过话看他说的；中途换了也跟着换', { timeout: 30_000 }, async (t) => {
	const { home, root } = folder(t), d = desk(t, { root, home, language: 'zh' }); await d.project.open(); assert.match(d.said[0].text, /项目目录不是 git 仓库/);
	await d.project.say('Build me a small to-do app'); assert.match(d.said[1].text, /^Noted\. I will take care of it once work starts\./); await d.project.say('yes, go ahead'); assert.equal(d.project.ready, true); await d.until(() => d.heard('The team rules are ready'), '英文的说明'); assert.equal(d.project.language, 'en');
	await d.project.halt(); await d.until(() => d.heard('Paused. No new work will start.'), '英文的暂停'); await d.project.say('继续吧'); await d.until(() => d.heard('已恢复运行。'), '改说中文'); assert.equal(d.project.language, 'zh');
});

test('宿主没接住的话再给一次，不会丢；没接住的时候后面的先等着，先后不乱', { timeout: 30_000 }, async (t) => {
	const { home } = folder(t), root = repo(); let broken = 3; const d = desk(t, { root, home, tell: async () => { if (broken-- > 0) throw new Error('界面还没起来'); } });
	await d.project.open(); await d.project.say('在吗'); await d.until(() => d.heard('收到。'), 'PMO 的回复'); assert.equal(d.logs.filter((row) => row.ev === 'core.tell.fail').length, 3); assert.match(d.said[0].text, /^团队守则写好了/); assert.deepEqual(d.said.map((row) => row.kind), ['team', 'reply']);
	// 说到一半关掉：等它说完再关，下次打开不重复
	let release; const hold = new Promise((resolve) => { release = resolve; }), slow = desk(t, { root, home, tell: () => hold }); await slow.project.open(); await slow.project.say('还在吗'); await slow.until(() => slow.trace.some((row) => row.ended), 'PMO 答完'); const closing = slow.project.close(); await new Promise((resolve) => setTimeout(resolve, 100)); release(); await closing;
	assert.equal(slow.said.length, 1); await slow.restart(); await new Promise((resolve) => setTimeout(resolve, 200)); assert.equal(slow.said.length, 1);
});

test('连着说几句，先后不乱；界面把目标又发一遍，不交给 PMO 两次；第一次接管时，以前的对话只当背景', { timeout: 60_000 }, async (t) => {
	const at = Date.now(), human = (text, more) => ({ who: 'human', text, at, ...more }), team = (text, more) => ({ who: 'team', text, at, ...more }), { home, root: bare } = folder(t);
	const seen = async (history, words = [], root = repo()) => { const d = desk(t, { root, home, history: () => history }); const opening = d.project.open(), said = words.map((text) => d.project.say(text)); await opening; await Promise.all(said); await d.until(() => d.trace.some((row) => row.ended), 'PMO'); await d.until(() => d.project.load.running === 0, '说完'); await d.project.close(); return d.chat(); };
	assert.deepEqual(await seen({}, ['一', '二', '三']), ['chat 1, human: 一', 'chat 2, human: 二', 'chat 3, human: 三']);
	assert.deepEqual(await seen({ goal: '做个相册' }), ['chat 1, human: Project goal: 做个相册']); assert.deepEqual(await seen({ goal: '做个相册' }, ['做个相册', '要能搜索']), ['chat 1, human: 做个相册', 'chat 2, human: 要能搜索']);
	assert.deepEqual(await seen({ goal: '做个相册', rows: [human('做个相册')] }, ['做个相册']), ['chat 1, human: 做个相册'], '对话里有、又直接送来的，只算一次');
	assert.deepEqual(await seen({ goal: '做个相册', rows: [human('以前的要求'), team('做完了'), human('好'), team('还有别的吗'), human('加个导出')], leftovers: ['没做完的'] }), ['chat 1, human: 以前的要求', 'chat 2, team: 做完了', 'chat 3, human: 好', 'chat 4, team: 还有别的吗', 'chat 5, program: Tasks that were not finished before. They were not carried over and are listed for reference only:', '- 没做完的', 'chat 6, human: 加个导出'], '平时说的“好”要留着；做过事的项目，目标不再当新要求');
	assert.deepEqual(await seen({ rows: [team('要不要建仓库？', { setup: true }), human('支持农历'), team('已记下', { setup: true }), human('创建仓库')] }), ['chat 1, human: 支持农历'], '开工前重启过：没人回应的话补回来，建仓库的一问一答不算');
	const old = desk(t, { root: repo(), home, history: () => ({ rows: [{ ...human('很久以前说的'), at: at - 3 * 86400_000 }], stopped: true }) }); await old.project.open(); assert.equal(old.project.paused, 'human', '本来停着的保持停着'); assert.equal(old.trace.length, 0); assert.equal(existsSync(join(bare, '.git')), false);
});

test('停和继续、歇下和接着做、关掉：什么时候点都行，还没开工也算数；宿主的回调出错，不影响干活', { timeout: 60_000 }, async (t) => {
	const { home, root } = folder(t), d = desk(t, { root, home, changed: () => { throw new Error('界面刷新失败'); }, history: () => { throw new Error('读不到'); } });
	await d.project.open(); await d.project.halt(); assert.equal(d.project.paused, 'human'); await d.project.say('做个小工具'); await d.project.say('创建仓库'); assert.equal(d.project.ready, true); assert.equal(d.project.paused, 'human'); assert.ok(!d.heard('已暂停'), '开工前就停着的，不用再说一遍');
	await d.until(() => d.heard('收到。'), '停着也要回应人类'); await d.project.proceed(); await d.project.proceed(); await d.until(() => d.heard('已恢复运行。'), '继续'); assert.equal(d.said.filter((row) => row.text === '已恢复运行。').length, 1); assert.ok(d.logs.some((row) => row.ev === 'core.changed.fail') && d.logs.some((row) => row.ev === 'core.history.fail'));
	await d.project.rest(); const runs = d.trace.length; await d.project.say('还在吗'); await new Promise((resolve) => setTimeout(resolve, 150)); assert.equal(d.trace.length, runs, '歇下以后不开会话'); assert.equal(d.project.view().ready, true, '还能看');
	await d.project.start(); await d.until(() => d.trace.length > runs, '接着做'); await d.project.close(); await d.project.close(); assert.equal(d.project.ready, false); assert.equal(await d.project.say('喂'), undefined); assert.deepEqual(d.project.view().tasks, []);
	const quick = desk(t, { root, home }), opening = quick.project.open(); await quick.project.close(); assert.equal(await opening, false, '还在打开就关掉'); const asleep = desk(t, { root, home }); void asleep.project.rest(); await asleep.project.open(); await asleep.project.say('有人吗'); await new Promise((resolve) => setTimeout(resolve, 150)); assert.equal(asleep.trace.length, 0, '归档的项目打开也不开工');
});

test('设置里给角色指定了模型，以设置为准；没指定的用宿主给的', { timeout: 30_000 }, async (t) => {
	const { home } = folder(t), root = repo(); put(root, { '.ai-team/config.yaml': 'roles:\n  pmo:\n    models:\n      - provider: other\n        model: 大模型\n' }); const d = desk(t, { root, home, pmo: planner([leaf('a', { 'src/a.mjs': 'export {};\n' })]) });
	await d.project.open(); await d.project.say('加常量'); await d.until(() => d.heard('回复“确认”'), '提案'); await d.project.say('确认'); await d.until(() => d.heard('可以验收'), '交付'); assert.deepEqual([...new Set(d.trace.map((row) => `${row.role} ${row.model}`))].sort(), ['agent m1', 'pmo 大模型', 'qa m1']);
});
