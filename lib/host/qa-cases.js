import { createHash } from 'node:crypto';

function check(valid, message = '请提供指定导出函数的 JSON 用例，包含 fn、args 和 cases。') {
	if (!valid) throw new Error(message);
}

function validate(suite, fn) {
	check(typeof fn === 'string' && /^[a-zA-Z_$][\w$]*$/.test(fn) && !['__proto__', 'prototype', 'constructor'].includes(fn));
	check(suite?.fn === fn && Object.keys(suite).length === 3 && Array.isArray(suite.args)
		&& Array.isArray(suite.cases) && suite.cases.length > 0 && suite.cases.length <= 256
		&& suite.cases.every(row => Array.isArray(row) && row.length >= 2));
	return suite;
}

export function parseSuite(body, fn) {
	check(typeof body === 'string' && body.length <= 16384, '用例 JSON 不得超过 16384 字符。');
	let suite;
	try {
		suite = JSON.parse(body, (_, value) => {
			if (typeof value === 'number') check(Number.isFinite(value) && !Object.is(value, -0));
			return value;
		});
	} catch (error) {
		// Do not echo arbitrary content from a malformed case or silently
		// repair an escape. Either can change the meaning of a test.
		const pos=error instanceof SyntaxError && /position (\d+)/.exec(error.message)?.[1];
		const where=pos ? '解析失败位置为 '+pos+'（从 0 起）。' : '';
		const hint=pos && body[Number(pos)-1]==='\\'
			? (body[Number(pos)]==='@'?'JSON 中 @ 不需要转义。':'请检查该位置的 JSON 转义。')+
				'body 中一个反斜杠可用 \\u005c 表示，解码一次后应得到一个字符，勿再转义 u。请保持原始输入和预期不变。' : '';
		throw new Error('用例应为可完整保存的纯 JSON 数据。'+where+hint);
	}
	return validate(suite, fn);
}

function rows(suites) {
	check(Array.isArray(suites) && suites.length > 0 && suites.length <= 256);
	const all = suites.flatMap(s => validate(s, s?.fn).cases);
	check(all.length <= 256, '复验用例合计不能超过 256 个。');
	return all;
}

// This function is also embedded verbatim in the fixed runner.
function display(value) {
	let text;
	try { text = JSON.stringify(value); } catch { return '[unserializable]'; }
	if (text === undefined) return 'undefined';
	if (text.length <= 300) return text;
	return text.slice(0, 200) + '…#' + createHash('sha256').update(text).digest('hex');
}

export function caseCommand(file, suites) {
	rows(suites);
	if (typeof file === 'string' && file.startsWith('./')) file = file.slice(2);
	check(typeof file === 'string' && /^[\p{L}\p{N}_. /-]+\.[cm]?[jt]s$/u.test(file)
		&& file.split('/').every(p => p && p !== '.' && p !== '..'), '请指定项目内的工程文件。');
	const data = Buffer.from(JSON.stringify({ file, suites })).toString('base64');
	check(data.length <= 120_000, '复验数据过长，请减少重复样本。');
	return `node --permission --allow-fs-read=. --input-type=module <<'DSH_QA'
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
${display.toString()}
const { file, suites } = JSON.parse(Buffer.from('${data}', 'base64').toString());
const checksum = createHash('sha256').update(JSON.stringify(suites));
const mod = await import('./' + file);
let total = 0, failed = 0;
for (const { fn, args, cases } of suites) {
  if (!Object.hasOwn(mod, fn) || typeof mod[fn] !== 'function') throw new Error('Missing QA export');
  for (const [input, expected, ...tail] of cases) {
    let text = '[throws]', pass = false;
    try {
      const value = await mod[fn](...structuredClone([input, ...args, ...tail]));
      pass = isDeepStrictEqual(value, expected);
      if (!pass) {
        text = display(value);
        if (text.toLowerCase() === display(expected).toLowerCase()) text += ' [different]';
      }
    } catch {}
    if (!pass) failed++;
    const line = 'DSH_QA ' + (++total) + (pass ? ' ok' : ' fail actual=' + text);
    checksum.update(line + '\\n');
    console.log(line);
  }
}
console.log('DSH_QA END ' + total + ' ' + failed + ' ' + checksum.digest('hex'));
process.exitCode = failed ? 1 : 0;
DSH_QA`;
}

export function caseResult(run, suites) {
	const all = rows(suites);
	const invalid = '复验结果不完整、异常或与当前用例不符，请独立复核。';
	check(typeof run?.output === 'string' && run.output.endsWith('\n'), invalid);
	const lines = run.output.slice(0, -1).split('\n');
	check(lines.length === all.length + 1, invalid);
	const checksum = createHash('sha256').update(JSON.stringify(suites));
	const failures = [];
	for (const [i, [input, value]] of all.entries()) {
		const index = i + 1, output = lines[i];
		checksum.update(output + '\n');
		if (output === `DSH_QA ${index} ok`) continue;
		const prefix = `DSH_QA ${index} fail actual=`;
		check(output.startsWith(prefix) && output.length <= 400 && !output.includes('\r'), invalid);
		const actual = output.slice(prefix.length), expected = display(value);
		check(actual && actual === actual.trim() && actual.toLowerCase() !== expected.toLowerCase(), invalid);
		const preview = JSON.stringify(input).length > 300 ? display(input) : input;
		failures.push({ index, input: preview, expected, actual, output });
	}
	const total = all.length, failed = failures.length;
	check(lines.at(-1) === `DSH_QA END ${total} ${failed} ${checksum.digest('hex')}` && run.exit === (failed ? 1 : 0), invalid);
	return { total, failed, failures };
}
