/** 平时走不到的岔路：宿主开不了会话、PMO 没答完、仓库或任务库打不开、命令输出特别长。走到了也要说得清楚，不能悄悄停住。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDshSession } from '../../lib/core/dsh.js';
import { sh } from '../../lib/core/proc.js';
import { parseTests } from '../../lib/core/score.js';
import { BASE, git, leaf, project, repo } from './kit.js';
import { desk } from './desk.js';

test('宿主开不了会话：算服务中断，原因带回来，不算工程师做不出来；人类叫停时算叫停', async () => {
	const open = (signal) => createDshSession({ service: (name) => name === 'agents' ? { create: async () => { throw new Error('会话数到上限'); } } : undefined })({ role: 'agent', issue: 1, cwd: '/', model: { provider: 'p', model: 'm' }, baseTools: [], tools: [], brief: '', system: '', signal });
	const failed = await open(); assert.equal(failed.ended, 'down'); assert.match(failed.error, /会话数到上限/);
	assert.equal((await open(AbortSignal.abort())).ended, 'aborted'); assert.equal((await createDshSession({ service: () => undefined })({ role: 'agent' })).ended, 'down');
});

test('PMO 没答完就结束了：人类看得到一句说明，知道要再说一次，不是没有回音', async (t) => {
	let turn = 0;
	const p = await project({ autostart: false, pmo: async (s) => { turn += 1; if (turn === 1) s.full(); if (turn === 2) throw new Error('接口返回 400'); return '听到了'; } }); t.after(() => p.close()); p.engine.start();
	for (const [n, want] of [[1, /没能处理完（回复超出了模型的上限）。请再说一次/], [2, /没能处理完（接口返回 400）/], [3, /^听到了$/]]) { p.engine.say(`第 ${n} 句`); await p.until(() => p.notices('reply').length === n); assert.match(p.notices('reply').at(-1).text, want); }
});

test('集成审查连续 3 次没做成：告诉人类，不会没完没了地重来', async (t) => {
	let tries = 0;
	const p = await project({ leaves: [leaf('a')], pmo: async (s) => { if (s.kind !== 'integrate') return '好的'; tries += 1; throw new Error('读不出结果'); } }); t.after(() => p.close());
	await p.until(() => p.notices('stalled').length > 0); assert.match(p.notices('stalled')[0].text, /集成审查连续 3 次没有完成：读不出结果。需要你看一下/); assert.equal(tries, 3); await p.settle(); assert.equal(tries, 3); assert.equal(p.st('a'), 'closed', '做完的任务不受影响');
});

test('PMO 在主分支的副本里试跑命令：看到的是合并后的现状，写坏了也不影响主分支，照样不许用 git', async (t) => {
	const got = {};
	const p = await project({ leaves: [leaf('a')], pmo: async (s) => { if (s.kind === 'integrate') { got.ok = await s.call('run_on_main', { command: 'node -e "console.log(require(\'fs\').readdirSync(\'src\').join()); require(\'fs\').writeFileSync(\'src/i1.mjs\', \'坏的\')"' }); got.bad = await s.call('run_on_main', { command: 'node -e "process.exit(3)"' }); got.git = await s.call('run_on_main', { command: 'git log' }); } return '没有缺口'; } });
	t.after(() => p.close()); await p.until(() => p.notices('delivered').length === 1); assert.match(got.ok, /^成功\n[\s\S]*i1\.mjs/); assert.match(got.bad, /^失败，退出码 3/); assert.match(got.git, /git 命令已禁用/); assert.match(p.main('src/i1.mjs'), /export const v = 1/);
});

test('命令输出特别长：开头和结尾都留着，中间省掉，不会把内存撑满', async () => {
	const { ok, output } = await sh(repo(), 'node -e "process.stdout.write(\'开头\\n\' + \'x\'.repeat(3000000) + \'\\n结尾\\n\')"'); assert.equal(ok, true); assert.match(output, /^开头\n/); assert.match(output, /\n结尾\n$/); assert.ok(output.length < 1_000_000, String(output.length));
});

test('认得出 Python unittest 的结果：失败、出错、跳过分得清，几段加在一起', () => {
	assert.deepEqual(parseTests('....\nRan 4 tests in 0.001s\n\nOK\n'), { passed: 4, failed: 0, names: [] });
	assert.deepEqual(parseTests('FAIL: test_sum (tests.test_a.Sum)\nRan 9 tests in 0.020s\n\nFAILED (failures=1, errors=2, skipped=1)\nRan 2 tests in 0.001s\n\nOK (skipped=1)\n'), { passed: 6, failed: 3, names: ['test_sum (tests.test_a.Sum)'] });
});

test('git 没设身份：不替人类编一个，说清楚要设什么；设好以后说一声就能开工', { timeout: 30_000 }, async (t) => {
	const d = await desk(t, { pmo: async () => '收到。' }, { prepare: (root, home) => { writeFileSync(join(home, 'gitconfig'), '[user]\nuseConfigOnly = true\n'); git(root, '-c', 'user.name=旧', '-c', 'user.email=old@example.com', 'commit', '-q', '--allow-empty', '-m', '再来一个'); } });
	await d.until(d.said('git 还没有设置提交身份，请先设置 user.name 和 user.email。处理好之后，在这里说一声'), '提示设置身份'); writeFileSync(join(d.home, 'gitconfig'), '[user]\nname = 张三\nemail = zhang@example.com\n');
	await d.send('stream.post', { body: '设好了' }); await d.until(d.said('收到。'), 'PMO 接着处理');
});

test('任务库坏了打不开：对话里说明原因，不是一直没有动静；原来的文件不动', { timeout: 30_000 }, async (t) => {
	const d = await desk(t, { pmo: async () => '收到。' }, { prepare: (root) => { mkdirSync(join(root, '.ai-team')); writeFileSync(join(root, '.ai-team', 'hub.db'), '这不是数据库'.repeat(200)); } });
	await d.until(d.said('团队没能开工：'), '说明原因'); assert.ok(existsSync(join(d.root, '.ai-team', 'hub.db')));
});
