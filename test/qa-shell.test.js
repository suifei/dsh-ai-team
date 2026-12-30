import test from 'node:test';
import assert from 'node:assert/strict';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { createQaShell } from '../lib/host/qa-shell.js';

const root = realpathSync(tmpdir());
const command = 'node --test test/sample.test.js';

// Simulate the rc.1 registry boundary only. No shell, model or project is opened.
function fixture(options = {}) {
	const id = 'qa-session';
	const session = { id, header: { id, origin: 'subagent', parentSession: 'team-session', cwd: root } };
	const agent = { id, session };
	const bash = {
		name: 'bash', host: 'bound',
		parameters: { properties: { command: { type: 'string' }, workdir: { type: 'string' }, run_in_background: { type: 'boolean' } } },
		output: { schema: { oneOf: [{ properties: { kind: { const: 'foreground' } } }] } },
	};
	const controller = new AbortController();
	const toolStep = { agent, declares: tool => tool === bash };
	const exec = { agent, toolStep, signal: controller.signal };
	const guards = new Set(), batches = [], executed = [], logs = [];
	const tools = {
		get: (name, owner) => name === 'bash' && owner === agent ? bash : undefined,
		guard(fn) { guards.add(fn); return () => guards.delete(fn); },
		async execute(batch) {
			batches.push(batch);
			if (options.deny) return { results: [{ callId: batch.calls[0].id, result: { isError: true, error: 'private-detail' } }] };
			if (options.wait) await new Promise(resolve => batch.signal.addEventListener('abort', resolve, { once: true }));
			const [call] = batch.calls;
			const args = JSON.parse(call.arguments);
			const callId = call.id;
			const invocation = { ...batch, callId, rootCallId: callId, name: call.name, definition: bash, arguments: args, ...options.invocation };
			for (const guard of guards) if (guard(invocation)) throw new Error('private-detail');
			executed.push(args);
			const seq = 72 + batches.length;
			const job = { owner: id, kind: 'bash', label: args.command, toolCall: { callId, rootCallId: callId },
				status: 'completed', cause: 'producer', producerReported: true, detail: 'exit code: ' + (options.exit ?? 0), ...options.job };
			const event = { type: 'job/settled', seq, data: job, ...options.event };
			if (!options.omit) shell.observe(options.session ?? id, event);
			if (options.duplicate) shell.observe(id, event);
			const value = { kind: 'foreground', cwd: root, exitCode: options.exit ?? 0, signal: null, timedOut: false, aborted: false,
				stdout: { text: 'ok\n', truncated: false }, stderr: { text: 'private-detail', truncated: false }, ...options.value };
			return { results: [{ callId, result: { isError: false, value } }], additionalContexts: [] };
		},
	};
	const shell = createQaShell({ tools: () => tools, diag: { append: e => logs.push(e) } });
	const run = extra => shell.run(exec, { root, command, ...extra });
	return { shell, run, controller, exec, bash, tools, logs, guards, batches, executed };
}

test('QA replays use two real job receipts and retain the invoking step and session', async () => {
	const f = fixture();
	const first = await f.run();
	const script = "node --input-type=module <<'DSH_QA'\nconsole.log(1)\nDSH_QA";
	const second = await f.run({ command: script });
	assert.deepEqual(first, { output: 'ok\n', exit: 0, seq: 73, callId: f.batches[0].calls[0].id });
	assert.equal(second.seq, 74);
	assert.notEqual(second.callId, first.callId);
	assert.deepEqual(f.executed.map(args => args.command), [command, script]);
	for (const batch of f.batches) {
		assert.equal(batch.agent, f.exec.agent);
		assert.equal(batch.toolStep, f.exec.toolStep);
		assert.equal(batch.calls[0].name, 'bash');
		assert.equal(batch.log, undefined);
		const args = JSON.parse(batch.calls[0].arguments);
		assert.equal(args.workdir, root);
		assert.equal(args.run_in_background, undefined);
		assert.equal(args.sandbox_permissions, undefined);
	}
	assert.equal(f.guards.size, 0);
	assert.equal((await fixture({ exit: 1 }).run()).exit, 1);
});

test('QA rejects an unbound agent, another workspace, PTC or a non-standard shell before dispatch', async () => {
	for (const change of [
		f => { f.exec.agent.session.header.id = 'another'; },
		f => { f.exec.agent.session.header.cwd = dirname(root); },
		f => { f.exec.agent.session.header.origin = 'user'; },
		f => { f.exec.parent = {}; },
		f => { f.exec.toolStep.declares = () => false; },
		f => { f.tools.guard = undefined; },
		f => { f.tools.get = () => undefined; },
		f => { f.bash.output.schema = { type: 'string' }; },
		f => { delete f.bash.parameters.properties.run_in_background; },
	]) {
		const f = fixture();
		change(f);
		await assert.rejects(f.run(), /QA/);
		assert.equal(f.batches.length, 0);
	}
});

test('QA refuses remote dispatch, changed identity and approval denial without exposing details', async () => {
	for (const options of [{ deny: true }, { invocation: { host: { id: 'remote' } } },
		{ invocation: { agent: {} } }, { invocation: { arguments: { command: 'other' } } }]) {
		const f = fixture(options);
		await assert.rejects(f.run(), e => !e.message.includes('private-detail'));
		assert.doesNotMatch(JSON.stringify(f.logs), /private-detail|sample\.test/);
		assert.equal(f.executed.length, 0);
		assert.equal(f.guards.size, 0);
	}
});

test('QA requires one matching settlement, a complete local foreground result and matching exit code', async () => {
	for (const options of [
		{ omit: true }, { duplicate: true }, { session: 'other' }, { event: { seq: undefined } },
		{ job: { owner: 'other' } }, { job: { kind: 'other' } }, { job: { label: 'other' } },
		{ job: { toolCall: { callId: 'other' } } }, { job: { cause: 'kill' } }, { job: { detail: 'exit code: 1' } },
		{ value: { cwd: dirname(root) } }, { value: { timedOut: true } }, { value: { aborted: true } },
		{ value: { kind: 'promoted' } }, { value: { sandbox: { denied: true } } },
		{ value: { stdout: { text: 'ok', truncated: true } } },
	]) {
		const f = fixture(options);
		await assert.rejects(f.run(), /QA/);
		assert.equal(f.guards.size, 0);
	}
});

test('caller, step and plugin cancellation propagate to the dispatch and remove its guard', async () => {
	for (const source of ['caller', 'step', 'dispose']) {
		const f = fixture({ wait: true });
		const caller = new AbortController();
		const running = f.run({ signal: caller.signal });
		if (source === 'dispose') f.shell.dispose();
		else (source === 'step' ? f.controller : caller).abort();
		await assert.rejects(running, /QA/);
		assert.equal(f.batches[0].signal.aborted, true);
		assert.equal(f.guards.size, 0);
		assert.equal(f.executed.length, 0);
	}
});
