/** 运行项目命令：检查一个目录、登记命令时的试跑、试合并。结果只看命令，不看模型怎么说。 */
import { parseTests } from './counters.js';
import { contract } from './acceptance.js';
import { judgeHumanCheck, verifyFiles } from './acceptance-proof.js';
import { msg } from './messages.js';
import { sh } from './proc.js';
import { clip, describe, firstOf, lostTests, summarize } from './score.js';
import { nothing } from './questions.js';

/** 没有这一步的，登记时写“none”“无”。 */
const real = (command) => typeof command === 'string' && !nothing(command);

export class Ci {
	/** refuse(目录, 命令)：不许跑的，返回理由。 */
	constructor({ hub, repo, gate, config, refuse, log = () => {} }) { Object.assign(this, { hub, repo, gate, config, refuse, log }); }

	async run(dir, command, { slot = 0, signal, exclusive = false, revision = contract(this.hub)?.id } = {}) {
		// 可能排队等待其他检查结束。取得执行权后，紧挨着启动进程核验版本、路径、文件内容。
		const work = () => {
			const no = revision !== contract(this.hub)?.id ? 'Acceptance rules changed before execution' : this.refuse(dir, command) || this.pins(dir);
			if (no) return { ok:false, code:126, output:no, timedOut:false, ms:0 };
			return sh(dir, command, { env: { AI_TEAM_SLOT: String(slot) }, timeoutMs: this.config.command_minutes * 60_000, signal });
		};
		const row = await (exclusive ? this.gate.exclusive(work) : this.gate.shared(work));
		this.log({ ev: 'core.command', command, ok: row.ok, ms: row.ms, exclusive });
		return row;
	}

	pins(dir, rule = contract(this.hub)) {
		return rule?.files.length ? verifyFiles(this.repo.root, dir, rule.files, this.acceptance.refuse) : null;
	}

	/** 只以本次实际运行结果为准。清单既不从项目命令推导，也不受 setup 或测试删减声明影响。 */
	async #human(dir, rule, check, options) {
		const result = await this.run(dir, check.command, { ...options, revision:rule.id });
		const why = judgeHumanCheck(check, result) || this.pins(dir, rule);
		return { kind:'check', command:check.command, ok:!why, output:why ? `${why}\n${result.output}` : result.output };
	}

	/** 不能把 PMO 或另一条验收命令临时改过的目录当作交付证据。每条都从同一提交单独检出。 */
	async #isolated(sha, rule, checks, signal) {
		const evidence = [], { build } = this.hub.commands;
		for (const check of checks) {
			const row = await this.repo.temp(sha, async copy => {
				const { dir } = copy, options = { signal, exclusive:true };
				let why = this.pins(dir, rule);
				if (why) return { ok:false, output:why };
				if (real(build)) {
					let ready;
					await copy.contained(async () => { ready = await this.run(dir, build, options); why = this.pins(dir, rule); });
					if (why || !ready.ok) return { ok:false, output:why || ready.output };
				}
				return this.#human(dir, rule, check, options);
			});
			if (!row.ok || signal?.aborted) return { ok:false, output:`Human acceptance #${rule.id}: ${check.command}\n${row.output}` };
			const { passed, failed } = parseTests(row.output);
			evidence.push(`PASS ${check.command}${passed === null ? '' : ` (passed=${passed} failed=${failed ?? 0})`}`);
		}
		return { ok:true, evidence:evidence.join('\n') };
	}

	/** 构建、测试、这条任务的验收命令，依次运行。构建不过就不往下跑。 */
	async check(copy, issue, { conflicts = [], signal, exclusive = false, slot = issue.id } = {}) {
		const open = copy.markers(conflicts);
		if (open.length > 0) return summarize([{ kind: 'conflict', names: open, output: `These files still contain conflict markers: ${open.join(', ')}` }]);
		const { build, test } = this.hub.commands, rows = [], rule = contract(this.hub);
		const broken = () => {
			const why = this.pins(copy.dir, rule);
			if (why) rows.push({ kind:'check', command:'Verify protected acceptance files', ok:false, output:why });
			return Boolean(why);
		};
		if (broken()) return summarize(rows);
		// 量的是什么内容，提交的就是什么内容：命令生成的锁文件、构建产物不能混进成果，也不能让 QA 误以为是工程师交的
		const made = await copy.contained(async () => {
			for (const [kind, command] of [['build', build], ['test', test], ...issue.checks.map((value) => ['check', value])]) {
				if (!real(command)) continue;
				const row = await this.run(copy.dir, command, { slot, signal, exclusive });
				rows.push({ kind, command, ok: row.ok, output: row.output });
				if ((kind === 'build' && !row.ok) || broken() || signal?.aborted) return;
			}
		});
		// 撤销项目命令和任务命令对工作树的临时改写以后，才检查要合入的原件。
		for (const check of rule?.checks ?? []) {
			if (check.stage !== 'merge') continue;
			if (signal?.aborted || rows.some(row => !row.ok)) break;
			await copy.contained(async () => { rows.push(await this.#human(copy.dir, rule, check, { signal, slot, exclusive })); });
		}
		return { ...summarize(rows), ...(made.length > 0 ? { made: made.slice(0, 10), extra: made.length } : {}) };
	}

	/** QA 和合并前的把关：检查全过，而且测试没有比主分支少（声明过的除外）。 */
	async judge(copy, issue, options = {}) {
		const total = this.hub.get('main_tests'), score = await this.#confirm(copy, issue, options), lost = score.pass ? lostTests({ total }, score) : 0;
		if (lost === 0 || this.hub.allowsLostTests(this.hub.issue(issue.id))) return score;
		return { ...score, pass: false, failed: lost, lost, output: '' };
	}

	/** 失败时独占重跑一次。单独跑能过，算环境冲突：不打回 Agent，记下来交给 PMO 修测试。 */
	async #confirm(copy, issue, options) {
		const first = await this.check(copy, issue, options);
		if (first.pass || options.signal?.aborted) return first;
		const again = await this.check(copy, issue, { ...options, exclusive: true });
		if (again.pass) {
			const names = firstOf(first.names, 5).join(', ') || clip(first.output, 80);
			this.hub.tx(() => this.hub.set('flaky', [...new Set([...(this.hub.get('flaky') ?? []), names])].slice(-10)));
		}
		return again;
	}

	/** 登记的命令必须在全新目录里能跑通，而且 3 份测试同时跑也能过。 */
	async verify(signal) {
		const { build, test, integration } = this.hub.commands, steps = [['build', build], ['test', test], ['integration test', integration]].filter(([, command]) => real(command));
		let uncounted = false;                                      // 测试跑过了，却读不出有几个
		const alone = await this.repo.temp(null, async ({ dir }) => {
			for (const [name, command] of steps) {
				const row = await this.run(dir, command, { signal });
				if (name === 'test') {                          // 没通过也要记下总数：修测试的任务同样不能靠删测试过关
					const { total } = summarize([{ kind: 'test', command, ok: true, output: row.output }]);
					if (total !== null) this.hub.tx(() => this.hub.set('main_tests', total)); else uncounted = true;
				}
				if (!row.ok) return `The ${name} command failed (${command}):\n${clip(row.output, 1500)}`;
			}
			return '';
		});
		if (alone || !real(test)) return { ok: !alone, detail: alone };
		const rows = await Promise.all([1, 2, 3].map((slot) => this.repo.temp(null, async ({ dir }) => {
			for (const command of [build, test].filter(real)) {
				const row = await this.run(dir, command, { slot, signal });
				if (!row.ok) return `${command}\n${clip(row.output, 600)}`;
			}
			return '';
		})));
		const bad = rows.filter(Boolean);
		return bad.length === 0 ? { ok: true, detail: '', uncounted } : { ok: false, detail: `The tests pass when run alone, but ${bad.length} of 3 copies running at the same time failed, so the tests get in each other's way:\n${bad[0]}` };
	}

	/** 在临时目录里试合并并跑检查。这时主分支还没有变，中途断电也不会留下坏代码。 */
	async trial(issue, from, signal) {
		return this.repo.temp(from, async (copy) => {
			const rows = await copy.merge(issue.head, `issue ${issue.id}: ${issue.title}`);
			if (rows.length > 0) return { ok: false, why: msg('conflict', { files: rows.map((row) => row.file) }) };
			const score = await this.judge(copy, issue, { signal });
			if (!score.pass) return { ok:false, why:msg('failed_merged', { score:describe(score), output:clip(score.output, 3000) }) };
			const sha = await copy.head(), rule = contract(this.hub);
			if (rule) {
				const checked = await this.#isolated(sha, rule, rule.checks.filter(c => c.stage === 'merge'), signal);
				if (!checked.ok) return { ok:false, why:clip(checked.output, 3000) };
			}
			return { ok:true, sha, total:score.total };
		});
	}

	async integration(signal, ref = null, final = true) {
		const rule = contract(this.hub);
		if (!rule || !final) return this.#projectIntegration(signal, ref);
		const sha = ref ?? await this.repo.head(), result = await this.#projectIntegration(signal, sha);
		if (!result.ok || signal?.aborted) return result;
		if (rule.files.length && !rule.checks.length) {
			const why = await this.repo.temp(sha, copy => this.pins(copy.dir, rule));
			if (why) return { ok:false, output:why };
		}
		const checked = await this.#isolated(sha, rule, rule.checks, signal);
		return checked.ok ? { ...result, evidence:checked.evidence } : checked;
	}

	#projectIntegration(signal, ref) {
		const command = this.hub.commands.integration;
		if (!real(command)) return Promise.resolve({ ok: true, output: '' });
		return this.repo.temp(ref, async ({ dir }) => {
			const { build } = this.hub.commands;
			for (const exclusive of [false, true]) {
				const ready = real(build) ? await this.run(dir, build, { signal, exclusive }) : { ok: true };
				const row = ready.ok ? await this.run(dir, command, { signal, exclusive }) : ready;
				if (row.ok || exclusive || signal?.aborted) return { ok: row.ok, output: row.output };
			}
		});
	}
}
