/**
 * 从测试命令的输出里读出：通过几个，失败几个，失败的叫什么。
 * 每一条都照工具真实的输出核对过，样本和来源在 test/test-tools.json。认不出来就说不知道，不猜。
 */

/** 汇总里的说法。没写通过几个的，用总数减；连总数都没写，就是一个都没有通过。 */
const WORDS = {
	passed: 'pass(?:es|ed|ing)?|succe(?:eded|ss(?:es|ful)?)',
	failed: 'fail(?:ed|ures?|ing|s)?|errors?|errored|cancelled|interrupted',
	skipped: 'skip(?:ped|s)?|pendings?|ignored|omissions?|incomplete|todo|deselected|xfailed|xpassed',
	total: 'total|(?:doc)?tests?(?: run)?|properties|property|specs?|examples?|runs|scenarios?',
};
const ANY = Object.entries(WORDS).map(([kind, words]) => `(?<${kind}>${words})`).join('|');
/** 数字在前：“2 failed”“4 tests passed”“1 pending spec”。数字在后：“Failures: 2”“pass 4”。 */
const BEFORE = new RegExp(`(?<n>\\d+) +(?:(?:tests?|scenarios?) +)?(?:${ANY})\\b`, 'gi'), AFTER = new RegExp(`\\b(?:${ANY})[ \\t:=\\]]+(?<n>\\d+)`, 'gi');
const num = (value) => Number.parseInt(value, 10) || 0;

const plus = (rows) => rows.length === 0 ? null : rows.reduce((sum, row) => ({ passed: sum.passed + row.passed, failed: sum.failed + row.failed }));
/** 一种汇总，可以出现好几次：几个包各打一段，加在一起。 */
const lines = (pattern, form) => (text) => plus([...text.matchAll(pattern)].map(([block]) => {
	const sum = {};
	for (const { groups } of block.matchAll(form)) for (const kind of Object.keys(WORDS)) if (groups[kind]) sum[kind] = (sum[kind] ?? 0) + num(groups.n);
	return Object.keys(sum).length === 0 ? null : { passed: sum.passed ?? Math.max(0, (sum.total ?? 0) - (sum.failed ?? 0) - (sum.skipped ?? 0)), failed: sum.failed ?? 0 };
}).filter(Boolean));
/** 写法特别的，自己说怎么数：(每一处的各个数字) => [通过, 失败]。 */
const each = (pattern, count) => (text) => plus([...text.matchAll(pattern)].map((m) => count(...m.slice(1))).filter(Boolean).map(([passed, failed]) => ({ passed: Math.max(0, passed), failed })));
/** 有失败才写汇总的，没出事的那些包一个字都不提：通过几个只能算不知道。 */
const partial = (read, unless = null) => (text) => { const row = read(text); return row && !unless?.test(text) ? { ...row, passed: null } : row; };
/** 边跑边刷新的，只有最后一次算数。 */
const last = (pattern, count) => (text) => { const m = [...text.matchAll(pattern)].at(-1), row = m && count(...m.slice(1)); return row ? { passed: row[0], failed: row[1] } : null; };
/** dotnet 按系统的语言写，每种语言的词都不同，只有顺序是固定的。四个数对得上才算。 */
const ordered = (failed, passed, skipped, total) => num(failed) + num(passed) + num(skipped) === num(total) ? [num(passed), num(failed)] : null;
const howMany = (text, pattern) => text.match(pattern)?.length ?? 0;

/** 项目自己打印的一行，有它就只认它。 */
const OWN = each(/^AI_TEAM_RESULT passed=(\d+) failed=(\d+)$/gm, (passed, failed) => [num(passed), num(failed)]);
/** 同一次运行会打出好几种汇总的，只认最前面的那种。 */
const either = (...forms) => (text) => forms.reduce((row, read) => row ?? read(text), null);
/** 各种工具的汇总。认出几种就加几种：一条命令可以先后跑几种工具。 */
const TOOLS = [
	// ---- 各种语言都用的：TAP
	lines(/^ℹ (?:pass|fail|cancelled) +\d+$/gm, AFTER),                                                                  // node --test
	(text) => /^Files=\d+, Tests=\d+/m.test(text) ? plus([{ passed: [...text.matchAll(/^Files=\d+, Tests=(\d+)/gm)].reduce((sum, m) => sum + num(m[1]), 0), failed: 0 }, ...[...text.matchAll(/^Failed (\d+)\/\d+ subtests/gm)].map((m) => ({ passed: -num(m[1]), failed: num(m[1]) }))])      // prove
		: plus(text.split(/^(?=TAP version \d+$|1\.\.\d+\n(?:not )?ok\b)/m).map(either(                                  // 几份 TAP 接在一起的，一份一份地数
			lines(/^# (?:pass|fail|cancelled) +\d+$/gm, AFTER), lines(/^# \{ total: .*\}$/gm, AFTER),                    // node --test 的 TAP、tape；tap
			(part) => { const failed = howMany(part, /^not ok \d+\b(?!.*# (?:todo|skip)\b)/gim), passed = howMany(part, /^ok \d+\b(?!.*# skip\b)/gim); return failed + passed > 0 ? { passed, failed } : null; },      // 没有汇总的
		)).filter(Boolean)),
	// ---- JavaScript
	lines(/^ *Tests:? +\d+ [a-z]+\b.*$/gm, BEFORE),                                                                      // jest、vitest、japa，还有 PHP 的 pest
	lines(/^ *\d+ (?:passing|failing)\b.*$/gm, BEFORE), lines(/^ +(?:passing|failing): +\d+$/gm, AFTER),         // mocha、cypress、wdio；tap-spec
	lines(/^ {2}\d+ (?:passed|failed|interrupted|flaky)(?: \([\d.]+\w+\))?$/gm, new RegExp(BEFORE.source.replace('(?<passed>', '(?<passed>flaky|'), 'gi')),      // playwright：重试以后过了的算过
	each(/^ (?:(\d+) passed|(\d+)\/(\d+) failed) \((?:\d+h )?(?:\d+m )?\d+s\)$/gm, (all, failed, total) => all ? [num(all), 0] : [num(total) - num(failed), num(failed)]),      // testcafe
	lines(/^.* \d+\/\d+ test files \| \d+ passed, \d+ failed.*$/gm, BEFORE),                                              // web-test-runner
	lines(/^TOTAL: \d+ (?:SUCCESS|FAILED)\b.*$/gm, BEFORE),                                                              // karma
	lines(/^ *\d+ (?:pass|fail)$/gm, BEFORE),                                                                            // bun
	(text) => {                                                                                                          // ava：有失败的时候，不写通过几个
		const row = each(/^ +(\d+) (tests? passed|(?:tests?|lifecycle functions?) failed|uncaught exceptions?|unhandled rejections?)$/gm, (n, what) => what.endsWith('passed') ? [num(n), 0] : [0, num(n)])(text);
		return row && { ...row, passed: row.passed || null };
	},
	each(/^ *Total: +(\d+)\n *Passed: +(\d+)\n *Skipped: +\d+$/gm, (total, passed) => [num(passed), num(total) - num(passed)]),      // uvu：总数不含跳过的
	each(/^(\d+) tests complete\b.*$/gm, (passed) => [num(passed), 0]), each(/^(\d+) (?:out )?of (\d+) tests failed\b.*$/gm, (failed, total) => [num(total) - num(failed), num(failed)]),      // lab；后一种还有 Haskell 的 tasty
	lines(/^(?:ok|FAILED) \| \d+ passed\b.*$/gm, BEFORE),                                                                // deno
	// ---- “6 examples, 2 failures, 1 pending”这一类：rspec、minitest、test-unit、jasmine、bats、exunit、robot、hspec、crystal、shellspec、conftest
	lines(/^(?:\d+ [a-z]+, )*\d+ (?:tests?|specs?|examples?|runs), (?:\d+ assertions?, )?\d+ (?:passed|failures?)\b.*[^.\n]$/gm, BEFORE),
	// ---- Python，还有写法跟着 unittest 的 shunit2
	lines(/^(?:=+ )?\d+ (?:passed|failed|errors?|skipped|deselected|xfailed|xpassed)\b.* in [\d.:]+s\b.*$/gm, BEFORE),      // pytest
	(text) => {                                                                                                          // unittest、nose2、django、trial
		let from = 0;
		return plus([...text.matchAll(/^Ran (\d+) tests?(?: in [\d.]+s?|\.)\n+(?:OK|PASSED|FAILED)(?: \((.*)\))?$/gm)].map((m) => {
			const of = (...keys) => keys.reduce((sum, key) => sum + num(new RegExp(`(?:^|, ?)${key}=(\\d+)`).exec(m[2] ?? '')?.[1]), 0), before = text.slice(from, m.index);
			const failed = of('failures', 'errors', 'unexpected successes', 'unexpectedSuccesses'), skipped = of('skipped', 'skips'), sure = num(m[1]) - failed - skipped - of('expected failures', 'expectedFailures');      // 预计会失败的不算失败，没想到会通过的算
			from = m.index;
			// 跳过的算不算在“Ran”里，各个版本不一样；一个测试里分几小项的，每一小项失败都记一次。看得见每个测试的记号时，至少有那么多个通过
			const marks = [...before.matchAll(/^([.sFExu]+)\n(?:={70}|-{70})$/gm)].at(-1)?.[1] ?? '', seen = marks.split('.').length - 1 || howMany(before, /^\w+ \([\w.]+\) \.\.\. ok$/gm);
			return { passed: of('successes') || Math.max(0, sure, seen), failed };
		}));
	},
	// ---- Rust、Go
	lines(/^test result: .*$/gm, BEFORE), lines(/^ +Summary \[.*$/gm, BEFORE),                                           // cargo test；cargo nextest
	either(
		lines(/^DONE \d+ tests?\b.*$/gm, BEFORE),                                                                       // gotestsum
		(text) => {                                                                                                      // go test：不加 -v 只写失败的，通过几个就不知道
			const failed = howMany(text, /^[ \t]*--- FAIL: /gm), all = /^=== RUN /m.test(text);
			if (!all && (failed === 0 || /\[(?:build|setup) failed\]$/m.test(text))) return null;                          // 有的包没编译过，失败的个数就不能比了
			// ginkgo 的一整套在 go 眼里只是一个测试，换成它自己的数
			const suites = lines(/^(?:SUCCESS!|FAIL!)(?: - .*)? -- \d+ Passed \| .*$/gm, BEFORE)(text) ?? { passed: 0, failed: 0 }, good = howMany(text, /^SUCCESS!.* -- /gm), bad = howMany(text, /^FAIL!.* -- /gm);
			return { passed: all ? Math.max(0, howMany(text, /^[ \t]*--- PASS: /gm) - good + suites.passed) : null, failed: Math.max(0, failed - bad) + suites.failed };
		},
	),
	// ---- .NET
	each(/^[^\d\n]+(\d+)[^\d\n]+(\d+)[^\d\n]+(\d+)[^\d\n]+(\d+)[^\d\n].* - .+\.(?:dll|exe) \(.+\)$/gm, ordered),          // dotnet test 默认的写法
	each(/^ {2}[^\d\n]+(\d+)\n {2}[^\d\n]+(\d+)\n {2}[^\d\n]+(\d+)\n {2}[^\d\n]+(\d+)$/gm, (total, failed, passed, skipped) => ordered(failed, passed, skipped, total)),      // .NET 10 的新平台
	lines(/^Total tests: \d+(?:\n +\w+: \d+)+/gm, AFTER), lines(/^ +\S+ +Total: +\d+, Errors: +\d+, Failed: +\d+, Skipped: +\d+.*$/gm, AFTER),      // 详细输出；xunit 自己的程序
	// ---- Java、Scala
	partial(lines(/^(?:\[\w+\] )?Tests run: \d+, Failures: \d+, Errors: \d+, Skipped: \d+$/gm, AFTER), /^\[INFO\] /m),      // maven：每个类也有一行，那些后面写着用时。加了 -q 就只写失败的
	partial(lines(/^\d+ tests? completed, .*$/gm, BEFORE)),                                                              // gradle
	lines(/^\[ +\d+ tests (?:successful|failed) +\]$/gm, BEFORE), lines(/^Total tests run: \d+, .*$/gm, AFTER),           // junit 的控制台；testng
	either(
		lines(/^(?:\[\w+\] )?(?:Passed|Failed|Error): Total \d+, Failed \d+, Errors \d+, Passed \d+.*$/gm, AFTER), lines(/^(?:\[\w+\] )?Tests: succeeded \d+, failed \d+.*$/gm, AFTER),      // sbt；scalatest
		lines(/^(?:\[\w+\] )?Tests: \d+, Passed: \d+, Failed: \d+$/gm, AFTER), lines(/^(?:\[\w+\] )?\d+ tests passed\. \d+ tests failed\. \d+ tests ignored\.$/gm, BEFORE),      // utest；zio-test
	),
	// ---- PHP
	lines(/^Tests: \d+, Assertions: \d+.*$/gm, AFTER), lines(/^OK \(\d+ tests?, \d+ assertions?\)$/gm, BEFORE),          // phpunit、codeception
	// ---- Swift
	lines(/^Test Suite '(?:All|Selected) tests' (?:passed|failed) .*\n[ \t]*Executed .*$/gm, BEFORE), lines(/^Executed \d+ tests?, with .*$/gm, BEFORE),      // xctest：每一层都写一遍，只看最外面的；xcpretty
	(text) => { const all = lines(/^\S+ Test run with \d+ tests? .*$/gm, BEFORE)(text), skipped = howMany(text, /^\S+ Test (?!run with ).+ skipped(?:: .*)?$/gm), failed = howMany(text, /^\S+ Test (?!run with ).+ failed after .*$/gm); return all && { passed: Math.max(0, all.passed - failed - skipped), failed }; },      // swift-testing
	// ---- C、C++
	each(/^\d+% tests passed, (\d+) tests? failed out of (\d+)$/gm, (failed, total) => [num(total) - num(failed), num(failed)]),      // ctest
	each(/^Ok: +(\d+)((?:\n[A-Z][A-Za-z ]+: +\d+)+)/gm, (ok, rest) => [num(ok), [...rest.matchAll(/^(?:Fail|Unexpected Pass|Timeout): +(\d+)/gm)].reduce((sum, m) => sum + num(m[1]), 0)]),      // meson
	lines(/^# (?:PASS|FAIL|ERROR): +\d+$/gm, AFTER),                                                                     // automake
	lines(/^\[ {2}(?:PASSED|FAILED) {2}\] \d+ tests?(?:\.|, listed below:)$/gm, AFTER),                                  // googletest
	lines(/^(?:\[doctest\] )?test cases: .*$/gm, BEFORE), lines(/^All tests passed \(.*\)$/gm, BEFORE),                  // catch2、doctest
	lines(/^\d+ Tests \d+ Failures \d+ Ignored$/gm, BEFORE),                                                             // unity
	each(/^(?:OK|Errors) \((?:(\d+) failures, |ran nothing, )?\d+ tests, (\d+) ran, .*\)$/gm, (failed, ran) => [num(ran) - num(failed), num(failed)]),      // cpputest
	// ---- 用例写成文字的
	lines(/^\d+ scenarios? \(.*\)$/gm, BEFORE), lines(/^\d+ scenarios? passed, .*$/gm, BEFORE),                          // cucumber；behave
	// ---- 其他语言
	lines(/^ *(?:\d+ passed; \d+ skipped; \d+ failed|All \d+ tests passed)(?:\.| \([\d.]+s\))$/gm, BEFORE),              // zig、eunit、rebar3 ct、tasty
	lines(/^ *Failed: \d+\. +Skipped: \d+\. +Passed: \d+\.$/gm, AFTER), lines(/^(?:Failed \d+ tests\. )?(?:Skipped \d+ \(\d+, \d+\) tests\. )?Passed \d+ tests\.$/gm, AFTER),      // eunit；rebar3 ct
	each(/^\d+:\d+ \+(\d+)(?: ~\d+)?(?: -(\d+))?: (?:Some tests failed\.|All tests passed!)$/gm, (passed, failed) => [num(passed), num(failed)]),      // dart、flutter
	each(/^Result: (\d+)(?:\/(\d+))? passed\b.*$/gm, (passed, total) => [num(passed), num(total ?? passed) - num(passed)]),      // exunit 的新写法
	lines(/^\d+ success(?:es)? \/ \d+ failures? \/ .*$/gm, BEFORE), lines(/^(?:# )?Ran \d+ tests in [\d.]+ seconds, .*$/gm, BEFORE),      // busted；luaunit
	last(/^\[ FAIL (\d+) \| WARN \d+ \| SKIP \d+ \| PASS (\d+) \]$/gm, (failed, passed) => [num(passed), num(failed)]),   // testthat
	lines(/^Tests Passed: \d+, Failed: \d+.*$/gm, AFTER),                                                                // pester
	each(/^Ran \d+ tests containing (\d+) assertions\.\n(\d+) failures, (\d+) errors\.$/gm, (all, failures, errors) => [num(all) - num(failures) - num(errors), num(failures) + num(errors)]),      // clojure.test：数的是断言
	each(/^\d+ tests, (\d+) assertions, (?:(\d+) errors, )?(?:\d+ pending, )?(\d+) failures\.$/gm, (all, errors, failures) => [num(all) - num(failures) - num(errors), num(failures) + num(errors)]),      // kaocha：也是断言
	lines(/^ERROR: Some tests did not pass: .*$/gm, BEFORE),                                                             // julia
	lines(/^\d+ passed, (?:no|\d+) failures(?:, \d+ skipped)?$/gm, BEFORE), lines(/^Passed: +\d+\nFailed: +\d+$/gm, AFTER),      // gleeunit；elm-test
	last(/^Cases: \d+ {2}Tried: (\d+) {2}Errors: (\d+) {2}Failures: (\d+)$/gm, (tried, errors, failures) => [num(tried) - num(errors) - num(failures), num(errors) + num(failures)]),      // hunit
	lines(/^(?:Test Successful|\d+ failures?!) in [\d.]+s\. \d+ tests? run\.$/gm, BEFORE),                               // alcotest
	lines(/^Suite result: \w+\. \d+ passed; \d+ failed; .*$/gm, BEFORE), lines(/^(?:Success|Failure)! \d+ passed, \d+ failed\b.*$/gm, BEFORE),      // foundry；terraform
	lines(/^Executed \d+ out of \d+ tests?: .*$/gm, BEFORE),                                                             // bazel
	each(/^Passing Tests +(\d+|none)(?:\nFailing Tests +(\d+))?$/gm, (passed, failed) => [num(passed), num(failed)]),    // godot 的 GUT
];

const NAMES = [
	/^[ \t]*not ok \d+ (?:- )?(.+?)(?: # .*)?$/gm, /^[ \t]*[✖✕✗×●] (.+?)(?: \(?[\d.]+ ?m?s\)?)?$/gm, /^ *FAIL {2}(.+ > .+)$/gm, /^[ \t]*FAIL {2}"(.+)"$/gm, /^\(fail\) (.+?)(?: \[[\d.]+ms\])?$/gm, /^[ \t]*✘ \[fail\]: (.+)$/gm,
	/^(.+) => \.?\/.+:\d+:\d+$/gm, /^❯ (.+ \/ .+)$/gm, /^ {4}(\S+:\d+:\d+ › .+?) ─+$/gm, /^FAILED (\S+::\S+)/gm, /^(?:FAIL|ERROR): (\S+ \([^)]+\))/gm, /^ +(test\w*) \.\.\. +\[(?:FAIL|ERROR)\]$/gm, /^shunit2:ERROR (\w+)\(\)/gm, /^[ \t]*--- FAIL: (\S+)/gm, /^=== FAIL: (\S+ \S+)/gm, /^[ \t]*\[FAIL\] (.+)$/gm,
	/^---- (\S+) stdout ----$/gm, /^[ \t]+FAIL \[.*?\] (?:\(\d+\/\d+\) )?(.+)$/gm, /^ {2}\S+ (\S+) \[[^\]\n]+\]\n {2}\S.*[:：]$/gm, /^[ \t]+(\S+) \[FAIL\]$/gm, /^\[ERROR\] (\S+) -- Time elapsed: .* <<< (?:FAILURE|ERROR)!$/gm, /^(\S.* > .+) FAILED$/gm,
	/^[ \t]+JUnit \w+:(\S+\(.*\))$/gm, /^[ \t]+FAILED +(\S+ > .+?)(?: {2,}\S+)?$/gm, /^(\w+#test_\S+?)(?: \[.+\])?:$/gm, /^(?:Failure|Error): (test\S*\([^)]+\))/gm, /^Test Case '(.+)' failed \(/gm, /^\S+ Test (?!run with )(.+) failed after /gm,
	/^[ \t]+\d+ - (.+) \([A-Z][\w ]+\)$/gm, /^\[ {2}FAILED {2}\] (\S+\.\S+)$/gm, /^TEST CASE: {2}(.+)$/gm, /^-{79}\n(.+)\n-{79}$/gm, /^# {3}Failed test '(.+)'$/gm, /^\S+:\d+:(\w+):FAIL\b/gm, /^ *\d+\/\d+ (.+?) +(?:FAIL|ERROR|TIMEOUT) +[\d.]+s\b/gm,
	/^\d+\/\d+ (.+?)\.\.\.FAIL\b/gm, /^\d+:\d+ .*?: (.+) \[E\]$/gm, /^(\S.*?) +\| FAIL \|\n(?!\d+ tests?, )/gm, /^ {2}(\S+\.feature:\d+ .+)$/gm,
];
/** mocha、phpunit、jasmine、cucumber、exunit 把失败的编成 1) 2)。跳过的也这么编，要先去掉那一段。 */
const PENDING = /^Pending:[\s\S]*?(?=^(?:Failures:|\d+ (?:examples?|specs?),))/gm, NUMBERED = /^ {0,4}\d+\) (.+?)(?: ─+|:)?(?: +# .*)?$/gm;
/** 长得像测试名字的标题。 */
const TITLE = /^(?:failing tests:?|Failure|Error|"pnpm .*)$/;

/** 一次跑好几个包的工具，在每行前面写上是哪个包：“web:test: ”“packages/a test: ”“[web] ”“web-1  | ”。同一个开头连着出现三行，才当成包名。 */
const LABEL = /^(?:\[[^\]]+\]:?|[^\s:]+(?::[^\s:]+)*(?: [^\s:]+)?:|\S+ +\|)(?: |$)/, SAID = 'ok|pass(?:ed)?|fail(?:ed|ures?)?|skip(?:ped)?|errors?|warn(?:ing)?|info|debug';
/** 测试工具自己写的开头，不是包名：“[ERROR]”“--- PASS:”“Tests run:”“test result:”。 */
const REPORT = new RegExp(`^(?:\\[ *(?:${SAID}) *\\]|(?:[#-]+ )?(?:(?:${SAID}|tests?|suites?|cases?|results?|run) ?)+:)$`, 'i');
function unlabel(rows) {
	const label = rows.map((row) => LABEL.exec(row)?.[0].trimEnd()), names = new Set(label.filter((name, i) => name && name === label[i + 1] && name === label[i + 2] && !REPORT.test(name)));
	return rows.map((row, i) => names.has(label[i]) ? row.slice(label[i].length + 1) : row);
}

/** @returns {{ passed: number|null, failed: number|null, names: string[] }} null 是读不出来 */
export function parseTests(output) {
	// 汇总和名字都是短行。特别长的行只看开头：压缩过的代码一行几十万字，逐行去认会卡住
	const text = unlabel(String(output).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').split(/\r\n?|\n/).map((line) => line.slice(0, 500).trimEnd())).join('\n');
	const own = OWN(text), found = own ? [own] : TOOLS.map((read) => read(text)).filter(Boolean), names = new Set();
	const all = (kind) => found.length === 0 || found.some((row) => row[kind] === null) ? null : found.reduce((sum, row) => sum + row[kind], 0);
	for (const [pattern, where] of [...NAMES.map((pattern) => [pattern, text]), [NUMBERED, text.replace(PENDING, '')]]) for (const [, name] of where.matchAll(pattern)) if (names.size < 50 && /[\p{L}\p{N}]/u.test(name) && !TITLE.test(name)) names.add(name.trim());
	return { passed: all('passed'), failed: all('failed'), names: [...names] };
}
