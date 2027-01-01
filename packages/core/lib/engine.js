/**
 * 总调度：谁该干活由任务中心的状态决定，全部是程序。模型会话只在有活时启动。
 * tick 是同步的：读状态、续租、发布、领取、投递，然后把活交给各自的异步任务。任务结束或状态变化都会再触发一次。
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { Hub, Refused } from '#hub';
import { decide as pick } from '#intent';
import { params, refusal, take } from './args.js';
import { Acceptance, contract, humanRules } from './acceptance.js';
import { Ci } from './ci.js';
import { fileIn, loadConfig } from './config.js';
import { decide, HOLD } from './decide.js';
import { leaveAlone, stay } from './guard.js';
import { solve } from './loop.js';
import { memoryTools, openMemory } from './memory.js';
import { languageFor, msg, Problem, render } from './messages.js';
import { Docs, inspect, logText, open, rulesSince } from './place.js';
import { Gate, limiter } from './proc.js';
import { changesText, projectRulesText, rulesText, standingText, steerText, systemPrompt } from './prompts.js';
import { agreement, APPROVAL, RESUMING, STOPPING, waiting, quoted } from './questions.js';
import { Team } from './team.js';
import { consult, review } from './roles.js';
import { clip, short } from './score.js';
import { clock, tokens } from './text.js';

/** 提案刚弹出来，几秒钟之内的一句“好”，多半是在回答上一句话，人类还没看到提案。 */
const GLANCE = 3_000;
/** 问一句话是什么意思，最多等这么久。HOLD 以后先交给 PMO，不让人类干等；答案晚到了，“停”和“继续”照样算数。 */
const LATE = 120_000;
/** 比这还长的话（按词数），不问模型是不是单单一句“停”或者“好”，直接给 PMO 读：里面一定还有别的内容。 */
const SHORT = 40;
const why = (error) => error?.what ?? error?.message ?? String(error);

export class Engine {
	#jobs = new Map();          // 名字 → { controller, promise, 附加信息 }
	#cool = new Map();          // 名字 → 什么时候可以再试
	#errors = new Map();
	#ruleNews = [];         // 看到过的改动，会话记着自己听到第几次
	#timer = null;
	#scan = null;               // 轮询不是模型任务。停工时也要等它的 git 进程退出，才能释放工作目录。
	#queued = false;
	#ticking = false;
	#stopped = true;
	#closed = false;
	#verifying = null;
	#outage = '';
	#unsure = [];           // 词表没认全、还没问过模型的话：{ id, text, at, offer }，先说的在前
	#meant = new Map();     // 问过的：chat 编号 → 对着提案说的这句话是什么意思
	#obeyed = 0;            // 上一次停下、继续，听的是哪句话
	#tell;                  // 任务库有变化，告诉宿主
	#limit;                 // 宿主另外设的，同时最多几次会话
	#rooted = new Set();    // 删不掉的工作目录（容器里的程序留下的文件）：不再每次都试，下次启动再说

	/**
	 * roster()：{ pmo, agents, qas }，每个成员 { name, models: [{ model, provider?, …宿主自己要的 }] }，models 从弱到强。配置里给角色指定了模型的，以配置为准。
	 * held()：宿主暂时不允许开新会话（内存紧张、正在更新）时返回 true，正在做的照常做完。limit()：宿主另外设的，同时最多几次会话。
	 * session(spec)：开一次模型会话，返回 { ended, text, steps, input, output, error }。
	 * library：宿主里的资料，都只读。transcript(ref) 一次会话的经过，pages() 技能和 MCP，path(附件) 附件在本机的路径。
	 * offLimits：宿主自己的文件和目录（代码、登录凭据），成员的工具碰不得。核心自己的不用写。
	 * language：人类还没说过话时，用哪种语言和他说话。说过话以后，看他用的是哪种。
	 * changed()：任务库有变化，界面该重新读了。
	 */
	static async open({ root, main, home, session, library = {}, vectors = null, offLimits = [], roster, config, language, now = Date.now, log = () => {}, held = () => false, limit = () => null, changed = () => {} }, ready) {
		// Project 已按同一目录和指定分支做过完整检查，交接时不要再把每条 git 命令跑一遍。
		const probe = ready?.ready && ready.main === main ? ready : await inspect(root, main || undefined);
		if (!probe.ready) throw Object.assign(new Problem(probe.what), { code: probe.code });
		const rules = config ?? loadConfig(root, home), repo = open(root, main ?? probe.main, { cleared: (row) => log({ ev: 'core.git.lock', ...row }) });
		let hub, engine;
		try {
			hub = new Hub(join(repo.dir, 'hub.db'), {
				quota: rules.quota, lease: rules.lease_minutes * 60_000, exclusive: true, now, changed: () => engine?.#changed(),
				render, language: (said) => languageFor(said, hub.get('language')), quiet: ['delivered', 'team'],      // 这两类不是说给人类听的话：一个是信号，一个只说一次守则在哪
			});
			engine = new Engine({ hub, repo, config: rules, session, library, vectors, offLimits: [dirname(fileIn(home)), ...offLimits], roster, now, log, held, limit, changed });
			await repo.cleanup();
			hub.recover();
			if (language && hub.get('language') !== language) hub.tx(() => hub.set('language', language));
			if (!hub.get('known')) { const head = await repo.head(); hub.tx(() => hub.set('known', head)); }
			engine.kit.team.ensure();
			return engine;
		} catch (error) { await engine?.kit.memory.close(); hub?.close(); throw error; }                 // 没开成就全部放开，改好以后才能再开
	}

	constructor({ hub, repo, config, session, library, vectors, offLimits, roster, now, log, held, limit, changed }) {
		Object.assign(this, { hub, repo, config, now, log, held });
		this.#tell = changed;
		const using = (role) => (member) => ({ ...member, models: config.roles[role].models?.map((row) => ({ provider: member.models[0]?.provider, ...row })) ?? member.models });
		this.roster = () => { const { pmo, agents, qas } = roster(); return { pmo: pmo ? using('pmo')(pmo) : null, agents: agents.map(using('agent')), qas: qas.map(using('qa')) }; };
		this.gate = new Gate();
		this.ci = new Ci({ hub, repo, gate: this.gate, config, log, refuse: (dir, command) => leaveAlone(repo.root, dir, { offLimits })('bash', { command }) });
		this.acceptance = new Acceptance(hub, repo.root, path => leaveAlone(repo.root, repo.root, { offLimits })('read', { file_path: path }));
		this.ci.acceptance = this.acceptance;
		this.runSession = session;
		this.#limit = limit;
		this.slots = limiter(() => this.limit);
		this.kit = {
			hub, repo, config, vectors, ci: this.ci, acceptance: this.acceptance, docs: new Docs(repo), team: new Team({ dir: repo.dir, hub, log }), ruleFiles: () => hub.get('rule_files') ?? ['AGENTS.md'], library: { transcript: async () => [], pages: async () => [], path: () => undefined, standing: () => [], earlier: () => [], ...library },
			check: (copy, issue, options) => this.ci.check(copy, issue, options),
			save: (name, text) => { const file = join(repo.dir, 'tmp', `${name}.md`); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, text); return file; },      // 开场消息放不下的文字存成文件。每次会话都会重写，下次启动时一起清掉
			guard: (dir, options) => { const alone = leaveAlone(repo.root, dir, { offLimits }), inside = stay(repo.root, dir, options); return (name, args) => alone(name, args) ?? inside(name, args); },
			now, session: (spec) => this.#session(spec),
			ensureIgnored: () => this.#ensureIgnored(),
			verifyCommands: () => this.verifyCommands(),
			steady: (name) => this.#errors.delete(name),                       // 这一次没出错，之前出错的次数不再算连续
			accept: (said, signal) => this.#accept(said, signal), resumeReview: (said, signal) => this.#resumeReview(said, signal), roster: () => this.roster(),
		};
		this.kit.memory = openMemory(this.kit, repo.dir, log);
	}
	#changed() { if (!this.#ticking) this.kick(); this.#tell(); }
	/** 同时最多几次会话：配置里写的，和宿主另外设的，取小的。 */
	get limit() { const own = this.#limit(); return Number.isInteger(own) && own > 0 ? Math.min(own, this.config.max_sessions) : this.config.max_sessions; }
	/** 成员、上限、能不能开会话，宿主那边有变化：马上看一遍，不等下一次轮询。 */
	look() { this.slots.pump(); this.kick(); }

	start() {
		if (!this.#stopped) return;
		this.#stopped = false;
		const every = Math.min(this.config.poll_seconds * 1000, this.config.lease_minutes * 20_000);
		const look = () => {
			if (this.#stopped || this.#scan) return;
			this.#scan = (async () => {
				try {
					await this.#seeMain();
					if (!this.#stopped) await this.#watchRules();
					if (!this.#stopped) await this.#catchUp();
				} catch (error) { if (!this.#stopped) this.#fail('main', error); }
				finally { this.#scan = null; }
			})();
		};
		this.#timer = setInterval(() => { void look(); this.kick(); }, every);
		this.#timer.unref?.();
		void look();                                                          // 上次断电时主目录可能只更新了一半
		this.kick();
	}
	/** 停工：放下所有在跑的活，任务库还能读。归档的项目停在这一步。 */
	async rest() {
		this.#stopped = true;
		clearInterval(this.#timer);
		this.#timer = null;
		for (const job of this.#jobs.values()) job.controller.abort();
		if (this.#scan) await this.#scan;
		while (this.#jobs.size > 0) await Promise.allSettled([...this.#jobs.values()].map((job) => job.promise));
	}
	async stop() {
		if (this.#closed) return;
		await this.rest();
		this.#closed = true;
		await this.kit.memory.close();
		this.hub.close();
	}
	kick() {
		if (this.#queued || this.#stopped) return;
		this.#queued = true;
		setImmediate(() => {
			this.#queued = false;
			if (this.#stopped) return;
			this.#ticking = true;
			try { this.#tick(); } catch (error) { this.#fail('tick', error); } finally { this.#ticking = false; }
		});
	}
	get running() { return [...this.#jobs.keys()]; }
	job(name) { return this.#jobs.get(name); }
	/** 没有任何活在跑，也没有等着跑的。 */
	get idle() { return this.#jobs.size === 0 && !this.#queued; }

	// ---------------------------------------------------------------- 异步任务
	#start(name, work, extra = {}) {
		if (this.#jobs.has(name) || this.#stopped) return false;
		const controller = new AbortController(), job = { ...extra, controller, promise: null };
		this.#jobs.set(name, job);
		job.promise = Promise.resolve().then(() => work(controller.signal)).then(
			() => { this.#errors.delete(name); },
			(error) => { if (!controller.signal.aborted) this.#fail(name, error); },
		).finally(() => { this.#jobs.delete(name); this.kick(); });
		return true;
	}
	#fail(name, error) {
		const count = (this.#errors.get(name) ?? 0) + 1;
		this.#errors.set(name, count);
		this.#cool.set(name, this.now() + Math.min(count * 30_000, 600_000));
		this.log({ ev: 'core.job.fail', name, count, message: error?.message ?? String(error), stack: error?.stack });
		this.#wake(Math.min(count * 30_000, 600_000));
	}
	#cold(name) { const at = this.#cool.get(name); if (at === undefined) return false; if (at > this.now()) return true; this.#cool.delete(name); return false; }
	#wake(ms) { setTimeout(() => this.kick(), ms + 5).unref?.(); }
	/** 模型服务不可用。整个故障期间只告诉人类一次，恢复后清掉。 */
	#down(name, reason) {
		const wait = this.config.retry_minutes * 60_000;
		if (!this.hub.get('outage')) {
			this.hub.tx(() => {
				this.hub.set('outage', this.now());
				this.hub.chat.notice('down', msg('model_down', { why: reason && clip(reason, 300, this.hub.chat.language), minutes: this.config.retry_minutes }));
			});
		}
		this.#cool.set(name, this.now() + wait);
		this.log({ ev: 'core.model.down', name });
		this.#wake(wait);
	}

	/** 这个成员自己的设定。宿主那边取不出来，不耽误他干活。 */
	async #profile({ role, member }) {
		const { pmo, agents, qas } = this.roster(), { post, about } = { pmo: [pmo], agent: agents, qa: qas }[role]?.find((row) => row?.name === member) ?? {};
		try { return { name: member, post, about: typeof about === 'function' ? await about() : about }; } catch (error) { this.log({ ev: 'core.about.fail', member, message: error?.message ?? String(error) }); return { name: member, post }; }
	}
	/** 每个会话都要遵守的：团队守则，加上人类在界面上写的常驻指令。 */
	#rules(acceptance = humanRules(this.hub)) { return [this.kit.team.text, standingText(this.kit.library.standing()), acceptance].filter(Boolean).join('\n\n'); }
	/**
	 * 所有会话的统一入口：并发上限、系统提示词、共享记忆、用量记录。工具出错交还给模型，不让整个会话崩掉。
	 * since：写开场消息时共识到第几条。之后的变化边做边告诉它，交付和下结论之前必须看过；返回的 seen 是它看到第几条。
	 * base：会话的目录是从主分支的哪个提交分出来的，那以后主分支上改过的项目规则，写进开场消息。
	 * words：会话中途人类又说了什么，返回 { text, files }，没有就是 null。
	 */
	async #session({ since, base, words, checkReview, ...spec }) {
		const { hub, repo } = this, extra = this.config.roles[spec.role]?.prompt;
		const run = async () => {
			if (spec.signal?.aborted) return { ended: 'aborted', text: '' };
			// 人类确认也要排队。正在答上一句的 PMO 不能通过规则更新提前收到它，插话走 words。
			const initial = spec.kind === 'talk' ? humanRules(hub) : undefined;
			let rules = this.#rules(initial), heard = this.#ruleNews.length;
			const late = base ? await rulesSince(repo, this.kit.ruleFiles(), base) : [], opened = clock(this.now()), text = late.length > 0 ? `${spec.brief}\n\n## Project rules\n${projectRulesText(late)}` : spec.brief, brief = `It is now ${opened}.\n\n${text}`;
			const id = hub.runs.start({ issue: spec.issue, role: spec.role, member: spec.member, model: spec.model?.model, kind: spec.kind }), started = Date.now(), told = [];
			let seen = since ?? hub.agreements.live, result;
			const who = await this.#profile(spec), team = spec.role === 'pmo' ? { ...this.roster(), quota: this.config.quota } : null;
			const news = () => {
				const parts = [], now = this.#rules(initial), said = words?.();
				if (now !== rules) { rules = now; parts.push(rulesText(now)); }
				if (spec.issue) {                                                 // PMO 自己就是定共识的人；它在主目录里，项目规则由宿主更新
					const fresh = this.#ruleNews.slice(heard).flat(), rows = hub.agreements.changes(hub.issue(spec.issue), seen);
					heard = this.#ruleNews.length; seen = hub.agreements.live;
					if (fresh.length > 0) parts.push(`Notice from the program: ${projectRulesText(fresh)}`);
					if (rows.length > 0) parts.push(changesText(hub, rows, spec.role));
				}
				if (said) parts.push(said.text);
				if (parts.length > 0) told.push({ at: this.now(), text: parts.join('\n\n') });
				return parts.length > 0 ? { text: parts.join('\n\n'), ...(said?.files.length > 0 ? { attachments: said.files } : {}) } : undefined;
			};
			const again = { name: 'read_task', description: 'Get your opening message again, word for word, together with everything the program has told you since the session started. Only for when the earlier conversation was replaced by a summary and you can no longer see it. As long as you can see it, this returns the same text, so there is no need to call it.', parameters: params({}), run: () => [`This was written ${opened}. It is now ${clock(this.now())}.`, text, ...told.map((row) => `What the program told you at ${clock(row.at)}:\n${row.text}`)].join('\n\n') };
			const tools = [...spec.tools, again, ...memoryTools(this.kit, { role: spec.role, member: spec.member, issue: spec.issue, run: id, checkReview })].map((tool) => ({ ...tool, run: (args) => this.#call(tool, args ?? {}, spec, news, checkReview) }));
			try { result = await this.runSession({ ...spec, patience: this.config.retry_minutes * 60_000, title: render(spec.title, hub.chat.language), brief, tools, news, begun: (ref) => hub.runs.ref(id, ref), loaded: (names) => this.#learn(names), system: systemPrompt(spec.role, { rules, who, team, commands: hub.commands, extra }) }); }
			catch (error) { result = { ended: 'error', text: '', error: error?.message ?? String(error) }; }
			hub.runs.end(id, { steps: result.steps, input: result.input, output: result.output, cached: result.cached, ms: Date.now() - started, outcome: result.ended, text: result.text });
			if (result.ended === 'down') this.#outage = result.error;
			else if (result.steps > 0 && hub.get('outage')) hub.tx(() => hub.set('outage', null));
			return { text: '', ...result, seen, runId: id };
		};
		return this.slots(run, { ahead: spec.role === 'pmo' });         // PMO 要随时能回应人类，不排队，但占名额
	}
	async #call(tool, args, spec, news, checkReview) {
		const { hub } = this;
		// 模型在文字里写了没转义的双引号，文字会断在那里，后面的内容全丢，整份却仍然是合法的 JSON。宿主不检查，只能在这里查
		const faults = [], given = take(tool.parameters, args, faults);
		if (faults.length > 0) { this.log({ ev: 'core.tool.args', tool: tool.name, issue: spec.issue, faults }); return refusal(faults); }
		if (tool.final) {                                                     // 做了就收不回来的：会话中途变了的共识、人类刚说的话，必须先看过
			const fresh = news(), clash = spec.role === 'agent' && tool.name !== 'give_up' ? hub.agreements.outdated(spec.issue) : [];
			if (fresh) return `${tool.name} was not carried out yet. ${fresh.text}\n\nCompare what you were about to do with this. If it still fits, call ${tool.name} again.`;
			if (clash.length > 0) return `This cannot be handed in. ${render(msg('outdated', { rows: clash }))}\nTo cancel your own, call record_agreement with kind cancel and its number in replaces.`;
		}
		try {
			if (checkReview && (tool.final || tool.name === 'mark_file' || tool.name === 'ask_about_file')) await checkReview();
			return await tool.run(given);
		} catch (error) {                 // 接口拒绝时把原因交还给模型改正
			this.log({ ev: error instanceof Refused ? 'core.tool.refused' : 'core.tool.fail', tool: tool.name, issue: spec.issue, message: error?.message ?? String(error) });
			return `${error instanceof Refused ? 'Refused' : 'Failed'}: ${error?.message ?? error}`;
		}
	}

	// ---------------------------------------------------------------- 一次调度
	#tick() {
		const { hub } = this, { pmo, agents, qas } = this.roster();
		this.#dropStale();
		hub.sweep();
		const names = new Set(agents.map((agent) => agent.name));
		for (const row of hub.list('agents')) if (!names.has(row.name)) hub.offline(row.name);

		// 先全部登记在线，再发布和领取，产能才算得对。模型连不上、手上又没有活的，先不算在内：留给他的任务别人可以领
		for (const agent of agents) if (hub.myWork(agent.name).length === 0 && this.#cold(`agent:${agent.name}`)) hub.offline(agent.name);
		if (this.acceptance.prepare() || this.held()) return;
		if (this.#unsure.length > 0 && !this.#cold('decide')) this.#start('decide', (signal) => this.#ponder(this.#unsure[0], signal));
		const ready = hub.paused ? [] : agents.filter((agent) => !this.#cold(`agent:${agent.name}`));
		for (let more = true; more;) more = ready.map((agent) => hub.claim(agent.name, 1).length > 0).includes(true);
		for (const agent of ready) {
			for (const issue of hub.myWork(agent.name)) {
				if (this.#cold(`issue:${issue.id}`)) continue;
				this.#start(`issue:${issue.id}`, (signal) => this.#work(agent, issue.id, signal), { epoch: issue.epoch, owner: agent.name });
			}
		}

		for (const qa of qas) {
			const name = `qa:${qa.name}`;
			if (this.#jobs.has(name) || this.#cold(name)) continue;
			const issue = hub.dispatch(qa.name);
			if (issue) this.#start(name, (signal) => this.#review(qa, issue, signal), { review: issue.id });
		}

		if (!hub.paused && !hub.get('acceptance_queue') && !this.#cold('merge') && hub.count('issues', { status: 'merging' }) > 0) this.#start('merge', (signal) => this.#merge(signal));
		if (hub.commands && hub.get('commands_ok') === null && !this.#verifying && !this.#cold('verify')) this.#start('verify', () => this.verifyCommands());
		if (!this.#jobs.has('reap')) { const gone = this.#gone(); if (gone.length > 0 && !this.#cold('reap')) this.#start('reap', () => this.#reap(gone)); }
		if (pmo && !this.#cold('pmo')) this.#pmo(pmo, agents, qas);
	}

	/** 任务被终止、改写，或审查作废：正在跑的会话已经没用了，停掉省 token。 */
	#dropStale() {
		for (const [name, job] of this.#jobs) {
			if (name.startsWith('issue:')) {
				const issue = this.hub.issue(Number(name.slice(6)));
				if (issue.status === 'closed' || issue.epoch !== job.epoch || (issue.owner !== null && issue.owner !== job.owner)) job.controller.abort();
			} else if (job.review !== undefined) {
				const issue = this.hub.issue(job.review);
				if (issue.status !== 'in_review' || issue.reviewer !== name.slice(3)) job.controller.abort();
			}
		}
	}

	async #work(agent, id, signal) {
		try {
			const result = await solve(this.kit, agent, id, signal);
			this.log({ ev: 'core.issue', issue: id, agent: agent.name, result });
			if (result === 'down') this.#down(`agent:${agent.name}`, this.#outage);
		} catch (error) {
			if (signal.aborted) return;
			if ((this.#errors.get(`issue:${id}`) ?? 0) + 1 >= 3) {          // 同一条任务反复出系统错误：交给 PMO，不能原地打转
				const issue = this.hub.issue(id);
				if (issue.owner === agent.name && (issue.status === 'claimed' || issue.status === 'changes_requested')) this.hub.block(agent.name, id, msg('work_failed', { why: why(error) }));
			}
			throw error;
		}
	}
	/** 审查人按名字退避；同一次送审的失败次数则跨审查人、跨重启保留。 */
	async #review(qa, issue, signal) {
		const { hub } = this, id = issue.id;
		const version = () => hub.count('comments', { issue: id, step: ['submitted', 'recheck'] });
		const submission = version();
		try {
			const result = await review(this.kit, qa, issue, signal);
			this.log({ ev: 'core.review', issue: id, qa: qa.name, result });
			if (result === 'cancelled') {
				// 临时副本清理完成才放回，避免调度器把原会话当成过期、跳过退避而立即重投。
				hub.undispatch(qa.name, id);
				if (!signal.aborted) throw new Error('The host cancelled the review');
				return;
			}
			if (result === 'down') this.#down(`qa:${qa.name}`, this.#outage);
			else if (result !== 'stale') this.#forgetReview(id, submission);
		} catch (error) {
			const blocked = hub.tx(() => {
				const current = hub.need(id);
				if (current.status !== 'in_review' || current.reviewer !== qa.name || current.epoch !== issue.epoch || current.head !== issue.head || version() !== submission) return false;
				hub.undispatch(qa.name, id);
				if (signal.aborted || hub.paused) return false;
				const failures = hub.get('review_failures') ?? {}, last = failures[id];
				const count = last?.submission === submission ? last.count + 1 : 1;
				if (count < 3) {
					failures[id] = { submission, count };
					hub.set('review_failures', failures);
					return false;
				}
				this.#forgetReview(id, submission);
				hub.unreviewed(id, msg('review_failed', { why: why(error) }));
				return true;
			});
			if (!blocked) throw error;
			this.log({ ev: 'core.review.fail', issue: id, qa: qa.name, message: error?.message ?? String(error) });
		}
	}
	#forgetReview(id, submission) {
		const failures = this.hub.get('review_failures');
		if (failures?.[id]?.submission !== submission) return;
		delete failures[id];
		this.hub.tx(() => this.hub.set('review_failures', failures));
	}

	// ---------------------------------------------------------------- 主分支
	/** 先记下要去哪，再动主分支：更新到一半断电，或者另一处正好在看主分支，都认得出是自己提交的。 */
	#advancing(sha) { this.hub.tx(() => this.hub.set('advancing', sha)); }
	async #ensureIgnored() {
		if (this.hub.get('ignored')) return;
		await this.#seeMain();
		const to = await this.repo.ignore((sha) => this.#advancing(sha));
		this.hub.tx(() => { this.hub.set('ignored', true); if (to) this.hub.set('known', to); });
		await this.#catchUp();
	}
	/** 登记的命令试跑。同一时间只跑一次，工具和调度都从这里走。 */
	verifyCommands() {
		this.#verifying ??= (async () => {
			try {
				const at = JSON.stringify(this.hub.commands), result = await this.ci.verify();
				if (JSON.stringify(this.hub.commands) === at) this.hub.commandsVerified(result.ok, result.detail);
				return result;
			} finally { this.#verifying = null; }
		})();
		return this.#verifying;
	}
	/** 宿主说它把哪几种规则文件带进了会话。记下来，重启后第一次会话也用得上。 */
	#learn(names) { if (names.length > 0 && String(names) !== String(this.kit.ruleFiles())) this.hub.tx(() => this.hub.set('rule_files', names)); }
	/** 主分支上的项目规则变了：正在做的人下一步就要知道，PMO 要回头看做完的任务。停机期间改的，重新打开后也算。先后和 #seeMain 一样。 */
	async #watchRules() {
		const { hub, repo } = this, from = hub.get('rules_head'), head = await repo.head();
		if (this.#stopped || head === from) return;
		const rows = from ? await rulesSince(repo, this.kit.ruleFiles(), from, head).catch(() => []) : [];      // 历史被改写，旧的提交可能已经不在了
		if (this.#stopped || hub.get('rules_head') !== from) return;          // 两处同时来看，只算一次
		hub.tx(() => {
			hub.set('rules_head', head);
			if (rows.length) hub.set('rules_changed', [...new Set([...(hub.get('rules_changed') ?? []), ...rows.map((row) => `${row.file}${row.text === null ? ' (deleted)' : ''}`)])]);
		});
		if (rows.length) this.#ruleNews.push(rows);
	}
	/**
	 * 主分支上出现不是系统合并的提交：不阻塞，记下来交给 PMO 审查，并重新确认项目命令还能用。
	 * 先记下已经看到哪了，再去看现在在哪：反过来的话，中间正好合并完一条，手里的位置就是旧的，会把自己的合并当成外来提交。
	 */
	async #seeMain() {
		const known = this.hub.get('known'), now = await this.repo.head();
		if (this.#stopped || now === known || !known) return now;
		if (this.hub.get('advancing') === now) { this.hub.tx(() => this.hub.set('known', now)); return now; }
		const log = await this.repo.log({ from: known }).then(logText, () => 'The history was rewritten');
		if (this.#stopped || this.hub.get('known') !== known) return now;
		this.hub.tx(() => { this.hub.events.emit('closed'); this.hub.set('outside', log); this.hub.set('known', now); if (this.hub.commands) this.hub.set('commands_ok', null); });
		this.log({ ev: 'core.main.outside', log });
		return now;
	}
	async #merge(signal) {
		const { hub, repo } = this;
		const [issue] = hub.list('issues', { status: 'merging' }).sort((a, b) => a.updated_at - b.updated_at);
		if (!issue || hub.paused || hub.held(issue.id)) return;
		const revision = contract(hub)?.id;
		const from = await this.#seeMain(), trial = await this.ci.trial(issue, from, signal);
		const now = hub.issue(issue.id);
		if (signal.aborted || hub.paused || now.status !== 'merging' || now.head !== issue.head || hub.held(issue.id)) return;
		if (hub.get('acceptance_queue') || contract(hub)?.id !== revision) return;
		if (!trial.ok) { hub.sendBack(issue.id, trial.why, false); return; }
		const mismatch = this.ci.pins(repo.root);
		if (mismatch) { hub.sendBack(issue.id, mismatch, false); return; }
		this.#advancing(trial.sha);
		if (!await repo.advance(from, trial.sha)) return;                     // 主分支刚被别人动过，下次重来
		hub.tx(() => {
			hub.set('known', trial.sha);
			if (trial.total !== null) hub.set('main_tests', trial.total);
			hub.merged(issue.id, trial.sha);
			if (hub.leaf(issue.leaf).setup || hub.get('commands_ok') !== true) hub.set('commands_ok', null);
		});
		await this.#catchUp();
		await this.#watchRules();
	}
	/** 让人类的主目录跟上主分支。合并已经算数，这一步没做成不影响它，之后每次轮询再试；只告诉人类一次。 */
	async #catchUp() {
		const { hub, repo } = this;
		try {
			const kept = await repo.catchUp();
			if (this.#stopped) return;
			if (hub.get('stale')) hub.tx(() => hub.set('stale', null));
			if (kept.length > 0) hub.chat.notice('kept', msg('files_kept', { files: kept }));
		} catch (error) {
			if (this.#stopped) return;
			this.log({ ev: 'core.catchup.fail', message: error?.message ?? String(error) });
			if (hub.get('stale')) return;
			hub.tx(() => hub.set('stale', true));
			hub.chat.notice('stale', msg('folder_behind', { why: why(error), lock: error.lock ?? null }));
		}
	}
	/** 做完了还没收走的工作目录。 */
	#gone() { return this.repo.copies().map(Number).filter((id) => id && !this.#rooted.has(id) && !this.#jobs.has(`issue:${id}`) && this.hub.issue(id)?.status === 'closed'); }
	async #reap(ids) {
		for (const id of ids) if (!await this.repo.close(id, { keep: this.hub.issue(id).result === 'void' })) { this.#rooted.add(id); this.log({ ev: 'core.reap.left', dir: this.repo.path(id) }); }
	}

	// ---------------------------------------------------------------- 人类
	/**
	 * 人类的每句话都从这里进来。听得明白的“停、继续、同意提案”由程序直接执行，其余交给 PMO，一句一句排着队处理。讨论和提问不暂停系统。
	 * 一句话里还说了别的：停和继续马上生效，话也交给 PMO；算不算同意，要由 PMO 读完再定（accept_proposal）。
	 * 词表没认全的，先问一次模型是不是这三种意思，再交给 PMO。
	 * note 是宿主附带的说明，比如点了谁的名，只给 PMO 看，不参与判断。now 是不排队，马上送进正在跑的会话。
	 */
	say(text, files = [], note = '', { now = false, ref = null, direct = true } = {}) {
		const handled = this.acceptance.receive(text, files, note, { now, ref, direct });
		if (handled) { this.#attend(); return handled; }
		const { hub } = this, pending = hub.pendingProposal(), answering = pending !== undefined && this.#answering(pending), only = files.length === 0, ahead = hub.chat.unheard().length;
		const stop = pick(text, STOPPING), go = pick(text, RESUMING), { id: named, yes, sure } = agreement(text), other = named !== null && named !== pending?.id;       // other：点名的是别的提案
		const personal = direct && only && (!note || !this.acceptance.pending(pending?.id)) && !quoted(text);
		// 词表会剥掉标点。带命令的提案只能由独立的肯定句或确认按钮批准，不能把引述洗成授权。
		const explicit = !this.acceptance.pending(pending?.id)?.checks.length || /^[\p{L}\p{M}\p{N} #\t]+[.!。！]?$/u.test(text.trim().normalize('NFKC'));
		const hear = (done, offer = null) => hub.tx(() => {
			const id = hub.chat.hear([text, note].filter(Boolean).join('\n'), done ? 'done' : 'new', files, { now, offer, ref });
			if (!personal && !done) hub.set('indirect_chat', [...(hub.get('indirect_chat') ?? []), id]);
			if (!done) this.#attend();
			return id;
		});
		if (stop.pick === 'stop' && !(waiting(text) && this.#idling())) { hub.tx(() => { hear(!stop.more && only); this.halt(); }); return 'paused'; }
		if (pending && yes && hub.get('acceptance_queue') && named !== pending.id) {
			hub.tx(() => { hear(true); hub.chat.reply(msg('acceptance_stale')); }); return 'heard';
		}
		const otherQuestion = pending && named === null && this.acceptance.pending(pending.id) && hub.list('notices', {kind:['proposal','question']}).at(-1)?.kind === 'question';
		if (pending && yes && personal && explicit && !otherQuestion && !other && (sure || answering)) {
			hub.tx(() => { this.acceptance.confirm(pending.id, hear(false, pending.id)); });
			if (hub.paused === 'human') { if (go.pick === 'resume') this.proceed(); else hub.chat.reply(msg('still_halted')); }
			return 'confirmed';
		}
		if (go.pick === 'resume' && hub.paused === 'human') { hub.tx(() => { hear(!go.more && only); this.proceed(); }); return 'resumed'; }
		const id = hear(false);
		if (stop.pick !== 'stop' && !yes && !(go.pick === 'resume' && !go.more)) this.#wonder({ id, text, at: this.now(), offer: answering && personal && !otherQuestion && !other ? pending.id : null });
		return ahead > 0 && !now ? 'queued' : 'heard';
	}
	/** 这句话有哪几种意思是程序当场就要办的：对着提案说的，可能是同意；停着的时候，可能是继续；有活在做，可能是叫停。长的不问，直接给 PMO 读：里面一定还有别的内容。 */
	#senses({ text, offer }) {
		const { hub } = this;
		return tokens(text).length > SHORT ? {} : { ...(offer !== null && hub.pendingProposal()?.id === offer ? { approval: APPROVAL } : {}), ...(hub.paused === 'human' ? { resuming: RESUMING } : hub.count('goals', { state: 'open' }) > 0 ? { stopping: STOPPING } : {}) };
	}
	#wonder(row) { if (Object.keys(this.#senses(row)).length === 0) return; this.#unsure.push(row); this.#wake(HOLD); this.kick(); }
	/**
	 * 问模型这句话是什么意思，是就照办，并告诉人类是怎么理解的。不管是不是，这句话都还要交给 PMO。
	 * 一句一句地问：后一句是什么意思，要看前一句做了什么。问的时候人类又叫停、叫继续了，以后说的为准。
	 * 没答上来就算了。模型服务断了的留着，恢复以后先问它：PMO 自己停不了大家的活。
	 */
	async #ponder(row, signal) {
		const { hub } = this, { id, text, offer } = row, state = () => hub.list('chat', { id })[0].state, live = () => ['new', 'taken'].includes(state());
		const answers = await this.#decide(live() ? this.#senses(row) : {}, row, signal);
		if (signal.aborted) return;
		if (Object.values(answers).some((one) => one.ended === 'down')) { this.#cool.set('decide', this.now() + HOLD); this.#wake(HOLD); return; }
		this.#unsure.shift();
		const picked = (sense) => answers[sense]?.pick, took = (as, then = null) => msg('took_as', { text: short(text), as, then }), obey = live() && id > this.#obeyed;
		if (picked('approval')) this.#meant.set(id, picked('approval'));
		if (obey && picked('stopping') === 'stop' && hub.paused !== 'human') this.halt(id, took('stop', msg('halted')));
		if (obey && picked('resuming') === 'resume' && hub.paused === 'human') this.proceed(id, took('resume', msg('resumed')));
		if (picked('approval') === 'accept' && !this.acceptance.pending(offer)?.checks.length && hub.pendingProposal()?.id === offer && state() === 'new') {
			hub.tx(() => {
				this.acceptance.confirm(offer, id); hub.chat.proceed(id, offer);
				hub.chat.reply(took('accept', hub.paused === 'human' ? msg('still_halted') : null));
			});
		}
	}
	/** 对着人类的一句话问几道选择题，用量照记。 */
	async #decide(questions, { id, text }, signal) {
		const answers = await decide({ session: this.runSession, roster: this.roster, cwd: this.repo.root, log: this.log, about: id, signal: AbortSignal.any([signal, AbortSignal.timeout(LATE)]) }, text, questions);
		if (!this.#closed) for (const [name, row] of Object.entries(answers)) if (row.asked) this.hub.runs.choice({ ...row, outcome: row.ended, text: `chat ${id}, ${name}: ${row.pick ?? 'not known'}` });
		return answers;
	}
	/** 排着队的一句，马上送进正在跑的那次会话。@returns {boolean} 已经轮到了、撤回了，就是 false */
	sendNow(id) { const sent = this.hub.chat.sendNow(id); if (sent) this.#attend(); return sent; }
	/**
	 * 人类有话在等。PMO 在忙自己的事就放下，事件放回去稍后重做；正在处理人类的上一句，就排着队。
	 * 刚出过错、模型服务断了在等着重试的，现在就试，不让人类对着没有回音的对话框等。
	 */
	#attend() {
		const job = this.#jobs.get('pmo');
		this.#cool.delete('pmo');
		if (job) { if (job.kind !== 'talk') job.controller.abort(); return; }
		if (!this.roster().pmo) this.hub.chat.reply(msg('no_pmo'));
		else if (this.hub.get('outage')) this.hub.chat.reply(msg('trying'));
	}
	/** 人类还没回答的一句问话：提案、提问，或者 PMO 的回复里带着问号。 */
	#question() {
		for (const row of this.hub.chat.screen(20).reverse()) {
			if (row.who === 'human') return null;
			if (row.kind === 'question' || (row.kind === 'proposal' && row.state === 'pending') || (row.who === 'pmo' && !row.kind && /[?？]/.test(row.text))) return row;
		}
		return null;
	}
	/** “好”“行”“继续”答的是不是这份提案：之后没有再问别的，也过了看得到它的时间。 */
	#answering(pending) { const row = this.#question(); return row?.kind === 'proposal' && row.id === pending.id && this.now() - pending.at >= GLANCE; }
	/** “等一下”不算叫停的时候：正等着人类回话，意思是让我想想；没有要做的事，也没有什么可停。 */
	#idling() { return this.#question() !== null || this.hub.count('goals', { state: 'open' }) === 0; }
	/** 人类不是单单说一句“同意”，由 PMO 读出来的。是不是人类说的、是不是看到提案以后说的、里面有没有答应的话，由程序核对：PMO 不能替人类答应。 */
	async #accept(said, signal) {
		const { hub } = this, pending = hub.pendingProposal(), [row] = hub.list('chat', { id: said }), no = (text) => { throw new Refused(text); };
		if (!pending) no('No proposal is waiting for an answer');
		if (row?.who !== 'human') no(row ? `chat ${said} was not said by the human` : `There is no chat ${said}`);
		if (quoted(row.text) || (hub.get('indirect_chat') ?? []).includes(said)) no('Only a direct human response can authorize this proposal');
		if (row.at < pending.at) no(`The human said that before they saw proposal #${pending.id}`);
		const eligible = () => hub.list('chat', { id: said, state: 'taken', offer: null }).length === 1;
		if (!eligible()) no(`chat ${said} has not been given to this session or has been withdrawn`);
		if (this.acceptance.pending(pending.id)?.checks.length) no('The proposal contains commands. Ask the human to confirm the numbered proposal explicitly');
		if (!await this.#agreed(row, pending.id, signal)) no(`chat ${said} does not contain a yes. Ask the human to reply “confirm” if they agree`);
		if (hub.pendingProposal()?.id !== pending.id) no(`Proposal #${pending.id} is no longer waiting for an answer`);
		hub.tx(() => {
			if (signal?.aborted || !eligible()) no(`chat ${said} is no longer being handled by this session`);
			this.acceptance.confirm(pending.id, said); hub.chat.proceed(said, pending.id);
		});
		return pending.id;
	}
	/** 仅放行重审，不代表审查通过。答复必须来自提问后的当前会话；拒绝提案还需独立判定。 */
	async #resumeReview(said, signal) {
		const { hub } = this, wait = hub.get('integration_wait');
		const eligible = () => hub.list('chat', { id: said, who: 'human', state: 'taken', offer: null })[0];
		const row = eligible();
		if (!row || (hub.get('indirect_chat') ?? []).includes(said) || !(said > wait?.after)) throw new Refused('Use the current human answer to the integration question');
		if (wait.proposal) {
			const named = agreement(row.text).id;
			const choice = this.#meant.get(said) ?? (await this.#decide({ approval: APPROVAL }, row, signal)).approval.pick;
			if ((named !== null && named !== wait.proposal) || choice !== 'decline') throw new Refused('The human has not declined this proposal');
		}
		hub.tx(() => {
			if (signal.aborted || !eligible() || JSON.stringify(wait) !== JSON.stringify(hub.get('integration_wait'))) throw new Refused('This decision is out of date');
			if (wait.proposal) hub.dismiss(wait.proposal);
			hub.set('integration_wait', false);
		});
		return 'The program will run a new integration review. This is not approval.';
	}
	/** 这句话里有没有答应这份提案。先照词认，再问模型，多长都问；问不到模型，开头说了“好、行”就算。点名的是别的提案，不算。 */
	async #agreed(row, id, signal) {
		const said = agreement(row.text);
		if (said.id !== null && said.id !== id) return false;
		const meant = said.yes ? 'accept' : this.#meant.get(row.id) ?? (await this.#decide({ approval: APPROVAL }, row, signal)).approval.pick;
		return meant === null ? said.leading : ['accept', 'partly'].includes(meant);
	}
	/** said：听了哪句话（chat 的编号）。界面上的按钮没有这句话，算在到现在为止的最后一句上。 */
	halt(said = this.hub.chat.last, tell = msg('halted')) { this.#obeyed = said; this.hub.tx(() => { this.hub.pause({ byHuman: true }); this.hub.chat.reply(tell); }); }
	proceed(said = this.hub.chat.last, tell = msg('resumed')) { this.#obeyed = said; this.hub.tx(() => { this.hub.resume({ byHuman: true }); this.hub.chat.reply(tell); }); }

	// ---------------------------------------------------------------- PMO
	#pmo(pmo, agents, qas) {
		if (this.#jobs.has('pmo')) return;
		const { hub } = this, run = (kind, work) => this.#start('pmo', work, { kind });
		const [first] = hub.chat.queue();
		if (first) {
			if (this.#jobs.has('decide') && this.now() - first.at < HOLD && this.#unsure.some((row) => row.id === first.id)) return;      // 正在问它是什么意思，几秒钟就知道
			run('talk', (signal) => this.#talk(pmo, signal)); return;
		}
		if (hub.paused === 'goal') { this.#nag('revise', msg('revision_waiting'), 'revise', (signal) => this.#talk(pmo, signal, 'The work is still paused for the change of goals. Finish the WBS, then use resume to say what happens to every task that is not closed.')); return; }
		if (hub.paused) return;
		if (hub.events.has('blocked')) { run('blocked', (signal) => this.#drain('blocked', () => this.#unblock(pmo, signal))); return; }
		if (hub.get('integration_wait')) return;
		if (hub.events.has('closed') && hub.commands) {
			const pending = hub.unappliedProposal();
			if (pending) this.#nag(`apply:${pending.id}`, msg('proposal_waiting', { id: pending.id }), 'revise', signal => this.#talk(pmo, signal, '', pending));
			else run('integrate', (signal) => this.#drain('closed', () => this.#integrate(pmo, signal)));
			return;
		}
		if (hub.get('acceptance_signoff') && !hub.get('acceptance_signoff').said) return;
		const reasons = this.#stalled(agents, qas);
		if (reasons.length > 0) this.#nag(`stalled:${hub.count('comments')}:${JSON.stringify(reasons)}`, msg('project_stuck', { reasons }), 'stalled', (signal) => this.#consult(pmo, 'stalled', { issues: render(reasons) }, signal));
	}

	#asked() { return this.hub.count('notices', { kind: ['question', 'proposal'] }); }
	/** 计划有没有真的改动，看这个，不看 PMO 怎么说。 */
	#plan() { const { hub } = this; return JSON.stringify([hub.list('wbs'), hub.commands, hub.paused]); }

	/** 人类回答过了，或者发话之后计划改了：如果还停着就是新情况，重新催，不能当成已经说过。 */
	#afresh() {
		const { hub } = this, asked = hub.get('asked') ?? [];
		hub.tx(() => { hub.set('nag', null); hub.set('asked', null); hub.set('told', (hub.get('told') ?? []).filter((id) => !asked.includes(id))); });
	}

	/**
	 * 同一个状况最多让 PMO 试 2 次，还没解决就告诉人类，只说一次。不能无声地停在那里，也不能反复烧 token。
	 * 没试成的不算数：做到一半人类说话了，或者模型服务断了。已经问了人类，就等他回答。work 做这件事，返回那次会话。
	 */
	#nag(key, message, kind, work) {
		const { hub } = this, last = hub.get('nag'), count = last?.key === key ? last.count : 0, mark = (n) => hub.tx(() => hub.set('nag', { key, count: n }));
		if (count > 2) return;
		if (count === 2) { hub.tx(() => { mark(3); hub.chat.notice('stalled', message); }); return; }
		this.#start('pmo', async (signal) => {
			const asked = this.#asked();
			let tried = true;
			try { tried = (await work(signal)).ended !== 'down'; } finally {
				if (tried && !signal.aborted) { const waiting = this.#asked() > asked; mark(waiting ? 3 : count + 1); if (waiting) hub.tx(() => hub.set('asked', [])); }
			}
		}, { kind });
	}

	/** 还有目标没闭环，但没有任何东西能推进，返回原因。正在等人类、等模型服务恢复的不算。 */
	#stalled(agents, qas) {
		const { hub } = this, open = hub.list('goals', { state: 'open' });
		if (open.length === 0 || hub.pendingProposal() || this.#verifying || [...this.#jobs.keys()].some((name) => name !== 'reap') || [...this.#cool.keys()].some((name) => this.#cold(name))) return [];
		const count = (status) => hub.count('issues', { status }), reasons = [];
		if (count('in_review') > 0 && qas.length > 0) return [];                                          // 等合并的不用看：能合就已经在合了
		const todo = count('open') + count('claimed') + count('changes_requested');
		if (todo > 0 && agents.length > 0) return [];
		if (todo > 0 || (agents.length === 0 && hub.count('wbs', { state: 'planned' }) > 0)) reasons.push(msg('no_engineers'));
		if (count('in_review') > 0) reasons.push(msg('no_reviewers'));
		const blocked = hub.list('issues', { status: 'blocked' }), told = hub.get('told') ?? [], waiting = blocked.filter((row) => told.includes(row.id));
		for (const row of blocked) if (!told.includes(row.id)) reasons.push(msg('task_stuck', { id: row.id, title: row.title }));
		const planned = hub.list('wbs', { state: 'planned' });
		if (planned.some((leaf) => leaf.kind === 'code' && !leaf.setup && leaf.deps.every((id) => hub.leaf(id).state === 'done')) && hub.get('commands_ok') !== true) reasons.push(msg('commands_broken'));
		for (const goal of open) if (hub.count('wbs', { goal: goal.id, state: ['planned', 'published'] }) === 0) reasons.push(msg('goal_idle', { id: goal.id, failing: hub.get('integration_ok') === false }));
		if (reasons.length === 0 && waiting.length === 0) reasons.push(msg('cannot_publish'));            // 兜底：绝不无声地停在那里
		return reasons;
	}

	async #consult(pmo, kind, input, signal) {
		const session = await consult(this.kit, pmo, kind, { chat: this.hub.chat.conversation(30), ...input }, signal);
		if (session.ended === 'down') this.#down('pmo', session.error);
		return session;
	}

	/**
	 * 回应人类：一次只处理排在最前面的一句，答完再处理下一句。note：没有人在问，是程序要它把事情做完。
	 * 人类挑了排着队的一句说“马上送”，下一步就送进这次会话（steer），多半是在改正在处理的这句。没挑的照常排队，会话里看不到。
	 * 会话没有好好说完：开场那句算听过，请他再说一遍；中途送进去的不一定看到了，放回去，宁可答两遍，不能丢。
	 */
	async #talk(pmo, signal, note = '', pending = null) {
		const { hub, repo } = this, offer = (row) => row?.offer ? hub.list('proposals', { id: row.offer })[0] : null;
		const first = note || pending ? [] : this.acceptance.hand(hub.chat.queue().slice(0, 1)), given = [...first], answered = [], asked = this.#asked(), plan = this.#plan();
		let halted = hub.paused === 'human';
		const words = () => {
			const rows = hub.chat.hand(hub.chat.queue().filter((row) => row.now && !hub.get('acceptance_queue')?.[row.id])), before = halted;
			halted = hub.paused === 'human'; given.push(...rows);
			if (rows.length === 0 && halted === before) return null;
			return { text: steerText({ rows, offers: rows.map(offer).filter(Boolean), halted: halted === before ? null : halted, save: this.kit.save }), files: rows.flatMap((row) => row.files ?? []) };
		};
		const tell = (text) => {
			const rows = given.slice(first.length).filter((row) => !row.offer && !answered.includes(row));
			if (rows.length === 0) throw new Refused('The human has not sent you anything since you started, or you have answered it already. Put this into the text you finish with');
			hub.chat.reply(text, rows); answered.push(...rows);
			return 'Sent to the human. Go on with your work and do not repeat this in the text you finish with.';
		};
		const session = await this.#consult(pmo, 'talk', { confirmed: pending ?? offer(first[0]), note, words, tell }, signal);
		if (signal.aborted || session.ended === 'down') { hub.tx(() => hub.chat.unhand(given)); return session; }           // 恢复后再处理
		const done = session.ended === 'done', heard = done ? given : first;
		hub.tx(() => {
			hub.chat.heard(heard); hub.chat.unhand(given);
			// 等到人类发言被实际处理，再重审；这句话本身不代表通过。
			const waiting = hub.get('integration_wait');
			if (done && given.length && this.#asked() === asked && (waiting === true || (waiting?.proposal && !hub.pendingProposal()))) hub.set('integration_wait', false);
			if (given.length > 0 && this.#asked() === asked && (hub.get('asked') || this.#plan() !== plan)) this.#afresh();
			const text = session.text.trim(), cut = done ? '' : render(msg('not_finished', { why: session.error ? clip(session.error, 200, hub.chat.language) : null }), hub.chat.language);
			// 要它马上看的、点了头的，来晚了没赶上：这段话是没看到的时候写的，要说明白，接着就会处理
			const late = done && text && hub.chat.queue().some((row) => (row.now || row.offer) && !given.some((one) => one.id === row.id)) ? render(msg('written_before'), hub.chat.language) : '';
			const said = [late, text, cut].filter(Boolean).join('\n\n');                             // 说到一半断了的，两样都要说，不然人类以为它做完了
			if (said) hub.chat.reply(said, heard.filter((row) => !answered.includes(row)));
		});
		return session;
	}

	/** 只有业务事务能确认事件。中断、异常、尚待判断都必须重新投递，包括同进程内的恢复。 */
	async #drain(type, work) {
		try { await work(); }
		finally { if (this.hub.count('events', { type, state: 'taken' })) this.hub.events.untake(type); }
	}

	async #unblock(pmo, signal) {
		const { hub } = this, stuck = () => [...new Set(ids)].filter((id) => hub.issue(id)?.status === 'blocked');
		const ids = hub.events.take('blocked').map((row) => row.issue);
		if (stuck().length === 0) { hub.events.ack('blocked'); return; }
		hub.tx(() => hub.set('told', (hub.get('told') ?? []).filter((id) => !ids.includes(id))));
		const asked = this.#asked(), tell = (rows) => hub.tx(() => hub.set('told', [...new Set([...(hub.get('told') ?? []).filter((id) => hub.issue(id).status === 'blocked'), ...rows])]));
		const session = await this.#consult(pmo, 'blocked', { issues: stuck() }, signal);
		if (signal.aborted || session.ended === 'down') return;
		hub.tx(() => {
			hub.events.ack('blocked');
			if (this.#asked() > asked) { tell(stuck()); hub.tx(() => hub.set('asked', stuck())); return; }                 // 已经问人类了，等回答
			const tries = hub.get('blocked_tries') ?? {};
			for (const id of stuck()) {
				tries[id] = (tries[id] ?? 0) + 1;
				if (tries[id] < 2) hub.events.emit('blocked', id);
				else { delete tries[id]; tell([id]); hub.chat.notice('stalled', msg('task_needs_you', { id, title: hub.issue(id).title, last: clip(hub.talk(id, hub.chat.language).at(-1)?.body ?? '', 600, hub.chat.language) }), id); }
			}
			hub.set('blocked_tries', tries);
		});
	}

	async #integrate(pmo, signal) {
		const { hub, repo } = this;
		const reviewed = await this.#seeMain();
		await this.#watchRules();
		const rules = hub.get('rules_changed') ?? [];
		const issues = [...new Set(hub.events.take('closed').map((row) => row.issue))].filter(Boolean);
		const basis = () => JSON.stringify([hub.commands, hub.list('goals').map(({ id, text, at, state }) => [id, text, at, state]), hub.agreements.live, this.#rules()]);
		const before = basis(), leaves = new Set(hub.list('wbs').map(row => row.id));
		// 测试和审查绑定同一主分支提交。耗时的检查过程中可能已有别的任务合入。
		const stale = () => signal.aborted || hub.paused || hub.get('acceptance_queue') || hub.get('integration_wait') || hub.events.has('closed') || hub.unappliedProposal() || before !== basis();
		const checkReview = async () => {
			if (signal.aborted || reviewed !== await repo.head() || stale()) throw new Refused('This integration review is out of date. Stop and let the program review the current version');
		};
		const final = !hub.count('wbs', { state:['planned','published'] });
		const integration = await this.ci.integration(signal, reviewed, final);
		if (signal.aborted || reviewed !== await repo.head() || stale()) return;
		hub.tx(() => {
			hub.set('integration_ok', integration.ok);
			const rule = contract(hub);
			if (rule && (!integration.ok || !final)) hub.set('acceptance_signoff', null);
			if (rule && final) hub.set('acceptance_result', { sha:reviewed, revision:rule.id, ok:integration.ok, detail:integration.ok ? integration.evidence : clip(integration.output, 3000) });
		});
		const session = await this.#consult(pmo, 'integrate', { issues, rules, checkReview, integration: { ...integration, log: logText(await repo.log()) } }, signal);
		if (session.ended === 'down' || signal.aborted || reviewed !== await repo.head() || stale()) return;
		// 事件办完、目标关闭、交付回复和交付信号是一件事。断电后要么重新审查，要么完整保留结果。
		hub.tx(() => {
			// 已经补了工作就等它关闭。文字、空答复和失败的 save_wbs 均不代表通过。
			const added = hub.list('wbs').some(row => !leaves.has(row.id));
			const missing = integration.ok && !added && !session.approval;
			if (session.ended !== 'done' || missing) {
				const tries = (hub.get('integrate_tries') ?? 0) + 1;
				hub.set('integrate_tries', tries >= 3 ? 0 : tries);
				if (tries < 3) return;
				hub.set('integration_wait', true);
				const fallback = session.ended === 'done' ? 'nothing_integrated' : 'session_limit';
				hub.chat.notice('stalled', msg('integration_needs_you', { why: session.error ? clip(session.error, 300, hub.chat.language) : msg(fallback) }));
				return;
			}
			hub.set('integrate_tries', 0);
			hub.set('rules_changed', (hub.get('rules_changed') ?? []).filter((file) => !rules.includes(file)));
			hub.events.ack('closed');
			if (!integration.ok || added || !session.approval || (!final && contract(hub))) return;
			const mismatch = this.ci.pins(repo.root);
			if (mismatch) { hub.set('acceptance_signoff', null); hub.set('integration_ok', false); hub.set('acceptance_result', { sha:reviewed, revision:contract(hub).id, ok:false, detail:mismatch }); hub.chat.notice('stalled', mismatch); return; }
			if (this.acceptance.needsSignoff(reviewed, before, session)) return;
			const closed = hub.closeGoals();
			if (closed.length === 0) return;
			const left = hub.count('goals', { state: 'open' }), use = hub.runs.usage();
			const text = left > 0 ? msg('goals_done', { goals: closed.map(({ id, text }) => ({ id, text })), left })
				: msg('all_done', { summary: session.approval, tasks: hub.count('issues', { result: 'done' }), sessions: use.sessions, tokens: use.input + use.output, cached: use.cached });
			hub.chat.reply(text);
			if (left === 0) hub.chat.notice('delivered', msg('delivered'));
		});
	}
}
