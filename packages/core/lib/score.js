/** 把命令输出变成可以比较的结果。进退由这里判定，不听模型自己说。 */
import { msg, render } from './messages.js';

const num = (value) => Number.parseInt(value, 10);
const sum = (output, pattern, pick) => {
	let found = false, passed = 0, failed = 0;
	for (const match of output.matchAll(pattern)) { found = true; const row = pick(match); passed += row.passed || 0; failed += row.failed || 0; }
	return found ? { passed, failed } : null;
};
const named = (line, key) => num(new RegExp(`(\\d+)\\s+${key}`, 'i').exec(line)?.[1] ?? '0');

/** 常见测试工具的汇总行。项目也可以自己打印一行 `AI_TEAM_RESULT passed=12 failed=3`，优先采用。 */
const COUNTERS = [
	(o) => sum(o, /^AI_TEAM_RESULT passed=(\d+) failed=(\d+)\s*$/gm, (m) => ({ passed: num(m[1]), failed: num(m[2]) })),
	(o) => {                                                                        // node --test
		const pass = /^(?:#|ℹ) pass (\d+)\s*$/m.exec(o), fail = /^(?:#|ℹ) fail (\d+)\s*$/m.exec(o), stop = /^(?:#|ℹ) cancelled (\d+)\s*$/m.exec(o);
		return pass && fail ? { passed: num(pass[1]), failed: num(fail[1]) + num(stop?.[1] ?? '0') } : null;
	},
	(o) => sum(o, /^test result: \w+\. (\d+) passed; (\d+) failed;/gm, (m) => ({ passed: num(m[1]), failed: num(m[2]) })),            // cargo
	(o) => sum(o, /Failed:\s*(\d+), Passed:\s*(\d+), Skipped:/g, (m) => ({ passed: num(m[2]), failed: num(m[1]) })),                 // dotnet
	(o) => {                                                                        // maven：取最后一行汇总
		const rows = [...o.matchAll(/Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)/g)], m = rows.at(-1);
		return m ? { passed: num(m[1]) - num(m[2]) - num(m[3]) - num(m[4]), failed: num(m[2]) + num(m[3]) } : null;
	},
	(o) => {                                                                        // python unittest
		const rows = [...o.matchAll(/^Ran (\d+) tests? in [\s\S]*?^(OK|FAILED)(?: \(([^)]*)\))?/gm)];
		if (rows.length === 0) return null;
		let passed = 0, failed = 0;
		for (const [, total, , detail = ''] of rows) {
			const of = (key) => num(new RegExp(`\\b${key}=(\\d+)`).exec(detail)?.[1] ?? '0');
			const bad = of('failures') + of('errors') + of('unexpected successes');
			failed += bad; passed += Math.max(0, num(total) - bad - of('skipped'));
		}
		return { passed, failed };
	},
	(o) => sum(o, /^=+ (?=.*\b(?:passed|failed|errors?)\b)(.*) in [\d.:]+s?.*=+\s*$/gm, (m) => ({ passed: named(m[1], 'passed'), failed: named(m[1], 'failed') + named(m[1], 'errors?') })),   // pytest
	(o) => sum(o, /^\s*Tests:?\s+(?=.*\b(?:passed|failed)\b)(.*)$/gm, (m) => ({ passed: named(m[1], 'passed'), failed: named(m[1], 'failed') })),      // jest、vitest
	(o) => {                                                                        // mocha
		const pass = /^\s*(\d+) passing\b/m.exec(o);
		return pass ? { passed: num(pass[1]), failed: num(/^\s*(\d+) failing\b/m.exec(o)?.[1] ?? '0') } : null;
	},
	(o) => {                                                                        // go test -v
		const pass = o.match(/^\s*--- PASS: /gm)?.length ?? 0, fail = o.match(/^\s*--- FAIL: /gm)?.length ?? 0;
		return pass + fail > 0 ? { passed: pass, failed: fail } : null;
	},
];

const NAMES = [
	/^\s*not ok \d+ - (.+?)(?: # .*)?$/gm, /^\s*✖ (.+?)(?: \([\d.]+m?s\))?$/gm, /^FAILED (\S+::\S+)/gm, /^(?:FAIL|ERROR): (\S+ \([^)]+\))/gm,
	/^\s*--- FAIL: (\S+)/gm, /^test (\S+) \.\.\. FAILED$/gm, /^\s*[●✕] (.+?)(?: \(\d+ m?s\))?$/gm,
];

export function parseTests(output) {
	const text = output.replace(/\x1b\[[0-9;]*m/g, '');
	let count = null;
	for (const read of COUNTERS) { count = read(text); if (count) break; }
	const names = new Set();
	for (const pattern of NAMES) for (const match of text.matchAll(pattern)) if (names.size < 50) names.add(match[1].trim());
	names.delete('failing tests:');
	return { passed: count?.passed ?? null, failed: count?.failed ?? null, names: [...names] };
}

/** 输出太长时留头留尾，中间省略。给模型看的内容必须有固定上限。 */
export function clip(text, max, language) {
	const value = String(text ?? '').trim();
	if (value.length <= max) return value;
	const head = Math.floor(max / 3);
	return `${value.slice(0, head)}\n${render(msg('omitted', { n: value.length - max }), language)}\n${value.slice(head - max)}`;
}

/**
 * 汇总一轮检查。stage：0 有冲突没解决，1 构建不过，2 能跑测试。
 * failed 是所有命令失败数之和；数不出来的失败命令按 1 计。
 */
export function summarize(rows) {
	const conflict = rows.find((row) => row.kind === 'conflict');
	if (conflict) return { pass: false, stage: 0, failed: conflict.names.length, total: null, names: conflict.names, output: conflict.output };
	const build = rows.find((row) => row.kind === 'build');
	if (build && !build.ok) return { pass: false, stage: 1, failed: 1, total: null, names: [], output: `$ ${build.command}\n${build.output}` };
	let failed = 0, total = null;
	const names = [], output = [];
	for (const row of rows) {
		if (row.kind === 'build') continue;
		const tests = parseTests(row.output);
		if (row.kind === 'test' && tests.passed !== null) total = tests.passed + tests.failed;
		if (row.ok) continue;
		failed += Math.max(1, tests.failed ?? 1);
		names.push(...(tests.names.length > 0 ? tests.names : [row.command]));
		output.push(`$ ${row.command}\n${row.output}`);
	}
	return { pass: failed === 0, stage: 2, failed, total, names, output: output.join('\n\n') };
}

/** 相对基线少了测试，不能算改善：删掉失败的测试也会让失败数变小。 */
export const lostTests = (base, now) => base?.total != null && now?.total != null && now.stage === 2 && now.total < base.total ? base.total - now.total : 0;

export function compare(now, best) {
	if (now.stage !== best.stage) return now.stage > best.stage ? 'better' : 'worse';
	if (now.failed !== best.failed) return now.failed < best.failed ? 'better' : 'worse';
	return 'same';
}

/** 一次检查的结果，一句话。给谁看，用 render 写成谁的语言。 */
export function describe(score) {
	if (!score) return msg('unchecked');
	if (score.pass) return msg('passed', { total: score.total });
	if (score.lost) return msg('tests_fewer', { n: score.lost });
	if (score.stage === 0) return msg('conflicts', { n: score.failed });
	return score.stage === 1 ? msg('build_failed') : msg('failing', { n: score.failed });
}
