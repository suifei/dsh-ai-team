/** 共享记忆：全队的目标、提案、任务、留言、对话和每次会话的经过，谁都能用同一个工具查。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { approve, BASE, coder, leaf, project, put, repo } from './kit.js';
import { readMemory } from '../../lib/core/memory.js';
import { Hub } from '../../lib/core/hub.js';
import { DEFAULTS } from '../../lib/core/config.js';

const GOAL = '交付时长工具。第一节 单位：支持 ms、s、m。第二节 错误信息：空串报“时长不能为空”。';

test('三个角色用的是同一个工具：不填列目录，按编号取到原文，编号写法不一样也认得', async (t) => {
	const got = new Map(), look = async (s) => {
		if (got.has(s.role)) return;
		const ask = {}; for (const id of ['', 'G1', '目标 g1', 'a', '任务 a', '#1', '1', '提案 1', '提案#1', '对话', 'G9']) ask[id] = await s.call('read_memory', id ? { id } : {});
		got.set(s.role, ask); assert.match(s.system, /read_memory/, `${s.role} 不知道有共享记忆`);
	};
	const p = await project({ goals: [{ id: 'G1', text: GOAL }], leaves: [leaf('a', null, { accept: '错误信息符合 G1 第二节' }), leaf('b', null, { deps: ['a'] })],
		agent: async (s) => { await look(s); await coder(() => p.hub)(s); }, qa: async (s) => { await look(s); await approve(s); }, pmo: async (s) => { await look(s); return '没有缺口'; } });
	t.after(p.close);
	p.engine.say('空串一定要报错'); await p.until(() => p.notices('delivered').length === 1);
	assert.deepEqual([...got.keys()].sort(), ['agent', 'pmo', 'qa']);
	for (const [role, ask] of got) {
		for (const id of ['G1', '提案 1', '#1', '对话']) assert.ok(ask[''].includes(id), `${role} 的目录里没有 ${id}`);
		assert.ok(ask.G1.includes(GOAL)); assert.equal(ask['目标 g1'], ask.G1);
		assert.match(ask.a, /错误信息符合 G1 第二节/); for (const id of ['任务 a', '#1', '1']) assert.match(ask[id], /错误信息符合 G1 第二节/, id);
		assert.match(ask['提案 1'], /示例/); assert.ok(ask['提案 1'].includes(GOAL)); assert.match(ask['提案 1'], /人类已确认/); assert.match(ask['提案#1'], /示例/);
		assert.match(ask['对话'], /人类.*空串一定要报错/s);
		assert.match(ask.G9, /没有.*G9/s); assert.ok(ask.G9.includes('提案 1'), '找不到时给出目录，不用再问一次');
	}
});

test('按关键词找遍所有记录，结果写明在哪一份里；也能只在一份里找', async (t) => {
	const seen = {};
	const p = await project({ goals: [{ id: 'G1', text: GOAL }], leaves: [leaf('a'), leaf('b', null, { deps: ['a'] })],
		agent: async (s) => {
			if (s.issue === 2) for (const [name, args] of Object.entries({ word: { find: '时长不能为空' }, two: { find: '按要求 实现' }, both: { find: '空串 不存在的词' }, inside: { id: 'G1', find: '第二节' }, none: { id: 'G1', find: '没写过' } })) seen[name] = await s.call('read_memory', args);
			await coder(() => p.hub)(s);
		} });
	t.after(p.close);
	await p.until(() => p.notices('delivered').length === 1);
	assert.match(seen.word, /G1/); assert.match(seen.word, /提案 1/); assert.match(seen.word, /时长不能为空/);
	assert.match(seen.two, /#1/, '留言和尝试记录也找得到');
	assert.match(seen.both, /没有哪一段同时包含这 2 个词/, '几个词要同时出现，凑不齐时说清楚'); assert.match(seen.both, /G1/, '并给出最接近的，不用再猜一次');
	assert.match(seen.inside, /第二节/); assert.match(seen.none, /没有找到/);
});

test('仓库文档、技能、MCP、人类发的附件、人类放在主目录里的文件，都用同一个工具查得到', async (t) => {
	const got = {}, long = Array.from({ length: 200 }, (_, n) => `第 ${n + 1} 条：${n % 90 === 10 ? '金额一律存整数分' : '说明文字'.repeat(4)}`).join('\n');
	const library = { pages: async () => [{ id: '技能 发版', about: '怎么发版', load: async () => '先跑测试，再改版本号' }, { id: 'MCP jira', about: '已连接，工具：find', load: async () => 'find：查工单' }], path: (block) => `/附件/${block.attachment.name}` };
	const p = await project({ files: { ...BASE, 'docs/设计.md': `# 存储设计\n\n${long}\n`, 'README.md': '# 示例\n' }, library, leaves: [leaf('a')], autostart: false,
		agent: async (s) => {
			for (const [name, args] of Object.entries({ list: {}, doc: { id: 'docs/设计.md' }, short: { id: '设计.MD' }, inside: { id: 'docs/设计.md', find: '整数分' }, find: { find: '整数分' }, docs: { id: '文档' }, skills: { id: '技能' }, skill: { id: '技能 发版' }, mcp: { id: 'mcp' }, server: { id: 'MCP jira' }, chat: { id: '对话' }, name: { find: '样例.csv' }, project: { id: '项目' }, miss: { find: '绝对没有的词' } })) got[name] = await s.call('read_memory', args);
			await coder(() => p.hub)(s);
		} });
	t.after(p.close); put(p.root, { '价目表.txt': '苹果 3 元\n' }); p.engine.say('按样例做', [{ type: 'file', attachment: { attachmentId: `sha256:${'a'.repeat(64)}`, bytes: 3, name: '样例.csv' } }]);
	p.hub.tx(() => p.hub.set('human_files', { '价目表.txt': { mark: 'x', use: 'use', note: '价格以它为准' } })); p.engine.start(); await p.until(() => p.notices('delivered').length === 1);
	assert.match(got.list, /docs\/设计\.md：存储设计/); assert.match(got.list, /技能：1 个[\s\S]*MCP：1 个/); assert.match(got.docs, /README\.md：示例/);
	assert.match(got.doc, /第 200 条/); assert.equal(got.short, got.doc, '只写文件名、大小写不同也认得'); assert.match(got.inside, /找到 3 处/); for (const n of [11, 101, 191]) assert.match(got.inside, new RegExp(`第 ${n} 条：金额`));
	assert.match(got.find, /- docs\/设计\.md｜文档，第 13、103、193 行：/); assert.match(got.skills, /技能 发版：怎么发版/); assert.match(got.skill, /先跑测试，再改版本号/); assert.match(got.mcp, /MCP jira：已连接/); assert.match(got.server, /查工单/);
	assert.match(got.chat, /文件 样例\.csv：\/附件\/样例\.csv/); assert.match(got.name, /- 对话 1｜/); assert.ok(got.project.includes(`${join(p.root, '价目表.txt')}：价格以它为准`), got.project); assert.match(got.miss, /没有找到“绝对没有的词”。换个说法/);
});

test('同一段内容在很多次会话里出现过，只列一次，其余写编号', async (t) => {
	const p = await project({ autostart: false }); t.after(p.close); const { hub } = p, steps = [{ at: 1, kind: '结果', text: '税率按 2026 年的新表' }];
	const runs = [1, 2, 3].map(() => { const id = hub.recordStart({ role: 'qa', member: 'Q', kind: 'review' }); hub.recordRef(id, `s${id}`); hub.recordEnd(id, { ms: 1, outcome: 'done' }); return id; });
	const kit = { ...p.engine.kit, library: { ...p.engine.kit.library, transcript: async () => steps } }, text = await readMemory(kit, { find: '税率' });
	assert.equal(text.match(/税率按 2026/g).length, 1); assert.match(text, new RegExp(`- 会话 ${runs[2]}｜[\\s\\S]*内容和上面一样的：会话 ${runs[1]}、会话 ${runs[0]}`));
	assert.doesNotMatch(await readMemory(kit, { find: '税率' }, runs[2]), new RegExp(`会话 ${runs[2]}`), '正在查的这次会话自己说过的不算');
});

test('会话也在记忆里：QA 判通过没有留言，别人照样查得到它看了什么、最后说了什么', async (t) => {
	let task = '', session = '', board = '';
	const p = await project({ leaves: [leaf('a'), leaf('b', null, { deps: ['a'] })],
		qa: async (s) => { s.shell('node --version'); await s.call('verdict', { pass: true }); }, agent: async (s) => {
			if (s.issue === 2) {
				task = await s.call('read_memory', { id: 'a' }); const id = /(会话 \d+)[^\n]*审查 #1/.exec(task)?.[1];
				assert.ok(id, `任务里看不到审查它的会话：\n${task}`);
				session = await s.call('read_memory', { id }); board = await s.call('read_memory');
			}
			await coder(() => p.hub)(s);
		} });
	t.after(p.close);
	await p.until(() => p.notices('delivered').length === 1);
	assert.match(session, /审查 #1/); assert.match(session, /用 verdict/); assert.match(session, /pass: true/, '用了什么工具、参数是什么');
	const file = /原文在 (\S+\.md)/.exec(session)?.[1]; assert.ok(file && existsSync(file), session); assert.match(readFileSync(file, 'utf8'), /用 verdict/);
	assert.match(board, /会话 \d+/, '目录里列出最近的会话');
	assert.match(task, /已合并到主分支，提交 [0-9a-f]{10}/, '合并到了哪个提交');
});

test('会话做到一半断电：记录还在，接着做的工程师开场就知道去看哪一次', async (t) => {
	let turns = 0, before = '';
	const p = await project({ leaves: [leaf('a')], agent: async (s) => {
		if (++turns === 1) { s.put({ 'src/half.mjs': 'export const half = 1;\n' }); await s.call('check'); await s.wait(60_000); }
		const id = /会话 \d+/.exec(s.brief)?.[0]; assert.ok(id, `开场消息没说上一次会话中断了：\n${s.brief}`);
		before = await s.call('read_memory', { id }); await coder(() => p.hub)(s);
	} });
	t.after(() => p.close());
	await p.until(() => p.trace[0]?.calls.length === 1);
	p.hub.recordEnd = () => {};                                   // 断电：进程没了，来不及写结束
	await p.reopen(); await p.until(() => p.notices('delivered').length === 1);
	assert.match(before, /用 check/); assert.match(before, /中断/);
	assert.equal(p.hub.count("select count(*) n from runs where outcome='running'"), 0, '没有一直显示进行中的会话');
});

test('老项目的任务库打开就能用：以前的会话没有编号，照样列得出来，只是没有经过', async () => {
	const root = repo(), file = join(root, 'old.db'), old = new DatabaseSync(file);
	old.exec("create table runs(id integer primary key, issue integer, epoch integer not null default 0, role text not null, member text not null, model text, kind text not null, steps integer not null, input integer not null, output integer not null, ms integer not null, outcome text not null, at integer not null); insert into runs(role,member,kind,steps,input,output,ms,outcome,at) values('qa','白砚','review',5,10,10,1000,'done',1)");
	old.close();
	const { readMemory } = await import('../../lib/core/memory.js'), hub = new Hub(file, DEFAULTS);
	try {
		const kit = { hub, repo: { save: () => 'x.md', docs: async () => [] }, team: { text: '' }, ruleFiles: () => [], library: { transcript: async () => { throw new Error('不该去读'); }, pages: async () => [], path: () => undefined, standing: () => [] } };
		assert.match(await readMemory(kit, {}), /会话 1.*白砚/); assert.match(await readMemory(kit, { id: '会话 1' }), /没有留下经过/);
	} finally { hub.close(); }
});
