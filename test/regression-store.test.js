import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { basisSeal, installRegressionSeed, regressionBatches, regressionSuites } from '../lib/host/regression-store.js';

const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const target = {file:'lib/parse.js',test:'test/parse.test.js',fn:'parse'};
const body = '修复 parse，补回归测试，运行 node --test test/parse.test.js。';
const example = (...cases) => ({fn:'parse',args:[{strict:true}],cases});
function repair(id, letter='a',subject=target) {
	const deliveryBase=letter.repeat(40);
	return {id,title:'修复 parse',resultDefinition:body+'\n开工基线 '+deliveryBase+'。交单和验收时对照该提交核对修改范围，包含未跟踪文件。',
		qaChecklist:['按原要求核对'],writeScopes:[subject.file,subject.test],qaRequired:true,codeDelivery:true,
		deliveryBase,assigneeId:'dev',claimHistory:['dev'],revision:3,status:'pending_acceptance'};
}
function fixture(t,subject=target) {
	const dir = mkdtempSync(join(tmpdir(),'qa-store-'));
	t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const root = join(dir,'repo'), id='p';
	mkdirSync(root);
	const task = repair('current','a',subject);
	const projects = {[id]:{workspacePath:root}};
	const events=[], state={projects,tasks:{current:task}};
	const runtime={dir,id,service:{state,ledger:{events}}};
	const seed=(suites,fields)=>installRegressionSeed({dir,id,root,target:subject,task:{...task,resultDefinition:body},suites,...fields});
	const load=(next=task,exported=subject)=>regressionSuites(runtime,next,root,exported);
	const accept=(taskId,suites,exported=subject)=>{
		const old = state.tasks[taskId]={...repair(taskId,'b',subject),status:'done',acceptedAt:100,revision:4,submittedRevision:3,reviewerId:'qa'};
		const identity=digest([id,root,taskId,old.deliveryBase,old.title,old.resultDefinition,old.writeScopes,old.qaChecklist]);
		const path=join(dir,'qa-'+digest([id,taskId])+'.json');
		const record={identity,target:exported,suites,revision:3};
		const save=()=>writeFileSync(path,JSON.stringify({...record,checksum:digest(record)}),{mode:0o600});
		save();
		const qaSuite={count:suites.length,digest:digest([identity,exported,suites])};
		const qaRun={revision:3,total:suites.reduce((n,s)=>n+s.cases.length,0),failed:0};
		const event={projectId:id,type:'task/accepted',at:100,actor:{kind:'agent',memberId:'qa'},
			payload:{taskId,revision:4,reviewerId:'qa',qaSuite,qaRun}};
		events.push(event);
		return {event,path,old,record,save};
	};
	return {dir,task,root,projects,events,load,runtime,seed,accept};
}

test('reuses sealed independent sets on the same contract, not the previous pass or any unrelated project',t=>{
	const {task,root,projects,events,runtime,accept,load}=fixture(t);
	const one=example(['a',1],['b',2]);
	accept('first',[one]);
	const newer=example(['b',2],['c',3]);
	accept('second',[newer]);
	assert.deepEqual(load(),[newer,example(['a',1])]);
	assert.deepEqual(load(),[newer,example(['a',1])]);
	assert.deepEqual(load({...task,title:'other'}),[]);
	assert.deepEqual(load({...task,qaChecklist:['新增要求']}),[]);
	assert.deepEqual(load({...task,resultDefinition:task.resultDefinition+'\n补充要求'}),[]);
	assert.deepEqual(load({...task,deliveryBase:'c'.repeat(40)}),[]);
	assert.deepEqual(load({...task,writeScopes:['other.js',target.test]}),[]);
	assert.deepEqual(load(task,{...target,fn:'other'}),[]);
	projects.p2={workspacePath:root};
	assert.deepEqual(regressionSuites({...runtime,id:'p2'},task,root,target),[]);
	assert.deepEqual(regressionSuites({...runtime,participant:true},task,root,target),[]);
	events.push({type:'project/workspace-changed',projectId:'p'});
	assert.deepEqual(load(),[]);
});

test('requires a current accepted card and its independent agent, never reuses an active or deleted card',t=>{
	const {accept,load}=fixture(t);
	const one=example([1,2]);
	const {old,event}=accept('prior',[one]);
	for (const patch of [{tombstone:true},{humanExecuted:true},{claimHistory:['qa']},{status:'in_progress'},
		{revision:7},{reviewerId:'other'},{acceptedAt:200},{assigneeId:'qa'}]) {
		const before={...old};
		Object.assign(old,patch);
		assert.deepEqual(load(),[]);
		Object.assign(old,{...before,tombstone:false,humanExecuted:false});
	}
	event.type='task/changes-requested';
	assert.deepEqual(load(),[]);
	event.type='task/accepted';
	event.actor.kind='human';
	assert.deepEqual(load(),[]);
	event.actor.kind='agent';
	assert.deepEqual(load(),[one]);
});

test('旧卡额外讨论中的约束不传到同名新卡，保留其他独立确认的规则',t=>{
	const {accept,load,runtime}=fixture(t);
	accept('simple',[example(['a',1])]);
	accept('discussed',[example(['b',2])]);
	runtime.service.state.threads={discussed:{headSeq:12}};
	assert.deepEqual(load(),[example(['a',1])]);
	runtime.service.state.threads.discussed={entries:[{body:'这次只改 b'}]};
	assert.deepEqual(load(),[example(['a',1])]);
});

test('missing or modified matched journals cannot silently drop previously accepted cases',t=>{
	const {accept,load}=fixture(t);
	const {path,record,event,save}=accept('prior',[example(['x',1])]);
	event.payload.qaSuite.count++;
	assert.throws(load,/历史验收/);
	event.payload.qaSuite.count--;
	event.payload.qaRun.failed=1;
	assert.throws(load,/历史验收/);
	event.payload.qaRun.failed=0;
	const receipt=event.payload.qaRun;
	delete event.payload.qaRun;
	assert.throws(load,/历史验收/);
	event.payload.qaRun=receipt;
	record.suites[0].cases[0][1]=2;
	save();
	assert.throws(load,/历史验收/);
	writeFileSync(path,'{}');
	assert.throws(load,/历史验收/);
	rmSync(path);
	assert.throws(load,/历史验收/);
});

test('explicit seed is private, outside source, bound to this project and only contains inert data',t=>{
	const {dir,root,runtime,seed,load,task}=fixture(t);
	const one = example(['$(false); not code',1],['b',2]);
	assert.throws(()=>seed([one],{dir:root}),/工作区/);
	assert.throws(()=>seed([{...one,command:'echo ignored'}]),/历史验收/);
	assert.deepEqual(readdirSync(root),[]);
	const receipt=seed([one]);
	assert.equal(receipt.count,2);
	assert.deepEqual(seed([one]),receipt);
	assert.throws(()=>seed([example(['c',3])]),/不能覆盖/);
	const path=join(dir,readdirSync(dir).find(name=>name.startsWith('qa-seed-')));
	if (process.getuid) assert.equal(statSync(path).mode & 0o777,0o600);
	assert.deepEqual(load(),[one]);
	assert.deepEqual(load({...task,resultDefinition:'修改要求'}),[]);
	const other=join(dir,'other');
	mkdirSync(other);
	runtime.service.state.projects.p.workspacePath=other;
	assert.deepEqual(regressionSuites(runtime,task,other,target),[]);
	runtime.service.state.projects.p.workspacePath=root;
	if (process.platform!=='win32') {
		const copy=join(root,'untrusted.json');
		writeFileSync(copy,readFileSync(path),{mode:0o600});
		rmSync(path);
		symlinkSync(copy,path);
		assert.throws(load,/历史验收/);
	}
});

test('merges by actual arguments across seeds and cards, rejects contradictory expectations or excess',t=>{
	const {seed,accept,load}=fixture(t);
	seed([example([1,2],[2,4])]);
	accept('old',[{fn:'parse',args:[],cases:[[1,2,{strict:true}],[3,6,{strict:true}]]}]);
	assert.deepEqual(load(),[example([1,2],[2,4]),{fn:'parse',args:[],cases:[[3,6,{strict:true}]]}]);
	const {old}=accept('conflict',[example([1,3])]);
	assert.throws(load,/互相矛盾/);
	old.tombstone=true;
	const huge=accept('huge',[example(...Array.from({length:256},(_,i)=>[i+10,i]))]);
	assert.throws(load,/容量/);
	huge.old.tombstone=true;
	for (let i=0;i<4;i++) accept('large'+i,[example([i+10,'a'.repeat(12500)])]);
	assert.throws(load,/容量/);
});

test('requires spare capacity for new probes, stores optional review evidence separately from the vectors',t=>{
	const {seed,load,runtime,task,root,accept}=fixture(t);
	const one=example([1,2]);
	assert.throws(()=>seed([one],{basis:{text:'invalid'}}),/历史验收/);
	seed([one],{basis:'独立对照记录'});
	let note;
	assert.deepEqual(regressionSuites(runtime,task,root,target,value=>note=value),[one]);
	assert.equal(note,'独立对照记录');
	accept('full',[example(...Array.from({length:255},(_,i)=>[i+2,i]))]);
	assert.throws(load,/分组/);
	const batches=()=>regressionSuites(runtime,task,root,target,null,{batched:true});
	assert.equal(regressionBatches(batches()).length,1);
	for (let i=0;i<3;i++) accept('more'+i,[example(...Array.from({length:256},(_,j)=>[257+i*256+j,j]))]);
	const past=batches();
	assert.equal(past.flatMap(v=>v.cases).length,1024);
	assert.equal(regressionBatches([...past,example(['new',1])]).length,5);
	assert.throws(load,/分组/);
});

test('reuses only the independent sealed rule for the same request, once, without changing the vector seal',t=>{
	const {runtime,task,root,accept,seed}=fixture(t);
	const rule='空值与缺省参数分别归类。';
	const older=accept('older',[example([1,2])]);
	const newer=accept('newer',[example([2,4])]);
	const seen=[];
	const load=(current=task)=>regressionSuites(runtime,current,root,target,value=>seen.push(value));
	for (const {record,event,save} of [older,newer]) {
		assert.deepEqual(basisSeal(record),{});
		record.basis=rule;
		event.payload.note='不要将验收留言当作规则';
		save();
	}
	// Old receipts still supply valid vectors, never their unsigned prose.
	assert.deepEqual(load(),[example([2,4]),example([1,2])]);
	assert.deepEqual(seen,[]);
	for (const {record,event} of [older,newer]) {
		const {qaSuite}=event.payload;
		Object.assign(qaSuite,basisSeal(record));
		assert.equal(qaSuite.digest,digest([record.identity,record.target,record.suites]));
		assert.match(qaSuite.basisDigest,/^[a-f0-9]{64}$/);
		assert.ok(!JSON.stringify(qaSuite).includes(rule));
	}
	assert.notEqual(older.event.payload.qaSuite.basisDigest,newer.event.payload.qaSuite.basisDigest);
	assert.notEqual(basisSeal(older.record).basisDigest,basisSeal({...older.record,target:{...target,fn:'other'}}).basisDigest);
	assert.deepEqual(load({...task,qaChecklist:['不同要求']}),[]);
	assert.deepEqual(seen,[]);
	assert.deepEqual(load(),[example([2,4]),example([1,2])]);
	assert.deepEqual(seen,[rule]);
	seen.length=0;
	older.old.tombstone=true;
	newer.event.actor.kind='human';
	assert.deepEqual(load(),[]);
	assert.deepEqual(seen,[]);
	older.old.tombstone=false;
	newer.event.actor.kind='agent';
	seed([example([1,2])],{basis:rule});
	assert.deepEqual(load(),[example([1,2]),example([2,4])]);
	assert.deepEqual(seen,[rule]);
});

test('a damaged seal or contradictory probe cannot expose even a partial rule, different explanations suppress the hint',t=>{
	const {runtime,task,root,accept,seed}=fixture(t);
	seed([example([0,0])],{basis:'按输入顺序输出。'});
	const {record,save,event}=accept('prior',[example([1,2])]);
	const seen=[];
	const load=()=>regressionSuites(runtime,task,root,target,value=>seen.push(value));
	record.basis='按结果大小排序。';
	Object.assign(event.payload.qaSuite,basisSeal(record));
	save();
	assert.deepEqual(load(),[example([0,0]),example([1,2])]);
	assert.deepEqual(seen,[]);
	for (const invalid of ['篡改后的说明',undefined,{},' ','a'.repeat(481)]) {
		record.basis=invalid;
		save();
		assert.throws(load,/历史验收/);
		assert.deepEqual(seen,[]);
	}
	record.basis='按输入顺序输出。';
	Object.assign(event.payload.qaSuite,basisSeal(record));
	save();
	accept('other',[example([0,1])]);
	assert.throws(load,/互相矛盾/);
	assert.deepEqual(seen,[]);
});

test('only private provisioning can select built-in semantics for that exact project and export',t=>{
	const {root,dir,runtime,seed}=fixture(t);
	const ruleSet='dsh-mentions-v1';
	assert.throws(()=>seed([example(['a',1])],{ruleSet}),/规则与指定导出/);
	const target={fn:'findMentions',file:'lib/domain/rich-message.js',test:'test/rich-message.test.js'};
	const task={...repair('current'),writeScopes:[target.file,target.test]};
	const suites=[{fn:target.fn,args:[],cases:[['a',[]]]}];
	const setup=name=>installRegressionSeed({dir,id:'p',root,task,target,suites,ruleSet:name});
	assert.throws(()=>setup('unregistered'),/规则与指定导出/);
	setup(ruleSet);
	const selected=[];
	const load=t=>regressionSuites(runtime,t,root,target,undefined,{onRuleSet:n=>selected.push(n)});
	assert.deepEqual(load({...task,title:'unrelated'}),[]);
	assert.deepEqual(selected,[]);
	assert.deepEqual(load(task),suites);
	assert.deepEqual(selected,[ruleSet]);
	assert.throws(()=>setup(undefined),/不能覆盖/);
});

const mentionTarget={fn:'findMentions',file:'lib/domain/rich-message.js',test:'test/rich-message.test.js'};
const ruleSet='dsh-mentions-v1';
const roster=[{kind:'agent',name:'甲',id:'a'},{kind:'agent',name:'乙',id:'b'}];
const mentions=(...cases)=>({fn:'findMentions',args:[roster],cases});

test('只有本项目受信种子可显式给出裁决，拒绝越权、未知键、类型转换、覆盖和矛盾',t=>{
	const {seed,load,runtime,root,task,dir}=fixture(t,mentionTarget);
	const baseline=mentions(['@乙',['b']]);
	const decisions={'han-label':0,quotes:0,'at-mail':0};
	assert.throws(()=>seed([baseline],{decisions}),/受信/);
	for (const invalid of [null,[],true,'',Object.create({quotes:1}),{unknown:1},{constructor:1},
		JSON.parse('{"__proto__":1}'),...[null,undefined,false,true,'0',2,-0].map(quotes=>({quotes}))]) {
		assert.throws(()=>seed([baseline],{ruleSet,decisions:invalid}),/受信/);
	}
	const bad=mentions(['@甲@host.example @乙',['a','b']]);
	assert.throws(()=>seed([bad],{ruleSet,decisions}),/已确认.*冲突.*askHuman/);
	assert.deepEqual(load(),[]);
	const saved=seed([baseline],{ruleSet,decisions});
	assert.deepEqual(saved,seed([baseline],{ruleSet,decisions:{quotes:0,'at-mail':0,'han-label':0}}));
	assert.throws(()=>seed([baseline],{ruleSet,decisions:{quotes:1}}),/不能覆盖/);
	const choices=[];
	const check=(next=task)=>regressionSuites(runtime,next,root,mentionTarget,null,
		{onRuleSet:(name,values)=>choices.push([name,values])});
	const [base,extra,...rest]=check();
	assert.deepEqual(base,baseline);
	assert.deepEqual(rest,[]);
	assert.deepEqual(extra.cases.map(row=>row[1]),[['rule0','rule2'],['rule0','rule2'],['rule2']]);
	assert.deepEqual(extra.args[0].map(m=>m.id),['rule0','rule1','rule2']);
	assert.deepEqual(check({...task,qaChecklist:['新要求']}),[]);
	assert.deepEqual(choices,[[ruleSet,decisions]]);
	const path=join(dir,readdirSync(dir).find(n=>n.startsWith('qa-seed-')));
	const {checksum,...record}=JSON.parse(readFileSync(path,'utf8'));
	record.decisions.quotes='0';
	writeFileSync(path,JSON.stringify({...record,checksum:digest(record)}));
	assert.throws(check,/受信/);
	assert.equal(choices.length,1);
});

test('同规则集不同项目隔离裁决，旧卡建议只按当前明确选择验证，不能自行成为依据',t=>{
	const baseline=mentions(['@乙',['b']]);
	const disputed=mentions(['@甲@host.example @乙',['b']]);
	for (const value of [0,1,undefined]) {
		const {seed,load,accept,task}=fixture(t,mentionTarget);
		task.decisions={'at-mail':0};
		seed([baseline],{ruleSet,decisions:value===undefined?undefined:{'at-mail':value},basis:'{"at-mail":0}'});
		accept('prior',[baseline,disputed]);
		const rows=load();
		if (value!==undefined) {
			const [automatic]=rows.splice(1,1);
			assert.deepEqual(automatic.cases,[['@柏川@post.example @砚秋',value===0?['rule2']:['rule1','rule2']]]);
		}
		assert.deepEqual(rows,value===0?[baseline,disputed]:[baseline]);
	}
});

test('受信规则下跨卡只提升独立可证的预期，不能将旧实现与猜测一致当作规则', t=>{
	const {runtime,root,task,seed,accept}=fixture(t,mentionTarget);
	const original=['用户@甲。公司 @乙',['b']];
	const baseline=mentions(original);
	seed([baseline],{ruleSet,basis:'原始约束'});
	const known=['客户@甲。移动 @乙',['b']];
	const wrong=['客户@甲。招聘 @乙',['a','b']];
	const unsupported=['客户@甲。公司 @乙',['bogus'],{variant:true}];
	const first=accept('one',[mentions(original,known,wrong,unsupported,unsupported)]);
	first.record.basis='旧卡声明与本卡规则不同';
	Object.assign(first.event.payload.qaSuite,basisSeal(first.record));
	first.save();
	const second=accept('two',[{fn:'findMentions',args:[],cases:[[...known,roster]]}]);
	const before=readFileSync(first.path,'utf8');
	const counts=[],names=[],notes=[];
	const read=()=>regressionSuites(runtime,task,root,mentionTarget,n=>notes.push(n),
		{onRuleSet:n=>names.push(n),onPromotion:x=>counts.push(x)});
	for (let i=0;i<2;i++) {
		assert.deepEqual(read(),[baseline,...second.record.suites]);
		assert.deepEqual(counts[i],{cards:2,verified:3,added:1,duplicates:2,isolated:3});
		assert.equal(names[i],ruleSet);
		assert.equal(notes[i],'原始约束');
	}
	assert.equal(readFileSync(first.path,'utf8'),before);
	assert.ok(!JSON.stringify(counts).includes('客户'));
	first.event.payload.qaRun.failed=1;
	assert.throws(read,/历史验收/);
	assert.equal(counts.length,2);
	assert.equal(names.length,2);
	assert.equal(notes.length,2);
});

test('按完整输入跨卡重放，显式可信用例与历史同输入冲突时拒绝局部继承',t=>{
	const {runtime,root,task,seed,accept}=fixture(t,mentionTarget);
	const text='> `@甲\n> 字` @乙';
	const original=mentions([text,['b']]);
	const crlf=text.replace('\n','\r\n');
	seed([original],{ruleSet});
	accept('one',[mentions([crlf,['b']],[crlf,['b'],{flags:1}])]);
	let stats;
	const read=()=>regressionSuites(runtime,task,root,mentionTarget,null,{onPromotion:x=>{stats=x;}});
	assert.deepEqual(read(),[original,mentions([crlf,['b']])]);
	assert.deepEqual(stats,{cards:1,verified:1,added:1,duplicates:0,isolated:1});
	stats=undefined;
	accept('conflict',[{fn:mentionTarget.fn,args:[],cases:[[text,['a'],roster]]}]);
	assert.throws(read,/互相矛盾/);
	assert.equal(stats,undefined);
});

const vectors=(start,count)=>mentions(...Array.from({length:count},(_,i)=>['x'+(start+i),[]]));
test('普通和受信规则都按实际容量分批，1658 条完整回归保留顺序与独立盲测位置',t=>{
	const suites=[...Array.from({length:6},(_,i)=>vectors(i*256,256)),vectors(1536,122)];
	for (const policy of [undefined,ruleSet]) {
		const {runtime,root,task,seed,load}=fixture(t,mentionTarget);
		assert.throws(()=>seed(suites,{ruleSet:policy}),/容量/);
		assert.equal(seed([...suites,suites[0]],{batched:true,ruleSet:policy}).count,1658);
		assert.throws(load,/容量/);
		const result=regressionSuites(runtime,task,root,mentionTarget,null,{batched:true});
		assert.deepEqual(result,suites);
		assert.throws(()=>regressionBatches(result,'unregistered'),/规则与指定导出/);
		const fresh=vectors(1658,256);
		const batches=regressionBatches([...result,fresh],policy);
		assert.equal(batches.length,8);
		assert.deepEqual(batches.flat(),[...suites,fresh]);
		for (const batch of batches) {
			assert.ok(batch.flatMap(s=>s.cases).length<=256);
			assert.ok(Buffer.byteLength(JSON.stringify(batch))<=48000);
		}
	}
});

test('总量受限且为 QA 保留一整批，超限拒绝写入或返回半套，跨批冲突不能遗漏',t=>{
	const {runtime,root,task,seed,accept,dir}=fixture(t,mentionTarget);
	const suites=Array.from({length:15},(_,i)=>vectors(i*256,256));
	assert.throws(()=>seed([...suites,vectors(3840,1)],{batched:true}),/容量/);
	assert.equal(readdirSync(dir).some(p=>p.startsWith('qa-seed-')),false);
	assert.equal(seed(suites,{batched:true}).count,3840);
	const load=()=>regressionSuites(runtime,task,root,mentionTarget,null,{batched:true});
	const filled=[...load(),vectors(3840,256)];
	assert.equal(regressionBatches(filled).length,16);
	assert.throws(()=>regressionBatches([...filled,vectors(4096,1)]),/容量/);
	const overflow=accept('overflow',[vectors(3840,1)]);
	assert.throws(load,/容量/);
	overflow.old.tombstone=true;
	accept('conflict',[mentions(['x3839',['a']])]);
	assert.throws(load,/互相矛盾/);
});

test('字节和条数分别计量，完整套件无需截掉尾批，超出总字节预算也会拒绝',t=>{
	const {runtime,root,task,seed}=fixture(t);
	const suites=Array.from({length:29},(_,i)=>example([i,'甲'.repeat(8200)]));
	assert.equal(seed(suites,{batched:true}).count,29);
	const history=regressionSuites(runtime,task,root,target,null,{batched:true});
	const batches=regressionBatches(history);
	assert.equal(batches.length,29);
	assert.deepEqual(batches.flat(),suites);
	assert.throws(()=>regressionBatches([...suites,...suites.slice(0,3)]),/容量/);
	assert.throws(()=>regressionBatches([example([42,'甲'.repeat(16100)])]),/容量/);
});

test('跨卡证据复用按完整可信种子隔离，同输入分歧不会因先读哪张卡而消失',t=>{
	const initial=mentions(['用户@甲。公司 @乙',['b']]);
	const valid=mentions(['客户@甲。移动 @乙',['b']]);
	const invalid=mentions(['客户@甲。移动 @乙',['a','b']]);
	const checked=fixture(t,mentionTarget);
	checked.seed([initial],{ruleSet});
	checked.accept('valid',[valid]);
	assert.deepEqual(checked.load(),[initial,valid]);
	const disputed=fixture(t,mentionTarget);
	const inconsistent=mentions(['用户@甲。公司 @乙',['a','b']]);
	disputed.seed([inconsistent],{ruleSet});
	disputed.accept('valid',[valid]);
	assert.deepEqual(disputed.load(),[inconsistent]);
	checked.accept('invalid',[invalid]);
	assert.throws(checked.load,/互相矛盾/);
	checked.events.reverse();
	assert.throws(checked.load,/互相矛盾/);
});

test('仅完整相同的种子前缀可以跳过重复解析，旧卡声明的继承数量不能覆盖冲突',t=>{
	const {runtime,root,task,seed,accept}=fixture(t,mentionTarget);
	const base=mentions(['用户@甲。公司 @乙',['b']]);
	const added=mentions(['客户@甲。移动 @乙',['b']]);
	seed([base],{ruleSet});
	accept('onlySeed',[base]);
	accept('extended',[base,added]);
	let stats;
	const load=()=>regressionSuites(runtime,task,root,mentionTarget,null,{onPromotion:s=>{stats=s;}});
	assert.deepEqual(load(),[base,added]);
	assert.deepEqual(stats,{cards:2,verified:3,added:1,duplicates:2,isolated:0});
	const other=accept('bad',[mentions(['用户@甲。公司 @乙',['a','b']]),added]);
	other.record.inherited=1;
	other.save();
	assert.throws(load,/互相矛盾/);
});
