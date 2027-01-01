/** 调度的边角：两件事凑到一起、做到一半情况变了。平时很少碰到，碰到了不能记错、不能重复。 */
import test from 'node:test';
import assert from 'node:assert/strict';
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
	together(p.engine.repo, 'log', 2, count, () => new Error().stack.includes('#seeMain')); together(p.engine.repo, 'files', 2, count, (ref) => ref === p.hub.get('rules_head') && count.log >= 2);      // 先凑齐前一样，不然两处各等各的
	t.after(p.close); p.engine.start(); await p.until(() => p.st('a') === 'closed' && p.st('b') === 'closed' && p.engine.idle);
	assert.ok(count.log >= 2 && count.files >= 2, `没有凑到一起：${JSON.stringify(count)}`);
	assert.equal(p.logs.filter((row) => row.ev === 'core.main.outside').length, 1);
	assert.equal(heard.join('\n').split('缩进用制表符').length - 1, 1, heard.join('\n'));
});

for (const [name, what] of [['seeMain', '不会把程序自己的合并当成外来提交'], ['watchRules', '规则不会倒着再通知一遍']]) test(`刚看完主分支在哪，还没来得及比，正好合并完一条：手里的位置已经旧了，${what}`, async (t) => {
	const heard = []; let trying = false, held = 0;
	const p = await project({ files: { ...BASE, 'AGENTS.md': '缩进用两个空格\n' }, config: { poll_seconds: 0.2 }, agents: ['A', 'B'], leaves: [leaf('a', { 'src/a.mjs': 'export {};\n', 'AGENTS.md': '缩进用制表符\n' }), leaf('b', { 'src/b.mjs': 'export {};\n' })], autostart: false,
		agent: async (s) => { if (s.issue === p.id('b')) { await p.until(() => p.st('a') === 'closed' && p.hub.get('rules_head') === p.hub.get('known')); await wait(300); for (let n = 0; n < 2; n += 1) { s.step(); await s.call('main_log'); } heard.push(...s.notes); } await coder(() => p.hub)(s); } });
	const { repo, ci } = p.engine, head = repo.head.bind(repo), trial = ci.trial.bind(ci); t.after(p.close);
	ci.trial = async (...args) => { trying = true; await p.until(() => held > 0); return trial(...args); };      // 合并的人自己已经看过主分支了，这时候来看的是轮询
	repo.head = async (...args) => { const mine = trying && held === 0 && new Error().stack.includes(`#${name}`), sha = await head(...args); if (mine) { held += 1; await p.until(() => p.st('a') === 'closed' && p.hub.get('rules_head') !== sha); } return sha; };
	p.engine.start(); await p.until(() => p.st('a') === 'closed' && p.st('b') === 'closed' && p.engine.idle); await wait(100);
	assert.equal(held, 1); assert.deepEqual(p.logs.filter((row) => row.ev === 'core.main.outside'), []); assert.equal(p.hub.get('rules_head'), git(p.root, 'rev-parse', 'main').trim());
	assert.equal(heard.join('\n').split('缩进用制表符').length - 1, 1, heard.join('\n')); assert.doesNotMatch(heard.join('\n'), /两个空格/);
});

test('git 卡住的时候，看主分支不会一次一次叠上去；通了以后接着看', async (t) => {
	const p = await project({ autostart: false, config: { poll_seconds: 0.02 }, leaves: [] }), { repo } = p.engine, head = repo.head.bind(repo); let calls = 0, open; const stuck = new Promise((resolve) => { open = resolve; });
	repo.head = async (...args) => { calls += 1; await stuck; return head(...args); }; t.after(p.close); p.engine.start(); await wait(400); assert.equal(calls, 1);
	open(); await p.until(() => calls > 4);
});

test('写答复写到一半，任务取消或者改写了：这次会话马上放下，不算出错；改写过的从头写', async (t) => {
	const change = (p, action, set) => { const id = p.hub.propose('改', [{ id: 'G1', text: '示例目标，第二版' }]); p.hub.confirm(id); p.hub.pause({ confirm: id }); p.hub.saveWbs({ goals: ['G1'], confirm: id }); p.hub.resume({ changes: p.hub.list('issues').filter((row) => row.status !== 'closed').map((row) => ({ issue: row.id, ...row.id === 1 ? { action, note: '目标变了', set } : { action: 'keep' } })) }); };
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
		const id = p.hub.propose('改', [{ id: 'G1', text: '新的' }]); p.hub.confirm(id); p.hub.pause({ confirm: id }); p.hub.saveWbs({ goals: ['G1'], confirm: id }); p.hub.resume({ changes: [{ issue: 1, action: 'void', note: '不要了' }] });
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

for (const operation of ['head', 'catchUp']) test(`停工或关闭必须等已开始的后台仓库检查释放目录：${operation}`, async t => {
	const p = await project({autostart:false,goals:[],commands:null}), {repo}=p.engine;
	const entered=Promise.withResolvers(), release=Promise.withResolvers(), original=repo[operation].bind(repo), order=[];
	repo[operation]=async (...args)=>{ entered.resolve();await release.promise;const result=await original(...args);order.push('released');return result; };
	t.after(async()=>{release.resolve();await p.close();});p.engine.start();await entered.promise;
	const stopped=(operation==='head'?p.engine.rest():p.engine.stop()).then(()=>order.push('stopped'));
	await new Promise(done=>setImmediate(done));const before=[...order];release.resolve();await stopped;
	assert.deepEqual(before,[],'仓库检查尚在进行时，不能告诉宿主已经停好了');assert.deepEqual(order,['released','stopped']);
});
