/**
 * 共用的记忆。散在各处的记录（任务、决定、对话、会话、文档……）用一个入口查：填编号看一份，填关键词找遍全部，两样都填只在那一份里找。
 * 原件一直在各自的主人那里，看原文总是现取的。这里只有一份索引，用来找；每次找之前先看一遍来源，变了的才重新抄。
 */
import { leading, search, split, spot, terms } from './find.js';
import { contents, found, LINES, mentions, whole, within } from './say.js';
import { alike } from './similar.js';
import { Sources } from './sources.js';
import { Rebuilt, Store } from './store.js';
import { tidy } from './text.js';

/** 字面上有三成是一样的，才算可能在说同一件事。 */
const NEAR = 0.3;
/** 一份记录是什么：编号、标题、作不作数、最前面的一段。 */
const brief = (record) => ({ id: record.id, title: record.title, flag: record.flag ?? null, lead: leading(record) });

export class Memory {
	#store; #sources; #list; #set;

	constructor(file, { sources, vectors = null, index = null, save = null, room = 30_000, patience = 10_000, trouble = () => {} }) {
		const embed = vectors?.embed; this.#store = new Store(file, { model: embed ? vectors.model ?? '' : null, trouble }); this.#sources = new Sources(this.#store, { sources, embed, patience, trouble }); this.#list = sources; this.#set = { embed, index, save, room, trouble };
	}
	/** 正在查的会收到一个错误，说已经关了。 */
	async close() { this.#sources.close(); this.#store.close(); }
	/** 现在就更新索引，向量也算完。平时不用叫：找的时候会自己更新，只是不等向量。 */
	async sync() { await this.#sure(() => this.#sources.fresh()); if (this.#set.embed) await this.#sources.learn(); }
	/** 做到一半索引换了新的，就从头再来。不会没完没了：索引最多换几次，再出错就不换了。 */
	async #sure(work) { for (;;) try { return await work(); } catch (error) { if (!(error instanceof Rebuilt)) throw error; } }

	/** 给模型用的那一个工具。skip：不要这几份，比如它自己正在写的这一份。 */
	async read({ id, find } = {}, { skip = [] } = {}) {
		const key = tidy(id).replace(/^[「“"'`]+|[」”"'`]+$/g, ''), asked = tidy(find);
		if (!key && !asked) return this.#hand('index', await this.#index());
		const hit = key ? await this.#sources.open(key) : null; if (hit) return this.#hand(`${hit.record.id} ${asked}`, await this.#show(hit, asked));
		const missing = `There is no record with the id “${key}”.`, kin = asked ? null : await this.#sources.kin(key); if (kin) return this.#hand(key, `${missing} These are the ones there are:\n\n${await this.#show(kin, '')}`);
		const text = asked || key, { named, only, ...result } = await this.#sure(() => this.#find(text, skip, LINES)), rows = named.map(({ record: one }) => brief(one));
		if (only) return this.#hand(only.record.id, `${await this.#show(only, '')}${mentions(result.rows, result.records)}`);              // 要找的就是一个编号：直接打开它，再列出谁提到过
		if (!key) return this.#hand(text, found(text, split(text), { named: rows, ...result }));
		return this.#hand(text, `${missing}${rows.length + result.rows.length + result.close.length > 0 ? ` Searching for it instead: ${found(text, split(text), { named: rows, ...result })}` : `\n\n${await this.#index()}`}`);        // 把关键词填进了 id：直接按关键词找，省得再来一次
	}
	/** 一份记录的全文，或者里面含有这些词的几段。 */
	async #show({ source, record }, asked) {
		let more = [], bad = null; try { more = await this.#sources.load({ source, record }); } catch (error) { bad = error; }
		const parts = [...(record.parts ?? []), ...more].filter((part) => part?.text);
		return `${asked ? within(record, parts, asked, split(asked)) : record.view ? await record.view(more, bad) : whole(record, parts)}${bad ? `\n\nThe rest cannot be read: ${bad.message ?? bad}` : ''}`;
	}

	/** 找遍全部，结果是数据，给界面用。 */
	async search(find, { skip = [], most = 40 } = {}) { const { named, only, ...result } = await this.#sure(() => this.#find(tidy(find), skip, most)); return { named: named.map(({ record }) => brief(record)), ...result }; }
	/** 点了名的记录单独列出来，剩下的词拿去找；全是编号，就找哪里提到过它们。only：要找的就是一个编号，别的什么都没写。 */
	async #find(text, skip, most) {
		const { live, lost } = await this.#sources.fresh(), vector = await this.#sources.vector(text), { rows, said, rest } = this.#sources.mentioned(terms(text), live), named = rows.filter((row) => !skip.includes(row.record.id));
		const result = this.#store.view(() => search(this.#store, live, { asked: [...new Set(rest.length > 0 ? rest : said)], vector, skip: [...skip, ...named.map((row) => row.record.id)], most }));
		return { named, only: rest.length === 0 && named.length === 1 ? named[0] : null, ...result, lost };
	}

	/** 要照做的内容里，哪些可能已经说过这件事。 */
	similar(text, { skip = [] } = {}) { return this.#sure(() => this.#alike(text, skip)); }
	async #alike(text, skip) {
		const { live } = await this.#sources.fresh(), rows = this.#store.rules().map((row) => ({ ...row, record: live.get(row.place)?.record })).filter(({ record }) => record && !skip.includes(record.id));
		return alike(text, rows, NEAR).map(({ record, at, line, text: said, score }) => ({ id: record.id, at: spot({ at, line, text: said }), line, text: said, score }));
	}

	async #index() { return this.#set.index ? this.#set.index() : contents(await Promise.all(this.#list.map(async (source) => ({ name: source.name, ...await this.#sources.records(source).then((records) => ({ records }), (error) => ({ records: [], error })) })))); }
	/** 太长的存成文件，写明在哪；没有地方存，就只给开头。 */
	#hand(name, text) {
		const { save, room, trouble } = this.#set; if (text.length <= room) return text;
		let rest = ' Give both id and find to see a certain part of it.'; if (save) try { rest = ` The full text is in ${save(['memory', ...name.match(/[\p{L}\p{N}]+/gu) ?? []].join('-').slice(0, 60), text)}`; } catch (error) { trouble('save', error); }
		return `${text.slice(0, room)}\n…\n(${text.length - room} more characters.${rest})`;
	}
}
