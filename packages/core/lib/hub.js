/**
 * 任务中心：协同规则全部在这里，由程序强制执行，不依赖提示词。
 * 10 个接口：set_commands / save_wbs / pause / resume / resolve（PMO），my_work / claim / submit / block（Agent），verdict（QA）。
 * 7 个任务状态：open claimed in_review changes_requested merging blocked closed。3 个事件：submitted blocked closed。
 * 这里只有同步的数据库操作，没有模型调用，没有 git。每个写操作是一个事务，断电后要么全有要么全无。
 */
import { DatabaseSync } from 'node:sqlite';
import { languageFor, msg, Problem, render } from './messages.js';
import { reference } from './names.js';
import { inScope } from './scope.js';

/** 接口拒绝。调用方必须处理，不能忽略。 */
export class Refused extends Error {}
const refuse = (message) => { throw new Refused(message); };

const SCHEMA = `
create table if not exists goals(id text primary key, text text not null, state text not null default 'open', extra integer not null default 0);
create table if not exists wbs(id text primary key, goal text not null, title text not null, detail text not null, accept text not null, checks text not null,
	kind text not null, deps text not null, prio integer not null, setup integer not null, scope text not null, state text not null default 'planned', seq integer not null);
create table if not exists issues(id integer primary key autoincrement, leaf text not null, title text not null, detail text not null, accept text not null, checks text not null,
	kind text not null, scope text not null, status text not null default 'open', result text, owner text, lease integer, round integer not null default 0,
	mode text, head text, reviewer text, review_at integer, fresh integer not null default 0, reopened integer not null default 0,
	declared text not null default '[]', epoch integer not null default 0, tier integer not null default 0,
	best text, best_score text, base_score text, created_at integer not null, updated_at integer not null, closed_at integer, agreed integer, unjudged integer not null default 0);
create index if not exists issues_status on issues(status);
create table if not exists comments(id integer primary key, issue integer not null, role text not null, member text, body text not null, say text, round integer not null, at integer not null);
create index if not exists comments_issue on comments(issue);
create table if not exists events(id integer primary key, type text not null, issue integer not null, state text not null default 'new');
create table if not exists agents(name text primary key, seen integer not null);
create table if not exists proposals(id integer primary key, text text not null, goals text not null, state text not null default 'pending', used integer not null default 0, at integer not null);
create table if not exists attempts(id integer primary key, issue integer not null, epoch integer not null, n integer not null, tier integer not null, model text, approach text,
	verdict text not null, before text, after text, sha text, note text, at integer not null);
create table if not exists runs(id integer primary key, issue integer, epoch integer not null default 0, role text not null, member text not null, model text, kind text not null, steps integer not null,
	input integer not null, output integer not null, cached integer not null default 0, ms integer not null, outcome text not null, at integer not null, ref text, text text);
create table if not exists notices(id integer primary key, kind text not null, text text not null, issue integer, sent integer not null default 0, at integer not null, answers text);
create table if not exists chat(id integer primary key, who text not null, text text not null, state text not null, at integer not null, files text, taken integer, now integer not null default 0, offer integer, ref text);
create table if not exists agreements(id integer primary key, kind text not null, text text not null, why text not null, applies text not null default '[]', by text not null, said integer,
	issue integer, run integer, replaces integer, state text not null, live integer, at integer not null);
create table if not exists kv(k text primary key, v text not null);`;

/**
 * 老版本建的库，打开时改成现在的样子。每一步是一个事务：写到一半断电，整步退回，下次重来。
 * 第 0 步之前的库没有编号，列也可能不全，先补齐。第 1 步：谁说的、共识的种类、暂停的原因，原来存的是中文，改成固定的代号；给次数限制计数的两列早就不用了，去掉；
 * 人类点了头、还没照着做的提案，原来单独记着，现在和别的话一起排队。
 */
const OLD_COLUMNS = [['runs', 'cached', 'integer not null default 0'], ['chat', 'files', 'text'], ['runs', 'ref', 'text'], ['runs', 'text', 'text'], ['issues', 'agreed', 'integer'], ['issues', 'unjudged', 'integer not null default 0'],
	['chat', 'taken', 'integer'], ['chat', 'now', 'integer not null default 0'], ['chat', 'offer', 'integer'], ['chat', 'ref', 'text'], ['notices', 'answers', 'text']];
const OLD_AGREEMENTS = 'kind text not null, text text not null, why text not null, applies text not null default \'[]\', by text not null, said integer, issue integer, run integer, replaces integer, state text not null, live integer, at integer not null';
const STEPS = [(db) => {
	const columns = (table) => db.prepare(`pragma table_info(${table})`).all().map((row) => row.name);
	for (const [table, column, type] of OLD_COLUMNS) if (!columns(table).includes(column)) db.exec(`alter table ${table} add column ${column} ${type}`);
	for (const column of ['tries', 'stall']) if (columns('issues').includes(column)) db.exec(`alter table issues drop column ${column}`);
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
		update attempts set note = json_array(note) where note is not null;
		insert or replace into kv select 'halted', 'true' from kv where k = 'paused' and v = '"人类叫停"';
		insert or replace into kv select 'revising', 'true' from kv where k = 'paused' and v = '"目标调整"';
		delete from kv where k = 'paused';
		update chat set state = 'new', offer = (select cast(v as integer) from kv where k = 'confirmed') where id = (select id from chat where who = 'human' order by state = 'done' desc, id desc limit 1) and exists(select 1 from kv where k = 'confirmed' and v <> 'null');
		delete from kv where k = 'confirmed';`);
}];

const JSON_COLUMNS = new Set(['applies', 'files', 'checks', 'deps', 'scope', 'declared', 'best_score', 'base_score', 'before', 'after', 'goals', 'say', 'note', 'answers']);
/** 共识的种类，最后一种只用来取消旧的，不带新内容。 */
export const CANCEL = 'cancel', KINDS = ['requirement', 'design', 'convention', 'fact'];
/** 留言是谁说的。工程师写名字，其余写角色。 */
const ROLES = { pmo: 'PMO', qa: 'QA', system: 'Program', handoff: 'Handoff' };
/** 分量：有人类原话的 > PMO 记的 > 工程师在任务里提的。 */
const rankOf = (row) => ({ human: 3, pmo: 2, agent: 1 })[authorOf(row)];
/** 说的是不是同一件事。 */
const alike = (a, b) => a.kind === CANCEL ? b.kind === CANCEL && a.replaces === b.replaces : a.text === b.text && JSON.stringify(a.applies) === JSON.stringify(b.applies);
/** 一条共识要大家做什么，一句话。 */
export const ruleOf = (row, language) => row.kind === CANCEL ? render(msg('cancelling', { id: row.replaces }), language) : row.text;
/** 提到一条变化时怎么称呼它：取消的说被取消的是哪一条。 */
export const refOf = (row) => msg('agreement_ref', row.kind === CANCEL ? { id: row.replaces, gone: true } : { id: row.id, gone: false });
/** 谁定的：human、pmo、agent。看的是凭什么定的，不看名字，成员叫什么都行。 */
export const authorOf = ({ said, issue }) => said !== null ? 'human' : issue === null ? 'pmo' : 'agent';
const BUSY = "('claimed','changes_requested')";
export const LEAF_EDITABLE = new Set(['title', 'detail', 'accept', 'checks', 'kind', 'deps', 'prio', 'scope', 'goal', 'setup']);
export const ISSUE_EDITABLE = new Set(['title', 'detail', 'accept', 'checks', 'scope']);
const pack = (key, value) => JSON_COLUMNS.has(key) ? JSON.stringify(value ?? null) : typeof value === 'boolean' ? Number(value) : value ?? null;
const unpack = (row) => {
	if (row === undefined) return undefined;
	const next = { ...row };
	for (const key of JSON_COLUMNS) if (typeof next[key] === 'string') next[key] = JSON.parse(next[key]);
	return next;
};
const textOf = (value) => typeof value === 'string' ? value.trim() : '';
const listOf = (value, what) => {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.some((item) => textOf(item) === '')) refuse(`${what} must be a list of texts`);
	return value.map(textOf);
};

/**
 * 一个项目同一时间只能由一个程序管。两个一起管，同一条任务会有两个人做，主分支也会互相抢。
 * 借用数据库的文件锁：锁跟着进程走，进程没了锁就没了，断电也不会留下解不开的锁。@returns 放开
 */
export function own(file) {
	const db = new DatabaseSync(file, { timeout: 0 });
	try { db.exec('begin exclusive'); } catch (error) { db.close(); throw error.errcode === 5 ? new Problem(msg('in_use')) : error; }
	return () => db.close();
}

export class Hub {
	#db;
	#cache = new Map();
	#depth = 0;

	constructor(file, config, now = Date.now) {
		this.config = config;
		this.now = now;
		this.#db = new DatabaseSync(file, { timeout: 30_000 });
		this.#db.exec('pragma journal_mode=wal; pragma synchronous=full; pragma fullfsync=1; pragma checkpoint_fullfsync=1;');      // 后两条只在 macOS 上起作用：那里普通的 fsync 只交到硬盘的缓存里，断电照样丢
		this.#upgrade(file);
		this.onChange = () => {};
	}
	#upgrade(file) {
		const db = this.#db, old = db.prepare("select count(*) n from sqlite_master where name='goals'").get().n > 0;
		let at = old ? db.prepare('pragma user_version').get().user_version : STEPS.length;
		if (at > STEPS.length) { db.close(); throw new Problem(msg('newer_data', { file })); }
		if (!old) db.exec(SCHEMA);
		for (; at < STEPS.length || !old; at += 1) {
			db.exec('begin immediate');
			try { if (old) STEPS[at](db); db.exec(`pragma user_version=${Math.min(at + 1, STEPS.length)}; commit`); } catch (error) { db.exec('rollback'); db.close(); throw error; }
			if (!old) break;
		}
	}
	close() { this.#cache.clear(); this.#db.close(); }

	// ---------------------------------------------------------------- 基础
	#statement(sql) { let row = this.#cache.get(sql); if (!row) this.#cache.set(sql, row = this.#db.prepare(sql)); return row; }
	all(sql, ...args) { return this.#statement(sql).all(...args).map(unpack); }
	one(sql, ...args) { return unpack(this.#statement(sql).get(...args)); }
	#run(sql, ...args) { return this.#statement(sql).run(...args); }
	count(sql, ...args) { return this.#statement(sql).get(...args).n; }

	tx(work) {
		if (this.#depth > 0) return work();
		this.#db.exec('begin immediate');
		this.#depth += 1;
		let value;
		try { value = work(); this.#db.exec('commit'); }
		catch (error) { this.#db.exec('rollback'); throw error; }
		finally { this.#depth -= 1; }
		this.onChange();
		return value;
	}

	get(key) { const row = this.#statement('select v from kv where k=?').get(key); return row ? JSON.parse(row.v) : null; }
	set(key, value) { this.#run('insert or replace into kv values(?,?)', key, JSON.stringify(value)); }
	issue(id) { return this.one('select * from issues where id=?', id); }
	need(id) { return this.issue(id) ?? refuse(`There is no task #${id}`); }
	leaf(id) { return this.one('select * from wbs where id=?', id); }
	issueOf(leaf) { return this.one('select * from issues where leaf=? order by id desc limit 1', leaf); }
	/** 任务里的留言。程序写的那些，用要看的人的语言写出来；不指定就是给模型看的英文。 */
	talk(id, language = 'en') { return this.all('select * from comments where issue=? order by id', id).map(({ say, ...row }) => ({ ...row, auto: Boolean(say), who: ROLES[row.role] ?? row.member, body: say ? render(say, language) : row.body })); }
	attempts(id, epoch) { return this.all('select * from attempts where issue=? and epoch=? order by id', id, epoch); }
	/** 为什么停着：human 人类叫停了，goal 目标正在修订。两件事各记各的，可以同时有；人类叫停的优先，只有人类能解除。 */
	get paused() { return this.get('halted') ? 'human' : this.get('revising') ? 'goal' : null; }
	get commands() { return this.get('commands'); }

	#update(id, fields) {
		const keys = Object.keys(fields);
		this.#run(`update issues set ${keys.map((key) => `${key}=?`).join(',')},updated_at=? where id=?`, ...keys.map((key) => pack(key, fields[key])), this.now(), id);
	}
	/** role：agent、qa、pmo、system（程序）、handoff（交接笔记）。member 是具体的人。what 是人和模型写的文字，或者程序的一句话（messages.js）。 */
	say(id, role, what, member = null) { this.#run('insert into comments(issue,role,member,body,say,round,at) values(?,?,?,?,?,?,?)', id, role, member, render(what), typeof what === 'string' ? null : JSON.stringify(what), this.issue(id)?.round ?? 0, this.now()); }
	#emit(type, id) { this.#run('insert into events(type,issue) values(?,?)', type, id); }
	/** 和人类说话用哪种语言：看人类最近说的话。还没说过话的，用宿主给的；都不知道就用英文。 */
	get language() { return languageFor(this.all("select text from chat where who='human' order by id desc limit 20").map((row) => row.text), this.get('language')); }
	#notice(kind, what, issue, answers = null) { this.#run('insert into notices(kind,text,issue,at,answers) values(?,?,?,?,?)', kind, render(what, this.language), issue, this.now(), answers && pack('answers', answers)); }
	/** 需要让人类看到的话。由外层一条一条转发到对话里，交到了才划掉（told）。 */
	notice(kind, what, issue = null) { this.#notice(kind, what, issue); this.onChange(); }
	untold() { return this.one('select * from notices where sent=0 order by id limit 1'); }
	told(id) { this.#run('update notices set sent=1 where id=?', id); }

	// ---------------------------------------------------------------- PMO：项目命令
	/** 只登记。试跑由 verifyCommands 完成，结果用 commandsVerified 写回。 */
	setCommands({ build, test, integration }) {
		const commands = { build: textOf(build), test: textOf(test), integration: textOf(integration) };
		if (!commands.build || !commands.test || !commands.integration) refuse('Give all three commands: build, test and integration. Write “none” for a step the project does not have');
		this.tx(() => { this.set('commands', commands); this.set('commands_ok', null); this.set('main_tests', null); });      // 换了命令，数法也变了
	}
	commandsVerified(ok, detail = '') { this.tx(() => { this.set('commands_ok', ok); this.set('commands_detail', detail); }); this.publish(); }

	// ---------------------------------------------------------------- PMO：提案和确认
	/** 目标只能由人类拍板：PMO 先提案，人类确认的是提案里的原文。 */
	propose(text, goals = []) {
		if (!textOf(text)) refuse('The proposal is empty');
		const rows = goals.map((goal) => ({ id: textOf(goal.id), text: textOf(goal.text) }));
		if (rows.some((goal) => !goal.id || !goal.text)) refuse('Every goal needs an id and a text');
		return this.tx(() => {
			this.#run("update proposals set state='superseded' where state='pending'");
			return Number(this.#run('insert into proposals(text,goals,at) values(?,?,?)', textOf(text), JSON.stringify(rows), this.now()).lastInsertRowid);
		});
	}
	pendingProposal() { return this.one("select * from proposals where state='pending' order by id desc limit 1"); }
	/** 只由程序在人类明确确认时调用，模型没有这个工具。 */
	confirm(id) {
		return this.tx(() => {
			const row = this.one('select * from proposals where id=?', id);
			if (row?.state !== 'pending') refuse(row ? `Proposal #${id} is no longer waiting for an answer` : `There is no proposal #${id}`);
			this.#run("update proposals set state='confirmed' where id=?", id);
			return row;
		});
	}
	#confirmed(id) { const row = id == null ? undefined : this.one('select * from proposals where id=?', id); return row?.state === 'confirmed' ? row : null; }

	// ---------------------------------------------------------------- 共识
	/**
	 * 全队都要照做的事：补充的需求、设计、约定、查明的事实。目标说做到什么程度算完成，共识说大家约好怎么做。
	 * 分量：人类 > PMO > 工程师。只增不改：旧的被取代或取消，原文、原因和是谁定的都留着，来龙去脉查得到。
	 * state：draft 工程师在任务里提的，等审查；active 生效；replaced 被取代；void 没有生效过就作废。
	 */
	agreed(id) { return this.one('select * from agreements where id=?', id); }
	/** 现在有效的。给了任务，就只要和它有关的：全项目的、它所属目标的、专门写给它的。 */
	agreements(issue = null) { return this.all("select * from agreements where state='active' and kind<>? order by id", CANCEL).filter((row) => !issue || this.#concerns(row, issue)); }
	/** 工程师在这条任务里提的，随代码一起审，任务完成才对全队生效。 */
	drafts(id) { return this.all("select * from agreements where issue=? and state='draft' order by id", id); }
	/** 生效到第几条了。编号按提出的先后排，工程师先提的可能后生效，所以判断新旧只能看生效的先后（live）。 */
	get live() { return this.count('select coalesce(max(live),0) n from agreements'); }
	/** since 之后才有的、和这条任务有关的变化。范围变窄或者取消时，原来受它约束的任务也要知道。这条任务自己提的不算，它是随产物一起审过的。 */
	changes(issue, since) {
		if (since == null) return [];
		const aimed = new Set(this.drafts(issue.id).map((row) => row.replaces));
		return this.all("select * from agreements where live>? and state='active' order by live", since).filter((row) => row.issue !== issue.id && (this.#affects(row, issue) || this.ancestors(row).some((old) => aimed.has(old.id))));
	}
	#concerns(row, issue) { return row.applies.length === 0 || row.applies.includes(issue.leaf) || row.applies.includes(this.leaf(issue.leaf)?.goal); }
	#affects(row, issue) { return [row, ...this.ancestors(row)].some((one) => this.#concerns(one, issue)); }
	/** 这一条影响到哪些任务：正在做的会收到通知，做完的不会自动改，要告诉 PMO。 */
	touched(row) {
		const rows = this.all('select * from issues order by id').filter((issue) => issue.result !== 'void' && this.#affects(row, issue));
		return { doing: rows.filter((issue) => issue.status !== 'closed' && issue.status !== 'open'), done: rows.filter((issue) => issue.result === 'done') };
	}
	/** 它取代了谁，谁又取代了更早的谁。 */
	ancestors(row) { const rows = []; for (let old = row; old.replaces !== null;) { old = this.agreed(old.replaces); rows.push(old); } return rows; }
	/** 谁取代了它。 */
	heir(id) { return this.one("select * from agreements where replaces=? and state in ('active','replaced') order by live desc limit 1", id); }
	/** 这条任务里提的共识要取代的那一条，已经先被别人取代了。这时两条都生效就会互相矛盾，必须重新定。 */
	outdated(id) { return this.drafts(id).filter((row) => row.replaces !== null && this.agreed(row.replaces).state !== 'active' && !alike(row, this.heir(row.replaces))).map((row) => { const heir = this.heir(row.replaces); return { id: row.id, old: row.replaces, now: heir.id, rule: ruleOf(heir) }; }); }

	/**
	 * 记一条。said：人类在对话里的哪一句。有它才算人类定的，由程序核对，PMO 不能替人类拍板。
	 * PMO 记的马上生效；工程师记的先是 draft。别处已经写明的，由工具在记之前拦（memory.js）。@returns {{row, again?: boolean}} again：内容完全一样的已经有了，没有重复记
	 */
	agree({ kind, text, why, applies, replaces = null, said = null }, { by = 'pmo', issue = null, run = null } = {}) {
		const cancel = kind === CANCEL, body = cancel ? '' : textOf(text), reason = textOf(why);
		if (!cancel && !KINDS.includes(kind)) refuse(`kind must be one of: ${[...KINDS, CANCEL].join(', ')}`);
		if (cancel && replaces === null) refuse('Say in replaces which agreement to cancel');
		if (!cancel && !body) refuse('text is missing');
		if (!reason) refuse('why is missing');
		return this.tx(() => {
			const scope = [...new Set(listOf(applies, 'applies').map((id) => this.#place(id)))].sort(), quote = said === null ? null : this.one('select * from chat where id=?', said);
			if (said !== null && quote?.who !== 'human') refuse(quote ? `chat ${said} was not said by the human` : `There is no chat ${said}`);
			const who = quote ? 'human' : by, rank = rankOf({ said, issue });
			let old = replaces === null ? null : this.agreed(replaces) ?? refuse(`There is no agreement ${replaces}`);
			const mine = old?.state === 'draft' && old.issue === issue;
			if (old && !mine) {
				if (old.state === 'draft') refuse(`Agreement ${old.id} is still under review in task #${old.issue} and not in force yet. To set something else, just record it; that task will be told`);
				if (old.state !== 'active') { const heir = this.heir(old.id); refuse(`Agreement ${old.id} no longer applies: ${heir.kind === CANCEL ? 'it was cancelled' : `the current one is agreement ${heir.id}`}`); }
				if (cancel && old.kind === CANCEL) refuse(`Agreement ${old.id} is itself a cancellation. To bring the old requirement back, record it again with ${old.id} in replaces`);
				if (rank < rankOf(old)) refuse(issue === null ? `Agreement ${old.id} was set by the human, and only the human can change it. If they said so, put the number of that chat line in said; if they did not, ask with ask_human` : `Agreement ${old.id} was set by ${{ human: 'the human', pmo: 'the PMO' }[authorOf(old)]}, so you cannot change it. If you think it is wrong, call give_up with your reasons and the PMO will deal with it`);
				if (old.said !== null && said <= old.said) refuse(`Agreement ${old.id} is based on chat ${old.said}. Only something the human said after that can replace it`);
			}
			if (mine) this.#run("update agreements set state='void' where id=?", old.id);
			if (mine && cancel) return { row: this.agreed(old.id) };
			if (mine) old = old.replaces === null ? null : this.agreed(old.replaces);           // 改的是自己还没生效的那条，它原来要取代谁，新的接着取代谁
			const same = cancel ? undefined : this.all("select * from agreements where text=? and (state='active' or (state='draft' and issue is ?))", body, issue).find((row) => JSON.stringify(row.applies) === JSON.stringify(scope));
			if (same && rankOf(same) >= rank) return { row: same, again: true };      // 会话中断后重做，不会记成两条
			const id = Number(this.#run('insert into agreements(kind,text,why,applies,by,said,issue,run,replaces,state,at) values(?,?,?,?,?,?,?,?,?,?,?)',
				kind, body, reason, JSON.stringify(cancel ? old.applies : scope), who, said, issue, run, old?.id ?? same?.id ?? null, 'draft', this.now()).lastInsertRowid);
			if (issue === null) this.#activate(id);
			return { row: this.agreed(id) };
		});
	}
	/** 适用范围写目标编号、任务编号或者 #5 都认。 */
	#place(id) {
		const named = reference(id), name = (named?.kind === 'task' || named?.kind === 'goal') && named.rest ? named.rest : id, same = (row) => row.id.toLowerCase() === name.toLowerCase(), issue = /^[#＃]?\d+$/.test(name) ? this.issue(Number(/\d+/.exec(name)[0])) : undefined;
		return this.all('select id from goals').find(same)?.id ?? this.all('select id from wbs').find(same)?.id ?? issue?.leaf ?? refuse(`There is no goal or task with the id ${id}`);
	}
	#activate(id) {
		const row = this.agreed(id), old = row.replaces === null ? null : this.agreed(row.replaces);
		const language = this.language, heir = old && old.state !== 'active' ? this.heir(old.id) : null;
		if (heir || (old === null && this.agreements().some((one) => alike(row, one)))) {              // 两条任务各自提了同样的内容，后一条不用重复生效
			this.#run("update agreements set state='void' where id=?", id);
			if (heir && !alike(row, heir)) this.#notice('agreed', msg('agreement_dropped', { id, issue: row.issue, old: old.id, now: heir.id, rule: ruleOf(heir, language), text: ruleOf(row, language) }), row.issue);
			return;
		}
		this.#run("update agreements set state='active', live=? where id=?", this.live + 1, id);
		if (old) this.#run("update agreements set state='replaced' where id=?", old.id);
		this.#notice('agreed', row.kind === CANCEL ? msg('agreement_cancelled', { old: old.id, text: ruleOf(old, language), why: row.why })
			: msg('agreed', { id, by: authorOf(row), member: row.by, issue: row.issue, scope: row.applies, text: row.text, why: row.why, old: old && { id: old.id, rule: ruleOf(old, language) } }), row.issue);
	}
	/** 审查通过时、合并之前各看一次：QA 对照过的共识还是不是现在的。变了就再审一次，不算打回，不计轮次。@returns {boolean} 拦下了没有 */
	#held(id, since) {
		const clash = this.outdated(id), rows = this.changes(this.issue(id), since);
		if (clash.length > 0) this.sendBack(id, msg('outdated', { rows: clash }), false);
		else if (rows.length > 0) {
			this.say(id, 'system', msg('recheck', { changed: rows.map(refOf) }));
			this.#update(id, { status: 'in_review', reviewer: null });
		}
		return clash.length + rows.length > 0;
	}
	held(id) { return this.tx(() => this.#held(id, this.issue(id).agreed)); }

	// ---------------------------------------------------------------- PMO：WBS
	/**
	 * goals: 目标编号，内容取人类确认过的原文，leaves: [{id,goal,title,detail,accept,checks,kind,deps,prio,setup,scope}]，change: {id: 字段}，drop: [id]。
	 * confirm：人类确认过的提案编号，只能用一次。没有它就是 PMO 自己补充任务，计入该目标的补充轮次。
	 */
	saveWbs({ goals = [], leaves = [], change = {}, drop = [], confirm = null } = {}) {
		if (!this.commands) refuse('Register the project commands first');
		this.tx(() => {
			const proof = this.#confirmed(confirm);
			if (confirm != null && !proof) refuse(`Proposal #${confirm} has not been confirmed by the human`);
			const fresh = proof !== null && !proof.used;
			for (const id of goals) {
				const agreed = proof?.goals.find((row) => row.id === id) ?? refuse(`Goal ${id} is not what the human confirmed. Only the human decides on new or changed goals`);
				this.#run("insert into goals(id,text) values(?,?) on conflict(id) do update set text=excluded.text, state='open', extra=0", agreed.id, agreed.text);
			}
			if (fresh) this.#run('update proposals set used=1 where id=?', confirm);
			else this.#countExtra(new Set(leaves.map((leaf) => leaf.goal)));
			for (const leaf of leaves) this.#addLeaf(leaf);
			for (const [id, fields] of Object.entries(change)) this.#changeLeaf(id, fields);
			for (const id of drop) { this.#planned(id, 'deleted'); this.#run('delete from wbs where id=?', id); }
			this.#checkWbs();
		});
		return this.publish();
	}

	#countExtra(goals) {
		for (const id of goals) {
			const goal = this.one('select * from goals where id=?', id);
			if (!goal) continue;
			this.#run('update goals set extra=? where id=?', goal.extra + 1, id);
		}
	}

	#addLeaf(input) {
		const leaf = { id: textOf(input.id), goal: textOf(input.goal), title: textOf(input.title), detail: textOf(input.detail), accept: textOf(input.accept),
			checks: listOf(input.checks, 'checks'), kind: input.kind ?? 'code', deps: listOf(input.deps, 'deps'), prio: input.prio ?? 0, setup: input.setup === true, scope: listOf(input.scope, 'scope') };
		if (!leaf.id || !leaf.title) refuse('Every task needs an id and a title');
		if (this.leaf(leaf.id)) refuse(`There is already a task ${leaf.id}`);
		this.#validLeaf(leaf);
		const seq = this.count('select coalesce(max(seq),0)+1 n from wbs'), keys = Object.keys(leaf);
		this.#run(`insert into wbs(${keys.join(',')},seq) values(${keys.map(() => '?').join(',')},?)`, ...keys.map((key) => pack(key, leaf[key])), seq);
	}
	#validLeaf(leaf) {
		const goal = this.one('select * from goals where id=?', leaf.goal);
		if (!goal) refuse(`“${leaf.title}” does not belong to any goal`);
		if (goal.state !== 'open') refuse(`Goal ${leaf.goal} is done, so no more tasks can be added to it`);
		if (!leaf.accept) refuse(`“${leaf.title}” has no acceptance criteria`);
		if (leaf.kind !== 'code' && leaf.kind !== 'reply') refuse(`“${leaf.title}”: kind must be code or reply`);
		if (!Number.isInteger(leaf.prio)) refuse(`“${leaf.title}”: prio must be a whole number`);
	}
	#planned(id, verb) {
		const leaf = this.leaf(id) ?? refuse(`There is no task ${id} in the WBS`);
		if (leaf.state !== 'planned') refuse(`${id} has been published and can no longer be ${verb} here`);
		return leaf;
	}
	#changeLeaf(id, fields) {
		const leaf = this.#planned(id, 'changed');
		for (const key of Object.keys(fields)) if (!LEAF_EDITABLE.has(key)) refuse(`${key} is not a field of a task that can be changed`);
		const next = { ...leaf, ...fields };
		for (const key of ['checks', 'deps', 'scope']) next[key] = listOf(next[key], key);
		if ('setup' in fields) next.setup = fields.setup === true;
		this.#validLeaf(next);
		for (const key of Object.keys(fields)) this.#run(`update wbs set ${key}=? where id=?`, pack(key, next[key]), id);
	}

	/** 依赖存在、不成环、没有指向已终止的任务，命令跑不通时有能开始的 setup 任务。leaving：这次将要终止的任务。 */
	#checkWbs(leaving = new Set()) {
		const rows = new Map(this.all('select * from wbs').map((row) => [row.id, row])), done = new Set();
		const walk = (id, path) => {
			if (path.includes(id)) refuse(`The dependencies form a loop: ${[...path.slice(path.indexOf(id)), id].join(' → ')}`);
			if (done.has(id)) return;
			const row = rows.get(id), alive = (row.state === 'planned' || row.state === 'published') && !leaving.has(id);
			for (const dep of row.deps) {
				if (!rows.has(dep)) refuse(`${id} depends on ${dep}, which does not exist`);
				if (alive && (leaving.has(dep) || rows.get(dep).state === 'void')) refuse(`${id} depends on ${dep}, which is void. Change the dependencies of ${id} first, or void it as well`);
				walk(dep, [...path, id]);
			}
			done.add(id);
		};
		for (const id of rows.keys()) walk(id, []);
		if (this.get('commands_ok') !== false) return;
		const setups = [...rows.values()].filter((row) => row.setup && (row.state === 'planned' || row.state === 'published') && !leaving.has(row.id));
		if (setups.length === 0) refuse('The project commands do not pass yet, so the WBS needs a task marked setup that makes them pass');
		// 跑通之前普通编程任务不会发布，setup 排在它们后面就成了互相等
		const waits = (id) => { for (const dep of rows.get(id).deps) { const row = rows.get(dep), found = waits(dep) ?? (row.state === 'planned' && row.kind === 'code' && !row.setup ? row : null); if (found) return found; } return null; };
		for (const row of setups) {
			const first = waits(row.id);
			if (first) refuse(`Until the project commands pass, only setup tasks are published. “${row.title}” waits for “${first.title}”, which is not marked setup, so each would wait for the other. Put “${row.title}” first, or mark the tasks before it as setup too`);
		}
	}
	#ready(leaf) { return leaf.deps.every((id) => this.leaf(id)?.state === 'done'); }

	/** 系统自动发布，不是接口。只发依赖已完成的，补满到“在线 Agent 数 × 配额”。 */
	publish() {
		const ids = [];
		this.tx(() => {
			if (this.paused || !this.commands) return;
			const cap = this.config.quota * this.count('select count(*) n from agents where seen>=?', this.now() - this.config.lease_minutes * 60_000);
			let busy = this.count("select count(*) n from issues where status in ('open','claimed','changes_requested')");
			for (const leaf of this.all("select * from wbs where state='planned' order by prio desc,seq")) {
				if (busy >= cap) break;
				if (!this.#ready(leaf) || (leaf.kind === 'code' && this.get('commands_ok') !== true && !leaf.setup)) continue;
				const at = this.now();
				ids.push(Number(this.#run('insert into issues(leaf,title,detail,accept,checks,kind,scope,created_at,updated_at) values(?,?,?,?,?,?,?,?,?)',
					leaf.id, leaf.title, leaf.detail, leaf.accept, JSON.stringify(leaf.checks), leaf.kind, JSON.stringify(leaf.scope), at, at).lastInsertRowid));
				this.#run("update wbs set state='published' where id=?", leaf.id);
				busy += 1;
			}
		});
		return ids;
	}

	// ---------------------------------------------------------------- 暂停与修订
	/** 两种来源：人类确认了目标调整；人类直接叫停。讨论、提问都不暂停。 */
	pause({ confirm = null, byHuman = false } = {}) {
		this.tx(() => {
			if (!byHuman && !this.#confirmed(confirm)) refuse('The human has not confirmed a change of goals, so work cannot be paused. Call propose first');
			this.set(byHuman ? 'halted' : 'revising', true);
			this.#run("update issues set reviewer=null where status='in_review' and reviewer is not null");       // 审查作废重来
		});
	}

	/**
	 * byHuman：人类说接着做。叫停之前正在修订目标的，解除以后接着修订。
	 * changes：PMO 改完了计划。每条没关闭的任务都要给出处置，漏一条就拒绝。人类叫停着的，计划照样存下，等人类说继续。
	 */
	resume({ changes = null, byHuman = false } = {}) {
		this.tx(() => {
			if (byHuman) { if (!this.get('halted')) refuse('Nothing is paused'); this.set('halted', false); return; }
			if (!this.get('revising')) refuse(this.paused ? 'The human stopped the work, so only the human can resume it' : 'Nothing is paused');
			if (!changes) refuse('The goals have changed. Say what happens to every task that is not closed');
			const plan = new Map(changes.map((row) => [Number(row.issue), row]));
			const missing = this.all("select id from issues where status!='closed'").map((row) => row.id).filter((id) => !plan.has(id));
			if (missing.length > 0) refuse(`These tasks have no decision yet: ${missing.map((id) => `#${id}`).join(', ')}`);
			const live = [...plan].filter(([id]) => this.need(id).status !== 'closed');
			this.#checkWbs(new Set(live.filter(([, row]) => row.action === 'void').map(([id]) => this.issue(id).leaf)));
			for (const [id, row] of live) {
				if (row.action === 'keep') continue;
				if (!textOf(row.note)) refuse(`Task #${id}: note is missing`);
				if (row.action === 'void') { this.say(id, 'pmo', msg('task_void', { note: row.note })); this.#close(id, 'void'); }
				else if (row.action === 'rewrite') { this.#rewrite(id, row.set ?? {}); this.say(id, 'pmo', msg('task_rewritten', { note: row.note })); this.#sendBack(id); }
				else refuse(`Task #${id}: action must be keep, rewrite or void`);
			}
			this.set('revising', false);
		});
		return this.publish();
	}

	#rewrite(id, fields) {
		for (const key of Object.keys(fields)) if (!ISSUE_EDITABLE.has(key)) refuse(`${key} is not a field of a task that can be changed`);
		const next = { ...fields };
		for (const key of ['checks', 'scope']) if (key in next) next[key] = listOf(next[key], key);
		if ('accept' in next && !textOf(next.accept)) refuse('accept must not be empty');
		if (Object.keys(next).length > 0) this.#update(id, next);
	}
	/** 要求变了，之前量出来的最佳成果和尝试次数都不再作数。待审、待合并的退回开发。 */
	#sendBack(id) {
		const issue = this.issue(id), waiting = issue.status === 'in_review' || issue.status === 'merging' || issue.status === 'blocked';
		this.#update(id, { epoch: issue.epoch + 1, tier: 0, best: null, best_score: null, base_score: null, declared: [], round: 0, reviewer: null,
			...(waiting ? { status: 'open', owner: null } : {}) });
	}

	/** 处理一条卡住的任务，不需要暂停全局。 */
	resolve(id, { action, note, set = {}, restart = true }) {
		this.tx(() => {
			const issue = this.need(id);
			if (issue.status !== 'blocked') refuse(`Only stuck tasks can be resolved, and #${id} is ${issue.status}`);
			if (!textOf(note)) refuse('note is missing');
			if (action === 'void') { this.#checkWbs(new Set([issue.leaf])); this.say(id, 'pmo', note); this.#close(id, 'void'); return; }
			if (action === 'recheck') {
				if (!issue.unjudged) refuse(`#${id} has no result waiting for review. Use reopen or void`);
				this.#rewrite(id, set);
				this.say(id, 'pmo', note);
				this.#update(id, { status: 'in_review', reviewer: null });
				this.#emit('submitted', id);
				return;
			}
			if (action !== 'reopen') refuse('action must be reopen, recheck or void');
			this.#rewrite(id, set);
			this.say(id, 'pmo', note);
			this.#sendBack(id);
			if (restart) this.#run("update agreements set state='void' where issue=? and state='draft'", id);       // 代码都丢开了，那份代码里定的事也不作数
			this.#update(id, { fresh: restart, reopened: issue.reopened + 1 });
		});
	}

	// ---------------------------------------------------------------- Agent 执行器
	myWork(agent) {
		this.tx(() => {
			this.#run('insert into agents values(?,?) on conflict(name) do update set seen=excluded.seen', agent, this.now());
			this.#run(`update issues set lease=? where owner=? and status in ${BUSY}`, this.now() + this.config.lease_minutes * 60_000, agent);
		});
		this.publish();
		return this.all(`select * from issues where owner=? and status in ${BUSY} order by status!='changes_requested', id`, agent);
	}
	offline(agent) { this.tx(() => this.#run('delete from agents where name=?', agent)); }

	/** 整个领取是一个写事务，防重复领取全靠这一步。能领几条由这里算，多要也没用；调度时每次只要一条，几个工程师轮流领。 */
	claim(agent, most = Infinity) {
		return this.tx(() => {
			if (this.paused) return [];
			let room = Math.min(most, this.config.quota - this.count(`select count(*) n from issues where owner=? and status in ${BUSY}`, agent));
			const got = [];
			for (const row of this.all("select i.id,i.leaf from issues i join wbs w on w.id=i.leaf where i.status='open' order by w.prio desc,i.id")) {
				if (room <= 0) break;
				if (!this.#ready(this.leaf(row.leaf))) continue;
				this.#update(row.id, { status: 'claimed', owner: agent, lease: this.now() + this.config.lease_minutes * 60_000 });
				got.push(row.id); room -= 1;
			}
			return got;
		});
	}
	#mine(agent, id) {
		const issue = this.need(id);
		if (issue.result === 'void') refuse('This task has been cancelled');
		if (issue.owner !== agent) refuse(issue.owner === null ? 'This task has been taken back and is open again' : 'This task now belongs to someone else');
		if (issue.status !== 'claimed' && issue.status !== 'changes_requested') refuse(`This task is ${issue.status}, so nothing can be handed in`);
		return issue;
	}

	/** 产物三选一：code 提交号、reply 答复、solved 已解决它的提交号。产物是否真实由执行器先用 git 核对，proof 说明核对结果。 */
	submit(agent, id, { mode, head, note, epoch }) {
		this.tx(() => {
			const issue = this.#mine(agent, id);
			if (epoch !== undefined && epoch !== issue.epoch) refuse('The requirements have been rewritten, so this result no longer applies');
			if (mode !== 'reply' && (typeof note === 'string' ? !textOf(note) : !note)) refuse('note is missing');
			if (issue.kind === 'reply') {
				if (mode !== 'reply' || !textOf(head)) refuse('The answer is empty');
				this.say(id, 'agent', head, agent);
				head = `reply-${this.count('select count(*) n from comments where issue=?', id)}`;
			} else if ((mode !== 'code' && mode !== 'solved') || !/^[0-9a-f]{40,64}$/.test(head ?? '')) refuse('There is no result: no code was changed, and no commit was named that already solves this');
			this.#update(id, { status: 'in_review', mode, head, reviewer: null });
			if (note) this.say(id, 'agent', note, agent);
			this.#emit('submitted', id);
		});
	}
	block(agent, id, why) {
		this.tx(() => {
			this.#mine(agent, id);
			if (typeof why === 'string' ? !textOf(why) : !why) refuse('Say why');
			this.say(id, 'agent', msg('gave_up', { why }), agent);
			this.#stuck(id);
		});
	}
	/** 审查一直出错，做不下去：交给 PMO。 */
	unreviewed(id, why) { this.tx(() => { if (this.need(id).status === 'in_review') { this.say(id, 'system', why); this.#stuck(id); } }); }
	/** unjudged：产物还在，只是没审出结论。 */
	#stuck(id) { this.#update(id, { status: 'blocked', reviewer: null, unjudged: this.issue(id).status === 'in_review' }); this.#emit('blocked', id); }

	// ---------------------------------------------------------------- 执行闭环的记录
	/** 改动范围、删测试的例外必须先声明并写明理由，QA 会看到。 */
	declare(agent, id, { what, target = '', reason }) {
		this.tx(() => {
			const issue = this.#mine(agent, id);
			if (what !== 'path' && what !== 'tests') refuse('what must be path (a file outside the scope) or tests (tests to delete)');
			if (what === 'path' && !textOf(target)) refuse('Say in target which file or folder');
			if (!textOf(reason)) refuse('reason is missing');
			this.#update(id, { declared: [...issue.declared, { what, target: textOf(target), reason: textOf(reason) }] });
		});
	}
	allowed(issue, file) { return issue.scope.length === 0 || inScope(file, issue.scope) || issue.declared.some((row) => row.what === 'path' && inScope(file, [row.target])); }
	allowsLostTests(issue) { return issue.declared.some((row) => row.what === 'tests'); }
	track(id, fields) { this.tx(() => this.#update(id, fields)); }
	recordAttempt(row) {
		return this.tx(() => {
			const n = this.count('select count(*)+1 n from attempts where issue=? and epoch=?', row.issue, row.epoch);
			this.#run('insert into attempts(issue,epoch,n,tier,model,approach,verdict,before,after,sha,note,at) values(?,?,?,?,?,?,?,?,?,?,?,?)',
				row.issue, row.epoch, n, row.tier, row.model ?? null, row.approach ?? null, row.verdict, pack('before', row.before), pack('after', row.after), row.sha ?? null, row.note?.length > 0 ? JSON.stringify(row.note) : null, this.now());
			return n;
		});
	}
	/** 会话一开始就登记：做到一半断电，后来的人也知道有过这一次，能去看它做了什么。 */
	recordStart(row) {
		return this.tx(() => Number(this.#run("insert into runs(issue,epoch,role,member,model,kind,steps,input,output,cached,ms,outcome,at) values(?,?,?,?,?,?,0,0,0,0,0,'running',?)",
			row.issue ?? null, row.issue ? this.issue(row.issue)?.epoch ?? 0 : 0, row.role, row.member, row.model ?? null, row.kind, this.now()).lastInsertRowid));
	}
	/** 问过的一道选择题：不算会话，只记用量。 */
	recordChoice({ member, model, ended, text, ...row }) { this.tx(() => this.recordEnd(this.recordStart({ role: 'pmo', member, model, kind: 'decide' }), { ...row, text, outcome: ended })); }
	/** 开过的会话，新的在前。except 是自己这一次。 */
	runs(except = null) { return this.all("select * from runs where kind is not 'decide' and id is not ? order by id desc", except); }
	/** 每个成员正在跑的会话和最近的一次，都是新的在前。宿主拿它显示谁在忙，点开看做了什么。 */
	sessions() { return this.all("select member, ref, outcome='running' running from runs where ref is not null and (outcome='running' or id in (select max(id) from runs where ref is not null group by member)) order by id desc"); }
	get busy() { return this.count("select count(*) n from runs where outcome='running'"); }
	recordRef(id, ref) { this.tx(() => this.#run('update runs set ref=? where id=?', ref, id)); }
	recordEnd(id, row) {
		this.tx(() => this.#run('update runs set steps=?,input=?,output=?,cached=?,ms=?,outcome=?,text=? where id=?', row.steps ?? 0, row.input ?? 0, row.output ?? 0, row.cached ?? 0, row.ms, row.outcome, textOf(row.text) || null, id));
	}
	/** 执行能力识别：最近 20 条已有结果的任务里，这个模型独立做成的比例。样本不到 3 条不下结论。 */
	ability(model) {
		const rows = this.all(`select i.id, max(a.verdict='solved' and a.model=?1) won from attempts a join issues i on i.id=a.issue
			where a.issue in (select issue from attempts where model=?1) and (i.status in ('closed','blocked','in_review','merging')) and i.kind='code'
			group by i.id order by i.id desc limit 20`, model);
		return rows.length < 3 ? null : rows.filter((row) => row.won).length / rows.length;
	}

	// ---------------------------------------------------------------- QA
	/** 系统投递，不是接口。没暂停、且这条没有别的 QA 在审，才给；同时把 QA 名字记到任务上。 */
	dispatch(qa) {
		return this.tx(() => {
			if (this.paused) return null;
			for (const issue of this.all("select * from issues where status='in_review' and reviewer is null order by id")) {
				this.#update(issue.id, { reviewer: qa, review_at: this.now() });
				return this.issue(issue.id);
			}
			return null;
		});
	}
	/** 会话结束了却没有结论：放回去，之后重新投递。 */
	undispatch(qa, id) { this.tx(() => this.#run("update issues set reviewer=null where id=? and reviewer=? and status='in_review'", id, qa)); }

	/** agreed：QA 看到的共识到第几条。checks：能复现问题的命令，执行器已确认它现在是失败的。加进这条任务的检查，下一轮由程序判定改没改好。 */
	verdict(qa, id, { head, pass, note = '', problems = '', conflict = '', checks = [], agreed = null }) {
		this.tx(() => {
			const issue = this.need(id);
			if (this.paused) refuse('Work is paused');
			if (issue.status !== 'in_review' || issue.reviewer !== qa || issue.head !== head) refuse('This verdict is out of date');
			if (textOf(conflict)) { this.say(id, 'qa', msg('no_verdict', { what: textOf(conflict) }), qa); this.#stuck(id); return; }      // 打回也没用：工程师改成哪一种，都会有一条不符合
			if (!pass && (typeof problems === 'string' ? !textOf(problems) : !problems)) refuse('Say what the problems are');
			this.#update(id, { reviewer: null });
			if (!pass) {
				if (checks.length > 0) this.#update(id, { checks: [...new Set([...issue.checks, ...checks])] });
				this.sendBack(id, problems, true, qa);
				return;
			}
			if (textOf(note)) this.say(id, 'qa', msg('approved', { note: textOf(note) }), qa);
			if (this.#held(id, agreed)) return;
			this.#update(id, { agreed });
			if (issue.mode === 'code') this.#update(id, { status: 'merging' });
			else this.#close(id, 'done');
		});
	}
	/** 打回。merge 阶段的冲突和 CI 失败不计轮次，因为不是没做对。 */
	sendBack(id, why, count, qa = null) {
		this.tx(() => {
			const issue = this.issue(id), round = issue.round + (count ? 1 : 0);
			this.#update(id, { round, best: null, best_score: null, base_score: null });
			this.say(id, count ? 'qa' : 'system', why, qa);
			this.#update(id, { status: 'changes_requested', lease: this.now() + this.config.lease_minutes * 60_000 });
		});
	}
	merged(id, sha) { this.tx(() => { this.say(id, 'system', msg('merged', { sha: sha.slice(0, 10) })); this.#close(id, 'done'); }); }
	#close(id, result) {
		this.#update(id, { status: 'closed', result, reviewer: null, closed_at: this.now() });
		this.#run('update wbs set state=? where id=?', result, this.issue(id).leaf);
		for (const row of this.drafts(id)) if (result === 'done') this.#activate(row.id); else this.#run("update agreements set state='void' where id=?", row.id);
		this.#emit('closed', id);
	}

	// ---------------------------------------------------------------- 对话
	/**
	 * 人类说的话排着队，一次给 PMO 一句，答完再给下一句。state：new 排着队；taken 给了 PMO，还没答完；done 答过了，或者程序当场办了；withdrawn 没轮到就撤回了。
	 * files 是随这句话发来的图片和文件（指向宿主存的那一份，不是内容）。now：不排队，送进正在跑的会话。offer：这句话是点头，PMO 照着这份提案做，不用再回答。ref：宿主自己的编号。
	 */
	hear(text, state = 'new', files = [], { now = false, offer = null, ref = null } = {}) {
		return this.tx(() => Number(this.#run('insert into chat(who,text,state,at,files,now,offer,ref) values(?,?,?,?,?,?,?,?)', 'human', text, state, this.now(), files.length > 0 ? pack('files', files) : null, Number(now), offer, ref).lastInsertRowid));
	}
	/** 接管时带进来的旧对话。写明是谁说的：团队以前的回复不能算成人类的话，不然能拿它当“人类定的”。 */
	recall(who, text, files = [], at = this.now()) { this.tx(() => this.#run("insert into chat(who,text,state,at,files) values(?,?,'done',?,?)", who, text, at, files?.length > 0 ? pack('files', files) : null)); }
	/** 以 PMO 的名义回话。what 是 PMO 写的文字，或者程序的一句话。 */
	reply(what, answers = []) { this.tx(() => { const text = render(what, this.language); this.#run("insert into chat(who,text,state,at) values('pmo',?,'done',?)", text, this.now()); this.#notice('reply', text, null, answers.map((row) => row.ref ?? row.id)); }); }
	/** 对话里最后一句的编号。 */
	get last() { return this.count('select coalesce(max(id),0) n from chat'); }
	/** 排着队的，按给 PMO 的先后。 */
	queue() { return this.all("select * from chat where state='new' order by now desc, id"); }
	/** 还没答完的：正在处理的在前，排着队的在后。 */
	unheard() { return this.all("select * from chat where state in ('new','taken') order by state desc, now desc, id"); }
	/** 交给 PMO。对话里从这时候起才看得到它。 */
	hand(rows) { if (rows.length > 0) this.tx(() => { for (const { id } of rows) this.#run("update chat set state='taken', taken=? where id=? and state='new'", this.now(), id); }); return rows; }
	/** 答过了。 */
	heard(rows) { for (const { id } of rows) this.#run("update chat set state='done' where id=? and state='taken'", id); }
	/** 会话没做完，放回去，排在最前面。 */
	unhand(rows) { for (const { id } of rows) this.#run("update chat set state='new', taken=null, now=1 where id=? and state='taken'", id); }
	/** 这句话是点头：接着就照提案做，排在最前面。 */
	proceed(id, offer) { this.#run("update chat set state='new', taken=null, now=1, offer=? where id=?", offer, id); }
	/** 人类挑了排着队的一句，要它马上送出去。@returns {boolean} 已经轮到了、撤回了，就是 false */
	sendNow(id) { return this.tx(() => this.#run("update chat set now=1 where id=? and state='new'", id).changes > 0); }
	/** 人类撤回还没轮到的一句。点了头的收不回来：提案已经生效了。 */
	withdraw(id) { return this.tx(() => this.#run("update chat set state='withdrawn' where id=? and state='new' and offer is null", id).changes > 0); }
	/** 双方说的话，加上提案、提问和程序的提醒。后几样不在 chat 里，不合进来的话，PMO 看得到人类的回答，看不到自己问过什么。 */
	#lines(time, turn, where, limit) {
		return this.all(`select * from (select id, who, text, at, files, null kind, null state, state='taken' and offer is null fresh, ${time} place, ${turn} turn, 0 seq from chat where ${where}
			union all select id, 'pmo', text, at, null, 'proposal', state, 0, at, 0, 1 from proposals
			union all select id, 'program', text, at, null, kind, null, 0, at, 0, 2 from notices where kind not in ('reply', 'delivered', 'proposal', 'agreed', 'team')) order by place desc, turn desc, seq, id desc limit ?`, limit).reverse();
	}
	/** 给模型看的整个对话。还在排队的看不到，轮到了才出现，排在当时的位置；at 仍然是说的时间。fresh：正等着回答。 */
	conversation(limit = -1) { return this.#lines('coalesce(taken, at)', 'taken is not null', "state in ('taken','done')", limit); }       // 上一句刚答完就轮到下一句，可能在同一毫秒里
	/** 人类眼前的对话：说了就在，不管轮到没有。 */
	screen(limit) { return this.#lines('at', '0', "state<>'withdrawn'", limit); }

	// ---------------------------------------------------------------- 事件、租约、目标
	/** 上次异常退出：处理到一半的事件和人类的话放回去，审到一半的重新投递。 */
	recover() {
		this.tx(() => {
			this.unhand(this.unheard());
			this.#run("update events set state='new' where state='taken'");
			this.#run("update issues set reviewer=null where status='in_review' and reviewer is not null");
			this.#run("update runs set outcome='aborted' where outcome='running'");
		});
	}
	wakeBlocked(id) { this.tx(() => this.#emit('blocked', id)); }
	outsideCommit(log) { this.tx(() => { this.#emit('closed', 0); this.set('outside', log); }); }
	hasEvents(type) { return this.count("select count(*) n from events where type=? and state='new'", type) > 0; }
	take(type) { return this.tx(() => { const rows = this.all("select * from events where type=? and state='new' order by id", type); this.#run("update events set state='taken' where type=? and state='new'", type); return rows; }); }
	ack(type) { this.tx(() => this.#run("update events set state='done' where type=? and state='taken'", type)); }
	/** 处理到一半被打断，或上次异常退出：放回去重做。 */
	untake(type) { this.tx(() => this.#run("update events set state='new' where type=? and state='taken'", type)); }

	sweep() {
		return this.tx(() => {
			const rows = this.all(`select id from issues where status in ${BUSY} and lease<?`, this.now()).map((row) => row.id);
			for (const id of rows) { this.#update(id, { status: 'open', owner: null }); this.say(id, 'system', msg('owner_lost')); }
			return rows;
		});
	}
	goalOf(issue) { return this.one('select g.* from goals g join wbs w on w.goal=g.id where w.id=?', issue.leaf); }
	openGoals() { return this.all("select * from goals where state='open' order by id"); }
	/** 下面的任务全部关闭，集成测试通过，审查没有缺口，目标才闭环。由程序判定，不是 PMO 说了算。 */
	closeGoals() {
		return this.tx(() => {
			const ready = this.openGoals().filter((goal) => this.count("select count(*) n from wbs where goal=? and state='done'", goal.id) > 0
				&& this.count("select count(*) n from wbs where goal=? and state in ('planned','published')", goal.id) === 0);
			for (const goal of ready) this.#run("update goals set state='closed' where id=?", goal.id);
			return ready;
		});
	}
}
