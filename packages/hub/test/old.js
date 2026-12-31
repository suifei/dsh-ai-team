/** 以前的版本留下的任务库长什么样，里面有些什么。 */
import { DatabaseSync } from 'node:sqlite';

/** 0.6.9 发布时的建表语句，原样照录。 */
export const V069 = `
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
export const LATER = `${V069}
alter table chat add column files text; alter table runs add column ref text; alter table runs add column text text;
alter table issues add column agreed integer; alter table issues add column unjudged integer not null default 0;
create table consensus(id integer primary key, kind text not null, text text not null, why text not null, applies text not null default '[]', by text not null, said integer,
	issue integer, run integer, replaces integer, state text not null, live integer, at integer not null);`;

/** 第 1 版的样子：没有记每一步，没有记合进去的是哪个提交、轮到一句话的时候对话到哪了。把现在的库退回去。 */
export const V1 = `delete from comments where body=''; alter table comments drop column step; alter table wbs drop column who; alter table issues drop column who; alter table issues drop column merged; alter table chat drop column turn; pragma user_version=1`;

const NOW = Date.now(), score = (failed) => JSON.stringify({ pass: failed === 0, stage: 2, failed, total: 2, names: [], output: '' });
/** 做到一半的项目：一条做完，一条正在做，一条等审查，一条没发布，人类刚说过话。 */
export function fill(db, { head, branches, commands }) {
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
	for (const [key, value] of Object.entries({ commands, commands_ok: true, known: head, ignored: true, main_tests: 1 })) db.prepare('insert into kv values(?,?)').run(key, JSON.stringify(value));
}
export const AGREED = `insert into consensus values(1,'需求','日期用横线','人类说的','[]','人类',1,null,null,null,'replaced',1,1),(2,'约定','金额存整数分','显示时再换算','["T4"]','PMO',null,null,7,null,'active',2,2),
	(3,'取消','','不要求了','[]','人类',5,null,null,1,'active',3,3),(4,'设计','数据存成 a.json','别的命令要读','[]','A',null,3,9,null,'draft',null,4),(5,'事实','主机是 32 位的','查过了','[]','A',null,1,2,null,'void',null,5)`;
/** 老版本写好、关掉的一个任务库。more 是另外要跑的 SQL。 */
export function write(file, schema, more = '', known = { head: 'a'.repeat(40), branches: { 3: 'c'.repeat(40) }, commands: { build: 'none', test: 'x', integration: 'x' } }) {
	const db = new DatabaseSync(file); db.exec('pragma journal_mode=wal'); db.exec(schema); fill(db, known); if (more) db.exec(more); db.close(); return known;
}
