/**
 * 任务中心：协同规则全部在这里，由程序强制执行，不依赖提示词。
 * 10 个接口：set_commands / save_wbs / pause / resume / resolve（PMO），my_work / claim / submit / block（Agent），verdict（QA）。
 * 7 个任务状态：open claimed in_review changes_requested merging blocked closed。3 个事件：submitted blocked closed。
 * 这里只有同步的数据库操作，没有模型调用，没有 git。每个写操作是一个事务，断电后要么全有要么全无。
 */
import { DatabaseSync } from 'node:sqlite';
import { inScope } from './repo.js';

/** 接口拒绝。调用方必须处理，不能忽略。 */
export class Refused extends Error {}
const refuse = (message) => { throw new Refused(message); };

const SCHEMA = `
create table if not exists goals(id text primary key, text text not null, state text not null default 'open', extra integer not null default 0);
create table if not exists wbs(id text primary key, goal text not null, title text not null, detail text not null, accept text not null, checks text not null,
	kind text not null, deps text not null, prio integer not null, setup integer not null, scope text not null, state text not null default 'planned', seq integer not null);
create table if not exists issues(id integer primary key autoincrement, leaf text not null, title text not null, detail text not null, accept text not null, checks text not null,
	kind text not null, scope text not null, status text not null default 'open', result text, owner text, lease integer, round integer not null default 0,
	mode text, head text, reviewer text, review_at integer, tries integer not null default 0, fresh integer not null default 0, reopened integer not null default 0,
	declared text not null default '[]', epoch integer not null default 0, tier integer not null default 0, stall integer not null default 0,
	best text, best_score text, base_score text, created_at integer not null, updated_at integer not null, closed_at integer);
create index if not exists issues_status on issues(status);
create table if not exists comments(id integer primary key, issue integer not null, who text not null, member text, body text not null, round integer not null, at integer not null);
create index if not exists comments_issue on comments(issue);
create table if not exists events(id integer primary key, type text not null, issue integer not null, state text not null default 'new');
create table if not exists agents(name text primary key, seen integer not null);
create table if not exists proposals(id integer primary key, text text not null, goals text not null, state text not null default 'pending', used integer not null default 0, at integer not null);
create table if not exists attempts(id integer primary key, issue integer not null, epoch integer not null, n integer not null, tier integer not null, model text, approach text,
	verdict text not null, before text, after text, sha text, note text, at integer not null);
create table if not exists runs(id integer primary key, issue integer, epoch integer not null default 0, role text not null, member text not null, model text, kind text not null, steps integer not null,
	input integer not null, output integer not null, cached integer not null default 0, ms integer not null, outcome text not null, at integer not null);
create table if not exists notices(id integer primary key, kind text not null, text text not null, issue integer, sent integer not null default 0, at integer not null);
create table if not exists chat(id integer primary key, who text not null, text text not null, state text not null, at integer not null);
create table if not exists kv(k text primary key, v text not null);`;

const JSON_COLUMNS = new Set(['checks', 'deps', 'scope', 'declared', 'best_score', 'base_score', 'before', 'after', 'goals']);
const BUSY = "('claimed','changes_requested')";
const LEAF_EDITABLE = new Set(['title', 'detail', 'accept', 'checks', 'kind', 'deps', 'prio', 'scope', 'goal', 'setup']);
const ISSUE_EDITABLE = new Set(['title', 'detail', 'accept', 'checks', 'scope']);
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
	if (!Array.isArray(value) || value.some((item) => textOf(item) === '')) refuse(`${what}必须是文字列表`);
	return value.map(textOf);
};

export class Hub {
	#db;
	#cache = new Map();
	#depth = 0;

	constructor(file, config, now = Date.now) {
		this.config = config;
		this.now = now;
		this.#db = new DatabaseSync(file, { timeout: 30_000 });
		this.#db.exec('pragma journal_mode=wal; pragma synchronous=full;');
		this.#db.exec(SCHEMA);
		if (!this.#db.prepare('pragma table_info(runs)').all().some((row) => row.name === 'cached')) this.#db.exec('alter table runs add column cached integer not null default 0');
		this.onChange = () => {};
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
	need(id) { return this.issue(id) ?? refuse(`没有任务 #${id}`); }
	leaf(id) { return this.one('select * from wbs where id=?', id); }
	issueOf(leaf) { return this.one('select * from issues where leaf=? order by id desc limit 1', leaf); }
	talk(id) { return this.all('select who,member,body,round,at from comments where issue=? order by id', id); }
	attempts(id, epoch) { return this.all('select * from attempts where issue=? and epoch=? order by id', id, epoch); }
	get paused() { return this.get('paused'); }
	get commands() { return this.get('commands'); }

	#update(id, fields) {
		const keys = Object.keys(fields);
		this.#run(`update issues set ${keys.map((key) => `${key}=?`).join(',')},updated_at=? where id=?`, ...keys.map((key) => pack(key, fields[key])), this.now(), id);
	}
	/** who 是角色或工程师的名字；member 记下具体是谁说的，给界面用。 */
	say(id, who, body, member = null) { this.#run('insert into comments(issue,who,member,body,round,at) values(?,?,?,?,?,?)', id, who, member, body, this.issue(id)?.round ?? 0, this.now()); }
	#emit(type, id) { this.#run('insert into events(type,issue) values(?,?)', type, id); }
	/** 需要让人类看到的话。由外层转发到对话里。 */
	notice(kind, text, issue = null) { this.#run('insert into notices(kind,text,issue,at) values(?,?,?,?)', kind, text, issue, this.now()); this.onChange(); }
	takeNotices() {
		if (this.count('select count(*) n from notices where sent=0') === 0) return [];            // 没有就不开事务，否则“变化→取消息→变化”会空转
		return this.tx(() => { const rows = this.all('select * from notices where sent=0 order by id'); this.#run('update notices set sent=1 where sent=0'); return rows; });
	}

	// ---------------------------------------------------------------- PMO：项目命令
	/** 只登记。试跑由 verifyCommands 完成，结果用 commandsVerified 写回。 */
	setCommands({ build, test, integration }) {
		const commands = { build: textOf(build), test: textOf(test), integration: textOf(integration) };
		if (!commands.build || !commands.test || !commands.integration) refuse('构建、测试、集成测试三条缺一不可，没有的步骤写“无”');
		this.tx(() => { this.set('commands', commands); this.set('commands_ok', null); });
	}
	commandsVerified(ok, detail = '') { this.tx(() => { this.set('commands_ok', ok); this.set('commands_detail', detail); }); this.publish(); }

	// ---------------------------------------------------------------- PMO：提案和确认
	/** 目标只能由人类拍板：PMO 先提案，人类确认的是提案里的原文。 */
	propose(text, goals = []) {
		if (!textOf(text)) refuse('提案内容不能为空');
		const rows = goals.map((goal) => ({ id: textOf(goal.id), text: textOf(goal.text) }));
		if (rows.some((goal) => !goal.id || !goal.text)) refuse('每个目标都要有编号和内容');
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
			if (row?.state !== 'pending') refuse(row ? `提案 #${id} 已失效` : `没有提案 #${id}`);
			this.#run("update proposals set state='confirmed' where id=?", id);
			return row;
		});
	}
	#confirmed(id) { const row = id == null ? undefined : this.one('select * from proposals where id=?', id); return row?.state === 'confirmed' ? row : null; }

	// ---------------------------------------------------------------- PMO：WBS
	/**
	 * goals: [{id,text}]，leaves: [{id,goal,title,detail,accept,checks,kind,deps,prio,setup,scope}]，change: {id: 字段}，drop: [id]。
	 * confirm：人类确认过的提案编号，只能用一次。没有它就是 PMO 自己补充任务，计入该目标的补充轮次。
	 */
	saveWbs({ goals = [], leaves = [], change = {}, drop = [], confirm = null } = {}) {
		if (!this.commands) refuse('先登记项目命令');
		this.tx(() => {
			const proof = this.#confirmed(confirm);
			if (confirm != null && !proof) refuse(`提案 #${confirm} 没有经过人类确认`);
			const fresh = proof !== null && !proof.used;
			for (const goal of goals) {
				if (!proof?.goals.some((row) => row.id === goal.id && row.text === textOf(goal.text))) refuse(`目标 ${goal.id} 和人类确认过的内容不一致，新增或修改目标必须由人类拍板`);
				this.#run("insert into goals(id,text) values(?,?) on conflict(id) do update set text=excluded.text, state='open', extra=0", goal.id, textOf(goal.text));
			}
			if (fresh) this.#run('update proposals set used=1 where id=?', confirm);
			else this.#countExtra(new Set(leaves.map((leaf) => leaf.goal)));
			for (const leaf of leaves) this.#addLeaf(leaf);
			for (const [id, fields] of Object.entries(change)) this.#changeLeaf(id, fields);
			for (const id of drop) { this.#planned(id, '删'); this.#run('delete from wbs where id=?', id); }
			this.#checkWbs();
		});
		return this.publish();
	}

	#countExtra(goals) {
		for (const id of goals) {
			const goal = this.one('select * from goals where id=?', id);
			if (!goal) continue;
			if (goal.extra >= this.config.max_extra) refuse(`目标 ${id} 已补充 ${goal.extra} 轮，到达上限，需要人类决定`);
			const extra = goal.extra + 1;
			this.#run('update goals set extra=? where id=?', extra, id);
			if (extra % this.config.remind_extra === 0) {
				this.#run('insert into notices(kind,text,at) values(?,?,?)', 'goal.broad',
					`目标 ${id}「${goal.text}」已经补充了 ${extra} 轮任务，说明这个目标可能过于宽泛。建议把它拆细，或写清楚做到什么程度算完成。任务照常推进，补充到 ${this.config.max_extra} 轮会停止。`, this.now());
			}
		}
	}

	#addLeaf(input) {
		const leaf = { id: textOf(input.id), goal: textOf(input.goal), title: textOf(input.title), detail: textOf(input.detail), accept: textOf(input.accept),
			checks: listOf(input.checks, '检查命令'), kind: input.kind ?? 'code', deps: listOf(input.deps, '依赖'), prio: input.prio ?? 0, setup: input.setup === true, scope: listOf(input.scope, '改动范围') };
		if (!leaf.id || !leaf.title) refuse('每条任务都要有编号和标题');
		if (this.leaf(leaf.id)) refuse(`任务编号 ${leaf.id} 已存在`);
		this.#validLeaf(leaf);
		const seq = this.count('select coalesce(max(seq),0)+1 n from wbs'), keys = Object.keys(leaf);
		this.#run(`insert into wbs(${keys.join(',')},seq) values(${keys.map(() => '?').join(',')},?)`, ...keys.map((key) => pack(key, leaf[key])), seq);
	}
	#validLeaf(leaf) {
		const goal = this.one('select * from goals where id=?', leaf.goal);
		if (!goal) refuse(`「${leaf.title}」没有挂在任何目标下`);
		if (goal.state !== 'open') refuse(`目标 ${leaf.goal} 已闭环，不能再加任务`);
		if (!leaf.accept) refuse(`「${leaf.title}」没有验收标准`);
		if (leaf.kind !== 'code' && leaf.kind !== 'reply') refuse(`「${leaf.title}」的产物只能是 code 或 reply`);
		if (!Number.isInteger(leaf.prio)) refuse(`「${leaf.title}」的优先级必须是整数`);
	}
	#planned(id, verb) {
		const leaf = this.leaf(id) ?? refuse(`WBS 里没有 ${id}`);
		if (leaf.state !== 'planned') refuse(`${id} 已发布，不能直接${verb}`);
		return leaf;
	}
	#changeLeaf(id, fields) {
		const leaf = this.#planned(id, '改');
		for (const key of Object.keys(fields)) if (!LEAF_EDITABLE.has(key)) refuse(`任务没有可改的字段 ${key}`);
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
			if (path.includes(id)) refuse(`依赖成环：${[...path.slice(path.indexOf(id)), id].join(' → ')}`);
			if (done.has(id)) return;
			const row = rows.get(id), alive = (row.state === 'planned' || row.state === 'published') && !leaving.has(id);
			for (const dep of row.deps) {
				if (!rows.has(dep)) refuse(`${id} 依赖的 ${dep} 不存在`);
				if (alive && (leaving.has(dep) || rows.get(dep).state === 'void')) refuse(`${id} 依赖的 ${dep} 已终止，请先改 ${id} 的依赖或一并终止`);
				walk(dep, [...path, id]);
			}
			done.add(id);
		};
		for (const id of rows.keys()) walk(id, []);
		if (this.get('commands_ok') !== false) return;
		const setups = [...rows.values()].filter((row) => row.setup && (row.state === 'planned' || row.state === 'published') && !leaving.has(row.id));
		if (setups.length === 0) refuse('项目命令还跑不通，WBS 里必须有一条标记为 setup 的任务负责跑通它');
		// 跑通之前普通编程任务不会发布，setup 排在它们后面就成了互相等
		const waits = (id) => { for (const dep of rows.get(id).deps) { const row = rows.get(dep), found = waits(dep) ?? (row.state === 'planned' && row.kind === 'code' && !row.setup ? row : null); if (found) return found; } return null; };
		for (const row of setups) {
			const first = waits(row.id);
			if (first) refuse(`项目命令跑通之前只发布 setup 任务，而「${row.title}」要等「${first.title}」，「${first.title}」没有标记 setup，两边会互相等。把「${row.title}」排到最前面，或者把它前面的任务都标成 setup`);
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
			if (!byHuman && !this.#confirmed(confirm)) refuse('没有人类的确认记录，不能暂停');
			this.set('paused', byHuman ? '人类叫停' : '目标调整');
			this.#run("update issues set reviewer=null,tries=max(tries-1,0) where status='in_review' and reviewer is not null");       // 审查作废重来，不计次数
		});
	}

	/** 人类叫停的只有人类能恢复。目标调整的，必须对每条未关闭的任务给出处置，漏一条就拒绝。 */
	resume({ changes = null, byHuman = false } = {}) {
		this.tx(() => {
			const why = this.paused;
			if (!why) refuse('系统没有暂停');
			if (why === '人类叫停' && !byHuman) refuse('是人类叫停的，只能由人类恢复');
			if (why === '目标调整' && !changes) refuse('目标有调整，必须给出每条未关闭任务的处置');
			if (changes) {
				const plan = new Map(changes.map((row) => [Number(row.issue), row]));
				const missing = this.all("select id from issues where status!='closed'").map((row) => row.id).filter((id) => !plan.has(id));
				if (missing.length > 0) refuse(`还有没处置的任务：${missing.map((id) => `#${id}`).join('、')}`);
				const live = [...plan].filter(([id]) => this.need(id).status !== 'closed');
				this.#checkWbs(new Set(live.filter(([, row]) => row.action === 'void').map(([id]) => this.issue(id).leaf)));
				for (const [id, row] of live) {
					if (row.action === 'keep') continue;
					if (!textOf(row.note)) refuse(`任务 #${id} 的处置必须写说明`);
					if (row.action === 'void') { this.say(id, 'PMO', `目标调整，任务终止：${row.note}`); this.#close(id, 'void'); }
					else if (row.action === 'rewrite') { this.#rewrite(id, row.set ?? {}); this.say(id, 'PMO', `要求已按新目标修改：${row.note}`); this.#sendBack(id); }
					else refuse(`任务 #${id} 的处置只能是 keep、rewrite 或 void`);
				}
			}
			this.set('paused', null);
		});
		return this.publish();
	}

	#rewrite(id, fields) {
		for (const key of Object.keys(fields)) if (!ISSUE_EDITABLE.has(key)) refuse(`任务没有可改的字段 ${key}`);
		const next = { ...fields };
		for (const key of ['checks', 'scope']) if (key in next) next[key] = listOf(next[key], key);
		if ('accept' in next && !textOf(next.accept)) refuse('验收标准不能为空');
		if (Object.keys(next).length > 0) this.#update(id, next);
	}
	/** 要求变了，之前量出来的最佳成果和尝试次数都不再作数。待审、待合并的退回开发。 */
	#sendBack(id) {
		const issue = this.issue(id), waiting = issue.status === 'in_review' || issue.status === 'merging' || issue.status === 'blocked';
		this.#update(id, { epoch: issue.epoch + 1, stall: 0, tier: 0, best: null, best_score: null, base_score: null, declared: [], round: 0, tries: 0, reviewer: null,
			...(waiting ? { status: 'open', owner: null } : {}) });
	}

	/** 处理一条卡住的任务，不需要暂停全局。 */
	resolve(id, { action, note, set = {}, restart = true, confirm = null }) {
		this.tx(() => {
			const issue = this.need(id);
			if (issue.status !== 'blocked') refuse(`只处理卡住的任务，#${id} 当前是 ${issue.status}`);
			if (!textOf(note)) refuse('必须写处理说明');
			if (action === 'void') { this.#checkWbs(new Set([issue.leaf])); this.say(id, 'PMO', note); this.#close(id, 'void'); return; }
			if (action !== 'reopen') refuse('处理方式只能是 reopen 或 void');
			if (issue.reopened >= this.config.max_reopen && !this.#confirmed(confirm)) refuse(`#${id} 已经重开 ${issue.reopened} 次，继续重开需要人类确认`);
			this.#rewrite(id, set);
			this.say(id, 'PMO', note);
			this.#sendBack(id);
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
		if (issue.result === 'void') refuse('任务已终止');
		if (issue.owner !== agent) refuse('负责人已变更');
		if (issue.status !== 'claimed' && issue.status !== 'changes_requested') refuse(`当前状态 ${issue.status} 不能提交`);
		return issue;
	}

	/** 产物三选一：code 提交号、reply 答复、solved 已解决它的提交号。产物是否真实由执行器先用 git 核对，proof 说明核对结果。 */
	submit(agent, id, { mode, head, note, epoch }) {
		this.tx(() => {
			const issue = this.#mine(agent, id);
			if (epoch !== undefined && epoch !== issue.epoch) refuse('任务要求已改写，这次产物不再适用');
			if (!textOf(note)) refuse('留言必填');
			if (issue.kind === 'reply') {
				if (mode !== 'reply' || !textOf(head)) refuse('答复不能为空');
				this.say(id, agent, head);
				head = `reply-${this.count('select count(*) n from comments where issue=?', id)}`;
			} else if ((mode !== 'code' && mode !== 'solved') || !/^[0-9a-f]{40,64}$/.test(head ?? '')) refuse('没有产物：代码没有改动，也没有说明已被哪个提交解决');
			this.#update(id, { status: 'in_review', mode, head, reviewer: null, tries: 0 });
			if (mode !== 'reply' || textOf(note) !== '已答复') this.say(id, agent, note);
			this.#emit('submitted', id);
		});
	}
	block(agent, id, why) {
		this.tx(() => {
			this.#mine(agent, id);
			if (!textOf(why)) refuse('必须说明原因');
			this.say(id, agent, `放弃：${why}`);
			this.#stuck(id);
		});
	}
	#stuck(id) { this.#update(id, { status: 'blocked', reviewer: null }); this.#emit('blocked', id); }

	// ---------------------------------------------------------------- 执行闭环的记录
	/** 改动范围、删测试的例外必须先声明并写明理由，QA 会看到。 */
	declare(agent, id, { what, target = '', reason }) {
		this.tx(() => {
			const issue = this.#mine(agent, id);
			if (what !== 'path' && what !== 'tests') refuse('只能声明 path（范围外的文件）或 tests（要删的测试）');
			if (what === 'path' && !textOf(target)) refuse('要写明哪个文件或目录');
			if (!textOf(reason)) refuse('必须写理由');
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
				row.issue, row.epoch, n, row.tier, row.model ?? null, row.approach ?? null, row.verdict, pack('before', row.before), pack('after', row.after), row.sha ?? null, row.note ?? null, this.now());
			return n;
		});
	}
	recordRun(row) {
		this.tx(() => this.#run('insert into runs(issue,epoch,role,member,model,kind,steps,input,output,cached,ms,outcome,at) values(?,?,?,?,?,?,?,?,?,?,?,?,?)',
			row.issue ?? null, row.issue ? this.issue(row.issue)?.epoch ?? 0 : 0, row.role, row.member, row.model ?? null, row.kind, row.steps ?? 0, row.input ?? 0, row.output ?? 0, row.cached ?? 0, row.ms ?? 0, row.outcome, this.now()));
	}
	/** 工程师在这条任务（当前要求）上累计处理了多少 token。input 含缓存命中，cached 是其中命中的部分。 */
	spent(id, epoch) { return this.count("select coalesce(sum(input+output),0) n from runs where issue=? and epoch=? and role='agent'", id, epoch); }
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
			this.#run("update issues set reviewer=null where status='in_review' and reviewer is not null and review_at<=?", this.now() - this.config.review_minutes * 60_000);
			for (const issue of this.all("select * from issues where status='in_review' and reviewer is null order by id")) {
				if (issue.tries >= this.config.max_tries) { this.say(issue.id, '系统', `审查连续 ${this.config.max_tries} 次没有结论`); this.#stuck(issue.id); continue; }
				this.#update(issue.id, { reviewer: qa, review_at: this.now(), tries: issue.tries + 1 });
				return this.issue(issue.id);
			}
			return null;
		});
	}
	/** 模型服务故障，不算没有结论。 */
	undispatch(qa, id) { this.tx(() => this.#run("update issues set reviewer=null,tries=max(tries-1,0) where id=? and reviewer=? and status='in_review'", id, qa)); }

	/** 会话结束了却没给结论：放回去重投，次数照算，满 max_tries 转 blocked。 */
	noVerdict(qa, id) { this.tx(() => this.#run("update issues set reviewer=null where id=? and reviewer=? and status='in_review'", id, qa)); }

	/** checks：能复现问题的命令，执行器已确认它现在是失败的。加进这条任务的检查，下一轮由程序判定改没改好。 */
	verdict(qa, id, { head, pass, problems = '', checks = [] }) {
		this.tx(() => {
			const issue = this.need(id);
			if (this.paused) refuse('系统已暂停');
			if (issue.status !== 'in_review' || issue.reviewer !== qa || issue.head !== head) refuse('结论已过期');
			if (!pass && !textOf(problems)) refuse('打回必须附问题');
			this.#update(id, { reviewer: null, tries: 0 });
			if (!pass) {
				if (checks.length > 0) this.#update(id, { checks: [...new Set([...issue.checks, ...checks])] });
				this.sendBack(id, problems, true, qa);
			} else if (issue.mode === 'code') this.#update(id, { status: 'merging' });
			else this.#close(id, 'done');
		});
	}
	/** 打回。merge 阶段的冲突和 CI 失败不计入上限，因为不是没做对。 */
	sendBack(id, why, count, qa = null) {
		this.tx(() => {
			const issue = this.issue(id), round = issue.round + (count ? 1 : 0);
			this.#update(id, { round, best: null, best_score: null, base_score: null, stall: 0 });
			this.say(id, count ? 'QA' : '系统', why, qa);
			if (round >= this.config.max_round) this.#stuck(id);
			else this.#update(id, { status: 'changes_requested', lease: this.now() + this.config.lease_minutes * 60_000 });
		});
	}
	merged(id) { this.tx(() => this.#close(id, 'done')); }
	#close(id, result) {
		this.#update(id, { status: 'closed', result, reviewer: null, closed_at: this.now() });
		this.#run('update wbs set state=? where id=?', result, this.issue(id).leaf);
		this.#emit('closed', id);
	}

	// ---------------------------------------------------------------- 对话
	hear(text, state = 'new') { return this.tx(() => Number(this.#run('insert into chat(who,text,state,at) values(?,?,?,?)', '人类', text, state, this.now()).lastInsertRowid)); }
	reply(text) { this.tx(() => { this.#run("insert into chat(who,text,state,at) values('PMO',?,'done',?)", text, this.now()); this.#run('insert into notices(kind,text,at) values(?,?,?)', 'reply', text, this.now()); }); }
	unheard() { return this.all("select * from chat where state='new' order by id"); }
	heard(id) { this.tx(() => this.#run("update chat set state='done' where state='new' and id<=?", id)); }
	recentChat(limit = 20) { return this.all('select * from (select * from chat order by id desc limit ?) order by id', limit); }

	// ---------------------------------------------------------------- 事件、租约、目标
	/** 上次异常退出：处理到一半的事件放回去，审到一半的重新投递，都不计次数。 */
	recover() {
		this.tx(() => {
			this.#run("update events set state='new' where state='taken'");
			this.#run("update issues set reviewer=null,tries=max(tries-1,0) where status='in_review' and reviewer is not null");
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
			for (const id of rows) { this.#update(id, { status: 'open', owner: null }); this.say(id, '系统', '负责人失联，任务退回待领取'); }
			return rows;
		});
	}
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
