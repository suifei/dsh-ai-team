/** 最小宿主的六个工具，一个一个试。别的宿主会照着抄，抄走的得是对的。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, sep } from 'node:path';
import { BASE } from '../examples/terminal/tools.js';

const WINDOWS = process.platform === 'win32', use = (name, args, cwd, signal) => BASE.find((one) => one.name === name).run(args, { cwd, signal }), shell = (command, cwd, more, signal) => use(BASE[0].name, { command, ...more }, cwd, signal), at = (path) => path.replaceAll('/', sep);
/** 一个有这些文件的临时目录。 */
function folder(t, files = {}) { const dir = realpathSync(mkdtempSync(join(tmpdir(), 'ai-team-tools-'))); t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); for (const [file, text] of Object.entries(files)) { mkdirSync(dirname(join(dir, file)), { recursive: true }); writeFileSync(join(dir, file), text); } return dir; }

test('每个工具都写了说明，必填的参数写全了；名字和参数名是核心认得的那几个', () => {
	assert.deepEqual(BASE.map((one) => one.name), [WINDOWS ? 'pwsh' : 'bash', 'read', 'write', 'edit', 'glob', 'grep']); for (const { name, description, parameters } of BASE) { assert.ok(description.length > 20, name); assert.ok(parameters.required.every((key) => Object.hasOwn(parameters.properties, key)), name); assert.equal(parameters.additionalProperties, false, name); for (const [key, one] of Object.entries(parameters.properties)) assert.ok(one.description, `${name}.${key}`); }
	assert.deepEqual(BASE.map(({ parameters }) => parameters.required.join()), ['command', 'file_path', 'file_path,content', 'file_path,old_string,new_string', 'pattern', 'pattern']);
});

test('读：带行号；可以从中间读，没读完的说明还有多少、从哪一行接着；二进制文件只说大小；没有这个文件就报错', async (t) => {
	const dir = folder(t, { 'a.txt': '一\n二\n三\n四', 'b.bin': Buffer.from([1, 0, 2]) }); assert.equal(await use('read', { file_path: 'a.txt' }, dir), '1\t一\n2\t二\n3\t三\n4\t四'); assert.equal(await use('read', { file_path: join(dir, 'a.txt'), offset: 2, limit: 2 }, dir), '2\t二\n3\t三\n… 1 more lines, starting at 4 …');
	assert.equal(await use('read', { file_path: 'b.bin' }, dir), 'This is a binary file of 3 bytes'); await assert.rejects(use('read', { file_path: '没有.txt' }, dir), /ENOENT/);
});

test('写：没有的目录自己建，已有的整个换掉。改：原来的文字要正好对上一处；不止一处要写明全换；新内容里的特殊符号原样写进去', async (t) => {
	const dir = folder(t), text = () => readFileSync(join(dir, 'a/b.txt'), 'utf8'); assert.equal(await use('write', { file_path: 'a/b.txt', content: '旧\n' }, dir), 'Wrote a/b.txt'); await use('write', { file_path: 'a/b.txt', content: '甲 甲 乙\n' }, dir); assert.equal(text(), '甲 甲 乙\n');
	assert.equal(await use('edit', { file_path: 'a/b.txt', old_string: '乙', new_string: '$& $1 \\n' }, dir), 'Changed a/b.txt'); assert.equal(text(), '甲 甲 $& $1 \\n\n'); await assert.rejects(use('edit', { file_path: 'a/b.txt', old_string: '甲', new_string: '丙' }, dir), /occurs 2 times/); assert.equal(text(), '甲 甲 $& $1 \\n\n', '没说清楚就不改');
	assert.equal(await use('edit', { file_path: 'a/b.txt', old_string: '甲', new_string: '丙', replace_all: true }, dir), 'Changed a/b.txt in 2 places'); assert.equal(text(), '丙 丙 $& $1 \\n\n'); for (const old of ['没有', '']) await assert.rejects(use('edit', { file_path: 'a/b.txt', old_string: old, new_string: 'x' }, dir), /not found/);
});

test('找文件、搜文字：不进 .git、node_modules、.ai-team；可以限定目录、文件名，也可以只搜一个文件；二进制和数据库不搜；没有就说没有', async (t) => {
	const dir = folder(t, { 'src/a.js': 'let x = 1;\n// 日期\n', 'src/b/c.js': '日期\n', 'src/说明.md': '日期\n', '.git/x.js': '日期', 'node_modules/m/x.js': '日期', '.ai-team/x.js': '日期', 'src/data.bin': Buffer.from('日期\0'), '.ai-team/hub.db': '日期', '.ai-team/hub.db-wal': '日期' }), list = (...files) => files.map((file) => join(dir, at(file)));
	assert.equal(await use('glob', { pattern: '**/*.js' }, dir), list('src/a.js', 'src/b/c.js').join('\n')); assert.equal(await use('glob', { pattern: '*.js', path: 'src' }, dir), list('src/a.js')[0]); assert.equal(await use('glob', { pattern: '*.py' }, dir), 'No files found');
	assert.deepEqual((await use('grep', { pattern: '日.' }, dir)).split('\n').sort(), [`${list('src/a.js')}:2: // 日期`, `${list('src/b/c.js')}:1: 日期`, `${list('src/说明.md')}:1: 日期`].sort()); assert.equal(await use('grep', { pattern: '日期', glob: '**/*.md' }, dir), `${list('src/说明.md')}:1: 日期`);
	assert.equal(await use('grep', { pattern: '^let', path: 'src/a.js' }, dir), `${list('src/a.js')}:1: let x = 1;`); assert.equal(await use('grep', { pattern: '日期', path: '.ai-team' }, dir), `${list('.ai-team/x.js')}:1: 日期`, '数据库不打开：一开一关，正在用它的这个进程就没有锁了'); assert.equal(await use('grep', { pattern: '没有的' }, dir), 'Nothing found'); await assert.rejects(use('grep', { pattern: '(' }, dir), SyntaxError);
});

test('跑命令：两路输出都收，最后写明退出码；可以换目录；到时间、被叫停，连它开的进程一起停；太长的留头留尾', { timeout: 60_000 }, async (t) => {
	const dir = folder(t, { 'sub/x.txt': '', 'both.mjs': "console.log('一'); console.error('二'); process.exitCode = 3;", 'long.mjs': "console.log('头' + 'x'.repeat(50_000) + '尾');", 'late.mjs': "import { writeFileSync } from 'node:fs'; setTimeout(() => writeFileSync('活着.txt', ''), 2500);", 'parent.mjs': "import { spawn } from 'node:child_process'; console.log('开始'); spawn(process.execPath, ['late.mjs'], { stdio: 'inherit' }); setInterval(() => {}, 1000);" }), node = `${WINDOWS ? '& ' : ''}"${process.execPath}"`;
	const both = await shell(`${node} both.mjs`, dir); assert.match(both, /一/); assert.match(both, /二/); assert.match(both, /\nExit code 3$/); assert.match(await shell(`${node} -e "console.log(process.cwd())"`, dir, { workdir: 'sub' }), new RegExp(`sub\\r?\\nExit code 0$`));
	const long = await shell(`${node} long.mjs`, dir); assert.ok(long.length < 31_000); assert.match(long, /^头x+\n… \d+ characters left out …\nx+尾\r?\nExit code 0$/);
	const slow = await shell(`${node} parent.mjs`, dir, { timeout: 1 }); assert.match(slow, /^开始\r?\nStopped after 1 seconds$/); const stop = new AbortController(), asked = shell(`${node} parent.mjs`, dir, {}, stop.signal); setTimeout(() => stop.abort(), 700); assert.match(await asked, /Exit code/); assert.match(await shell(`${node} parent.mjs`, dir, {}, AbortSignal.abort()), /Exit code/, '早就叫停了的，也不会一直跑');
	await new Promise((resolve) => { setTimeout(resolve, 3000); }); assert.equal(existsSync(join(dir, '活着.txt')), false, '它开的进程也停了');
});
