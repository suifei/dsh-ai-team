/** 把命令输出变成可以比较的结果。进退由这里判定，不听模型自己说。 */
import { parseTests } from './counters.js';
import { msg, render } from './messages.js';

/** 输出太长时留头留尾，中间省略。给模型看的内容必须有固定上限。 */
export function clip(text, max, language) {
	const value = String(text ?? '').trim();
	if (value.length <= max) return value;
	const head = Math.floor(max / 3);
	return `${value.slice(0, head)}\n${render(msg('omitted', { n: value.length - max }), language)}\n${value.slice(head - max)}`;
}
/** 写成一行，太长的只留开头。 */
export const tidy = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
export const short = (text, room = 80) => { const line = tidy(text); return line.length > room ? `${line.slice(0, room)}…` : line; };
/** 太多时只给前 most 样，写明还有几样、去哪里看。不写明，看的人会以为就这些。show：每一样怎么写。 */
export const firstOf = (rows, most, { where = '', show = (row) => row } = {}) => [...rows.slice(0, most).map(show), ...(rows.length > most ? [`and ${rows.length - most} more${where}`] : [])];

/**
 * 汇总一轮检查。stage：0 有冲突没解决，1 构建不过，2 能跑测试。rows 是每条命令各自的结果，比进退用。
 * failed 是所有命令失败数之和；数不出来的失败命令按 1 计。
 */
export function summarize(rows) {
	const conflict = rows.find((row) => row.kind === 'conflict');
	if (conflict) return { pass: false, stage: 0, failed: conflict.names.length, total: null, names: conflict.names, output: conflict.output };
	const build = rows.find((row) => row.kind === 'build');
	if (build && !build.ok) return { pass: false, stage: 1, failed: 1, total: null, names: [], output: `$ ${build.command}\n${build.output}` };
	let failed = 0, total = null;
	const names = new Set(), output = [], each = [];
	for (const { kind, command, ok, output: text } of rows) {
		if (kind === 'build') continue;
		const tests = parseTests(text);
		if (kind === 'test' && tests.passed !== null) total = tests.passed + tests.failed;
		each.push({ kind, command, ok, passed: tests.passed, failed: tests.failed });
		if (ok) continue;
		failed += tests.failed || 1;
		for (const name of tests.names.length > 0 ? tests.names : [command]) names.add(name);
		output.push(`$ ${command}\n${text}`);
	}
	return { pass: failed === 0, stage: 2, failed, total, names: [...names], output: output.join('\n\n'), rows: each };
}

/** 比主分支少了几个测试。删掉失败的测试也会让失败数变小，所以少了就不算改善。没全过的时候说不准：有的工具碰到失败就停，后面的还没跑。 */
export function lostTests(base, now) {
	return base?.total != null && now.total !== null && now.rows?.find((row) => row.kind === 'test')?.ok ? Math.max(0, base.total - now.total) : 0;
}

/** 没通过，也没报出任何一个测试的结果：多半是根本没跑起来。 */
const dead = (row) => !row.ok && !(row.passed > 0 || row.failed > 0);
/**
 * 一条命令比原来：1 进步，-1 退步，0 一样，-2 原来能跑，现在跑不起来了。
 * 看通过了几个。失败的少了不一定是好事：编译不过只报一处错；碰到失败就停的工具，后面的都没跑；也可能是测试被删了。
 */
function step(was, now) {
	if (was.ok || now.ok) return Number(now.ok) - Number(was.ok) - (dead(now) && was.passed > 0 ? 1 : 0);
	if (dead(was) || dead(now)) return dead(was) ? Number(!dead(now)) : -2;
	if (was.passed === null || now.passed === null) return Math.sign(was.failed - now.failed);      // 数不出通过几个的工具，只能看失败的
	if (was.passed !== now.passed) return Math.sign(now.passed - was.passed);
	// 通过的一样多。失败的多了是退步；少了是测试没了，不是修好了。原来没通过却一个失败都说不出来，是有的文件没跑起来，现在跑起来了
	return was.failed === now.failed ? 0 : was.failed === 0 ? 1 : -1;
}
/** 一条一条命令地比。有一条跑不起来了，别的再好也不算；有进有退的，看失败总数。 */
export function compare(now, best) {
	if (now.stage !== best.stage) return now.stage > best.stage ? 'better' : 'worse';
	const old = new Map((best.rows ?? []).map((row) => [row.command, row])), steps = (now.rows ?? []).filter((row) => old.has(row.command)).map((row) => step(old.get(row.command), row));
	if (steps.includes(-2)) return 'worse';
	const up = steps.includes(1), down = steps.includes(-1);
	if (steps.length > 0 && !(up && down)) return up ? 'better' : down ? 'worse' : 'same';
	return now.failed === best.failed ? 'same' : now.failed < best.failed ? 'better' : 'worse';
}

/** 一次检查的结果，一句话。给谁看，用 render 写成谁的语言。 */
export function describe(score) {
	if (!score) return msg('unchecked');
	if (score.pass) return msg('passed', { total: score.total });
	if (score.lost) return msg('tests_fewer', { n: score.lost });
	if (score.stage === 0) return msg('conflicts', { n: score.failed });
	if (score.stage === 1) return msg('build_failed');
	const test = score.rows?.find((row) => row.kind === 'test');
	return msg('failing', { n: score.failed, tests: !test ? null : test.ok ? 'pass' : dead(test) ? 'silent' : score.total === null ? null : [test.passed, score.total] });
}
