/** 只有任务中心，没有 git，没有模型。时间自己拨。 */
import { DEFAULTS } from '../lib/config.js';
import { Hub, Refused } from '../lib/hub.js';

export const HEAD = 'a'.repeat(40), GOAL = { id: 'G1', text: '示例目标' };
export const LEAF = (id, more = {}) => ({ id, goal: 'G1', title: id, detail: '', accept: '检查通过', ...more });
export function center({ leaves = [LEAF('T1')], quota = 3 } = {}) {
	let now = 1_000_000_000; const hub = new Hub(':memory:', { ...DEFAULTS, quota }, () => now);
	hub.setCommands({ build: 'none', test: 'x', integration: 'x' }); hub.commandsVerified(true);
	const ok = hub.propose('示例', [GOAL]); hub.confirm(ok); hub.saveWbs({ goals: [GOAL.id], leaves, confirm: ok });
	return { hub, later: (ms) => { now += ms; } };
}
/** 库里的全部内容。拒绝以后拿来对，一个字都不能变。 */
export const everything = (hub) => JSON.stringify(hub.all("select name from sqlite_master where type='table' and name not like 'sqlite_%' order by name").map(({ name }) => [name, hub.all(`select * from ${name}`)]));
/** 被拒绝就返回原因，成了返回 null，别的错误照常抛出。 */
export const refused = (work) => { try { work(); return null; } catch (error) { if (error instanceof Refused) return error.message; throw error; } };
