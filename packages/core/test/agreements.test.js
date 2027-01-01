/** 共识：全队都要照做的事。谁能定、什么时候生效、正在做的人怎么知道、变了以后谁来拦，全部由程序保证。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { integrated, approve, coder, leaf, project, refused, untimed } from './kit.js';

const RULE = { kind: 'convention', text: '错误信息一律用中文', why: '用户都是中文用户' };
const briefs = (p, role, issue) => p.trace.filter((row) => row.role === role && row.issue === issue).map((row) => untimed(row.brief));
const idle = async (s, until) => { while (!until()) { s.shell('node --version'); await new Promise((resolve) => setTimeout(resolve, 5)); } };
/** 不启动调度，只有任务库，用来核对规则。 */
const still = async (t, more = {}) => { const p = await project({ autostart: false, leaves: [leaf('a'), leaf('b')], ...more }); t.after(p.close); return p; };

test('人类中途补充一句：PMO 记下来，正在做的工程师下一步就收到，QA 和后面的任务开场就看得到，人类也看得到', async (t) => {
	let note = '', answer = '';
	const p = await project({ leaves: [leaf('a'), leaf('b', null, { deps: ['a'] })],
		agent: async (s) => { if (s.issue === 1) { await idle(s, () => s.notes.length > 0); note = s.notes[0]; assert.match(await s.call('read_task'), /错误信息一律用中文/, '重看任务说明时，开场以后的通知也在'); } await coder(() => p.hub)(s); },
		pmo: async (s) => { const said = /chat (\d+), human, not answered yet: 补充/.exec(untimed(s.brief)); if (s.kind === 'talk' && said) answer = await s.call('record_agreement', { ...RULE, kind: 'requirement', said: Number(said[1]) }); return integrated(s, '好的'); } });
	t.after(p.close);
	await p.until(() => p.trace.some((row) => row.role === 'agent')); p.engine.say('补充：错误信息一律用中文'); await p.until(() => p.notices('delivered').length === 1);
	assert.match(untimed(note), /^Notice from the program: the agreements have changed\. From now on follow the new version:\n- agreement 1 \(requirement, set by the human\): 错误信息一律用中文/); assert.match(answer, /^Recorded as agreement 1, effective immediately\.[\s\S]*Being told now, and checking against it before they hand in: #1 “a”\./);
	assert.doesNotMatch(briefs(p, 'agent', 1)[0], /错误信息一律用中文/, '开场时还没有');
	for (const brief of [briefs(p, 'qa', 1)[0], briefs(p, 'agent', 2)[0], briefs(p, 'qa', 2)[0]]) assert.match(untimed(brief), /## Agreements\n[\s\S]*agreement 1 \(requirement, set by the human\): 错误信息一律用中文/);
	assert.match(p.notices('agreed')[0].text, /已记为共识 1.*错误信息一律用中文/); assert.equal(p.notices('agreed').length, 1);
});

test('交付、下结论的前一刻共识变了：先退回来看，看过才算数，不会带着旧的共识交上去', async (t) => {
	const got = {};
	const p = await project({ leaves: [leaf('a')],
		agent: async (s) => { s.put({ 'src/x.mjs': 'export const x = 1;\n' }); await s.call('check'); p.hub.agreements.record(RULE); got.finish = await s.call('finish', { approach: 'x', note: 'x' }); await s.call('finish', { approach: 'x', note: 'x' }); },
		qa: async (s) => { if (!got.verdict) { p.hub.agreements.record({ ...RULE, text: '退出码一律是 2' }); got.verdict = await s.call('verdict', { pass: true }); } await s.call('verdict', { pass: true }); } });
	t.after(p.close); await p.until(() => p.notices('delivered').length === 1);
	assert.match(got.finish, /^finish was not carried out yet\. [\s\S]*错误信息一律用中文[\s\S]*Compare what you were about to do with this\. If it still fits, call finish again\.$/); assert.match(got.verdict, /^verdict was not carried out yet\. [\s\S]*退出码一律是 2/); assert.doesNotMatch(got.verdict, /错误信息一律用中文/, '开场时已经给过的不重复');
	assert.equal(p.trace.filter((row) => row.role === 'qa').length, 1, '看过了就不用再审一次');
});

test('审查通过、等着合并的时候共识变了：退回去对照新的再审一次，不算打回，不会没对照过就进主分支', async (t) => {
	let merged = 0;
	const p = await project({ leaves: [leaf('a')], autostart: false }), { ci } = p.engine, trial = ci.trial.bind(ci);
	ci.trial = async (...args) => { merged += 1; if (merged === 1) p.hub.agreements.record(RULE); return trial(...args); };
	t.after(p.close); p.engine.start(); await p.until(() => p.notices('delivered').length === 1);
	const reviews = briefs(p, 'qa', 1); assert.equal(reviews.length, 2); assert.equal(merged, 2, '第一次试合并的结果作废');
	assert.match(reviews[1], /错误信息一律用中文/); assert.match(reviews[1], /The agreements changed after the review: agreement 1\. The result has to be reviewed again/); assert.equal(p.hub.issue(1).round, 0);
});

test('工程师提的先只在自己的任务里有效：QA 一起审，打回了可以改，任务完成才对全队生效', async (t) => {
	const got = {}; let other;
	const p = await project({ agents: ['A', 'B'], leaves: [leaf('a'), leaf('b')], qas: ['Q'],
		agent: async (s) => {
			if (s.issue === 2) { got.early = s.brief; await idle(s, () => s.notes.length > 0); got.note = s.notes[0]; return coder(() => p.hub)(s); }
			if (!got.first) got.first = await s.call('record_agreement', { kind: 'design', text: '数据存成 a.json', why: '别的命令要读' });
			else { got.again = s.brief; got.second = await s.call('record_agreement', { kind: 'design', text: '数据存成 data.json，字段见 docs', why: 'QA 说名字太随意', replaces: 1 }); }
			await coder(() => p.hub)(s);
		},
		qa: async (s) => { if (s.issue === 1 && !other) { other = s.brief; await s.call('verdict', { pass: false, problems: [{ where: 'agreement 1', now: '名字随意', expect: '说得清用途', verify: '看名字' }] }); } if (s.issue === 1) got.review = s.brief; await approve(s); } });
	t.after(p.close); await p.until(() => p.notices('delivered').length === 1);
	assert.match(got.first, /^Recorded as agreement 1\. For now it applies to this task only\./); assert.doesNotMatch(got.early, /a\.json/);
	assert.match(untimed(other), /## Agreements the engineer proposes in this task, to be reviewed together with the result\n[\s\S]*agreement 1 \(design, proposed by A, not reviewed yet\): 数据存成 a\.json\n {2}Reason: 别的命令要读/); assert.match(got.again, /## Agreements you proposed in this task\n[\s\S]*agreement 1/);
	assert.match(got.review, /data\.json/); assert.doesNotMatch(got.review, /not reviewed yet\): 数据存成 a\.json/, '改掉的那条不再给 QA 审');
	assert.match(untimed(got.note), /agreement 2 \(design, proposed by A\): 数据存成 data\.json/); assert.deepEqual(p.hub.list('agreements').map((row) => row.state), ['void', 'active']);
	assert.match(p.notices('agreed')[0].text, /A在 #1 里提的，审查已通过：共识 2/);
	const integrate = p.trace.find((row) => row.kind === 'integrate' && /# Agreements that have just come into force/.test(row.brief)); assert.ok(integrate, 'PMO 集成审查时要看一眼新生效的共识');
});

test('两条任务同时要改同一条共识：先完成的生效，后一条必须对着新的重新定，不会两条互相矛盾的一起生效', async (t) => {
	const got = {}, day = (text, replaces) => ({ kind: 'convention', text: `日期写成 ${text}`, why: '各有各的理由', replaces });
	const p = await project({ agents: ['A', 'B'], leaves: [leaf('z'), leaf('a', null, { deps: ['z'] }), leaf('b', null, { deps: ['z'] })],
		agent: async (s) => {
			await s.call('record_agreement', s.issue === 1 ? day('2026-12-31') : day(s.issue === 2 ? '2026/12/31' : '12-31', 1));
			if (s.issue < 3) return coder(() => p.hub)(s);
			await idle(s, () => s.notes.length > 0); got.note = s.notes[0]; s.put({ 'src/b.mjs': 'export const b = 1;\n' }); await s.call('check');
			got.refused = await s.call('finish', { approach: 'x', note: 'x' }); await s.call('record_agreement', { kind: 'cancel', why: '按现在的做', replaces: p.hub.agreements.drafts(3)[0].id }); await s.call('finish', { approach: 'x', note: 'x' });
		} });
	t.after(p.close); await p.until(() => p.notices('delivered').length === 1);
	assert.deepEqual(p.hub.agreements.active().map((row) => row.text), ['日期写成 2026/12/31']);
	assert.match(got.note, /2026\/12\/31\n {2}Replaces agreement 1, which no longer applies/); assert.match(got.refused, /^This cannot be handed in\. Agreement \d was meant to replace agreement 1, which no longer applies\. The current one is agreement \d: 日期写成 2026\/12\/31/);
});

test('合并的那一瞬间共识变了：代码已经进了主分支，拦不住，但 PMO 集成审查时会看到这条任务没有对照过', async (t) => {
	const p = await project({ leaves: [leaf('a')], autostart: false }), { repo } = p.engine.kit, advance = repo.advance.bind(repo); let done = 0;
	repo.advance = async (...args) => { if (++done === 1) p.hub.agreements.record(RULE); return advance(...args); };
	t.after(p.close); p.engine.start(); await p.until(() => p.notices('delivered').length === 1);
	const { brief } = p.trace.find((row) => row.kind === 'integrate'); assert.match(brief, /# Agreements that changed after a review\n[\s\S]*#1 “.*”: agreement 1/);
});

test('查得到来龙去脉：旧的写明不作数、被谁取代；默认清单里只有现在有效的；依据是人类的原话', async (t) => {
	const got = {};
	const p = await project({ leaves: [leaf('a')], agent: async (s) => { for (const [name, args] of Object.entries({ list: {}, all: { id: '共识' }, old: { id: '共识 1' }, now: { id: '共识2' }, find: { find: '错误信息' } })) got[name] = await s.call('read_memory', args); await coder(() => p.hub)(s); }, autostart: false });
	t.after(p.close); const { hub } = p; hub.agreements.record({ ...RULE, said: hub.chat.hear('错误信息用中文，别用英文', 'done') }); hub.agreements.record({ ...RULE, text: '错误信息中英文都要有', why: '有外国同事', replaces: 1, said: hub.chat.hear('有外国同事，中英文都要', 'done') });
	p.engine.start(); await p.until(() => p.notices('delivered').length === 1);
	assert.match(untimed(got.list), /agreement 2 \(convention, set by the human\): 错误信息中英文都要有/); assert.doesNotMatch(got.list, /错误信息一律用中文/); assert.match(got.all, /## No longer in force[^\n]*\nagreement 1$/); assert.doesNotMatch(got.all, /错误信息一律用中文/);
	assert.match(got.old, /replaced by agreement 2\)[\s\S]*This one does not apply\. Do not follow it\. The current one is agreement 2 .*中英文都要有[\s\S]*错误信息一律用中文/); assert.match(untimed(got.now), /the human said: 有外国同事，中英文都要[\s\S]*agreement 1: 错误信息一律用中文/);
	got.find = untimed(got.find); assert.match(got.find, /- agreement 1 \| replaced by agreement 2, Text: 错误信息一律用中文/); assert.match(got.find, /- agreement 2 \| Text: /);
});

test('断电重启：生效的、待审的都在，审到一半的重新投递后照样看得到', async (t) => {
	let turns = 0;
	const p = await project({ leaves: [leaf('a')], agent: async (s) => { await s.call('record_agreement', { ...RULE, text: '数据存 JSON' }); await coder(() => p.hub)(s); }, qa: async (s) => { if (++turns === 1) await s.wait(60_000); await approve(s); } });
	t.after(() => p.close()); await p.until(() => turns === 1); p.hub.agreements.record(RULE); await p.reopen(); await p.until(() => p.notices('delivered').length === 1);
	const last = briefs(p, 'qa', 1).at(-1); assert.match(last, /错误信息一律用中文/); assert.match(last, /not reviewed yet\): 数据存 JSON/); assert.deepEqual(p.hub.agreements.active().map((row) => row.text), ['数据存 JSON', '错误信息一律用中文']);
});

test('设计任务的答复，依赖它的任务开场就看到全文；代码任务看到交付说明', async (t) => {
	const p = await project({ leaves: [{ ...leaf('d', null, { kind: 'reply' }), detail: JSON.stringify({ answer: '数据放在 ledger.json，金额存整数分。' }) }, leaf('a', null, { deps: ['d'] }), leaf('b', null, { deps: ['a'] })] });
	t.after(p.close); await p.until(() => p.notices('delivered').length === 1);
	assert.match(briefs(p, 'agent', 2)[0], /## What the tasks this one depends on delivered\nread_memory with the id of a task shows everything about it\.\n### Answer from #1 “d”\n数据放在 ledger\.json，金额存整数分。/); assert.match(briefs(p, 'qa', 2)[0], /金额存整数分/, 'QA 也要拿它对照'); assert.match(briefs(p, 'agent', 3)[0], /- #2 “a”: 已完成，自测通过/);
});

test('PMO 看得到自己问过什么，才看得懂人类在回答哪一句', async (t) => {
	let brief = '';
	const p = await project({ leaves: [leaf('a')], pmo: async (s) => { if (/选 A/.test(s.brief) && !brief) { brief = s.brief; return '好'; } if (s.kind === 'talk') await s.call('ask_human', { question: '导出用 A 逗号还是 B 制表符？' }); return '稍等'; } });
	t.after(p.close); p.engine.say('做导出'); await p.until(() => p.notices('question').length === 1 && p.hub.chat.unheard().length === 0); p.engine.say('选 A'); await p.until(() => brief !== '');
	assert.match(untimed(brief), /question from the PMO: 导出用 A 逗号还是 B 制表符？[\s\S]*chat \d+, human, not answered yet: 选 A/);
});
