/** 项目的仓库。git 的事都归 git 库（#git），这里只有团队自己的约定：东西放在哪、叫什么，要让人类和模型看到的怎么说。 */
import { Repo } from '#git';
import { msg } from './messages.js';

const OURS = { home: '.ai-team', label: 'issue' };
/** 说得成人类那种语言的原因。git 库以后多出来的，用它自己的说法。 */
const KNOWN = new Set(['no_folder', 'no_git', 'no_identity', 'no_repo', 'no_commit', 'too_wide', 'not_top', 'unusable', 'no_main', 'main_gone', 'main_elsewhere']);

/** 能不能在这里开工。不能的话，code 是原因的代号，what 是说给人类听的话。main：配置里写明的主分支。 */
export async function inspect(root, main) {
	const probe = await Repo.inspect(root, { ...OURS, main: main || undefined });
	return probe.ready ? probe : { ...probe, what: KNOWN.has(probe.code) ? msg(probe.code, { ...probe, root, name: main }) : probe.why };
}
/** 建仓库会提交哪些文件，先给人类看。 */
export const preview = (root) => Repo.preview(root, OURS);
export const create = (root) => Repo.create(root, OURS);
export const open = (root, main, options) => new Repo(root, { ...OURS, main, ...options });

export const logText = (rows) => rows.map((row) => `${row.short} ${row.title}`).join('\n');

/**
 * 项目规则（各级目录里叫 names 的文件）从 from 到 to 改了哪些，现在是什么内容，删掉的 text 是 null。
 * 宿主只按会话所在的目录加载它们，任务分支落后于主分支时，成员看到的是旧的。
 */
export async function rulesSince(repo, names, from, to = undefined) {
	const ours = ([file]) => names.some((name) => `/${file}`.toLowerCase().endsWith(`/${name.toLowerCase()}`)), [old, now] = (await Promise.all([repo.files(from), repo.files(to)])).map((files) => new Map([...files].filter(ours)));
	const files = [...new Set([...old.keys(), ...now.keys()])].filter((file) => old.get(file) !== now.get(file)).sort(), texts = await repo.read(files, to);
	return files.map((file, n) => ({ file, text: texts[n] }));
}

/** 文档按标题切成一节一节，写明标题和从第几行起。代码块里的 # 不是标题。 */
export function sections(text) {
	const rows = []; let code = false;
	for (const [n, line] of text.split(/\r?\n/).entries()) {
		if (/^\s*(?:```|~~~)/.test(line)) code = !code;
		const title = code ? null : /^#{1,6}[ \t]+(.*?)[ \t#]*$/.exec(line);
		if (title || rows.length === 0) rows.push({ at: title?.[1] ?? '', line: n + 1, lines: [] });
		rows.at(-1).lines.push(line);
	}
	return rows.map(({ at, line, lines }) => ({ at, line, text: lines.join('\n').trimEnd() })).filter((row) => row.text.trim());
}

/** 当成文档的文件。 */
const DOC = /\.(?:md|mdx|markdown|txt|rst|adoc)$/i;
/** 主分支上的文档。只看主分支：没合并的内容还没有审查过。 */
export class Docs {
	#repo; #texts = new Map();                     // 内容编号 → 内容：编号没变，就不用再读
	constructor(repo) { this.#repo = repo; }
	/** @returns {Promise<{ file: string, title: string, text: string }[]>} */
	async all() {
		const files = [...await this.#repo.files()].filter(([file]) => DOC.test(file)), fresh = files.filter(([, id]) => !this.#texts.has(id)), texts = await this.#repo.read(fresh.map(([file]) => file));
		this.#texts = new Map(files.map(([, id]) => [id, this.#texts.get(id) ?? texts[fresh.findIndex((row) => row[1] === id)] ?? '']));
		return files.map(([file, id]) => { const text = this.#texts.get(id); return { file, title: /^#+[ \t]*(.*)$/m.exec(text)?.[1].trim() ?? '', text }; });
	}
	/** 包含任意一个词的每一行，不分大小写。 */
	async find(words) {
		const low = words.map((word) => word.toLowerCase());
		return (await this.all()).flatMap(({ file, text }) => text.split(/\r?\n/).map((line, n) => ({ file, line: n + 1, text: line })).filter((row) => low.some((word) => row.text.toLowerCase().includes(word))));
	}
}
