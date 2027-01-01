/** 库里有哪些表，旧版本的库怎么改成现在的样子。 */

/** 全部的表。改了这里，旧库要怎么改成新的，写进下面的 STEPS。 */
const SCHEMA = `
create table if not exists goals(id text primary key, text text not null, state text not null default 'open', extra integer not null default 0, at integer);
create table if not exists wbs(id text primary key, goal text not null, title text not null, detail text not null, accept text not null, checks text not null,
	kind text not null, deps text not null, prio integer not null, setup integer not null, scope text not null, state text not null default 'planned', seq integer not null, at integer, who text);
create table if not exists issues(id integer primary key autoincrement, leaf text not null, title text not null, detail text not null, accept text not null, checks text not null,
	kind text not null, scope text not null, status text not null default 'open', result text, owner text, lease integer, round integer not null default 0,
	mode text, head text, reviewer text, review_at integer, fresh integer not null default 0, reopened integer not null default 0,
	declared text not null default '[]', epoch integer not null default 0, tier integer not null default 0,
	best text, best_score text, base_score text, created_at integer not null, updated_at integer not null, closed_at integer, agreed integer, unjudged integer not null default 0, written_at integer, merged text, who text);
create index if not exists issues_status on issues(status);
create table if not exists comments(id integer primary key, issue integer not null, step text, role text not null, member text, body text not null, say text, round integer not null, at integer not null);
create index if not exists comments_issue on comments(issue);
create table if not exists events(id integer primary key, type text not null, issue integer not null, state text not null default 'new');
create table if not exists agents(name text primary key, seen integer not null);
create table if not exists proposals(id integer primary key, text text not null, goals text not null, state text not null default 'pending', used integer not null default 0, at integer not null, settled integer);
create table if not exists attempts(id integer primary key, issue integer not null, epoch integer not null, n integer not null, tier integer not null, model text, approach text,
	verdict text not null, before text, after text, sha text, note text, at integer not null);
create table if not exists runs(id integer primary key, issue integer, epoch integer not null default 0, role text not null, member text not null, model text, kind text not null, steps integer not null,
	input integer not null, output integer not null, cached integer not null default 0, ms integer not null, outcome text not null, at integer not null, ref text, text text);
create table if not exists notices(id integer primary key, kind text not null, text text not null, issue integer, sent integer not null default 0, at integer not null, answers text);
create table if not exists chat(id integer primary key, who text not null, text text not null, state text not null, at integer not null, files text, taken integer, turn integer, now integer not null default 0, offer integer, ref text);
create table if not exists agreements(id integer primary key, kind text not null, text text not null, why text not null, applies text not null default '[]', by text not null, said integer,
	issue integer, run integer, replaces integer, state text not null, live integer, at integer not null);
create table if not exists kv(k text primary key, v text not null, at integer);`;

/**
 * 老版本建的库，打开时改成现在的样子。每一步是一个事务：写到一半断电，整步退回，下次重来。
 * 第 0 步之前的库没有编号，列也可能不全，先补齐。第 1 步：谁说的、共识的种类、暂停的原因，原来存的是中文，改成固定的代号；给次数限制计数的两列早就不用了，去掉；
 * 人类点了头、还没照着做的提案，原来单独记着，现在和别的话一起排队；目标、要求是什么时候写的，以前没有记，从提案、发布的时间和 PMO 改写时的留言推出来。
 * 第 2 步：任务走过的每一步都记下来。以前只有留言，照留言的内容认；发布和领取没有留言，从任务和会话的时间推出来，插到当时的位置。认不出来的空着。
 * 第 3 步：一条任务可以留给指定的人。
 */
const OLD_COLUMNS = [['runs', 'cached', 'integer not null default 0'], ['chat', 'files', 'text'], ['runs', 'ref', 'text'], ['runs', 'text', 'text'], ['issues', 'agreed', 'integer'], ['issues', 'unjudged', 'integer not null default 0'],
	['chat', 'taken', 'integer'], ['chat', 'now', 'integer not null default 0'], ['chat', 'offer', 'integer'], ['chat', 'ref', 'text'], ['notices', 'answers', 'text'],
	['goals', 'at', 'integer'], ['wbs', 'at', 'integer'], ['issues', 'written_at', 'integer'], ['proposals', 'settled', 'integer'], ['kv', 'at', 'integer']];
const columns = (db, table) => db.prepare(`pragma table_info(${table})`).all().map((row) => row.name);
const add = (db, rows) => { for (const [table, column, type] of rows) if (!columns(db, table).includes(column)) db.exec(`alter table ${table} add column ${column} ${type}`); };
/** 每一步的留言：程序写的那句叫什么，更早的版本里开头是哪几个字。 */
const OLD_STEPS = [['approved', 'approved', '审查通过'], ['no_verdict', 'blocked', '规则互相矛盾'], ['gave_up', 'blocked', '放弃'], ['merged', 'merged', '已合并到主分支'], ['task_void', 'void', '目标调整，任务终止'], ['task_rewritten', 'rewritten', '要求已按新目标修改'],
	['owner_lost', 'released', '负责人失联'], ['recheck', 'recheck', '审查之后共识有变化'], ['outdated', 'returned', '共识']];
const OLD_AGREEMENTS = 'kind text not null, text text not null, why text not null, applies text not null default \'[]\', by text not null, said integer, issue integer, run integer, replaces integer, state text not null, live integer, at integer not null';
/** 最早一批版本 1 的库已有英文角色，但还没有队列、消息编号和时间列。保留后期版本已写的时间。 */
function backfill(db) {
	db.exec(`
		update goals set at = (select max(p.at) from proposals p, json_each(p.goals) g where p.state = 'confirmed' and json_extract(g.value, '$.id') = goals.id) where at is null;
		update issues set written_at = coalesce((select max(c.at) from comments c where c.issue = issues.id and c.role = 'pmo' and issues.epoch > 0), created_at) where written_at is null;
		update wbs set at = (select written_at from issues where leaf = wbs.id order by id desc limit 1) where at is null;
		insert or replace into kv(k, v) select 'halted', 'true' from kv where k = 'paused' and v = '"人类叫停"';
		insert or replace into kv(k, v) select 'revising', 'true' from kv where k = 'paused' and v = '"目标调整"';
		delete from kv where k = 'paused';
		update chat set state = 'new', offer = (select cast(v as integer) from kv where k = 'confirmed') where id = (select id from chat where who = 'human' order by state = 'done' desc, id desc limit 1) and exists(select 1 from kv where k = 'confirmed' and v <> 'null');
		delete from kv where k = 'confirmed';`);
}
const STEPS = [(db) => {
	add(db, OLD_COLUMNS);
	for (const column of ['tries', 'stall']) if (columns(db, 'issues').includes(column)) db.exec(`alter table issues drop column ${column}`);
	db.exec(`create table if not exists consensus(id integer primary key, ${OLD_AGREEMENTS});
		alter table comments rename to comments_old; drop index if exists comments_issue;`);
	db.exec(SCHEMA);
	db.exec(`insert into comments(id,issue,role,member,body,round,at) select id, issue, case who when '系统' then 'system' when 'PMO' then 'pmo' when 'QA' then 'qa' when '交接' then 'handoff' else 'agent' end,
			coalesce(member, case when who in ('系统','PMO','QA','交接') then null else who end), body, round, at from comments_old;
		drop table comments_old;
		update chat set who = case who when '人类' then 'human' when 'PMO' then 'pmo' when '团队' then 'team' when '系统' then 'system' else who end;
		insert into agreements(id,kind,text,why,applies,by,said,issue,run,replaces,state,live,at) select id, case kind when '需求' then 'requirement' when '设计' then 'design' when '约定' then 'convention' when '事实' then 'fact' when '取消' then 'cancel' else kind end,
			text, why, applies, case when said is not null then 'human' when issue is null then 'pmo' else by end, said, issue, run, replaces, state, live, at from consensus;
		drop table consensus;
		update attempts set note = json_array(note) where note is not null;`);
}, (db) => {
	add(db, OLD_COLUMNS);
	backfill(db);
	add(db, [['comments', 'step', 'text'], ['chat', 'turn', 'integer'], ['issues', 'merged', 'text']]);
	db.exec('update chat set turn = (select max(one.id) from chat one where one.at <= chat.taken) where taken is not null');
	for (const row of db.prepare('select id, issue, role, body, say from comments order by id').all()) {
		const name = row.say && JSON.parse(row.say).say, known = OLD_STEPS.find(([say, , start]) => name ? name === say : row.role !== 'handoff' && row.body.startsWith(start));
		const step = known?.[1] ?? (row.role === 'qa' ? 'returned' : row.role === 'agent' ? 'submitted' : null), sha = step === 'merged' && /[0-9a-f]{7,64}/.exec(row.body)?.[0];
		if (step) db.prepare('update comments set step=? where id=?').run(step, row.id);
		if (sha) db.prepare('update issues set merged=? where id=?').run(sha, row.issue);
	}
	db.exec(`alter table comments rename to comments_old; drop index if exists comments_issue;`);
	db.exec(SCHEMA);
	db.exec(`insert into comments(issue,step,role,member,body,say,round,at) select issue, step, role, member, body, say, round, at from (
			select issue, step, role, member, body, say, round, at, 2 place, id from comments_old
			union all select id, 'published', 'system', null, '', null, 0, created_at, 0, id from issues
			union all select issue, 'claimed', 'agent', member, '', null, 0, min(at), 1, min(id) from runs where role = 'agent' and issue is not null group by issue, epoch
		) order by at, place, id;
		drop table comments_old;`);
}, (db) => add(db, [['wbs', 'who', 'text'], ['issues', 'who', 'text']])];

/** 打开时把库整理成现在的样子：新库直接建，旧库一步一步改。先占住再看，两个程序同时打开同一个旧库也不会改两遍。@returns {boolean} 比这个版本还新的不碰，返回 false */
export function prepare(db) {
	for (;;) {
		db.exec('begin immediate');
		try {
			const made = db.prepare("select count(*) n from sqlite_master where name='goals'").get().n > 0, at = made ? db.prepare('pragma user_version').get().user_version : STEPS.length;
			if (made && at >= STEPS.length) { db.exec('commit'); return at === STEPS.length; }
			if (made) STEPS[at](db); else db.exec(SCHEMA);
			db.exec(`pragma user_version=${made ? at + 1 : at}; commit`);
		} catch (error) { if (db.isTransaction) db.exec('rollback'); throw error; }
	}
}
