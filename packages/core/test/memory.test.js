/** 共享记忆：全队的目标、提案、任务、留言、对话和每次会话的经过，谁都能用同一个工具查。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { integrated, approve, BASE, coder, leaf, masked, project, put, TIME } from './kit.js';
import { openMemory, readMemory } from '../lib/memory.js';

const GOAL = '交付时长工具。第一节 单位：支持 ms、s、m。第二节 错误信息：空串报“时长不能为空”。';

test('三个角色用的是同一个工具：不填列目录，按编号取到原文；编号写法不一样、用中文写也认得', async (t) => {
	const got = new Map(), look = async (s) => {
		if (got.has(s.role)) return;
		const ask = {}; for (const id of ['', 'G1', 'goal g1', '目标 g1', 'a', 'task a', '任务 a', '#1', '1', 'proposal 1', '提案 1', '提案#1', 'conversation', '对话', 'G9']) ask[id] = await s.call('read_memory', id ? { id } : {});
		got.set(s.role, ask); assert.match(s.system, /read_memory/, `${s.role} 不知道有共享记忆`);
	};
	const p = await project({ goals: [{ id: 'G1', text: GOAL }], leaves: [leaf('a', null, { accept: '错误信息符合 G1 第二节' }), leaf('b', null, { deps: ['a'] })],
		agent: async (s) => { await look(s); await coder(() => p.hub)(s); }, qa: async (s) => { await look(s); await approve(s); }, pmo: async (s) => { await look(s); return integrated(s); } });
	t.after(p.close);
	p.engine.say('空串一定要报错'); await p.until(() => p.notices('delivered').length === 1);
	assert.deepEqual([...got.keys()].sort(), ['agent', 'pmo', 'qa']);
	for (const [role, ask] of got) {
		for (const id of ['G1', 'proposal 1', '#1', 'conversation']) assert.ok(ask[''].includes(id), `${role} 的目录里没有 ${id}`);
		const same = (one, other) => assert.equal(masked(ask[one]), masked(ask[other]), `${one}、${other} 不是同一份`); assert.ok(ask.G1.includes(GOAL)); same('goal g1', 'G1'); same('目标 g1', 'G1'); same('提案 1', 'proposal 1'); same('对话', 'conversation');
		assert.match(ask.a, /错误信息符合 G1 第二节/); for (const id of ['task a', '任务 a', '#1', '1']) assert.match(ask[id], /错误信息符合 G1 第二节/, id);
		assert.match(ask['提案 1'], /示例/); assert.ok(ask['提案 1'].includes(GOAL)); assert.match(ask['提案 1'], new RegExp(`^# Proposal 1 \\(confirmed by the human\\)\\nLast changed ${TIME}\\. It is now ${TIME}\\.\\n`)); assert.match(ask['提案#1'], /示例/);
		assert.match(ask['对话'], /## chat 1, human, [^\n]*\n空串一定要报错/);
		assert.match(ask.G9, /^There is no record with the id “G9”\./); assert.ok(ask.G9.includes('proposal 1'), '找不到时给出目录，不用再问一次');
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
	assert.match(seen.word, /G1/); assert.match(seen.word, /proposal 1/); assert.match(seen.word, /时长不能为空/);
	assert.match(seen.two, /#1/, '留言和尝试记录也找得到');
	assert.match(seen.both, new RegExp(`^Found in \\d places, 2 records, the best match first\\.[^\\n]*\\n- G1 \\| ${TIME}, Text: `), '有一个词哪里都没有，照样给出含有另一个的，不用再猜一次');
	assert.match(seen.inside, /第二节/); assert.match(seen.none, /^Nothing found for “没写过” in G1\./);
});

test('仓库文档、技能、MCP、人类发的附件、人类放在主目录里的文件，都用同一个工具查得到', async (t) => {
	const got = {}, long = Array.from({ length: 200 }, (_, n) => `第 ${n + 1} 条：${n % 90 === 10 ? '金额一律存整数分' : '说明文字'.repeat(4)}`).join('\n');
	const library = { pages: async () => [{ id: 'skill 发版', about: '怎么发版', load: async () => '先跑测试，再改版本号' }, { id: 'MCP jira', about: 'connected; tools: find', load: async () => 'find：查工单' }], path: (file) => `/附件/${file.at}` };
	const p = await project({ files: { ...BASE, 'docs/设计.md': `# 存储设计\n\n${long}\n`, 'README.md': '# 示例\n' }, library, leaves: [leaf('a')], autostart: false,
		agent: async (s) => {
			for (const [name, args] of Object.entries({ list: {}, doc: { id: 'docs/设计.md' }, short: { id: '设计.MD' }, inside: { id: 'docs/设计.md', find: '整数分' }, find: { find: '整数分' }, docs: { id: '文档' }, skills: { id: '技能' }, skill: { id: '技能 发版' }, same: { id: 'skill 发版' }, mcp: { id: 'mcp' }, server: { id: 'MCP jira' }, chat: { id: '对话' }, name: { find: '样例.csv' }, project: { id: '项目' }, miss: { find: '绝对没有的词' } })) got[name] = await s.call('read_memory', args);
			await coder(() => p.hub)(s);
		} });
	t.after(p.close); put(p.root, { '价目表.txt': '苹果 3 元\n' }); p.engine.say('按样例做', [{ type: 'file', name: '样例.csv', at: '样例.csv' }]);
	p.hub.tx(() => p.hub.set('human_files', { '价目表.txt': { mark: 'x', use: 'use', note: '价格以它为准' } })); p.engine.start(); await p.until(() => p.notices('delivered').length === 1);
	assert.match(got.list, new RegExp(`\n- docs/设计\\.md \\(${TIME}\\): 存储设计`)); assert.match(got.list, /- skill: 1; the id “skill” lists them\n- MCP: 1; the id “MCP” lists them/); assert.match(got.docs, new RegExp(`\n- README\\.md \\(${TIME}\\): 示例`));
	assert.match(got.doc, /第 200 条/); assert.equal(masked(got.short), masked(got.doc), '只写文件名、大小写不同也认得'); assert.match(got.inside, new RegExp(`^Found in 3 places in docs/设计\\.md \\(last changed ${TIME}, it is now ${TIME}\\):`)); for (const n of [11, 101, 191]) assert.match(got.inside, new RegExp(`第 ${n} 条：金额`));
	for (const line of [13, 103, 193]) assert.match(got.find, new RegExp(`\n- docs/设计\\.md \\| ${TIME}, 存储设计, line ${line}: `)); assert.match(got.skills, new RegExp(`\n- skill 发版 \\(known since ${TIME}\\): 怎么发版`)); assert.match(got.skill, /先跑测试，再改版本号/); assert.equal(masked(got.same), masked(got.skill)); assert.match(got.mcp, new RegExp(`\n- MCP jira \\(known since ${TIME}\\): connected`)); assert.match(got.server, /查工单/);
	assert.match(got.chat, /\(file 样例\.csv at \/附件\/样例\.csv\)/); assert.match(got.name, /- chat 1 \| /); assert.ok(masked(got.project).includes(`- ${join(p.root, '价目表.txt')} (〔时间〕): 价格以它为准`), got.project); assert.match(got.miss, /^Nothing found for “绝对没有的词”\. Try other words, or the same in another language\./);
});

test('同一段内容在很多次会话里出现过，只列一次，其余写编号', async (t) => {
	const p = await project({ autostart: false }); t.after(p.close); const { hub } = p, steps = [{ at: 1, kind: 'result', text: '税率按 2026 年的新表' }];
	const runs = [1, 2, 3].map(() => { const id = hub.runs.start({ role: 'qa', member: 'Q', kind: 'review' }); hub.runs.ref(id, `s${id}`); hub.runs.end(id, { ms: 1, outcome: 'done' }); return id; });
	const kit = { ...p.engine.kit, library: { ...p.engine.kit.library, transcript: async () => steps } }; kit.memory = openMemory(kit, mkdtempSync(join(p.engine.repo.dir, 'm-')), () => {}); t.after(() => kit.memory.close()); const text = await readMemory(kit, { find: '税率' });
	assert.equal(text.match(/税率按 2026/g).length, 1); assert.match(text, new RegExp(`- session ${runs[2]} \\| [\\s\\S]*\\(the same is in session ${runs[1]}, session ${runs[0]}\\)`));
	assert.doesNotMatch(await readMemory(kit, { find: '税率' }, runs[2]), new RegExp(`session ${runs[2]}`), '正在查的这次会话自己说过的不算');
});

test('会话也在记忆里：QA 判通过没有留言，别人照样查得到它看了什么、最后说了什么', async (t) => {
	let task = '', session = '', board = '';
	const p = await project({ leaves: [leaf('a'), leaf('b', null, { deps: ['a'] })],
		qa: async (s) => { s.shell('node --version'); await s.call('verdict', { pass: true }); }, agent: async (s) => {
			if (s.issue === 2) {
				task = await s.call('read_memory', { id: 'a' }); const id = /(session \d+)[^\n]*reviewed #1/.exec(task)?.[1];
				assert.ok(id, `任务里看不到审查它的会话：\n${task}`);
				session = await s.call('read_memory', { id }); board = await s.call('read_memory');
			}
			await coder(() => p.hub)(s);
		} });
	t.after(p.close);
	await p.until(() => p.notices('delivered').length === 1);
	assert.match(session, /reviewed #1/); assert.match(session, /called verdict/); assert.match(session, /pass: true/, '用了什么工具、参数是什么');
	const file = /The full text is in (\S+\.md)/.exec(session)?.[1]; assert.ok(file && existsSync(file), session); assert.match(readFileSync(file, 'utf8'), /called verdict/);
	assert.match(board, /session \d+/, '目录里列出最近的会话');
	assert.match(task, /Merged into the main branch as [0-9a-f]{10}\./, '合并到了哪个提交');
});

test('会话做到一半断电：记录还在，接着做的工程师开场就知道去看哪一次', async (t) => {
	let turns = 0, before = '';
	const p = await project({ leaves: [leaf('a')], agent: async (s) => {
		if (++turns === 1) { s.put({ 'src/half.mjs': 'export const half = 1;\n' }); await s.call('check'); await s.wait(60_000); }
		const id = /session \d+/.exec(s.brief)?.[0]; assert.ok(id, `开场消息没说上一次会话中断了：\n${s.brief}`);
		before = await s.call('read_memory', { id }); await coder(() => p.hub)(s);
	} });
	t.after(() => p.close());
	await p.until(() => p.trace[0]?.calls.length === 1);
	p.hub.runs.end = () => {};                                   // 断电：进程没了，来不及写结束
	await p.reopen(); await p.until(() => p.notices('delivered').length === 1);
	assert.match(before, /called check/); assert.match(before, /interrupted/);
	assert.equal(p.hub.count('runs', { outcome: 'running' }), 0, '没有一直显示进行中的会话');
});

test('宿主给了向量服务：意思相近、字面不同的也查得到；服务坏了照常能查，只记一笔；没给就只按字面找', async (t) => {
	const near = (text) => [Number(/金额|价钱/.test(text)), Number(/日期/.test(text)), 0.1]; let broken = false; const embed = async (texts) => { if (broken) throw new Error('向量服务连不上'); return texts.map(near); };
	const p = await project({ autostart: false, vectors: { model: 'v1', embed } }); t.after(p.close); p.hub.agreements.record({ kind: 'convention', text: '金额一律存成整数分', why: '算得准' }); const { kit } = p.engine; await kit.memory.sync();
	assert.match(await readMemory(kit, { find: '价钱' }), /^Nothing contains these words\. This is the closest in meaning\.[^\n]*\n- agreement 1 \| [^\n]*, Text: 金额一律存成整数分/); assert.match(await readMemory(kit, { find: '整数分' }), /^Found in 1 place, 1 record,[^\n]*\n- agreement 1 \| /);
	broken = true; assert.match(await readMemory(kit, { find: '价钱' }), /^Nothing found for “价钱”\./); assert.match(await readMemory(kit, { find: '整数分' }), /- agreement 1 \| /); assert.deepEqual(p.logs.filter((row) => row.ev === 'core.memory.fail'), [{ ev: 'core.memory.fail', what: 'embed', message: '向量服务连不上' }]);
	const plain = await project({ autostart: false }); t.after(plain.close); plain.hub.agreements.record({ kind: 'convention', text: '金额一律存成整数分', why: '算得准' }); assert.match(await readMemory(plain.engine.kit, { find: '价钱' }), /^Nothing found for “价钱”\./);
});

test('索引文件坏了、被删了：重新打开自己重建，查到的一样，任务库不受影响', async (t) => {
	const p = await project({ autostart: false }); t.after(() => p.close()); p.hub.agreements.record({ kind: 'convention', text: '金额一律存成整数分', why: '算得准' }); const file = join(p.root, '.ai-team/memory.db'), ask = () => readMemory(p.engine.kit, { find: '整数分' }), before = await ask(), same = (text) => { assert.equal(masked(text), masked(before)); assert.equal(text.split('\n')[1], before.split('\n')[1], '那一条自己的时间，不能因为重建了索引就变'); }; assert.match(before, /- agreement 1 \| /); assert.ok(existsSync(file));
	await p.engine.stop(); const page = readFileSync(file); page.fill(0x5a, 200); writeFileSync(file, page); await p.reopen(); same(await ask()); assert.ok(p.logs.some((row) => row.ev === 'core.memory.fail' && row.what === 'index'), '留下记录');
	await p.engine.stop(); for (const tail of ['', '-wal', '-shm']) rmSync(`${file}${tail}`, { force: true }); await p.reopen(); same(await ask()); assert.equal(p.hub.agreements.active().length, 1);
});

test('项目和附件的绝对目录只给定位用：目录名里有任务号，不能算正文命中；文件名、备注能查到', async (t) => {
	const p = await project({ autostart: false, library: { path: () => '/tokenpath917/receipt.csv' } }); t.after(p.close);
	const marker = 'T9path987', root = join(p.root, marker), kit = { ...p.engine.kit, repo: { root } };
	kit.memory = openMemory(kit, mkdtempSync(join(p.engine.repo.dir, 'm-')), () => {}); t.after(() => kit.memory.close());
	p.hub.tx(() => p.hub.set('human_files', { 'rates.txt': { mark: 'a', use: 'use', note: 'pricelist917' } }));
	p.hub.chat.recall('human', '参考附件', [{ type: 'file', name: 'receipt.csv' }]);
	assert.ok((await readMemory(kit, { id: 'project' })).includes(join(root, 'rates.txt'))); assert.match(await readMemory(kit, { id: 'conversation' }), /tokenpath917/);
	for (const find of [marker, 'tokenpath917']) assert.match(await readMemory(kit, { find }), /^Nothing found/);
	assert.match(await readMemory(kit, { find: 'pricelist917' }), /- project \|/); assert.match(await readMemory(kit, { find: 'receipt.csv' }), /- chat \d+ \|/);
});
