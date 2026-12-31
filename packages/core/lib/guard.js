/**
 * 会话用自带的工具之前先问这里，不许的返回理由，模型看得到。
 * 防的是走错地方，不防恶意代码：只看得到命令的文字，拐个弯就认不出来。真要隔离，由宿主在系统那一层做。
 */
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const slash = (path) => path.replaceAll('\\', '/').replace(/\/+$/, '');
const within = (path, top) => path === top || path.startsWith(`${top}/`);
/** 真正的位置。包管理器装的目录常常是符号链接，同一个文件有好几个写法。 */
const real = (path) => { try { return slash(realpathSync(path)); } catch { return slash(path); } };
/** 一条命令拆成词，引号里的算一个。只用来看名字和编号，不求和命令行解释器完全一样。 */
const words = (text) => [...text.matchAll(/"([^"]*)"|'([^']*)'|([^\s"']+)/g)].map(([, a, b, c]) => a ?? b ?? c);
/** 命令，或者模型写的一段程序：有的宿主让模型写代码来调工具，那里面也能直接起进程。 */
const commandOf = (args) => args?.command ?? args?.script ?? args?.code;

/** 每个会话只在自己的目录里干活。readOnly：这个角色不改文件。 */
export function stay(root, dir, { readOnly = false } = {}) {
	const [top, here] = [slash(root), slash(dir)];
	return (name, args) => {
		const command = commandOf(args), at = args?.workdir, path = args?.file_path ?? args?.path;
		if (typeof at === 'string' && within(slash(resolve(dir, at)), top) && !within(slash(resolve(dir, at)), here)) return `You can only work inside the directory of this task: ${dir}`;
		if (typeof command === 'string') {
			if (/(^|[\s;&|(`"'/\\])git(\.exe)?(?=[\s"'`;|&)])/.test(command)) return 'git commands are disabled. The program commits, syncs and merges. To see the changes, use the diff tool';
			if (slash(command).replaceAll(here, '').includes(top)) return `You can only work inside the directory of this task: ${dir}`;
		}
		if ((name === 'write' || name === 'edit') && typeof path === 'string') {
			if (readOnly) return 'You cannot modify files in this role';
			const rel = relative(dir, resolve(dir, path));
			if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return `You can only change files inside the directory of this task: ${dir}`;
		}
		return undefined;
	};
}

/** 核心自己的代码在哪。 */
const LIBRARY = fileURLToPath(new URL('..', import.meta.url));
const OURS = 'That belongs to the program that runs this team. It is not part of your task, so leave it alone. If a command you were given is wrong, do not work around it: say what is wrong with it when you stop (an engineer uses give_up), and the PMO corrects it.';
const DATA = 'That is the database of the program that runs this team. Do not open it: read_memory shows you everything the team knows.';
const ITSELF = 'That would stop or take over the program that runs this whole team. Stop only the processes you started yourself, each by its own process id. If a port is taken, use another one.';

/** pkill 带值的选项，后面那个词不是要找的名字。-HUP、-STOP 这样全大写的是信号。 */
const TAKES_VALUE = /^-([a-zA-Z]*[a-z][a-zA-Z]*)?[uUGPtgFs]$|^--(signal|parent|euid|uid|group|terminal|pgroup|session|pidfile)$/;
/** 按名字停进程的命令，名字对得上运行团队的这个进程，就会把它一起停掉。 */
function byName(tool, rest, self) {
	const names = [], options = []; let last = '';
	for (const word of words(rest)) { if (word.startsWith('-')) options.push(word); else if (tool === 'killall' || !TAKES_VALUE.test(last)) names.push(word); last = word; }
	const has = (letters, long) => options.some((one) => new RegExp(`^-[a-zA-Z]*[${letters}]`).test(one) || one === long), text = has('f', '--full') ? self.line : self.name;
	if (names.length <= (tool === 'killall' ? 1 : 0) && options.some((one) => /^-[a-zA-Z]*[uU]$|^--(euid|uid|user)$/.test(one))) return true;       // 没写名字，只写了用户：他的所有进程
	const like = (one) => { try { return new RegExp(one, 'i').test(text); } catch { return text.includes(one); } };
	return names.some((one) => tool !== 'killall' || has('mr', '--regexp') ? like(one) : one.toLowerCase() === self.name);
}

/** self：{ pids, name, line, ports }，运行团队的进程的编号、名字、整条启动命令、正在听的端口。 */
function hits(command, self) {
	const stops = /(^|[^\w-])(kill|taskkill|stop-process)(?=$|[^\w-])/i.test(command), alone = (pid) => new RegExp(`(?<![\\w.:/-])${pid}(?![\\w:/-])`).test(command);
	if ((stops || /_debugProcess|\binspect\b|\b(lldb|gdb|strace|dtruss|dtrace)\b/.test(command)) && self.pids.some(alone)) return true;
	if ((stops || /\b(kill-port|fuser)\b/.test(command)) && self.ports().some((port) => new RegExp(`(?<![\\d.])${port}(?!\\d)`).test(command))) return true;       // “端口被占了，把占着它的停掉”
	if (/(^|[^\w-])kill\s+([^\s;|&]+\s+)+-1(?!\w)/.test(command)) return true;                                   // kill -9 -1：这个用户的所有进程
	for (const [, , tool, rest] of command.matchAll(/(^|[^\w-])(pkill|killall|pgrep)(?=\s)([^\n;|&)`]*)/g)) if ((tool !== 'pgrep' || stops) && byName(tool, rest, self)) return true;
	for (const [, , name] of command.matchAll(/(\/im|-name|get-process)\s+["']?([\w.*-]+)/gi)) if (stops && new RegExp(`^${name.toLowerCase().replace(/\.exe$/, '').replaceAll('.', '\\.').replaceAll('*', '.*')}$`).test(self.name)) return true;
	return false;
}

/** 命令里写到的路径。一个词里可能有好几个（A=/x:/y），也可能整个词就是一个带空格的路径。Windows 的盘符带冒号，那里不按冒号拆。 */
const BETWEEN = process.platform === 'win32' ? /[\s=,;|&()<>`'"]+/ : /[\s=:,;|&()<>`'"]+/;
const pathsIn = (command) => words(command.replace(/(^|[\s"'=:(])~(?=\/)|\$\{?HOME\}?/g, (_, before = '') => `${before}${homedir()}`)).flatMap((one) => [one, ...one.split(BETWEEN)]).filter((one) => /[\\/]/.test(one));

/** 这个进程正在听的端口。宿主的界面多半就在里面。 */
const listening = () => (process._getActiveHandles?.() ?? []).filter((one) => one.listening === true).map((one) => one.address()?.port).filter(Number.isInteger);
/** 现在这个进程，和起它的那个：停了哪个，团队都停。 */
const HERE = { ports: listening, pids: [process.pid, process.ppid].filter((pid) => pid > 1), name: basename(process.execPath).replace(/\.exe$/i, '').toLowerCase(), line: [process.execPath, ...process.execArgv, ...process.argv.slice(1)].join(' ') };
/**
 * 运行这个团队的程序，谁都别动：动了它，停下来的是所有人。
 * 有过一次：验收命令写错了，工程师为了让它通过，去改核心的代码，又把调试器接进宿主进程，整个宿主退出了。
 * offLimits：宿主自己的文件和目录（代码、登录凭据），核心的不用写。
 */
export function leaveAlone(root, dir, { offLimits = [], self = HERE } = {}) {
	const top = real(root), places = [LIBRARY, ...offLimits].map(real).filter((at) => !within(at, top) && !within(top, at));       // 正在开发的就是它自己时，照项目里的规矩来
	const check = (path) => { const at = real(resolve(dir, path)); return at.startsWith(`${top}/.ai-team/hub.db`) ? DATA : places.some((place) => within(at, place)) ? OURS : undefined; };
	return (_name, args) => {
		const command = commandOf(args), path = args?.file_path ?? args?.path;
		if (typeof command === 'string') {
			if (hits(command, self)) return ITSELF;
			for (const one of pathsIn(command)) { const no = check(one); if (no) return no; }
		}
		return typeof path === 'string' ? check(path) : undefined;
	};
}
