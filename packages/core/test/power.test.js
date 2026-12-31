/**
 * 随时可能断电：正在开工、写文件、提交、合并、写库的时候直接断，再打开接着做。最后照样交付，什么都不丢、不重、不坏。
 * 两种断法：一个项目从头到尾断十几次；断一次就让它做完，断的地方一处一处往后挪。POWER_EVERY=1 每一处都断一遍。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { BASE, git, leaf, most, project, put, read } from './kit.js';

const CHILD = fileURLToPath(new URL('power-child.js', import.meta.url)), WINDOWS = process.platform === 'win32', seeds = (process.env.POWER_SEEDS ?? '1').split(',').map(Number), KILLS = Number(process.env.POWER_KILLS ?? 12), EVERY = Number(process.env.POWER_EVERY ?? 40), PARALLEL = Number(process.env.POWER_PARALLEL ?? 3);
const rng = (seed) => () => { seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const body = (k) => ({ [`src/t${k}.mjs`]: `export const v = ${k};\n`, [`tests/t${k}.t.mjs`]: `import { v } from '../src/t${k}.mjs';\nexport default { t${k}() { if (v !== ${k}) throw new Error('不对'); } };\n` });

/** 一个已经确认了计划的项目，人类的目录里还有改到一半的文件。 */
async function begun(many, r) {
	const first = await project({ files: { ...BASE, 'src/shared.mjs': 'export const last = 0;\n' }, autostart: false, agents: ['A', 'B'], qas: ['Q1', 'Q2'], leaves: Array.from({ length: many }, (_, k) => leaf(`T${k}`, body(k), { deps: k > 1 && r() < 0.5 ? [`T${Math.floor(r() * k)}`] : [], checks: [`node -e "import('./src/t${k}.mjs').then(m=>process.exit(m.v===${k}?0:1))"`] })) });
	for (const line of ['先说一句', '再说一句']) first.hub.chat.hear(line); await first.close(); put(first.root, { 'README.md': '人类改了一半，没提交\n', '随手记.txt': '人类的文件\n' }); return first.root;
}
/** 跑一次，到第 at 个动作断；only 是 changes 就只数改了东西的动作。@returns 断在哪一步、断的时候任务都是什么状态；做完了是一共多少个动作 */
async function run(root, seed, at, r, only = 'all') {
	const child = spawn(process.execPath, [CHILD, root, String(seed), String(at), String(r() < 0.5 ? -1 : Math.floor(r() * 30)), !WINDOWS && r() < 0.5 ? 'all' : 'one', only], { stdio: ['ignore', 'pipe', 'pipe'], detached: !WINDOWS }); let said = ''; for (const out of [child.stdout, child.stderr]) out.setEncoding('utf8').on('data', (text) => { said += text; });
	const how = await new Promise((resolve) => { child.once('exit', (code, signal) => resolve(signal ?? code)); }), done = /^做完了，一共 (\d+) 个动作$/m.exec(said), cut = /^断在：(.*)$/m.exec(said)?.[1]; assert.ok(done || cut, `打开就出错（${how}）：${said}`); if (done) return { done: Number(done[1]) };
	const db = new DatabaseSync(join(root, '.ai-team', 'hub.db'), { readOnly: true }); try { assert.equal(db.prepare('pragma integrity_check').get().integrity_check, 'ok'); return { cut, state: db.prepare("select group_concat(status) s from (select status from issues where status<>'closed' order by id)").get().s ?? '全部关闭' }; } finally { db.close(); }
}
/** 过了很久才又开机：留下的锁都是很早以前的。没有这一步，就是断了马上又打开。 */
function later(dir) { for (const one of readdirSync(dir, { recursive: true })) if (one.endsWith('.lock')) try { const at = statSync(join(dir, one)).mtimeMs / 1000 - 3600; utimesSync(join(dir, one), at, at); } catch { /* 刚好被还在跑的 git 收走了 */ } }

/** 做完以后，该有的都有，不该有的都没有。 */
async function whole(t, root, many, story) {
	const p = await project({ root, goals: [], leaves: [], commands: null, autostart: false }); try {
		const { hub } = p, issues = hub.list('issues'); assert.equal(issues.length, many, story); assert.ok(issues.every((row) => row.status === 'closed' && row.result === 'done'), `${story}\n${issues.map((row) => `#${row.id} ${row.status} ${row.result}`).join('\n')}`);
		for (let k = 0; k < many; k += 1) for (const [file, text] of Object.entries(body(k))) assert.equal(p.main(file), text.trim(), `${file} 在主分支上\n${story}`);
		const log = git(root, 'log', '--first-parent', '--format=%s', 'main').split('\n'); for (const row of issues) assert.equal(log.filter((line) => line.startsWith(`issue ${row.id}: `)).length, 1, `#${row.id} 只合并一次\n${log.join('\n')}\n${story}`); assert.equal(hub.get('outside'), null, `没有把自己的合并当成别人提交的\n${story}`);
		assert.equal(read(root, 'README.md'), '人类改了一半，没提交\n', story); assert.equal(read(root, '随手记.txt'), '人类的文件\n', story); assert.equal(git(root, 'status', '--porcelain'), 'M README.md\n?? 随手记.txt', `主目录跟上了主分支，人类改到一半的还在\n${story}`);
		assert.equal(git(root, 'fsck', '--connectivity-only', '--no-dangling'), '', story); assert.equal(git(root, 'worktree', 'list').split('\n').length, 1, `没有遗留的工作目录\n${story}`); assert.deepEqual(readdirSync(join(root, '.ai-team', 'wt')), [], story); assert.deepEqual(readdirSync(join(root, '.git')).filter((file) => file.endsWith('.lock')), [], story);
		assert.equal(hub.count('runs', { outcome: 'running' }), 0, `断在半路的会话都收了尾\n${story}`); assert.equal(hub.count('chat', { who: 'human', state: 'new' }), 0, `人类的话都有回应\n${story}`); return { runs: hub.count('runs'), aborted: hub.count('runs', { outcome: 'aborted' }) };
	} finally { await p.close(); }
}

for (const seed of seeds) test(`一个项目从头到尾，断了一次又一次 ${seed}`, { timeout: most(300_000) }, async (t) => {
	const r = rng(seed), many = 7, root = await begun(many, r), at = [], states = new Set(); let done = false;
	for (let n = 0; n < KILLS && !done; n += 1) { const row = await run(root, seed * 100 + n, 1 + Math.floor(r() * 250), r, 'changes'); if (row.done) done = true; else { at.push(`${row.cut}（${row.state}）`); states.add(row.state); } if (r() < 0.5) later(join(root, '.git')); }
	const story = `停过 ${at.length} 次：\n${at.join('\n')}`; if (!done) assert.ok((await run(root, seed, 0, r)).done > 0, story); const { runs, aborted } = await whole(t, root, many, story);
	assert.ok(new Set(at).size >= Math.min(3, KILLS) && states.size >= Math.min(3, KILLS), `要断在做到不同程度的时候才算验过。${story}`); t.diagnostic(`${story}\n会话 ${runs} 次，其中断在半路 ${aborted} 次`);
});

test(`断一次就让它做完，断的地方每隔 ${EVERY} 个动作挪一次`, { timeout: 3_600_000 }, async (t) => {
	const many = 3, total = (await run(await begun(many, rng(1)), 1, 0, rng(1))).done, cuts = []; for (let at = 1 + (EVERY > 1 ? EVERY >> 1 : 0); at <= total; at += EVERY) cuts.push(at); const kinds = new Map(); let next = 0, hit = 0;
	await Promise.all(Array.from({ length: PARALLEL }, async () => { while (next < cuts.length) {
		const at = cuts[next++], r = rng(at), root = await begun(many, rng(1)), row = await run(root, 1, at, r); if (row.cut) { hit += 1; kinds.set(row.cut, (kinds.get(row.cut) ?? 0) + 1); if (r() < 0.5) later(join(root, '.git')); assert.ok((await run(root, 1, 0, r)).done > 0); } await whole(t, root, many, `断在第 ${at} 个动作：${row.cut}（${row.state}）`);
	} })); assert.ok(hit >= Math.floor(cuts.length * 0.8), `${cuts.length} 处里只断到 ${hit} 处`); t.diagnostic(`一共 ${total} 个动作，断过 ${hit} 处：${[...kinds].map(([name, n]) => `${name} ${n}`).join('，')}`);
});
