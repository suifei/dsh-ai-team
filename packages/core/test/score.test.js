/** 两次检查的结果谁好谁差。改一处就要能说清是进步还是退步，判错了会把好的扔掉，或者把坏的当成最佳成果存起来。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { render } from '../lib/messages.js';
import { clip, compare, describe, lostTests, summarize } from '../lib/score.js';

const said = (passed, failed) => `AI_TEAM_RESULT passed=${passed} failed=${failed}\n`, BROKEN = 'error[E0425]: cannot find value `x` in this scope\nerror: could not compile `app`\n';
const row = (ok, output, command = 'npm test', kind = 'test') => ({ kind, command, ok, output });
const ran = (passed, failed, ...more) => summarize([row(failed === 0, said(passed, failed)), ...more]);
const go = (failed) => summarize([row(failed === 0, failed ? `${'--- FAIL: TestA (0.00s)\n'.repeat(failed)}FAIL\n` : 'ok  \tt\t0.1s\n')]);
const verdict = (was, now) => compare(now, was);

test('通过的多了是进步，少了是退步；失败的个数自己说了不算', () => {
	const broken = summarize([row(false, BROKEN)]), suites = (n) => summarize([row(false, `Test Suites: 1 failed, 3 passed, 4 total\nTests:       ${n} passed, ${n} total\n`)]), half = suites(12);
	for (const [was, now, want, why] of [
		[ran(12, 5), ran(14, 3), 'better', '修好两个'], [ran(14, 3), ran(12, 5), 'worse', '改坏两个'], [ran(14, 1), ran(9, 6), 'worse', '1 个失败变成 6 个'], [ran(12, 5), ran(12, 5), 'same', '一样'],
		[ran(12, 5), broken, 'worse', '编译不过只报一处错，不是只剩一个失败'], [broken, ran(12, 5), 'better', '从编译不过，到能跑、有 5 个失败'], [broken, broken, 'same', '还是编译不过'], [ran(17, 0), broken, 'worse', '原来全过，现在编译不过'], [broken, ran(17, 0), 'better', '一次修到全过'],
		[ran(10, 2), ran(30, 5), 'better', '前面的修好了，后面的才跑得到，露出原来就有的失败'], [ran(30, 3), ran(9, 1), 'worse', '前面的又坏了，后面的都没跑'],
		[ran(12, 5), ran(12, 3), 'worse', '通过的没有多，失败的却少了：测试没了，不是修好了'], [ran(12, 0), ran(14, 1), 'worse', '原来全过的命令，现在过不了'], [ran(12, 1), ran(12, 0), 'better', '去掉自己写错的那个测试，命令通过了'],
		[ran(12, 1), ran(12, 4), 'worse', '新写的测试还没通过，算不算变差等人类定，先照原来的算'], [half, ran(12, 4), 'better', '有一个文件原来跑不起来，现在跑起来了'], [ran(12, 4), half, 'worse', '反过来，有一个文件跑不起来了'], [broken, half, 'better', '至少有几个文件跑起来了'], [broken, suites(1), 'better', '跑起来一个也算'], [ran(12, 0), summarize([row(true, '')]), 'same', '都通过了，只是这次没打印有几个'],
		[go(5), go(3), 'better', '数不出通过几个的工具，看失败的'], [go(3), go(5), 'worse', '同上'], [go(3), go(0), 'better', '同上'], [go(0), go(1), 'worse', '同上'], [go(3), ran(5, 3), 'same', '只有一边数得出通过几个，也只看失败的'], [ran(5, 3), go(3), 'same', '同上'], [ran(5, 3), go(2), 'better', '同上'], [go(5), summarize([row(false, '--- FAIL: TestB (0.00s)\nFAIL\tt/a [build failed]\nFAIL\n')]), 'worse', '一个包编译不过，失败的反而少了'],
		[summarize([row(false, 'lint: 3 problems\n')]), summarize([row(false, 'lint: 1 problem\n')]), 'same', '什么都数不出来的，只分过没过'],
	]) assert.equal(verdict(was, now), want, why);
});

test('几条命令一起看：一条跑不起来了，别的再好也不算；有进有退的看失败总数', () => {
	const lint = (ok) => row(ok, ok ? '' : 'a.js:1 unexpected token', 'npm run lint', 'check'), part = (passed, failed) => row(failed === 0, said(passed, failed), 'node test/part.js', 'check'), dead = (command) => row(false, BROKEN, command, 'check');
	for (const [was, now, want, why] of [
		[ran(10, 4, lint(true)), ran(12, 2, lint(true)), 'better', '一条进步，一条没变'], [ran(10, 4, lint(true)), ran(10, 4, lint(false)), 'worse', '一条退步，一条没变'], [ran(10, 4, lint(true)), ran(13, 1, lint(false)), 'better', '修好 3 个，多了一处格式问题'], [ran(10, 1, lint(true)), ran(11, 0, lint(false)), 'same', '修好一个，坏了一个'],
		[ran(10, 4, part(3, 2)), ran(14, 0, dead('node test/part.js')), 'worse', '原来跑得起来的命令，现在跑不起来了'], [ran(10, 4, part(1, 0)), ran(14, 0, dead('node test/part.js')), 'worse', '原来全过的命令，现在跑不起来了'], [ran(10, 4, part(3, 2)), ran(10, 3, part(5, 0)), 'better', '一条修好了，一条说不准：看失败总数'], [ran(10, 4, dead('node test/part.js')), ran(10, 4, part(3, 2)), 'better', '原来跑不起来的命令，现在跑得起来了'],
	]) assert.equal(verdict(was, now), want, why);
	// 验收命令中途换过的，新旧命令没法一条对一条，只比两边都有的
	assert.equal(verdict(ran(10, 4, part(3, 2)), ran(10, 4, lint(false))), 'same');
	assert.equal(verdict(summarize([lint(false)]), summarize([part(1, 4)])), 'worse', '一条都对不上，就看失败总数');
	const old = { pass: false, stage: 2, failed: 3, total: 12, names: [], output: '' };
	assert.deepEqual([ran(10, 2), ran(9, 3), ran(8, 4)].map((now) => compare(now, old)), ['better', 'same', 'worse'], '老版本存下的结果没有分命令，看失败总数');
});

test('构建和验收命令打印的数，不算进测试总数', () => {
	const built = row(true, said(99, 0), 'npm run build', 'build'), part = row(false, said(3, 2), 'node test/part.js', 'check');
	assert.deepEqual([[built, row(true, said(12, 0))], [built, row(false, said(12, 1)), part], [part, row(false, said(12, 1))], [part], [row(false, '看不懂')], [built]].map((rows) => { const { pass, failed, total, rows: each } = summarize(rows); return [pass, failed, total, each.map((one) => one.command).join()]; }),
		[[true, 0, 12, 'npm test'], [false, 3, 13, 'npm test,node test/part.js'], [false, 3, 13, 'node test/part.js,npm test'], [false, 2, null, 'node test/part.js'], [false, 1, null, 'npm test'], [true, 0, null, '']]);
});

test('太长的输出从中间截断：开头三分之一，结尾三分之二，写明省了多少字', () => {
	assert.equal(clip('  短的 \n', 10), '短的'); assert.equal(clip(null, 10), ''); assert.equal(clip(undefined, 10), ''); assert.equal(clip('x'.repeat(10), 10), 'x'.repeat(10), '正好这么长，不动'); assert.equal(clip(12345, 10), '12345');
	const text = 'abcdefghij'.repeat(10);
	assert.equal(clip(text, 30), 'abcdefghij\n… (70 characters left out) …\nabcdefghijabcdefghij'); assert.equal(clip(text, 30, 'zh'), 'abcdefghij\n…（省略 70 字）…\nabcdefghijabcdefghij');
});

test('冲突、构建不过、能跑测试，是三个台阶', () => {
	const steps = [summarize([{ kind: 'conflict', names: ['a.js', 'b.js'], output: '还有冲突标记' }]), summarize([row(false, BROKEN, 'npm run build', 'build')]), ran(0, 9), ran(9, 0)];
	for (const [i, was] of steps.entries()) for (const [j, now] of steps.entries()) assert.equal(verdict(was, now), i === j ? 'same' : j > i ? 'better' : 'worse', `${i} → ${j}`);
	assert.deepEqual(steps.map((score) => [score.stage, score.pass, score.failed, score.total]), [[0, false, 2, null], [1, false, 1, null], [2, false, 9, 9], [2, true, 0, 9]]);
	assert.equal(verdict(summarize([{ kind: 'conflict', names: ['a.js', 'b.js'], output: '' }]), summarize([{ kind: 'conflict', names: ['a.js'], output: '' }])), 'better', '冲突少了一个');
});

test('比主分支少了测试：全过的时候才说得准', () => {
	for (const [total, now, want, why] of [[12, ran(10, 0), 2, '少了两个'], [12, ran(12, 0), 0, '一个不少'], [12, ran(15, 0), 0, '多了三个'], [null, ran(1, 0), 0, '主分支有几个还不知道'], [12, go(0), 0, '这次有几个读不出来'], [12, ran(5, 1), 0, '没全过：碰到失败就停的工具，后面的还没跑'], [12, summarize([row(false, BROKEN)]), 0, '没跑起来'], [12, summarize([row(false, BROKEN, 'npm run build', 'build')]), 0, '构建就没过'], [12, summarize([row(true, said(3, 0), 'node test/part.js', 'check')]), 0, '验收命令只跑一部分，不能拿来比']]) assert.equal(lostTests({ total }, now), want, why);
	assert.equal(lostTests(null, ran(1, 0)), 0);
	assert.equal(lostTests({ total: 12 }, ran(10, 0, row(false, 'x', 'npm run lint', 'check'))), 2, '测试全过，只是别的没过，也说得准');
});

test('一句话写清结果：失败几项，测试有几个、通过几个', () => {
	const text = (score, language) => render(describe(score), language), part = row(false, 'not ok 1 - 算总价\n', 'node test/part.js', 'check');
	for (const [score, en, zh] of [
		[ran(12, 5), '5 failing (tests: 12 of 17 pass)', '失败 5 项（测试 17 个，通过 12 个）'], [ran(0, 1), '1 failing (tests: 0 of 1 pass)', '失败 1 项（测试 1 个，通过 0 个）'], [ran(12, 0), 'everything passes (12 tests)', '全部通过（12 个测试）'], [ran(12, 0, part), '1 failing (tests: all pass)', '失败 1 项（测试全过）'],
		[summarize([row(false, BROKEN)]), '1 failing (tests: no result reported)', '失败 1 项（测试没有报出结果）'], [go(3), '3 failing', '失败 3 项'], [go(0), 'everything passes', '全部通过'], [summarize([part]), '1 failing', '失败 1 项'], [null, 'not checked yet', '还没有检查过'],
		[{ pass: false, stage: 2, failed: 3, total: 12, names: [], output: '' }, '3 failing', '失败 3 项'], [{ ...ran(10, 0), pass: false, lost: 2 }, 'there are 2 tests fewer than on the main branch, and nobody declared a reason', '测试比主分支少了 2 个，没有声明理由'],
		[summarize([{ kind: 'conflict', names: ['a.js'], output: '' }]), '1 file with unresolved conflicts', '有 1 个文件的冲突没解决'], [summarize([row(false, BROKEN, 'npm run build', 'build')]), 'the build fails', '构建失败'],
	]) assert.deepEqual([text(score, 'en'), text(score, 'zh')], [en, zh]);
	// 同一个测试在两条命令里都失败，名字只列一次；认不出名字的，写那条命令
	const both = summarize([row(false, 'not ok 1 - 算总价\nnot ok 2 - 打折\n'), part, row(false, 'x', 'npm run lint', 'check')]);
	assert.deepEqual(both.names, ['算总价', '打折', 'npm run lint']); assert.equal(both.failed, 4); assert.match(both.output, /^\$ npm test\nnot ok 1 - 算总价[\s\S]*\n\n\$ node test\/part\.js\n[\s\S]*\n\n\$ npm run lint\nx$/);
});
