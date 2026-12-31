/**
 * cut.test.js 里被“断电”的那个程序：把一整套活从头做到尾，做到哪一步自己不记，全看仓库里现在是什么样。
 * 数到第 N 条 git 命令就断：before 是命令还没跑，during 是跑到一半连它一起杀，after 是跑完了程序还没来得及知道。
 * how 是 file 时，数的是库自己动文件的每一步，和它正在跑的命令动的：写、换、删。写的先写一半再断；整个目录一起删的，一个文件算一步。干活的人自己写到一半，不归它管，不数。
 */
import childProcess, { spawnSync } from 'node:child_process';
import fs, { writeSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

if (process.argv.length < 4) process.exit(0);                               // node --test 会把 test 文件夹里的每个文件都跑一遍，这个不是测试
const [root, at, how, wait] = process.argv.slice(2), real = childProcess.execFile; let count = 0, steps = 0;
const LIB = new URL('../lib/', import.meta.url).href, die = () => { process.kill(process.pid, 'SIGKILL'); }, ours = () => new Error().stack.includes(LIB), { readdirSync, rmSync, rmdirSync, promises: { rm } } = fs;
const step = (name, path, half = () => {}) => { steps += 1; if (how !== 'file' || steps !== Number(at)) return; writeSync(1, `断在第 ${steps} 步：${name} ${path}\n`); half(); die(); };
for (const name of ['writeFileSync', 'renameSync', 'unlinkSync', 'mkdtempSync']) {
	const act = fs[name]; fs[name] = (...args) => { if (ours()) step(name, args[0], name === 'writeFileSync' ? () => act(args[0], String(args[1]).slice(0, String(args[1]).length / 2)) : undefined); return act(...args); };
}
/** 新的 Node 删目录是一口气删完的，中间插不进来；真断电可以停在任何一个文件上。所以自己一个一个删。 */
const isDir = (path) => { try { return fs.lstatSync(path).isDirectory(); } catch { return false; } }, sweep = (dir) => { for (const name of readdirSync(dir)) { const path = `${dir}/${name}`; if (isDir(path)) sweep(path); else { step('rm', path); rmSync(path); } } step('rm', dir); rmdirSync(dir); };
fs.rmSync = (path, options) => { if (!ours()) return rmSync(path, options); if (options?.recursive && isDir(path)) return sweep(path); step('rm', path); return rmSync(path, options); };
fs.promises.rm = async (path, options) => { if (!ours()) return rm(path, options); if (options?.recursive && isDir(path)) return sweep(path); step('rm', path); return rm(path, options); };
/** Windows 上的 git 外面还有一层，只停外面那层，里面的会接着跑完。 */
const end = (child) => { if (process.platform === 'win32') spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { stdio: 'ignore' }); else child.kill('SIGKILL'); };
childProcess.execFile = (file, args, options, done) => {
	if (file !== 'git') return real(file, args, options, done);
	count += 1; if (how === 'file' || count !== Number(at)) return real(file, args, options, done);
	const words = args.filter((word, n) => word !== '-c' && args[n - 1] !== '-c' && !/^--(git-dir|work-tree)=/.test(word)); writeSync(1, `断在第 ${count} 条：${words.join(' ').slice(0, 100)}\n`);
	if (how === 'before') die();
	const child = real(file, args, options, how === 'after' ? die : done); if (how === 'during') setTimeout(() => { end(child); die(); }, Number(wait)); return child;
};
syncBuiltinESMExports();
const { work } = await import('./cut-work.js'); await work(root); writeSync(1, `做完了，一共 ${count} 条，${steps} 步\n`);
