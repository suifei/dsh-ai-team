/**
 * 一个从头做到尾的小项目。每一步只看库里的情况决定做什么，自己什么都不记，所以断在哪里都能接着做。
 * 路上什么都碰到一次：提案和确认、补充需求、做不下去、打回、答复、共识、叫停、撤回、交付。
 */
import { GOAL, HEAD, LEAF, open } from './kit.js';

const PLAN = [LEAF('T1', { prio: 1 }), LEAF('T2'), LEAF('T3', { deps: ['T1'], kind: 'reply' }), LEAF('T4', { deps: ['T2', 'T3'] })], sha = (n) => String(n).repeat(40);
/** @returns {boolean} 还有没有事可做 */
export function next(hub) {
	const { chat, events, runs } = hub, note = chat.untold(), [line] = chat.queue(), plan = hub.pendingProposal(), count = (kind) => hub.count('notices', { kind });
	const session = (row, work) => { const run = runs.start({ model: 'm1', ...row }); runs.ref(run, `s${run}`); work(run); runs.end(run, { outcome: 'done', steps: 2, input: 10, output: 5, text: '做完了' }); };
	if (hub.count('chat') === 0) { chat.hear('做个小工具'); return true; }
	if (note) { chat.told(note.id); return true; }                                          // 送到人类眼前
	if (plan) { hub.tx(() => { hub.confirm(plan.id); chat.hear('确认', 'new', [], { offer: plan.id }); }); return true; }
	if (line) {
		const rows = chat.hand([line]);
		session({ role: 'pmo', member: 'PMO', kind: 'talk' }, () => {
			if (line.offer && !hub.list('proposals', { id: line.offer })[0].used) hub.tx(() => { hub.setCommands({ build: 'none', test: 'x', integration: 'x' }); hub.commandsVerified(true); hub.saveWbs({ goals: [GOAL.id], leaves: PLAN, confirm: line.offer }); });
			else if (!line.offer && hub.count('proposals') === 0) hub.tx(() => { hub.propose('用文件存', [GOAL]); chat.notice('proposal', '方案：用文件存'); });
			else if (/日期/.test(line.text)) hub.agreements.record({ kind: 'requirement', text: line.text, why: '人类说的', said: line.id });
		});
		hub.tx(() => { chat.reply(`答：${line.text}`, rows); chat.heard(rows); }); return true;
	}
	const [stuck] = events.take('blocked'); if (stuck) { if (hub.issue(stuck.issue).status === 'blocked') hub.resolve(stuck.issue, { action: 'reopen', note: '接口补上了' }); events.ack('blocked'); return true; }
	if (hub.issueOf('T1')?.status === 'closed' && count('stopped') === 0) { hub.tx(() => { hub.pause({ byHuman: true }); chat.notice('stopped', '停下了'); }); return true; }
	if (hub.paused) { hub.tx(() => { hub.resume({ byHuman: true }); chat.hear('日期一律用横线'); }); return true; }
	const [mine] = hub.myWork('A');
	if (mine) {
		session({ role: 'agent', member: 'A', kind: 'code', issue: mine.id }, (run) => {
			if (mine.leaf === 'T2' && mine.reopened === 0) { hub.block('A', mine.id, '缺接口'); return; }
			if (mine.kind === 'reply') { hub.submit('A', mine.id, { mode: 'reply', head: '放在一个文件里' }); return; }
			if (mine.leaf === 'T1') hub.agreements.record({ kind: 'fact', text: '主机是 32 位的', why: '查过了' }, { by: 'A', issue: mine.id, run });
			hub.tx(() => { hub.recordAttempt({ issue: mine.id, epoch: mine.epoch, model: 'm1', approach: '照写', verdict: 'solved', before: { failed: 1 }, after: { failed: 0 }, sha: sha(mine.id), note: ['行'] }); hub.track(mine.id, { best: sha(mine.id), best_score: { failed: 0 } }); });
			hub.submit('A', mine.id, { mode: 'code', head: HEAD, note: '好了', epoch: mine.epoch });
		}); return true;
	}
	if (hub.claim('A', 1).length > 0) return true;
	const review = hub.dispatch('Q'); if (review) { const since = hub.agreements.live; session({ role: 'qa', member: 'Q', kind: 'review', issue: review.id }, () => hub.verdict('Q', review.id, review.leaf === 'T4' && review.round === 0 ? { head: review.head, pass: false, problems: '差一点', checks: ['true'] } : { head: review.head, pass: true, agreed: since })); return true; }
	const [merging] = hub.list('issues', { status: 'merging' }); if (merging) { if (!hub.held(merging.id)) hub.merged(merging.id, sha(merging.id)); return true; }
	if (events.has('closed') || events.has('submitted')) { events.take('submitted'); events.take('closed'); hub.tx(() => { if (hub.closeGoals().length > 0) chat.notice('delivered', '全部完成'); events.ack('closed'); events.ack('submitted'); }); return true; }
	return open(hub).length > 0;
}
/** 做到没事可做为止。 */
export function play(hub, most = 400) { for (let n = 0; n < most; n += 1) if (!next(hub)) return n; throw new Error(`做了 ${most} 步还没做完：${JSON.stringify(open(hub))}`); }
/** 最后应该是什么样：该有的都有，一样都不重复。@returns 哪里不对 */
export function wrong(hub) {
	const issues = hub.list('issues'), bad = [], same = (name, now, want) => { if (JSON.stringify(now) !== JSON.stringify(want)) bad.push(`${name}：${JSON.stringify(now)}，应该是 ${JSON.stringify(want)}`); };
	same('任务', issues.map((row) => [row.leaf, row.status, row.result]).sort(), PLAN.map((leaf) => [leaf.id, 'closed', 'done'])); same('卡住过', issues.map((row) => row.reopened).reduce((a, b) => a + b, 0), 1); same('打回过', issues.map((row) => row.round).reduce((a, b) => a + b, 0), 1);
	same('每条合并一次', issues.filter((row) => row.kind === 'code').map((row) => hub.talk(row.id).filter((one) => /^Merged into/.test(one.body)).length), [1, 1, 1]); same('共识', hub.agreements.active().map((row) => row.text).sort(), ['主机是 32 位的', '日期一律用横线']); same('目标', hub.list('goals').map((row) => [row.state, row.extra]), [['closed', 0]]);
	same('人类的话', hub.list('chat', { who: 'human' }).map((row) => [row.text, row.state]), [['做个小工具', 'done'], ['确认', 'done'], ['日期一律用横线', 'done']]); for (const kind of ['proposal', 'stopped', 'delivered']) same(kind, hub.count('notices', { kind }), 1); same('没送到的', hub.chat.untold() ?? null, null);
	same('还在跑的', hub.runs.busy, 0); same('没处理的', hub.list('events').filter((row) => row.state !== 'done'), []); same('停着', hub.paused, null); return bad;
}
