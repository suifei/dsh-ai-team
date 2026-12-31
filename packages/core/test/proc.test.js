/** 运行命令：结果、输出、超时、中途叫停、留下的后台进程；同时跑和独占跑的先后。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { cleanEnv, Gate, limiter, serial, sh } from '../lib/proc.js';

const UNIX = { skip: process.platform === 'win32' ? '用的是 sh 的写法' : false };
const folder = () => realpathSync(mkdtempSync(join(tmpdir(), 'ai-team-proc-')));
const node = (code) => `"${process.execPath}" -e "${code}"`;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** 进程收到信号到真的没了，隔着一小会儿。 */
const gone = async (pid) => { for (let i = 0; i < 100 && alive(pid); i += 1) await sleep(20); return !alive(pid); };
/** 后台进程把自己的编号写进文件。 */
const pidIn = async (file) => { for (let i = 0; i < 200; i += 1) { if (existsSync(file) && readFileSync(file, 'utf8').trim()) return Number(readFileSync(file, 'utf8')); await sleep(20); } assert.fail('后台进程没有起来'); };

test('结果只看退出码；两路输出都收', UNIX, async () => {
	const dir = folder(), row = await sh(dir, 'pwd; echo 出错了 >&2; echo "$AI_TEAM_SLOT"; exit 3', { env: { AI_TEAM_SLOT: '7' } });
	assert.deepEqual({ ...row, ms: row.ms >= 0, output: row.output.split('\n').sort() }, { ok: false, code: 3, output: ['', dir, '7', '出错了'].sort(), timedOut: false, ms: true });
	assert.equal((await sh(dir, 'cat; echo 完')).output, '完\n', '读输入的命令马上读到头，不会干等'); writeFileSync(join(dir, '文件'), ''); mkdirSync(join(dir, '进不去'), { mode: 0 });
	assert.deepEqual({ ...await sh(join(dir, '文件'), 'true'), ms: 0 }, { ok: false, code: null, output: 'spawn ENOTDIR', timedOut: false, ms: 0 }); if (process.getuid() !== 0) assert.match((await sh(join(dir, '进不去'), 'true')).output, /EACCES/, '在，但是进不去的，把原因原样给出来');
	assert.deepEqual({ ...await sh(dir, 'true'), ms: 0 }, { ok: true, code: 0, output: '', timedOut: false, ms: 0 });
	assert.deepEqual({ ...await sh(join(dir, '没有'), 'true'), ms: 0 }, { ok: false, code: null, output: `The folder ${join(dir, '没有')} does not exist.`, timedOut: false, ms: 0 });
	assert.deepEqual({ ...await sh(dir, 'echo a; kill -9 $$'), ms: 0 }, { ok: false, code: null, output: 'a\n\nThe command was ended by the signal SIGKILL.', timedOut: false, ms: 0 }, '内存不够被系统杀掉的，得说一声，不然只看到空空的失败');
});

test('命令不存在，哪种系统上都是 127；命令在、没做成的，是它自己的退出码', async () => {
	for (const command of ['ai-team-没有这个命令', 'ai-team-no-such --version', `${node('process.exit(0)')} && ai-team-no-such`]) { const row = await sh(folder(), command); assert.deepEqual([row.ok, row.code], [false, 127], command); assert.match(row.output, /ai-team-/); }
	assert.equal((await sh(folder(), node('process.exit(1)'))).code, 1); assert.equal((await sh(folder(), node('process.exit(3)'))).code, 3);
});

test('git 和测试框架留在环境里的变量不带进去，别的照带', () => {
	const names = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_PREFIX', 'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'NODE_TEST_CONTEXT', 'NODE_V8_COVERAGE'], kept = ['GIT_AUTHOR_NAME', 'GIT_CONFIG_COUNT', 'GIT_SSH_COMMAND', 'MY_GIT_DIR', 'NODE_OPTIONS_X'];
	const before = { ...process.env };
	try {
		for (const name of [...names, ...kept]) process.env[name] = 'x';
		const env = cleanEnv({ GIT_INDEX_FILE: '自己指定的', LC_ALL: 'C' });
		assert.deepEqual(names.filter((name) => name in cleanEnv()), []); assert.deepEqual(names.filter((name) => name in env), ['GIT_INDEX_FILE']); assert.deepEqual(kept.filter((name) => env[name] === 'x'), kept); assert.deepEqual([env.GIT_INDEX_FILE, env.LC_ALL, Object.entries(env).find(([name]) => name.toUpperCase() === 'PATH')[1]], ['自己指定的', 'C', process.env.PATH]);       // Windows 上叫 Path
	} finally { for (const name of [...names, ...kept]) if (name in before) process.env[name] = before[name]; else delete process.env[name]; }
});

test('输出太长：开头结尾各留 40 万字，中间写明省略了多少，不把两半行粘成一行', async () => {
	const long = (more) => sh(folder(), node(`process.stdout.write('a'.repeat(400000) + 'm'.repeat(${more}) + 'z'.repeat(400000))`));
	assert.equal((await sh(folder(), node(`process.stdout.write('好'.repeat(100001))`))).output, '好'.repeat(100_001), '一个字分在两段里收到，也拼得回来');
	assert.equal((await long(0)).output, `${'a'.repeat(400_000)}${'z'.repeat(400_000)}`);
	assert.equal((await long(1)).output, `${'a'.repeat(400_000)}\n… (1 character left out) …\n${'z'.repeat(400_000)}`);
	assert.equal((await long(300_000)).output, `${'a'.repeat(400_000)}\n… (300000 characters left out) …\n${'z'.repeat(400_000)}`);
});

test('到了时限就停，连同它起的进程；说明等了多久', UNIX, async (t) => {
	const dir = folder(); t.mock.timers.enable({ apis: ['setTimeout'] });
	const work = sh(dir, 'sleep 60 & echo $! > pid; echo 开始; wait', { timeoutMs: 120_000 }), pid = await pidIn(join(dir, 'pid'));
	t.mock.timers.tick(119_999); await sleep(50); assert.ok(alive(pid), '没到时限不停');
	t.mock.timers.tick(1); const row = await work;
	assert.deepEqual({ ...row, ms: 0 }, { ok: false, code: null, output: '开始\n\nThe command did not finish within 2 minutes and was stopped.', timedOut: true, ms: 0 }); assert.ok(await gone(pid));
	const slow = sh(dir, 'sleep 60 & echo $! > late; echo ok', { timeoutMs: 500 }); await pidIn(join(dir, 'late')); await sleep(100); t.mock.timers.tick(1000);
	assert.deepEqual({ ...await slow, ms: 0 }, { ok: true, code: 0, output: 'ok\n', timedOut: false, ms: 0 }, '命令早就结束了，只是在等它的后台进程，不算超时');
});

test('命令结束了，它留在后台的进程也停掉：不然会占着端口，拿旧代码回答下一次检查', UNIX, async () => {
	const dir = folder(), started = Date.now();
	const held = await sh(dir, 'sleep 60 & echo $! > held; echo 好了'); assert.equal(held.output, '好了\n'); assert.equal(held.ok, true);
	assert.ok(Date.now() - started >= 900 && Date.now() - started < 10_000, '握着输出不放的，等 1 秒'); assert.ok(await gone(await pidIn(join(dir, 'held'))));
	const quiet = await sh(dir, 'sleep 60 >/dev/null 2>&1 & echo $! > quiet; echo 好了'); assert.equal(quiet.output, '好了\n'); assert.ok(quiet.ms < held.ms, '不占输出的，不用等那 1 秒'); assert.ok(await gone(await pidIn(join(dir, 'quiet'))));
	const late = await sh(dir, '(sleep 0.3; echo 后来的) & echo 先来的'); assert.equal(late.output, '先来的\n后来的\n', '马上就说完的，等它说完');
	await sh(dir, node(`const c = require('child_process').spawn('sleep', ['60'], { detached: true, stdio: 'ignore' }); c.unref(); require('fs').writeFileSync('daemon', String(c.pid))`));
	const daemon = await pidIn(join(dir, 'daemon')); await sleep(100); assert.ok(alive(daemon), '自己另成一组的守护进程不动'); process.kill(daemon, 'SIGKILL');
});

test('会话被叫停，命令也停；叫停的不算出错，不另加说明', UNIX, async () => {
	const dir = folder(), stop = new AbortController(), work = sh(dir, 'sleep 60 & echo $! > pid; echo 开始; wait', { signal: stop.signal }), pid = await pidIn(join(dir, 'pid'));
	stop.abort(); assert.deepEqual({ ...await work, ms: 0 }, { ok: false, code: null, output: '开始\n', timedOut: false, ms: 0 }); assert.ok(await gone(pid));
	const later = new AbortController(); await sh(dir, 'true', { signal: later.signal }); assert.equal(getEventListeners(later.signal, 'abort').length, 0, '跑完了就不再听，免得以后停错别的进程');
	const row = await sh(dir, 'sleep 60', { signal: AbortSignal.abort() }); assert.deepEqual([row.ok, row.output, row.ms < 5000], [false, '', true], '已经叫停的，一开始就停');
});

/** 一件做到一半会停下来等的工作。done 之后才算做完。 */
function job(log, name) { let done; const over = new Promise((ok) => { done = ok; }); return { done, work: async () => { log.push(`${name}开始`); await over; log.push(`${name}结束`); return name; } }; }
const settle = () => sleep(5);

test('共享的一起跑；独占的等前面的都结束，自己跑；后来的共享排在它后面', async () => {
	const gate = new Gate(), log = [], a = job(log, '甲'), b = job(log, '乙'), x = job(log, '独占一'), y = job(log, '独占二'), c = job(log, '丙'), d = job(log, '丁');
	const all = [gate.shared(a.work), gate.shared(b.work), gate.exclusive(x.work), gate.exclusive(y.work), gate.shared(c.work), gate.shared(d.work)];
	await settle(); assert.deepEqual(log, ['甲开始', '乙开始']);
	a.done(); await settle(); assert.deepEqual(log.slice(2), ['甲结束'], '还有一个在跑，独占的不能开始');
	b.done(); await settle(); assert.deepEqual(log.slice(3), ['乙结束', '独占一开始']);
	x.done(); await settle(); assert.deepEqual(log.slice(5), ['独占一结束', '独占二开始']);
	y.done(); await settle(); assert.deepEqual(log.slice(7), ['独占二结束', '丙开始', '丁开始']);
	c.done(); d.done(); assert.deepEqual(await Promise.all(all), ['甲', '乙', '独占一', '独占二', '丙', '丁']);
	await assert.rejects(gate.exclusive(() => { throw new Error('坏了'); }), /坏了/); await assert.rejects(gate.shared(async () => { throw new Error('又坏了'); }), /又坏了/);
	assert.equal(await gate.exclusive(() => 1), 1, '出过错，后面的照样能跑'); assert.equal(await gate.shared(() => 2), 2);
});

test('最多同时几个；出错的不占位子；一次一个的按先后', async () => {
	const slots = limiter(2), log = [], a = job(log, '甲'), b = job(log, '乙'), c = job(log, '丙'), all = [slots(a.work), slots(b.work), slots(c.work)];
	await settle(); assert.deepEqual(log, ['甲开始', '乙开始']); b.done(); await settle(); assert.deepEqual(log.slice(2), ['乙结束', '丙开始']); a.done(); c.done(); assert.deepEqual(await Promise.all(all), ['甲', '乙', '丙']);
	// 上限会变；改大了叫一声就接着放。插队的不用等，但占着位子
	let most = 1; const flex = limiter(() => most), seen = [], [d, e, f, g] = ['丁', '戊', '己', '庚'].map((name) => job(seen, name)), rest = [flex(d.work), flex(e.work), flex(f.work)]; await settle(); assert.deepEqual(seen, ['丁开始']);
	rest.push(flex(g.work, { ahead: true })); await settle(); assert.deepEqual(seen.splice(0), ['丁开始', '庚开始']); d.done(); await settle(); assert.deepEqual(seen.splice(0), ['丁结束'], '插队的占着唯一的位子'); most = 3; await settle(); assert.deepEqual(seen, []); flex.pump(); await settle(); assert.deepEqual(seen, ['戊开始', '己开始']); for (const one of [e, f, g]) one.done(); await Promise.all(rest);
	const one = serial(), order = []; const bad = one(async () => { order.push(1); throw new Error('坏了'); }), next = one(async () => { order.push(2); await settle(); order.push(3); }), last = one(() => { order.push(4); });
	await assert.rejects(bad, /坏了/); await next; await last; assert.deepEqual(order, [1, 2, 3, 4]);
});
