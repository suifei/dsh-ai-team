/**
 * 一个项目，从人类把目录交给团队，到关闭。宿主只和它打交道：人类说的话送进 say，tell 给的话显示出来，要跑模型时由它来调 session。
 *
 * 目录还不能开工时（没有仓库、没有提交、认不出主分支……），先和人类把它说清楚。这期间说的话都记着，开工后交给 PMO。
 * 宿主要给什么、能调什么，见 README.md 和 index.d.ts。
 */
import { join } from 'node:path';
import { chooseMain, loadConfig } from './config.js';
import { Engine } from './engine.js';
import { languageFor, msg, reasonOf, render } from './messages.js';
import { initRepo, inspect, previewInit } from './repo.js';
import { describe } from './score.js';
import { choosing, creating } from './words.js';

const NEEDS_REPO = new Set(['no_repo', 'no_commit']);
/** 开工前说过、一直没人回应的话，隔了多久就不再当成新的要求。 */
const RECENT = 24 * 3600_000;

export class Project {
	#host;
	#engine = null;
	#line = Promise.resolve();       // 开工、人类的话、启停，一件一件来，连着说几句也不会乱
	#telling = null;
	#asked = null;                   // 开工前最后问的是哪个问题
	#coming = [];                    // 人类刚说的、还在排队的话
	#early = [];                     // 开工前说的、要等开工以后处理的话
	#heard = [];                     // 开工前说过的每句话，新的在前。只用来看人类用哪种语言
	#goal = null;
	#awake = true;
	#halted = false;
	#closing = null;

	constructor({ root, home, language = 'en', session, roster, library, held, now = Date.now, log = () => {}, tell, changed = () => {}, history = () => ({}) }) {
		const safe = (work, ev) => { try { return work(); } catch (error) { log({ ev, message: error?.message ?? String(error) }); return undefined; } };
		this.#host = { root, home, language, session, roster, library, held, now, log, tell, changed: () => safe(changed, 'core.changed.fail'), history: () => safe(history, 'core.history.fail') ?? {} };
	}

	// ---------------------------------------------------------------- 开工和关闭
	/** 看一遍能不能开工：能就开工，差什么就告诉人类。修好了、换过设置，再调一次就行。@returns {Promise<boolean>} 开工了没有 */
	open() { return this.#next(() => this.#open()).then(() => this.ready); }
	get ready() { return this.#engine !== null && !this.#closing; }
	/** 放下所有在跑的会话，不再开新的，任务和记录都还能看。归档的项目停在这里。start 接着做。 */
	rest() { this.#awake = false; return this.#next(() => this.#engine?.rest()); }
	/** 成员变了，或者宿主又允许开会话了：马上看一遍有没有活可以做，不等下一次轮询。 */
	look() { this.#engine?.kick(); }
	start() { this.#awake = true; return this.#next(() => { this.#engine?.start(); }); }
	/** 关掉以后不能再用；要接着做，重新建一个。 */
	close() {
		return this.#closing ??= (async () => {
			await this.#line;
			await this.#engine?.rest();
			await this.#telling;                                                   // 正在说的说完，记下已经说过，下次打开才不会再说一遍
			await this.#engine?.stop();
		})();
	}

	/** 排队做一件事。出错就告诉人类，不往外抛：宿主多半不等结果。 */
	#next(work) {
		const done = this.#line.then(async () => this.#closing ? undefined : await work()).catch(async (error) => {
			this.#host.log({ ev: 'core.project.fail', message: error?.message ?? String(error), stack: error?.stack });
			await this.#answer(msg(this.#engine ? 'failed' : 'open_failed', { why: error?.what ?? reasonOf(error) }));
			return 'failed';
		});
		this.#line = done.then(() => {});
		return done;
	}

	async #open() {
		if (this.#engine) return;
		const { root, home, session, roster, library, held, now, log, changed } = this.#host, { language } = this, config = loadConfig(root, home), probe = await inspect(root, config.main);
		if (!probe.ready) {
			if (this.#asked !== probe.code) { this.#asked = probe.code; await this.#answer(await this.#offer(probe)); }
			return;
		}
		this.#asked = null;
		const engine = await Engine.open({ root, main: probe.main, home, config, language, session, roster, library, held, now, log, changed: () => { changed(); queueMicrotask(() => this.#deliver()); } });
		if (this.#closing) { await engine.stop(); return; }
		this.#engine = engine;
		this.#adopt(probe.main);
		if (this.#halted && engine.hub.paused !== 'human') engine.hub.pause({ byHuman: true });
		for (const row of this.#early.splice(0)) engine.say(row.text, row.files, row.note);
		if (this.#awake) engine.start();
		log({ ev: 'core.open', root, main: probe.main });
		changed();
		this.#deliver();
	}
	async #offer({ code, what: why, branches }) {
		if (NEEDS_REPO.has(code)) return msg('offer_create', { why, files: code === 'no_repo' ? await previewInit(this.#host.root) : [] });
		return code === 'no_main' ? msg('offer_main', { why, branches }) : msg('offer_fix', { why });
	}

	/** 第一次接管：以前的对话带进来当背景；没人回应过的话，还有创建项目时写的目标，交给 PMO；本来停着的保持停着。 */
	#adopt(main) {
		const { hub } = this.#engine, known = [...this.#early, ...this.#coming], own = (row) => known.some((one) => one.text === row.text);
		if (hub.get('adopted')) return;
		const { rows = [], goal = '', leftovers = [], stopped = false } = this.#host.history();
		// 建仓库、选主分支的一问一答，程序已经处理完，不是给 PMO 的话。只认程序问过之后的回答：平时说的“好”要留着
		let asked = false;
		const talk = rows.filter((row) => {
			if (row.setup) { asked = true; return false; }
			if (row.who !== 'human') { asked = false; return true; }
			return !(asked && (creating(row.text) || choosing(row.text, [main])));
		});
		// 开工前重启过，内存里的话会丢：最后几句还没人回应的补回来。宿主已经直接送来的不算，免得说两遍
		const waiting = talk.slice(talk.findLastIndex((row) => row.who !== 'human') + 1).filter((row) => !own(row) && this.#host.now() - row.at < RECENT);
		for (const row of talk) if (!waiting.includes(row) && !own(row)) hub.recall(row.who === 'human' ? 'human' : 'team', row.text, row.files, row.at);
		if (leftovers.length > 0) hub.recall('system', `Tasks that were not finished before. They were not carried over and are listed for reference only:\n${leftovers.slice(0, 40).map((title) => `- ${title}`).join('\n')}`);
		if (stopped) hub.pause({ byHuman: true });
		// 有的界面会把目标当第一句话再发一遍，不能交给 PMO 两次
		const aim = goal.trim(), said = [...talk, ...known].map((row) => row.text);
		if (aim && leftovers.length === 0 && talk.every((row) => row.who === 'human') && !said.some((text) => text.includes(aim))) { hub.hear(`Project goal: ${aim}`); this.#goal = aim; }
		for (const row of waiting) hub.hear(row.text, 'new', row.files);
		hub.tx(() => hub.set('adopted', true));
	}

	// ---------------------------------------------------------------- 人类
	/**
	 * 人类说的每句话都送进来。files 是随这句话发来的图片和文件；note 是宿主附带的说明（比如点了谁的名），只给 PMO 看。
	 * @returns {Promise<'paused'|'confirmed'|'resumed'|'heard'|'setup'|'failed'|undefined>} 程序当场做了什么
	 */
	say(text, { files = [], note = '' } = {}) {
		const row = { text, files, note };
		this.#coming.push(row);
		return this.#next(async () => {
			this.#coming.shift();
			if (!this.#engine) return this.#settle(row);
			const again = text.trim() === this.#goal;
			this.#goal = null;
			return again ? 'heard' : this.#engine.say(text, files, note);
		});
	}
	/** 还没开工时，先看这句话是不是在回答程序的问题。不是的先记下，开工后交给 PMO。 */
	async #settle(row) {
		const { root } = this.#host, before = this.#asked;
		this.#heard.unshift(row.text);
		const main = before === 'no_main' ? choosing(row.text, (await inspect(root)).branches ?? []) : null;
		if (main) { chooseMain(root, main); this.#asked = null; await this.#answer(msg('main_is', { name: main, file: join(root, '.ai-team', 'config.yaml') })); }
		else if (NEEDS_REPO.has(before) && creating(row.text)) { await initRepo(root); this.#asked = null; }
		else this.#early.push(row);
		await this.#open();
		if (!this.#engine && before && this.#asked === before) await this.#answer(msg('noted', { next: msg(NEEDS_REPO.has(before) ? 'next_create' : before === 'no_main' ? 'next_main' : 'next_fix') }));
		return 'setup';
	}
	/** 界面上的“停止”和“继续”按钮，和说“停”“继续”一样。 */
	halt() { return this.#next(() => { this.#halted = true; if (this.#engine && this.#engine.hub.paused !== 'human') this.#engine.halt(); }); }
	proceed() { return this.#next(() => { this.#halted = false; if (this.#engine?.hub.paused === 'human') this.#engine.proceed(); }); }

	/** 和人类说话用哪种语言。开工以后由任务库判断，之前看他说过的话。 */
	get language() {
		if (this.ready) return this.#engine.hub.language;
		return languageFor([...this.#heard, ...(this.#host.history().rows ?? []).filter((row) => row.who === 'human').slice(-20).reverse().map((row) => row.text)], this.#host.language);
	}
	/** 程序当场要说的话：开工前的问答、出了什么错。没有存进任务库，宿主没接住就只记日志。 */
	async #answer(what) { if (this.#closing) return; try { await this.#host.tell(render(what, this.language), { kind: 'setup', setup: !this.#engine }); } catch (error) { this.#host.log({ ev: 'core.tell.fail', message: error?.message ?? String(error) }); } }
	/** 任务库里要告诉人类的话，一条一条交给宿主，交到了才划掉。宿主出错或者断电，下次接着给：宁可说两遍，不能丢。“交付”只是个信号，内容已经在 PMO 的回复里。 */
	#deliver() {
		if (this.#telling || !this.ready) return;
		const { hub } = this.#engine;
		if (!hub.untold()) return;
		this.#telling = (async () => {
			for (let row; !this.#closing && (row = hub.untold());) {
				if (row.kind !== 'delivered') await this.#host.tell(row.text, { kind: row.kind, setup: false, ...(row.issue ? { issue: row.issue } : {}) });
				hub.told(row.id);
			}
		})().catch((error) => this.#host.log({ ev: 'core.tell.fail', message: error?.message ?? String(error) })).finally(() => { this.#telling = null; });
	}

	// ---------------------------------------------------------------- 给界面看的
	/** 现在有几次模型会话在跑，最多同时跑几次。 */
	get load() { return { running: this.ready ? this.#engine.hub.busy : 0, limit: this.#engine?.config.max_sessions ?? null }; }
	/** human 人类叫停了；goal 目标正在修订；null 没有停。 */
	get paused() { return this.ready ? this.#engine.hub.paused : this.#halted ? 'human' : null; }
	/** 目标、任务、留言、共识和谁在忙，文字都用人类的语言写好。每次都是重新读的，改了也没有用。没开工时都是空的。 */
	view() {
		const base = { ready: this.ready, paused: this.paused, goals: [], tasks: [], agreements: [], proposal: null, sessions: [] };
		if (!this.ready) return base;
		const { hub } = this.#engine, { language } = hub, tasks = [];
		for (const leaf of hub.all('select * from wbs order by seq')) {
			const issue = hub.issueOf(leaf.id), from = issue ?? leaf;
			tasks.push({
				id: leaf.id, number: issue?.id ?? null, goal: leaf.goal, deps: leaf.deps, kind: leaf.kind, setup: leaf.setup === 1, title: from.title, detail: from.detail, accept: from.accept, checks: from.checks, scope: from.scope,
				status: leaf.state === 'done' || leaf.state === 'void' ? leaf.state : issue?.status ?? 'planned', owner: issue?.owner ?? null, reviewer: issue?.reviewer ?? null, round: issue?.round ?? 0, best: issue?.best_score ? render(describe(issue.best_score), language) : null,
				created: issue?.created_at ?? null, updated: issue?.updated_at ?? null, closed: issue?.closed_at ?? null,
				comments: issue ? hub.talk(issue.id, language).map(({ role, member, body, at }) => ({ role, member, text: body, at })) : [],
			});
		}
		const pending = hub.pendingProposal();
		return { ...base, tasks, goals: hub.all('select id, text, state from goals order by id'), proposal: pending ? { id: pending.id, text: pending.text, goals: pending.goals, at: pending.at } : null, sessions: hub.sessions().map((row) => ({ ...row, running: row.running === 1 })),
			agreements: hub.agreements().map(({ id, kind, text, why, applies, by, at }) => ({ id, kind, text, why, applies, by, at })) };
	}
}
