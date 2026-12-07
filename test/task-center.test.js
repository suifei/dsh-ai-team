import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { captureArtifacts, readAttachment } from '../lib/host/attachment-routes.js';
import { taskHistory } from '../lib/host/task-history.js';
import { predictionAnchor, predictInput, projectRules } from '../lib/host/next-input.js';
import { planWakes } from '../lib/host/waker.js';

test('source, batch-created task, immutable submissions, their reviewers and shared artifacts stay connected', async t => {
	const dir = await mkdtemp(join(tmpdir(),'ai-team-history-'));
	t.after(()=>rm(dir,{recursive:true,force:true}));
	const files = new Map();
	const store = {
		async saveFile({data,name}) {
			const attachmentId = String(files.size+1);
			files.set(attachmentId,data);
			return {attachmentId,name,bytes:data.length};
		},
		readFileStream(ref) { return files.get(ref.attachmentId); },
	};
	await writeFile(join(dir,'report.txt'),'first');
	const first = await captureArtifacts(['report.txt'],dir,store);
	await writeFile(join(dir,'report.txt'),'second');
	const second = await captureArtifacts(['report.txt'],dir,store);
	await assert.rejects(captureArtifacts(['../missing-file'],dir,store));
	const state = {tasks:{a:{originRefs:['source']},b:{originRefs:['source']}},members:{}};
	const events = [
		{type:'stream/posted',id:'source',payload:{kind:'human_message',body:'请出报告'}},
		{type:'project/tasks-confirmed',id:'batch',actor:{kind:'human'},payload:{changes:[{type:'task/created',payload:{taskId:'a',title:'报告'}}]}},
		{type:'task/submitted',id:'v1',payload:{taskId:'a',evidence:first}},
		{type:'task/changes-requested',payload:{taskId:'a',submissionId:'v1',note:'请修订'}},
		{type:'task/submitted',id:'v2',payload:{taskId:'a',evidence:second}},
		{type:'task/submitted',id:'shared',payload:{taskId:'b',evidence:first}},
	].map((event,i)=>({...event,seq:i+1,projectId:'p'}));
	const history=taskHistory(events,state,'a');
	assert.deepEqual(history.map(e=>e.type),['stream/posted','task/created','task/submitted','task/changes-requested','task/submitted']);
	assert.equal(history[0].source,true);
	assert.deepEqual(history[0].relatedTasks,['b']);
	assert.equal(history[3].submissionId,'v1');
	const oldEvents=events.map(event=>event.type==='task/changes-requested'?{...event,payload:{taskId:'a'}}:event);
	assert.equal(taskHistory(oldEvents,state,'a')[3].submissionInferred,true);
	assert.deepEqual(history[2].evidence[0].taskIds,['a','b']);
	for(const [row,expected] of [[history[2],'first'],[history[4],'second']]){
		const url=new URL(row.evidence[0].url,'http://localhost');
		assert.equal((await readAttachment({store,state,events,url})).bytes.toString(),expected);
		url.searchParams.set('task','unrelated');
		assert.equal((await readAttachment({store,state,events,url})).status,404);
	}
});

test('prediction uses project guidance, a completed agent response and prior user corrections without tool execution',async t=>{
	const dir=await mkdtemp(join(tmpdir(),'ai-team-predict-'));
	t.after(()=>rm(dir,{recursive:true,force:true}));
	await mkdir(join(dir,'.github/workflows'),{recursive:true});
	await writeFile(join(dir,'AGENTS.md'),'交付前必须核对两轮结果。');
	await writeFile(join(dir,'.github/workflows/test.yml'),'run: npm test');
	assert.ok((await projectRules(dir,'验收')).some(r=>r.source==='.github/workflows/test.yml:1'));
	const anchor={id:'answer',authorId:'a',kind:'milestone',body:'两轮结果存在差异',taskIds:[]};
	const state={projects:{p:{goal:'核对报告',workspacePath:dir}},tasks:{},members:{a:{kind:'agent'}},stream:[anchor]};
	assert.equal(predictionAnchor(state),anchor);
	assert.equal(predictionAnchor({...state,stream:[{...anchor,kind:'human_message'}]}),null);
	let output='请核对两轮结果。';
	const llm={async *stream(request){
		assert.equal(request.tools,undefined);
		assert.match(request.messages[1].content[0].text,/AGENTS.md:1/);
		assert.match(request.messages[1].content[0].text,/以后用中文/);
		yield {type:'text-delta',text:output};yield {type:'finish',reason:{kind:'stop'}};
	}};
	const options={runtime:{id:'p',service:{state},ledger:{events:[{id:'feedback',type:'stream/posted',payload:{kind:'human_message',body:'以后用中文'}}]}},llm,anchor,selection:{provider:'test',model:'fixture'}};
	assert.equal(await predictInput(options),output);
	output='NO_PREDICTION';
	assert.equal(await predictInput(options),null);
});

test('only an explicit human question can wake the owner on a closed task',()=>{
	const state={projects:{p:{id:'p',ownerMemberId:'a'}},members:{a:{id:'a',kind:'agent',status:'idle'}},tasks:{t:{id:'t',ownerId:'a',status:'done'}}};
	const event={seq:5,type:'thread/posted',actor:{kind:'human'},projectId:'p',payload:{taskId:'t',authorId:'h',requestTeam:true}};
	assert.deepEqual(planWakes(state,{event},{},{projectId:'p'}).map(w=>w.reason),['task_question']);
	assert.deepEqual(planWakes(state,{event:{...event,actor:{kind:'agent'}}},{},{projectId:'p'}),[]);
});
