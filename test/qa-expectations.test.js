import test from 'node:test';
import assert from 'node:assert/strict';
import { diagnoseFailures, failureRulings, lineEndingChecks, reconcileSuite, screenExpectations } from '../lib/host/qa-expectations.js';

const group=(...cases)=>({fn:'exported',args:[],cases});

test('full typed arguments take precedence over the proposed answer and grouping, even for null and false',()=>{
	const history=[{...group(['a',null,1],['b',false,1]),args:[{id:1}]}];
	const incoming=group(['a',0,{id:1},1],['b','wrong',{id:1},1],['a',true,{id:1},'1'],
		['a',true,{id:'1'},1],['a',[],{id:1}],['a',false,1,{id:1}]);
	const saved=structuredClone([history,incoming]);
	const {cases,conflicts}=reconcileSuite(history,[],incoming);
	assert.deepEqual(cases,incoming.cases.slice(2));
	assert.deepEqual(conflicts.map(c=>[c.row,c.witness,c.expected,c.added]),[[1,1,null,false],[2,2,false,false]]);
	assert.deepEqual([history,incoming],saved);
});

test('cannot promote a newly proposed or previously unaccepted answer to a trusted rule',()=>{
	assert.throws(()=>reconcileSuite([],[],group([1,2],[1,3])),/矛盾/);
	assert.throws(()=>reconcileSuite([group([0,1])],[group([1,2])],group([1,3])),/矛盾/);
	assert.throws(()=>reconcileSuite([group([1,2]),group([1,3])],[],group([2,4])),/矛盾/);
	const {cases,conflicts}=reconcileSuite([group([{a:1,b:2},1])],[],group([{b:2,a:1},2]));
	assert.deepEqual(cases,[[{b:2,a:1},2]]);
	assert.equal(conflicts.length,0);
});

const members=[{kind:'agent',name:'甲',id:'m'},{kind:'agent',name:'乙',id:'n',sessionId:'b'}];
const mentions=(...cases)=>({fn:'findMentions',args:[members],cases});

test('换行对照只继承已核实的完整输入，排除混合换行、选项、其他名单及既有预期',()=>{
	const rule='dsh-mentions-v1';
	const text='> `@甲\n> 字` @乙';
	const crlf=text.replace('\n','\r\n');
	const original=mentions([text,['n']],[text+'\r',[]],[text+'X',[],{leadingOnly:true}]);
	const candidate=mentions([crlf,['m']]);
	const frozen=structuredClone(original);
	assert.deepEqual(lineEndingChecks([original],[]),[]);
	assert.deepEqual(lineEndingChecks([original],[],rule),[[crlf,['n'],members]]);
	assert.deepEqual(lineEndingChecks([original],[candidate],rule),[]);
	assert.deepEqual(lineEndingChecks([original,candidate],[],rule),[]);
	assert.deepEqual(reconcileSuite([original],[],candidate,rule).cases,[[crlf,['n']]]);
	assert.equal(reconcileSuite([original],[],{...candidate,args:[members.slice(1)]},rule).conflicts.length,0);
	assert.equal(reconcileSuite([original,candidate],[],candidate,rule).conflicts.length,0);
	assert.equal(reconcileSuite([], [original],candidate,rule).conflicts.length,0);
	const suite={fn:'findMentions',args:[],cases:[[crlf,['n'],members]]};
	const [proof]=failureRulings([original],[original,suite],new Set([4]),rule);
	assert.equal(proof.witness,1);
	assert.match(proof.rule,/CRLF/);
	assert.deepEqual(failureRulings([original],[original,candidate],new Set([4]),rule),[]);
	assert.deepEqual(original,frozen);
});

const quote=['@甲 `样例 "@甲`"@乙.example',['m','n']];
const link=['@甲 `@[旧](dsh-session:ImIi)`',['m']];
const history=[mentions(quote,link)];
const incoming=mentions(['`" @甲` "@乙.dev @甲',['m']],['@甲 "`"@乙.dev @[旧称](dsh-session:ImIi)`',['m','n']]);

test('confirmed address precedents resolve both new proposals and failed sealed cases without editing either',()=>{
	const trusted=[mentions(['"a `x` @乙"@甲.org',[]],['用户@甲。公司 @乙',['n']])];
	const proposed=mentions(['"a`"` @乙"@甲.example',['n','m']],['员工@甲。移动 @乙',['m','n']],
		['员工@甲。招聘 @乙',['m','n']],['员工@甲。招聘中 @乙',['m','n']]);
	const before=structuredClone(proposed);
	const rule='dsh-mentions-v1';
	const {cases,conflicts}=reconcileSuite(trusted,[],proposed,rule);
	assert.deepEqual(cases.map(row=>row[1]),[[],['n'],['n'],['m','n']]);
	assert.deepEqual(conflicts.map(r=>r.witness),[1,2,2]);
	assert.deepEqual(proposed,before);
	assert.deepEqual(reconcileSuite(trusted,[],proposed).cases,proposed.cases);
	const rows=[...trusted,mentions(...cases)];
	const failed=new Set([3,4,5,6]);
	const decisions=failureRulings(trusted,rows,failed,rule);
	assert.deepEqual(decisions.map(r=>[r.witness,r.verdict,r.indices]),[
		[1,'defect',[3]],[2,'defect',[4]],[2,'defect',[5]]]);
	assert.deepEqual(failureRulings(trusted,rows,failed),[]);
	assert.deepEqual(failureRulings([],rows,failed,rule),[]);
	assert.deepEqual(failureRulings(trusted,[...trusted,proposed],failed,rule),[]);
	assert.deepEqual(failureRulings(trusted,rows,new Set([5]),rule),[decisions[2]]);
	assert.deepEqual(failureRulings(trusted,[...trusted,{...proposed,fn:'other',cases}],failed,rule),[]);
});

test('the same witnessed Markdown rules explain sealed failures and check new expectations before admission',()=>{
	const rule='dsh-mentions-v1';
	const prior=mentions(['@甲\n```\n"\n```\n"@乙.dev',['m','n']]);
	const proposal=mentions(['@乙 "联系@乙\n~~~\n"\n~~~\n"@甲.org',['n']]);
	const trusted=[...history,prior];
	const result=reconcileSuite(trusted,[],proposal,rule);
	assert.deepEqual(result.cases[0][1],['n','m']);
	assert.equal(result.conflicts[0].witness,3);
	const failed=new Set([1,2,4]);
	const decisions=ss=>failureRulings(trusted,[...trusted,ss],failed,rule).map(r=>[r.witness,r.indices]);
	assert.deepEqual(decisions(proposal),[[1,[1]],[2,[2]]]);
	assert.deepEqual(decisions(mentions(...result.cases)),[[1,[1]],[2,[2]],[3,[4]]]);
});

test('adjudication follows full argument order and global indices across batch boundaries',()=>{
	const rule='dsh-mentions-v1';
	const first=mentions(['客户@乙。公司 @甲',['m']],...Array.from({length:255},(_,i)=>['x'+i,[]]));
	const next={fn:'findMentions',args:[],cases:[['客户@乙。招聘 @甲',['m'],members],
		['客户@乙。移动 @甲',['m'],members,{leadingOnly:true}],['@甲 读者@乙。招聘',['m'],members]]};
	const result=failureRulings([first],[first,next],new Set([257,258,259]),rule);
	assert.deepEqual(result.map(r=>r.indices),[[257,259]]);
	assert.equal(result[0].witness,1);
});

test('correct order only for an exact permutation of all independently derived names',()=>{
	const people=['岑','宁','岑山','relay'].map((name,i)=>({name,id:'abcd'[i],kind:'agent'}));
	const text='@岑 `"` @宁 "@relay.example @岑山';
	const run=(names,prior=history,tail=[])=>reconcileSuite(prior,[],{
		fn:'findMentions',args:[people],cases:[[text,names,...tail]],
	},'dsh-mentions-v1');
	const input=['a','b','c','d'];
	const corrected=run(input);
	assert.deepEqual(corrected.cases,[[text,['a','b','d','c']]]);
	assert.match(corrected.conflicts[0].rule,/首次有效点名/);
	assert.deepEqual(corrected.conflicts[0].proposed,input);
	assert.equal(run(input,[]).conflicts.length,0);
	assert.equal(run(input,history,[{leadingOnly:true}]).conflicts.length,0);
	for (const proposed of [['a','b','c','c'],['a','b','c',3],['b','a'],['a','b','d','c']]) {
		assert.equal(run(proposed).conflicts.length,0);
	}
});

test('transfer only witnessed alternatives, keep the new input and do not modify the original QA batch',()=>{
	const saved=structuredClone(incoming);
	const {cases,conflicts}=reconcileSuite(history,[],incoming,'dsh-mentions-v1');
	assert.deepEqual(cases.map(x=>x[1]),[['n','m'],['m']]);
	assert.deepEqual(conflicts.map(x=>[x.witness,x.added]),[[1,true],[2,true]]);
	assert.deepEqual(incoming,saved);
	assert.deepEqual(reconcileSuite(history,[],incoming).cases,incoming.cases);
	assert.deepEqual(reconcileSuite([],history,incoming,'dsh-mentions-v1').cases,incoming.cases);
	const unrelated=mentions([incoming.cases[0][0],['other']],['@甲 `@乙`',[],{leadingOnly:true}]);
	assert.deepEqual(reconcileSuite(history,[],unrelated,'dsh-mentions-v1').cases,unrelated.cases);
	const fixed=mentions(...cases);
	assert.deepEqual(reconcileSuite(history,[fixed],incoming,'dsh-mentions-v1').cases,[]);
	assert.throws(()=>reconcileSuite(history,[incoming],fixed,'dsh-mentions-v1'),/矛盾/);
});

test('CommonMark witnesses separate apparent fences, real mistakes and shifted span boundaries',()=>{
	const people=['甲','乙','丙','甲姐'].map((name,i)=>({name,id:'abcd'[i],kind:'agent'}));
	const suite=(...cases)=>({fn:'findMentions',args:[people],cases});
	const history=[suite(['@甲 `@乙`@丙',['a','c']])];
	const input=suite(
		['@甲\n    ```\n@乙\n    ```\n@丙',['a','b','c']],
		['@丙\n> `字\n```例` @乙',['c']],
		['@丙\n> `字\n```例 @乙`',['c']],
		['@甲 "联系`人"@example.org @乙 `后记` @丙',['a','b','c']],
		['@甲 "含`和@乙"@甲姐.org `@甲姐` @丙',['a','c']],
		['@甲 `@乙` @丙',['a'],{leadingOnly:true}]);
	const result=reconcileSuite(history,[],input,'dsh-mentions-v1');
	assert.deepEqual(result.conflicts.map(c=>c.row),[1,2,4,5]);
	assert.deepEqual(result.cases.map(row=>row[1]),[['a','c'],['c','b'],['c'],['a','c'],['a','d','c'],['a']]);
	assert.deepEqual(reconcileSuite([],[],input,'dsh-mentions-v1').cases,input.cases);
	const contested=[...history,suite(['@乙 `@甲`@丙',['b','a','c']])];
	assert.deepEqual(reconcileSuite(contested,[],input,'dsh-mentions-v1').cases,input.cases);
});

test('独立判定先于实测。旧版封存的错误预期不能随实现一起变绿，证据不足不会推定是实现错误',()=>{
	const seed=[mentions(['客户@甲。公司 @乙',['n']])];
	const registered=mentions(['客户@甲。移动 @乙',['m','n']],['客户@甲。招聘 @乙',['n']],['更多@甲？',['m']]);
	const frozen=structuredClone(registered);
	const check=screenExpectations(seed,[...seed,registered],'dsh-mentions-v1');
	assert.deepEqual(check.summary,{verified:1,conflicting:1,unconfirmed:1});
	const old={2:'prior A',3:'prior B',4:'prior C'};
	assert.deepEqual(diagnoseFailures(check,[1,2,3,4].map(index=>({index,actual:'changed'})),old),
		{blocked:[2,4],defects:[1,3],repeats:[2,3,4],conflicts:[2]});
	assert.deepEqual(diagnoseFailures(check,[],old).conflicts,[2]);
	assert.deepEqual(registered,frozen);
	const generic=screenExpectations([], [group([1,2],[3,6])]);
	assert.deepEqual(diagnoseFailures(generic,[{index:1},{index:2}],{2:'changed'}).blocked,[2]);
});

test('明确的缺半边邮箱复用同类判例，没有依据、引号歧义、额外参数与矛盾时保留原断言',()=>{
	const members=['山','海','云'].map((name,i)=>({id:'abc'[i],name,kind:'agent'}));
	const suite=cases=>({fn:'findMentions',args:[members],cases});
	const history=[suite([['@山。中国 @海',['a','b']],['@山 "引文"@海 @云',['a','b','c']]])];
	const fresh=suite([['@云．商标 @山',['a']],['"@海"@山',['a']],['"@山 `"`"@云',['c']],
		['"前言 "联系@山"@example.org @云',['c']],['@云@example.com @山',['a']],['"@海"@山',['a'],{leadingOnly:true}]]);
	const apply=h=>reconcileSuite(h,[],fresh,'dsh-mentions-v1');
	assert.deepEqual(apply([]).cases,fresh.cases);
	const result=apply(history);
	assert.deepEqual(result.conflicts.map(c=>[c.row,c.witness,c.expected]),[[1,1,['c','a']],[2,2,['b','a']],[3,2,['a','c']]]);
	assert.deepEqual(result.cases.slice(3),fresh.cases.slice(3));
	assert.deepEqual(apply([...history,suite([['@海.中国 @云',['c']],['"@山"@云',['c']]])]).cases,fresh.cases);
});
