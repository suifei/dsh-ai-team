import { randomUUID } from 'node:crypto';
import { realpathSync } from 'node:fs';
import { isAbsolute, relative } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { settledExit } from './submission-audit.js';

// rc.1's persistent shell has the same name, but no structured foreground
// result. The standard tool advertises run_in_background only with a job registry.
function nativeBash(definition) {
	const fields = definition?.parameters?.properties;
	return definition?.name === 'bash' && definition.host === 'bound'
		&& fields?.command?.type === 'string' && fields.workdir?.type === 'string'
		&& fields.run_in_background?.type === 'boolean'
		&& definition.output?.schema?.oneOf?.some(s => s.properties?.kind?.const === 'foreground');
}

export function createQaShell({ tools, diag }) {
	const pending = new Map();
	const lifetime = new AbortController();

	function observe(sessionId, event) {
		if (event?.type !== 'job/settled') return;
		const job = event.data;
		const callId = job?.toolCall?.callId;
		const run = pending.get(callId);
		if (!run) return;
		if (run.receipt || !run.admitted || sessionId !== run.id || job.owner !== run.id
			|| job.kind !== 'bash' || job.label !== run.command || job.toolCall.rootCallId !== callId
			|| job.status !== 'completed' || job.cause !== 'producer' || job.producerReported !== true
			|| !Number.isSafeInteger(event.seq) || event.seq < 0) {
			run.invalid = true;
			return;
		}
		run.receipt = { exit: settledExit(job), seq: event.seq };
	}

	function available(agent) {
		try {
			const registry=typeof tools==='function'?tools():tools;
			return typeof registry?.execute==='function' && typeof registry.guard==='function' &&
				(!agent || nativeBash(registry.get('bash',agent)));
		} catch { return false; }
	}

	async function run(exec, { command, root, description, signal }) {
		const callId = randomUUID();
		let removeGuard;
		let stage = 'scope';
		try {
			const { agent, toolStep } = exec;
			const { session, id } = agent;
			const parent = session.header.parentSession;
			const cwd = isAbsolute(root) && realpathSync(root);
			const sameRoot = path => !!cwd && isAbsolute(path) && !relative(cwd, realpathSync(path));
			const current = () => agent.session === session && agent.id === id && id && session.id === id
				&& session.header.id === id && session.header.origin === 'subagent' && parent && parent !== id
				&& session.header.parentSession === parent && sameRoot(session.header.cwd) && sameRoot(root);
			// The paired-review action owns the command allowlist and script construction.
			if (exec.parent || !current() || toolStep?.agent !== agent || typeof command !== 'string' || !command) throw new Error();
			// Abort the attached job before bash's own timeout can promote it.
			const cancel = AbortSignal.any([exec.signal, ...(signal ? [signal] : []), lifetime.signal, AbortSignal.timeout(30_000)]);
			cancel.throwIfAborted();
			stage = 'unavailable';
			const registry = typeof tools === 'function' ? tools() : tools;
			const bash = registry.get('bash', agent);
			if (!nativeBash(bash) || !toolStep.declares(bash) || typeof registry.execute !== 'function') throw new Error();
			const state = { id, command };
			const args = { command, description: description || '复跑本次验收测试', workdir: cwd, timeoutMs: 60_000 };
			// The host resolves its execution target before the monotonic guards
			// run. Refuse a remote binding before the shell body can start.
			removeGuard = registry.guard(call => {
				if (call.callId !== callId) return;
				if (state.admitted || cancel.aborted || call.host !== undefined || call.parent
					|| call.agent !== agent || call.toolStep !== toolStep || call.definition !== bash
					|| call.name !== 'bash' || call.rootCallId !== callId || !isDeepStrictEqual(call.arguments, args) || !current()) {
					state.invalid = true;
					return 'QA 复跑仅限本次本地验收会话。';
				}
				state.admitted = true;
			});
			if (typeof removeGuard !== 'function') throw new Error();
			pending.set(callId, state);
			stage = 'execution';
			// A composite tool owns only its outer call in the model history.
			// Do not invent a model step or synthetic tool/call and tool/result.
			const batch = await registry.execute({
				agent, toolStep, signal: cancel,
				calls: [{ type: 'tool-call', name: 'bash', id: callId, arguments: JSON.stringify(args) }],
			});
			cancel.throwIfAborted();
			const [item] = batch.results;
			if (batch.results.length !== 1 || item.callId !== callId || item.result.isError !== false) throw new Error();
			for (const context of batch.additionalContexts ?? []) exec.deferContext(context);
			stage = 'evidence';
			const value = item.result.value;
			const receipt = state.receipt;
			if (!state.admitted || state.invalid || !receipt || !current() || !sameRoot(value.cwd)
				|| value.kind !== 'foreground' || value.timedOut !== false || value.aborted !== false
				|| value.signal !== null || value.stopped !== undefined || value.sandbox?.remote
				|| value.sandbox?.denied || value.sandbox?.runnerFailed
				|| !Number.isSafeInteger(value.exitCode) || value.exitCode !== receipt.exit
				|| typeof value.stdout?.text !== 'string' || value.stdout.truncated !== false
				|| value.stderr?.truncated !== false) throw new Error();
			// Private input for the caller's result parser, never model-facing text.
			return { output: value.stdout.text, ...receipt, callId };
		} catch {
			// Host errors may contain arguments, cwd, shell output or approval details.
			try { diag?.append?.({ ev: 'qa.shell.fail', callId, stage }); } catch { /* preserve the generic failure */ }
			throw new Error('QA 自动复跑未取得可信的本地前台测试结果，请按原验收清单独立核验。');
		} finally {
			pending.delete(callId);
			if (typeof removeGuard === 'function') {
				try { removeGuard(); } catch { throw new Error('QA 复跑权限清理失败，请重新核验。'); }
			}
		}
	}
	return { available, observe, run, dispose: () => lifetime.abort() };
}
