/** 程序说的每一句话：每种语言都有，说的是同一件事，参数一个不漏。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { globSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Hub } from '#hub';
import { languageFor, MESSAGES, msg, Problem, reasonOf, render, spoken } from '../lib/messages.js';

const HERE = fileURLToPath(new URL('..', import.meta.url)), HAN = /\p{Script=Han}/u;
/** 记下一句话用到了哪些参数。每个参数都给一个认得出来的值。 */
function probe(say) {
	const used = new Set(), goal = (n) => ({ id: `<goal${n}>`, text: `<text${n}>` });
	const value = { files: ['<f1>', '<f2>'], branches: ['<b1>'], reasons: ['<r1>'], goals: [goal(1), goal(2)], changed: ['<c1>'], attempts: ['<a1>'], note: ['<n1>'], scope: ['<s1>'], rows: [{ id: '<id>', old: '<old>', now: '<now>', rule: '<rule>', where: '<where>', expect: '<expect>', verify: '<verify>' }], old: { id: '<oldid>', rule: '<oldrule>', toString: () => '<old>' }, by: 'agent', failing: true, gone: true };
	const text = say(new Proxy({}, { get: (_, key) => { used.add(key); return key in value ? value[key] : `<${String(key)}>`; } }));
	return { used: [...used].sort(), text, marks: [...new Set(text.match(/<\w+>/g) ?? [])].sort() };
}

test('每种语言的句子一样多、用的参数一样、写出来的内容一样全', () => {
	const { en } = MESSAGES, count = Object.keys(en).length;
	assert.ok(count > 70);
	for (const [language, table] of Object.entries(MESSAGES)) {
		assert.deepEqual(Object.keys(table).sort(), Object.keys(en).sort(), language);
		for (const [name, say] of Object.entries(table)) {
			const here = probe(say), there = probe(en[name]);
			assert.deepEqual(here.used, there.used, `${language}.${name} 用的参数`); assert.deepEqual(here.marks, there.marks, `${language}.${name} 写出来的内容`);
			assert.ok(here.text.trim().length > 0, `${language}.${name}`); if (language === 'en') assert.doesNotMatch(here.text, HAN, name);
		}
	}
});

/** 有几种说法的句子，每一种都照着念一遍。两种语言说的是同一件事。 */
const VARIANTS = [
	['offer_create', { why: 'W.', files: [] }, 'W. The team needs a local git repository to keep everyone\'s work apart and to merge it, so work cannot start without one.\n\nReply “create repository” and I will create it and make the first commit.', 'W.团队的隔离和合并都靠本地 git，没有仓库不能开工。\n\n回复“创建仓库”，我来创建并完成首次提交。'],
	['offer_create', { why: 'W.', files: ['a.js'] }, /^W\..+\n\nThe first commit would contain this file\. Please check that there are no secrets or very large files among them:\n- a\.js\n\nReply “create repository”/, /^W\..+\n\n首次提交会包含这 1 个文件，请先确认里面没有密钥和特别大的文件：\n- a\.js\n\n回复“创建仓库”/],
	['offer_create', { why: 'W.', files: Array.from({ length: 40 }, (_, at) => `f${at + 1}`) }, /these 40 files.*:\n- f1\n(?:- f\d+\n){38}- f40\n\nReply/, /这 40 个文件.*：\n- f1\n(?:- f\d+\n){38}- f40\n\n回复/],
	['offer_create', { why: 'W.', files: Array.from({ length: 43 }, (_, at) => `f${at + 1}`) }, /these 43 files.*:\n- f1\n(?:- f\d+\n){38}- f40\n- and 3 more\n\nReply/, /这 43 个文件.*：\n- f1\n(?:- f\d+\n){38}- f40\n- 其余 3 个\n\n回复/],
	['config_shape', { file: 'c.yaml', at: '' }, 'c.yaml: the top level must be a set of key: value pairs.', 'c.yaml：顶层必须是键值对。'],
	['config_shape', { file: 'c.yaml', at: 'roles.pmo' }, 'c.yaml: roles.pmo must be a set of key: value pairs.', 'c.yaml：roles.pmo 必须是键值对。'],
	['model_down', { why: '503', minutes: 10 }, 'The model service is not available at the moment: 503. All tasks are kept. I will try again every 10 minutes.', '模型服务暂时不可用：503。任务都保留着，每 10 分钟自动重试。'],
	['model_down', { why: '', minutes: 10 }, 'The model service is not available at the moment. All tasks are kept. I will try again every 10 minutes.', '模型服务暂时不可用。任务都保留着，每 10 分钟自动重试。'],
	['not_finished', {}, 'I could not finish this (the reply was longer than the model allows). Please say it again, or make the request more specific.', '这次没能处理完（回复超出了模型的上限）。请再说一次，或者把要求说得更具体。'],
	['not_finished', { why: 'E1' }, 'I could not finish this (E1). Please say it again, or make the request more specific.', '这次没能处理完（E1）。请再说一次，或者把要求说得更具体。'],
	['goals_done', { goals: [{ id: 'G1', text: 'a' }, { id: 'G2', text: 'b' }], left: 1 }, 'Done: G1 “a”, G2 “b”. 1 goal is still in progress.', '目标完成：G1「a」、G2「b」。还有 1 个目标在进行。'],
	['goals_done', { goals: [{ id: 'G1', text: 'a' }], left: 2 }, 'Done: G1 “a”. 2 goals are still in progress.', '目标完成：G1「a」。还有 2 个目标在进行。'],
	['all_done', { summary: 'S', tasks: 1, sessions: 2, tokens: 900, cached: 0 }, 'All goals are done and ready for you to check.\nS\n1 task completed in 2 model sessions, 900 tokens in total.', '全部目标已完成，可以验收。\nS\n完成任务 1 条，模型会话 2 次，共用 900 token。'],
	['all_done', { summary: 'S', tasks: 3, sessions: 1, tokens: 900, cached: 1 }, 'All goals are done and ready for you to check.\nS\n3 tasks completed in 1 model session, 900 tokens in total, 1 of them served from cache.', '全部目标已完成，可以验收。\nS\n完成任务 3 条，模型会话 1 次，共用 900 token，其中缓存命中 1。'],
	['proposal', { id: 4, text: 'P', goals: [] }, 'P\n\nIf you want changes or prefer another option, just say so. If you agree, reply “confirm” (“ok” or “yes” will do) and work starts (proposal #4).', 'P\n\n要改或者要选别的方案，直接说。同意就回复“确认”，说“好”“可以”也行，马上开始执行（提案 #4）。'],
	['proposal', { id: 4, text: 'P', goals: [{ id: 'G1', text: 'a' }] }, /^P\n\nGoals:\n- G1: a\n\nIf you want changes/, /^P\n\n目标：\n- G1：a\n\n要改或者/],
	['agreed', { id: 7, by: 'human', scope: [], text: 'T', why: 'W' }, 'Recorded as agreement 7. The whole team follows it from now on: T\nReason: W\nIf this is wrong, just say so.', '已记为共识 7，全队照此执行：T\n原因：W\n不对的话直接说。'],
	['agreed', { id: 7, by: 'pmo', scope: ['src/a', 'docs'], text: 'T', why: 'W', old: { id: 5, rule: 'R' } }, 'The PMO has set agreement 7 (only for src/a, docs). The whole team follows it from now on: T\nReason: W\nIt replaces agreement 5: R\nIf this is wrong, just say so.', 'PMO 定了共识 7（只针对 src/a、docs），全队照此执行：T\n原因：W\n取代共识 5：R\n不对的话直接说。'],
	['agreed', { id: 7, by: 'agent', member: 'M', issue: 3, scope: [], text: 'T', why: 'W' }, /^Proposed by M in #3 and approved in review: agreement 7\. The whole team/, /^M在 #3 里提的，审查已通过：共识 7，全队/],
	['goal_idle', { id: 'G1', failing: true }, 'Goal G1 has no open tasks left, but the integration tests fail.', '目标 G1 没有未完成的任务，但集成测试没有通过。'],
	['goal_idle', { id: 'G1', failing: false }, 'Goal G1 has no open tasks left, but it is not finished.', '目标 G1 没有未完成的任务，但还没闭环。'],
	['agreement_ref', { id: 3, gone: false }, 'agreement 3', '共识 3'], ['agreement_ref', { id: 3, gone: true }, 'agreement 3 was cancelled', '共识 3 取消'],
	['stuck', { why: 'W', score: 'S', attempts: [] }, 'W\nBest result so far: S. It is kept on the task\'s branch.', 'W\n最佳成果：S，已保留在任务分支上。'],
	['stuck', { why: 'W', score: 'S', attempts: ['a', 'b'] }, 'W\nBest result so far: S. It is kept on the task\'s branch.\nAttempts:\n- a\n- b', 'W\n最佳成果：S，已保留在任务分支上。\n尝试记录：\n- a\n- b'],
	['problems', { rows: [{ where: 'w1', now: 'n1', expect: 'e1', verify: 'v1' }, { where: 'w2', now: 'n2', expect: 'e2', verify: 'v2' }] }, '1. w1\n   Now: n1\n   Expected: e1\n   How to verify: v1\n2. w2\n   Now: n2\n   Expected: e2\n   How to verify: v2', '1. w1\n   现在：n1\n   应该：e1\n   怎么验证：v1\n2. w2\n   现在：n2\n   应该：e2\n   怎么验证：v2'],
	['problems', { rows: [{ where: 'w1', now: 'n1', expect: 'e1', verify: 'v1' }], check: 'npm test' }, /v1\nCommand that reproduces it \(confirmed to fail now, added to the checks\): npm test$/, /v1\n复现命令（已确认现在会失败，并加入检查）：npm test$/],
	['passed', {}, 'everything passes', '全部通过'], ['passed', { total: 0 }, 'everything passes (0 tests)', '全部通过（0 个测试）'], ['passed', { total: 1 }, 'everything passes (1 test)', '全部通过（1 个测试）'],
	['conflicts', { n: 2 }, '2 files with unresolved conflicts', '有 2 个文件的冲突没解决'],
	['failing', { n: 3, tests: null }, '3 failing', '失败 3 项'], ['failing', { n: 1, tests: 'pass' }, '1 failing (tests: all pass)', '失败 1 项（测试全过）'], ['failing', { n: 1, tests: 'silent' }, '1 failing (tests: no result reported)', '失败 1 项（测试没有报出结果）'], ['failing', { n: 5, tests: [12, 17] }, '5 failing (tests: 12 of 17 pass)', '失败 5 项（测试 17 个，通过 12 个）'],
	['tests_fewer', { n: 1 }, 'there is 1 test fewer than on the main branch, and nobody declared a reason', '测试比主分支少了 1 个，没有声明理由'], ['tests_fewer', { n: 2 }, 'there are 2 tests fewer than on the main branch, and nobody declared a reason', '测试比主分支少了 2 个，没有声明理由'],
	['tests_lost', { n: 1 }, '1 test is missing', '测试少了 1 个'], ['tests_lost', { n: 2 }, '2 tests are missing', '测试少了 2 个'], ['omitted', { n: 1 }, '… (1 character left out) …', '…（省略 1 字）…'],
	['attempt', { n: 2, line: 'L' }, 'Attempt 2: L', '第 2 次：L'], ['attempt', { n: 2, model: 'm', line: 'L' }, 'Attempt 2 (m): L', '第 2 次（m）：L'],
	['attempt_line', { before: 'B', after: 'A', verdict: 'V', note: [] }, 'no description → B → A, V', '没有说明做法 → B → A，V'], ['attempt_line', { approach: 'D', before: 'B', after: 'A', verdict: 'V', note: ['x', 'y'] }, 'D → B → A, V. x; y', 'D → B → A，V。x；y'],
	['nothing_done', {}, 'the session ended without changing any file or giving a reason', '会话没有改动任何文件，也没有说明原因就结束了'], ['nothing_done', { returned: 'R' }, 'the session ended without changing any file or giving a reason (R)', '会话没有改动任何文件，也没有说明原因就结束了（R）'],
];
test('一句话有几种说法的，每一种都写对', () => {
	for (const [name, args, ...want] of VARIANTS) for (const [at, language] of ['en', 'zh'].entries()) {
		const got = render(msg(name, args), language), where = `${language}.${name} ${JSON.stringify(args).slice(0, 80)}`;
		if (want[at] instanceof RegExp) assert.match(got, want[at], where); else assert.equal(got, want[at], where);
	}
});

test('每一句都有地方在用，用到的每一句都写了', () => {
	const source = globSync(['lib/**/*.js'], { cwd: HERE }).filter((file) => !file.endsWith('messages.js')).map((file) => readFileSync(`${HERE}${file}`, 'utf8')).join('\n');
	const used = new Set([...source.matchAll(/\bmsg\(\s*'(\w+)'/g)].map((row) => row[1]));
	assert.deepEqual([...used].filter((name) => !(name in MESSAGES.en)), [], '没有写的句子');
	assert.deepEqual(Object.keys(MESSAGES.en).filter((name) => !(name in Hub.MESSAGES.en) && !used.has(name) && !source.includes(`'${name}'`)), [], '没有地方用的句子');
});

test('句子里可以再套句子，整句写成同一种语言；没有的语言用英文；普通文字原样', () => {
	const why = msg('stronger', { why: msg('unsolved', { why: '人写的原因' }), model: 'm2' });
	assert.equal(render(why), 'Not solved: 人写的原因. A stronger model takes over: m2.'); assert.equal(render(why, 'zh'), '没能解决：人写的原因。换用更强的模型 m2。'); assert.equal(render(why, 'fr'), render(why, 'en'));
	assert.equal(render(msg('project_stuck', { reasons: [msg('no_reviewers'), msg('task_stuck', { id: 3, title: 'x' })] }), 'zh'), '项目停住了，需要你决定：\n- 有产物等审查，但没有 QA。\n- #3「x」卡住了。');
	assert.equal(render('原样'), '原样'); assert.equal(render(null), null); assert.deepEqual(render(['a', msg('done')], 'zh'), ['a', '已完成。']);
	assert.equal(spoken('zh'), 'zh'); assert.equal(spoken('zh-CN'), 'zh'); assert.equal(spoken('EN_us'), 'en'); assert.equal(spoken('ja'), 'en'); assert.equal(spoken(null), 'en'); assert.equal(spoken('no-NO'), 'en'); assert.equal(spoken('constructor'), 'en');
});

test('和人类说话用他说的语言；还没说过话的用给的默认；说了但看不出来的用英文', () => {
	for (const [said, fallback, want] of [[['做个网站'], 'en', 'zh'], [['build it', '做个网站'], 'en', 'zh'], [['build a site'], 'zh', 'en'], [['ok'], 'zh', 'en'], [[], 'zh', 'zh'], [[], 'zh-CN', 'zh'], [[], 'ja', 'en'], [[], undefined, 'en']]) assert.equal(languageFor(said, fallback), want, JSON.stringify([said, fallback]));
});

test('要给人类看的错误，能换成人类的语言；别处来的错误原样', () => {
	const error = new Problem(msg('config_unknown', { file: 'config.yaml', at: 'qouta' }));
	assert.equal(error.message, 'config.yaml: unknown setting qouta.'); assert.equal(reasonOf(error, 'zh'), 'config.yaml：不认识的配置项 qouta。'); assert.equal(reasonOf(new Error('EACCES'), 'zh'), 'EACCES'); assert.equal(reasonOf('坏了', 'zh'), '坏了');
});
