/** 任务身上发生的、要有人去处理的事。取走以后要么办完，要么放回去；断电时没办完的，下次还在。 */
export class Events {
	#store;
	constructor(store) { this.#store = store; }

	/** issue 是 0：和哪条任务都没关系。 */
	emit(type, issue = 0) { this.#store.tx(() => this.#store.run('insert into events(type,issue) values(?,?)', type, issue)); }
	/** 有没有还没取走的。 */
	has(type) { return this.#store.count("select count(*) n from events where type=? and state='new'", type) > 0; }
	take(type) { return this.#store.tx(() => { const rows = this.#store.all("select id, type, issue from events where type=? and state='new' order by id", type); this.#store.run("update events set state='taken' where type=? and state='new'", type); return rows; }); }
	/** 办完了。 */
	ack(type) { this.#store.tx(() => this.#store.run("update events set state='done' where type=? and state='taken'", type)); }
	/** 没办成，放回去。 */
	untake(type) { this.#store.tx(() => this.#store.run("update events set state='new' where type=? and state='taken'", type)); }
}
