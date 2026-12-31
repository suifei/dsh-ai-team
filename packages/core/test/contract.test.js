/** 自带的最小宿主，每一条宿主验收都要通过。给别的软件写适配，也是这样验。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CHECKS, contract, verify } from '../contract/index.js';
import { createHost } from '../examples/terminal/session.js';

const make = ({ url }) => {
	const dir = mkdtempSync(join(tmpdir(), 'ai-team-records-'));
	return { ...createHost({ url, key: 'none', dir }), model: (model) => ({ model }), close: () => rmSync(dir, { recursive: true, force: true }) };
};
contract(test, make);

/** 每一条都故意做坏一种：改掉核心交给宿主的，或者改掉宿主交回来的。 */
const broken = {
	prompt: (spec) => ({ ...spec, system: `${spec.system}\nBe nice.` }), tools: (spec) => ({ ...spec, tools: [...spec.tools, { name: 'extra', description: 'x', parameters: { type: 'object', properties: {} }, run: () => '' }] }),
	call: (spec) => ({ ...spec, tools: spec.tools.map((tool) => ({ ...tool, run: async (args) => (await tool.run(args)).slice(0, 10_000) })) }), files: (spec) => ({ ...spec, cwd: tmpdir() }), guard: (spec) => ({ ...spec, guard: () => undefined }), strange: (spec) => ({ ...spec, baseTools: ['bash', 'pwsh'] }),
	final: (spec) => ({ ...spec, tools: spec.tools.map((tool) => ({ ...tool, run: async (args) => (await tool.run(args)).text })) }), news: (spec) => ({ ...spec, news: () => undefined }), abort: [(spec) => spec, (result) => ({ ...result, ended: 'done' })], retry: (spec) => ({ ...spec, patience: 0 }),
	down: [(spec) => spec, (result) => ({ ...result, ended: 'done' })], limit: (spec) => ({ ...spec, handoff: undefined }), overflow: [(spec) => spec, (result) => ({ ...result, ended: 'done' })], usage: [(spec) => spec, (result) => ({ ...result, input: result.input - result.cached })],
	choice: (spec) => ({ ...spec, choice: undefined }), rules: (spec) => ({ ...spec, loaded: () => {} }), record: (spec) => ({ ...spec, begun: () => {} }), apart: (() => { let first; return (spec) => ({ ...spec, tools: first ??= spec.tools }); })(),
};
test('宿主验收的每一条都真的拦得住：故意做坏一处，那一条就通不过', { timeout: 60_000 }, async () => {
	assert.deepEqual(Object.keys(broken).sort(), CHECKS.map((one) => one.id).sort()); const missed = [];
	await Promise.all(CHECKS.map(async (one) => { const [before, after = (result) => result] = [broken[one.id]].flat(); try { await verify(one, (about) => { const host = make(about); return { ...host, session: async (spec) => after(await host.session(before(spec))) }; }); missed.push(one.id); } catch (error) { assert.ok(error instanceof assert.AssertionError, `${one.id}：${error.stack}`); } }));
	assert.deepEqual(missed, [], '做坏了也没发现');
});
