import { isDeepStrictEqual } from 'node:util';
import { ERRORS, fail } from '../domain/errors.js';
import { mentionChecks, mentionRules } from './mention-rules.js';
import { boundaryChecks, mentionEvidence } from './mention-evidence.js';
import { checkDecisionEvidence, checkDecisions, decisionProof } from './mention-decisions.js';

// DSH Markdown has the same lines under LF and CRLF. Only transfer an
// exact trusted input with a plain roster, no options or mixed line endings.
// An explicit history entry always wins over a generated counterpart.
function newlineProofs(history) {
	const known=new Set(), twins=new Map();
	let index=0;
	for (const {fn,args,cases} of history) for (const [text,expected,...tail] of cases) {
		++index;
		if (fn!=='findMentions' || typeof text!=='string') continue;
		const rest=[...args,...tail];
		known.add(JSON.stringify([text,...rest]));
		if (rest.length!==1 || !Array.isArray(rest[0]) || !Array.isArray(expected) ||
			!text.includes('\n') || text.includes('\r') || !text.includes('`') ||
			rest[0].some(m=>typeof m?.name!=='string' || /[\r\n]/.test(m.name))) continue;
		const input=text.replaceAll('\n','\r\n');
		const key=JSON.stringify([input,...rest]);
		twins.set(key,{expected,witness:index,rule:'同一名单及 Markdown 文本仅将 LF 换为 CRLF，点名结果不变'});
	}
	for (const key of known) twins.delete(key);
	return twins;
}

// Add only after the reviewer registered new cases. Bound cost, vary
// structure and keep passing probes private like other independent checks.
export function lineEndingChecks(history,registered,ruleSet) {
	if (ruleSet!=='dsh-mentions-v1') return [];
	const twins=newlineProofs(history);
	for (const {args,cases} of registered) for (const [text,,...tail] of cases)
		twins.delete(JSON.stringify([text,...args,...tail]));
	const kinds=new Set(), rows=[];
	for (const [key,{expected}] of twins) {
		const [text,members]=JSON.parse(key);
		const kind=[text.includes('```'),text.includes('> '),/[-+*] /.test(text),text.includes('dsh-session:')].join();
		const row=[text,expected,members];
		if (kinds.has(kind) || Buffer.byteLength(JSON.stringify(row))>1024) continue;
		kinds.add(kind);
		rows.push(row);
		if (rows.length===8) break;
	}
	return rows;
}

// A permutation is only meaningful when a witnessed grammar accounted for
// every mention. Never infer membership from the submitted answer itself.
function permuted(proposed,expected) {
	if (!Array.isArray(proposed) || proposed.length!==expected.length ||
		new Set(proposed).size!==expected.length) return false;
	return expected.every(id=>proposed.includes(id)) && !isDeepStrictEqual(proposed,expected);
}

// Compile only from the trusted prefix. A second resolver may support a
// different family of inputs, but may never break a tie by precedence.
function independent(history,ruleSet,decisions) {
	if (!history.length || ruleSet!=='dsh-mentions-v1') return ()=>undefined;
	const choices=checkDecisions(ruleSet,decisions);
	const address=mentionEvidence(history), derive=mentionRules(history), check=mentionChecks(history);
	const twins=newlineProofs(history);
	return input=>{
		const twin=twins.get(JSON.stringify(input));
		if (twin) return {...twin,verified:true};
		const proofs=[address(input),derive(input),check(input)].filter(Boolean);
		const decided=decisionProof(input,choices);
		if (decided) {
			for (const proof of proofs) checkDecisionEvidence(decided,proof.expected);
			return decided;
		}
		if (!proofs.length || proofs.some(p=>!isDeepStrictEqual(proofs[0].expected,p.expected))) return;
		return proofs.find(p=>p.verified) ?? proofs[0];
	};
}

// Determine the expected result without consulting the patch or its output.
// A registered case can be explained, never rewritten. A live failure may
// be called a defect only if the independent rule agrees with its full vector.
export function failureRulings(history,suites,indices,ruleSet,decisions) {
	if (!indices.size || !history.length || ruleSet!=='dsh-mentions-v1') return [];
	const resolve=independent(history,ruleSet,decisions);
	const groups=new Map();
	let index=0;
	for (const {fn,args,cases} of suites) for (const [first,expected,...tail] of cases) {
		if (!indices.has(++index) || fn!=='findMentions') continue;
		const input=[first,...args,...tail];
		const proof=resolve(input);
		if (!proof || !isDeepStrictEqual(expected,proof.expected)) continue;
		const {rule,witness}=proof;
		const group=groups.get(rule) ?? {verdict:'defect',rule,...(witness!==undefined && {witness}),indices:[]};
		group.indices.push(index);
		groups.set(rule,group);
	}
	return [...groups.values()];
}

// Resolve *before* observing the subject. The effective argument vector is
// independent of the grouping used by the reviewer. Object property order can
// be observable by arbitrary exports, so do not sort, coerce or fuzz keys.
export function reconcileSuite(history,registered,suite,ruleSet,decisions) {
	const inputs=new Map();
	const enabled=ruleSet==='dsh-mentions-v1' && suite.fn==='findMentions';
	const resolve=enabled ? independent(history,ruleSet,decisions) : undefined;
	const conflicts=[];
	let index=0;
	function remember(key,expected,witness) {
		const prior=inputs.get(key);
		if (prior && !isDeepStrictEqual(prior.expected,expected))
			fail(ERRORS.INVALID_STATE,'同一组实参有互相矛盾的期望，请对照原要求核实。已登记项不能改写，有争议请用 askHuman。');
		if (prior) return false;
		inputs.set(key,{expected,witness});
		return true;
	}
	for (const group of [history,registered]) {
		for (const {args,cases} of group) for (const [input,value,...tail] of cases) {
			++index;
			remember(JSON.stringify([input,...args,...tail]),value,group===history?index:undefined);
		}
	}
	const cases=[];
	for (const [i,[input,proposed,...tail]] of suite.cases.entries()) {
		const args=[input,...suite.args,...tail];
		const key=JSON.stringify(args);
		const prior=inputs.get(key);
		// A previous QA suggestion on this card is immutable but is never
		// independently confirmed evidence for another suggestion.
		let proof;
		if (prior?.witness) proof={...prior,rule:'同一完整实参已有独立验收记录'};
		else if (resolve) {
			const found=resolve(args);
			if (found && permuted(proposed,found.expected))
				proof={...found,rule:found.rule+'。按首次有效点名的出现顺序去重，不能按成员表顺序排列'};
			else if (found && (found.verified || isDeepStrictEqual(proposed,found.alternative) ||
				found.shifted && isDeepStrictEqual(proposed,found.shifted))) proof=found;
		}
		const expected=proof ? proof.expected : proposed;
		const added=remember(key,expected);
		if (added) cases.push([input,expected,...tail]);
		if (proof && !isDeepStrictEqual(expected,proposed)) {
			conflicts.push({row:i+1,...(proof.witness!==undefined && {witness:proof.witness}),rule:proof.rule,proposed,expected,added});
		}
	}
	return {cases,conflicts};
}

// This pass runs BEFORE the submitted files are executed, including when
// recovering an older frozen journal. No actual result can become an oracle.
// Keep undecidable rows in the suite. They still block acceptance on failure.
export function screenExpectations(history,suites,ruleSet,decisions) {
	const strict=ruleSet==='dsh-mentions-v1' && history.length>0;
	const resolve=independent(history,ruleSet,decisions);
	const contrasts=new Map();
	if (strict) for (const [input,expected,...tail] of boundaryChecks(history,ruleSet))
		contrasts.set(JSON.stringify([input,...tail]),expected);
	const inherited=history.reduce((n,g)=>n+g.cases.length,0);
	const proofs=new Map(), conflicts=new Map();
	let index=inherited;
	for (const {fn,args,cases} of suites.slice(history.length)) for (const [input,expected,...tail] of cases) {
		++index;
		if (!strict || fn!=='findMentions') continue;
		const argv=[input,...args,...tail];
		const probe=contrasts.get(JSON.stringify(argv));
		const found=resolve(argv);
		if (probe && found && !isDeepStrictEqual(probe,found.expected)) continue;
		const proof=found ?? (probe && {rule:'由已确认名单及独立边界解析得到的对照',expected:probe,verified:true});
		if (!proof) continue;
		const basis={rule:proof.rule,...(proof.witness && {witness:proof.witness})};
		if (isDeepStrictEqual(expected,proof.expected)) proofs.set(index,basis);
		else if (proof.verified || isDeepStrictEqual(proof.alternative,expected) ||
			isDeepStrictEqual(proof.shifted,expected) || permuted(expected,proof.expected))
			conflicts.set(index,basis);
	}
	return {strict,inherited,proofs,conflicts,summary:{
		verified:proofs.size,conflicting:conflicts.size,unconfirmed:index-inherited-proofs.size-conflicts.size,
	}};
}

// Failure identity is its position in the sealed immutable prefix, not
// model wording or equality of two outputs. A different wrong output for
// the same disputed assertion cannot authorize another repair.
export function diagnoseFailures(screen,failures,prior) {
	const blocked=[], defects=[], repeats=[];
	const {strict,inherited,proofs,conflicts}=screen;
	for (const {index} of failures) {
		const repeated=!!prior && Object.hasOwn(prior,index);
		if (repeated) repeats.push(index);
		if (index<=inherited || proofs.has(index)) defects.push(index);
		else if (strict || repeated) blocked.push(index);
	}
	return {blocked,defects,repeats,conflicts:[...conflicts.keys()]};
}
