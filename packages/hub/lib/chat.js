/**
 * 和人类的对话。人类说的话排着队，一次给 PMO 一句，答完再给下一句；要让人类看到的话也从这里出去。
 * state：new 排着队；taken 给了 PMO，还没答完；done 答过了，或者程序当场办了；withdrawn 没轮到就撤回了。
 */
import { pack } from './store.js';

const files = (rows) => rows?.length > 0 ? pack('files', rows) : null;

export class Chat {
	#store; #write; #language; #quiet;
	constructor(store, { write, language, quiet }) { this.#store = store; this.#write = write; this.#language = language; this.#quiet = ['reply', 'proposal', 'agreed', ...quiet]; }

	// ---------------------------------------------------------------- 人类说的
	/**
	 * 人类说了一句。files 是随这句话发来的图片和文件（指向你存的那一份，不是内容）。now：不排队，送进正在跑的会话。
	 * offer：这句话是点头，PMO 照着这份提案做，不用再回答。ref：你自己的编号。@returns 编号
	 */
	hear(text, state = 'new', attached = [], { now = false, offer = null, ref = null } = {}) {
		return this.#store.tx(() => Number(this.#store.run('insert into chat(who,text,state,at,files,now,offer,ref) values(?,?,?,?,?,?,?,?)', 'human', text, state, this.#store.now(), files(attached), Number(now), offer, ref).lastInsertRowid));
	}
	/** 以前在别处说过的话，当背景带进来。写明是谁说的：团队以前的回复不能算成人类的话，不然能拿它当“人类定的”。 */
	recall(who, text, attached = [], at = this.#store.now()) { this.#store.tx(() => this.#store.run("insert into chat(who,text,state,at,files) values(?,?,'done',?,?)", who, text, at, files(attached))); }
	/** 对话里最后一句的编号。 */
	get last() { return this.#store.count('select coalesce(max(id),0) n from chat'); }
	/** 排着队的，按给 PMO 的先后。 */
	queue() { return this.#store.all("select * from chat where state='new' order by now desc, id"); }
	/** 还没答完的：正在处理的在前，排着队的在后。 */
	unheard() { return this.#store.all("select * from chat where state in ('new','taken') order by state desc, now desc, id"); }
	/** 交给 PMO。对话里从这时候起才看得到它。 */
	hand(rows) { if (rows.length > 0) this.#store.tx(() => { const { last } = this; for (const { id } of rows) this.#store.run("update chat set state='taken', taken=?, turn=? where id=? and state='new'", this.#store.now(), last, id); }); return rows; }
	/** 答过了。 */
	heard(rows) { this.#store.tx(() => { for (const { id } of rows) this.#store.run("update chat set state='done' where id=? and state='taken'", id); }); }
	/** 会话没做完，放回去，排在最前面。 */
	unhand(rows) { this.#store.tx(() => { for (const { id } of rows) this.#store.run("update chat set state='new', taken=null, turn=null, now=1 where id=? and state='taken'", id); }); }
	/** 这句话是点头：接着就照提案做，排在最前面。 */
	proceed(id, offer) { this.#store.tx(() => this.#store.run("update chat set state='new', taken=null, turn=null, now=1, offer=? where id=? and state in ('new','taken') and offer is null", offer, id)); }
	/** 人类挑了排着队的一句，要它马上送出去。@returns {boolean} 已经轮到了、撤回了，就是 false */
	sendNow(id) { return this.#store.tx(() => this.#store.run("update chat set now=1 where id=? and state='new'", id).changes > 0); }
	/** 人类撤回还没轮到的一句。点了头的收不回来：提案已经生效了。 */
	withdraw(id) { return this.#store.tx(() => this.#store.run("update chat set state='withdrawn' where id=? and state='new' and offer is null", id).changes > 0); }

	// ---------------------------------------------------------------- 要让人类看到的
	/** 和人类说话用哪种语言。 */
	get language() { return this.#language(this.#store.all("select text from chat where who='human' order by id desc limit 20").map((row) => row.text)); }
	/** 以 PMO 的名义回话。what 是 PMO 写的文字，或者程序的一句话。answers：答的是哪几句。 */
	reply(what, answers = []) { this.#store.tx(() => { const text = this.#write(what, this.language); this.#store.run("insert into chat(who,text,state,at) values('pmo',?,'done',?)", text, this.#store.now()); this.notice('reply', text, null, answers.map((row) => row.ref ?? row.id)); }); }
	/** 要告诉人类的一句话。由你一条一条送到他眼前，送到了才划掉（told）。kind 是哪一类，你自己起名。 */
	notice(kind, what, issue = null, answers = null) { this.#store.tx(() => this.#store.run('insert into notices(kind,text,issue,at,answers) values(?,?,?,?,?)', kind, this.#write(what, this.language), issue, this.#store.now(), answers && pack('answers', answers))); }
	untold() { return this.#store.one('select * from notices where sent=0 order by id limit 1'); }
	told(id) { this.#store.tx(() => this.#store.run('update notices set sent=1 where id=?', id)); }
	/** 这几类通知里，人类还没回过话的：他最后一次开口以后才有的。 */
	unanswered(...kinds) {
		return this.#store.all(`select * from notices where kind in (${kinds.map(() => '?').join(',')}) and at>=(select coalesce(max(at),0) from chat where who='human' and state<>'withdrawn') order by id`, ...kinds);
	}

	// ---------------------------------------------------------------- 整个对话
	/** 双方说的话，加上提案、提问和程序的提醒。后几样不在 chat 里，不合进来的话，PMO 看得到人类的回答，看不到自己问过什么。 */
	#lines(time, turn, where, limit) {
		return this.#store.all(`select id, who, text, at, files, kind, state, fresh from (select id, who, text, at, files, null kind, null state, state='taken' and offer is null fresh, ${time} place, ${turn} turn, 0 seq from chat where ${where}
			union all select id, 'pmo', text, at, null, 'proposal', state, 0, at, 0, 1 from proposals
			union all select id, 'program', text, at, null, kind, null, 0, at, 0, 2 from notices where kind not in (${this.#quiet.map(() => '?').join(',')})) order by place desc, turn desc, seq, id desc limit ?`, ...this.#quiet, limit).reverse();
	}
	/** 给模型看的整个对话。还在排队的看不到，轮到了才出现，排在当时的位置；at 仍然是说的时间。fresh：正等着回答。 */
	conversation(limit = -1) { return this.#lines('coalesce(taken, at)', 'coalesce(turn + 0.5, id)', "state in ('taken','done')", limit); }       // 上一句答完、轮到下一句、答完，可能都在同一毫秒里：照轮到它的时候对话已经到哪一句来排
	/** 人类眼前的对话：说了就在，不管轮到没有。 */
	screen(limit = -1) { return this.#lines('at', 'id', "state<>'withdrawn'", limit); }
}
