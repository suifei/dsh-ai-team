/** power.test.js 里被反复杀掉的那个程序：打开目录，做到交付为止。成员由脚本扮演，做到哪一步全看任务库和 git，自己不记任何东西。 */
import { writeFileSync } from 'node:fs';
import { approve, M, plan, project } from './kit.js';

const [root, seed] = process.argv.slice(2); let state = Number(seed);
const chance = (p) => { state = (state * 1103515245 + 12345) % 2147483648; return state / 2147483648 < p; };
const p = await project({ root, goals: [], leaves: [], commands: null, agents: ['A', 'B'], qas: ['Q1', 'Q2'], models: M('m1'), config: { quota: 2, max_sessions: 6 },
	agent: async (s) => {
		const { files } = plan(p.hub.issue(s.issue)); s.put(files); if (chance(0.3)) s.put({ 'src/shared.mjs': `export const last = ${s.issue};\n` });
		if (chance(0.5)) await s.call('check'); if (chance(0.3)) await s.call('record_agreement', { kind: 'fact', text: `第 ${s.issue} 条任务定下的事实，编号 ${s.issue}${s.issue}${s.issue}`, why: '看过代码' });
		await s.call('finish', { approach: '照任务写', note: '做完了' });
	},
	qa: async (s) => { if (chance(0.25)) await s.call('verdict', { pass: false, problems: [{ where: 'x', now: '差一点', expect: '不差', verify: '再看' }] }); await approve(s); } });
// 每写一次库报一声。杀的那一头按响了几声算，不按时间：机器忙闲都落得到各个地方
const tx = p.hub.tx.bind(p.hub); p.hub.tx = (work) => { const result = tx(work); process.stdout.write('.'); return result; };
await p.until(() => p.notices('delivered').length > 0 && p.engine.idle, 120_000); writeFileSync(`${root}/.ai-team/delivered`, 'yes'); await p.close(); process.stdout.write('DONE\n'); process.exit(0);
