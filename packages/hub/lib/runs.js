/** 开过的会话：谁、为了哪条任务、用了多少、最后说了什么。 */
const textOf = (value) => typeof value === 'string' ? value.trim() || null : null;

export class Runs {
	#store;
	constructor(store) { this.#store = store; }

	/** 会话一开始就登记：做到一半断电，后来的人也知道有过这一次，能去看它做了什么。@returns 编号 */
	start({ role, member, kind, issue = null, model = null }) {
		const store = this.#store;
		return store.tx(() => Number(store.run("insert into runs(issue,epoch,role,member,model,kind,steps,input,output,cached,ms,outcome,at) values(?,?,?,?,?,?,0,0,0,0,0,'running',?)",
			issue, (issue && store.one('select epoch from issues where id=?', issue)?.epoch) ?? 0, role, member, model, kind, store.now()).lastInsertRowid));
	}
	/** 会话在宿主那里的编号，以后凭它去看经过。 */
	ref(id, ref) { this.#store.tx(() => this.#store.run('update runs set ref=? where id=?', ref, id)); }
	end(id, row) { this.#store.tx(() => this.#store.run('update runs set steps=?,input=?,output=?,cached=?,ms=?,outcome=?,text=? where id=?', row.steps ?? 0, row.input ?? 0, row.output ?? 0, row.cached ?? 0, row.ms ?? 0, row.outcome, textOf(row.text), id)); }
	/** 问过模型的一道选择题：不算会话，只记用量。 */
	choice({ role = 'pmo', member, model, ...row }) { this.#store.tx(() => this.end(this.start({ role, member, model, kind: 'decide' }), row)); }

	/** 开过的会话，新的在前，选择题不算。except 是自己这一次。 */
	all(except = null) { return this.#store.all("select * from runs where kind is not 'decide' and id is not ? order by id desc", except); }
	/** 每个成员正在跑的会话和最近的一次，新的在前：显示谁在忙，点开看做了什么。 */
	latest() { return this.#store.all("select member, ref, at, outcome='running' running from runs where ref is not null and (outcome='running' or id in (select max(id) from runs where ref is not null group by member)) order by id desc"); }
	/** 正在跑的有几次。 */
	get busy() { return this.#store.count("select count(*) n from runs where outcome='running'"); }
	/** 总共用了多少，选择题也算在内。 */
	usage() { const { n, input, output, cached } = this.#store.one('select count(*) n, coalesce(sum(input),0) input, coalesce(sum(output),0) output, coalesce(sum(cached),0) cached from runs'); return { sessions: n, input, output, cached }; }
}
