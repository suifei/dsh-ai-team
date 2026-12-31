/**
 * 共识：全队都要照做的事，补充的需求、设计、约定、查明的事实。目标说做到什么程度算完成，共识说大家约好怎么做。
 * 分量：人类 > PMO > 工程师。只增不改：旧的被取代或取消，原文、原因和是谁定的都留着，来龙去脉查得到。
 * state：draft 工程师在任务里提的，等审查；active 生效；replaced 被取代；void 没有生效过就作废。
 */
import { msg } from './messages.js';
import { refuse } from './store.js';
import { listOf, textOf } from './text.js';

/** 种类。最后一种只用来取消旧的，不带新内容。 */
export const KINDS = ['requirement', 'design', 'convention', 'fact'], CANCEL = 'cancel';
const RANK = { human: 3, pmo: 2, agent: 1 };
/** 谁定的：看的是凭什么定的，不看名字，成员叫什么都行。 */
const authorOf = ({ said, issue }) => said !== null ? 'human' : issue === null ? 'pmo' : 'agent';
export const full = (row) => row && { ...row, author: authorOf(row) };
/** 说的是不是同一件事。 */
const alike = (a, b) => a.kind === CANCEL ? b.kind === CANCEL && a.replaces === b.replaces : a.text === b.text && JSON.stringify(a.applies) === JSON.stringify(b.applies);
/** 一条共识要大家做什么，一句话。 */
const ruleOf = (row) => row.kind === CANCEL ? msg('cancelling', { id: row.replaces }) : row.text;

export class Agreements {
	#store; #hub;
	constructor(store, hub) { this.#store = store; this.#hub = hub; }
	#all(sql, ...args) { return this.#store.all(sql, ...args).map(full); }

	get(id) { return full(this.#store.one('select * from agreements where id=?', id)); }
	/** 现在有效的。给了任务，就只要和它有关的：全项目的、它所属目标的、专门写给它的。 */
	active(issue = null) { return this.#all("select * from agreements where state='active' and kind<>? order by id", CANCEL).filter((row) => !issue || this.#concerns(row, issue)); }
	/** 工程师在这条任务里提的，随产物一起审，任务完成才对全队生效。 */
	drafts(issue) { return this.#all("select * from agreements where issue=? and state='draft' order by id", issue); }
	/** 生效到第几条了。编号按提出的先后排，工程师先提的可能后生效，所以判断新旧只能看生效的先后（live）。 */
	get live() { return this.#store.count('select coalesce(max(live),0) n from agreements'); }
	/** since 之后才有的、和这条任务有关的变化。范围变窄或者取消时，原来受它约束的任务也要知道。这条任务自己提的不算，它是随产物一起审过的。 */
	changes(issue, since) {
		if (since === null || since === undefined) return [];
		const aimed = new Set(this.drafts(issue.id).map((row) => row.replaces));
		return this.#all("select * from agreements where live>? and state='active' order by live", since).filter((row) => row.issue !== issue.id && (this.#affects(row, issue) || this.ancestors(row).some((old) => aimed.has(old.id))));
	}
	#concerns(row, issue) { return row.applies.length === 0 || row.applies.includes(issue.leaf) || row.applies.includes(this.#hub.leaf(issue.leaf)?.goal); }
	#affects(row, issue) { return [row, ...this.ancestors(row)].some((one) => this.#concerns(one, issue)); }
	/** 这一条影响到哪些任务：正在做的要去通知，做完的不会自动改。 */
	touched(row) {
		const rows = this.#hub.list('issues').filter((issue) => issue.result !== 'void' && this.#affects(row, issue));
		return { doing: rows.filter((issue) => issue.status !== 'closed' && issue.status !== 'open'), done: rows.filter((issue) => issue.result === 'done') };
	}
	/** 它取代了谁，谁又取代了更早的谁。 */
	ancestors(row) { const rows = []; for (let old = row; old.replaces !== null;) { old = this.get(old.replaces); rows.push(old); } return rows; }
	/** 谁取代了它。 */
	heir(id) { return full(this.#store.one("select * from agreements where replaces=? and state in ('active','replaced') order by live desc limit 1", id)); }
	/** 这条任务里提的共识要取代的那一条，已经先被别人取代了。这时两条都生效就会互相矛盾，必须重新定。@returns {{id, old, now, rule}[]} */
	outdated(issue) { return this.drafts(issue).filter((row) => row.replaces !== null && this.get(row.replaces).state !== 'active' && !alike(row, this.heir(row.replaces))).map((row) => { const heir = this.heir(row.replaces); return { id: row.id, old: row.replaces, now: heir.id, rule: ruleOf(heir) }; }); }

	/**
	 * 记一条。said：人类在对话里的哪一句。有它才算人类定的，由程序核对，PMO 不能替人类拍板。
	 * PMO 记的马上生效；工程师记的（给了 issue）先是 draft。@returns {{row, again?: boolean}} again：内容完全一样的已经有了，没有重复记
	 */
	record({ kind, text, why, applies, replaces = null, said = null }, { by = 'pmo', issue = null, run = null } = {}) {
		const store = this.#store, cancel = kind === CANCEL, body = cancel ? '' : textOf(text), reason = textOf(why);
		if (!cancel && !KINDS.includes(kind)) refuse(`kind must be one of: ${[...KINDS, CANCEL].join(', ')}`);
		if (cancel && replaces === null) refuse('Say in replaces which agreement to cancel');
		if (!cancel && !body) refuse('text is missing');
		if (!reason) refuse('why is missing');
		return store.tx(() => {
			const scope = [...new Set(listOf(applies, 'applies').map((id) => this.#place(id)))].sort(), quote = said === null ? null : store.one('select * from chat where id=?', said);
			if (said !== null && quote?.who !== 'human') refuse(quote ? `chat ${said} was not said by the human` : `There is no chat ${said}`);
			const who = quote ? 'human' : by, rank = RANK[authorOf({ said, issue })];
			let old = replaces === null ? null : this.get(replaces) ?? refuse(`There is no agreement ${replaces}`);
			const mine = old?.state === 'draft' && old.issue === issue;
			if (old && !mine) {
				if (old.state === 'draft') refuse(`Agreement ${old.id} is still under review in task #${old.issue} and not in force yet. To set something else, just record it; that task will be told`);
				if (old.state !== 'active') { const heir = this.heir(old.id); refuse(heir ? `Agreement ${old.id} no longer applies: ${heir.kind === CANCEL ? 'it was cancelled' : `the current one is agreement ${heir.id}`}` : `Agreement ${old.id} never came into force`); }
				if (cancel && old.kind === CANCEL) refuse(`Agreement ${old.id} is itself a cancellation. To bring the old requirement back, record it again with ${old.id} in replaces`);
				if (rank < RANK[old.author]) refuse(issue === null ? `Agreement ${old.id} was set by the human, and only the human can change it. If they said so, put the number of that chat line in said; if they did not, ask the human first` : `Agreement ${old.id} was set by ${{ human: 'the human', pmo: 'the PMO' }[old.author]}, so you cannot change it. If you think it is wrong, give up this task with your reasons and the PMO will deal with it`);
				if (old.said !== null && said <= old.said) refuse(`Agreement ${old.id} is based on chat ${old.said}. Only something the human said after that can replace it`);
			}
			if (mine) store.run("update agreements set state='void' where id=?", old.id);
			if (mine && cancel) return { row: this.get(old.id) };
			if (mine) old = old.replaces === null ? null : this.get(old.replaces);           // 改的是自己还没生效的那条，它原来要取代谁，新的接着取代谁
			const same = cancel ? undefined : this.#all("select * from agreements where text=? and (state='active' or (state='draft' and issue is ?))", body, issue).find((row) => JSON.stringify(row.applies) === JSON.stringify(scope));
			if (same && RANK[same.author] >= rank) return { row: same, again: true };      // 会话中断后重做，不会记成两条
			const id = Number(store.run('insert into agreements(kind,text,why,applies,by,said,issue,run,replaces,state,at) values(?,?,?,?,?,?,?,?,?,?,?)',
				kind, body, reason, JSON.stringify(cancel ? old.applies : scope), who, said, issue, run, old?.id ?? same?.id ?? null, 'draft', store.now()).lastInsertRowid);
			if (issue === null) this.#activate(id);
			return { row: this.get(id) };
		});
	}
	/** 适用范围：目标编号、计划里的任务编号，或者发布以后的 #5。大小写不分。 */
	#place(id) {
		const same = (row) => row.id.toLowerCase() === id.toLowerCase(), number = /^[#＃]?(\d+)$/.exec(id)?.[1];
		return this.#hub.list('goals').find(same)?.id ?? this.#hub.list('wbs').find(same)?.id ?? (number && this.#hub.issue(Number(number))?.leaf) ?? refuse(`There is no goal or task with the id ${id}`);
	}
	#activate(id) {
		const store = this.#store, row = this.get(id), old = row.replaces === null ? null : this.get(row.replaces), heir = old && old.state !== 'active' ? this.heir(old.id) : null;
		if (heir || (old === null && this.active().some((one) => alike(row, one)))) {              // 两条任务各自提了同样的内容，后一条不用重复生效
			store.run("update agreements set state='void' where id=?", id);
			if (heir && !alike(row, heir)) this.#hub.chat.notice('agreed', msg('agreement_dropped', { id, issue: row.issue, old: old.id, now: heir.id, rule: ruleOf(heir), text: ruleOf(row) }), row.issue);
			return;
		}
		store.run("update agreements set state='active', live=? where id=?", this.live + 1, id);
		if (old) store.run("update agreements set state='replaced' where id=?", old.id);
		this.#hub.chat.notice('agreed', row.kind === CANCEL ? msg('agreement_cancelled', { old: old.id, text: ruleOf(old), why: row.why })
			: msg('agreed', { id, by: row.author, member: row.by, issue: row.issue, scope: row.applies, text: row.text, why: row.why, old: old && { id: old.id, rule: ruleOf(old) } }), row.issue);
	}
	/** 任务有了结果：做成了，它里面提的跟着生效；没做成，作废。只给任务中心自己用。 */
	settle(issue, done) { for (const row of this.drafts(issue)) if (done) this.#activate(row.id); else this.#store.run("update agreements set state='void' where id=?", row.id); }
}
