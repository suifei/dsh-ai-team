/**
 * cut.test.js 里被“断电”的那个程序：把一整套活从头做到尾，做到哪一步自己不记，全看仓库里现在是什么样。
 * 数到第 N 条 git 命令就断：before 是命令还没跑，during 是跑到一半连它一起杀，after 是跑完了程序还没来得及知道。
 * how 是 file 时，数的是库自己动文件的每一步，和它正在跑的命令动的：写、换、删。写的先写一半再断。干活的人自己写到一半，不归它管，不数。
 */
import childProcess from 'node:child_process';
import fs, { writeSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const [root, at, how, wait] = process.argv.slice(2), real = childProcess.execFile; let count = 0, steps = 0;
const LIB = new URL('../lib/', import.meta.url).href, die = () => { process.kill(process.pid, 'SIGKILL'); };
for (const name of ['writeFileSync', 'renameSync', 'rmSync', 'unlinkSync', 'mkdtempSync']) {
	const act = fs[name]; fs[name] = (...args) => {
		if (!new Error().stack.includes(LIB)) return act(...args);
		steps += 1; if (how !== 'file' || steps !== Number(at)) return act(...args);
		writeSync(1, `断在第 ${steps} 步：${name} ${args[0]}\n`); if (name === 'writeFileSync') act(args[0], String(args[1]).slice(0, String(args[1]).length / 2)); die(); return undefined;
	};
}
childProcess.execFile = (file, args, options, done) => {
	if (file !== 'git') return real(file, args, options, done);
	count += 1; if (how === 'file' || count !== Number(at)) return real(file, args, options, done);
	const words = args.filter((word, n) => word !== '-c' && args[n - 1] !== '-c' && !/^--(git-dir|work-tree)=/.test(word)); writeSync(1, `断在第 ${count} 条：${words.join(' ').slice(0, 100)}\n`);
	if (how === 'before') die();
	const child = real(file, args, options, how === 'after' ? die : done); if (how === 'during') setTimeout(() => { child.kill('SIGKILL'); die(); }, Number(wait)); return child;
};
syncBuiltinESMExports();
const { work } = await import('./cut-work.js'); await work(root); writeSync(1, `做完了，一共 ${count} 条，${steps} 步\n`);
