/**
 * 一条命令明写着要改哪些文件。
 * 只认看得准的：路径直接写着，或者同一条命令里刚赋给了变量。拿不准的一律放过，认错了会白白耽误成员。
 * 拼出来的、程序里算出来的认不出来，那要靠宿主在系统那一层隔离。
 */
import { homedir, tmpdir } from 'node:os';
import { posix, win32 } from 'node:path';

const TOKEN = /(?<gap>(?:[ \t\r]|\\\r?\n)+)|(?<note>#[^\n]*)|<<-?[ \t]*(?:"(?<a>[^"\n]+)"|'(?<b>[^'\n]+)'|\\?(?<c>[\w.-]+))|(?<same>\d*[<>]&[\d-]+)|(?<to>(?:\d*|&)>[>|&]?)|(?<from>\d*<(?:<<|>)?)|(?<end>[\n;|&()])|"(?<double>(?:[^"\\]|\\[\s\S])*)"|'(?<single>[^']*)'|\\(?<escaped>[\s\S])|(?<plain>[^\s"'\\;|&()<>#]+)/y;

/** 拆成一条条简单的命令 { words, to: 输出到哪些文件, bodies: 跟在后面的整段文字 }，中间夹着 '(' 和 ')'。引号去掉，紧挨着的算一个词。引号没配上的，后面的不看。 */
function split(text, windows) {
	const out = [], waiting = []; let one, word, next = 'words';
	const open = () => { one = { words: [], to: [], from: [], bodies: [] }; out.push(one); }, close = () => { if (word === undefined) return; one[next].push(word); word = undefined; next = 'words'; };
	const inside = (quoted) => windows ? quoted : quoted.replace(/\\([\\"$`]|\n)/g, (_, char) => char === '\n' ? '' : char);
	open(); TOKEN.lastIndex = 0;
	for (let found = TOKEN.exec(text); found; found = TOKEN.exec(text)) {
		const { gap, note, a, b, c, same, to, from, end, double, single, escaped, plain } = found.groups, mark = a ?? b ?? c;
		if (note !== undefined && word !== undefined) { word += '#'; TOKEN.lastIndex = found.index + 1; }           // 词中间的井号不是注释
		else if ((gap ?? note ?? same) !== undefined) close();
		else if (mark !== undefined) { close(); waiting.push([one, mark]); }
		else if ((to ?? from) !== undefined) { close(); next = to === undefined ? 'from' : 'to'; }
		else if (end !== undefined) {
			close(); next = 'words'; if (end === '(' || end === ')') out.push(end); open();
			if (end === '\n') for (const [owner, line] of waiting.splice(0)) {                                          // 整段文字从下一行开始，到只写着记号的那一行为止
				const rest = text.slice(TOKEN.lastIndex), last = new RegExp(`^\\t*${line.replaceAll('.', '\\.')}\\r?$`, 'm').exec(rest);
				owner.bodies.push(rest.slice(0, last?.index)); TOKEN.lastIndex += last ? last.index + last[0].length : rest.length;
			}
		} else word = (word ?? '') + (double !== undefined ? inside(double) : single ?? (escaped === undefined ? plain : windows ? `\\${escaped}` : escaped));
	}
	close();
	return out;
}

/** 写在真正的命令前面的词。 */
const BEFORE = /^(sudo|doas|env|command|exec|time|timeout|nohup|nice|xargs|if|elif|while|until|then|do|else|export|local|readonly|declare|typeset|[!{]|-.*|\d+[smh]?|[A-Za-z_]\w*=[\s\S]*)$/;
const SHELL = /^((ba|z|da|k)?sh|eval|trap)$/, PROGRAM = /^(node|nodejs|deno|bun|tsx|ts-node|python[\d.]*|ruby|perl|php)(\.exe)?$/;
/** 这些命令写到的路径都会改。写成相对路径的数字、权限也算进来，它们都落在自己的目录里，不碍事。 */
const ALL = new Set('rm rmdir unlink shred touch mkdir truncate tee mv chmod chown chgrp chflags remove-item set-content add-content clear-content out-file new-item move-item rename-item del erase rd md move ren'.split(' '));
/** 这些只改最后一个。 */
const LAST = new Set('cp ln install rsync ditto copy-item copy xcopy robocopy'.split(' '));
/** 跟在这些选项后面的，不是要改的文件。 */
const VALUE = { sed: /^-[a-zA-Z]*[ef]$/, perl: /^-[a-zA-Z]*[eE]$/, touch: /^-r$/, truncate: /^-r$/ };

function filesOf(name, args, windows) {
	const files = args.filter((word, n) => word !== '' && !word.startsWith('-') && !(windows && /^\/[a-z]{1,3}(:|$)/i.test(word)) && !VALUE[name]?.test(args[n - 1]));      // Windows 上的 /s /q 是选项
	if (ALL.has(name)) return files;
	if (LAST.has(name)) return files.length > 1 ? files.slice(-1) : [];
	if (name === 'dd') return files.filter((word) => word.startsWith('of=')).map((word) => word.slice(3));
	if (name === 'find' && /(^| )(-delete|-exec(dir)? (rm|mv|chmod|chown|sed) )/.test(args.join(' '))) return args.slice(0, args.findIndex((word) => word.startsWith('-')));
	if ((name === 'sed' || name === 'perl') && args.some((word) => /^-[a-zA-Z]*i|^--in-place/.test(word))) return args.some((word) => VALUE[name].test(word)) ? files : files.slice(1);           // 没写 -e 时，第一个是要做的替换
	return [];
}

const QUOTED = `"(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*'|\`[^\`\\n]*\``;
/** 一个参数：写着的文字，或者变量名；join(root, 'a') 这样的看 root。 */
const ARG = `\\s*(?:(?:\\w+\\.)*(?:join|resolve|Path)\\(\\s*)?(${QUOTED}|[A-Za-z_]\\w*)(?=\\s*[,)])`, FIRST = '\\s*[^,()]+(?:\\([^()]*\\))?\\s*,';
/** 程序里会改文件的函数，括号里圈出来的是改哪个。 */
const CALLS = [
	`\\b(?:writeFile|appendFile|rm|rmdir|unlink|chmod|chown|truncate|mkdir|utimes|rename)(?:Sync)?\\(${ARG}`, `\\bcreateWriteStream\\(${ARG}`, `\\b(?:rename|cp|copyFile|symlink|link)(?:Sync)?\\(${FIRST}${ARG}`,
	`\\bopen(?:Sync)?\\(${ARG}\\s*,\\s*(?:mode\\s*=\\s*)?["'][rb]*[wax+]`, `\\bos\\.(?:remove|removedirs|makedirs|replace)\\(${ARG}`, `\\bshutil\\.(?:rmtree|move)\\(${ARG}`, `\\b(?:os\\.replace|shutil\\.(?:copy\\w*|move))\\(${FIRST}${ARG}`,
	`\\bPath\\(${ARG}\\s*\\)(?:\\s*/\\s*(?:${QUOTED}))*\\)?\\.(?:write_|unlink|rename|replace|chmod|touch|mkdir|rmdir)`, '\\b([A-Za-z_]\\w*)\\.(?:write_text|write_bytes|unlink|touch|rmdir)\\(',
].map((one) => new RegExp(one, 'g'));
const NAMED = new RegExp(`(?<![\\w$.])([A-Za-z_]\\w*)\\s*=\\s*(?:(?:\\w+\\.)?Path\\(\\s*)?(${QUOTED})\\s*\\)?\\s*(?=[;,\\n]|$)`, 'g');

const SAME = ['HOME', 'USERPROFILE'], TEMP = ['TMPDIR', 'TEMP', 'TMP'];
/**
 * @param {string} text 一条命令；program 为真时是一段程序（有的宿主让模型写代码来调工具）
 * @param {string | undefined} dir 在哪个目录里跑。不知道的话，只认绝对路径
 * @returns {string[]} 绝对路径，可能有重复
 */
export function written(text, dir, { program = false, windows = process.platform === 'win32', names = [] } = {}) {
	const { isAbsolute, resolve, basename } = windows ? win32 : posix, out = [], bases = [], known = new Map([...SAME.map((name) => [name, homedir()]), ...TEMP.map((name) => [name, tmpdir()]), ...names]); let base = dir;
	/** 里面的变量都认得，才有值。 */
	const value = (word) => { const all = word.replace(/^~(?=$|[\\/])/, '$HOME').replace(/\$(?:env:)?(\w+)|\$\{(?:env:)?(\w+)(?::?[-=]([^}$]*))?\}/g, (whole, a, b, other) => (a ?? b) === 'PWD' ? base ?? whole : known.get(a ?? b) ?? other ?? whole); return /[$`]/.test(all) ? undefined : all; };
	const place = (word) => { const path = value(word); return path === undefined || (base === undefined && !isAbsolute(path)) ? undefined : resolve(base ?? '', path); };
	const add = (word) => { const path = place(word); if (path !== undefined) out.push(path); };
	const read = (code) => {
		const own = new Map(known); for (const [, name, quoted] of code.matchAll(NAMED)) own.set(name, quoted.slice(1, -1));
		for (const call of CALLS) for (const [, one] of code.matchAll(call)) { const word = /^\w/.test(one) ? own.get(one) : one.slice(1, -1); if (word !== undefined) add(word.replace(/^~/, './~').replace(/\$\{(\w+)\}/g, (whole, name) => own.get(name) ?? whole)); }          // 程序里的 ~ 不会展开
	};
	if (program) { read(text); return out; }
	for (const one of split(text, windows)) {
		if (one === '(') { bases.push(base); continue; }
		if (one === ')') { base = bases.pop(); continue; }
		const first = one.words.findIndex((word) => !BEFORE.test(word)), at = first < 0 ? one.words.length : first, name = basename(one.words[at] ?? '').toLowerCase(), args = one.words.slice(at + 1);
		for (const word of one.words.slice(0, at)) { const [, key, to] = /^([A-Za-z_]\w*)=([\s\S]*)$/.exec(word) ?? []; if (key) known.set(key, value(to)); }
		one.to.forEach(add); filesOf(name, args, windows).forEach(add);
		if (/^(cd|pushd|popd|set-location)$/.test(name)) { const to = args.find((word) => word !== '--'); base = name === 'popd' || to === '-' ? undefined : place(to ?? '~'); }
		if (one.words.some((word) => PROGRAM.test(basename(word)))) [...one.words, ...one.bodies].forEach(read);
		if (SHELL.test(name)) for (const inner of [...args.filter((word) => /\s/.test(word)), ...one.bodies]) out.push(...written(inner, base, { windows, names: known }));
	}
	return out;
}
