import { isDeepStrictEqual } from 'node:util';
import { ERRORS, fail } from '../domain/errors.js';
import { classifyDispute } from './mention-evidence.js';

// These are the subjects of the choices, never their defaults. Do not
// infer a policy from prose, passing runs or a single human-approved row.
const subjects={
	'han-label':'单汉字前缀、．或｡接未定汉字域名标签的点名',
	quotes:'孤立双引号和逗号后，完整带引号邮箱内的点名',
	'at-mail':'紧接完整邮箱前的 @ 对该邮箱本地名的点名',
};
const conflict='开工核对发现已确认的验收规则冲突。暂停执行，用 askHuman 带 taskId 请负责人核对原要求、受信规则与逐例裁决，统一后再认领。';
const statement=(kind,value)=>subjects[kind]+(value===0?'不唤醒':'唤醒');

export function checkDecisions(ruleSet,decisions) {
	if (decisions===undefined) return;
	const invalid=()=>fail(ERRORS.INVALID_STATE,'验收裁决须由受信 dsh-mentions-v1 种子明确指定，每项只允许整数 0 或 1。');
	if (ruleSet!=='dsh-mentions-v1' || !decisions || typeof decisions!=='object' ||
		Object.getPrototypeOf(decisions)!==Object.prototype) invalid();
	for (const key of Reflect.ownKeys(decisions)) {
		const desc=Object.getOwnPropertyDescriptor(decisions,key);
		if (!Object.hasOwn(subjects,key) || !desc.enumerable ||
			!(Object.is(desc.value,0) || desc.value===1)) invalid();
	}
	const choices=Object.keys(subjects).filter(k=>Object.hasOwn(decisions,k));
	if (choices.length) return Object.fromEntries(choices.map(k=>[k,decisions[k]]));
}

export function decisionProof(argv,decisions) {
	if (!decisions) return;
	const dispute=classifyDispute(argv);
	if (!dispute || !Object.hasOwn(decisions,dispute.kind)) return;
	const {kind,alternatives}=dispute, value=decisions[kind];
	return {expected:alternatives[value],verified:true,rule:'受信规则已明确，'+statement(kind,value)};
}

export function checkDecisionEvidence(proof,expected) {
	if (proof && !isDeepStrictEqual(proof.expected,expected))
		fail(ERRORS.INVALID_STATE,proof.rule+'。'+conflict);
}

// Check the trusted prefix *before* starting work. Proposed QA cases are
// not part of this prefix and are reconciled separately before execution.
export function checkDecisionHistory(decisions,suites) {
	if (!decisions) return;
	for (const {fn,args,cases} of suites) {
		if (fn!=='findMentions') continue;
		for (const [input,expected,...tail] of cases)
			checkDecisionEvidence(decisionProof([input,...args,...tail],decisions),expected);
	}
}

export function decisionBrief(decisions,exact=0) {
	const fixed=[],pending=[];
	for (const [kind,description] of Object.entries(subjects)) {
		if (decisions && Object.hasOwn(decisions,kind)) fixed.push(statement(kind,decisions[kind]));
		else pending.push(description);
	}
	return '仅限普通正文、无附加选项且边界明确。'+
		(fixed.length?'本需求已确认，'+fixed.join('，')+'。':'')+
		(exact?'另有 '+exact+' 条人工裁决仅适用相同完整实参，照常复跑。':'')+
		(pending.length?'未决范围包括'+pending.join('、')+'。不猜预期，不据此退修。发现实际分歧时合并核实。':'')+
		'保留独立盲测，未核实的失败不能放行。';
}

// A written instruction can be missed by both author and reviewer. Compile
// each explicit choice into a permanent, executable check. These synthetic
// members are independent of the project's roster and private QA additions.
export function decisionChecks(decisions) {
	if (!decisions) return [];
	const members=['初夏','柏川','砚秋'].map((name,i)=>({kind:'agent',id:'rule'+i,name}));
	const inputs={
		'han-label':'@初夏 𠀞@柏川｡文档 @砚秋',
		quotes:'@初夏 初稿 "，另寄 "工单@柏川"@mail.example @砚秋',
		'at-mail':'@柏川@post.example @砚秋',
	};
	const cases=[];
	for (const kind of Object.keys(decisions)) {
		const text=inputs[kind];
		const match=classifyDispute([text,members]);
		if (match?.kind!==kind) fail(ERRORS.INVALID_STATE,'无法为已确认的验收规则构造独立检查，请核对规则版本。');
		cases.push([text,match.alternatives[decisions[kind]]]);
	}
	return cases.length?[{fn:'findMentions',args:[members],cases}]:[];
}
