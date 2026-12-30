/** 共识：全队都要照做的事。谁能定、什么时候生效、正在做的人怎么知道、变了以后谁来拦，全部由程序保证。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { approve, coder, leaf, project, refused } from './kit.js';

const RULE = { kind: '约定', text: '错误信息一律用中文', why: '用户都是中文用户' };
const briefs = (p, role, issue) => p.trace.filter((row) => row.role === role && row.issue === issue).map((row) => row.brief);
const idle = async (s, until) => { while (!until()) { s.shell('node --version'); await new Promise((resolve) => setTimeout(resolve, 5)); } };
/** 不启动调度，只有任务库，用来核对规则。 */
const still = async (t, more = {}) => { const p = await project({ autostart: false, leaves: [leaf('a'), leaf('b')], ...more }); t.after(p.close); return p; };

test('人类中途补充一句：PMO 记下来，正在做的工程师下一步就收到，QA 和后面的任务开场就看得到，人类也看得到', async (t) => {
	let note = '', answer = '';
	const p = await project({ leaves: [leaf('a'), leaf('b', null, { deps: ['a'] })],
		agent: async (s) => { if (s.issue === 1) { await idle(s, () => s.notes.length > 0); note = s.notes[0]; assert.match(await s.call('read_task'), /错误信息一律用中文/, '重看任务说明时，开场以后的通知也在'); } await coder(() => p.hub)(s); },
		pmo: async (s) => { const said = /对话 (\d+) 人类：补充/.exec(s.brief); if (s.kind === 'talk' && said) answer = await s.call('record_consensus', { ...RULE, kind: '需求', said: Number(said[1]) }); return '好的'; } });
	t.after(p.close);
	await p.until(() => p.trace.some((row) => row.role === 'agent')); p.engine.say('补充：错误信息一律用中文'); await p.until(() => p.notices('delivered').length === 1);
	assert.match(note, /共识有变化[\s\S]*共识 1（需求，人类定的）：错误信息一律用中文/); assert.match(answer, /共识 1.*马上生效[\s\S]*正在做的 #1/);
	assert.doesNotMatch(briefs(p, 'agent', 1)[0], /错误信息一律用中文/, '开场时还没有');
	for (const brief of [briefs(p, 'qa', 1)[0], briefs(p, 'agent', 2)[0], briefs(p, 'qa', 2)[0]]) assert.match(brief, /## 共识\n[\s\S]*共识 1（需求，人类定的）：错误信息一律用中文/);
	assert.match(p.notices('agreed')[0].text, /已记为共识 1.*错误信息一律用中文/); assert.equal(p.notices('agreed').length, 1);
});

test('交付、下结论的前一刻共识变了：先退回来看，看过才算数，不会带着旧的共识交上去', async (t) => {
	const got = {};
	const p = await project({ leaves: [leaf('a')],
		agent: async (s) => { s.put({ 'src/x.mjs': 'export const x = 1;\n' }); await s.call('check'); p.hub.agree(RULE); got.finish = await s.call('finish', { approach: 'x', note: 'x' }); await s.call('finish', { approach: 'x', note: 'x' }); },
		qa: async (s) => { if (!got.verdict) { p.hub.agree({ ...RULE, text: '退出码一律是 2' }); got.verdict = await s.call('verdict', { pass: true }); } await s.call('verdict', { pass: true }); } });
	t.after(p.close); await p.until(() => p.notices('delivered').length === 1);
	assert.match(got.finish, /还没有执行 finish[\s\S]*错误信息一律用中文/); assert.match(got.verdict, /还没有执行 verdict[\s\S]*退出码一律是 2/); assert.doesNotMatch(got.verdict, /错误信息一律用中文/, '开场时已经给过的不重复');
	assert.equal(p.trace.filter((row) => row.role === 'qa').length, 1, '看过了就不用再审一次');
});

test('审查通过、等着合并的时候共识变了：退回去对照新的再审一次，不算打回，不会没对照过就进主分支', async (t) => {
	let merged = 0;
	const p = await project({ leaves: [leaf('a')], autostart: false }), { ci } = p.engine, trial = ci.trial.bind(ci);
	ci.trial = async (...args) => { merged += 1; if (merged === 1) p.hub.agree(RULE); return trial(...args); };
	t.after(p.close); p.engine.start(); await p.until(() => p.notices('delivered').length === 1);
	const reviews = briefs(p, 'qa', 1); assert.equal(reviews.length, 2); assert.equal(merged, 2, '第一次试合并的结果作废');
	assert.match(reviews[1], /错误信息一律用中文/); assert.match(reviews[1], /审查之后共识有变化：共识 1/); assert.equal(p.hub.issue(1).round, 0);
});

test('QA 收场到记下结论之间共识变了：结论作废，重新投递；答复类任务没有合并这一步，也拦得住', async (t) => {
	const p = await still(t, { leaves: [leaf('r', null, { kind: 'reply' })] }), { hub } = p;
	hub.myWork('A'); hub.claim('A'); hub.submit('A', 1, { mode: 'reply', head: '方案如下', note: '已答复' }); const issue = hub.dispatch('Q');
	hub.agree(RULE); hub.verdict('Q', 1, { head: issue.head, pass: true, agreed: 0 });
	assert.deepEqual([hub.issue(1).status, hub.issue(1).reviewer, hub.issue(1).round], ['in_review', null, 0]);
	hub.verdict('Q', hub.dispatch('Q').id, { head: issue.head, pass: true, agreed: hub.live }); assert.equal(hub.issue(1).result, 'done');
});

test('谁定的决定谁能改：工程师改不了 PMO 和人类定的；人类定的只有人类后来说的话能改；冒用人类名义会被拒绝', async (t) => {
	const { hub } = await still(t), first = hub.hear('错误信息用中文'); hub.reply('好的，用英文也行');
	assert.match(refused(() => hub.agree({ ...RULE, said: 2 })), /对话 2 是PMO说的，不是人类说的/); assert.match(refused(() => hub.agree({ ...RULE, said: 99 })), /没有对话 99/);
	hub.agree({ ...RULE, said: first }); hub.agree({ ...RULE, text: '数据存 JSON' });
	assert.deepEqual(hub.consensus().map((row) => row.by), ['人类', 'PMO']);
	for (const replaces of [1, 2]) assert.match(refused(() => hub.agree({ ...RULE, text: '改掉', replaces }, { by: 'A', issue: 1 })), /你不能改/);
	assert.match(refused(() => hub.agree({ ...RULE, text: '改掉', replaces: 1 })), /只有人类能改/); assert.match(refused(() => hub.agree({ ...RULE, text: '改掉', replaces: 1, said: first })), /得是人类后来说的话/);
	hub.agree({ ...RULE, text: '错误信息用英文', replaces: 1, said: hub.hear('还是用英文吧') }); hub.agree({ kind: '取消', why: '换数据库', replaces: 2 });
	assert.deepEqual(hub.consensus().map((row) => row.text), ['错误信息用英文']); assert.match(refused(() => hub.agree({ ...RULE, replaces: 1 })), /已经不作数了，现在是共识 3/); assert.match(refused(() => hub.agree({ ...RULE, replaces: 2 })), /已经取消/);
	assert.match(refused(() => hub.agree({ kind: '取消', why: '反悔', replaces: 4 })), /本身就是一次取消/); hub.agree({ ...RULE, text: '数据还是存 JSON', replaces: 4 }); assert.deepEqual(hub.consensus().map((row) => row.text), ['错误信息用英文', '数据还是存 JSON'], '取消以后还能恢复');
	assert.match(refused(() => hub.agree({ ...RULE, text: '改掉', replaces: 5 }, { by: 'PMO', issue: 1 })), /你不能改/, '成员恰好叫 PMO，也还是工程师');
	for (const [bad, why] of [[{ kind: '别的' }, /种类只能是/], [{ text: ' ' }, /要写内容/], [{ why: '' }, /要写原因/], [{ kind: '取消' }, /填在 replaces/], [{ applies: ['没有'] }, /没有编号是 没有/], [{ replaces: 77 }, /没有共识 77/]]) assert.match(refused(() => hub.agree({ ...RULE, ...bad })), why);
});

test('工程师提的先只在自己的任务里有效：QA 一起审，打回了可以改，任务完成才对全队生效', async (t) => {
	const got = {}; let other;
	const p = await project({ agents: ['A', 'B'], leaves: [leaf('a'), leaf('b')], qas: ['Q'],
		agent: async (s) => {
			if (s.issue === 2) { got.early = s.brief; await idle(s, () => s.notes.length > 0); got.note = s.notes[0]; return coder(() => p.hub)(s); }
			if (!got.first) got.first = await s.call('record_consensus', { kind: '设计', text: '数据存成 a.json', why: '别的命令要读' });
			else { got.again = s.brief; got.second = await s.call('record_consensus', { kind: '设计', text: '数据存成 data.json，字段见 docs', why: 'QA 说名字太随意', replaces: 1 }); }
			await coder(() => p.hub)(s);
		},
		qa: async (s) => { if (s.issue === 1 && !other) { other = s.brief; await s.call('verdict', { pass: false, problems: [{ where: '共识 1', now: '名字随意', expect: '说得清用途', verify: '看名字' }] }); } if (s.issue === 1) got.review = s.brief; await approve(s); } });
	t.after(p.close); await p.until(() => p.notices('delivered').length === 1);
	assert.match(got.first, /先只在这条任务里有效/); assert.doesNotMatch(got.early, /a\.json/);
	assert.match(other, /工程师在这条任务里提的共识，和产物一起审[\s\S]*共识 1（设计，A定的，待审查）：数据存成 a\.json\n {2}原因：别的命令要读/); assert.match(got.again, /你在这条任务里提的共识[\s\S]*共识 1/);
	assert.match(got.review, /data\.json/); assert.doesNotMatch(got.review, /待审查）：数据存成 a\.json/, '改掉的那条不再给 QA 审');
	assert.match(got.note, /共识 2（设计，A定的）：数据存成 data\.json/); assert.deepEqual(p.hub.all('select id,state from consensus').map((row) => row.state), ['void', 'active']);
	assert.match(p.notices('agreed')[0].text, /A在 #1 里提的，审查已通过：共识 2/);
	const integrate = p.trace.find((row) => row.kind === 'integrate' && /刚生效的共识/.test(row.brief)); assert.ok(integrate, 'PMO 集成审查时要看一眼新生效的共识');
});

test('任务终止、丢开旧代码重来，里面提的共识跟着作废；在原来的基础上接着做的还留着', async (t) => {
	const { hub } = await still(t, { agents: ['A'] }), mine = (issue) => ({ by: 'A', issue }), states = () => hub.all('select state from consensus order by id').map((row) => row.state);
	hub.myWork('A'); hub.claim('A');
	hub.agree(RULE, mine(1)); hub.block('A', 1, '做不下去'); hub.resolve(1, { action: 'reopen', note: '接着做', restart: false }); assert.deepEqual(states(), ['draft']);
	hub.claim('A'); hub.block('A', 1, '还是不行'); hub.resolve(1, { action: 'reopen', note: '重来', restart: true }); assert.deepEqual(states(), ['void']);
	hub.agree({ ...RULE, text: '另一条' }, mine(2)); hub.block('A', 2, '不用做了'); hub.resolve(2, { action: 'void', note: '终止' }); assert.deepEqual(states(), ['void', 'void']); assert.equal(hub.consensus().length, 0);
	assert.equal(hub.notice && hub.count("select count(*) n from notices where kind='agreed'"), 0, '没有生效过的不打扰人类');
});

test('两条任务同时要改同一条共识：先完成的生效，后一条必须对着新的重新定，不会两条互相矛盾的一起生效', async (t) => {
	const got = {}, day = (text, replaces) => ({ kind: '约定', text: `日期写成 ${text}`, why: '各有各的理由', replaces });
	const p = await project({ agents: ['A', 'B'], leaves: [leaf('z'), leaf('a', null, { deps: ['z'] }), leaf('b', null, { deps: ['z'] })],
		agent: async (s) => {
			await s.call('record_consensus', s.issue === 1 ? day('2026-12-31') : day(s.issue === 2 ? '2026/12/31' : '12-31', 1));
			if (s.issue < 3) return coder(() => p.hub)(s);
			await idle(s, () => s.notes.length > 0); got.note = s.notes[0]; s.put({ 'src/b.mjs': 'export const b = 1;\n' }); await s.call('check');
			got.refused = await s.call('finish', { approach: 'x', note: 'x' }); await s.call('record_consensus', { kind: '取消', why: '按现在的做', replaces: p.hub.drafts(3)[0].id }); await s.call('finish', { approach: 'x', note: 'x' });
		} });
	t.after(p.close); await p.until(() => p.notices('delivered').length === 1);
	assert.deepEqual(p.hub.consensus().map((row) => row.text), ['日期写成 2026/12/31']);
	assert.match(got.note, /2026\/12\/31\n {2}取代共识 1，旧的不再作数/); assert.match(got.refused, /不能交付。共识 \d 要取代的共识 1 已经不作数了，现在是共识 \d：日期写成 2026\/12\/31/);
});

test('两条任务用同样的内容取代同一条：不算冲突，后完成的不用返工，也只留一条', async (t) => {
	const { hub } = await still(t, { agents: ['A', 'B'], leaves: [leaf('z'), leaf('a'), leaf('b')] }), day = (text, replaces) => ({ ...RULE, text: `日期写成 ${text}`, replaces });
	for (const name of ['A', 'B']) hub.myWork(name); hub.claim('A', 2); hub.claim('B', 1);
	const finish = (name, id) => { hub.submit(name, id, { mode: 'code', head: 'a'.repeat(40), note: 'x' }); const issue = hub.dispatch('Q'); hub.verdict('Q', id, { head: issue.head, pass: true, agreed: hub.live }); if (hub.held(id)) return 'held'; hub.merged(id, 'b'.repeat(40)); return hub.issue(id).result; };
	hub.agree(day('2026-12-31'), { by: 'A', issue: 1 }); assert.equal(finish('A', 1), 'done');
	for (const [by, issue] of [['A', 2], ['B', 3]]) hub.agree(day('2026/12/31', 1), { by, issue });
	assert.equal(finish('A', 2), 'done'); assert.deepEqual(hub.outdated(3), []); assert.equal(finish('B', 3), 'done');
	assert.deepEqual(hub.all('select state from consensus').map((row) => row.state), ['replaced', 'active', 'void']);
});

test('合并的那一瞬间共识变了：代码已经进了主分支，拦不住，但 PMO 集成审查时会看到这条任务没有对照过', async (t) => {
	const p = await project({ leaves: [leaf('a')], autostart: false }), { repo } = p.engine.kit, advance = repo.advance.bind(repo); let done = 0;
	repo.advance = async (...args) => { if (++done === 1) p.hub.agree(RULE); return advance(...args); };
	t.after(p.close); p.engine.start(); await p.until(() => p.notices('delivered').length === 1);
	const { brief } = p.trace.find((row) => row.kind === 'integrate'); assert.match(brief, /审查之后又变了的共识[\s\S]*#1「.*」：共识 1/);
});

test('只针对某条任务或目标的，只告诉有关的人；范围变窄、取消时，原来受约束的人也要知道', async (t) => {
	const { hub } = await still(t, { goals: [{ id: 'G1', text: '甲' }, { id: 'G2', text: '乙' }], leaves: [leaf('a'), leaf('b'), leaf('c', null, { goal: 'G2' })] }), [a, b, c] = [1, 2, 3].map((id) => ({ id, leaf: 'abc'[id - 1] }));
	hub.myWork('A');                                                        // 有人在线，任务才发布
	const seen = (issue, since = 0) => hub.changes(issue, since).map((row) => row.id), sees = (issue) => hub.consensus(issue).map((row) => row.id);
	hub.agree(RULE); hub.agree({ ...RULE, text: '只给 a', applies: ['#1'] }); hub.agree({ ...RULE, text: '只给乙', applies: ['g2'] });
	assert.deepEqual([sees(a), sees(b), sees(c)], [[1, 2], [1], [1, 3]]); assert.deepEqual([seen(a), seen(b), seen(c)], [[1, 2], [1], [1, 3]]);
	hub.agree({ ...RULE, text: '只有 a 还用中文', applies: ['a'], replaces: 1 }); assert.deepEqual([sees(a), sees(b), sees(c)], [[2, 4], [], [3]]); assert.deepEqual([seen(b, 3), seen(c, 3)], [[4], [4]], '共识 1 不再管 b 和 c，要告诉它们');
	hub.agree({ kind: '取消', why: '不分了', replaces: 3 }); assert.deepEqual([seen(a, 4), seen(b, 4), seen(c, 4)], [[], [], [5]]); assert.deepEqual(sees(c), []);
});

test('内容一样的不重复记：会话中断后重做、两条任务各提了一遍，都只留一条', async (t) => {
	const { hub } = await still(t, { agents: ['A', 'B'] }); hub.myWork('A'); hub.myWork('B'); hub.claim('A', 1); hub.claim('B', 1);
	const mine = (by, issue) => hub.agree(RULE, { by, issue });
	assert.equal(mine('A', 1).row.id, mine('A', 1).row.id); assert.equal(mine('A', 1).again, true); mine('B', 2);
	for (const [name, id] of [['A', 1], ['B', 2]]) { hub.submit(name, id, { mode: 'code', head: 'a'.repeat(40), note: 'x' }); const issue = hub.dispatch('Q'); hub.verdict('Q', id, { head: issue.head, pass: true, agreed: hub.live }); hub.merged(id, 'b'.repeat(40)); }
	assert.equal(hub.consensus().length, 1); assert.equal(hub.agree(RULE).row.by, 'PMO', 'PMO 也这么定，分量变了，取代工程师那条'); assert.equal(hub.consensus().length, 1); assert.equal(hub.agree(RULE).again, true);
});

test('查得到来龙去脉：旧的写明不作数、被谁取代；默认清单里只有现在有效的；依据是人类的原话', async (t) => {
	const got = {};
	const p = await project({ leaves: [leaf('a')], agent: async (s) => { for (const [name, args] of Object.entries({ list: {}, all: { id: '共识' }, old: { id: '共识 1' }, now: { id: '共识2' }, find: { find: '错误信息' } })) got[name] = await s.call('read_memory', args); await coder(() => p.hub)(s); }, autostart: false });
	t.after(p.close); const { hub } = p; hub.agree({ ...RULE, said: hub.hear('错误信息用中文，别用英文', 'done') }); hub.agree({ ...RULE, text: '错误信息中英文都要有', why: '有外国同事', replaces: 1, said: hub.hear('有外国同事，中英文都要', 'done') });
	p.engine.start(); await p.until(() => p.notices('delivered').length === 1);
	assert.match(got.list, /共识 2（约定，人类定的）：错误信息中英文都要有/); assert.doesNotMatch(got.list, /错误信息一律用中文/); assert.match(got.all, /已经不作数的[\s\S]*共识 1/); assert.doesNotMatch(got.all, /错误信息一律用中文/);
	assert.match(got.old, /已被共识 2 取代[\s\S]*这一条不作数，不要照它做。现在是：共识 2.*中英文都要有[\s\S]*错误信息一律用中文/); assert.match(got.now, /人类说：有外国同事，中英文都要[\s\S]*共识 1：错误信息一律用中文/);
	assert.match(got.find, /- 共识 1｜已被共识 2 取代，内容：错误信息一律用中文/); assert.match(got.find, /- 共识 2｜内容：/);
});

test('断电重启：生效的、待审的都在，审到一半的重新投递后照样看得到', async (t) => {
	let turns = 0;
	const p = await project({ leaves: [leaf('a')], agent: async (s) => { await s.call('record_consensus', { ...RULE, text: '数据存 JSON' }); await coder(() => p.hub)(s); }, qa: async (s) => { if (++turns === 1) await s.wait(60_000); await approve(s); } });
	t.after(() => p.close()); await p.until(() => turns === 1); p.hub.agree(RULE); await p.reopen(); await p.until(() => p.notices('delivered').length === 1);
	const last = briefs(p, 'qa', 1).at(-1); assert.match(last, /错误信息一律用中文/); assert.match(last, /待审查）：数据存 JSON/); assert.deepEqual(p.hub.consensus().map((row) => row.text), ['数据存 JSON', '错误信息一律用中文']);
});

test('设计任务的答复，依赖它的任务开场就看到全文；代码任务看到交付说明', async (t) => {
	const p = await project({ leaves: [{ ...leaf('d', null, { kind: 'reply' }), detail: JSON.stringify({ answer: '数据放在 ledger.json，金额存整数分。' }) }, leaf('a', null, { deps: ['d'] }), leaf('b', null, { deps: ['a'] })] });
	t.after(p.close); await p.until(() => p.notices('delivered').length === 1);
	assert.match(briefs(p, 'agent', 2)[0], /依赖的任务交了什么\n### #1「d」的答复\n数据放在 ledger\.json，金额存整数分。/); assert.match(briefs(p, 'qa', 2)[0], /金额存整数分/, 'QA 也要拿它对照'); assert.match(briefs(p, 'agent', 3)[0], /#2「a」：已完成，自测通过/);
});

test('PMO 看得到自己问过什么，才看得懂人类在回答哪一句', async (t) => {
	let brief = '';
	const p = await project({ leaves: [leaf('a')], pmo: async (s) => { if (/选 A/.test(s.brief) && !brief) { brief = s.brief; return '好'; } if (s.kind === 'talk') await s.call('ask_human', { question: '导出用 A 逗号还是 B 制表符？' }); return '稍等'; } });
	t.after(p.close); p.engine.say('做导出'); await p.until(() => p.notices('question').length === 1 && p.hub.unheard().length === 0); p.engine.say('选 A'); await p.until(() => brief !== '');
	assert.match(brief, /PMO 提问：导出用 A 逗号还是 B 制表符？[\s\S]*对话 \d+ 人类：选 A/);
});
