/** 随时可能断电：正在开工、写文件、提交、合并、写库的时候直接杀掉进程，再打开接着做。最后照样交付，什么都不丢、不重、不坏。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { BASE, git, leaf, project, put, read } from './kit.js';

const CHILD = fileURLToPath(new URL('power-child.js', import.meta.url)), seeds = (process.env.POWER_SEEDS ?? '1').split(',').map(Number), KILLS = Number(process.env.POWER_KILLS ?? 12);
const rng = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

for (const seed of seeds) test(`随时断电 ${seed}`, { timeout: 170_000 }, async (t) => {
	const r = rng(seed), many = 7, body = (k) => ({ [`src/t${k}.mjs`]: `export const v = ${k};\n`, [`tests/t${k}.t.mjs`]: `import { v } from '../src/t${k}.mjs';\nexport default { t${k}() { if (v !== ${k}) throw new Error('不对'); } };\n` });
	const first = await project({ files: { ...BASE, 'src/shared.mjs': 'export const last = 0;\n' }, autostart: false, agents: ['A', 'B'], qas: ['Q1', 'Q2'], leaves: Array.from({ length: many }, (_, k) => leaf(`T${k}`, body(k), { deps: k > 1 && r() < 0.5 ? [`T${Math.floor(r() * k)}`] : [], checks: [`node -e "import('./src/t${k}.mjs').then(m=>process.exit(m.v===${k}?0:1))"`] })) });
	const { root } = first; for (const line of ['先说一句', '再说一句']) first.hub.hear(line); await first.close(); put(root, { 'README.md': '人类改了一半，没提交\n', '随手记.txt': '人类的文件\n' });
	const at = [], start = () => { const child = spawn(process.execPath, [CHILD, root, String(seed * 100 + at.length)], { stdio: ['ignore', 'pipe', 'pipe'], detached: true }); child.said = ''; for (const out of [child.stdout, child.stderr]) out.setEncoding('utf8').on('data', (text) => { child.said += text; }); child.over = new Promise((resolve) => child.once('close', (code, signal) => resolve(signal ?? code))); return child; };
	/** 停在哪一步：哪几条任务是什么状态。看得出断电有没有落在不同的地方。 */
	const where = () => { const db = new DatabaseSync(join(root, '.ai-team', 'hub.db'), { readOnly: true }); try { assert.equal(db.prepare('pragma integrity_check').get().integrity_check, 'ok'); return db.prepare("select group_concat(status) s from (select status from issues where status<>'closed' order by id)").get().s ?? '全部关闭'; } finally { db.close(); } };
	for (let n = 0; n < KILLS && !existsSync(join(root, '.ai-team', 'delivered')); n += 1) {
		const child = start(), ticks = 2 + Math.floor(r() * 45), wait = r() * 40; await Promise.race([child.over, new Promise((resolve) => { child.stdout.on('data', () => { if (child.said.split('.').length > ticks) setTimeout(resolve, wait); }); })]); try { process.kill(r() < 0.5 ? child.pid : -child.pid, 'SIGKILL'); } catch { /* 已经做完退出了 */ }       // 一半只杀程序，留下它正在跑的 git 和测试
		const how = await child.over; assert.ok(how === 'SIGKILL' || (how === 0 && child.said.includes('DONE')), `第 ${n + 1} 次打开就出错：${child.said}`); at.push(where());
	}
	if (!existsSync(join(root, '.ai-team', 'delivered'))) { const child = start(); assert.equal(await child.over, 0, child.said); assert.match(child.said, /DONE/); }

	const p = await project({ root, goals: [], leaves: [], commands: null, autostart: false }); t.after(p.close); const { hub } = p, story = `停过 ${at.length} 次：\n${at.join('\n')}`;
	const issues = hub.all('select * from issues order by id'); assert.equal(issues.length, many, story); assert.ok(issues.every((row) => row.status === 'closed' && row.result === 'done'), `${story}\n${issues.map((row) => `#${row.id} ${row.status} ${row.result}`).join('\n')}`);
	for (let k = 0; k < many; k += 1) for (const [file, text] of Object.entries(body(k))) assert.equal(p.main(file), text.trim(), `${file} 在主分支上`);
	const log = git(root, 'log', '--first-parent', '--format=%s', 'main').split('\n'); for (const row of issues) assert.equal(log.filter((line) => line.startsWith(`issue ${row.id}: `)).length, 1, `#${row.id} 只合并一次\n${log.join('\n')}`); assert.equal(hub.get('outside'), null, '没有把自己的合并当成别人提交的');
	assert.equal(read(root, 'README.md'), '人类改了一半，没提交\n'); assert.equal(read(root, '随手记.txt'), '人类的文件\n'); assert.equal(git(root, 'status', '--porcelain'), 'M README.md\n?? 随手记.txt', '主目录跟上了主分支，人类改到一半的还在');
	assert.equal(git(root, 'fsck', '--connectivity-only', '--no-dangling'), ''); assert.equal(git(root, 'worktree', 'list').split('\n').length, 1, '没有遗留的工作目录'); assert.deepEqual(readdirSync(join(root, '.ai-team', 'wt')), []); assert.deepEqual(readdirSync(join(root, '.git')).filter((file) => file.endsWith('.lock')), []);
	assert.equal(hub.count("select count(*) n from runs where outcome='running'"), 0, '断在半路的会话都收了尾'); assert.equal(hub.count("select count(*) n from chat where who='human' and state='new'"), 0, '人类的话都有回应');
	assert.ok(new Set(at).size >= 3, `断电要落在不同的地方才算验过。${story}`); t.diagnostic(`${story}\n会话 ${hub.count('select count(*) n from runs')} 次，其中断在半路 ${hub.count("select count(*) n from runs where outcome='aborted'")} 次`);
});
