/**
 * 任务库里存的每一种内容，三个角色都要查得到，也取得到原文。
 * 新加一张表、一列或一个键，要么接进共享记忆并在这里放一份样例，要么在 INTERNAL 里写明为什么不用查，否则当场失败。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { integrated, approve, coder, leaf, project } from './kit.js';

const m = (name) => `〔${name}〕`;
/** 每张表一行样例。带记号的列就是内容；状态都取“已经处理完”，调度不会去动它们。 */
const ROWS = {
	goals: { id: m('目标编号'), text: m('目标原文'), state: 'closed' },
	wbs: { id: m('任务编号'), goal: m('目标编号'), title: 'x', detail: 'x', accept: 'x', checks: [], kind: 'code', deps: [m('依赖')], prio: 0, setup: 0, scope: [], state: 'done', seq: 900 },
	issues: { id: 900, leaf: m('任务编号'), title: m('任务标题'), detail: m('任务说明'), accept: m('验收标准'), checks: [m('验收命令')], scope: [m('改动范围')], kind: 'code', status: 'closed', result: 'done', owner: m('工程师'), who: m('留给谁'), declared: [{ what: 'path', target: m('例外文件'), reason: m('例外理由') }], created_at: 1, updated_at: 1 },
	comments: [{ issue: 900, role: 'agent', member: m('留言成员'), body: m('留言'), round: 0, at: 1 }, { issue: 900, role: 'system', body: 'x', say: { say: 'approved', note: m('程序写的留言') }, round: 0, at: 1 }],
	proposals: { id: 900, text: m('提案'), goals: [{ id: 'G9', text: m('提案里的目标') }], state: 'superseded', at: 1 },
	attempts: { issue: 900, epoch: 0, n: 1, tier: 0, model: m('用的模型'), approach: m('做法'), verdict: 'same', before: { passed: 1, failed: 1, names: [] }, after: { passed: 1, failed: 1, names: [] }, note: [m('尝试的说明')], at: 1 },
	runs: { id: 900, issue: 900, role: 'qa', member: m('会话成员'), kind: 'review', steps: 1, input: 1, output: 1, ms: 1, outcome: 'done', at: 1, ref: 'seed', text: m('会话最后说的') },
	notices: { kind: 'kept', text: m('程序告诉人类的话'), sent: 1, at: 1 },
	agreements: { id: 900, kind: m('共识种类'), text: m('共识'), why: m('共识的原因'), applies: [m('适用范围')], by: m('谁定的'), issue: 900, run: 900, state: 'active', live: 900, at: 1 },
	chat: { who: m('发言人'), text: m('对话'), state: 'done', at: 1, files: [{ type: 'file', name: m('附件名') }] },
};
const KEYS = { human_acceptance: {id:77, checks:[], files:[], criteria:[], points:[{goal:'G9', expect:m('人类验收预期'), verify:m('人类验收步骤')}]}, acceptance_result:{revision:77,sha:'abc',ok:true,detail:m('验收执行证据')}, commands_detail: m('项目命令的试跑结果'), flaky: [m('同时跑会失败的命令')], human_files: { [m('人类放的文件')]: { mark: 'x', use: 'use', note: m('文件的用途') } }, outside: m('不是系统合并的提交') };
/** 不是内容，只给程序调度用。 */
const INTERNAL = {
	状态: ['agreements.state', 'comments.role', 'comments.step', 'goals.state', 'wbs.state', 'wbs.kind', 'issues.status', 'issues.result', 'issues.kind', 'issues.mode', 'proposals.state', 'attempts.verdict', 'runs.role', 'runs.kind', 'runs.outcome', 'notices.kind', 'chat.state'],
	'关联，展开后看得到对方的原文': ['wbs.goal', 'issues.leaf', 'runs.ref'],
	'成绩和提交号，展示时换成文字': ['issues.best', 'issues.best_score', 'issues.base_score', 'issues.head', 'issues.merged', 'attempts.before', 'attempts.after', 'attempts.sha'],
	'发布前的原稿，发布后以 issues 为准': ['wbs.title', 'wbs.detail', 'wbs.accept', 'wbs.checks', 'wbs.scope', 'wbs.who'],
	'谁在审、谁在线、用哪个模型': ['issues.reviewer', 'agents.name', 'runs.model'],
	调度队列: ['events.type', 'events.state', 'kv.k', 'kv.v'],
	宿主自己的编号: ['chat.ref', 'notices.answers'],
};
const INTERNAL_KEYS = { '未授权原话、提案草稿和签收状态，正文通过原会话和提问可追溯': ['indirect_chat', 'acceptance_queue', 'acceptance_pending', 'acceptance_signoff', 'acceptance_draft', 'acceptance_requested'], 计数和开关: ['known', 'commands_ok', 'told', 'nag', 'asked', 'outage', 'main_tests', 'halted', 'revising', 'language', 'integrate_tries', 'integration_wait', 'review_failures', 'last_sessions', 'integration_ok', 'ignored', 'blocked_tries', 'advancing', 'adopted', 'setup_answers', 'stale', 'team', 'rules_changed', 'rules_head', 'rule_files'], 每次会话的系统提示词里都有: ['commands'] };
const STEPS = [{ at: 1, kind: `called ${m('会话里调的工具')}`, text: m('工具参数') }, { at: 2, kind: 'result', text: m('工具结果') }, { at: 3, kind: 'said', text: m('会话里说的话') }];

const rowsOf = (table) => [ROWS[table] ?? []].flat();
const marks = (value) => JSON.stringify(value).match(/〔[^〕]+〕/g) ?? [];
const LIB = fileURLToPath(new URL('../lib', import.meta.url));
const pack = (value) => value !== null && typeof value === 'object' ? JSON.stringify(value) : value;

test('任务库里的每一列、每一个键，要么有样例，要么写明为什么不用查', async (t) => {
	const p = await project({ autostart: false }); t.after(p.close);
	const db = new DatabaseSync(join(p.root, '.ai-team', 'hub.db'), { readOnly: true }), skip = Object.values(INTERNAL).flat(), missing = [];
	for (const { name } of db.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%'").all())
		for (const { name: column, type } of db.prepare(`pragma table_info(${name})`).all()) if (/text/i.test(type) && !rowsOf(name).some((row) => marks(row[column] ?? '').length > 0) && !skip.includes(`${name}.${column}`)) missing.push(`${name}.${column}`);
	db.close();
	const used = new Set(readdirSync(LIB).flatMap((file) => [...readFileSync(join(LIB, file), 'utf8').matchAll(/(?:hub|this)\.(?:set|get)\('([a-z_]+)'/g)].map((row) => row[1])));
	for (const key of used) if (!(key in KEYS) && !Object.values(INTERNAL_KEYS).flat().includes(key)) missing.push(`键 ${key}`);
	assert.deepEqual(missing, [], '这些内容还没决定给不给成员查');
});

test('每个角色都能按关键词找到每一种内容，再按给的编号取到原文', async (t) => {
	const lost = {}, all = [...new Set(marks([ROWS, KEYS, STEPS]))];
	const look = async (s) => {
		if (lost[s.role]) return;
		const missing = lost[s.role] = [], has = s.tools.some((tool) => tool.name === 'read_memory');
		for (const mark of all) {
			if (!has) { if (!s.brief.includes(mark) && !s.system.includes(mark)) missing.push(mark); continue; }
			const found = await s.call('read_memory', { find: mark }), id = /^- (.+?) \| /m.exec(found)?.[1];
			if (!id) missing.push(`${mark}找不到`); else if (!(await s.call('read_memory', { id, find: mark })).includes(mark) || /^Nothing found/.test(await s.call('read_memory', { id, find: mark }))) missing.push(`${mark}按「${id}」取不到`);
		}
	};
	const p = await project({ autostart: false, leaves: [leaf('a')], steps: { seed: STEPS }, agent: async (s) => { await look(s); await coder(() => p.hub)(s); }, qa: async (s) => { await look(s); await approve(s); }, pmo: async (s) => { await look(s); return integrated(s); } });
	t.after(p.close);
	const db = new DatabaseSync(join(p.root, '.ai-team', 'hub.db'), { timeout: 5000 });
	for (const table of Object.keys(ROWS)) for (const row of rowsOf(table)) {
		const known = new Set(db.prepare(`pragma table_info(${table})`).all().map((column) => column.name)), names = Object.keys(row).filter((name) => known.has(name));
		db.prepare(`insert into ${table}(${names.join(',')}) values(${names.map(() => '?').join(',')})`).run(...names.map((name) => pack(row[name])));
	}
	db.close();
	p.hub.tx(() => { for (const [key, value] of Object.entries(KEYS)) p.hub.set(key, value); });
	p.engine.start(); await p.until(() => lost.agent && lost.qa && lost.pmo && p.notices('delivered').length === 1);
	assert.deepEqual(Object.fromEntries(Object.entries(lost).map(([role, rows]) => [role, rows.join('')])), { agent: '', qa: '', pmo: '' });
});
