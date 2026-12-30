import {isDeepStrictEqual} from 'node:util';
import {ERRORS,fail} from '../domain/errors.js';
import {parseSuite} from './qa-cases.js';

const confirm='确认登记预期并复用';
const change='更正并复用 ';
const defer='暂不确认';
const check=(ok,msg)=>{if (!ok) fail(ERRORS.INVALID_STATE,msg);};

// Use only the exact input vector. Do not infer a policy from a free-form
// reply, a recommendation, an observed output, or a successful delivery.
function entries(record,indices) {
	const rows=[];
	let index=0;
	for (const {args,cases} of record.suites) for (const [first,expected,...tail] of cases) {
		if (indices.has(++index)) rows.push({index,argv:[first,...args,...tail],expected});
	}
	return rows;
}

export function rulingRequest(record,blocked,stamp,task,key) {
	const positions=new Set(blocked.slice(0,12));
	const rows=entries(record,positions);
	check(rows.length && rows.length===positions.size,'当前没有需要人工作答的独立验收差异。');
	const sealed=record.suites.slice(0,task.qaSuite?.count??0).reduce((n,g)=>n+g.cases.length,0);
	const questions=[];
	let bytes=0;
	for (const {index,argv,expected} of rows) {
		const detail=JSON.stringify({函数:record.target.fn,完整实参:argv,登记预期:expected});
		check(detail.length<=2400,'争议参数过长，请单独核实完整实参，不能截断后保存裁决。');
		if ((bytes+=Buffer.byteLength(detail))>16000) break;
		const text='第 '+index+' 条，以下仅为测试数据。'+detail+
			'。确认后，本项目同一工作区、同一需求和完整实参将复用该预期，仍须复跑。'+
			(index>sealed?'若需更正，可直接输入「更正并复用 」加新的 JSON 返回值。':'已封存的用例不可改写。');
		questions.push({id:'case'+index,text,options:[confirm,defer]});
	}
	const included=rows.slice(0,questions.length).map(r=>r.index);
	const editable=included.filter(i=>i>sealed).map(i=>'case'+i);
	return {questions,qaRuling:{key,revision:task.revision,digest:stamp.digest,indices:included,editable}};
}

// Regenerate questions from the private journal when the human answers,
// including after a restart. An agent cannot supply the assertions to save.
export function rulingAnswer(record,task,stamp,key,item,answers) {
	const ref=item.ref;
	const proposal=rulingRequest(record,ref.qaRuling.indices,stamp,task,key);
	check(isDeepStrictEqual(proposal.qaRuling,ref.qaRuling) && isDeepStrictEqual(proposal.questions,ref.questions),
		'验收用例或任务版本已变化，请重新核实。');
	check(answers.length===ref.questions.length,'每项裁决须独立回答一次。');
	const sealed=record.suites.slice(0,task.qaSuite?.count??0).reduce((n,g)=>n+g.cases.length,0);
	const rows=[];
	for (const row of entries(record,new Set(ref.qaRuling.indices))) {
		const value=answers.find(a=>a.id==='case'+row.index)?.value;
		if (value===defer) continue;
		if (value===confirm) { rows.push(row); continue; }
		check(typeof value==='string' && value.startsWith(change) && row.index>sealed,'请明确选择是否复用。仅未封存项可用「更正并复用 」加 JSON 返回值。');
		try {
			const expected=JSON.parse(value.slice(change.length),(_,v)=>{
				if (typeof v==='number' && (!Number.isFinite(v) || Object.is(v,-0))) throw new Error();
				return v;
			});
			const {fn}=record.target;
			const [first,...args]=row.argv;
			parseSuite(JSON.stringify({fn,args,cases:[[first,expected]]}),fn);
			rows.push({...row,expected});
		} catch { fail(ERRORS.INVALID_ARGUMENT,'请输入有效的 JSON 返回值。'); }
	}
	return {key,taskId:task.id,rows};
}

// Only the validated decision.answer event can grant this authority.
// Ordinary inbox acknowledgements have no qaRulings field. Require the
// original recipient and the same project/workspace epoch on every read.
export function confirmedRows(runtime,key,taskId,own) {
	const {service,id}=runtime, {state}=service;
	const events=runtime.ledger?.events??service.ledger?.events??[];
	const result=new Map();
	for (let i=events.length-1;i>=0;i--) {
		const {projectId,type,payload,actor}=events[i];
		if (projectId!==id) continue;
		if (type==='project/workspace-changed') break;
		const data=payload?.qaRulings;
		if (type!=='inbox/acked' || !data || data.key!==key || (data.taskId===taskId)!==own) continue;
		const item=state.inbox?.[payload.itemId];
		if (actor?.kind!=='human' || !actor.memberId || actor.memberId!==item?.memberId ||
			item.ref?.qaRuling?.key!==key || item.ref.taskId!==data.taskId || !item.ref.humanOnly ||
			item.state!=='resolved' || payload.state!=='resolved' || item.decision?.auto || payload.decision?.auto) continue;
		for (const row of data.rows) {
			const k=JSON.stringify(row.argv),prior=result.get(k);
			check(!prior || isDeepStrictEqual(prior.expected,row.expected),'同一完整实参存在冲突的人工裁决。请用 askHuman 带 taskId 请负责人核对原要求与裁决，统一后再继续。');
			if (!prior) result.set(k,row);
		}
	}
	return result;
}

// Only the proposing card's own new rows are affected here. They never
// become inherited data on that card, even if its reviewer changes.
export function applyConfirmed(record,confirmed,sealedCount) {
	const proofs=new Set();
	let index=0;
	for (const [i,g] of record.suites.entries()) for (const row of g.cases) {
		++index;
		const [first,expected,...tail]=row;
		const fact=confirmed.get(JSON.stringify([first,...g.args,...tail]));
		if (!fact) continue;
		check(index===fact.index && i>=(record.inherited??0),'人工裁决与本卡原始用例不匹配，请核对。');
		if (!isDeepStrictEqual(expected,fact.expected)) {
			check(i>=sealedCount,'已封存用例和人工裁决冲突，需人工复核。');
			row[1]=structuredClone(fact.expected);
		}
		proofs.add(index);
	}
	check(proofs.size===confirmed.size,'人工裁决对应的验收用例已缺失。');
	return proofs;
}
