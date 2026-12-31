/** 只有任务中心，没有 git，没有模型。时间自己拨。 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Hub, Refused } from '../index.js';

export const HEAD = 'a'.repeat(40), GOAL = { id: 'G1', text: '示例目标' }, LEASE = 5 * 60_000;
export const LEAF = (id, more = {}) => ({ id, goal: 'G1', title: id, accept: '检查通过', ...more });
export function center({ leaves = [LEAF('T1')], file = ':memory:', ...options } = {}) {
	let now = 1_000_000_000; const hub = new Hub(file, { now: () => now, ...options });
	hub.setCommands({ build: 'none', test: 'x', integration: 'x' }); hub.commandsVerified(true);
	const ok = hub.propose('示例', [GOAL]); hub.confirm(ok); hub.saveWbs({ goals: [GOAL.id], leaves, confirm: ok });
	return { hub, later: (ms) => { now += ms; } };
}
const KINDS = ['goals', 'wbs', 'issues', 'comments', 'proposals', 'agreements', 'attempts', 'runs', 'events', 'notices', 'chat', 'agents'], KEYS = ['commands', 'commands_ok', 'commands_detail', 'halted', 'revising'];
/** 库里的全部内容。拒绝以后拿来对，一个字都不能变。 */
export const everything = (hub) => JSON.stringify([...KINDS.map((kind) => [kind, hub.list(kind)]), ...KEYS.map((key) => [key, hub.get(key)])]);
/** 被拒绝就返回原因，成了返回 null，别的错误照常抛出。 */
export const refused = (work) => { try { work(); return null; } catch (error) { if (error instanceof Refused) return error.message; throw error; } };
/** 没关闭的任务。 */
export const open = (hub) => hub.list('issues', { status: ['open', 'claimed', 'in_review', 'changes_requested', 'merging', 'blocked'] });
/** 一条任务从领取做到完成。 */
export const finish = (hub, id, { by = 'A', agreed = hub.agreements.live } = {}) => { hub.submit(by, id, { mode: 'code', head: HEAD, note: '好了' }); const { head } = hub.dispatch('Q'); hub.verdict('Q', id, { head, pass: true, agreed }); if (hub.issue(id).status === 'merging') hub.merged(id, HEAD); return hub.issue(id); };

/** 测试完要收拾的，后来的先收：先关数据库，再删文件夹。测试工具自己是先登记的先做，Windows 上开着的文件删不掉。 */
const jobs = new WeakMap();
export function after(t, work) {
	if (!jobs.has(t)) { jobs.set(t, []); t.after(async () => { const bad = []; for (const one of jobs.get(t).reverse()) try { await one(); } catch (error) { bad.push(error); } if (bad.length > 0) throw bad[0]; }); }
	jobs.get(t).push(work);
}
/** 临时目录。用完就删；Windows 上文件还开着就删不掉，所以先登记的后收。 */
export function folder(t) { const at = mkdtempSync(join(tmpdir(), 'hub-')); after(t, () => rmSync(at, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })); return at; }
/** 打开一个库，测试结束时关掉。 */
export const opened = (t, file, options) => { const hub = new Hub(file, options); after(t, () => hub.close()); return hub; };
/** 在另一个程序里跑一段。body 里有 Hub、args。@returns {Promise<{code, signal, out, err}>} */
export function elsewhere(body, args = [], { started = () => {} } = {}) {
	const child = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', `import { writeSync } from 'node:fs'; import { Hub, Refused } from ${JSON.stringify(new URL('../index.js', import.meta.url).href)}; const args = JSON.parse(process.argv[1]); ${body}`, JSON.stringify(args)]), row = { out: '', err: '' };
	return new Promise((resolve, reject) => {
		child.stdout.on('data', (text) => { row.out += text; try { started(child, row); } catch (error) { child.kill('SIGKILL'); reject(error); } });        // 检查没过也要停掉它，不然它一直在，测试也就一直不结束
		child.stderr.on('data', (text) => { row.err += text; }); child.on('close', (code, signal) => resolve({ ...row, code, signal }));
	});
}
