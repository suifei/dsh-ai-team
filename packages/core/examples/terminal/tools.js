/**
 * 六个最基本的工具：跑命令、读、写、改、找文件、搜文字。
 * 名字和参数名照核心的约定（command、workdir、file_path、path），guard 才看得出动的是哪个文件。
 */
import { spawn } from 'node:child_process';
import { glob, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

const WINDOWS = process.platform === 'win32', SKIP = ['**/.git/**', '**/node_modules/**', '**/.ai-team/**'];
const string = (description) => ({ type: 'string', description }), number = (description) => ({ type: 'integer', description });
const params = (required, optional = {}) => ({ type: 'object', properties: { ...required, ...optional }, required: Object.keys(required), additionalProperties: false });
/** 太长的结果留头留尾，中间说明省略了多少，模型才知道没看全。 */
const fit = (text, most = 30_000) => text.length <= most ? text : `${text.slice(0, most * 0.6)}\n… ${text.length - most} characters left out …\n${text.slice(-most * 0.4)}`;

/** 命令可能又开了别的进程，要连它们一起停。 */
function stop(child) {
	try { if (WINDOWS) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F']); else process.kill(-child.pid, 'SIGKILL'); } catch { /* 已经结束了 */ }
}
/** pwsh 自己只说成没成；是几，要问它一句，写在命令后面的下一行。 */
const CODE = '\nif (!$?) { if ($LASTEXITCODE) { exit $LASTEXITCODE }; exit 1 }';
function run(command, { cwd, seconds, signal }) {
	return new Promise((done) => {
		const child = WINDOWS ? spawn('pwsh', ['-NoProfile', '-Command', command + CODE], { cwd }) : spawn('bash', ['-c', command], { cwd, detached: true });
		const quit = () => stop(child), chunks = [];
		let late = false;
		const timer = setTimeout(() => { late = true; quit(); }, seconds * 1000);
		signal?.addEventListener('abort', quit, { once: true });
		if (signal?.aborted) quit();
		for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => chunks.push(chunk));
		const end = (text) => { clearTimeout(timer); signal?.removeEventListener('abort', quit); done(fit([Buffer.concat(chunks).toString('utf8').trimEnd(), text].filter(Boolean).join('\n'))); };
		child.once('error', (error) => end(`The command could not be started: ${error.message}`));
		child.once('close', (code) => end(late ? `Stopped after ${seconds} seconds` : `Exit code ${code}`));
	});
}

async function files(pattern, cwd) {
	const found = [];
	for await (const row of glob(pattern, { cwd, exclude: SKIP, withFileTypes: true })) if (row.isFile()) found.push(join(row.parentPath, row.name));
	return found.sort();
}
/** 搜索的范围可以是一个目录，也可以就是一个文件。 */
const within = async (at, pattern) => (await stat(at)).isFile() ? [at] : files(pattern, at);

/** 每个工具：run(args, { cwd, signal }) → 给模型看的文字。出错就抛，会话会把原因告诉模型。 */
export const BASE = [
	{ name: WINDOWS ? 'pwsh' : 'bash', description: 'Run a shell command and get its output and exit code. Every call starts in the working directory; nothing carries over between calls.',
		parameters: params({ command: string('The command') }, { workdir: string('Directory to run it in. Default: the working directory'), timeout: number('Seconds after which it is stopped. Default 600') }),
		run: ({ command, workdir, timeout = 600 }, { cwd, signal }) => run(command, { cwd: resolve(cwd, workdir ?? '.'), seconds: timeout, signal }) },
	{ name: 'read', description: 'Read a text file. Every line starts with its number and a tab.', parameters: params({ file_path: string('Path of the file') }, { offset: number('First line to read. Default 1'), limit: number('How many lines to read. Default 2000') }),
		run: async ({ file_path: path, offset = 1, limit = 2000 }, { cwd }) => {
			const bytes = await readFile(resolve(cwd, path));
			if (bytes.includes(0)) return `This is a binary file of ${bytes.length} bytes`;
			const lines = bytes.toString('utf8').split('\n'), rows = lines.slice(offset - 1, offset - 1 + limit), left = lines.length - (offset - 1 + rows.length);
			return fit(rows.map((line, at) => `${offset + at}\t${line}`).join('\n'), 100_000) + (left > 0 ? `\n… ${left} more lines, starting at ${offset + rows.length} …` : '');
		} },
	{ name: 'write', description: 'Create a file or replace all of its content. Missing directories are created.', parameters: params({ file_path: string('Path of the file'), content: string('The whole new content') }),
		run: async ({ file_path: path, content }, { cwd }) => { const at = resolve(cwd, path); await mkdir(dirname(at), { recursive: true }); await writeFile(at, content); return `Wrote ${path}`; } },
	{ name: 'edit', description: 'Replace a piece of text in a file. The old text must match exactly and occur only once, unless replace_all is true.', parameters: params({ file_path: string('Path of the file'), old_string: string('The text to replace'), new_string: string('The text to put there') }, { replace_all: { type: 'boolean', description: 'Replace every occurrence' } }),
		run: async ({ file_path: path, old_string: old, new_string: text, replace_all: all = false }, { cwd }) => {
			const at = resolve(cwd, path), now = await readFile(at, 'utf8'), times = old === '' ? 0 : now.split(old).length - 1;
			if (times === 0) throw new Error('The old text was not found. Read the file and copy it exactly');
			if (times > 1 && !all) throw new Error(`The old text occurs ${times} times. Include more of the surrounding text, or set replace_all`);
			await writeFile(at, now.split(old).join(text));
			return `Changed ${path}${times > 1 ? ` in ${times} places` : ''}`;
		} },
	{ name: 'glob', description: 'Find files by name, for example src/**/*.js.', parameters: params({ pattern: string('Pattern') }, { path: string('Directory to look in. Default: the working directory') }),
		run: async ({ pattern, path = '.' }, { cwd }) => { const found = await files(pattern, resolve(cwd, path)); return found.length > 0 ? fit(found.join('\n')) : 'No files found'; } },
	{ name: 'grep', description: 'Search file contents with a regular expression. Returns file:line: text.', parameters: params({ pattern: string('JavaScript regular expression') }, { path: string('Directory or file to look in. Default: the working directory'), glob: string('Only files that match this pattern. Default **/*') }),
		run: async ({ pattern, path = '.', glob: only = '**/*' }, { cwd }) => {
			const expression = new RegExp(pattern), hits = [];
			for (const file of await within(resolve(cwd, path), only)) {
				if (/\.db(-\w+)?$/.test(file)) continue;                                             // 数据库不打开：在 macOS 和 Linux 上，同一个进程里打开再关掉一个正在用的 SQLite 文件，它的锁就没了
				const bytes = await readFile(file);
				if (!bytes.includes(0)) for (const [at, line] of bytes.toString('utf8').split('\n').entries()) if (expression.test(line)) hits.push(`${file}:${at + 1}: ${line.slice(0, 500)}`);
			}
			return hits.length > 0 ? fit(hits.join('\n')) : 'Nothing found';
		} },
];
