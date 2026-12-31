/** 只有任务库，没有 git，没有模型。时间自己拨。 */
import { Hub } from '#hub';
import { languageFor, render } from '../lib/messages.js';

export const HEAD = 'a'.repeat(40), GOAL = { id: 'G1', text: '示例目标' };
export const LEAF = (id, more = {}) => ({ id, goal: 'G1', title: id, detail: '', accept: '检查通过', ...more });
export function center({ leaves = [LEAF('T1')], clock = { now: () => 1_000_000_000 } } = {}) {
	const hub = new Hub(':memory:', { now: clock.now, render, language: (said) => languageFor(said, 'zh') });
	hub.setCommands({ build: 'none', test: 'x', integration: 'x' }); hub.commandsVerified(true);
	const ok = hub.propose('示例', [GOAL]); hub.confirm(ok); hub.saveWbs({ goals: [GOAL.id], leaves, confirm: ok });
	return { hub };
}
