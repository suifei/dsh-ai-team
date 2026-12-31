/**
 * power.test.js 里会断电的那个程序：打开目录，做到交付为止。成员由脚本扮演，做到哪一步全看任务库和 git，自己不记任何东西。
 * 数到第 at 个动作就断：写完一次库算一个，一条 git 命令算两个（要跑了、跑完了）。at 是 0 就一直做完。
 * only 是 changes 就只数改了东西的，光是看一眼的 git 命令不算：机器越忙，隔一会儿看一眼的次数越多，全数的话，同一个数会断在早得多的地方。
 * wait：断在“要跑了”的时候，先让它跑这么多毫秒再断，-1 是不让它跑。all：连正在跑的命令一起断，不然它们会接着跑完。
 */
import childProcess from 'node:child_process';
import { writeFileSync, writeSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

if (process.argv.length < 4) process.exit(0);                               // node --test 会把 test 文件夹里的每个文件都跑一遍，这个不是测试
const [root, seed, at, wait, all, only] = process.argv.slice(2), real = childProcess.execFile; let count = 0, state = Number(seed);
const CHANGES = /^(add|commit|commit-tree|write-tree|read-tree|update-ref|merge|reset|checkout|checkout-index|branch|worktree(?! list))( |$)/, counts = (words) => only !== 'changes' || CHANGES.test(words);
const die = () => { process.kill(all === 'all' ? -process.pid : process.pid, 'SIGKILL'); }, here = (what) => { count += 1; if (count !== Number(at)) return false; writeSync(1, `断在：${what}\n`); return true; };
childProcess.execFile = (file, args, options, done) => {
	if (file !== 'git') return real(file, args, options, done);
	const from = args.findIndex((word, n) => !word.startsWith('-') && args[n - 1] !== '-c'), name = args[from], counted = counts(args.slice(from).join(' ')), cut = counted && here(`git ${name} 要跑了`); if (cut && Number(wait) < 0) die();
	const child = real(file, args, options, (...rest) => { if (counted && here(`git ${name} 跑完了`)) die(); done(...rest); }); if (cut) setTimeout(die, Number(wait)); return child;
};
syncBuiltinESMExports();
const { approve, M, plan, project } = await import('./kit.js'), chance = (p) => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648 < p; };
const p = await project({ root, goals: [], leaves: [], commands: null, agents: ['A', 'B'], qas: ['Q1', 'Q2'], models: M('m1'), config: { quota: 2, max_sessions: 6 }, changed: () => { if (here('写完一次库')) die(); },
	agent: async (s) => {
		const { files } = plan(p.hub.issue(s.issue)); s.put(files); if (/^<{7}/m.test(s.read('src/shared.mjs')) || chance(0.3)) s.put({ 'src/shared.mjs': `export const last = ${s.issue};\n` });
		if (chance(0.5)) await s.call('check'); if (chance(0.3)) await s.call('record_agreement', { kind: 'fact', text: `第 ${s.issue} 条任务定下的事实，编号 ${s.issue}${s.issue}${s.issue}`, why: '看过代码' });
		await s.call('finish', { approach: '照任务写', note: '做完了' });
	},
	qa: async (s) => { if (chance(0.25)) await s.call('verdict', { pass: false, problems: [{ where: 'x', now: '差一点', expect: '不差', verify: '再看' }] }); await approve(s); } });
await p.until(() => p.notices('delivered').length > 0 && p.engine.idle, 120_000); writeFileSync(`${root}/.ai-team/delivered`, 'yes'); await p.close(); writeSync(1, `做完了，一共 ${count} 个动作\n`); process.exit(0);
