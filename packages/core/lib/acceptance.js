/** 人类验收和 PMO 的项目命令是两本账。只从宿主送进来的原话取声明，角色没有写入或批准入口。 */
import { createHash } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { parseAcceptance } from './acceptance-text.js';
import { pinFiles, verifyFiles } from './acceptance-proof.js';
import { msg, render, acceptanceLabels } from './messages.js';
import { actionOf, change, clearRules, decision } from './acceptance-names.js';
import { Refused } from '#hub';
import { nothing } from './questions.js';
const distinct = rows => [...new Set(rows)];
export const contract = hub => hub.get('human_acceptance');
const fingerprint = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// 明确指定外部脚本时同时固定脚本内容。数据文件请逐项列出，不扫描同目录或执行命令来猜依赖。
function scripts(checks) {
	const paths = [];
	for (const { command } of checks) {
		if (!/^(?:node|python3?|ruby|bash|sh|pwsh)(?:\.exe)?\s/i.test(command)) continue;
		const args = command.match(/"[^"\n]*"|'[^'\n]*'|[^\s]+/g) ?? [];
		for (const arg of args.slice(1)) {
			if (['-e','--eval','-c','-p','--print'].includes(arg)) break;
			const value = arg.replace(/^(["'])(.*)\1$/, '$2');
			if (isAbsolute(value) && !/[$`%]/.test(value)) paths.push(value);
		}
	}
	return paths;
}

/** 必须能复核最终要执行的完整命令，而不是模型写的摘要。 */
export function describeContract(rule, language = 'en') {
	if (!rule) return '';
	const labels = acceptanceLabels[language] ?? acceptanceLabels.en, list = [];
	for (const item of rule.points ?? []) {
		const line = `[${item.goal}] ${item.expect} — ${item.verify}`;
		if (!rule.criteria.includes(line)) list.push(line);
	}
	for (const { command, stage, minPassed } of rule.checks) {
		const when = labels[stage];
		list.push(`[${when}${minPassed ? `, minPassed=${minPassed}` : ''}] ${command}`);
	}
	for (const { path, sha256 } of rule.files) list.push(`[${labels.read} SHA-256 ${sha256}] ${path}`);
	for (const line of rule.criteria) list.push(`[${labels.manual}] ${line}`);
	return list.join('\n');
}

export function humanRules(hub) {
	const rule = contract(hub);
	return rule ? `# Human acceptance rules #${rule.id}\nThese are independent of project and task checks. They cannot be replaced, waived or edited by team members. The program runs the commands. Keep the protected files unchanged. Only the human can sign off manual criteria.\n${describeContract(rule)}` : '';
}

export class Acceptance {
	constructor(hub, root, refuse) { Object.assign(this, { hub, root, refuse }); }
	/** PMO 只起草。提案、展示给人类的原文和待确认清单在同一事务写入。 */
	draft(proposal, goals, points = []) {
		const { hub } = this, current = contract(hub), language = hub.chat.language;
		const ids = new Set(goals.map(goal => goal.id.trim()));
		if (!ids.size && !points.length) { hub.set('acceptance_draft', null); return ''; }
		if (ids.size !== goals.length) throw new Refused('Use a unique id for each goal');
		for (const id of ids) if (!points.some(point => point.goal === id)) throw new Refused(`Draft acceptance for ${id} first: what the person should see and how to verify it. Do not ask them to write tests`);
		const items = points.map(({ goal, expect, verify, command, minPassed }, i) => {
			if (!ids.has(goal)) throw new Refused(`Acceptance item ${i + 1} must refer to a goal in this proposal`);
			if (expect.trim() === verify.trim() || expect === command || verify === command) throw new Refused('Describe the observable outcome and the verification steps separately in plain language');
			if (command && (nothing(command) || /[\r\n\0\u202a-\u202e\u2066-\u2069]/u.test(command))) throw new Refused('Use a single visible command, or omit command for human sign-off');
			if (minPassed !== undefined && (!command || !Number.isSafeInteger(minPassed) || minPassed < 1)) throw new Refused('minPassed requires a command and a positive test count');
			return render(msg('acceptance_item', { n:i+1, goal, expect, verify, command:command && `${command}${minPassed ? ` [minPassed=${minPassed}]` : ''}` }), language);
		});
		const checks = points.filter(row => row.command).map(({ command, minPassed }) => ({ command, stage:'delivery', ...(minPassed ? { minPassed } : {}) }));
		const requested = hub.get('acceptance_requested') ?? [];
		const criteria = [...requested, ...points.filter(row => !row.command).map(row => `[${row.goal}] ${row.expect} — ${row.verify}`)];
		// 不按模型提供的路径去读取项目之外的文件。外部验收材料只能由人类直接指定。
		if (scripts(checks).length) throw new Refused('Use a project-relative command. External check scripts must be supplied by the human; do not repeat existing checks');
		const preview = [render(msg('acceptance_draft', { items:items.join('\n') }), language)];
		if (requested.length) preview.push(render(msg('acceptance_original', { items:requested.join('\n') }),language));
		if (current) preview.push(render(msg('acceptance_existing',{id:current.id,items:describeContract(current, language)}),language));
		const text = preview.join('\n\n');
		hub.set('acceptance_draft', { proposal, points, checks, criteria, text });
		return text;
	}
	pending(id) {
		const draft = this.hub.get('acceptance_draft');
		return draft && draft.proposal === id ? draft : null;
	}
	/** 只在核心核实实际人类回复之后调用，和提案确认同生效。已锁定的检查只能增加。 */
	confirm(id, said) {
		const { hub } = this, draft = this.pending(id), prior = contract(hub);
		hub.confirm(id);
		if (!draft) return;
		const checks = [...(prior?.checks ?? [])];
		for (const item of draft.checks) if (!checks.some(c => c.command === item.command && c.minPassed === item.minPassed)) checks.push(item);
		hub.set('human_acceptance', { id:said, said, checks, files:prior?.files ?? [],
			points:[...(prior?.points ?? []), ...draft.points.map(point => ({ ...point, proposal:id }))],
			criteria:distinct([...(prior?.criteria ?? []), ...draft.criteria]) });
		hub.set('acceptance_draft', null); hub.set('acceptance_requested', null); hub.set('acceptance_signoff', null); hub.set('acceptance_result', null);
	}
	/** 不在普通聊天记录上事后扫描：附注、引用、已完成的历史和定时器不能成为命令。 */
	receive(text, files, note, { now, ref, direct = true } = {}) {
		if (!direct) return null;
		const { hub } = this, raw = text.trim(), control = decision.exec(raw);
		if (control) {
			if (files.length || note) return null;
			hub.tx(() => {
				const said = hub.chat.hear(text, 'done', [], { ref });
				const reply = this.#decide(actionOf(control[1].toLowerCase()), Number(control[2]), said);
				hub.chat.reply(reply, [{ id: said }]);
			});
			return 'heard';
		}
		const match = change.exec(raw), body = match ? raw.slice(match[0].length) : text;
		const parsed = parseAcceptance(body);
		if (!parsed && !match) return null;
		const clear = match && clearRules.test(match[1]);
		const request = parsed ?? { checks: [], files: [], criteria: [], errors: [] };
		if (clear ? body.trim() : !parsed) request.errors.push('Clear requires an empty body. Replace requires a new declaration.');
		const ahead = hub.chat.unheard().length;
		hub.tx(() => {
			const id = hub.chat.hear([text, note].filter(Boolean).join('\n'), 'new', files, { now, ref });
			const queue = hub.get('acceptance_queue') ?? {};
			queue[id] = { request, replace: match ? Number(match[2]) : null };
			hub.set('acceptance_queue', queue);
		});
		return ahead && !now ? 'queued' : 'heard';
	}
	#retireDraft() {
		const old = this.hub.pendingProposal();
		if (old && this.pending(old.id)) { this.hub.dismiss(old.id); this.hub.set('acceptance_draft', null); }
	}
	/** 首次需求里的纯文字不执行任何命令，和初稿一起确认。只有实际交给 PMO 后才纳入，撤回过的不算。 */
	hand(rows) {
		const { hub } = this;
		return hub.tx(() => {
			const given = hub.chat.hand(rows), queue = hub.get('acceptance_queue');
			if (!queue) return given;
			for (const { id } of given) if (queue[id]?.withPlan) {
				this.#retireDraft();
				hub.set('acceptance_requested', distinct([...(hub.get('acceptance_requested') ?? []), ...queue[id].request.criteria]));
				delete queue[id];
				hub.set('acceptance_queue', Object.keys(queue).length ? queue : null);
			}
			return given;
		});
	}
	/** 只预览已经轮到的声明。未确认前不向模型投递，撤回不产生新规则。 */
	prepare() {
		const { hub } = this, queue = hub.get('acceptance_queue');
		if (!queue) return false;
		const live = hub.chat.queue(), pending = hub.get('acceptance_pending');
		for (const key of Object.keys(queue)) if (!live.some(row => row.id === Number(key))) delete queue[key];
		const first = live[0]?.id, id = pending && queue[pending.id] ? pending.id : first;
		if (pending && id === pending.id) return true;
		const { request, replace } = queue[id] ?? {};
		if (request && replace === null && !request.errors.length && !request.files.length && !request.checks.length && !hub.count('goals')) {
			queue[id].withPlan = true;
			hub.set('acceptance_queue',queue);
			return false;
		}
		hub.tx(() => {
			hub.set('acceptance_queue', Object.keys(queue).length ? queue : null);
			if (!request) { if (pending) hub.set('acceptance_pending', null); return; }
			const current = contract(hub), base = replace === null ? current : null;
			const errors = [...request.errors];
			if (replace !== null && current?.id !== replace) errors.push('The acceptance revision to be replaced is not current.');
			const rule = { id, points:base?.points ?? [], checks: [...(base?.checks ?? []), ...request.checks], files: [...(base?.files ?? [])], criteria: distinct([...(base?.criteria ?? []), ...request.criteria]) };
			if (!errors.length) try {
				const paths = distinct([...request.files, ...scripts(request.checks)]);
				for (const file of pinFiles(this.root, paths, this.refuse)) if (!rule.files.some(item => item.path === file.path)) rule.files.push(file);
			} catch (error) { errors.push(error.message); }
			const language = hub.chat.language;
			const body = errors.length ? msg('acceptance_invalid', { id, why: errors.join('\n') }) : msg('acceptance_preview', { id, previous: current?.id ?? 0, replacing: replace !== null, lines: describeContract(rule, language) });
			hub.chat.notice('question', body);
			hub.set('acceptance_pending', { id, previous:current?.id, rule: errors.length ? null : rule, notice: hub.list('notices').at(-1).id });
		});
		return Boolean(request);
	}
	#decide(action, id, said) {
		const { hub } = this, pending = hub.get('acceptance_pending'), queue = hub.get('acceptance_queue');
		if (action === 'sign') {
			const result = hub.get('acceptance_signoff');
			if (queue || !result || result.id !== id || result.said) return msg('acceptance_stale');
			hub.set('acceptance_signoff', { ...result, said }); hub.events.emit('closed');
			return msg('acceptance_recheck');
		}
		if (!queue?.[id] || pending?.id !== id || !hub.count('chat',{ id, who:'human', state:'new' })) return msg('acceptance_stale');
		const discard = action === 'discard';
		if (discard) hub.chat.withdraw(id);
		else {
			if (!pending.rule) return msg('acceptance_stale');
			if (pending.previous !== contract(hub)?.id) return msg('acceptance_invalid', {id, why:render(msg('acceptance_stale'),hub.chat.language)});
			const why = verifyFiles(this.root, this.root, pending.rule.files, this.refuse);
			if (why) return msg('acceptance_invalid', { id, why });
			hub.set('human_acceptance', { ...pending.rule, said });
			// 原提案里展示的是旧验收条件，不能再拿旧按钮确认。
			this.#retireDraft();
			hub.set('acceptance_signoff', null); hub.set('acceptance_result', null);
			if (hub.count('goals',{state:'open'}) && hub.count('issues',{status:'closed'})) hub.events.emit('closed');
		}
		delete queue[id]; hub.set('acceptance_queue', Object.keys(queue).length ? queue : null);
		hub.set('acceptance_pending', null);
		return msg(discard ? 'acceptance_discarded' : 'acceptance_active', { id });
	}
	/** 机器检查和 PMO 审查通过后才出签收单。签收只用于这一次成果，不能代替重新检查。 */
	needsSignoff(sha, basis, session) {
		const { hub } = this, rule = contract(hub);
		if (!rule?.criteria.length || !hub.count('goals',{state:'open'})) return false;
		if (hub.count('wbs',{state:['planned','published']})) return true;
		const key = fingerprint([sha, basis, rule, hub.list('wbs'), hub.list('issues').map(r=>[r.id,r.head,r.result,r.epoch])]);
		const last = hub.get('acceptance_signoff');
		if (last?.key === key) return !last.said;
		hub.chat.notice('question', msg('acceptance_sign', { id:session.runId, sha:sha.slice(0,12), summary:session.approval, criteria:rule.criteria.join('\n') }));
		hub.set('acceptance_signoff', { key, id:session.runId, notice:hub.list('notices').at(-1).id });
		return true;
	}
}
