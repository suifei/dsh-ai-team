/** 老版本建的任务库，打开就能接着用：内容一条不丢，正在做的接着做。库的格式在用的人那里，改了就回不去，所以每一步都要能重来。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULTS } from '../lib/config.js';
import { Hub } from '../lib/hub.js';
import { Problem, reasonOf } from '../lib/messages.js';
import { BASE, COMMANDS, git, project, repo } from './kit.js';

/** 0.6.9 发布时的建表语句，原样照录。 */
const V069 = `
create table goals(id text primary key, text text not null, state text not null default 'open', extra integer not null default 0);
create table wbs(id text primary key, goal text not null, title text not null, detail text not null, accept text not null, checks text not null,
	kind text not null, deps text not null, prio integer not null, setup integer not null, scope text not null, state text not null default 'planned', seq integer not null);
create table issues(id integer primary key autoincrement, leaf text not null, title text not null, detail text not null, accept text not null, checks text not null,
	kind text not null, scope text not null, status text not null default 'open', result text, owner text, lease integer, round integer not null default 0,
	mode text, head text, reviewer text, review_at integer, tries integer not null default 0, fresh integer not null default 0, reopened integer not null default 0,
	declared text not null default '[]', epoch integer not null default 0, tier integer not null default 0, stall integer not null default 0,
	best text, best_score text, base_score text, created_at integer not null, updated_at integer not null, closed_at integer);
create index issues_status on issues(status);
create table comments(id integer primary key, issue integer not null, who text not null, member text, body text not null, round integer not null, at integer not null);
create index comments_issue on comments(issue);
create table events(id integer primary key, type text not null, issue integer not null, state text not null default 'new');
create table agents(name text primary key, seen integer not null);
create table proposals(id integer primary key, text text not null, goals text not null, state text not null default 'pending', used integer not null default 0, at integer not null);
create table attempts(id integer primary key, issue integer not null, epoch integer not null, n integer not null, tier integer not null, model text, approach text,
	verdict text not null, before text, after text, sha text, note text, at integer not null);
create table runs(id integer primary key, issue integer, epoch integer not null default 0, role text not null, member text not null, model text, kind text not null, steps integer not null,
	input integer not null, output integer not null, cached integer not null default 0, ms integer not null, outcome text not null, at integer not null);
create table notices(id integer primary key, kind text not null, text text not null, issue integer, sent integer not null default 0, at integer not null);
create table chat(id integer primary key, who text not null, text text not null, state text not null, at integer not null);
create table kv(k text primary key, v text not null);`;
/** 之后测试分支上又加过的几列和一张表。有共识的项目就是这个样子。 */
const LATER = `${V069}
alter table chat add column files text; alter table runs add column ref text; alter table runs add column text text;
alter table issues add column agreed integer; alter table issues add column unjudged integer not null default 0;
create table consensus(id integer primary key, kind text not null, text text not null, why text not null, applies text not null default '[]', by text not null, said integer,
	issue integer, run integer, replaces integer, state text not null, live integer, at integer not null);`;

const NOW = Date.now(), score = (failed) => JSON.stringify({ pass: failed === 0, stage: 2, failed, total: 2, names: [], output: '' });
/** 做到一半的项目：一条做完，一条正在做，一条等审查，一条没发布，人类刚说过话。 */
function fill(db, { head, branches }) {
	const leaf = db.prepare("insert into wbs values(?,'G1',?,?,'检查全部通过','[]','code',?,0,0,'[]',?,?)"), issue = db.prepare("insert into issues(id,leaf,title,detail,accept,checks,kind,scope,status,result,owner,lease,round,mode,head,best_score,created_at,updated_at) values(?,?,?,?,'检查全部通过','[]','code','[]',?,?,?,?,?,?,?,?,1,1)");
	const plan = (n) => JSON.stringify({ files: { [`src/${n}.mjs`]: `export const n = ${n};\n` } });
	db.exec("insert into goals values('G1','示例目标','open',0)");
	for (const [id, deps, state, seq] of [['T1', '[]', 'done', 1], ['T2', '[]', 'published', 2], ['T3', '[]', 'published', 3], ['T4', '["T2"]', 'planned', 4]]) leaf.run(id, `任务${seq}`, plan(seq), deps, state, seq);
	issue.run(1, 'T1', '任务1', plan(1), 'closed', 'done', 'A', null, 0, 'code', head, score(0));
	issue.run(2, 'T2', '任务2', plan(2), 'claimed', null, 'A', NOW + 60_000, 1, null, null, score(1));
	issue.run(3, 'T3', '任务3', plan(3), 'in_review', null, 'A', NOW + 60_000, 0, 'code', branches[3], score(0));
	const say = db.prepare('insert into comments(issue,who,member,body,round,at) values(?,?,?,?,?,1)');
	say.run(1, 'A', null, '写好了', 0); say.run(1, '系统', null, `已合并到主分支，提交 ${head.slice(0, 10)}`, 0); say.run(2, 'QA', '白砚', '1. src：现在不对；应该改好', 1); say.run(2, '交接', 'A', '规则都查清了', 1); say.run(2, 'PMO', null, '按新的说法做', 1);
	db.prepare("insert into attempts(issue,epoch,n,tier,model,approach,verdict,before,after,sha,note,at) values(2,0,1,0,'m1','先改了一半','same',?,?,?,'没有留下任何改动',1)").run(score(1), score(1), head);
	db.prepare("insert into runs(issue,role,member,model,kind,steps,input,output,cached,ms,outcome,at) values(3,'qa','白砚','m1','review',5,10,10,0,1000,'done',1)").run();
	db.exec("insert into proposals values(1,'做一个小工具','[{\"id\":\"G1\",\"text\":\"示例目标\"}]','confirmed',1,1); insert into chat(who,text,state,at) values('人类','做个小工具','done',1),('PMO','方案发出来了','done',2),('团队','以前的回复','done',3),('系统','旧版本里没做完的任务','done',4),('人类','日期用横线','new',5)");
	db.exec("insert into notices(kind,text,issue,sent,at) values('kept','你改过的文件保持原样',null,1,1)");
	for (const [key, value] of Object.entries({ commands: COMMANDS, commands_ok: true, known: head, ignored: true, main_tests: 1 })) db.prepare('insert into kv values(?,?)').run(key, JSON.stringify(value));
}
const AGREED = `insert into consensus values(1,'需求','日期用横线','人类说的','[]','人类',1,null,null,null,'replaced',1,1),(2,'约定','金额存整数分','显示时再换算','["T4"]','PMO',null,null,7,null,'active',2,2),
	(3,'取消','','不要求了','[]','人类',5,null,null,1,'active',3,3),(4,'设计','数据存成 a.json','别的命令要读','[]','A',null,3,9,null,'draft',null,4),(5,'事实','主机是 32 位的','查过了','[]','A',null,1,2,null,'void',null,5)`;
/** 一个真的仓库，加上老版本留下的任务库。 */
function old(schema, more = '') {
	const root = repo({ ...BASE, 'src/1.mjs': 'export const n = 1;\n' }), head = git(root, 'rev-parse', 'HEAD'), file = join(root, '.ai-team', 'hub.db');
	git(root, 'checkout', '-q', '-b', 'issue/3'); git(root, 'commit', '-q', '--allow-empty', '-m', 'x'); const done = git(root, 'rev-parse', 'HEAD'); git(root, 'checkout', '-q', 'main');
	mkdirSync(join(root, '.ai-team')); const db = new DatabaseSync(file); db.exec('pragma journal_mode=wal'); db.exec(schema); fill(db, { head, branches: { 3: done } }); if (more) db.exec(more); db.close();
	return { root, file, head };
}
const opened = (t, file) => { const hub = new Hub(file, DEFAULTS); t.after(() => { try { hub.close(); } catch { /* 已经关了 */ } }); return hub; };

test('升级的时候，人类刚点过头、PMO 还没照着做：接着做，后来说的话排在后面，一句不丢', (t) => {
	const { file } = old(V069, "insert into kv values('confirmed','1')"), hub = opened(t, file); assert.deepEqual(hub.queue().map((row) => [row.id, row.text, row.offer]), [[1, '做个小工具', 1], [5, '日期用横线', null]]); assert.equal(hub.get('confirmed'), null);
	const none = opened(t, old(V069, "insert into kv values('confirmed','null')").file); assert.deepEqual(none.queue().map((row) => [row.id, row.offer]), [[5, null]]);
	const fresh = opened(t, old(V069, "insert into kv values('confirmed','1'); update chat set state='new'").file); assert.deepEqual(fresh.queue().filter((row) => row.offer).map((row) => row.id), [5], '都还没答过，就记在最后一句上');
});

for (const [name, schema, more] of [['0.6.9 发布版', V069, ''], ['有共识的版本', LATER, AGREED]]) test(`${name}的任务库：打开以后每样内容都在，谁说的、什么种类都认得`, (t) => {
	const { file } = old(schema, more), hub = opened(t, file);
	assert.deepEqual(hub.talk(1).map((row) => [row.role, row.member, row.who, row.body.slice(0, 8)]), [['agent', 'A', 'A', '写好了'], ['system', null, 'Program', '已合并到主分支，']]);
	assert.deepEqual(hub.talk(2).map((row) => [row.role, row.member, row.who, row.body]), [['qa', '白砚', 'QA', '1. src：现在不对；应该改好'], ['handoff', 'A', 'Handoff', '规则都查清了'], ['pmo', null, 'PMO', '按新的说法做']]);
	assert.deepEqual(hub.all('select who from chat order by id').map((row) => row.who), ['human', 'pmo', 'team', 'system', 'human']); assert.deepEqual(hub.unheard().map((row) => row.text), ['日期用横线']); assert.equal(hub.language, 'zh');
	assert.deepEqual(hub.attempts(2, 0).map((row) => [row.approach, row.note, row.before.failed]), [['先改了一半', ['没有留下任何改动'], 1]]); assert.equal(hub.issue(2).unjudged, 0); assert.ok(!('tries' in hub.issue(2)) && !('stall' in hub.issue(2)));
	assert.equal(hub.goalOf(hub.issue(3)).text, '示例目标'); assert.equal(hub.pendingProposal(), undefined); assert.equal(hub.paused, null); assert.equal(hub.one('select ref, text, cached from runs').cached, 0);
	assert.deepEqual(hub.all('select id, kind, by, said, state, live, applies, text from agreements order by id').map((row) => Object.values(row)), more === '' ? [] : [[1, 'requirement', 'human', 1, 'replaced', 1, [], '日期用横线'], [2, 'convention', 'pmo', null, 'active', 2, ['T4'], '金额存整数分'], [3, 'cancel', 'human', 5, 'active', 3, [], ''], [4, 'design', 'A', null, 'draft', null, [], '数据存成 a.json'], [5, 'fact', 'A', null, 'void', null, [], '主机是 32 位的']]);
	if (more) { assert.deepEqual(hub.agreements().map((row) => row.id), [2]); assert.deepEqual(hub.drafts(3).map((row) => row.id), [4]); assert.equal(hub.heir(1).id, 3); assert.equal(hub.live, 3); }
	// 再开一次什么都不变，结构也和新建的一样
	const shape = (db) => db.prepare("select name, sql from sqlite_master where type in ('table','index') and name not like 'sqlite_%' order by name").all().map((row) => row.name), dump = (db) => shape(db).filter((one) => !/_(status|issue)$/.test(one)).map((one) => [one, db.prepare(`pragma table_info(${one})`).all().map((row) => row.name).sort(), db.prepare(`select count(*) n from ${one}`).get().n]);
	hub.close(); let db = new DatabaseSync(file); const first = JSON.stringify(dump(db)); assert.equal(db.prepare('pragma integrity_check').get().integrity_check, 'ok'); assert.equal(db.prepare('pragma user_version').get().user_version, 1);
	const fresh = join(repo(), 'new.db'); opened(t, fresh).close(); const blank = new DatabaseSync(fresh); assert.deepEqual(dump(db).map(([one, columns]) => [one, columns]), dump(blank).map(([one, columns]) => [one, columns]), '表和列与新建的一样'); assert.deepEqual(shape(db), shape(blank)); blank.close(); db.close();
	opened(t, file).close(); db = new DatabaseSync(file); assert.equal(JSON.stringify(dump(db)), first); db.close();
});

for (const [was, paused] of [['人类叫停', 'human'], ['目标调整', 'goal']]) test(`老项目停着（${was}）：升级以后还停着，也知道是谁停的`, (t) => {
	const { file } = old(LATER, `insert into kv values('paused','"${was}"')`), hub = opened(t, file); assert.equal(hub.paused, paused); assert.deepEqual(hub.claim('A'), []);
	if (paused === 'human') hub.resume({ byHuman: true }); else hub.resume({ changes: [2, 3].map((issue) => ({ issue, action: 'keep' })) }); assert.equal(hub.paused, null);
});

test('升级到一半断电：整步退回，老版本还打得开；下次打开重来一遍', (t) => {
	const { file } = old(LATER, `${AGREED}; create trigger 断电 before update on attempts begin select raise(abort, '断电'); end`);
	assert.throws(() => new Hub(file, DEFAULTS), /断电/); let db = new DatabaseSync(file);
	assert.equal(db.prepare('pragma user_version').get().user_version, 0); assert.deepEqual(db.prepare('select who from comments order by id').all().map((row) => row.who), ['A', '系统', 'QA', '交接', 'PMO']); assert.equal(db.prepare('select count(*) n from consensus').get().n, 5); assert.equal(db.prepare("select count(*) n from sqlite_master where name in ('agreements','comments_old')").get().n, 0);
	db.exec('drop trigger 断电'); db.close(); const hub = opened(t, file); assert.equal(hub.talk(2).length, 3); assert.equal(hub.agreements().length, 1);
});

test('任务库是更新的版本写的：说清楚要先升级程序，一个字节都不动', (t) => {
	const { file } = old(LATER); let db = new DatabaseSync(file); db.exec('pragma user_version=99'); db.close();
	assert.throws(() => new Hub(file, DEFAULTS), (error) => error instanceof Problem && /written by a newer version/.test(error.message) && /是更新版本的程序写的，请先升级程序/.test(reasonOf(error, 'zh')));
	db = new DatabaseSync(file); assert.equal(db.prepare('pragma user_version').get().user_version, 99); assert.equal(db.prepare("select count(*) n from comments where who='系统'").get().n, 1); db.close();
});

test('做到一半的老项目：打开以后接着做完，审到一半的接着审，人类说过的话照样回应', async (t) => {
	const { root } = old(LATER, AGREED), heard = [];
	const p = await project({ root, goals: [], commands: null, pmo: async (s) => { if (s.kind === 'talk') heard.push(s.brief); s.step(); return '没有缺口'; } }); t.after(p.close);
	await p.until(() => p.notices('delivered').length === 1);
	assert.deepEqual(p.hub.all('select id, result from issues order by id').map((row) => Object.values(row).join(' ')), ['1 done', '2 done', '3 done', '4 done']); assert.match(heard[0], /chat 5, human, not answered yet: 日期用横线/);
	const second = p.trace.find((row) => row.role === 'agent' && row.issue === 2); assert.match(second.brief, /## Handoff note from the last session\n[\s\S]*规则都查清了/); assert.match(second.brief, /QA: 1\. src：现在不对；应该改好/); assert.match(second.brief, /先改了一半 → 1 failing → 1 failing, no change\. 没有留下任何改动/);
	assert.match(p.trace.find((row) => row.role === 'agent' && p.hub.issue(row.issue).leaf === 'T4').brief, /agreement 2 \(convention, set by the PMO, only for T4\): 金额存整数分/);
	assert.equal(p.hub.agreed(4).state, 'active', '工程师以前提的那条，任务完成后照样生效');
});
