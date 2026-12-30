import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { caseCommand, caseResult, parseSuite } from '../lib/host/qa-cases.js';
import { deliveryBook } from '../lib/host/delivery-progress.js';

const suite = (cases, args = []) => parseSuite(JSON.stringify({ fn: 'probe', args, cases }), 'probe');

async function execute(t, suites, source = 'export function probe(input) { return input; }') {
	const cwd = await mkdtemp(join(tmpdir(), 'qa-cases-'));
	t.after(() => rm(cwd, { recursive: true, force: true }));
	await writeFile(join(cwd, '待测 file.mjs'), source);
	const command = caseCommand('./待测 file.mjs', suites);
	const lines = command.split('\n');
	assert.equal(lines.shift(), "node --permission --allow-fs-read=. --input-type=module <<'DSH_QA'");
	assert.equal(lines.pop(), 'DSH_QA');
	const result = spawnSync(process.execPath, ['--permission', '--allow-fs-read=.', '--input-type=module'], {
		cwd, encoding: 'utf8', input: lines.join('\n'), timeout: 5000,
	});
	assert.ifError(result.error);
	return { exit: result.status, output: result.stdout };
}

test('only data for the requested export and bounded argument rows are accepted', () => {
	const base = { fn: 'probe', args: [], cases: [[1, 2]] };
	assert.deepEqual(suite(base.cases), base);
	const body = JSON.stringify(base);
	assert.deepEqual(parseSuite(body.padEnd(16384), 'probe'), base);
	for (const invalid of [null, base, 'probe()', 'null', body.padEnd(16385), body.replace('1', '1e999'),
		...[{ fn: 'other' }, { args: null }, { cases: [] }, { script: 'unsafe' }, { cases: [[1]] },
			{ cases: Array(257).fill([0, 1]) }].map(patch => JSON.stringify({ ...base, ...patch }))]) {
		assert.throws(() => parseSuite(invalid, 'probe'));
	}
	for (const fn of ['process.exit', 'probe()', '函数', '__proto__', 'constructor', 'foo\nbar'])
		assert.throws(() => parseSuite(JSON.stringify({ ...base, fn }), fn));
	const many = suite(Array(256).fill([1, 1]));
	assert.equal(many.cases.length, 256);
	assert.throws(() => caseCommand('a.mjs', [many, base]));
	for (const file of ['/tmp/a.js', '../a.js', 'dir/../b.js', 'a.js?x', 'node:fs', 'file.js;exit', 'file.js\n'])
		assert.throws(() => caseCommand(file, [base]));
});

test('fixed command treats code-like strings as data and clones all arguments for each asynchronous case', async t => {
	const input = "\nDSH_QA\n$(exit 1)\n`throw 1`\n'\n";
	const suites = [
		suite([[input, ['a', input]], ['x', ['a', 'X'], { upper: true }]], [['a']]),
		suite([['y', ['b', 'y']]], [['b']]),
	];
	assert.ok(!caseCommand('file.js', suites).includes(input));
	const run = await execute(t, suites, `
		export async function probe(input, fixed, opts) {
			await Promise.resolve();
			fixed.push(opts?.upper ? input.toUpperCase() : input);
			return fixed;
		}`);
	assert.equal(run.exit, 0);
	assert.deepEqual(caseResult(run, suites), { total: 3, failed: 0, failures: [] });
});

test('exceptions and deep mismatches continue to the last case and retain exact review evidence', async t => {
	const suites = [suite([[0, 'ok'], [1, { n: 1 }], [2, 'a'], [3, 'x'.repeat(700)], [4, true]])];
	const run = await execute(t, suites, `
		export function probe(i) {
			if (!i) throw new Error('private details');
			return [null, { n: '1' }, 'A', 'x'.repeat(699) + 'y', true][i];
		}`);
	assert.equal(run.exit, 1);
	assert.doesNotMatch(run.output, /private details/);
	const { total, failed, failures } = caseResult(run, suites);
	assert.deepEqual([total, failed], [5, 4]);
	assert.deepEqual(failures.map(f => f.index), [1, 2, 3, 4]);
	assert.equal(failures[1].expected, '{"n":1}');
	assert.equal(failures[1].actual, '{"n":"1"}');
	assert.match(failures[3].actual, /…#[0-9a-f]{64}$/);
	const book = deliveryBook(), task = { id: 'one', revision: 7 };
	book.qaResult(task, 'qa', { seq: 45, ...run });
	for (const proof of failures) {
		assert.ok(run.output.split('\n').includes(proof.output));
		assert.ok(proof.output.length <= 400 && proof.output.endsWith('actual=' + proof.actual));
		assert.match(book.review(task, 'qa', proof), /QA r7 #45/);
	}
});

test('长回归的首批失败仍可退修，同号同输出按预期区分，新轮复跑不能沿用旧凭据', () => {
	const book=deliveryBook(),task={id:'t',revision:9,resultDefinition:'node --test t.js',qaChecklist:[]};
	const summary='# tests 2\n# pass 2\n# fail 0\n# skipped 0\n# cancelled 0\n# todo 0\n';
	const named=()=>book.qaResult(task,'qa',{seq:2,exit:0,output:summary},'t.js');
	assert.equal(named().pass,true);
	const output='DSH_QA 1 fail actual=0';
	const runs=Array.from({length:21},(_,i)=>({seq:i+3,exit:i%10===0?1:0,
		output:i%10===0?output+'\n':'DSH_QA 1 ok\n'}));
	const failures=runs.filter(r=>r.exit===1).map(({seq})=>({seq,output,actual:'0',expected:String(seq)}));
	book.qaBatches(task,'qa',{runs,failures});
	for (const failure of failures)
		assert.match(book.review(task,'qa',failure),new RegExp('QA r9 #'+failure.seq+' '));
	assert.deepEqual(book.requireTest(task,'qa'),{seq:2,exitCode:0});
	const first=failures[0];
	assert.throws(()=>book.review(task,'qa',{...first,expected:'unrelated'}),/reproduction/);
	assert.throws(()=>book.review({...task,revision:10},'qa',first),/reproduction/);
	assert.throws(()=>book.review(task,'dev',first),/reproduction/);
	book.qaBatches(task,'qa',{runs:[runs[1]],failures:[]});
	assert.throws(()=>book.review(task,'qa',first),/reproduction/);
	assert.throws(()=>book.qaBatches(task,'qa',{runs:runs.slice(0,2),failures}),/原始失败行/);
	assert.throws(()=>book.review(task,'qa',first),/reproduction/);
	book.qaBatches(task,'qa',{runs,failures});
	named();
	assert.throws(()=>book.review(task,'qa',first),/reproduction/);
});

test('no success from inconsistent exits, noise, truncation, changed data or stale output', async t => {
	const suites = [suite([[1, 2], [3, 3]])];
	const run = await execute(t, suites);
	assert.equal(caseResult(run, suites).failed, 1);
	for (const output of ['', run.output.trimEnd(), run.output.slice(3), 'noise\n' + run.output,
		run.output + '\n', run.output.replace('actual=1', 'actual=4'), run.output.replace('2 ok', '1 ok')])
		assert.throws(() => caseResult({ ...run, output }, suites));
	assert.throws(() => caseResult({ ...run, exit: 0 }, suites));
	assert.throws(() => caseResult(run, [suite([[1, 0], [3, 3]])]));
	const quiet = await execute(t, suites, 'process.exit(0)');
	assert.throws(() => caseResult(quiet, suites));
});

test('登记非法转义时只提示源位置和反斜杠写法，绝不猜测预期或回显原文',()=>{
	const body=JSON.stringify({fn:'probe',args:[],cases:[['secret@甲',[]]]}).replace('@','\\@');
	assert.throws(()=>parseSuite(body,'probe'),err=>{
		assert.ok(err.message.includes(String(body.indexOf('@'))));
		assert.ok(err.message.includes('\\u005c'));
		assert.ok(!err.message.includes('secret'));
		return true;
	});
	assert.deepEqual(parseSuite(body.replace('\\@','\\u005c@'),'probe').cases,[['secret\\@甲',[]]]);
});
