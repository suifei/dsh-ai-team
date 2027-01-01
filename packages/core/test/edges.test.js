/** 平时走不到的岔路：宿主开不了会话、PMO 没答完、仓库或任务库打不开、命令输出特别长。走到了也要说得清楚，不能悄悄停住。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { sh } from '../lib/proc.js';
import { parseTests } from '../lib/counters.js';
import { integrated, git, leaf, project, repo } from './kit.js';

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
	const p = await project({ leaves: [leaf('a')], pmo: async (s) => { if (s.kind === 'integrate') { got.ok = await s.call('run_on_main', { command: 'node -e "console.log(require(\'fs\').readdirSync(\'src\').join()); require(\'fs\').writeFileSync(\'src/i1.mjs\', \'坏的\')"' }); got.bad = await s.call('run_on_main', { command: 'node -e "process.exit(3)"' }); got.git = await s.call('run_on_main', { command: 'git log' }); } return integrated(s); } });
	t.after(() => p.close()); await p.until(() => p.notices('delivered').length === 1); assert.match(got.ok, /^Succeeded\n[\s\S]*i1\.mjs/); assert.match(got.bad, /^Failed with exit code 3/); assert.match(got.git, /^git commands are disabled/); assert.match(p.main('src/i1.mjs'), /export const v = 1/);
});

test('命令输出特别长：开头和结尾都留着，中间省掉，不会把内存撑满', async () => {
	const { ok, output } = await sh(repo(), 'node -e "process.stdout.write(\'开头\\n\' + \'x\'.repeat(3000000) + \'\\n结尾\\n\')"'); assert.equal(ok, true); assert.match(output, /^开头\n/); assert.match(output, /\n结尾\n$/); assert.ok(output.length < 1_000_000, String(output.length));
});

test('认得出 Python unittest 的结果：失败、出错、跳过分得清，几段加在一起', () => {
	assert.deepEqual(parseTests('....\nRan 4 tests in 0.001s\n\nOK\n'), { passed: 4, failed: 0, names: [] });
	assert.deepEqual(parseTests('FAIL: test_sum (tests.test_a.Sum)\nRan 9 tests in 0.020s\n\nFAILED (failures=1, errors=2, skipped=1)\nRan 2 tests in 0.001s\n\nOK (skipped=1)\n'), { passed: 6, failed: 3, names: ['test_sum (tests.test_a.Sum)'] });
});
