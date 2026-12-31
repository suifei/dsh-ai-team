/** 断电：一整套活里的每一条 git 命令，都在它之前、当中、之后各断一次。重新打开接着做，照样做完，什么都不丢、不重、不坏。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HUMAN, work } from './cut-work.js';
import { copyAll, folder, git, put, repo } from './kit.js';

const CHILD = fileURLToPath(new URL('cut-child.js', import.meta.url)), EVERY = Number(process.env.CUT_EVERY ?? 5), FIRST = Number(process.env.CUT_FIRST ?? 1);
const START = repo(); put(START, HUMAN); const place = () => { const root = join(folder(), 'p'); copyAll(START, root); return root; };
const run = (root, ...args) => new Promise((resolve) => { execFile(process.execPath, [CHILD, root, ...args.map(String)], { timeout: 60_000 }, (error, stdout, stderr) => resolve({ error, said: stdout.trim(), stderr })); });
/** 重新开机：留下的锁都是关机以前的。 */
function reboot(dir) { let rows = []; try { rows = readdirSync(dir, { withFileTypes: true }); } catch { /* 刚列出来的临时文件夹，也被它收走了 */ } for (const entry of rows) { const path = join(dir, entry.name); if (entry.isDirectory()) reboot(path); else if (entry.name.endsWith('.lock')) try { utimesSync(path, new Date(0), new Date(0)); } catch { /* 被杀的 git 自己开的进程，刚好收了尾 */ } } }

test('每条 git 命令上都断一次电', async (t) => {
	const whole = await run(place(), 0, 'none'), [, total, steps] = /一共 (\d+) 条，(\d+) 步/.exec(whole.said)?.map(Number) ?? []; assert.ok(total > 60 && steps > 40, `${whole.said} ${whole.stderr}`); const cuts = [];
	for (let at = FIRST; at <= total; at += EVERY) for (const how of ['before', 'during', 'after']) cuts.push({ at, how, wait: (at * 7) % 23 }); for (let at = FIRST; at <= steps; at += EVERY) cuts.push({ at, how: 'file', wait: 0 });
	const bad = [], seen = new Set(), locks = new Set(); let next = 0;
	const one = async ({ at, how, wait }) => {
		const root = place(), cut = await run(root, at, how, wait); seen.add(cut.said.split('\n')[0].replace(/^断在第 \d+ [条步]：/, '').split(' ').slice(0, how === 'file' ? 1 : 2).join(' ')); if (cut.error === null && how !== 'during') { bad.push(`${at} ${how}：没有断成`); return; }
		// Windows 上自己把自己停掉，也是以 1 结束，和出错分不开；真出了错会说一声
		if (cut.error && cut.error.signal !== 'SIGKILL' && cut.stderr !== '') { bad.push(`${at} ${how} 断之前就出错：${cut.stderr.slice(0, 600)}`); return; }
		reboot(join(root, '.git')); for (const dir of ['', ...(existsSync(join(root, '.git/worktrees')) ? readdirSync(join(root, '.git/worktrees')).map((name) => `worktrees/${name}`) : [])]) for (const name of readdirSync(join(root, '.git', dir))) if (/lock/.test(name)) locks.add(name);
		try { await work(root); git(root, 'fsck', '--connectivity-only', '--no-dangling'); assert.deepEqual(readdirSync(join(root, '.git')).filter((name) => name.endsWith('.lock') && statSync(join(root, '.git', name)).mtimeMs > 1), []); const mine = join(root, '.git/refs/heads/work'); assert.deepEqual(existsSync(mine) ? readdirSync(mine).filter((name) => name.endsWith('.lock')) : [], []); } catch (error) { bad.push(`${cut.said}（${how}，${wait} 毫秒）\n${error.stack}`); }
	};
	await Promise.all(Array.from({ length: Math.max(2, Math.floor(availableParallelism() / 2)) }, async () => { while (next < cuts.length) { next += 1; await one(cuts[next - 1]); } }));
	assert.equal(bad.length, 0, `${cuts.length} 次里有 ${bad.length} 次没接上：\n${bad.slice(0, 4).join('\n\n')}`); t.diagnostic(`一共 ${total} 条命令、${steps} 步文件操作，断了 ${cuts.length} 次，断在 ${seen.size} 种命令上；留下过的锁：${[...locks].join('、')}`);
});
