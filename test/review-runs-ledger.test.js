import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fold } from '../lib/ledger/fold.js';
import { openLedger } from '../lib/ledger/writer.js';
import { TeamService } from '../lib/host/service.js';
import { createTeamTool } from '../lib/host/member-tools.js';
import { createReviewRuns } from '../lib/host/review-runs.js';

test('独立复跑失败不能验收，退回只落账用例摘要，重启后须复跑同组用例才能验收新版', async t => {
	const dir = mkdtempSync(join(tmpdir(), 'team-review-ledger-'));
	const root = join(dir, 'project files');
	const id = 'prj_review_ledger';
	const files = ['math.mjs', 'math.test.mjs'];
	let ledger, service, seq = 0;
	t.after(async () => {
		await ledger?.close();
		rmSync(dir, {recursive:true, force:true});
	});
	mkdirSync(root);
	const git = (...args) => execFileSync('git', args, { cwd:root, encoding:'utf8' }).trim();
	const write = (name, text) => writeFileSync(join(root,name), text);
	git('init', '-q');
	write(files[0], 'export function double(x) { return x; }\n');
	write(files[1], '// initial\n');
	git('add', ...files);
	git('-c','user.name=Test','-c','user.email=test@example.org','-c','commit.gpgsign=false','commit','-qm','base');

	const run = (bin, args) => {
		const result = spawnSync(bin,args,{cwd:root,encoding:'utf8',timeout:10000,
			env:{PATH:dirname(process.execPath)+':/usr/bin:/bin',NO_COLOR:'1'}});
		assert.ifError(result.error);
		assert.ok([0,1].includes(result.status), result.stderr);
		return {seq:++seq,exit:result.status,output:result.stdout};
	};
	const batches=[];
	const shell = { async run(exec, {command,root:cwd}) {
		assert.equal(exec.agent.id,task().status==='in_progress'?'s-dev':'s-qa');
		assert.equal(cwd,root);
		assert.match(command,/^\/usr\/bin\/sandbox-exec /);
		const encoded=command.match(/Buffer\.from\('([a-zA-Z0-9+/=]+)', 'base64'\)/)?.[1];
		if (encoded) batches.push({session:exec.agent.id,suites:JSON.parse(Buffer.from(encoded,'base64')).suites});
		return run('/bin/sh',['-c',command]);
	} };
	async function restart() {
		await ledger?.close();
		ledger = openLedger({dir:join(dir,'ledger'), projectId:id, fsync:false});
		service = new TeamService({ledger,autoDecompose:true});
		service.attachmentStore = () => ({ saveFile:async ({name,data}) => ({attachmentId:name,name,bytes:data.length}) });
		service.reviewRuns = createReviewRuns({runtime:{id,dir,service},shell});
		ledger.onEvent = () => service.reviewRuns.observe();
	}
	await restart();
	const human = (type,payload) => service.dispatch({type,payload,projectId:id,actor:{kind:'human',memberId:'h'}});
	for (const [memberId,role] of [['h','用户'],['lead','主理人'],['dev','编程'],['qa','验收']]) {
		await human('member.add',{id:memberId,name:memberId,role,kind:memberId==='h'?'human':'agent'});
		if (memberId!=='h') await human('member.bind',{memberId,sessionId:'s-'+memberId});
	}
	await human('project.create',{name:'复跑',workspacePath:root,ownerId:'lead'});
	const body = '修复 math.mjs 的 double 函数，返回输入的两倍。只改 math.mjs 和 math.test.mjs，补回归测试，运行 node --test math.test.mjs。';
	const {event} = await human('stream.post',{body});
	assert.equal(await service.routeRepair(event),true);
	let [taskId] = Object.keys(service.state.tasks);
	const task = () => service.state.tasks[taskId];
	const tool = createTeamTool({getState:()=>service.state, dispatch:c=>service.dispatch(c),
		getDelivery:()=>service.delivery, getReviewRuns:()=>service.reviewRuns});
	const act = (who,action,fields) => tool.execute({action,taskId,expectedRevision:task().revision,...fields},
		{agent:{id:'s-'+who},signal:new AbortController().signal});
	const accept = () => act('qa','accept',{note:'复跑通过',checks:task().qaChecklist.map(item=>({item,passed:true}))});
	const verify = () => act('qa','checkpoint',{query:'verify'});
	const named = who => service.delivery.qaResult(task(),'s-'+who,run(process.execPath,['--test',files[1]]),files[1]);
	const submit = async () => {
		assert.equal(named('dev').pass,true);
		const result = await act('dev','submit',{summary:'已修复',artifacts:files});
		assert.equal(result.ok,true,result.error?.message);
		assert.equal(task().reviewTargetId,'qa');
	};
	assert.equal((await act('dev','claim')).ok,true);
	write(files[0], 'export function double(x) { return x===3 ? 7 : 2*x; }\n');
	write(files[1], "import {double} from './math.mjs'; import {strictEqual} from 'node:assert'; strictEqual(double(1),2);\n");
	await submit();
	assert.equal(task().revision,3);
	if (process.platform !== 'darwin') {
		assert.equal(service.reviewRuns.mode(task(),'qa'),undefined);
		assert.equal((await accept()).ok,false);
		return;
	}
	assert.equal(service.reviewRuns.mode(task(),'qa'),'initial');
	assert.equal(named('qa').pass,true);
	assert.match((await accept()).error.message,/verify/);
	const first = await verify();
	assert.equal(first.named?.pass,true,first.error?.message);
	assert.match((await accept()).error.message,/cases/);
	const suite = {fn:'double',args:[],cases:[[1,2],[2,4],[3,6],[73951,147902]]};
	const cases = () => act('qa','checkpoint',{query:'cases',body:JSON.stringify(suite)});
	// An interrupted first run has no saved suite yet. The green named test
	// must not become a substitute while the run is busy or after it fails.
	const runShell = shell.run;
	shell.run = async () => { throw new Error('测试中断'); };
	const interrupted = cases();
	assert.equal((await accept()).ok,false);
	assert.match((await interrupted).error.message,/测试中断/);
	assert.match((await accept()).error.message,/verify/);
	shell.run = runShell;
	assert.equal((await verify()).named?.pass,true);
	let failed = await cases();
	assert.equal(failed.cases?.failed,1,failed.error?.message);
	assert.match((await accept()).error.message,/失败/);
	assert.equal(ledger.events.some(e=>e.type==='task/accepted'),false);
	const refuse = async reproduction => {
		const result=await act('qa','requestChanges',{note:'错误退修依据',reproduction});
		assert.equal(result.ok,false);
		assert.match(result.error.message,/reproduction/);
		assert.equal(task().status,'pending_acceptance');
		assert.equal(ledger.events.some(e=>e.type==='task/changes-requested'),false);
	};
	const page=await act('qa','checkpoint',{query:'failures',offset:0});
	page.failures[0].expected='42';
	await refuse(page.failures[0]);
	assert.equal((await act('qa','checkpoint',{query:'failures',offset:0})).failures[0].expected,'6');
	await refuse({output:'DSH_QA 1 ok',expected:'fail',actual:'ok'});
	// The matching failure line is still in the shell history after a
	// rejected update. It cannot stand in for the invalidated receipt.
	const conflict=await act('qa','checkpoint',{query:'cases',body:JSON.stringify({...suite,cases:[[3,42]]})});
	assert.equal(conflict.ok,false);
	await refuse(failed.failures[0]);
	failed=await verify();
	const returned = await act('qa','requestChanges',{note:'输入三时返回有误',reproduction:failed.failures[0]});
	assert.equal(returned.ok,true,returned.error?.message);
	const seal = ledger.events.findLast(e=>e.type==='task/changes-requested').payload.qaSuite;
	assert.deepEqual(Object.keys(seal).sort(),['count','digest']);
	assert.equal(seal.count,1);
	assert.match(seal.digest,/^[a-f0-9]{64}$/);
	assert.deepEqual(fold(ledger.events).tasks[taskId].qaSuite,seal);
	assert.doesNotMatch(JSON.stringify(ledger.events),/73951,147902/);

	await restart();
	assert.equal(task().revision,4);
	assert.deepEqual(task().qaSuite,seal);
	assert.deepEqual(service.reviewRuns.reworkCases(task(),'dev'),{args:{0:[]},rows:[{index:3,group:0,input:3,expected:6}]});
	assert.equal(service.reviewRuns.reworkCases(task(),'qa'),undefined);
	assert.equal(service.reviewRuns.reworkCases({...task(),revision:6},'dev'),undefined);
	write(files[0], 'export function double(x) { return 2*x; }\n');
	await submit();
	assert.equal(task().revision,5);
	assert.deepEqual(task().qaSuite,seal);
	assert.equal(service.reviewRuns.mode(task(),'qa'),'replay');
	assert.equal(named('qa').pass,true);
	assert.match((await accept()).error.message,/verify/);
	const replay = await verify();
	assert.equal(replay.cases?.total,4,replay.error?.message);
	assert.equal(replay.cases.failed,0);
	assert.equal((await accept()).ok,true);
	assert.equal(task().status,'done');
	assert.equal(ledger.events.filter(e=>e.type==='task/accepted').length,1);
	assert.deepEqual(ledger.events.find(e=>e.type==='task/accepted').payload.qaSuite,seal);
	assert.deepEqual(fold(ledger.events).tasks[taskId],task());

	// Same request after a new commit and process restart. The previously
	// accepted card contributes its examples, never its successful verdict.
	const original = taskId;
	git('add', ...files);
	git('-c','user.name=Test','-c','user.email=test@example.org','-c','commit.gpgsign=false','commit','-qm','accepted');
	await restart();
	const next = await human('stream.post',{body});
	assert.equal(await service.routeRepair(next.event),true);
	taskId = Object.keys(service.state.tasks).find(key=>key!==original);
	assert.ok(taskId);
	assert.notEqual(task().deliveryBase,service.state.tasks[original].deliveryBase);
	assert.equal((await act('dev','claim')).ok,true);
	write(files[0], 'export function double(x) { return x===73951 ? x : x+x; }\n');
	write(files[1], "import {double} from './math.mjs'; import {strictEqual} from 'node:assert'; strictEqual(double(2),4);\n");
	assert.equal(named('dev').pass,true);
	const fields={summary:'准备交单',artifacts:files};
	const directSubmit=()=>service.dispatch({type:'task.submit',actor:{kind:'agent',memberId:'dev'},
		projectId:id,sessionId:'s-dev',payload:{taskId,expectedRevision:task().revision,...fields}});
	const blockRegression=async()=>{
		const preview=await act('dev','submit',fields);
		assert.equal(preview.ok,false);
		assert.equal(preview.error.details?.total,4,preview.error.message);
		assert.deepEqual(preview.error.details.rows,[{index:4,group:0,input:73951,expected:147902,actual:'73951'}]);
		assert.equal(task().status,'in_progress');
		assert.equal(ledger.events.filter(e=>e.type==='task/submitted').length,2);
	};
	// A named-test result alone cannot authorize even a direct service call.
	await assert.rejects(directSubmit,/回归|自查/);
	// Before any preview journal exists, the immutable Git base must still
	// identify this contract after the process has lost its in-memory book.
	await restart();
	assert.equal(service.delivery.baseline(task()),undefined);
	assert.equal(named('dev').pass,true);
	await assert.rejects(directSubmit,/回归|自查/);
	let interruptedHistory=false;
	shell.run=async (exec,options)=>{
		if (!options.command.includes('DSH_QA')) return runShell(exec,options);
		interruptedHistory=true;
		throw new Error('历史回归中断');
	};
	const interruptedSubmit=await act('dev','submit',fields);
	shell.run=runShell;
	assert.equal(interruptedHistory,true);
	assert.equal(interruptedSubmit.ok,false);
	assert.equal(task().status,'in_progress');
	await assert.rejects(directSubmit,/回归|自查/);
	await blockRegression();
	await blockRegression();
	await assert.rejects(directSubmit,/回归|自查/);
	await restart();
	assert.equal(service.delivery.baseline(task()),undefined);
	const afterRestart=batches.length;
	await blockRegression();
	assert.deepEqual(batches.slice(afterRestart),[{session:'s-dev',suites:[suite]}]);

	// Correct the historical failure while leaving a different defect for
	// the independent reviewer. Changing either artifact invalidates a pass.
	write(files[0], 'export function double(x) { return x===-3 ? 3 : x+x; }\n');
	const exec={agent:{id:'s-dev'},signal:new AbortController().signal};
	const args={...fields,taskId,expectedRevision:task().revision};
	assert.equal((await service.reviewRuns.submitTest(exec,args,'dev')).pass,true);
	assert.equal(await service.reviewRuns.preview(exec,args,'dev'),undefined);
	write(files[1], "import {double} from './math.mjs'; import {strictEqual} from 'node:assert'; strictEqual(double(73951),147902);\n");
	await assert.rejects(directSubmit,/自测|版本|回归|自查/);
	assert.equal(ledger.events.filter(e=>e.type==='task/submitted').length,2);
	await submit();
	assert.equal(service.reviewRuns.mode(task(),'qa'),'history');
	assert.equal(named('qa').pass,true);
	assert.match((await accept()).error.message,/verify/);
	const before = seq;
	// A wrong expectation for the old defect must be corrected. Repeating
	// the known suite is not a fresh, independent blind check.
	const inherited=await act('qa','checkpoint',{query:'verify',body:JSON.stringify({...suite,cases:[[73951,73951]]})});
	assert.equal(inherited.inherited,4,inherited.error?.message);
	assert.equal(inherited.corrections.count,1);
	assert.equal(inherited.named.seq,before+1);
	assert.equal(inherited.cases.seq,before+2);
	assert.equal(inherited.cases.failed,0);
	assert.match((await accept()).error.message,/补充独立用例/);
	const duplicate = await cases();
	assert.equal(duplicate.cases.total,4);
	assert.match((await accept()).error.message,/补充独立用例/);
	const unseen=[[-3,-6],[-73951,-147902],[0,0],[0.25,0.5]];
	const extra=await act('qa','checkpoint',{query:'cases',body:JSON.stringify({...suite,cases:[[2,4],...unseen,[-3,-6]]})});
	assert.equal(extra.cases?.total,8,extra.error?.message);
	assert.equal(extra.cases.failed,1);
	assert.equal(extra.failures[0].input,-3);
	assert.equal(extra.failures[0].expected,'-6');
	assert.match((await accept()).error.message,/失败/);
	const rejected = await act('qa','requestChanges',{note:'负数输入结果有误',reproduction:extra.failures[0]});
	assert.equal(rejected.ok,true,rejected.error?.message);
	await restart();
	// The assignee receives only the genuine counterexample. The remaining
	// blind checks are rerun by QA only, including after a process restart.
	assert.deepEqual(service.reviewRuns.reworkCases(task(),'dev').rows.map(row=>row.input),[-3]);
	write(files[0], 'export function double(x) { return x+x; }\n');
	const recheck=batches.length;
	await submit();
	assert.deepEqual(batches.slice(recheck),[{session:'s-dev',suites:[suite]}]);
	assert.match((await accept()).error.message,/verify/);
	const fixed = await verify();
	assert.equal(fixed.inherited,4);
	assert.equal(fixed.cases.total,8);
	assert.equal(fixed.cases.failed,0);
	assert.deepEqual(batches.at(-1),{session:'s-qa',suites:[suite,{...suite,cases:unseen}]});
	assert.equal((await accept()).ok,true);
	const accepted = ledger.events.filter(e=>e.type==='task/accepted');
	assert.equal(accepted.length,2);
	assert.equal(accepted[1].payload.qaSuite.count,2);
	assert.equal(accepted[1].payload.qaRun.total,8);
	assert.doesNotMatch(JSON.stringify(ledger.events),/-73951/);
	assert.deepEqual(fold(ledger.events).tasks[taskId],task());
});
