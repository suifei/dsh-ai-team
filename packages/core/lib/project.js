/**
 * 一个项目，从人类把目录交给团队，到关闭。宿主只和它打交道：人类说的话送进 say，tell 给的话显示出来，要跑模型时由它来调 session。
 *
 * 目录还不能开工时（没有仓库、没有提交、认不出主分支……），先和人类把它说清楚。这期间说的话都记着，开工后交给 PMO。
 * 宿主要给什么、能调什么，见 README.md 和 index.d.ts。
 */
import { randomInt } from 'node:crypto';
import { join } from 'node:path';
import { chooseMain, loadConfig } from './config.js';
import { decide, HOLD } from './decide.js';
import { Engine } from './engine.js';
import { languageFor, msg, reasonOf, render } from './messages.js';
import { CREATING, IMPORTING, mainBranch, quoted } from './questions.js';
import { create } from './place.js';
import { bringIn, NEEDS_MAIN, NEEDS_REPO, prepare } from './takeover.js';
import { sessionsOf, storyOf, viewOf } from './view.js';

const importing = (step) => step?.code === 'commit' || step?.code === 'merge';
/** 开工前说过、一直没人回应的话，隔了多久就不再当成新的要求。 */
const RECENT = 24 * 3600_000;
/** 关闭时等宿主把正在说的话接住，最多等这么久。没接住的下次打开再说。 */
const GRACE = 5_000;

export class Project {
	#host;
	#engine = null;
	#line = Promise.resolve();       // 开工、人类的话、启停，一件一件来，连着说几句也不会乱
	#out = Promise.resolve();        // 说给人类听的，一句交到了再交下一句。干活的不等它：宿主的界面可能正等着 say 返回
	#telling = null;
	#asked = null;                   // 开工前问过的那一份，连同当时的文件指纹或分支提交
	#skipped = new Set();            // 明确说不要带进来的那一份，不包括后续改动
	#coming = [];                    // 人类刚说的、还在排队的话
	#early = [];                     // 开工前说的、要等开工以后处理的话
	#heard = [];                     // 开工前说过的每句话，新的在前。只用来看人类用哪种语言
	#settled = new Set();            // 开工前说的、已经当成回答办完的话
	#goal = null;
	#awake = true;
	#halted = false;
	#closing = null;

	constructor({ root, home, language = 'en', session, roster, library, vectors, offLimits, held, limit, now = Date.now, log = () => {}, tell, changed = () => {}, history = () => ({}) }) {
		const safe = (work, ev) => { try { return work(); } catch (error) { log({ ev, message: error?.message ?? String(error) }); return undefined; } };
		this.#host = { root, home, language, session, roster, library, vectors, offLimits, held, limit, now, log, tell, changed: () => safe(changed, 'core.changed.fail'), history: () => safe(history, 'core.history.fail') ?? {} };
	}

	// ---------------------------------------------------------------- 开工和关闭
	/** 看一遍能不能开工：能就开工，差什么就告诉人类。修好了、换过设置，再调一次就行。@returns {Promise<boolean>} 开工了没有 */
	open() { return this.#next(() => this.#open()).then(() => this.ready); }
	get ready() { return this.#engine !== null && !this.#closing; }
	/** 放下所有在跑的会话，不再开新的，任务和记录都还能看。归档的项目停在这里。start 接着做。 */
	rest() { this.#awake = false; return this.#next(() => this.#engine?.rest()); }
	/** 成员变了，或者宿主又允许开会话了、改了上限：马上看一遍有没有活可以做，不等下一次轮询。 */
	look() { this.#engine?.look(); }
	start() { this.#awake = true; return this.#next(() => { this.#engine?.start(); }); }
	/** 关掉以后不能再用；要接着做，重新建一个。 */
	close() {
		return this.#closing ??= (async () => {
			await this.#line;
			await this.#engine?.rest();
			let timer; await Promise.race([this.#telling ?? this.#out, new Promise((done) => { timer = setTimeout(done, GRACE); })]); clearTimeout(timer);      // 正在说的说完，记下已经说过，下次打开才不会再说一遍。定时器要占住进程：宿主只等着关，别的都没有了，进程会在关完之前退出
			await this.#engine?.stop();
		})();
	}

	/** 排队做一件事。出错就告诉人类，不往外抛：宿主多半不等结果。 */
	#next(work) {
		const done = this.#line.then(async () => this.#closing ? undefined : await work()).catch(async (error) => {
			this.#host.log({ ev: 'core.project.fail', message: error?.message ?? String(error), stack: error?.stack });
			this.#answer(msg(this.#engine ? 'failed' : 'open_failed', { why: error?.what ?? reasonOf(error) }));
			return 'failed';
		});
		this.#line = done.then(() => {});
		return done;
	}

	async #open() {
		if (this.#engine) return;
		const { root, home, session, roster, library, vectors, offLimits, held, limit, now, log, changed } = this.#host, { language } = this, config = loadConfig(root, home), probe = await prepare(this.#host, config.main, language, this.#skipped);
		if (!probe.ready) {
			if (this.#asked?.key !== probe.key) this.#offer(probe);
			return;
		}
		this.#asked = null;
		const engine = await Engine.open({ root, main: probe.main, home, config, language, session, roster, library, vectors, offLimits, held, limit, now, log, changed: () => { changed(); queueMicrotask(() => this.#deliver()); } }, probe);
		if (this.#closing) { await engine.stop(); return; }
		try {
			// 接管标记和准备期间收到的要求必须同时落盘；上一次未写完就退出，宿主会按原编号重新给。
			engine.hub.tx(() => {
				this.#adopt(engine, probe.main);
				if (this.#halted && engine.hub.paused !== 'human') engine.hub.pause({ byHuman: true });
				for (const row of this.#early) if (!this.#received(engine.hub, row.ref)) engine.say(row.text, row.files, row.note, { ref: row.ref, direct: row.direct });
			});
		}
		catch (error) { await engine.stop(); throw error; }
		this.#engine = engine;
		this.#early.length = 0;
		if (this.#awake) engine.start();
		log({ ev: 'core.open', root, main: probe.main });
		changed();
		this.#deliver();
	}
	#offer(step, detail = null) {
		const id = -randomInt(1, 2 ** 47), text = [detail, step.what].filter(Boolean).map((what) => render(what, this.language)).join('\n\n');
		const waiting = { id, kind: 'setup', text, issue: null, at: this.#host.now(), options: step.options };
		this.#asked = { ...step, waiting }; this.#host.changed();
		this.#speak(text, { kind: 'setup', setup: true, id, options: [...step.options] }).catch(this.#lost);
	}

	/** 第一次接管：以前的对话带进来当背景；没人回应过的话，还有创建项目时写的目标，交给 PMO；本来停着的保持停着。 */
	#adopt(engine, main) {
		const { hub } = engine, known = [...this.#early, ...this.#coming], own = (row) => known.some((one) => one.ref && row.ref ? one.ref === row.ref : one.text === row.text);
		const { rows = [], goal = '', leftovers = [], stopped = false, lastNumber = 0, branch } = this.#host.history();
		// 第一次接管和已经接管后再选主分支都可能被打断。只去掉当时问题的真实答复，不能交叉套用别的问题的词表。
		const handled = new Set(hub.get('setup_answers') ?? []), original = handled.size, duringSetup = new Set();
		let options = null;
		const talk = rows.filter(row => {
			if (row.setup) {
				// 旧宿主只标出开工问答，没有选项。只认明确的建仓操作和实际选定的分支名。
				options = row.options ?? options ?? [main, render(msg('option_create'), 'zh'), render(msg('option_create'), 'en')];
				return false;
			}
			if (row.who !== 'human') { options = null; return true; }
			if (row.replay) return true;
			if (row.ref && handled.has(row.ref)) return false;
			if (options) duringSetup.add(row);
			if (!row.files?.length && (this.#settled.has(row.ref ?? row.text) || (!own(row) && options?.includes(row.text.trim())))) {
				if (row.ref) handled.add(row.ref);
				return false;
			}
			return true;
		});
		if (handled.size !== original) hub.set('setup_answers', [...handled]);
		if (hub.get('adopted')) {
			// 宿主先记账，再调 say。中间退出过，按宿主编号补齐还没接住的，不按正文猜。
			const retry = talk.filter(row => row.who === 'human' && (row.replay || row.pending) && row.ref && !own(row));
			if (retry.length) {
				const seen = new Set(hub.list('chat', { who:'human' }).map(row => row.ref));
				for (const row of retry) if (!seen.has(row.ref)) { engine.say(row.text, row.files ?? [], '', { ref: row.ref, direct:row.direct }); seen.add(row.ref); }
			}
			return;
		}
		const earlier = this.#host.library?.earlier?.() ?? [], unfinished = earlier.filter((row) => row.state === 'open').map((row) => `#${row.number} ${row.title}`);
		hub.numberFrom(1 + earlier.reduce((n, row) => Math.max(n, row.number), lastNumber));
		// 开工前重启过，内存里的话会丢：最后几句还没人回应的补回来。宿主已经直接送来的不算，免得说两遍
		const lastReply = talk.findLastIndex((row) => row.who !== 'human');
		const waiting = talk.filter((row, at) => row.who === 'human' && !own(row) && (duringSetup.has(row) ||
			row.pending || (!earlier.length && at > lastReply && this.#host.now() - row.at < RECENT)));
		for (const row of talk) if (!waiting.includes(row) && !own(row)) hub.chat.recall(row.who === 'human' ? 'human' : 'team', row.text, row.files, row.at);
		if (branch) hub.chat.recall('system', `Previously accepted work was kept on ${branch}. Check the current main branch before assuming that work is present.`);
		if (unfinished.length) {
			hub.chat.recall('system', `These earlier tasks are unfinished. Nobody is working on them. Read each by number with read_memory and check the current code before proposing a new plan. Do not assume the old work has been merged.\n${unfinished.map((title) => `- ${title}`).join('\n')}`);
			hub.chat.notice('question', msg('previous_open', { reasons: unfinished }));
		} else if (!earlier.length && leftovers.length > 0) hub.chat.recall('system', `Tasks that were not finished before. They were not carried over and are listed for reference only:\n${leftovers.map((title) => `- ${title}`).join('\n')}`);
		if (stopped) hub.pause({ byHuman: true });
		// 有的界面会把目标当第一句话再发一遍，不能交给 PMO 两次
		const aim = goal.trim(), said = [...talk, ...known].map((row) => row.text);
		if (aim && !earlier.length && leftovers.length === 0 && talk.every((row) => row.who === 'human') && !said.some((text) => text.includes(aim))) { if (!engine.acceptance.receive(aim, [], '')) hub.chat.hear(`Project goal: ${aim}`); this.#goal = aim; }
		for (const row of waiting) if (!engine.acceptance.receive(row.text, row.files ?? [], '', { ref: row.ref, direct: row.direct !== false && Boolean(row.pending || row.replay) })) hub.chat.hear(row.text, 'new', row.files, { ref: row.ref });
		hub.set('adopted', true);
	}

	/** 同一个宿主事件只接收一次。已撤回的也算收到过，重试不能让它复活。 */
	#received(hub, ref) { return ref != null && hub.count('chat', { ref, who: 'human' }) > 0; }

	// ---------------------------------------------------------------- 人类
	/**
	 * 人类说的每句话都送进来。files 是随这句话发来的图片和文件：{ type: 'image' | 'file', name }，别的字段宿主自己用，核心原样存着、原样还回去。
	 * note 是宿主附带的说明（比如点了谁的名），只给 PMO 看。ref 是宿主自己的编号，排队的情况和回复里会带着它。
	 * PMO 一次处理一句，别的排着队。now 是不排队：马上送进正在跑的会话，用来改正在处理的那句话。
	 * @returns {Promise<'paused'|'confirmed'|'resumed'|'heard'|'queued'|'setup'|'failed'|undefined>} 程序当场做了什么
	 */
	say(text, { files = [], note = '', now = false, ref = null, direct = true } = {}) {
		const row = { text, files, note, ref, direct, asked: this.#asked?.waiting.id };
		this.#coming.push(row);
		return this.#next(async () => {
			this.#coming.shift();
			if (!this.#engine) return this.#settle(row);
			if (this.#received(this.#engine.hub, ref)) return 'heard';
			const again = text.trim() === this.#goal;
			this.#goal = null;
			return again ? 'heard' : this.#engine.say(text, files, note, { now, ref, direct });
		});
	}
	/** 排着队的一句（view 里的 queue），不等了，马上送进正在跑的那次会话。@returns {Promise<boolean>} 已经轮到了、撤回了，就是 false */
	sendNow(id) { return this.#next(() => this.#engine?.sendNow(id) ?? false); }
	/** 撤回还没轮到的一句。 */
	withdraw(id) { return this.#next(() => this.#engine?.hub.chat.withdraw(id) ?? false); }
	/** 人类怎么回答程序的问题。词表认不得的问一次模型；不能问、没答上来，都是 null，照没认出来办。 */
	async #ask(name, question, text) {
		const { session, roster, root, held, log } = this.#host;
		return (await decide({ session: held?.() ? undefined : session, roster, cwd: root, log, signal: AbortSignal.timeout(HOLD) }, text, { [name]: question }))[name].pick;
	}
	/** 先确认问题还有效。两次点击、后来才到的答复，都不能拿去回答下一问。 */
	async #settle(row) {
		const { root, home } = this.#host, before = this.#asked, code = before?.code;
		if (!before?.options.includes(row.text.trim())) this.#heard.unshift(row.text);
		const settled = () => this.#settled.add(row.ref ?? row.text);
		if (!before || row.files.length || quoted(row.text) || row.asked !== before.waiting.id) this.#early.push(row);
		else if (importing(before)) {
			// 词表会去掉引号等标点，只能理解意思；授权必须是单独的操作词。
			const word = row.text.trim().toLowerCase();
			const exact = ['commit', 'merge', 'skip'].find(key => word === key || IMPORTING.words[key].includes(word));
			const choice = exact ?? await this.#ask('importing', IMPORTING, row.text);
			if (exact === code || exact === 'skip') {
				settled();
				const current = await prepare(this.#host, loadConfig(root, home).main, this.language, this.#skipped);
				if (current.key === before.key) {
					if (exact === 'skip') this.#skipped.add(current.key);
					else {
						const detail = await bringIn(current);
						if (detail) {
							const next = await prepare(this.#host, loadConfig(root, home).main, this.language, this.#skipped);
							if (!next.ready) { this.#offer(next, detail); return 'setup'; }
							this.#answer(detail);
						}
					}
				}
			} else if (!exact && (!choice || choice === 'other')) this.#early.push(row);
			else { this.#answer(msg('next_import')); return 'setup'; }
		} else if (NEEDS_MAIN.has(code)) {
			const main = before.options.includes(row.text.trim()) ? row.text.trim() : await this.#ask('main', mainBranch(before.options), row.text);
			if (before.options.includes(main)) { settled(); chooseMain(root, main); this.#asked = null; this.#answer(msg('main_is', { name: main, file: join(root, '.ai-team', 'config.yaml') })); }
			else this.#early.push(row);
		} else if (NEEDS_REPO.has(code) && await this.#ask('creating', CREATING, row.text) === 'create') {
			settled(); const current = await prepare(this.#host, loadConfig(root, home).main, this.language, this.#skipped);
			if (current.key === before.key) await create(root, current.expected);
			this.#asked = null;
		} else this.#early.push(row);
		await this.#open();
		if (!this.#engine && before && this.#asked === before) this.#answer(importing(before) ? msg('next_import') : msg('noted', { next: msg(NEEDS_REPO.has(code) ? 'next_create' : NEEDS_MAIN.has(code) ? 'next_main' : 'next_fix') }));
		return 'setup';
	}
	/** 界面上的“停止”和“继续”按钮，和说“停”“继续”一样。 */
	halt() { return this.#next(() => { this.#halted = true; if (this.#engine && this.#engine.hub.paused !== 'human') this.#engine.halt(); }); }
	proceed() { return this.#next(() => { this.#halted = false; if (this.#engine?.hub.paused === 'human') this.#engine.proceed(); }); }

	/** 和人类说话用哪种语言。开工以后由任务库判断，之前看他说过的话。 */
	get language() {
		if (this.ready) return this.#engine.hub.chat.language;
		return languageFor([...this.#heard, ...(this.#host.history().rows ?? []).filter((row) => row.who === 'human' && !this.#settled.has(row.ref ?? row.text)).slice(-20).reverse().map((row) => row.text)], this.#host.language);
	}
	#speak(text, about) { const sent = this.#out.then(() => this.#host.tell(text, about)); this.#out = sent.catch(() => {}); return sent; }
	#lost = (error) => this.#host.log({ ev: 'core.tell.fail', message: error?.message ?? String(error) });
	/** 程序当场要说的话：开工前的问答、出了什么错。没有存进任务库，宿主没接住就只记日志。 */
	#answer(what) { if (!this.#closing) this.#speak(render(what, this.language), { kind: 'setup', setup: !this.#engine }).catch(this.#lost); }
	/** 任务库里要告诉人类的话，一条一条交给宿主，交到了才划掉。宿主出错或者断电，下次接着给：宁可说两遍，不能丢。“交付”只是个信号，内容已经在 PMO 的回复里。 */
	#deliver() {
		if (this.#telling || !this.ready) return;
		const { hub } = this.#engine;
		if (!hub.chat.untold()) return;
		this.#telling = (async () => {
			for (let row; !this.#closing && (row = hub.chat.untold());) {
				if (row.kind !== 'delivered') await this.#speak(row.text, { kind: row.kind, id: row.id, setup: false, ...(row.issue ? { issue: row.issue } : {}), ...(row.answers?.length > 0 ? { answers: row.answers } : {}) });
				hub.chat.told(row.id);
			}
		})().catch(this.#lost).finally(() => { this.#telling = null; });
	}

	// ---------------------------------------------------------------- 给界面看的
	/** 现在有几次模型会话在跑，最多同时跑几次。max 是配置文件里写的，宿主另外设了更小的，limit 就更小。 */
	get load() { return { running: this.ready ? this.#engine.hub.runs.busy : 0, limit: this.#engine?.limit ?? null, max: this.#engine?.config.max_sessions ?? null }; }
	/** human 人类叫停了；goal 目标正在修订；null 没有停。 */
	get paused() { return this.ready ? this.#engine.hub.paused : this.#halted ? 'human' : null; }
	/** 目标、任务、留言、共识、谁在忙、什么在等人类，文字都用人类的语言写好。每次都是重新读的，改了也没有用。没开工时只有准备阶段的问题。 */
	view() {
		return { ready: this.ready, paused: this.paused, ...(this.ready ? viewOf(this.#engine.hub) : { goals: [], tasks: [], agreements: [], proposal: null, waiting: this.#asked && !this.#closing ? [structuredClone(this.#asked.waiting)] : [], queue: [], sessions: [] }) };
	}
	/** 一条任务从头到尾：走过的每一步、每次尝试、开过的会话。id 是计划里的编号，没有这一条是 null。 */
	task(id) { return this.ready ? storyOf(this.#engine.hub, id) : null; }
	/** 开过的全部会话和用量，新的在前。 */
	sessions() { return this.ready ? sessionsOf(this.#engine.hub) : []; }
}
