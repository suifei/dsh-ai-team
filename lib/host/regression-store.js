import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ERRORS, fail } from '../domain/errors.js';
import { parseSuite } from './qa-cases.js';
import { confirmedRows } from './qa-rulings.js';
import { screenExpectations } from './qa-expectations.js';
import { checkDecisions, checkDecisionHistory, decisionChecks } from './mention-decisions.js';

const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');
const damaged = '历史验收用例缺失或与验收记录不符。保留现场，用 askHuman 核对项目记录或交由人工独立验收。';
const capacity = '历史独立用例超过自动复跑容量。请用 askHuman 安排分组独立验收，不得截掉旧用例。';

function check(ok, message = damaged) {
	if (!ok) fail(ERRORS.INVALID_STATE, message);
}

// Only strip the exact line attached by includeBaseline for this very task.
// A hash or any other text in the user's own request remains significant.
function contract(id, root, task, target) {
	let body = task.resultDefinition;
	const note = '\n开工基线 ' + task.deliveryBase + '。交单和验收时对照该提交核对修改范围，包含未跟踪文件。';
	if (/^(?:[a-f\d]{40}|[a-f\d]{64})$/.test(task.deliveryBase) && body.endsWith(note)) body = body.slice(0,-note.length);
	return digest([id, root, task.title, body, task.qaChecklist, task.writeScopes, target.file, target.test, target.fn]);
}

export { contract as regressionKey };

function privateDirectory(dir, root) {
	const path = realpathSync(dir);
	const location = relative(realpathSync(root),path);
	check(isAbsolute(location) || location==='..' || location.startsWith('..'+sep),
		'项目账本目录不能位于受测工作区内。请先核对项目设置。');
	return path;
}

function readRecord(path, optional = false) {
	let fd;
	try {
		fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
		const stat = fstatSync(fd);
		check(stat.isFile() && stat.nlink===1 && stat.size<=2*1024*1024);
		if (process.getuid) check(stat.uid===process.getuid() && (stat.mode & 0o077)===0);
		const {checksum,...record} = JSON.parse(readFileSync(fd,'utf8'));
		check(checksum===digest(record));
		return record;
	} catch (error) {
		if (optional && fd===undefined && error.code==='ENOENT') return;
		fail(ERRORS.INVALID_STATE,damaged);
	} finally {
		if (fd!==undefined) closeSync(fd);
	}
}

// Bound actual work and journal size, independent of how many commands
// whole suites need. Leave space for two failure maps in the 2 MiB journal
// and reserve a full batch for the current reviewer's own probes.
const commandLimit={rows:256,bytes:48000};
const replayLimit={rows:4096,bytes:768000};
const historyLimit={rows:replayLimit.rows-commandLimit.rows,bytes:replayLimit.bytes-commandLimit.bytes};

// Keep the existing command, result-size and per-suite limits. A whole
// suite stays in one sandbox invocation, with its original order intact.
export function regressionBatches(suites,ruleSet) {
	check(ruleSet===undefined || ruleSet==='dsh-mentions-v1','验收规则与指定导出或文件不符。');
	const batches=[];
	let count=0,bytes=2,total=0,totalBytes=2;
	for (const suite of suites) {
		const size=Buffer.byteLength(JSON.stringify(suite));
		const n=suite.cases.length;
		check(size+2<=commandLimit.bytes && n>0 && n<=commandLimit.rows,capacity);
		totalBytes+=size+Number(total>0);
		total+=n;
		check(total<=replayLimit.rows && totalBytes<=replayLimit.bytes,capacity);
		if (!count || count+n>commandLimit.rows || bytes+size+1>commandLimit.bytes) {
			batches.push([]);
			count=0;
			bytes=2;
		}
		batches.at(-1).push(suite);
		bytes+=size+Number(count>0);
		count+=n;
	}
	return batches;
}

// Deduplicate by the actual argument list, even if different QA sessions
// encoded the same invocation using different fixed and trailing arguments.
function collection(fn,batched) {
	const limit=batched ? historyLimit : commandLimit;
	const inputs = new Map();
	const suites = [];
	let accepted=0,unverified=0,bytes=2;
	function add(batch,policy) {
		check(Array.isArray(batch) && batch.length>0);
		const fresh=[], pending=new Map();
		let duplicates=0,isolated=0;
		for (const raw of batch) {
			let suite;
			try { suite = parseSuite(JSON.stringify(raw),fn); }
			catch { fail(ERRORS.INVALID_STATE,damaged); }
			const unique = [];
			for (const row of suite.cases) {
				const [first,expected,...tail] = row;
				const key = digest([first,...suite.args,...tail]);
				const duplicate=pending.get(key), previous=inputs.get(key);
				if (duplicate || previous) {
					check(isDeepStrictEqual((duplicate??previous).expected,expected),
						'历史独立用例对同一输入的期望互相矛盾。请用 askHuman 核实原要求和用例，不能自行覆盖或删除。');
					if (duplicate) ++duplicate.copies;
					else if (previous.confirmed) ++duplicates;
					else ++isolated;
					continue;
				}
				pending.set(key,{expected,copies:1});
				check(pending.size<=limit.rows,capacity);
				unique.push(row);
			}
			if (unique.length) fresh.push({...suite,cases:unique});
		}
		const verified=policy && fresh.length ? policy(fresh) : undefined;
		const entries=pending.entries();
		let index=0,added=0;
		for (const suite of fresh) {
			const cases=[];
			for (const row of suite.cases) {
				const [key,{expected,copies}]=entries.next().value;
				++index;
				const confirmed=!verified || verified.has(index);
				inputs.set(key,{expected,confirmed});
				if (!confirmed) {
					// Preserve contradictions across receipts regardless of their
					// order. Do not charge isolated rows to the replay capacity.
					check(++unverified<=limit.rows,capacity);
					isolated+=copies;
					continue;
				}
				duplicates+=copies-1;
				check(++accepted<=limit.rows,capacity);
				cases.push(row);
				++added;
			}
			if (cases.length) {
				const group={...suite,cases};
				bytes+=Buffer.byteLength(JSON.stringify(group))+Number(suites.length>0);
				check(bytes<=limit.bytes,capacity);
				suites.push(group);
			}
		}
		return {added,duplicates,isolated};
	}
	return {add,suites};
}

// Reuse only the indices independently proved against the exact private
// seed and candidate vectors. Never cache case contents, a run result or
// authority to read a record. Both seals are checked again on every read.
const screened=new Map();
function independentPolicy(seed) {
	const policy=digest(seed);
	return suites=>{
		const key=digest([policy,suites]);
		if (screened.has(key)) return screened.get(key);
		const screen=screenExpectations(seed.suites,[...seed.suites,...suites],seed.ruleSet,seed.decisions);
		check(screen.strict);
		const verified=new Set([...screen.proofs.keys()].map(i=>i-screen.inherited));
		if (screened.size>=32) screened.delete(screened.keys().next().value);
		screened.set(key,verified);
		return verified;
	};
}

const seedPath = (dir,key) => join(dir,'qa-seed-'+key+'.json');

function checkBasis(basis) {
	check(typeof basis==='string' && basis.trim() && basis.length<=480);
}

// The original vector digest remains valid for older journals. Seal the
// optional explanation separately, bound to this task and export. Neither
// the explanation nor its digest is a substitute for rerunning the probes.
export function basisSeal({identity,target,basis,decisions}) {
	if (basis===undefined && decisions===undefined) return {};
	if (basis!==undefined) checkBasis(basis);
	return {basisDigest:digest([identity,target,basis,...(decisions?[decisions]:[])])};
}

// Explicit local provisioning only. There is no workspace discovery or team
// tool to install a seed. Only JSON vectors, never a command or a loader,
// are accepted, and the caller must independently select the same target.
function checkRuleSet(name,target) {
	check(name==='dsh-mentions-v1' && target.fn==='findMentions' &&
		target.file==='lib/domain/rich-message.js' && target.test==='test/rich-message.test.js',
		'验收规则与指定导出或文件不符。');
}

export function installRegressionSeed({dir,id,root,task,target,suites,basis,ruleSet,decisions,batched=false}) {
	check(id && task.title && task.resultDefinition && task.qaChecklist?.length &&
		task.writeScopes?.length===2 && target.file!==target.test &&
		[target.file,target.test].every(file=>task.writeScopes.includes(file) && /^[\w][\w.-]*(?:\/[\w-][\w.-]*)*\.m?js$/.test(file)));
	const key = contract(id,root,task,target);
	const path = seedPath(privateDirectory(dir,root),key);
	const data = collection(target.fn,batched===true);
	data.add(suites);
	regressionBatches(data.suites,ruleSet);
	const record = {key,suites:data.suites};
	// A trusted local operator can select a built-in rule set. The reviewer,
	// task description, workspace and prior model verdicts cannot enable one.
	if (ruleSet!==undefined) {
		checkRuleSet(ruleSet,target);
		record.ruleSet=ruleSet;
	}
	const choices=checkDecisions(ruleSet,decisions);
	if (choices) {
		checkDecisionHistory(choices,data.suites);
		record.decisions=choices;
	}
	// Optional review evidence is descriptive only. Never use it to change
	// a verdict, a runner argument or a task's acceptance criteria.
	if (basis!==undefined) {
		checkBasis(basis);
		record.basis=basis;
	}
	const existing = readRecord(path,true);
	if (existing) check(isDeepStrictEqual(existing,record),'该项目已有不同的受信任用例，不能覆盖。请先核对来源。');
	else writeFileSync(path,JSON.stringify({...record,checksum:digest(record)}),{flag:'wx',mode:0o600});
	return {count:data.suites.reduce((n,s)=>n+s.cases.length,0),digest:digest(record)};
}

/** Reuse vectors and their verified basis. Prior verdicts never carry forward. */
export function regressionSuites(runtime,task,root,target,onBasis,{batched=false,onRuleSet,onPromotion,onConfirmed}={}) {
	const {service,id,dir} = runtime;
	const {state} = service;
	if (state.projects[id]?.workspacePath!==root || runtime.participant || runtime.collaboration || service.collaboration) return [];
	const directory = privateDirectory(dir,root);
	const key = contract(id,root,task,target);
	const bases = new Set();
	const seed = readRecord(seedPath(directory,key),true);
	const data=collection(target.fn,batched===true);
	const decisions=checkDecisions(seed?.ruleSet,seed?.decisions);
	if (seed) {
		check(seed.key===key);
		if (seed.ruleSet!==undefined) checkRuleSet(seed.ruleSet,target);
		data.add(seed.suites);
		if (decisions) data.add(decisionChecks(decisions));
		if (seed.basis!==undefined) {
			checkBasis(seed.basis);
			bases.add(seed.basis);
		}
	}
	// Explicit human decisions are exact regression inputs, never a blanket
	// waiver. Subject them to the same conflict, dedup and capacity checks.
	const confirmed=confirmedRows(runtime,key,task.id,false);
	for (const {argv:[input,...args],expected} of confirmed.values())
		data.add([{fn:target.fn,args,cases:[[input,expected]]}]);
	checkDecisionHistory(decisions,data.suites);
	const promotion={cards:0,verified:0,added:0,duplicates:0,isolated:0};
	let policy, prefixDigest;
	const events = runtime.ledger?.events ?? service.ledger?.events ?? [];
	for (let i=events.length-1; i>=0; --i) {
		const {type,projectId,actor,payload,at} = events[i];
		if (projectId!==id) continue;
		if (type==='project/workspace-changed') break;
		if (type!=='task/accepted' || actor?.kind!=='agent' || !payload?.qaSuite || payload.selfExecuted) continue;
		const previous = state.tasks[payload.taskId];
		// A thread may contain additional requirements outside the stored
		// contract. Never transfer them to an otherwise identical new card.
		const thread=state.threads?.[payload.taskId];
		if (thread?.headSeq || thread?.entries?.length) continue;
		if (!previous || previous.id===task.id || previous.tombstone || previous.status!=='done' ||
			previous.acceptedAt!==at || previous.revision!==payload.revision || previous.humanExecuted ||
			!previous.codeDelivery || !previous.qaRequired || !previous.deliveryBase ||
			previous.reviewerId!==actor.memberId || payload.reviewerId!==actor.memberId ||
			previous.assigneeId===actor.memberId || previous.claimHistory?.includes(actor.memberId) ||
			contract(id,root,previous,target)!==key) continue;

		const record = readRecord(join(directory,'qa-'+digest([id,previous.id])+'.json'));
		const identity = digest([id,root,previous.id,previous.deliveryBase,previous.title,previous.resultDefinition,
			previous.writeScopes,previous.qaChecklist]);
		const {qaSuite,qaRun} = payload;
		check(record.identity===identity && Array.isArray(record.suites) && record.suites.length>0 && record.suites.length===qaSuite.count &&
			qaSuite.digest===digest([record.identity,record.target,record.suites]));
		if (!isDeepStrictEqual(record.target,target)) continue;
		check(qaRun?.failed===0 && Number.isSafeInteger(qaRun.revision) && qaRun.revision===previous.submittedRevision &&
			record.suites.every(s=>Array.isArray(s?.cases)) &&
			record.revision===qaRun.revision && qaRun.total===record.suites.reduce((n,s)=>n+s.cases.length,0));
		// Most archived journals begin with the same large seed. Both
		// journals have been checked above. Skip parsing it per row only
		// for a byte-identical prefix, never by an inherited count alone.
		let batch=record.suites, inherited=0;
		if (seed?.ruleSet) {
			policy??=independentPolicy(seed);
			prefixDigest??=digest(seed.suites);
			if (batch.length>=seed.suites.length && digest(batch.slice(0,seed.suites.length))===prefixDigest) {
				batch=batch.slice(seed.suites.length);
				inherited=qaRun.total-batch.reduce((n,s)=>n+s.cases.length,0);
			}
		}
		const {added,duplicates,isolated}=batch.length?data.add(batch,policy):{added:0,duplicates:0,isolated:0};
		promotion.cards++;
		promotion.added+=added;
		promotion.duplicates+=inherited+duplicates;
		promotion.verified+=inherited+added+duplicates;
		promotion.isolated+=isolated;
		if (qaSuite.basisDigest!==undefined) {
			check(qaSuite.basisDigest===basisSeal(record).basisDigest);
			// An old free-text note cannot change a provisioned policy.
			if (!policy && record.basis!==undefined) bases.add(record.basis);
		}
	}
	// Legacy single-command callers must still be able to add a probe.
	const smallest={fn:target.fn,args:[],cases:[[0,0]]};
	const batches=regressionBatches([...data.suites,smallest],seed?.ruleSet);
	check(batched===true || batches.length===1,capacity);
	// Delay notification until every matching receipt and vector was checked.
	// No guessing which explanation wins when distinct accounts exist.
	if (bases.size===1) onBasis?.(bases.values().next().value);
	if (seed?.ruleSet!==undefined && bases.size<=1) onRuleSet?.(seed.ruleSet,decisions);
	if (confirmed.size) onConfirmed?.(confirmed.size);
	if (promotion.cards) onPromotion?.(promotion);
	return data.suites;
}
