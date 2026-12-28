import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyLlmFailure, FAILURE_CATEGORY, retryDecision } from '../lib/runtime/failure-policy.js';
import {
	applyMemberConfigPatch,
	buildAgentOptions,
	DEFAULT_MEMBER_CONFIG,
	MODEL_ALERT_DELAY_MS,
	modelAlert,
	normalizeMemberConfig,
	validateMemberConfigPolicy,
} from '../lib/domain/member-config.js';
import { DomainError } from '../lib/domain/errors.js';

test('model alerts measure one actual request, ignoring previous turns and superseded failures', () => {
	const now = 3_000_000;
	const member = {kind:'agent',status:'running',activatedAt:1,attempts:9,config:{provider:'p1',model:'m1'}};
	assert.equal(MODEL_ALERT_DELAY_MS,60_000);
	for (const start of [undefined,null,NaN,now+1,now-60_000]) assert.equal(modelAlert(member,start,now),null);
	assert.deepEqual(modelAlert(member,now-60_001,now),{kind:'timeout',at:now-60_001});
	const lastFailure = {at:now-100_000,category:'billing',provider:'p1',model:'m1'};
	const failed = {...member,lastFailure};
	assert.equal(modelAlert(failed,now-30_000,now),null);
	assert.deepEqual(modelAlert(failed,now-70_000,now),{kind:'timeout',at:now-70_000});
	for (const change of [{lastRecoveredAt:lastFailure.at},{lastRetryRequestedAt:now},{activatedAt:now},{routeStale:true},
		{config:{provider:'p2',model:'m1'}},{config:{provider:'p1',model:'m2'}},{config:{},configUpdatedAt:now}]) {
		assert.equal(modelAlert({...failed,...change},null,now),null);
	}
	for (const change of [{archived:true},{status:'archived'},{status:'retired'},{kind:'human'}]) {
		assert.equal(modelAlert({...failed,...change},null,now),null);
		assert.equal(modelAlert({...member,...change},now-65_000,now),null);
	}
	assert.equal(modelAlert(failed,null,now+600_000),null);
	assert.equal(modelAlert({...failed,status:'failed'},null,now+600_000).kind,'quota');
});

test('a first request started before session binding still times out, unlike a stale failure', () => {
	const start = 100;
	const member = {kind:'agent', status:'running', activatedAt:start+5, lastFailure:{at:start-10, category:'billing'}};
	const now = start + MODEL_ALERT_DELAY_MS + 1;
	assert.equal(modelAlert(member, start, now-1), null);
	assert.deepEqual(modelAlert(member, start, now), {kind:'timeout', at:start});
	assert.equal(modelAlert(member, null, now), null);
});

test('model alert reasons use the host failure category and distinguish transport and timeout codes', () => {
	const alert = failure => modelAlert({kind:'agent',status:'running',lastFailure:{at:10,...failure}},null,20);
	for (const [error,kind] of [
		[{status:401},'auth'],[{status:402},'quota'],[{status:429},'quota'],[{code:'ECONNRESET'},'network'],
		[{code:'TRANSPORT'},'network'],[{code:'TIMEOUT'},'timeout'],[{code:'ETIMEDOUT'},'timeout'],
		[{status:504},'timeout'],[{status:503},'unavailable'],[{status:404},'unavailable'],
		[{message:'模型不可用'},'unavailable'],[{message:'余额不足'},'quota'],
	]) assert.deepEqual(alert(classifyLlmFailure(error)),{kind,at:10});
	for (const category of ['policy','context_overflow','session','unknown']) assert.equal(alert({category,message:'tool failed'}),null);
	assert.equal(alert({category:'session',message:'session timeout'}),null);
});

test('classifies auth, billing, rate limit, network, model, context and policy failures', () => {
	assert.equal(classifyLlmFailure({ status: 401 }).category, FAILURE_CATEGORY.AUTH);
	assert.equal(classifyLlmFailure({ status: 402 }).humanRequired, true);
	assert.equal(classifyLlmFailure({ status: 429 }).retryable, true);
	assert.equal(classifyLlmFailure({ code: 'ECONNRESET' }).category, FAILURE_CATEGORY.NETWORK);
	assert.equal(classifyLlmFailure({ status: 500 }).category, FAILURE_CATEGORY.SERVER);
	assert.equal(classifyLlmFailure({ status: 404, message: 'model not found' }).action, 'fallback');
	assert.equal(classifyLlmFailure({ message: 'maximum context length exceeded' }).category, FAILURE_CATEGORY.CONTEXT_OVERFLOW);
	assert.equal(classifyLlmFailure({ status: 400, message: 'content policy refusal' }).category, FAILURE_CATEGORY.POLICY);
	assert.equal(classifyLlmFailure({ message: 'odd failure' }).retryable, false);
});

test('retryDecision falls back within budget and stops when exhausted', () => {
	const config = {
		provider: 'p1',
		model: 'm1',
		fallback: [{ provider: 'p2', model: 'm2' }],
		retry: { maxAttempts: 2 },
	};
	const first = retryDecision(classifyLlmFailure({ status: 429 }), config, 1);
	assert.equal(first.action, 'fallback');
	assert.deepEqual(first.patch, { provider: 'p2', model: 'm2' });
	const onBackup = { ...config, ...first.patch, fallback:[...config.fallback, {provider:'p3',model:'m3'}] };
	assert.equal(retryDecision(classifyLlmFailure({status:503}), onBackup, 1).patch.provider,'p3');
	const second = retryDecision(classifyLlmFailure({ status: 429 }), config, 2);
	assert.equal(second.action, 'fail');
	const noFallback = retryDecision(classifyLlmFailure({ status: 500 }), { ...config, fallback: [] }, 1);
	assert.equal(noFallback.action, 'retry');
	assert.equal(retryDecision(classifyLlmFailure({ status: 402 }), config, 1).action, 'fail');
});

test('member config validates model, context, fallback and budgets', () => {
	const config = normalizeMemberConfig({
		provider: 'deepseek',
		model: 'deepseek-chat',
		maxTokens: 8192,
		contextWindow: 65536,
		compactionThreshold: 0.8,
		fallback: [{ provider: 'deepseek', model: 'deepseek-reasoner' }],
		retry: { maxAttempts: 3 },
	});
	assert.equal(config.preset, 'standard');
	assert.equal(config.retry.maxAttempts, 3);
	assert.equal(config.fallback.length, 1);
	assert.equal(normalizeMemberConfig({ preset: 'ptc' }).preset, 'ptc');
	assert.deepEqual(buildAgentOptions(config), { provider: 'deepseek', model: 'deepseek-chat', maxTokens: 8192 });
	assert.throws(() => normalizeMemberConfig({ preset: 'turbo' }), DomainError);
	assert.throws(() => normalizeMemberConfig({ fallback: [1, 2, 3, 4] }), DomainError);
	assert.throws(() => normalizeMemberConfig({ contextWindow: 100 }), DomainError);
	assert.throws(() => normalizeMemberConfig({ compactionThreshold: 1.2 }), DomainError);
});

test('config patch versions only on real change and enforces Team policy', () => {
	const current = normalizeMemberConfig({ provider: 'p1', model: 'm1' });
	const changed = applyMemberConfigPatch(current, { model: 'm2' }, { policy: { allowedModels: ['m1', 'm2'] } });
	assert.equal(changed.changed, true);
	assert.equal(changed.config.configVersion, 1);
	assert.equal(changed.config.model, 'm2');
	const same = applyMemberConfigPatch(changed.config, { model: 'm2' }, { configVersion: 1 });
	assert.equal(same.changed, false);
	assert.equal(same.config.configVersion, 1);
	assert.throws(
		() => applyMemberConfigPatch(current, { model: 'other' }, { policy: { allowedModels: ['m1'] } }),
		(error) => error instanceof DomainError && error.code === 'E_CONFIG_POLICY',
	);
	assert.throws(
		() => validateMemberConfigPolicy(normalizeMemberConfig({ retry: { maxAttempts: 5 } }), { maxAttempts: 2 }),
		DomainError,
	);
});

test('defaults keep context budgets bounded and no timer fields exist', () => {
	assert.equal(DEFAULT_MEMBER_CONFIG.retry.maxAttempts, 3);
	assert.equal(DEFAULT_MEMBER_CONFIG.fallback.length, 0);
	assert.equal('retryDelayMs' in DEFAULT_MEMBER_CONFIG.retry, false);
});

test('a throttled response carrying quota wording is a rate limit, not fatal billing', async () => {
	const { classifyLlmFailure, retryDecision } = await import('../lib/runtime/failure-policy.js');
	const failure = classifyLlmFailure({ status: 429, message: 'insufficient quota for this minute; rate limit hit' });
	assert.equal(failure.category, 'rate_limit');
	assert.equal(failure.retryable, true);
	// 有备用路由时必须能换路，而不是当成计费错误直接停
	const decision = retryDecision(failure, { provider: 'p', model: 'm', fallback: [{ provider: 'p2', model: 'm2' }] }, 1);
	assert.equal(decision.action, 'fallback');
});
