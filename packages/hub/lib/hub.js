/**
 * 任务中心：几个人一起干活的规则全部在这里，由程序强制执行，不靠自觉。
 * 任务的七个状态：open claimed in_review changes_requested merging blocked closed。三种事件：submitted blocked closed。
 * 这里只有同步的数据库操作，没有模型调用，没有 git。每个写操作是一个事务，断电后要么全有要么全无。
 */
import { Agreements, CANCEL, full, KINDS } from './agreements.js';
import { Chat } from './chat.js';
import { Events } from './events.js';
import { MESSAGES, msg, write } from './messages.js';
import { Runs } from './runs.js';
import { inScope } from './scope.js';
import { pack, refuse, Refused, Store } from './store.js';
import { listOf, textOf } from './text.js';

export { Refused };

const WORDS = ['title', 'detail', 'accept', 'checks', 'scope'], LEAF_FIELDS = Object.freeze([...WORDS, 'who', 'kind', 'deps', 'prio', 'goal', 'setup']), ISSUE_FIELDS = Object.freeze([...WORDS, 'who']);
/** 干活的人自己要记住的几样：最佳成果、它和起步时的成绩、用到哪一档模型、要不要从头来。 */
const TRACKED = new Set(['best', 'best_score', 'base_score', 'tier', 'fresh']);
const BUSY = "('claimed','changes_requested')";
/** 要求真的变了没有。只调了先后、依赖的不算；照原样又写了一遍的也不算。 */
const differs = (old, now) => WORDS.some((key) => pack(key, old[key]) !== pack(key, now[key]));

export class Hub {
	static KINDS = Object.freeze([...KINDS]); static CANCEL = CANCEL; static LEAF_FIELDS = LEAF_FIELDS; static ISSUE_FIELDS = ISSUE_FIELDS; static MESSAGES = MESSAGES;
	#store; #write; #quota; #lease;

	constructor(file, { quota = 3, lease = 5 * 60_000, exclusive = false, render = write, language = () => 'en', quiet = [], now = Date.now, changed = () => {} } = {}) {
		this.#store = new Store(file, { exclusive, now, changed }); this.#write = render; this.#quota = quota; this.#lease = lease;
		this.chat = new Chat(this.#store, { write: render, language, quiet }); this.agreements = new Agreements(this.#store, this); this.runs = new Runs(this.#store); this.events = new Events(this.#store);
	}
	close() { this.#store.close(); }

	// ---------------------------------------------------------------- 基础
	tx(work) { return this.#store.tx(work); }
	get(key) { return this.#store.get(key); }
	set(key, value) { this.#store.tx(() => this.#store.set(key, value)); }
	since(key) { return this.#store.since(key); }
	list(kind, where) { const rows = this.#store.list(kind, where); return kind === 'agreements' ? rows.map(full) : rows; }
	count(kind, where) { return this.#store.tally(kind, where); }
	issue(id) { return this.#store.one('select * from issues where id=?', id); }
	need(id) { return this.issue(id) ?? refuse(`There is no task #${id}`); }
	leaf(id) { return this.#store.one('select * from wbs where id=?', id); }
	/** 计划里的一条任务，发布出来的那一条。 */
	issueOf(leaf) { return this.#store.one('select * from issues where leaf=? order by id desc limit 1', leaf); }
	/**
	 * 一条任务从发布到现在，走过的每一步和说过的每句话，旧的在前。step 是这一步做了什么；只是留言的，step 是 null；没有留话的，body 是空的。
	 * 程序写的那些（auto），用指定的语言写出来；不指定就是给模型看的英文。
	 */
	history(id, language = 'en') { return this.#store.list('comments', { issue: id }).map(({ say, ...row }) => ({ ...row, auto: Boolean(say), body: say ? this.#write(say, language) : row.body })); }
	/** 只要留言。 */
	talk(id, language) { return this.history(id, language).filter((row) => row.body !== ''); }
	/** 留一句话。role：agent、qa、pmo、system（程序）、handoff（交接笔记）。member 是具体的人。what 是人和模型写的文字，或者程序的一句话（名字和参数）。 */
	say(id, role, what, member = null) { this.#store.tx(() => this.#log(id, null, role, member, what)); }
	/** 任务往前走一步，都从这里记下来。what 可以没有。 */
	#log(id, step, role, member, what = '') {
		this.#store.run('insert into comments(issue,step,role,member,body,say,round,at) values(?,?,?,?,?,?,?,?)', id, step, role, member, this.#write(what, 'en'), typeof what === 'string' ? null : JSON.stringify(what), this.issue(id)?.round ?? 0, this.#store.now());
	}
	/** 为什么停着：human 人类叫停了，goal 目标正在修订。两件事各记各的，可以同时有；人类叫停的优先，只有人类能解除。 */
	get paused() { return this.get('halted') ? 'human' : this.get('revising') ? 'goal' : null; }
	get commands() { return this.get('commands'); }

	#update(id, fields) {
		const keys = Object.keys(fields);
		this.#store.run(`update issues set ${keys.map((key) => `${key}=?`).join(',')},updated_at=? where id=?`, ...keys.map((key) => pack(key, fields[key])), this.#store.now(), id);
	}

	// ---------------------------------------------------------------- PMO：项目命令
	/** 只登记。跑不跑得通由你去试，结果用 commandsVerified 写回。登记了命令，要先跑得通，编程任务才会发布。 */
	setCommands({ build, test, integration }) {
		const commands = { build: textOf(build), test: textOf(test), integration: textOf(integration) };
		if (!commands.build || !commands.test || !commands.integration) refuse('Give all three commands: build, test and integration. Write “none” for a step the project does not have');
		this.tx(() => { this.set('commands', commands); this.set('commands_ok', null); });
	}
	commandsVerified(ok, detail = '') { this.tx(() => { this.set('commands_ok', ok); this.set('commands_detail', detail); }); this.publish(); }

	// ---------------------------------------------------------------- PMO：提案和确认
	/** 目标只能由人类拍板：PMO 先提案，人类确认的是提案里的原文。新的提案顶掉还没回答的旧提案。@returns 编号 */
	propose(text, goals = []) {
		if (!textOf(text)) refuse('The proposal is empty');
		const rows = goals.map((goal) => ({ id: textOf(goal.id), text: textOf(goal.text) }));
		if (rows.some((goal) => !goal.id || !goal.text)) refuse('Every goal needs an id and a text');
		return this.tx(() => {
			this.#store.run("update proposals set state='superseded',settled=? where state='pending'", this.#store.now());
			return Number(this.#store.run('insert into proposals(text,goals,at) values(?,?,?)', textOf(text), JSON.stringify(rows), this.#store.now()).lastInsertRowid);
		});
	}
	pendingProposal() { return this.#store.one("select * from proposals where state='pending' order by id desc limit 1"); }
	/** 人类拒绝的是仍在等答复的那一份，不是它之后的提案。 */
	dismiss(id) {
		this.tx(() => {
			if (!this.#store.run("update proposals set state='superseded',settled=? where id=? and state='pending'", this.#store.now(), id).changes) refuse(`Proposal #${id} is no longer waiting for an answer`);
		});
	}
	/** 已批准、但还没写进计划的新目标或修改。不能用旧计划的验收代替它。 */
	unappliedProposal() {
		return this.list('proposals', { state: 'confirmed', used: 0 }).findLast(proof => !this.#newer(proof) && this.#missingGoals(proof).length > 0);
	}
	/** 只在人类明确同意时调用，别交给模型。 */
	confirm(id) {
		return this.tx(() => {
			const row = this.#store.one('select * from proposals where id=?', id);
			if (row?.state !== 'pending') refuse(row ? `Proposal #${id} is no longer waiting for an answer` : `There is no proposal #${id}`);
			this.#store.run("update proposals set state='confirmed',settled=? where id=?", this.#store.now(), id);
			return row;
		});
	}
	#confirmed(id) { const row = id == null ? undefined : this.#store.one('select * from proposals where id=?', id); return row?.state === 'confirmed' ? row : null; }
	/** 只有最新的待答提案能确认，所以按编号比先后，同一毫秒也分得清。别的目标互不影响。 */
	#newer(proof) {
		return this.#store.one(`select p.id from proposals p, json_each(p.goals) g where p.id>? and p.state='confirmed'
			and json_extract(g.value,'$.id') in (select value from json_each(?)) order by p.id desc limit 1`, proof.id, JSON.stringify(proof.goals.map((goal) => goal.id)));
	}
	#requireFresh(proof) {
		if (proof.used) refuse(`Proposal #${proof.id} has already been used. To add tasks, omit goals and confirm`);
		const newer = this.#newer(proof);
		if (newer) refuse(`The human has since confirmed proposal #${newer.id} for the same goal. If paused for #${proof.id}, resume with keep for every open task first`);
	}
	#missingGoals(proof) { return proof.goals.filter(({ id, text }) => !this.#store.one('select id from goals where id=? and text=?', id, text)); }
	/** 新目标和原文不变的重新确认都不用停。 */
	#changedGoals(proof) { return proof.goals.filter(({ id, text }) => this.#store.one('select id from goals where id=? and text<>?', id, text)); }

	// ---------------------------------------------------------------- PMO：计划
	/**
	 * goals：目标编号，内容取人类确认过的原文。leaves：新任务。change：{ 编号: { 字段: 值 } }。drop：从计划里删掉的。
	 * confirm：人类确认过的提案编号，只能用一次。没有它就是 PMO 自己补充任务，计入该目标补充过几次。@returns 发布出来的任务编号
	 */
	saveWbs({ goals = [], leaves = [], change = {}, drop = [], confirm = null } = {}) {
		this.tx(() => {
			const proof = this.#confirmed(confirm);
			if (confirm != null && !proof) refuse(`Proposal #${confirm} has not been confirmed by the human`);
			const fresh = proof !== null && !proof.used;
			if (!Array.isArray(goals)) refuse('goals must be a list of goal ids');
			const agreed = goals.map((id) => proof?.goals.find((row) => row.id === id) ?? refuse(`Goal ${id} is not what the human confirmed. Only the human decides on new or changed goals`));
			if (fresh || agreed.length) {
				this.#requireFresh(proof);
				const changed = this.#changedGoals(proof);
				if (changed.length && this.get('revising') !== proof.id) refuse(`Before changing existing goals, pause with confirm: ${proof.id}. Finish any other revision first`);
				const missing = this.#missingGoals(proof).filter((goal) => !goals.includes(goal.id));
				if (missing.length) refuse(`Save all changed goals in proposal #${proof.id} together. Missing: ${missing.map((goal) => goal.id).join(', ')}`);
			}
			for (const goal of agreed) {
				this.#store.run("insert into goals(id,text,at) values(?,?,?) on conflict(id) do update set text=excluded.text, state='open', extra=0, at=excluded.at", goal.id, goal.text, proof.settled ?? proof.at);
			}
			if (fresh) this.#store.run('update proposals set used=1 where id=?', confirm);
			else for (const id of new Set(leaves.map((leaf) => leaf.goal))) this.#store.run('update goals set extra=extra+1 where id=?', textOf(id));
			for (const leaf of leaves) this.#addLeaf(leaf);
			for (const [id, fields] of Object.entries(change)) this.#changeLeaf(id, fields);
			for (const id of drop) { this.#planned(id, 'deleted'); this.#store.run('delete from wbs where id=?', id); }
			this.#checkWbs();
		});
		return this.publish();
	}

	#addLeaf(input) {
		const leaf = { id: textOf(input.id), goal: textOf(input.goal), title: textOf(input.title), detail: textOf(input.detail), accept: textOf(input.accept),
			checks: listOf(input.checks, 'checks'), kind: input.kind ?? 'code', deps: listOf(input.deps, 'deps'), prio: input.prio ?? 0, setup: input.setup === true, scope: listOf(input.scope, 'scope'), who: textOf(input.who) || null };
		if (!leaf.id || !leaf.title) refuse('Every task needs an id and a title');
		if (this.leaf(leaf.id)) refuse(`There is already a task ${leaf.id}`);
		this.#validLeaf(leaf);
		const seq = this.#store.count('select coalesce(max(seq),0)+1 n from wbs'), keys = Object.keys(leaf);
		this.#store.run(`insert into wbs(${keys.join(',')},seq,at) values(${keys.map(() => '?').join(',')},?,?)`, ...keys.map((key) => pack(key, leaf[key])), seq, this.#store.now());
	}
	#validLeaf(leaf) {
		const goal = this.#store.one('select * from goals where id=?', leaf.goal);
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
		for (const key of Object.keys(fields)) if (!LEAF_FIELDS.includes(key)) refuse(`${key} is not a field of a task that can be changed`);
		const next = { ...leaf, ...fields };
		for (const key of ['checks', 'deps', 'scope']) next[key] = listOf(next[key], key);
		if ('setup' in fields) next.setup = fields.setup === true;
		if ('who' in fields) next.who = textOf(fields.who) || null;
		this.#validLeaf(next);
		for (const key of Object.keys(fields)) this.#store.run(`update wbs set ${key}=? where id=?`, pack(key, next[key]), id);
		if (differs(leaf, next)) this.#store.run('update wbs set at=? where id=?', this.#store.now(), id);
	}

	/** 依赖存在、不成环、没有指向已终止的任务，命令跑不通时有能开始的 setup 任务。leaving：这次将要终止的任务。 */
	#checkWbs(leaving = new Set()) {
		const rows = new Map(this.list('wbs').map((row) => [row.id, row])), done = new Set();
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

	/** 现在在线的人。 */
	#here() { return this.#store.all('select name from agents where seen>=?', this.#store.now() - this.#lease).map((row) => row.name); }
	/** 把计划里能做的发布出来：依赖已完成的，按优先级，补满到“在线的人 × 每人几条”。留给谁的，他手上够了就先不发，免得占着名额，别人没活干。计划、命令、人有变化时会自己跑，平时不用叫。@returns 编号 */
	publish() {
		const ids = [];
		this.tx(() => {
			if (this.paused) return;
			const here = this.#here(), cap = this.#quota * here.length, works = !this.commands || this.get('commands_ok') === true;
			const load = (name) => this.#store.count(`select count(*) n from issues where owner=? and status in ${BUSY} or who=? and status='open'`, name, name);
			let busy = this.count('issues', { status: ['open', 'claimed', 'changes_requested'] });
			for (const leaf of this.#store.all("select * from wbs where state='planned' order by prio desc,seq")) {
				if (busy >= cap) break;
				if (!this.#ready(leaf) || (leaf.kind === 'code' && !works && !leaf.setup) || (here.includes(leaf.who) && load(leaf.who) >= this.#quota)) continue;
				const at = this.#store.now(), id = Number(this.#store.run('insert into issues(leaf,title,detail,accept,checks,kind,scope,who,written_at,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?,?)',
					leaf.id, leaf.title, leaf.detail, leaf.accept, JSON.stringify(leaf.checks), leaf.kind, JSON.stringify(leaf.scope), leaf.who, leaf.at, at, at).lastInsertRowid);
				this.#store.run("update wbs set state='published' where id=?", leaf.id);
				this.#log(id, 'published', 'system', null);
				ids.push(id); busy += 1;
			}
		});
		return ids;
	}

	/** 以后发布的任务，从 n 号起编，已经编到更大的就接着编。以前在别处编过号的，接着往下，同一个号不会指两条任务。 */
	numberFrom(n) {
		if (!Number.isSafeInteger(n) || n < 1) refuse(`Task numbers start from a whole number greater than 0, not ${n}`);
		this.tx(() => {
			if (this.#store.count("select coalesce(max(seq),0) n from sqlite_sequence where name='issues'") >= n - 1) return;
			this.#store.run("delete from sqlite_sequence where name='issues'"); this.#store.run("insert into sqlite_sequence(name,seq) values('issues',?)", n - 1);
		});
	}

	// ---------------------------------------------------------------- PMO：暂停、修订、处理卡住的
	/** 两种来源：人类确认了目标调整；人类直接叫停。讨论、提问都不用停。 */
	pause({ confirm = null, byHuman = false } = {}) {
		this.tx(() => {
			if (byHuman) this.set('halted', true);
			else {
				const proof = this.#confirmed(confirm) ?? refuse('The human has not confirmed a change of goals, so work cannot be paused. Propose the change first');
				if (this.get('revising')) refuse('A revision is already in progress. Finish it before pausing again');
				this.#requireFresh(proof);
				this.set('revising', proof.id);
			}
			this.#store.run("update issues set reviewer=null where status='in_review' and reviewer is not null");       // 审查作废重来
		});
	}
	/**
	 * byHuman：人类说接着做。叫停之前正在修订目标的，解除以后接着修订。
	 * changes：PMO 改完了计划。每条没关闭的任务都要给出处置，漏一条就拒绝。人类叫停着的，计划照样存下，等人类说继续。
	 */
	resume({ changes = null, byHuman = false } = {}) {
		this.tx(() => {
			if (byHuman) { if (!this.get('halted')) refuse('Nothing is paused'); this.set('halted', false); return; }
			const revision = this.get('revising');
			if (!revision) refuse(this.paused ? 'The human stopped the work, so only the human can resume it' : 'Nothing is paused');
			if (!changes) refuse('The goals have changed. Say what happens to every task that is not closed');
			// 旧库只记了 true，没有提案号，仍可处置任务退出。新库只有写完变更，或人类另作决定，才能结束修订。
			const proof = revision === true ? null : this.#confirmed(revision);
			if (proof) {
				const newer = this.#newer(proof);
				if (newer) {
					if (changes.some((row) => row.action !== 'keep')) refuse(`Proposal #${newer.id} supersedes #${proof.id}. Resume with keep for every task, then start a new revision`);
				} else if (!proof.used && this.#missingGoals(proof).length) refuse(`Save the changed goals with confirm: ${proof.id} before resuming`);
			}
			const plan = new Map(changes.map((row) => [Number(row.issue), row]));
			const missing = this.#store.all("select id from issues where status!='closed'").map((row) => row.id).filter((id) => !plan.has(id));
			if (missing.length > 0) refuse(`These tasks have no decision yet: ${missing.map((id) => `#${id}`).join(', ')}`);
			const live = [...plan].filter(([id]) => this.need(id).status !== 'closed');
			this.#checkWbs(new Set(live.filter(([, row]) => row.action === 'void').map(([id]) => this.issue(id).leaf)));
			for (const [id, row] of live) {
				if (row.action === 'keep') continue;
				if (!textOf(row.note)) refuse(`Task #${id}: note is missing`);
				if (row.action === 'void') { this.#log(id, 'void', 'pmo', null, msg('task_void', { note: row.note })); this.#close(id, 'void'); }
				else if (row.action === 'rewrite') { this.#rewrite(id, row.set ?? {}); this.#log(id, 'rewritten', 'pmo', null, msg('task_rewritten', { note: row.note })); this.#restart(id); }
				else refuse(`Task #${id}: action must be keep, rewrite or void`);
			}
			if (proof && !proof.used) this.#store.run('update proposals set used=1 where id=?', proof.id);
			this.set('revising', false);
		});
		return this.publish();
	}
	#rewrite(id, fields) {
		for (const key of Object.keys(fields)) if (!ISSUE_FIELDS.includes(key)) refuse(`${key} is not a field of a task that can be changed`);
		const next = { ...fields };
		for (const key of ['checks', 'scope']) if (key in next) next[key] = listOf(next[key], key);
		if ('accept' in next && !textOf(next.accept)) refuse('accept must not be empty');
		if ('who' in next) next.who = textOf(next.who) || null;
		const issue = this.issue(id); if (Object.keys(next).length > 0) this.#update(id, differs(issue, { ...issue, ...next }) ? { ...next, written_at: this.#store.now() } : next);
	}
	/** 要求变了，之前量出来的最佳成果和尝试次数都不再作数。待审、待合并的退回开发。 */
	#restart(id) {
		const issue = this.issue(id), waiting = issue.status === 'in_review' || issue.status === 'merging' || issue.status === 'blocked';
		this.#update(id, { epoch: issue.epoch + 1, tier: 0, best: null, best_score: null, base_score: null, declared: [], round: 0, reviewer: null, ...(waiting ? { status: 'open', owner: null } : {}) });
	}
	/** 处理一条卡住的任务，不需要停下别的。reopen 重新做，recheck 照现在的要求再审一次，void 不做了。 */
	resolve(id, { action, note, set = {}, restart = true }) {
		this.tx(() => {
			const issue = this.need(id);
			if (issue.status !== 'blocked') refuse(`Only stuck tasks can be resolved, and #${id} is ${issue.status}`);
			if (!textOf(note)) refuse('note is missing');
			if (action === 'void') { this.#checkWbs(new Set([issue.leaf])); this.#log(id, 'void', 'pmo', null, note); this.#close(id, 'void'); return; }
			if (action === 'recheck') {
				if (!issue.unjudged) refuse(`#${id} has no result waiting for review. Use reopen or void`);
				this.#rewrite(id, set);
				this.#log(id, 'recheck', 'pmo', null, note);
				this.#update(id, { status: 'in_review', reviewer: null });
				this.events.emit('submitted', id);
				return;
			}
			if (action !== 'reopen') refuse('action must be reopen, recheck or void');
			this.#rewrite(id, set);
			this.#log(id, 'reopened', 'pmo', null, note);
			this.#restart(id);
			if (restart) this.agreements.settle(id, false);       // 代码都丢开了，那份代码里定的事也不作数
			this.#update(id, { fresh: restart, reopened: issue.reopened + 1 });
		});
	}

	// ---------------------------------------------------------------- 工程师
	/** 报到，顺便续租。刚报到过的不用再写一遍：过了租期的五分之一才写，不然问得越勤，写盘越多。@returns 手上正在做的 */
	myWork(agent) {
		this.tx(() => {
			const now = this.#store.now(), short = this.#lease / 5;
			this.#store.run('insert into agents values(?,?) on conflict(name) do update set seen=excluded.seen where abs(excluded.seen-seen)>=?', agent, now, short);
			this.#store.run(`update issues set lease=? where owner=? and status in ${BUSY} and (lease<=? or lease>?)`, now + this.#lease, agent, now + this.#lease - short, now + this.#lease);
		});
		this.publish();
		return this.#store.all(`select * from issues where owner=? and status in ${BUSY} order by status!='changes_requested', id`, agent);
	}
	/** 不在了：不再给他发布任务。手上的到了租期才收回。 */
	offline(agent) { this.tx(() => this.#store.run('delete from agents where name=?', agent)); }
	/** 领任务。留给自己的先领；留给别人的，他在线就不碰，不在了谁都能领。整个领取是一个写事务，几个程序同时来领也不会领重。能领几条由这里算，多要也没用。@returns 领到的编号 */
	claim(agent, most = Infinity) {
		return this.tx(() => {
			if (this.paused) return [];
			let room = Math.min(most, this.#quota - this.count('issues', { owner: agent, status: ['claimed', 'changes_requested'] }));
			const got = [], here = this.#here();
			for (const row of this.#store.all("select i.id,i.leaf,i.who from issues i join wbs w on w.id=i.leaf where i.status='open' order by coalesce(i.who=?,0) desc,w.prio desc,i.id", agent)) {
				if (room <= 0) break;
				if (!this.#ready(this.leaf(row.leaf)) || (row.who !== agent && here.includes(row.who))) continue;
				this.#update(row.id, { status: 'claimed', owner: agent, lease: this.#store.now() + this.#lease });
				this.#log(row.id, 'claimed', 'agent', agent);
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
	/** 交付。mode 三选一：code 提交号，reply 答复，solved 已经解决了它的提交号。产物是真是假由你先核对。epoch：照哪一版要求做的，要求改过就拒绝。 */
	submit(agent, id, { mode, head, note, epoch }) {
		this.tx(() => {
			const issue = this.#mine(agent, id);
			if (epoch !== undefined && epoch !== issue.epoch) refuse('The requirements have been rewritten, so this result no longer applies');
			if (mode !== 'reply' && (typeof note === 'string' ? !textOf(note) : !note)) refuse('note is missing');
			if (issue.kind === 'reply') {
				if (mode !== 'reply' || !textOf(head)) refuse('The answer is empty');
				this.#log(id, 'submitted', 'agent', agent, head);
				head = `reply-${this.count('comments', { issue: id })}`;
			} else if ((mode !== 'code' && mode !== 'solved') || !/^[0-9a-f]{40,64}$/.test(head ?? '')) refuse('There is no result: no code was changed, and no commit was named that already solves this');
			this.#update(id, { status: 'in_review', mode, head, reviewer: null });
			if (note) this.#log(id, mode === 'reply' ? null : 'submitted', 'agent', agent, note);
			this.events.emit('submitted', id);
		});
	}
	/** 做不下去：不关闭，也不让别人领走，等 PMO 处理。 */
	block(agent, id, why) {
		this.tx(() => {
			this.#mine(agent, id);
			if (typeof why === 'string' ? !textOf(why) : !why) refuse('Say why');
			this.#log(id, 'blocked', 'agent', agent, msg('gave_up', { why }));
			this.#stuck(id);
		});
	}
	/** unjudged：产物还在，只是没审出结论。 */
	#stuck(id) { this.#update(id, { status: 'blocked', reviewer: null, unjudged: this.issue(id).status === 'in_review' }); this.events.emit('blocked', id); }
	/** 要改范围以外的文件（path）、要删测试（tests），必须先声明并写明理由，QA 会看到。 */
	declare(agent, id, { what, target = '', reason }) {
		this.tx(() => {
			const issue = this.#mine(agent, id);
			if (what !== 'path' && what !== 'tests') refuse('what must be path (a file outside the scope) or tests (tests to delete)');
			if (what === 'path' && !textOf(target)) refuse('Say in target which file or folder');
			if (!textOf(reason)) refuse('reason is missing');
			this.#update(id, { declared: [...issue.declared, { what, target: textOf(target), reason: textOf(reason), at: this.#store.now() }] });
		});
	}
	allowed(issue, file) { return issue.scope.length === 0 || inScope(file, issue.scope) || issue.declared.some((row) => row.what === 'path' && inScope(file, [row.target])); }
	allowsLostTests(issue) { return issue.declared.some((row) => row.what === 'tests'); }

	// ---------------------------------------------------------------- 每次尝试的记录
	track(id, fields) { for (const key of Object.keys(fields)) if (!TRACKED.has(key)) throw new TypeError(`${key} cannot be tracked`); this.tx(() => this.#update(id, fields)); }
	/** @returns 这条任务照现在的要求是第几次尝试 */
	recordAttempt(row) {
		return this.tx(() => {
			const n = this.count('attempts', { issue: row.issue, epoch: row.epoch }) + 1;
			this.#store.run('insert into attempts(issue,epoch,n,tier,model,approach,verdict,before,after,sha,note,at) values(?,?,?,?,?,?,?,?,?,?,?,?)',
				row.issue, row.epoch, n, row.tier ?? 0, row.model ?? null, row.approach ?? null, row.verdict, pack('before', row.before), pack('after', row.after), row.sha ?? null, row.note?.length > 0 ? JSON.stringify(row.note) : null, this.#store.now());
			return n;
		});
	}
	/** 这个模型行不行：最近 20 条已有结果的任务里，它独立做成的比例。样本不到 3 条不下结论，返回 null。 */
	ability(model) {
		const rows = this.#store.all(`select i.id, max(a.verdict='solved' and a.model=?) won from attempts a join issues i on i.id=a.issue
			where a.issue in (select issue from attempts where model=?) and (i.status in ('closed','blocked','in_review','merging')) and i.kind='code'
			group by i.id order by i.id desc limit 20`, model, model);
		return rows.length < 3 ? null : rows.filter((row) => row.won).length / rows.length;
	}

	// ---------------------------------------------------------------- QA
	/** 给这个 QA 一条等审查的，记下是他在审，不会再给别人。没有就是 null。 */
	dispatch(qa) {
		return this.tx(() => {
			const issue = this.paused ? undefined : this.#store.one("select id from issues where status='in_review' and reviewer is null order by id limit 1");
			if (!issue) return null;
			this.#update(issue.id, { reviewer: qa, review_at: this.#store.now() });
			return this.issue(issue.id);
		});
	}
	/** 没审出结论就结束了：放回去，之后再给。 */
	undispatch(qa, id) { this.tx(() => this.#store.run("update issues set reviewer=null where id=? and reviewer=? and status='in_review'", id, qa)); }
	/** 审查一直出错，做不下去：交给 PMO。 */
	unreviewed(id, why) { this.tx(() => { if (this.need(id).status === 'in_review') { this.#log(id, 'blocked', 'system', null, why); this.#stuck(id); } }); }
	/**
	 * 审查结论。head：审的是哪一份，已经不是现在这份的作废。conflict：规则互相矛盾，没法判断对错。
	 * checks：能复现问题的命令，加进这条任务的检查，改没改好下一轮由程序判定。agreed：对照的是到第几条为止的共识（agreements.live）。
	 */
	verdict(qa, id, { head, pass, note = '', problems = '', conflict = '', checks = [], agreed = null }) {
		this.tx(() => {
			const issue = this.need(id);
			if (this.paused) refuse('Work is paused');
			if (issue.status !== 'in_review' || issue.reviewer !== qa || issue.head !== head) refuse('This verdict is out of date');
			if (textOf(conflict)) { this.#log(id, 'blocked', 'qa', qa, msg('no_verdict', { what: textOf(conflict) })); this.#stuck(id); return; }      // 打回也没用：工程师改成哪一种，都会有一条不符合
			if (!pass && (typeof problems === 'string' ? !textOf(problems) : !problems)) refuse('Say what the problems are');
			this.#update(id, { reviewer: null });
			if (!pass) {
				if (checks.length > 0) this.#update(id, { checks: [...new Set([...issue.checks, ...checks])] });
				this.sendBack(id, problems, true, qa);
				return;
			}
			this.#log(id, 'approved', 'qa', qa, textOf(note) ? msg('approved', { note: textOf(note) }) : '');
			if (this.#held(id, agreed)) return;
			this.#update(id, { agreed });
			if (issue.mode === 'code') this.#update(id, { status: 'merging' });
			else this.#close(id, 'done');
		});
	}
	/** 退回去改。count：算不算一次打回。合并时的冲突不算，因为不是没做对。 */
	sendBack(id, why, count, qa = null) {
		this.tx(() => {
			const issue = this.need(id), round = issue.round + (count ? 1 : 0);
			this.#update(id, { round, best: null, best_score: null, base_score: null });
			this.#log(id, 'returned', count ? 'qa' : 'system', qa, why);
			this.#update(id, { status: 'changes_requested', lease: this.#store.now() + this.#lease });
		});
	}
	/** 审查通过时、合并之前各看一次：QA 对照过的共识还是不是现在的。变了就再审一次，不算打回，不计轮次。@returns {boolean} 拦下了没有 */
	#held(id, since) {
		const clash = this.agreements.outdated(id), rows = this.agreements.changes(this.issue(id), since);
		if (clash.length > 0) this.sendBack(id, msg('outdated', { rows: clash }), false);
		else if (rows.length > 0) {
			this.#log(id, 'recheck', 'system', null, msg('recheck', { changed: rows.map((row) => msg('agreement_ref', { id: row.kind === CANCEL ? row.replaces : row.id, gone: row.kind === CANCEL })) }));
			this.#update(id, { status: 'in_review', reviewer: null });
		}
		return clash.length + rows.length > 0;
	}
	held(id) { return this.tx(() => this.#held(id, this.need(id).agreed)); }
	/** 已经合进主分支。 */
	merged(id, sha) { this.tx(() => { this.#update(id, { merged: sha }); this.#log(id, 'merged', 'system', null, msg('merged', { sha: sha.slice(0, 10) })); this.#close(id, 'done'); }); }
	#close(id, result) {
		this.#update(id, { status: 'closed', result, reviewer: null, closed_at: this.#store.now() });
		this.#store.run('update wbs set state=? where id=?', result, this.issue(id).leaf);
		this.agreements.settle(id, result === 'done');
		this.events.emit('closed', id);
	}

	// ---------------------------------------------------------------- 目标、租约、断电
	/** 下面的任务全部关闭、至少做成了一条的目标，关闭它。什么时候算通过由你判断，比如集成测试过了再叫。@returns 关闭了哪几个 */
	closeGoals() {
		return this.tx(() => {
			const ready = this.list('goals', { state: 'open' }).filter((goal) => this.count('wbs', { goal: goal.id, state: 'done' }) > 0 && this.count('wbs', { goal: goal.id, state: ['planned', 'published'] }) === 0);
			for (const goal of ready) this.#store.run("update goals set state='closed' where id=?", goal.id);
			return ready;
		});
	}
	/** 过了租期还没动静的，任务收回来，别人可以领。@returns 收回了哪几条 */
	sweep() {
		return this.tx(() => {
			const rows = this.#store.all(`select id from issues where status in ${BUSY} and lease<?`, this.#store.now()).map((row) => row.id);
			for (const id of rows) { this.#update(id, { status: 'open', owner: null }); this.#log(id, 'released', 'system', null, msg('owner_lost')); }
			return rows;
		});
	}
	/** 上次没有好好关掉：做到一半的都放回去，事件、人类的话重新处理，审到一半的重新审。只有一个程序在用时，打开以后先叫一次。 */
	recover() {
		this.tx(() => {
			this.chat.unhand(this.chat.unheard());
			this.#store.run("update events set state='new' where state='taken'");
			this.#store.run("update issues set reviewer=null where status='in_review' and reviewer is not null");
			this.#store.run("update runs set outcome='aborted' where outcome='running'");
		});
	}
}
