/**
 * 总调度：谁该干活由任务中心的状态决定，全部是程序。模型会话只在有活时启动。
 * tick 是同步的：读状态、续租、发布、领取、投递，然后把活交给各自的异步任务。任务结束或状态变化都会再触发一次。
 */
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { Ci } from './ci.js';
import { loadConfig } from './config.js';
import { Hub, Refused } from './hub.js';
import { lacking, params, solve } from './loop.js';
import { memoryTools } from './memory.js';
import { msg, Problem, render } from './messages.js';
import { Gate, limiter } from './proc.js';
import { changesText, projectRulesText, rulesText, standingText, systemPrompt } from './prompts.js';
import { inspect, Repo } from './repo.js';
import { Team } from './team.js';
import { consult, review } from './roles.js';
import { clip } from './score.js';
import { approval, resuming, stopping } from './words.js';

/** 提案刚弹出来，几秒钟之内的一句“好”，多半是在回答上一句话，人类还没看到提案。 */
const GLANCE = 3_000;
const why = (error) => error?.what ?? error?.message ?? String(error);

export class Engine {
	#jobs = new Map();          // 名字 → { controller, promise, 附加信息 }
	#cool = new Map();          // 名字 → 什么时候可以再试
	#errors = new Map();
	#ruleNews = [];         // 看到过的改动，会话记着自己听到第几次
	#timer = null;
	#queued = false;
	#ticking = false;
	#stopped = true;
	#closed = false;
	#verifying = null;
	#outage = '';

	/**
	 * roster()：{ pmo, agents, qas }，每个成员 { name, models: [{provider, model, reasoningEffort}] }，models 从弱到强。配置里给角色指定了模型的，以配置为准。
	 * held()：宿主暂时不允许开新会话（内存紧张、正在更新）时返回 true，正在做的照常做完。
	 * session(spec)：开一次模型会话，返回 { ended, text, steps, input, output, error }。
	 * library：宿主里的资料，都只读。transcript(ref) 一次会话的经过，pages() 技能和 MCP，path(附件) 附件在本机的路径。
	 * language：人类还没说过话时，用哪种语言和他说话。说过话以后，看他用的是哪种。
	 * changed()：任务库有变化，界面该重新读了。
	 */
	static async open({ root, main, home, session, library = {}, roster, config, language, now = Date.now, log = () => {}, held = () => false, changed = () => {} }) {
		const probe = await inspect(root, main || undefined);
		if (!probe.ready) throw Object.assign(new Problem(probe.what), { code: probe.code });
		const rules = config ?? loadConfig(root, home), repo = new Repo(root, main ?? probe.main);
		const hub = new Hub(join(root, '.ai-team', 'hub.db'), rules, now);
		const engine = new Engine({ hub, repo, config: rules, session, library, roster, now, log, held, changed });
		await repo.cleanup();
		hub.recover();
		if (language && hub.get('language') !== language) hub.tx(() => hub.set('language', language));
		if (!hub.get('known')) hub.tx(() => hub.set('known', ''));
		if (hub.get('known') === '') { const head = await repo.head(); hub.tx(() => hub.set('known', head)); }
		engine.kit.team.ensure();
		return engine;
	}

	constructor({ hub, repo, config, session, library, roster, now, log, held, changed }) {
		Object.assign(this, { hub, repo, config, now, log, held });
		const using = (role) => (member) => ({ ...member, models: config.roles[role].models ?? member.models });
		this.roster = () => { const { pmo, agents, qas } = roster(); return { pmo: pmo ? using('pmo')(pmo) : null, agents: agents.map(using('agent')), qas: qas.map(using('qa')) }; };
		this.gate = new Gate();
		this.ci = new Ci({ hub, repo, gate: this.gate, config, log });
		this.runSession = session;
		this.slots = limiter(config.max_sessions);
		this.kit = {
			hub, repo, config, ci: this.ci, team: new Team({ dir: repo.dir, hub, log }), ruleFiles: () => hub.get('rule_files') ?? ['AGENTS.md'], library: { transcript: async () => [], pages: async () => [], path: () => undefined, standing: () => [], ...library },
			check: (dir, issue, options) => this.ci.check(dir, issue, options),
			session: (spec) => this.#session(spec),
			ensureIgnored: () => this.#ensureIgnored(),
			verifyCommands: () => this.verifyCommands(),
			steady: (name) => this.#errors.delete(name),                       // 这一次没出错，之前出错的次数不再算连续
			accept: (said) => this.#accept(said),
		};
		hub.onChange = () => { if (!this.#ticking) this.kick(); changed(); };
	}

	start() {
		if (!this.#stopped) return this;
		this.#stopped = false;
		const every = Math.min(this.config.poll_seconds * 1000, this.config.lease_minutes * 20_000);
		const look = () => this.#seeMain().then(() => this.#watchRules()).then(() => this.#catchUp()).catch((error) => { if (!this.#stopped) this.#fail('main', error); });
		this.#timer = setInterval(() => { void look(); this.kick(); }, every);
		this.#timer.unref?.();
		void look();                                                          // 上次断电时主目录可能只更新了一半
		this.kick();
		return this;
	}
	/** 停工：放下所有在跑的活，任务库还能读。归档的项目停在这一步。 */
	async rest() {
		this.#stopped = true;
		clearInterval(this.#timer);
		this.#timer = null;
		for (const job of this.#jobs.values()) job.controller.abort();
		while (this.#jobs.size > 0) await Promise.allSettled([...this.#jobs.values()].map((job) => job.promise));
	}
	async stop() {
		if (this.#closed) return;
		await this.rest();
		this.#closed = true;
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
			this.hub.tx(() => this.hub.set('outage', this.now()));
			this.hub.notice('down', msg('model_down', { why: reason && clip(reason, 300, this.hub.language), minutes: this.config.retry_minutes }));
		}
		this.#cool.set(name, this.now() + wait);
		this.log({ ev: 'core.model.down', name });
		this.#wake(wait);
	}

	/** 每个会话都要遵守的：团队守则，加上人类在界面上写的常驻指令。 */
	#rules() { return [this.kit.team.text, standingText(this.kit.library.standing())].filter(Boolean).join('\n\n'); }
	/**
	 * 所有会话的统一入口：并发上限、系统提示词、共享记忆、用量记录。工具出错交还给模型，不让整个会话崩掉。
	 * spec.since：写开场消息时共识到第几条。之后的变化边做边告诉它，交付和下结论之前必须看过；返回的 seen 是它看到第几条。
	 */
	async #session(spec) {
		const { hub, repo } = this, extra = this.config.roles[spec.role]?.prompt;
		const run = async () => {
			if (spec.signal?.aborted) return { ended: 'aborted', text: '' };
			let rules = this.#rules(), heard = this.#ruleNews.length;
			const late = spec.issue ? await repo.rules(this.kit.ruleFiles(), [`HEAD...${repo.main}`], spec.cwd) : [], brief = late.length > 0 ? `${spec.brief}\n\n## Project rules\n${projectRulesText(late)}` : spec.brief;
			const id = hub.recordStart({ issue: spec.issue, role: spec.role, member: spec.member, model: spec.model?.model, kind: spec.kind }), started = Date.now(), told = [];
			let seen = spec.since ?? hub.live, result;
			const news = () => {
				const parts = [], now = this.#rules();
				if (now !== rules) { rules = now; parts.push(rulesText(now)); }
				if (spec.issue) {                                                 // PMO 自己就是定共识的人；它在主目录里，项目规则由宿主更新
					const fresh = this.#ruleNews.slice(heard).flat(), rows = hub.changes(hub.issue(spec.issue), seen);
					heard = this.#ruleNews.length; seen = hub.live;
					if (fresh.length > 0) parts.push(`Notice from the program: ${projectRulesText(fresh)}`);
					if (rows.length > 0) parts.push(changesText(hub, rows, spec.role));
				}
				told.push(...parts);
				return parts.join('\n\n');
			};
			const again = { name: 'read_task', description: 'Get the full text of this task again, together with everything the program has told you since the session started. Only for when the earlier conversation was replaced by a summary and you can no longer see your opening message. As long as you can see it, this returns the same text, so there is no need to call it.', parameters: params({}), run: () => [brief, ...told].join('\n\n') };
			const tools = [...spec.tools, again, ...memoryTools(this.kit, { role: spec.role, member: spec.member, issue: spec.issue, run: id })].map((tool) => ({ ...tool, run: (args) => this.#call(tool, args ?? {}, spec, news) }));
			try { result = await this.runSession({ ...spec, patience: this.config.retry_minutes * 60_000, title: render(spec.title, hub.language), brief, tools, news, begun: (ref) => hub.recordRef(id, ref), loaded: (names) => this.#learn(names), system: systemPrompt(spec.role, { rules, commands: hub.commands, extra }) }); }
			catch (error) { result = { ended: 'error', text: '', error: error?.message ?? String(error) }; }
			hub.recordEnd(id, { steps: result.steps, input: result.input, output: result.output, cached: result.cached, ms: Date.now() - started, outcome: result.ended, text: result.text });
			if (result.ended === 'down') this.#outage = result.error;
			else if (result.steps > 0 && hub.get('outage')) hub.tx(() => hub.set('outage', null));
			return { text: '', ...result, seen };
		};
		return spec.role === 'pmo' ? run() : this.slots(run);           // PMO 要随时能回应人类，不排队
	}
	async #call(tool, args, spec, news) {
		const { hub } = this;
		// 模型在文字里写了没转义的双引号，文字会断在那里，后面的内容全丢，整份却仍然是合法的 JSON。宿主不检查，只能在这里查
		const lost = lacking(tool.parameters, args);
		if (lost.length > 0) { this.log({ ev: 'core.tool.args', tool: tool.name, issue: spec.issue, lost }); return `Not carried out: ${lost.join(', ')} ${lost.length === 1 ? 'is' : 'are'} missing. Fill in what is missing and submit the whole call again. Inside a text, write double quotes as \\" or use “ ” instead; otherwise everything after them is lost.`; }
		if (tool.final) {                                                     // 交付、下结论之前，会话中途变了的共识必须看过
			const text = news(), clash = spec.role === 'agent' && tool.name !== 'give_up' ? hub.outdated(spec.issue) : [];
			if (text) return `${tool.name} was not carried out yet. ${text}\nCompare your work with this, then call it again.`;
			if (clash.length > 0) return `This cannot be handed in. ${render(msg('outdated', { rows: clash }))}\nTo cancel your own, call record_agreement with kind cancel and its number in replaces.`;
		}
		try { return await tool.run(args); }
		catch (error) { this.log({ ev: 'core.tool.fail', tool: tool.name, issue: spec.issue, message: error?.message ?? String(error) }); return `${error instanceof Refused ? 'Refused' : 'Failed'}: ${error?.message ?? error}`; }
	}

	// ---------------------------------------------------------------- 一次调度
	#tick() {
		const { hub } = this, { pmo, agents, qas } = this.roster();
		this.#dropStale();
		hub.sweep();
		const names = new Set(agents.map((agent) => agent.name));
		for (const row of hub.all('select name from agents')) if (!names.has(row.name)) hub.offline(row.name);

		// 先全部登记在线，再发布和领取，产能才算得对
		for (const agent of agents) hub.myWork(agent.name);
		if (this.held()) return;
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

		if (!hub.paused && !this.#cold('merge') && hub.count("select count(*) n from issues where status='merging'") > 0) this.#start('merge', (signal) => this.#merge(signal));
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
	async #review(qa, issue, signal) {
		try {
			const result = await review(this.kit, qa, issue, signal);
			this.log({ ev: 'core.review', issue: issue.id, qa: qa.name, result });
			if (result === 'down') this.#down(`qa:${qa.name}`, this.#outage);
		} catch (error) {
			this.hub.undispatch(qa.name, issue.id);
			if (signal.aborted || (this.#errors.get(`qa:${qa.name}`) ?? 0) + 1 < 3) throw error;
			this.log({ ev: 'core.review.fail', issue: issue.id, qa: qa.name, message: error?.message ?? String(error) });
			this.hub.unreviewed(issue.id, msg('review_failed', { why: why(error) }));
		}
	}

	// ---------------------------------------------------------------- 主分支
	/** 先记下要去哪，再动主分支：更新到一半断电，或者另一处正好在看主分支，都认得出是自己提交的。 */
	#advancing(sha) { this.hub.tx(() => this.hub.set('advancing', sha)); }
	async #ensureIgnored() {
		if (this.hub.get('ignored')) return;
		await this.#seeMain();
		const to = await this.repo.ignoreSelf((sha) => this.#advancing(sha));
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
	/** 主分支上的项目规则变了：正在做的人下一步就要知道，PMO 要回头看做完的任务。停机期间改的，重新打开后也算。 */
	async #watchRules() {
		const { hub, repo } = this, head = await repo.head(), from = hub.get('rules_head');
		if (this.#stopped || head === from) return;
		const rows = from ? await repo.rules(this.kit.ruleFiles(), [from, head]).catch(() => []) : [];      // 历史被改写，旧的提交可能已经不在了
		if (this.#stopped || hub.get('rules_head') !== from) return;          // 两处同时来看，只算一次
		hub.tx(() => hub.set('rules_head', head));
		if (rows.length === 0) return;
		this.#ruleNews.push(rows);
		hub.tx(() => hub.set('rules_changed', [...new Set([...(hub.get('rules_changed') ?? []), ...rows.map((row) => `${row.file}${row.text === null ? ' (deleted)' : ''}`)])]));
	}
	/** 主分支上出现不是系统合并的提交：不阻塞，记下来交给 PMO 审查，并重新确认项目命令还能用。 */
	async #seeMain(head) {
		const now = head ?? await this.repo.head(), known = this.hub.get('known');
		if (this.#stopped || now === known || !known) return now;
		if (this.hub.get('advancing') === now) { this.hub.tx(() => this.hub.set('known', now)); return now; }
		const log = await this.repo.log(known).catch(() => 'The history was rewritten');
		if (this.#stopped || this.hub.get('known') !== known) return now;
		this.hub.outsideCommit(log);
		this.hub.tx(() => { this.hub.set('known', now); if (this.hub.commands) this.hub.set('commands_ok', null); });
		this.log({ ev: 'core.main.outside', log });
		return now;
	}
	async #merge(signal) {
		const { hub, repo } = this;
		const issue = hub.one("select * from issues where status='merging' order by updated_at,id limit 1");
		if (!issue || hub.paused || hub.held(issue.id)) return;
		const from = await this.#seeMain(), trial = await this.ci.trial(issue, from, signal);
		const now = hub.issue(issue.id);
		if (signal.aborted || hub.paused || now.status !== 'merging' || now.head !== issue.head || hub.held(issue.id)) return;
		if (!trial.ok) { hub.sendBack(issue.id, trial.why, false); return; }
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
			if (kept.length > 0) hub.notice('kept', msg('files_kept', { files: kept }));
		} catch (error) {
			if (this.#stopped) return;
			this.log({ ev: 'core.catchup.fail', message: error?.message ?? String(error) });
			if (hub.get('stale')) return;
			hub.tx(() => hub.set('stale', true));
			hub.notice('stale', msg('folder_behind', { why: why(error), lock: join(repo.root, '.git', 'index.lock') }));
		}
	}
	#gone() {
		const dir = join(this.repo.dir, 'wt');
		return (existsSync(dir) ? readdirSync(dir) : []).map((name) => Number(/^issue-(\d+)$/.exec(name)?.[1])).filter((id) => id && !this.#jobs.has(`issue:${id}`) && this.hub.issue(id)?.status === 'closed');
	}
	async #reap(ids) { for (const id of ids) await this.repo.close(id, { keepBranch: this.hub.issue(id).result === 'void' }); }

	// ---------------------------------------------------------------- 人类
	/**
	 * 人类的每句话都从这里进来。听得明白的“停、继续、同意提案”由程序直接执行，其余交给 PMO。讨论和提问不暂停系统。
	 * 一句话里还说了别的：停和继续马上生效，话也交给 PMO；算不算同意，要由 PMO 读完再定（accept_proposal）。
	 * note 是宿主附带的说明，比如点了谁的名，只给 PMO 看，不参与判断。
	 */
	say(text, files = [], note = '') {
		const { hub } = this, pending = hub.pendingProposal(), stop = stopping(text), yes = approval(text), go = resuming(text), only = files.length === 0;
		const hear = (done) => { hub.hear([text, note].filter(Boolean).join('\n'), done ? 'done' : 'new', files); if (!done) this.#attend(); };
		if (stop && !(stop.wait && this.#idling())) { hear(stop.whole && only); this.halt(); return 'paused'; }
		if (pending && yes?.whole && only && (yes.id ?? pending.id) === pending.id && (yes.sure || this.#answering(pending))) {
			hear(true); this.confirm(pending.id);
			if (hub.paused === 'human') { if (go) this.proceed(); else hub.reply(msg('still_halted')); }
			return 'confirmed';
		}
		if (go && hub.paused === 'human') { hear(go.whole && only); this.proceed(); return 'resumed'; }
		hear(false);
		return 'heard';
	}
	/** 放下手上的审查先回应人类，事件放回去稍后重做。正在回应人类的不打断。 */
	#attend() { const job = this.#jobs.get('pmo'); if (job && job.kind !== 'talk') job.controller.abort(); }
	/** 人类还没回答的一句问话：提案、提问，或者 PMO 的回复里带着问号。 */
	#question() {
		for (const row of this.hub.conversation(20).reverse()) {
			if (row.who === 'human') return null;
			if (row.kind === 'question' || (row.kind === 'proposal' && row.state === 'pending') || (row.who === 'pmo' && !row.kind && /[?？]/.test(row.text))) return row;
		}
		return null;
	}
	/** “好”“行”“继续”答的是不是这份提案：之后没有再问别的，也过了看得到它的时间。 */
	#answering(pending) { const row = this.#question(); return row?.kind === 'proposal' && row.id === pending.id && this.now() - pending.at >= GLANCE; }
	/** “等一下”不算叫停的时候：正等着人类回话，意思是让我想想；没有要做的事，也没有什么可停。 */
	#idling() { return this.#question() !== null || this.hub.openGoals().length === 0; }
	/** 人类不是单单说一句“同意”，由 PMO 读出来的。是不是人类说的、是不是看到提案以后说的、里面有没有答应的话，由程序核对：PMO 不能替人类答应。 */
	#accept(said) {
		const { hub } = this, pending = hub.pendingProposal(), row = hub.one('select * from chat where id=?', said), no = (text) => { throw new Refused(text); };
		if (!pending) no('No proposal is waiting for an answer');
		if (row?.who !== 'human') no(row ? `chat ${said} was not said by the human` : `There is no chat ${said}`);
		if (row.at < pending.at) no(`The human said that before they saw proposal #${pending.id}`);
		if (!approval(row.text) || stopping(row.text)) no(`chat ${said} does not contain a yes. Ask the human to reply “confirm” if they agree`);
		this.confirm(pending.id);
		return pending.id;
	}
	confirm(id) {
		const row = this.hub.confirm(id);
		this.hub.tx(() => this.hub.set('confirmed', id));
		this.#attend();
		return row;
	}
	halt() { this.hub.pause({ byHuman: true }); this.hub.reply(msg('halted')); }
	proceed() { this.hub.resume({ byHuman: true }); this.hub.reply(msg('resumed')); }

	// ---------------------------------------------------------------- PMO
	#pmo(pmo, agents, qas) {
		if (this.#jobs.has('pmo')) return;
		const { hub } = this, run = (kind, work) => this.#start('pmo', work, { kind });
		const confirmed = hub.get('confirmed');
		if (hub.unheard().length > 0 || confirmed) { run('talk', (signal) => this.#talk(pmo, signal)); return; }
		if (hub.paused === 'goal') { this.#nag('revise', msg('revision_waiting'), () => run('talk', (signal) => this.#talk(pmo, signal, 'The work is still paused for the change of goals. Finish the WBS, then use resume to say what happens to every task that is not closed.'))); return; }
		if (hub.paused) return;
		if (hub.hasEvents('blocked')) { run('blocked', (signal) => this.#unblock(pmo, signal)); return; }
		if (hub.hasEvents('closed') && hub.commands) { run('integrate', (signal) => this.#integrate(pmo, signal)); return; }
		const reasons = this.#stalled(agents, qas);
		if (reasons.length > 0) this.#nag(`stalled:${hub.count('select coalesce(max(id),0) n from comments')}:${JSON.stringify(reasons)}`, msg('project_stuck', { reasons }), () => run('stalled', async (signal) => {
			const asked = this.#asked();
			await this.#consult(pmo, 'stalled', { issues: render(reasons) }, signal);
			if (this.#asked() > asked) hub.tx(() => { hub.set('nag', { ...hub.get('nag'), count: 3 }); hub.set('asked', []); });        // 已经问人类了，等回答
		}));
	}

	#asked() { return this.hub.count("select count(*) n from notices where kind in ('question','proposal')"); }
	/** 计划有没有真的改动，看这个，不看 PMO 怎么说。 */
	#plan() { const { hub } = this; return JSON.stringify([hub.all('select * from wbs order by id'), hub.get('commands'), hub.paused]); }

	/** 人类回答过了，或者发话之后计划改了：如果还停着就是新情况，重新催，不能当成已经说过。 */
	#afresh() {
		const { hub } = this, asked = hub.get('asked') ?? [];
		hub.tx(() => { hub.set('nag', null); hub.set('asked', null); hub.set('told', (hub.get('told') ?? []).filter((id) => !asked.includes(id))); });
	}

	/** 同一个状况最多让 PMO 试 2 次，还没解决就告诉人类，只说一次。不能无声地停在那里，也不能反复烧 token。 */
	#nag(key, message, again) {
		const last = this.hub.get('nag'), count = last?.key === key ? last.count : 0;
		if (count > 2) return;
		this.hub.tx(() => this.hub.set('nag', { key, count: count + 1 }));
		if (count < 2) again();
		else this.hub.notice('stalled', message);
	}

	/** 还有目标没闭环，但没有任何东西能推进，返回原因。正在等人类、等模型服务恢复的不算。 */
	#stalled(agents, qas) {
		const { hub } = this, open = hub.openGoals();
		if (open.length === 0 || hub.pendingProposal() || this.#verifying || [...this.#jobs.keys()].some((name) => name !== 'reap') || [...this.#cool.keys()].some((name) => this.#cold(name))) return [];
		const count = (status) => hub.count('select count(*) n from issues where status=?', status), reasons = [];
		if (count('merging') > 0 || (count('in_review') > 0 && qas.length > 0)) return [];
		const todo = count('open') + count('claimed') + count('changes_requested');
		if (todo > 0 && agents.length > 0) return [];
		if (todo > 0 || (agents.length === 0 && hub.count("select count(*) n from wbs where state='planned'") > 0)) reasons.push(msg('no_engineers'));
		if (count('in_review') > 0) reasons.push(msg('no_reviewers'));
		const blocked = hub.all("select id,title from issues where status='blocked'"), told = hub.get('told') ?? [], waiting = blocked.filter((row) => told.includes(row.id));
		for (const row of blocked) if (!told.includes(row.id)) reasons.push(msg('task_stuck', { id: row.id, title: row.title }));
		const planned = hub.all("select * from wbs where state='planned'");
		if (planned.some((leaf) => leaf.kind === 'code' && !leaf.setup && leaf.deps.every((id) => hub.leaf(id).state === 'done')) && hub.get('commands_ok') !== true) reasons.push(msg('commands_broken'));
		for (const goal of open) if (hub.count("select count(*) n from wbs where goal=? and state in ('planned','published')", goal.id) === 0) reasons.push(msg('goal_idle', { id: goal.id, failing: hub.get('integration_ok') === false }));
		if (reasons.length === 0 && waiting.length === 0) reasons.push(msg('cannot_publish'));            // 兜底：绝不无声地停在那里
		return reasons;
	}

	async #consult(pmo, kind, input, signal) {
		const session = await consult(this.kit, pmo, kind, { chat: this.hub.conversation(30), ...input }, signal);
		if (session.ended === 'down') this.#down('pmo', session.error);
		return session;
	}

	async #talk(pmo, signal, note) {
		const { hub } = this, news = hub.unheard(), last = news.at(-1)?.id ?? 0, id = hub.get('confirmed'), asked = this.#asked(), plan = this.#plan();
		const confirmed = id ? hub.one('select * from proposals where id=?', id) : null, chat = hub.conversation(30);
		if (note) chat.push({ who: 'program', text: note });
		const session = await this.#consult(pmo, 'talk', { chat, confirmed }, signal);
		if (signal.aborted) return;
		if (session.ended === 'down') return;                                // 话还留着，恢复后再处理
		hub.tx(() => { hub.heard(last); if (hub.get('confirmed') === id) hub.set('confirmed', null); });
		if ((news.length > 0 || confirmed) && this.#asked() === asked && (hub.get('asked') || this.#plan() !== plan)) this.#afresh();
		const cut = session.ended === 'done' ? '' : render(msg('not_finished', { why: session.error ? clip(session.error, 200, hub.language) : null }), hub.language);
		const said = [session.text.trim(), cut].filter(Boolean).join('\n\n');            // 说到一半断了的，两样都要说，不然人类以为它做完了
		if (said) hub.reply(said);
	}

	async #unblock(pmo, signal) {
		const { hub } = this, stuck = () => [...new Set(ids)].filter((id) => hub.issue(id)?.status === 'blocked');
		const ids = hub.take('blocked').map((row) => row.issue);
		if (stuck().length === 0) { hub.ack('blocked'); return; }
		hub.tx(() => hub.set('told', (hub.get('told') ?? []).filter((id) => !ids.includes(id))));
		const asked = this.#asked(), tell = (rows) => hub.tx(() => hub.set('told', [...new Set([...(hub.get('told') ?? []).filter((id) => hub.issue(id).status === 'blocked'), ...rows])]));
		const session = await this.#consult(pmo, 'blocked', { issues: stuck() }, signal);
		if (signal.aborted || session.ended === 'down') { hub.untake('blocked'); return; }
		hub.ack('blocked');
		if (this.#asked() > asked) { tell(stuck()); hub.tx(() => hub.set('asked', stuck())); return; }                 // 已经问人类了，等回答
		const tries = hub.get('blocked_tries') ?? {};
		for (const id of stuck()) {
			tries[id] = (tries[id] ?? 0) + 1;
			if (tries[id] < 2) hub.wakeBlocked(id);
			else { delete tries[id]; tell([id]); hub.notice('stalled', msg('task_needs_you', { id, title: hub.issue(id).title, last: clip(hub.talk(id, hub.language).at(-1)?.body ?? '', 600, hub.language) }), id); }
		}
		hub.tx(() => hub.set('blocked_tries', tries));
	}

	async #integrate(pmo, signal) {
		const { hub, repo } = this;
		await this.#seeMain();
		await this.#watchRules();
		const rules = hub.get('rules_changed') ?? [];
		const issues = [...new Set(hub.take('closed').map((row) => row.issue))].filter(Boolean);
		const integration = await this.ci.integration(signal);
		if (signal.aborted) { this.#untake('closed'); return; }
		hub.tx(() => hub.set('integration_ok', integration.ok));
		const session = await this.#consult(pmo, 'integrate', { issues, rules, integration: { ...integration, log: await repo.log() } }, signal);
		if (signal.aborted || session.ended === 'down') { this.#untake('closed'); return; }
		const failed = session.ended !== 'done';
		if (failed) {
			const tries = (hub.get('integrate_tries') ?? 0) + 1;
			hub.tx(() => hub.set('integrate_tries', tries >= 3 ? 0 : tries));
			if (tries < 3) { this.#untake('closed'); return; }
			hub.ack('closed');
			hub.notice('stalled', msg('integration_needs_you', { why: session.error ? clip(session.error, 300, hub.language) : msg('session_limit') }));
			return;
		}
		hub.tx(() => { hub.set('integrate_tries', 0); hub.set('rules_changed', (hub.get('rules_changed') ?? []).filter((file) => !rules.includes(file))); });
		hub.ack('closed');
		if (!integration.ok) return;
		const closed = hub.closeGoals();
		if (closed.length === 0) return;
		const left = hub.openGoals().length, use = hub.one('select count(*) n, coalesce(sum(input+output),0) tokens, coalesce(sum(cached),0) cached from runs');
		const text = left > 0 ? msg('goals_done', { goals: closed.map(({ id, text }) => ({ id, text })), left })
			: msg('all_done', { summary: session.text.trim(), tasks: hub.count("select count(*) n from issues where result='done'"), sessions: use.n, tokens: use.tokens, cached: use.cached });
		hub.reply(text);
		if (left === 0) hub.notice('delivered', msg('delivered'));
	}
	#untake(type) { if (!this.#stopped) this.hub.untake(type); }
}
