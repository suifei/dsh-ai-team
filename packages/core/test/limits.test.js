/**
 * 每一处“只给这么多”：正好这么多时一字不少，多一个就要写明省了多少、去哪里看。
 * 差一个的地方最容易写错，也最难发现：少了一条，看的人不知道有过这一条。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { agentBrief, HANDOFF, pmoBrief, qaBrief, whole } from '../lib/prompts.js';
import { firstOf, short, tidy } from '../lib/score.js';
import { center, HEAD, LEAF } from './center.js';
import { TIME } from './kit.js';

const CUT = /left out|and \d+ more|…/, SCORE = { pass: false, failed: 1, total: 3, names: ['x'], rows: [], output: '' }, letters = (n) => 'x'.repeat(n);
/** 存下来的全文，按名字找。 */
const files = new Map(), save = (name, text) => { files.set(name, text); return `/saved/${name}`; };
function desk() {
	const { hub } = center({ leaves: [LEAF('T1'), LEAF('T2', { deps: ['T1'] })] }); hub.myWork('A'); hub.claim('A', 1);
	const agent = (more = {}) => agentBrief({ hub, issue: hub.issue(1), best: { score: SCORE }, files: [], attempts: hub.list('attempts', { issue: 1, epoch: 0 }), mode: 'fresh', conflicts: [], save, ...more }), pmo = (more) => pmoBrief({ hub, kind: 'talk', chat: hub.chat.conversation(30), files: [], issues: [], save, ...more });
	const qa = (more = {}) => qaBrief({ hub, issue: { ...hub.issue(1), mode: 'code', head: HEAD, round: 0 }, talk: [], diff: 'd', stat: 's', score: SCORE, later: '', save, ...more });
	/** T1 交了合并，T2 依赖它。 */
	const after = (note) => { hub.submit('A', 1, { mode: 'code', head: HEAD, note }); hub.dispatch('Q'); hub.verdict('Q', 1, { head: HEAD, pass: true, agreed: hub.agreements.live }); hub.merged(1, HEAD); hub.publish(); return agent({ issue: hub.issue(2) }); };
	return { hub, agent, pmo, qa, after };
}
const times = (n, work) => { for (let at = 1; at <= n; at += 1) work(at); };

test('正好到上限时全给，多一个就写明省了什么', () => {
	for (const [name, limit, make] of [
		['没通过的测试', 20, (n) => desk().agent({ best: { score: { ...SCORE, names: Array.from({ length: n }, (_, at) => `t${at}`) } } })],
		['命令的输出', 4000, (n) => desk().agent({ best: { score: { ...SCORE, output: letters(n) } } })], ['改过的文件', 60, (n) => desk().agent({ files: Array.from({ length: n }, (_, at) => `${at}.js`) })],
		['试过几次', 10, (n) => { const d = desk(); times(n, () => d.hub.recordAttempt({ issue: 1, epoch: 0, tier: 0, before: SCORE, after: SCORE, verdict: 'same' })); return d.agent(); }],
		['一次尝试的做法', 300, (n) => { const d = desk(); d.hub.recordAttempt({ issue: 1, epoch: 0, tier: 0, approach: letters(n), before: SCORE, after: SCORE, verdict: 'same' }); return d.agent(); }],
		['以前几轮的留言', 4, (n) => { const d = desk(); times(n, (at) => d.hub.say(1, 'qa', `第 ${at} 句`)); return d.agent({ issue: { ...d.hub.issue(1), round: 1 } }); }],
		['以前几轮的一句话', 300, (n) => { const d = desk(); d.hub.say(1, 'qa', letters(n)); return d.agent({ issue: { ...d.hub.issue(1), round: 1 } }); }],
		['这一轮的一句话', 20_000, (n) => { const d = desk(); d.hub.say(1, 'qa', letters(n)); return d.agent(); }],
		['以前的会话', 6, (n) => { const d = desk(); times(n, () => d.hub.runs.end(d.hub.runs.start({ issue: 1, role: 'agent', member: 'A', kind: 'code' }), { ms: 1, outcome: 'done' })); return d.agent(); }],
		['依赖的任务交了什么', 1000, (n) => desk().after(letters(n))], ['改了哪几处', 30_000, (n) => desk().qa({ diff: letters(n) })], ['主分支上新合并的', 2000, (n) => desk().qa({ later: letters(n) })],
		['和 PMO 的对话', 30, (n) => { const d = desk(); times(n - d.hub.chat.conversation().length, (at) => d.hub.chat.hear(`第 ${at} 句`, 'done')); return d.pmo(); }],
		['命令跑不通的原因', 300, (n) => { const d = desk(); d.hub.commandsVerified(false, letters(n)); return d.pmo({ chat: [] }); }],
		['集成测试的输出', 4000, (n) => desk().pmo({ kind: 'integrate', chat: [], integration: { ok: false, output: letters(n), log: 'l' } })],
		['卡住的任务的留言', 12, (n) => { const d = desk(); times(n, (at) => d.hub.say(1, 'qa', `第 ${at} 句`)); return d.pmo({ kind: 'blocked', chat: [], issues: [1] }); }],
	]) { const full = make(limit), over = make(limit + 1); assert.doesNotMatch(full, CUT, `${name}：正好 ${limit}`); assert.match(over, CUT, `${name}：${limit + 1}`); }
});

test('一条提案在对话里只露开头：全文另有地方看，要写明是哪一份', () => {
	const d = desk(); d.hub.propose(letters(301), []); assert.match(d.pmo(), new RegExp(`^proposal 2, ${TIME} \\(waiting for the human\\): x{100}\\n… \\(1 characters? left out\\) …`, 'm')); d.hub.propose(letters(300), []); assert.match(d.pmo(), new RegExp(`^proposal 3, ${TIME} \\(waiting for the human\\): x{300}$`, 'm'));
});

test('太长的全文存成文件，写明在哪里；不长的原样给，空的就是空的', () => {
	files.clear(); assert.equal(whole(save, 'a', letters(20_000)), letters(20_000)); assert.equal(files.size, 0, '没超过就不存');
	const said = whole(save, 'a', `${letters(20_000)}y`); assert.match(said, /The full text, 20001 characters, is in \/saved\/a — use read/); assert.equal(files.get('a'), `${letters(20_000)}y`); assert.ok(said.length < 20_200, '只给开头和结尾');
	assert.equal(whole(save, 'b', letters(11), 10).startsWith('xxx\n'), true); assert.equal(files.get('b'), letters(11)); for (const nothing of [null, undefined, '', '  \n']) assert.equal(whole(save, 'c', nothing), ''); assert.equal(whole(save, 'c', 0), '0');
});

test('写成一行、只列前几样：正好不省，多一个才省', () => {
	assert.equal(tidy('  一\n\n 二\t三 '), '一 二 三'); assert.equal(tidy(null), ''); assert.equal(short('12345', 5), '12345'); assert.equal(short('123456', 5), '12345…'); assert.equal(short(letters(80)), letters(80)); assert.equal(short(letters(81)), `${letters(80)}…`); assert.equal(short(' 1\n2 ', 3), '1 2');
	assert.deepEqual(firstOf([1, 2], 2), [1, 2]); assert.deepEqual(firstOf([1, 2, 3], 2), [1, 2, 'and 1 more']); assert.deepEqual(firstOf([1, 2, 3, 4], 2, { where: '; see x', show: (row) => `#${row}` }), ['#1', '#2', 'and 2 more; see x']); assert.deepEqual(firstOf([], 2), []);
});

test('交接笔记的要求里写明多长、用什么语言', () => { assert.match(HANDOFF, /No more than 2000 words, in the language the task is written in/); });
