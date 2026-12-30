/** 平时走不到、出事时必须走对的路，要接上宿主才试得出来的部分。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createDshSession } from '../../lib/dsh/session.js';
import { git } from '../../packages/core/test/kit.js';
import { desk } from './desk.js';

test('宿主开不了会话：算服务中断，原因带回来，不算工程师做不出来；人类叫停时算叫停', async () => {
	const open = (signal) => createDshSession({ service: (name) => name === 'agents' ? { create: async () => { throw new Error('会话数到上限'); } } : undefined })({ role: 'agent', issue: 1, cwd: '/', model: { provider: 'p', model: 'm' }, baseTools: [], tools: [], brief: '', system: '', signal });
	const failed = await open(); assert.equal(failed.ended, 'down'); assert.match(failed.error, /会话数到上限/);
	assert.equal((await open(AbortSignal.abort())).ended, 'aborted'); assert.equal((await createDshSession({ service: () => undefined })({ role: 'agent' })).ended, 'down');
});

test('git 没设身份：不替人类编一个，说清楚要设什么；设好以后说一声就能开工', { timeout: 30_000 }, async (t) => {
	const d = await desk(t, { pmo: async () => '收到。' }, { prepare: (root, home) => { writeFileSync(join(home, 'gitconfig'), '[user]\nuseConfigOnly = true\n'); git(root, '-c', 'user.name=旧', '-c', 'user.email=old@example.com', 'commit', '-q', '--allow-empty', '-m', '再来一个'); } });
	await d.until(d.said('git 还没有设置提交身份，请先设置 user.name 和 user.email。处理好之后，在这里说一声'), '提示设置身份'); writeFileSync(join(d.home, 'gitconfig'), '[user]\nname = 张三\nemail = zhang@example.com\n');
	await d.send('stream.post', { body: '设好了' }); await d.until(d.said('收到。'), 'PMO 接着处理');
});

test('任务库坏了打不开：对话里说明原因，不是一直没有动静；原来的文件不动', { timeout: 30_000 }, async (t) => {
	const d = await desk(t, { pmo: async () => '收到。' }, { prepare: (root) => { mkdirSync(join(root, '.ai-team')); writeFileSync(join(root, '.ai-team', 'hub.db'), '这不是数据库'.repeat(200)); } });
	await d.until(d.said('团队没能开工：'), '说明原因'); assert.ok(existsSync(join(d.root, '.ai-team', 'hub.db')));
});
