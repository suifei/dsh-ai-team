/** 从测试命令的输出里数通过几个、失败几个。样本在 test-tools.json：大多数是真的把工具跑一遍录下来的，带 source 的照官方源码或文档写。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseTests } from '../lib/counters.js';

const SAMPLES = JSON.parse(readFileSync(new URL('./test-tools.json', import.meta.url), 'utf8'));
const count = (text) => { const { passed, failed } = parseTests(text); return `${passed}/${failed}`; };
const add = (a, b) => a === null || b === null ? null : a + b;

test('一百多种测试命令的输出，通过和失败的个数都数得对；工具自己没写的，就说不知道', () => {
	const wrong = SAMPLES.filter((row) => count(row.text) !== `${row.passed}/${row.failed}`).map((row) => `${row.tool}：该是 ${row.passed}/${row.failed}，数成 ${count(row.text)}`);
	assert.deepEqual(wrong, []);
	assert.ok(new Set(SAMPLES.map((row) => row.tool)).size >= 120);
	for (const row of SAMPLES.filter((row) => row.failed !== null && row.tool !== 'testng')) assert.equal(row.failed > 0, row.code !== 0, `${row.tool} 的样本自己对不上`);       // testng 有跳过的也不返回 0
});

test('换行符、颜色、前后夹着别的内容，都不影响', () => {
	const noise = ['> app@1.0.0 test', 'added 12 packages in 3s', 'listening on 127.0.0.1:3000', 'warning: 3 vulnerabilities found', 'src/a.js:12:5: unused variable', 'Total time: 2.31 s', '12 files changed, 40 insertions(+)', 'coverage: 87.5% of statements'].join('\n');
	const wrong = [];
	for (const { tool, text, passed, failed } of SAMPLES) for (const [how, value] of [['Windows 换行', text.replaceAll('\n', '\r\n')], ['带颜色', text.split('\n').map((line) => line && `\x1b[32m${line}\x1b[0m`).join('\n')], ['夹着别的', `${noise}\n${text}${noise}\n`]])
		if (count(value) !== `${passed}/${failed}`) wrong.push(`${tool}（${how}）：${count(value)}，该是 ${passed}/${failed}`);
	assert.deepEqual(wrong, []);
});

test('一次跑几个包的工具，每行前面都带着包名，照样数得出来', () => {
	const wrong = [], prefix = { turbo: '@acme/web:test: ', pnpm: 'packages/web test: ', concurrently: '[web] ', compose: 'web-1  | ' };
	for (const { tool, text, passed, failed } of SAMPLES.filter((row) => row.text.trim().split('\n').length >= 3 && !row.text.includes('\r') && !/^(?:turbo|pnpm|yarn|run-p|concurrently|wdio)/.test(row.tool))) for (const [how, label] of Object.entries(prefix)) {
		const value = text.replace(/\n$/, '').split('\n').map((line) => label + line).join('\n');
		if (count(value) !== `${passed}/${failed}`) wrong.push(`${tool}（${how}）：${count(value)}，该是 ${passed}/${failed}`);
	}
	assert.deepEqual(wrong, []);
});

test('哪些开头是包名：测试工具自己写的不算，要连着三行', () => {
	const body = ['# tests 3', '# pass 2', '# fail 1'], labelled = (label, rows = body) => rows.map((row) => `${label} ${row}`).join('\n');
	for (const label of ['web:test:', '//:test:', 'web:test:unit:', 'packages/a test:', '. test:', '[web]', '[test]', '[test:unit]', '[web]:', 'web-1  |', 'app |', 'passport:', 'info-service:', '[error-handling]', 'debugger:', 'failover test:']) assert.equal(count(labelled(label)), '2/1', label);
	for (const label of ['[INFO]', '[ERROR]', '[WARNING]', '[debug]', '[  FAILED  ]', '[ OK ]', '--- PASS:', '--- SKIP:', '# PASS:', 'FAILED:', 'Failures:', 'Passed:', 'Tests:', 'Tests run:', 'Tests Passed:', 'test result:', 'Suite result:', 'Cases:']) assert.equal(count(labelled(label)), 'null/null', label);
	assert.equal(count('web:test: # pass 2\nweb:test: # fail 1\n'), 'null/null', '只有两行，说不准'); assert.equal(count('a:test: x\nb:test: x\na:test: # pass 2\nb:test: # pass 3\na:test: x\n'), 'null/null', '隔着别的，不算连着');
	assert.equal(count(`${labelled('a:test:')}\n${labelled('b:test:')}\nb:test: x\na:test: x\n`), '4/2', '几个包各报各的');
});

test('一条命令先后跑两种工具，数加在一起', () => {
	// 写法是一家的，或者边跑边刷新的，接在一起分不清是几次
	const FAMILY = [/^(?:go test|gotestsum)/, /^(?:sbt|scalatest|utest|zio)/, /^mvn/, /^ava$/, /^hunit$/, /^testthat$/], family = (tool) => FAMILY.findIndex((pattern) => pattern.test(tool));
	const TAP = /^(?:ava --tap|bats|node --test --test-reporter=tap|tap|tape)$/, wrong = [];
	for (const a of SAMPLES) for (const b of SAMPLES) {
		if (a.failed === null || b.failed === null || (family(a.tool) >= 0 && family(a.tool) === family(b.tool))) continue;
		if (/^prove/.test(a.tool) && TAP.test(b.tool) || /^prove/.test(b.tool) && TAP.test(a.tool)) continue;
		const got = count(`${a.text}\n${b.text}`), want = `${add(a.passed, b.passed)}/${a.failed + b.failed}`;
		if (got !== want) wrong.push(`${a.tool} 接着 ${b.tool}：${got}，该是 ${want}`);
	}
	assert.deepEqual(wrong, []);
});

test('失败的测试叫什么，也认得出来；标题、跳过的、整套的名字不混进来', () => {
	const wrong = SAMPLES.filter((row) => JSON.stringify(parseTests(row.text).names) !== JSON.stringify(row.names ?? [])).map((row) => [row.tool, parseTests(row.text).names]);
	assert.deepEqual(wrong, []);
	assert.deepEqual(SAMPLES.filter((row) => row.names && row.failed === 0), [], '全过了，不该有失败的名字');
	for (const [text, names, why] of [
		['  ✘ [fail]: a › 算总价\n  ✘ [fail]: a › 打折 (3ms)\n', ['a › 算总价', 'a › 打折 (3ms)'], 'ava'], ['❯ 购物车 / 算总价\n\n❯ 购物车 / 打折\n', ['购物车 / 算总价', '购物车 / 打折'], 'japa'], ['    test_a ...  [OK]\n    test_b ... [FAIL]\n    test_c ... [ERROR]\n', ['test_b', 'test_c'], 'trial'], ['1/3 t:a FAIL 0.08s\n2/3 t:b TIMEOUT 30.01s\n3/3 t:c ERROR 0.01s\n', ['t:a', 't:b', 't:c'], 'meson'], ['\t  4 - a (Failed)\n\t  5 - b (Timeout)\n\t  6 - c (Not Run)\n', ['a', 'b', 'c'], 'ctest'],
		['  1) 购物车 算总价:\n     AssertionError\n  2) 购物车 打折:\n', ['购物车 算总价', '购物车 打折'], '名字可以是中文'], ['  1) a.spec.js:3:1 › pays ─────────\n', ['a.spec.js:3:1 › pays'], '后面的横线不要'], ['not ok 1 - a # time=3ms\nnot ok 2 - ---\nnot ok 3\n', ['a'], '没有名字的不列'],
		['Pending:\n\n  1) 以后再写\n     # No reason\n\nFailures:\n\n  1) 算总价\n\nFinished in 0.1 seconds\n2 examples, 1 failure, 1 pending\nPending:\n\n  1) 也是以后\n\nFinished in 0.1 seconds\n1 example, 0 failures, 1 pending\n', ['算总价'], '跳过的也编了号，不算'],
		['Pending:\n\n1) 以后再写\n  later\n\n3 specs, 0 failures, 1 pending spec\nFailures:\n1) 算总价\n', ['算总价'], 'jasmine 没有 Finished 那一行'],
	]) assert.deepEqual(parseTests(text).names, names, why);
	const many = parseTests(Array.from({ length: 80 }, (_, k) => `not ok ${k + 1} - 用例${k}`).join('\n'));
	assert.deepEqual([many.failed, many.names.length, many.names[0], many.names.at(-1)], [80, 50, '用例0', '用例49'], '太多了只列前 50 个');
});

test('数得对的细节：重试、预计会失败、只差一个字的写法', () => {
	for (const [text, want, why] of [
		['  1 failed\n    a.spec.js:3:1 › pays ────\n  2 flaky\n  1 skipped\n  5 passed (3.1s)\n', '7/1', 'playwright 重试以后过了的算过'],
		['Ran 5 tests in 0.010s\n\nOK (expected failures=2)\n', '3/0', '预计会失败的不算失败'], ['Ran 5 tests in 0.010s\n\nFAILED (unexpected successes=1)\n', '4/1', '没想到会通过的算失败'],
		['ℹ tests 5\nℹ pass 3\nℹ fail 1\nℹ cancelled 1\nℹ skipped 0\n', '3/2', '被取消的没有跑完，算失败'], ['=== 1 failed, 9 passed, 2 xfailed, 1 xpassed in 3723.40s (1:02:03) ===\n', '9/1', '跑得久的，后面还有时分秒'],
		['===== 3 errors in 0.10s =====\n', '0/3', '一个都没跑起来'], ['==== no tests ran in 0.00s ====\n', 'null/null', '一个测试都没有'],
		['Test Suites: 1 failed, 2 passed, 3 total\nTests:       7 passed, 7 total\n', '7/0', '有一个文件没跑起来，跑起来的都过了'], ['TAP version 13\nok 1 - a\nnot ok 2 - b # TODO later\nok 3 - c # SKIP no net\n1..3\n', '1/0', 'TODO 和 SKIP 都不算'],
		['--- FAIL: TestA (0.00s)\nFAIL\nFAIL\tt/a\t0.01s\nFAIL\tt/b [build failed]\nFAIL\n', 'null/null', '有的包没编译过，失败的个数不能拿来比'], ['7 tests completed, 1 failed\n', 'null/1', 'gradle 不提那些全过的模块'],
		['=== RUN   TestA\n--- FAIL: TestA (0.00s)\nFAIL\n', '0/1', '加了 -v 就知道一个都没过'], ['--- FAIL: TestA (0.00s)\nFAIL\nFAIL\tt/b [setup failed]\nFAIL\n', 'null/null', '有的包准备不起来，也一样'], ['=== RUN   TestA\n--- PASS: TestA (0.00s)\n--- PASS: TestB (0.00s)\n--- PASS: TestC (0.00s)\n--- FAIL: TestD (0.00s)\n--- FAIL: TestE (0.00s)\n--- FAIL: TestF (0.00s)\n', '3/3', '连着三行一样的开头，也不是包名'],
		['=== RUN   TestA\nSUCCESS! -- 3 Passed | 0 Failed | 0 Pending | 0 Skipped\n--- PASS: TestA (0.00s)\n=== RUN   TestB\nSUCCESS! -- 4 Passed | 0 Failed | 0 Pending | 0 Skipped\n--- PASS: TestB (0.00s)\n=== RUN   TestC\nFAIL! -- 1 Passed | 2 Failed | 0 Pending | 0 Skipped\n--- FAIL: TestC (0.00s)\n=== RUN   TestD\nFAIL! -- 0 Passed | 1 Failed | 0 Pending | 0 Skipped\n--- FAIL: TestD (0.00s)\n', '8/3', '几套 ginkgo，外面包着的那几个不算'],
		['  2 tests failed\n  1 lifecycle function failed\n  1 uncaught exception\n  2 unhandled rejections\n  1 test skipped\n', 'null/6', 'ava 没接住的异常也算失败'], ['  3 tests passed\n  1 uncaught exception\n', '3/1', '同上'],
		['  1 failed\n    a.spec.js:3:1 › pays ────\n  1 interrupted\n    a.spec.js:9:1 › ships ────\n  3 did not run\n  5 passed (3.1s)\n', '5/2', 'playwright 被打断的算失败'], ['  0 passing (3ms)\n  2 failing\n', '0/2', '一个都没过'],
		['# tests 5\n# pass 3\n# fail 1\n# cancelled 1\n# skipped 0\n', '3/2', '同样的，TAP 的写法'], ['TAP version 13\nok 1 - a\nnot ok 2 - b # SKIP no net\n1..2\n', '1/0', '跳过的写成 not ok 也不算失败'],
		['Ran 3 tests in 0.001s\n\nFAILED (failures=3)\n', '0/3', '一个都没过'], [`..FFFs\n${'='.repeat(70)}\nFAIL: test_c (a.A.test_c) (i=0)\n${'-'.repeat(70)}\nRan 3 tests in 0.001s\n\nFAILED (failures=3, skipped=1)\n`, '2/3', '一个测试里分三小项，每项失败都记一次，过了的那两个不能算没了'],
		[`....s\n${'-'.repeat(70)}\nRan 4 tests in 0.001s\n\nOK (skipped=1)\nRan 4 tests in 0.001s\n\nOK (skipped=1)\n`, '7/0', '两次运行各看各的记号：第二次没打印记号，只能照数字算'], ['Ran 5 tests in 0.010s\n\nPASSED (skips=1, expectedFailures=1, successes=3)\n', '3/0', 'trial 写明了通过几个'],
		['Failed!  - Failed:     1, Passed:     2, Skipped:     0, Total:     3, Duration: 8 ms - old.exe (net48)\n', '2/1', '编成 exe 的'], ['[error] Failed: Total 5, Failed 2, Errors 0, Passed 3\n', '3/2', 'sbt'], ['[error] Error: Total 5, Failed 1, Errors 1, Passed 3\n', '3/2', 'sbt 有出错的'],
		["Test Suite 'Selected tests' failed at 2026-12-31 06:13:21.814.\n\t Executed 5 tests, with 2 failures (0 unexpected) in 0.071 (0.072) seconds\n", '3/2', 'xctest 只跑挑出来的'], ['Ok:                3   \nFail:              1   \nUnexpected Pass:   1   \nSkipped:           2   \nTimeout:           1   \n', '3/3', 'meson 超时的算失败'], ['Ok:                3   \nFail:              0   ', '3/0', '最后没有换行'],
		['# TOTAL: 5\n# PASS:  3\n# SKIP:  0\n# XFAIL: 0\n# FAIL:  1\n# XPASS: 0\n# ERROR: 1\n', '3/2', 'automake 没跑成的也算'], ['Errors (ran nothing, 2 tests, 0 ran, 0 checks, 2 ignored, 0 filtered out, 0 ms)\n', '0/0', 'cpputest 一个都没跑'], ['Success! 3 passed, 0 failed.\n', '3/0', 'terraform'], ['Passing Tests         none\nFailing Tests         2\n', '0/2', 'GUT 的零写成 none'],
		...['3 skipped', '4 deselected', '5 xfailed', '1 xpassed'].map((what) => [`==== ${what} in 0.01s ====\n`, '0/0', `pytest 只有 ${what}：一个通过的都没有，不是“不知道”。不然把测试全标成“预计会失败”就混过去了`]), ['==== 2 warnings in 0.01s ====\n', 'null/null', '一个测试都没有，只有警告'], ['Tests: 3 more to write\n', 'null/null', '看着像汇总，其实不是'], [`${Array.from({ length: 100 }, (_, k) => `\rCases: 100  Tried: ${k}  Errors: 0  Failures: 0`).join('')}\rCases: 100  Tried: 100  Errors: 0  Failures: 2\n`, '98/2', '一行里刷新了一百次，只看最后一次'],
		['Tests: 3 passed, 3 total\nTests: 4 passed, 4 total\nTests: 1 failed, 4 passed, 5 total\n', '11/1', '只留汇总那几行，连着三行一样的开头也不是包名'], ['test result: ok. 3 passed; 0 failed\ntest result: ok. 4 passed; 0 failed\ntest result: FAILED. 1 passed; 2 failed\n', '8/2', '同上'],
		['Failed!  - Failed:     1, Passed:     2, Skipped:     0, Total:     3, Duration: 8 ms - a.dll (net8.0)\nPassed!  - Failed:     0, Passed:     4, Skipped:     1, Total:     5, Duration: 9 ms - b.dll (net8.0)\n', '6/1', '几个项目各打一行'],
		['Update 1: 3 of 4 done, 5 left - tool.exe (x64)\n', 'null/null', '四个数对不上，不是测试汇总'], ['AI_TEAM_RESULT passed=12 failed=3\n# pass 99\n', '12/3', '项目自己打印的一行，有它就只认它'], ['AI_TEAM_RESULT passed=2 failed=0\nAI_TEAM_RESULT passed=3 failed=1\n', '5/1', '自己打印了两行的，加在一起'], ['AI_TEAM_RESULT passed=0 failed=3\n', '0/3', '一个都没过'],
		['Done. AI_TEAM_RESULT passed=12 failed=3\n', 'null/null', '要单独一行'], ['', 'null/null', '什么都没有'], ['3 passing thoughts\n', '3/0', '认错了也只是一句话，不会出错'], [undefined, 'null/null', '没有输出'],
	]) assert.equal(count(text), want, why);
});

/** 自己用掉了多少 CPU 时间，毫秒。不看钟：机器忙的时候，钟走得再久也不是它慢。 */
const spent = (work) => { const from = process.cpuUsage(); work(); const { user, system } = process.cpuUsage(from); return (user + system) / 1000; };
test('输出再长、再怪也不会卡住', () => {
	const big = { 空行: '\n'.repeat(400_000), 空格加换行: ' \n'.repeat(200_000), 一行很长: 'a - '.repeat(200_000), 压缩过的代码: 'function(1,2,3,4)-x.dll ('.repeat(40_000), 很多短行: '    at run (a.js:1:2)\nnot a summary: 12 tests, but close\n'.repeat(12_000), 很多结果: 'ok 1 - a\n'.repeat(80_000), 只有数字: '  12\n'.repeat(120_000), 半截汇总: '1 test, '.repeat(60).concat('\n').repeat(1500), 冒号: '  a: 1\n'.repeat(90_000), 括号: '[a] [b] ('.repeat(50).concat('\n').repeat(2000) };
	for (const [name, text] of Object.entries(big)) { const ms = spent(() => parseTests(text)); assert.ok(ms < 1500, `${name}：${Math.round(ms)} 毫秒`); }
});
