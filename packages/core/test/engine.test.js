/** 调度的边角：两件事凑到一起、做到一半情况变了。平时很少碰到，碰到了不能记错、不能重复。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { inScope } from '../lib/scope.js';
import { approve, BASE, coder, COMMANDS, git, leaf, project, put } from './kit.js';

const wait = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** 仓库的一个动作，凑齐 n 处才一起放行，保证两处真的同时在看。一直凑不齐也会放行，count 里看得出来。 */
function together(target, name, n, count, when) {
	const run = target[name].bind(target); let open; const all = new Promise((resolve) => { open = resolve; });
	target[name] = async (...args) => { if (when(...args)) { count[name] = (count[name] ?? 0) + 1; if (count[name] >= n) open(); await Promise.race([all, new Promise((resolve) => { setTimeout(resolve, 15_000).unref(); })]); } return run(...args); };
}
const commit = (root, files, text = '人类提交') => { put(root, files); git(root, 'add', '-A'); git(root, 'commit', '-qm', text); };

test('试跑命令的时候 PMO 又换了一套：旧的结果不作数，新的自己再试；同一时间只试一次', async (t) => {
	const p = await project({ autostart: false, commands: { build: 'none', test: 'node -e "setTimeout(() => process.exit(1), 400)"', integration: 'none' }, verified: false });
	t.after(p.close);
	const first = p.engine.verifyCommands(); assert.equal(p.engine.verifyCommands(), first);
	p.hub.setCommands(COMMANDS); assert.equal((await first).ok, false); assert.equal(p.hub.get('commands_ok'), null, '不能把旧命令的失败记到新命令头上');
	assert.equal((await p.engine.verifyCommands()).ok, true); assert.equal(p.hub.get('commands_ok'), true);
});

test('主分支上出现人类自己的提交：轮询和合并同时看到，只记一次；正在做的人只被告知一次', async (t) => {
	const heard = [], count = {}, main = (s) => s.issue === p.id('a');
	const p = await project({ files: { ...BASE, 'AGENTS.md': '缩进用两个空格\n' }, config: { poll_seconds: 0.05 }, agents: ['A', 'B'], leaves: [leaf('a', { 'src/a.mjs': 'export {};\n' }), leaf('b', { 'src/b.mjs': 'export {};\n' })], autostart: false,
		agent: async (s) => {
			if (!main(s)) { await p.until(() => p.st('a') === 'closed'); await wait(200); for (let n = 0; n < 2; n += 1) { s.step(); await s.call('main_log'); } heard.push(...s.notes); }
			await coder(() => p.hub)(s);
		}, qa: async (s) => { if (main(s)) commit(p.root, { 'AGENTS.md': '缩进用制表符\n' }); await approve(s); } });
	together(p.engine.repo, 'log', 2, count, (which) => which?.from); together(p.engine.repo, 'files', 2, count, (ref) => ref === p.hub.get('rules_head') && count.log >= 2);      // 只算“从上次看到的地方起”的那种；先凑齐前一样，不然两处各等各的
	t.after(p.close); p.engine.start(); await p.until(() => p.st('a') === 'closed' && p.st('b') === 'closed' && p.engine.idle);
	assert.ok(count.log >= 2 && count.files >= 2, `没有凑到一起：${JSON.stringify(count)}`);
	assert.equal(p.logs.filter((row) => row.ev === 'core.main.outside').length, 1);
	assert.equal(heard.join('\n').split('缩进用制表符').length - 1, 1, heard.join('\n'));
});

test('git 卡住的时候，看主分支不会一次一次叠上去；通了以后接着看', async (t) => {
	const p = await project({ autostart: false, config: { poll_seconds: 0.02 }, leaves: [] }), { repo } = p.engine, head = repo.head.bind(repo); let calls = 0, open; const stuck = new Promise((resolve) => { open = resolve; });
	repo.head = async (...args) => { calls += 1; await stuck; return head(...args); }; t.after(p.close); p.engine.start(); await wait(400); assert.equal(calls, 1);
	open(); await p.until(() => calls > 4);
});

test('写答复写到一半，任务取消或者改写了：这次会话马上放下，不算出错；改写过的从头写', async (t) => {
	const change = (p, action, set) => { const id = p.hub.propose('改', [{ id: 'G1', text: '示例目标，第二版' }]); p.hub.confirm(id); p.hub.pause({ confirm: id }); p.hub.resume({ changes: p.hub.all("select id from issues where status!='closed'").map((row) => ({ issue: row.id, ...row.id === 1 ? { action, note: '目标变了', set } : { action: 'keep' } })) }); };
	for (const action of ['void', 'rewrite']) {
		const briefs = [], p = await project({ leaves: [leaf('查资料', null, { kind: 'reply', detail: '查清楚甲' })], agent: async (s) => {
			briefs.push(s.brief); if (briefs.length === 1) { change(p, action, action === 'rewrite' ? { detail: '改查乙' } : undefined); await s.wait(20_000); }
			await s.call('answer', { text: '乙是这样的' });
		}, qa: approve });
		t.after(p.close); await p.until(() => p.hub.issue(1)?.status === 'closed' && p.engine.idle);
		assert.equal(p.hub.issue(1).result, action === 'void' ? 'void' : 'done'); assert.equal(briefs.length, action === 'void' ? 1 : 2);
		assert.deepEqual(p.logs.filter((row) => row.ev === 'core.job.fail'), []); assert.equal(p.logs.find((row) => row.ev === 'core.issue').result, 'stale');
		if (action === 'rewrite') { assert.match(briefs[1], /改查乙/); assert.doesNotMatch(briefs[1], /查清楚甲/); }
	}
});

test('答案刚交，任务已经取消：不再送审', async (t) => {
	const p = await project({ leaves: [leaf('查资料', null, { kind: 'reply' })], agent: async (s) => {
		const id = p.hub.propose('改', [{ id: 'G1', text: '新的' }]); p.hub.confirm(id); p.hub.pause({ confirm: id }); p.hub.resume({ changes: [{ issue: 1, action: 'void', note: '不要了' }] });
		await s.call('answer', { text: '来晚了' });
	}, qa: async () => { assert.fail('不该送审'); } });
	t.after(p.close); await p.until(() => p.hub.issue(1)?.status === 'closed' && p.engine.idle);
	assert.equal(p.hub.issue(1).result, 'void'); assert.deepEqual(p.logs.filter((row) => row.ev === 'core.job.fail'), []);
});

test('还没改东西时看差异，说清楚没有改动；交出去的就是存下来的那一份', async (t) => {
	const seen = {};
	const p = await project({ leaves: [leaf('a', {})], agent: async (s) => {
		seen.empty = await s.call('diff'); s.put({ 'src/a.mjs': 'export const a = 1;\n' }); seen.diff = await s.call('diff'); await s.call('check');
		s.put({ 'src/a.mjs': 'export const a = 1; // 补一句说明\n' }); await s.call('finish', { approach: '新建文件', note: '好了' });
	}, qa: async (s) => { const issue = p.hub.issue(1); seen.same = issue.best === issue.head; await approve(s); } });
	t.after(p.close); await p.until(() => p.st('a') === 'closed');
	assert.match(seen.empty, /^No changes/); assert.match(seen.diff, /\+export const a = 1;/); assert.equal(seen.same, true); assert.match(p.main('src/a.mjs'), /补一句说明/);
});

test('允许改哪些文件：目录、文件、通配符各管各的，名字只是开头像的不算', () => {
	const table = [
		[['src/a'], ['src/a', 'src/a/x.js', 'src/a/b/c.js'], ['src/ab.mjs', 'src/a.js', 'x/src/a']], [['src/'], ['src/x.js', 'src/a/b.js'], ['src', 'srcs/x.js', 'lib/src/x.js']], [['./src/a.js'], ['src/a.js'], ['src/a.jsx', 'src/axjs']],
		[['src/*.js'], ['src/a.js'], ['src/a/b.js', 'src/a.jsx']], [['src/**'], ['src/a.js', 'src/a/b/c.js'], ['lib/a.js']], [['**/*.test.js'], ['a.test.js', 'x/y/a.test.js'], ['a.js']], [['src/?.js'], ['src/a.js'], ['src/ab.js', 'src//.js']],
		[['docs/a+b (1).md'], ['docs/a+b (1).md'], ['docs/aab 1.md']], [['a', 'b/'], ['a', 'b/c'], ['c']], [[], [], ['a']],
	];
	for (const [scope, yes, no] of table) { for (const file of yes) assert.equal(inScope(file, scope), true, `${scope} ${file}`); for (const file of no) assert.equal(inScope(file, scope), false, `${scope} ${file}`); }
});
