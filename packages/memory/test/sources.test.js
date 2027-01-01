/** 索引跟着来源走：加了、改了、删了，下一次找就是新的；没变的不重复取；来源慢、出错、不回话，都不耽误别的。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as sleep } from 'node:timers/promises';
import { folder, found, gate, note, notes, NOW_IS, open, WROTE_IS } from './kit.js';

test('加了、改了、删了一份，下一次找就是新的；编号没变、内容变了也算变', async (t) => {
	const rows = [note(1, '苹果'), note(2, '香蕉')], memory = open(t, notes(rows)); assert.deepEqual(await found(memory, '苹果'), ['note 1']);
	rows.push(note(3, '苹果派')); assert.deepEqual((await found(memory, '苹果')).sort(), ['note 1', 'note 3']);
	rows[0] = note(1, '橘子'); assert.deepEqual(await found(memory, '苹果'), ['note 3']); assert.deepEqual(await found(memory, '橘子'), ['note 1']);
	rows[1].title = '换了标题'; assert.deepEqual(await found(memory, '换了标题'), ['note 2']); rows[1].parts[0].text = '在原来的对象上改'; assert.deepEqual(await found(memory, '原来的对象'), ['note 2']);
	rows.splice(0, 1); assert.deepEqual(await found(memory, '橘子'), []); assert.match(await memory.read({ id: 'note 1' }), /^There is no record with the id “note 1”\./);
});

test('要现去取的内容：写了 stamp 的，stamp 不变就不再取；没写的每次都取，一样就不重写；重新打开以后也不用再取', async (t) => {
	const got = []; let live = '第一版'; const file = join(folder(t), 'm.db');
	const rows = [{ id: 'log 1', title: '做完的', stamp: 'a', load: async () => { got.push(1); return [{ at: 'said', text: '做完的内容' }]; } }, { id: 'log 2', title: '还在做的', load: async () => { got.push(2); return [{ at: 'said', text: live }]; } }], memory = open(t, { name: 'log', records: () => rows }, { file });
	assert.deepEqual(await found(memory, '做完的内容'), ['log 1']); assert.deepEqual(await found(memory, '第一版'), ['log 2']); live = '第二版'; assert.deepEqual(await found(memory, '第二版'), ['log 2']); assert.deepEqual(await found(memory, '第一版'), []);
	assert.equal(got.filter((n) => n === 1).length, 1); assert.equal(got.filter((n) => n === 2).length, 4); rows[0].stamp = 'b'; await found(memory, 'x'); assert.equal(got.filter((n) => n === 1).length, 2); await memory.close();
	const again = open(t, { name: 'log', records: () => rows }, { file }); assert.deepEqual(await found(again, '做完的内容'), ['log 1']); assert.equal(got.filter((n) => n === 1).length, 2);
});

test('写了 quiet 的：整份的，找的时候不去取它的内容，打开才取；一段的，打开看得到、在这一份里找得到，全局不找', async (t) => {
	let got = 0; const memory = open(t, notes([{ id: 'skill 发版', title: '发版', quiet: true, parts: [{ at: 'Description', text: '怎么发布新版本' }], load: async () => { got += 1; return [{ at: 'Content', text: '先跑测试，再打标签' }]; } }, { id: 'note 1', title: 'Note 1', parts: [{ at: 'Text', text: '正文' }, { at: 'Copied', text: '抄来的内容', quiet: true }] }]));
	assert.deepEqual(await found(memory, '发布'), ['skill 发版']); assert.deepEqual(await found(memory, '打标签'), []); assert.equal(got, 0); assert.match(await memory.read({ id: 'skill 发版' }), /## Content\n先跑测试，再打标签/); assert.equal(got, 1);
	assert.deepEqual(await found(memory, '抄来的'), []); assert.match(await memory.read({ id: 'note 1' }), /抄来的内容/); assert.match(await memory.read({ id: 'note 1', find: '抄来的' }), /^Found in 1 place in note 1 \(known since [\d:. -]+, it is now [\d:. -]+\):/);
});

test('同时来很多次查询，不会每次都把来源看一遍；刚写的内容，后来的那一次一定看得到', async (t) => {
	let looks = 0; const rows = [note(1, '旧的')], hold = [], memory = open(t, notes(rows, { records: async () => { looks += 1; const now = [...rows]; await hold[looks - 1]?.wait; return now; } }));
	hold[0] = gate(); const first = found(memory, '新写的'); await sleep(5); rows.push(note(2, '新写的')); const rest = Array.from({ length: 20 }, () => found(memory, '新写的')); hold[0].open();
	assert.deepEqual(await first, [], '它问的时候还没有'); for (const list of await Promise.all(rest)) assert.deepEqual(list, ['note 2']); assert.equal(looks, 2);
});

test('一类来源读不了：别的照样找；它用上次抄的，并写明可能不全；好了以后自己恢复，这期间的改动也补上', async (t) => {
	let bad = false; const rows = [note(1, '日期用横线')], docs = [{ id: 'a.md', title: 'a.md', parts: [{ at: '用法', text: '日期怎么写' }] }], memory = open(t, [notes(rows), { name: 'doc', records: () => { if (bad) throw new Error('仓库正忙'); return docs; } }]);
	assert.deepEqual((await found(memory, '日期')).sort(), ['a.md', 'note 1']); bad = true; rows.push(note(2, '新的日期')); docs.push({ id: 'b.md', title: 'b.md', parts: [{ text: '日期' }] });
	const { rows: list, lost } = await memory.search('日期'); assert.deepEqual(list.map((row) => row.id).sort(), ['a.md', 'note 1', 'note 2']); assert.deepEqual(lost, ['doc']); assert.match(await memory.read({ find: '日期' }), /\(Cannot be read right now, so this may be incomplete: doc\.\)$/); assert.deepEqual(memory.troubles[0], ['doc', '仓库正忙']);
	assert.match(await memory.read({ id: 'note 1' }), /日期用横线/, '编号认得出来的，不受影响'); await assert.rejects(memory.read({ id: 'a.md' }), /仓库正忙/, '不能说没有这一份'); assert.match(await memory.read({}), /## note \(2\)\n[\s\S]*## doc\nCannot be read right now: 仓库正忙/);
	bad = false; assert.deepEqual((await found(memory, '日期')).sort(), ['a.md', 'b.md', 'note 1', 'note 2']); assert.deepEqual((await memory.search('日期')).lost, []);
});

test('一份的内容取不到：以前抄过的接着用，没抄过的只有标题找得到，都写明；能取了自己补上', async (t) => {
	let bad = true; const log = (n, stamp) => ({ id: `log ${n}`, title: `第 ${n} 次会话`, stamp, load: async () => { if (bad) throw new Error('文件没了'); return [{ at: 'said', text: `经过 ${n}` }]; } }), rows = [log(1, 'a')], memory = open(t, { name: 'log', records: () => rows });
	assert.deepEqual((await memory.search('会话')).lost, ['log 1']); assert.deepEqual(await found(memory, '会话'), ['log 1']); assert.deepEqual(await found(memory, '经过'), []); assert.match(await memory.read({ id: 'log 1' }), /^# 第 1 次会话\nKnown since [^\n]*\n\nThe rest cannot be read: 文件没了$/);
	bad = false; assert.deepEqual(await found(memory, '经过'), ['log 1']); bad = true; rows[0] = log(1, 'b'); const { rows: list, lost } = await memory.search('经过'); assert.deepEqual([list.map((row) => row.id), lost], [['log 1'], ['log 1']], '内容可能已经变了，但是旧的比没有强');
});

test('来源一直不回话：等到时限就先用别的，不会越等越多；回话以后照常', async (t) => {
	const door = gate(); let asked = 0, loads = 0; const memory = open(t, [notes([note(1, '日期')]), { name: 'slow', records: async () => { asked += 1; await door.wait; return [{ id: 'slow 1', title: '慢的', parts: [{ text: '慢的日期' }] }]; } }, { name: 'log', records: () => [{ id: 'log 1', title: '慢的会话', load: async () => { loads += 1; await door.wait; return [{ text: '会话里的日期' }]; } }] }], { patience: 30 });
	for (let n = 0; n < 3; n += 1) { const { rows, lost } = await memory.search('日期'); assert.deepEqual(rows.map((row) => row.id), ['note 1']); assert.deepEqual(lost, ['slow', 'log 1']); } assert.deepEqual([asked, loads], [1, 1]);
	door.open(); await sleep(5); assert.deepEqual((await found(memory, '日期')).sort(), ['log 1', 'note 1', 'slow 1']); assert.match(memory.troubles[0][1], /No answer within 30 ms/); assert.deepEqual([...new Set(memory.troubles.map(([what]) => what))], ['slow', 'log 1'], '是哪一类、哪一份，都写明');
});

test('关掉的时候不等不回话的来源；正在查的、以后再查的，都明说已经关了', async (t) => {
	const memory = open(t, [notes([note(1, 'x')]), { name: 'slow', records: () => new Promise(() => {}) }], { patience: 60_000 }), asking = [memory.search('x'), memory.read({ id: 'slow 1' }), memory.similar('x')].map((one) => one.then(() => '回了', (error) => error.message)); await sleep(10);
	const at = performance.now(); await memory.close(); assert.ok(performance.now() - at < 1000); assert.deepEqual(await Promise.all(asking), Array(3).fill('This memory is closed')); await assert.rejects(memory.search('x'), /This memory is closed/); await memory.close();
});

test('关掉以后进程自己能退出：没有剩下的定时器', () => {
	const code = `import { Memory } from ${JSON.stringify(new URL('../index.js', import.meta.url).href)};
		const never = () => new Promise(() => {}), memory = new Memory(null, { patience: 60_000, vectors: { embed: never }, sources: [{ name: 'note', records: () => [{ id: 'note 1', title: 'x', load: never }] }, { name: 'slow', records: never }] });
		void memory.search('x').catch(() => {}); setTimeout(() => memory.close(), 50);`;
	const { status, stderr, error } = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 20_000 }); assert.equal(error, undefined, '过了 20 秒还没退出'); assert.equal(status, 0, stderr);
});

/** 编号怎么写都认得，但是不能认错。 */
test('编号：大小写、空格、井号、别的语言的叫法、另外的名字、只写文件名都认得；差一点的不能认成', async (t) => {
	const task = (n, more) => ({ id: `#${n}`, also: [`T${n}`, String(n)], title: `任务 ${n}`, parts: [{ text: `内容 ${n}` }], ...more }), memory = open(t, [{ name: 'task', alias: ['任务', 'issue'], records: () => [task(1), task(2), task(10)] }, { name: 'rule', alias: ['共识', '规矩'], records: () => [{ id: 'rule 2', title: '共识 2', parts: [{ text: '横线' }] }] }, { name: 'talk', alias: ['会话', '本次会话记录'], records: () => [{ id: 'talk 1', title: '会话 1' }, { id: 'talk 2', title: '会话 2' }] }, { name: 'doc', records: () => [{ id: 'docs/设计.md', title: 'docs/设计.md', parts: [{ text: '设计' }] }, { id: 'README.md', title: 'README.md' }] }]);
	const title = async (id) => /^# (.*)/.exec(await memory.read({ id }))?.[1] ?? null;
	for (const [want, ways] of Object.entries({ '任务 1': ['#1', '1', 'T1', 't1', '＃1', 'task 1', 'Task #1', 'task T1', '任务 1', '任务1', '任务 #1', 'issue 1', 'ISSUE #1', ' #1 ', '“T1”', '「任务 1」', '`#1`'], '任务 10': ['T10', '#10', '任务 10'], '共识 2': ['rule 2', '共识 2', '共识2', '共识 ２', '规矩 2', 'Rule #2', 'rule: 2'], '会话 2': ['talk 2', '会话 2', '本次会话记录 2'], 'docs/设计.md': ['docs/设计.md', '设计.md', '设计.MD', 'DOCS/设计.md', '“设计.md”', '`docs/设计.md`'], 'README.md': ['readme.md', 'README.md'] })) for (const id of ways) assert.equal(await title(id), want, `“${id}”`);
	for (const id of ['T3', '#100', 'T', '任务 3', '共识 1', '共识 22', 'rules 2x', '计.md', 'docs', 'talk 12']) assert.match(await memory.read({ id }), /^There is no record with the id /, `“${id}”`);
});

test('只写一类的名字，列出这一类；可以自己决定列成什么样；只有一份的直接打开；一段有自己编号的，打开它和前后几段', async (t) => {
	const lines = Array.from({ length: 12 }, (_, n) => ({ id: `chat ${n + 1}`, at: `chat ${n + 1}, human`, text: `第 ${n + 1} 句` })), memory = open(t, [notes([note(1, 'a'), note(2, 'b')]), { name: 'chat', alias: ['对话'], records: () => [{ id: 'conversation', title: '对话', parts: lines }] }, { name: 'plan', records: () => [{ id: 'plan 1', title: '计划 1' }], list: async () => ({ id: 'plans', title: '全部计划', parts: [{ text: '自己写的目录' }] }) }]);
	assert.equal(await memory.read({ id: '笔记' }), `# note\nIt is now ${NOW_IS}.\n\n- note 1 | ${WROTE_IS}, Note 1\n- note 2 | ${WROTE_IS}, Note 2`); assert.match(await memory.read({ id: '对话' }), /^# 对话\n[\s\S]*第 12 句$/); assert.equal(await memory.read({ id: 'plan' }), `# 全部计划\nIt is now ${NOW_IS}.\n\n自己写的目录`);
	const some = await memory.read({ id: '对话 6' }); assert.match(some, /^# chat 6 and what is around it\n/); assert.deepEqual([...some.matchAll(/第 (\d+) 句/g)].map((row) => Number(row[1])), [3, 4, 5, 6, 7, 8, 9]); assert.deepEqual([...(await memory.read({ id: 'chat 1' })).matchAll(/第 (\d+) 句/g)].map((row) => Number(row[1])), [1, 2, 3, 4]);
	assert.match(await memory.read({ find: '第 11 句' }), /^Found in \d+ places?, 1 record[^\n]*\n- chat 11 \| known since [\d:. -]+, human: 第 11 句/, '列出来的编号能直接打开那一句');
});

test('上次抄过，这次一打开就读不了：不出错，照样找得到别的，说明白少了哪一类；好了以后都在', async (t) => {
	const file = join(folder(t), 'm.db'), first = open(t, [notes([note(1, '金额')]), { name: 'log', records: () => [{ id: 'log 1', title: 'L', parts: [{ text: '金额 三四 五六 七八', rule: true }] }] }], { file }); assert.equal((await first.similar('金额 三四 五六 七八')).length, 1); await first.close();
	let broken = true; const again = open(t, [notes([note(1, '金额')]), { name: 'log', records: () => { if (broken) throw new Error('读不了'); return [{ id: 'log 1', title: 'L', parts: [{ text: '金额 三四 五六 七八', rule: true }] }]; } }], { file }); const { rows, lost } = await again.search('金额'); assert.deepEqual(rows.map((row) => row.id), ['note 1']); assert.deepEqual(lost, ['log']); assert.deepEqual(await again.similar('金额 三四 五六 七八'), []);
	broken = false; assert.deepEqual((await again.search('金额')).rows.map((row) => row.id), ['note 1', 'log 1']);
});

test('过了时限才出错的，没有人在等了，也不会弄崩程序；关掉以后才出错的，不再报', async (t) => {
	const late = async () => { await sleep(40); throw new Error('晚来的错'); }, memory = open(t, [{ name: 'a', records: late }, { name: 'b', records: () => [{ id: 'b 1', title: 'B', load: late }] }], { patience: 10 }); assert.deepEqual((await memory.search('x')).lost, ['a', 'b 1']); assert.ok(memory.troubles.every(([, why]) => /No answer/.test(why))); await sleep(60);
	const shut = open(t, { name: 'b', records: () => [{ id: 'b 1', title: 'B', load: () => new Promise(() => {}) }] }), asking = shut.search('x'); await sleep(5); await shut.close(); await assert.rejects(asking, /closed/); assert.deepEqual(shut.troubles, []); const open_ = open(t, { name: 'c', records: () => new Promise(() => {}) }), opening = open_.read({ id: 'c 1' }); await sleep(5); await open_.close(); await assert.rejects(opening, /closed/); assert.deepEqual(open_.troubles, []);
});

test('删掉的记录，从索引文件里也真的没有了；读不了的那几类，抄过的都留着，好了不用重抄；没变的不重写', async (t) => {
	const file = join(folder(t), 'm.db'), rows = [note(1, '要删掉的秘密'), note(2, '留着的')]; let broken = false, loads = 0; const sources = [notes(rows), { name: 'log', records: () => { if (broken) throw new Error('读不了'); return [{ id: 'log 1', title: 'L', stamp: 1, load: () => { loads += 1; return [{ text: '经过' }]; } }, { id: 'log 2', title: 'M', load: () => [{ text: '每次都取' }] }]; } }], first = open(t, sources, { file }); await first.sync();
	const look = (sql) => { const db = new DatabaseSync(file, { readOnly: true }); try { return db.prepare(sql).all().map((row) => Object.values(row)[0]); } finally { db.close(); } }, last = look('select max(n) from records'); assert.equal(look("select count(*) from texts where text like '%秘密%'")[0], 1); await first.sync(); assert.deepEqual(look('select max(n) from records'), last, '一样就不重写');
	rows.shift(); await first.sync(); assert.equal(look("select count(*) from texts where text like '%秘密%'")[0], 0); assert.equal(look('select count(*) from records')[0], 3); assert.equal(look("select count(*) from words where words match '秘密'")[0], 0); assert.equal(look("select count(*) from texts where text='Note 1'")[0], 0); await first.close();
	broken = true; const again = open(t, sources, { file }); assert.deepEqual((await again.search('经过')).lost, ['log']); assert.equal(look('select count(*) from records')[0], 3); broken = false; assert.deepEqual(await found(again, '经过'), ['log 1']); assert.equal(loads, 1);
});

test('读不了的那一类用上次的，别的类里刚删掉的不会跟着回来', async (t) => {
	let broken = false; const rows = [note(1, '日期'), note(2, '日期')], memory = open(t, [notes(rows), { name: 'log', records: () => { if (broken) throw new Error('读不了'); return [{ id: 'log 1', title: 'L', parts: [{ at: 'Text', text: '日期' }] }]; } }]); assert.equal((await memory.search('日期')).places, 1); rows.shift(); broken = true; const { rows: list } = await memory.search('日期'); assert.deepEqual([list[0].id, list[0].parts[0].also.map((one) => one.id)], ['note 2', ['log 1']]);
});

test('切成几块的说明是第几块；内容里有空的、没有的，跳过；取回来什么都没有也行', async (t) => {
	const long = Array.from({ length: 22 }, (_, n) => `第${n}行${'字'.repeat(97)}`).join('\n'), memory = open(t, notes([{ id: 'note 1', title: 'N', parts: [{ at: '一', text: long }], load: () => [null, { text: '' }, { at: '后来的', text: '有内容' }] }, { id: 'note 2', title: 'M', load: () => null }]));
	const [{ parts }] = (await memory.search('第21行')).rows; assert.deepEqual([parts[0].at, parts[0].line], ['一, part 2 of 2', null]); assert.equal((await memory.search('有内容')).rows[0].parts[0].at, '后来的'); assert.match(await memory.read({ id: 'note 2' }), /^# M\nKnown since [^\n]*$/); assert.deepEqual(memory.troubles, []);
});

test('认编号的细处：两份只差大小写，写得一样的优先；名字长的类先对；一类读不了，不耽误打开别的类里的；自己的编号不带类名也认；这一类是空的，直接说没有', async (t) => {
	const page = (id) => ({ id, title: `页 ${id}` }), title = async (memory, id) => (await memory.read({ id })).split('\n')[0], two = open(t, { name: 'doc', records: () => [page('a.md'), page('A.md')] }); assert.equal(await title(two, 'A.md'), '# 页 A.md'); assert.equal(await title(two, 'a.md'), '# 页 a.md');
	const kinds = open(t, [{ name: 'task', records: () => [page('task 3')] }, { name: 'task run', alias: [' （） '], records: () => [page('task run 3'), page('5')] }]); assert.equal(await title(kinds, 'task run 3'), '# 页 task run 3'); assert.equal(await title(kinds, 'Task run #3'), '# 页 task run 3'); assert.equal(await title(kinds, 'task #3'), '# 页 task 3'); assert.equal(await title(kinds, 'task run'), '# task run'); assert.equal(await title(kinds, '#7'), 'There is no record with the id “#7”.', '写成标点的叫法不算，不然什么都对得上');
	const broken = { name: 'bad', records: () => { throw new Error('读不了'); } }, rest = open(t, [broken, notes([note(1, 'x')]), { name: 'doc', records: () => [page('docs/b.md')] }]); assert.equal(await title(rest, 'note 1'), '# Note 1'); assert.deepEqual(rest.troubles, [['bad', '读不了']]); assert.equal(await title(rest, 'b.md'), '# 页 docs/b.md', '只写了文件名，也找得到');
	const chat = open(t, { name: 'chat', records: () => [{ id: 'all', title: '对话', parts: Array.from({ length: 5 }, (_, n) => ({ id: String(n + 1), at: '某人', text: `第 ${n + 1} 句` })) }] }); assert.match(await chat.read({ id: 'chat 5' }), /^# 5 and what is around it\n[\s\S]*第 2 句[\s\S]*第 5 句$/);
	const empty = open(t, [notes([]), { name: 'doc', records: () => [page('a.md')] }]); assert.equal(`There is no record with the id “note 9”.\n\n${await empty.read()}`, `There is no record with the id “note 9”.\n\nIt is now ${NOW_IS}.\n\n## note (0)\n\n## doc (1)\n- a.md | known since ${NOW_IS}, 页 a.md`);
});

test('要找的话里，什么算点名：一类加一个数字、带数字或者斜杠或者点的一个词；普通的词、光一个数字不算，哪怕真有一份叫这个名字', async (t) => {
	const page = (id) => ({ id, title: `页 ${id}`, parts: [{ text: `说的是 ${id}，日期` }] }), memory = open(t, { name: 'page', records: () => ['readme', '2', 'v2', 'a/b', 'c.md', 'T5'].map(page) }), named = async (find) => (await memory.search(find)).named.map((row) => row.id);
	for (const [find, want] of [['readme 日期', []], ['2 日期', []], ['page readme 日期', []], ['日期 2', []], ['page 2 日期', ['2']], ['v2 日期', ['v2']], ['a/b 日期', ['a/b']], ['日期 c.md', ['c.md']], ['page 2 v2', ['2', 'v2']]]) assert.deepEqual(await named(find), want, find);
	assert.deepEqual((await memory.search('T5')).rows, [], '它自己不算提到它的'); const more = open(t, notes([{ id: 'T5', title: '任务五' }, note(1, '等 T5 做完')])); assert.deepEqual((await more.search('T5')).rows.map((row) => row.id), ['note 1']); assert.match(await more.read({ find: 'T5' }), /^# 任务五\nKnown since [^\n]*\n\nAlso mentioned in: note 1 \([^)]*\)\.$/);
});

test('定位信息不进搜索索引，打开仍然有；改了索引正文会重新收录', async (t) => {
	const part = { text: '/workdir987/export.csv', searchText: 'export.csv' }, memory = open(t, notes([{ id: 'note 1', title: 'Report', parts: [part] }]));
	assert.deepEqual(await found(memory, 'workdir987'), []); assert.deepEqual(await found(memory, 'export'), ['note 1']); assert.match(await memory.read({ id: 'note 1' }), /workdir987/);
	part.searchText = 'renamed.csv'; assert.deepEqual(await found(memory, 'export'), []); assert.deepEqual(await found(memory, 'renamed'), ['note 1']);
});
