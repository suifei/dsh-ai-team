/** 老版本建的任务库，打开就能接着用：内容一条不丢，正在做的接着做。库的格式在用的人那里，改了就回不去，所以每一步都要能重来。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hub, Refused } from '../index.js';
import { elsewhere, folder, opened } from './kit.js';
import { AGREED, LATER, V069, V1, write } from './old.js';
import { play, wrong } from './story.js';

const old = (t, schema, more) => { const file = join(folder(t), 'hub.db'); write(file, schema, more); return file; }, look = (file, work) => { const db = new DatabaseSync(file); try { return work(db); } finally { db.close(); } };
const zh = (lines) => lines.some((one) => /\p{Script=Han}/u.test(one)) ? 'zh' : 'en';
/** 表、列、索引，和每张表有几行。 */
const shape = (db) => db.prepare("select name, type from sqlite_master where type in ('table','index') and name not like 'sqlite_%' order by name").all().map(({ name, type }) => type === 'index' ? [name] : [name, db.prepare(`pragma table_info(${name})`).all().map((row) => row.name).sort(), db.prepare(`select count(*) n from ${name}`).get().n]);

test('升级的时候，人类刚点过头、PMO 还没照着做：接着做，后来说的话排在后面，一句不丢', (t) => {
	const hub = opened(t, old(t, V069, "insert into kv values('confirmed','1')")); assert.deepEqual(hub.chat.queue().map((row) => [row.id, row.text, row.offer]), [[1, '做个小工具', 1], [5, '日期用横线', null]]); assert.equal(hub.get('confirmed'), null);
	const none = opened(t, old(t, V069, "insert into kv values('confirmed','null')")); assert.deepEqual(none.chat.queue().map((row) => [row.id, row.offer]), [[5, null]]);
	const fresh = opened(t, old(t, V069, "insert into kv values('confirmed','1'); update chat set state='new'")); assert.deepEqual(fresh.chat.queue().filter((row) => row.offer).map((row) => row.id), [5], '都还没答过，就记在最后一句上');
});

for (const [name, schema, more] of [['0.6.9 发布版', V069, ''], ['有共识的版本', LATER, AGREED]]) test(`${name}的任务库：打开以后每样内容都在，谁说的、什么种类都认得；再开一次什么都不变，结构和新建的一样`, (t) => {
	const file = old(t, schema, more), hub = opened(t, file, { language: zh });
	assert.deepEqual(hub.talk(1).map((row) => [row.role, row.member, row.auto, row.body.slice(0, 8)]), [['agent', 'A', false, '写好了'], ['system', null, false, '已合并到主分支，']]);
	assert.deepEqual(hub.talk(2).map((row) => [row.role, row.member, row.body]), [['qa', '白砚', '1. src：现在不对；应该改好'], ['handoff', 'A', '规则都查清了'], ['pmo', null, '按新的说法做']]);
	assert.deepEqual(hub.list('chat').map((row) => row.who), ['human', 'pmo', 'team', 'system', 'human']); assert.deepEqual(hub.chat.unheard().map((row) => row.text), ['日期用横线']); assert.equal(hub.chat.language, 'zh');
	assert.deepEqual(hub.list('attempts', { issue: 2 }).map((row) => [row.approach, row.note, row.before.failed]), [['先改了一半', ['没有留下任何改动'], 1]]); assert.equal(hub.issue(2).unjudged, 0); assert.ok(!('tries' in hub.issue(2)) && !('stall' in hub.issue(2)));
	assert.deepEqual(hub.list('goals').map((row) => row.text), ['示例目标']); assert.equal(hub.pendingProposal(), undefined); assert.equal(hub.paused, null); assert.deepEqual(hub.runs.all().map((row) => [row.kind, row.cached, row.ref, row.text]), [['review', 0, null, null]]);
	assert.deepEqual(hub.list('agreements').map((row) => [row.id, row.kind, row.by, row.said, row.state, row.live, row.applies, row.text]), more === '' ? [] : [[1, 'requirement', 'human', 1, 'replaced', 1, [], '日期用横线'], [2, 'convention', 'pmo', null, 'active', 2, ['T4'], '金额存整数分'], [3, 'cancel', 'human', 5, 'active', 3, [], ''], [4, 'design', 'A', null, 'draft', null, [], '数据存成 a.json'], [5, 'fact', 'A', null, 'void', null, [], '主机是 32 位的']]);
	if (more) { assert.deepEqual(hub.agreements.active().map((row) => row.id), [2]); assert.deepEqual(hub.agreements.drafts(3).map((row) => row.id), [4]); assert.equal(hub.agreements.heir(1).id, 3); assert.equal(hub.agreements.live, 3); }
	hub.close(); const first = look(file, (db) => { assert.equal(db.prepare('pragma integrity_check').get().integrity_check, 'ok'); assert.ok(db.prepare('pragma user_version').get().user_version > 0); return shape(db); });
	const blank = join(folder(t), 'new.db'); new Hub(blank).close(); const bare = (rows) => rows.map((row) => row.slice(0, 2)); assert.deepEqual(bare(first), bare(look(blank, shape)));
	new Hub(file).close(); assert.deepEqual(look(file, shape), first);
});

test('以前没有记的时间推得出来：目标是提案的时间，要求是发布的时间，PMO 改写过的是改写的时间；推不出来的空着，不编', (t) => {
	const hub = opened(t, old(t, LATER, `update proposals set at=3; insert into proposals values(2,'没有答应','[{"id":"G1","text":"别的"}]','superseded',0,9); insert into goals values('G2','说不清来历','open',0); update issues set created_at=5, updated_at=50; update issues set epoch=1 where id=2; update comments set at=8 where who='PMO'; insert into comments(issue,who,member,body,round,at) values(3,'PMO',null,'说一句',0,9); update issues set epoch=2 where id=1`));
	assert.deepEqual(hub.list('goals').map((row) => [row.id, row.at]), [['G1', 3], ['G2', null]]); assert.deepEqual(hub.list('issues').map((row) => [row.id, row.written_at]), [[1, 5], [2, 8], [3, 5]]); assert.deepEqual(hub.list('wbs').map((row) => [row.id, row.at]), [['T1', 5], ['T2', 8], ['T3', 5], ['T4', null]]); assert.deepEqual(hub.list('proposals').map((row) => row.settled), [null, null]); assert.ok(hub.commands); assert.equal(hub.since('commands'), null);
});

test('以前只有留言，没有记每一步：认得出来的补上，发布、领取的时间从别处推出来，插在当时的位置；认不出来的空着', (t) => {
	const said = (issue, who, body, at, member = null) => `insert into comments(issue,who,member,body,round,at) values(${issue},'${who}',${member ? `'${member}'` : 'null'},'${body}',0,${at})`, run = (issue, member, epoch, at) => `insert into runs(issue,epoch,role,member,kind,steps,input,output,ms,outcome,at) values(${issue},${epoch},'agent','${member}','code',1,1,1,1,'done',${at})`;
	const hub = opened(t, old(t, LATER, ['delete from comments', 'update issues set created_at=10', run(1, 'A', 0, 20), run(1, 'A', 0, 25), said(1, 'A', '写好了', 30), said(1, 'QA', '少一个测试', 40, '白砚'), said(1, 'A', '补上了', 50), said(1, '系统', '已合并到主分支，提交 0123456789', 60),
		said(2, 'A', '放弃：缺接口', 30), said(2, 'PMO', '接口补上了', 40), said(2, '系统', '负责人失联，任务退回待领取', 50), run(2, 'A', 0, 20), run(2, 'B', 1, 45), said(3, 'QA', '规则互相矛盾，没法判断对错：两处不一样', 30, '白砚'), said(3, 'PMO', '目标调整，任务终止：不要了', 40)].join('; ')));
	const steps = (id) => hub.history(id).map((row) => [row.step, row.member, row.at]);
	assert.deepEqual(steps(1), [['published', null, 10], ['claimed', 'A', 20], ['submitted', 'A', 30], ['returned', '白砚', 40], ['submitted', 'A', 50], ['merged', null, 60]]); assert.equal(hub.issue(1).merged, '0123456789');
	assert.deepEqual(steps(2), [['published', null, 10], ['claimed', 'A', 20], ['blocked', 'A', 30], [null, null, 40], ['claimed', 'B', 45], ['released', null, 50]]); assert.deepEqual(steps(3), [['published', null, 10], ['blocked', '白砚', 30], ['void', null, 40]]); assert.equal(hub.issue(2).merged, null);
});

test('上一版做完的一个项目：升级以后，每条任务的经过和没升级过的一样；只有当时没留话的说不出来', (t) => {
	let now = 1000; const file = join(folder(t), 'hub.db'), first = new Hub(file, { now: () => (now += 1) }); play(first); assert.deepEqual(wrong(first), []); const tasks = first.list('issues').map((row) => row.id);
	const story = (hub) => tasks.map((id) => hub.history(id).map((row) => [row.step, row.role, row.member, row.body])), talk = (hub) => hub.chat.conversation().map((row) => [row.who, row.text]), was = [story(first), talk(first), tasks.map((id) => first.issue(id).merged?.slice(0, 10) ?? null)]; first.close();
	look(file, (db) => db.exec(V1)); assert.equal(look(file, (db) => db.prepare('pragma user_version').get().user_version), 1); const hub = opened(t, file); assert.deepEqual(wrong(hub), []);
	const known = (rows) => rows.map((list) => list.filter((row) => !(row[0] === 'approved' && row[3] === '')).map((row) => row[1] === 'pmo' ? [null, ...row.slice(1)] : row)); assert.deepEqual([story(hub), talk(hub), tasks.map((id) => hub.issue(id).merged)], [known(was[0]), was[1], was[2]]);
	assert.ok(was[0].flat().some((row) => row[0] === 'approved') && was[0].flat().some((row) => row[0] === 'reopened'), '这两种都碰到过');
});

for (const [was, paused] of [['人类叫停', 'human'], ['目标调整', 'goal']]) test(`老项目停着（${was}）：升级以后还停着，也知道是谁停的`, (t) => {
	const hub = opened(t, old(t, LATER, `insert into kv values('paused','"${was}"')`)); assert.equal(hub.paused, paused); assert.deepEqual(hub.claim('A'), []);
	if (paused === 'human') hub.resume({ byHuman: true }); else hub.resume({ changes: [2, 3].map((issue) => ({ issue, action: 'keep' })) }); assert.equal(hub.paused, null);
});

test('升级到一半断电：整步退回，老版本还打得开；下次打开重来一遍', (t) => {
	const file = old(t, LATER, `${AGREED}; create trigger 断电 before update on attempts begin select raise(abort, '断电'); end`); assert.throws(() => new Hub(file), /断电/);
	look(file, (db) => { assert.equal(db.prepare('pragma user_version').get().user_version, 0); assert.deepEqual(db.prepare('select who from comments order by id').all().map((row) => row.who), ['A', '系统', 'QA', '交接', 'PMO']); assert.equal(db.prepare('select count(*) n from consensus').get().n, 5); assert.equal(db.prepare("select count(*) n from sqlite_master where name in ('agreements','comments_old')").get().n, 0); db.exec('drop trigger 断电'); });
	const hub = opened(t, file); assert.equal(hub.talk(2).length, 3); assert.equal(hub.agreements.active().length, 1);
});

test('任务库是更新的版本写的：说清楚要先升级程序，一个字节都不动；文件不是任务库，照实报错', (t) => {
	const file = old(t, LATER); look(file, (db) => db.exec('pragma user_version=99')); assert.throws(() => new Hub(file), (error) => error instanceof Refused && error.what.say === 'newer_data' && error.message === `${file} was written by a newer version of this program. Please update the program first.`);
	look(file, (db) => { assert.equal(db.prepare('pragma user_version').get().user_version, 99); assert.equal(db.prepare("select count(*) n from comments where who='系统'").get().n, 1); });
	assert.throws(() => new Hub(join(folder(t), '没有这个目录', 'hub.db')), /unable to open database file/);
});

test('几个程序同时打开同一个老库：只升级一次，谁都不出错，内容不重不漏', async (t) => {
	const file = old(t, LATER, AGREED), rows = await Promise.all(Array.from({ length: 6 }, () => elsewhere('const hub = new Hub(args[0]); console.log(JSON.stringify([hub.count("agreements"), hub.count("comments"), hub.list("attempts").length])); hub.close();', [file])));
	assert.deepEqual(rows.map((row) => [row.code, row.err, row.out.trim()]), rows.map(() => [0, '', '[5,8,1]']));
});

test('早期第 1 版尚未加入消息队列和时间列：打开时补齐，未执行的确认仍排在后续输入之前', t => {
	for(const confirmed of ['null','1']) {
		const file = join(folder(t),'early.db'), first = new Hub(file);
		const id=first.propose('做工具',[{id:'G1',text:'工具'}]); first.confirm(id);
		first.chat.hear('同意','done'); first.chat.hear('补充'); first.tx(()=>first.set('confirmed', JSON.parse(confirmed))); first.close();
		look(file,db=>db.exec(`${V1}; alter table chat drop column taken; alter table chat drop column now; alter table chat drop column offer; alter table chat drop column ref; alter table notices drop column answers;
			alter table goals drop column at; alter table wbs drop column at; alter table issues drop column written_at; alter table proposals drop column settled; alter table kv drop column at`));
		const hub=opened(t,file); assert.deepEqual(hub.chat.queue().map(row=>[row.text,row.offer]),confirmed==='null'?[['补充',null]]:[['同意',1],['补充',null]]);
		assert.equal(hub.get('confirmed'),null); const ref=hub.chat.hear('新消息','new',[],{ref:'evt'});assert.equal(hub.list('chat',{id:ref})[0].ref,'evt');
		hub.chat.notice('question','新问题'); assert.ok(hub.chat.untold()); hub.tx(()=>hub.set('a',1)); assert.ok(hub.since('a'));
	}
});
