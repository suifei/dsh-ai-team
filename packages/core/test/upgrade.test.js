/** 老版本做到一半的项目，打开就能接着做完。任务库本身怎么升级，任务中心那个包里有测试。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { AGREED, LATER, V069, write } from '../../hub/test/old.js';
import { reasonOf } from '../lib/messages.js';
import { DatabaseSync } from 'node:sqlite';
import { integrated, BASE, COMMANDS, git, project, repo, untimed } from './kit.js';

/** 一个真的仓库，加上老版本留下的任务库。 */
function old(schema, more = '') {
	const root = repo({ ...BASE, 'src/1.mjs': 'export const n = 1;\n' }), head = git(root, 'rev-parse', 'HEAD'), file = join(root, '.ai-team', 'hub.db');
	git(root, 'checkout', '-q', '-b', 'issue/3'); git(root, 'commit', '-q', '--allow-empty', '-m', 'x'); const done = git(root, 'rev-parse', 'HEAD'); git(root, 'checkout', '-q', 'main');
	mkdirSync(join(root, '.ai-team')); write(file, schema, more, { head, branches: { 3: done }, commands: COMMANDS }); return { root, file };
}

test('任务库是更新的版本写的，或者正由另一个程序带着：打不开，用人类的语言说清楚怎么办；放开以后就能打开', async (t) => {
	const { root, file } = old(V069), blank = { root, goals: [], commands: null, autostart: false }, says = async () => { try { await (await project(blank)).close(); return null; } catch (error) { return reasonOf(error, 'zh'); } };
	const set = (n) => { const db = new DatabaseSync(file); db.exec(`pragma user_version=${n}`); db.close(); }; set(99); assert.match(await says(), /hub\.db 是更新版本的程序写的，请先升级程序再打开这个项目。$/); set(0);
	const first = await project(blank); assert.equal(await says(), '这个项目正由另一个程序（或者另一个窗口）带着。先在那边关掉，再在这里说一句话，我就接着来。'); await first.close(); assert.equal(await says(), null); t.diagnostic(file);
});

test('做到一半的老项目：打开以后接着做完，审到一半的接着审，人类说过的话照样回应', async (t) => {
	const { root } = old(LATER, AGREED), heard = [];
	const p = await project({ root, goals: [], commands: null, pmo: async (s) => { if (s.kind === 'talk') heard.push(s.brief); s.step(); return integrated(s); } }); t.after(p.close);
	await p.until(() => p.notices('delivered').length === 1);
	assert.deepEqual(p.hub.list('issues').map((row) => `${row.id} ${row.result}`), ['1 done', '2 done', '3 done', '4 done']); assert.match(untimed(heard[0]), /chat 5, human, not answered yet: 日期用横线/);
	const second = untimed(p.trace.find((row) => row.role === 'agent' && row.issue === 2).brief); assert.match(second, /## Handoff note from the last session\n[\s\S]*规则都查清了/); assert.match(second, /QA: 1\. src：现在不对；应该改好/); assert.match(second, /先改了一半 → 1 failing → 1 failing, no change\. 没有留下任何改动/);
	assert.match(untimed(p.trace.find((row) => row.role === 'agent' && p.hub.issue(row.issue).leaf === 'T4').brief), /agreement 2 \(convention, set by the PMO, only for T4\): 金额存整数分/);
	assert.equal(p.hub.agreements.get(4).state, 'active', '工程师以前提的那条，任务完成后照样生效');
});
