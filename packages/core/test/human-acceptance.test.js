/** 人类指定的验收，不能被角色换成更弱的命令，也不能拿会话正常结束当作通过。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { BASE, git, integrated, leaf, project, put, untimed } from './kit.js';

const reply = (id = 'T1') => leaf(id, null, { kind: 'reply', detail: JSON.stringify({ answer: '说明' }) });
const noChecks = { build:'none', test:'none', integration:'none' };
const run = (code) => `node -e "${code}"`;
const ok = run("console.log('AI_TEAM_RESULT passed=1968 failed=0')");
const bad = run("console.log('AI_TEAM_RESULT passed=1949 failed=0')");
async function setup(t, text, options = {}) {
	const p = await project({ autostart:false, commands:noChecks, ...options }); t.after(p.close);
	p.engine.say(text); p.engine.start(); await p.settle();
	assert.ok(p.notices('question').some(row=>row.text.includes('确认验收规则 #1')), '程序展示原命令或原文，等待本人明确确认');
	return p;
}
async function confirm(p, id=1) { p.engine.say(`确认验收规则 #${id}`); await p.settle(); }

test('只在直接确认后执行，即使项目命令全为 none 也须运行人类命令，重启不丢', async t=>{
	const p=await setup(t,`验收命令：${ok} [minPassed=1968]`,{leaves:[reply()]});
	assert.equal(p.logs.some(r=>r.command===ok),false); assert.equal(p.notices('delivered').length,0);
	for(const s of ['> 确认验收规则 #1','确认验收规则 #2','确认验收规则 #1，但是先别执行']) p.engine.say(s);
	await p.settle(); assert.equal(p.logs.some(r=>r.command===ok),false);
	await p.reopen(); await p.settle(); await confirm(p);
	assert.ok(p.logs.some(r=>r.command===ok&&r.ok)); assert.equal(p.notices('delivered').length,1);
});

test('PMO 换掉项目命令，QA 通过答复，仍不能把 1949/1968 宣布成完成', async t=>{
	const p=await setup(t,`验收命令：\n1. ${bad} [minPassed=1968]`,{leaves:[reply()], pmo:async s=>{
		if(s.kind==='talk') await s.call('set_commands',noChecks);
		return integrated(s);
	}}); await confirm(p);
	assert.equal(p.hub.list('goals')[0].state,'open');assert.equal(p.notices('delivered').length,0);
	assert.ok(p.trace.some(r=>r.kind==='integrate'&&r.brief.includes('1968')&&r.brief.includes('1949')));
	assert.ok(p.notices('stalled').length); assert.ok(p.trace.filter(r=>r.role==='qa'||r.role==='agent').every(r=>r.system.includes(bad)));
});

test('合并检查失败时不推进主分支，setup 也不得豁免', async t=>{
	const p=await setup(t,`合并验收命令：${run('process.exit(1)')}`,{leaves:[leaf('a',null,{setup:true})],agent:async s=>{
		s.put({'src/change.mjs':'export const n=1;'}); const text=await s.call('finish',{approach:'实现',note:'完成'});
		assert.match(text,/process.exit/); await s.call('give_up',{kind:'missing',reason:'无法达到硬性检查'});
	}}); await confirm(p);assert.equal(p.st('a'),'blocked');assert.equal(p.main('src/change.mjs'),null);assert.equal(p.notices('delivered').length,0);
});

test('验收文件内容不能修改；工作树、试合并和最终主分支都核查', async t=>{
	const p=await setup(t,'只读验收文件：accept/check.mjs',{files:{...BASE,'accept/check.mjs':'original\n'}}); await confirm(p);
	const main=git(p.root,'rev-parse','main').trim();git(p.root,'checkout','-qb','edit-check');put(p.root,{'accept/check.mjs':'changed\n'});git(p.root,'commit','-qam','改验收');const head=git(p.root,'rev-parse','HEAD').trim();git(p.root,'checkout','-q','main');
	const issue={id:1,head,title:'改动',checks:[]};const ci=p.engine.ci;
	assert.equal((await p.engine.repo.temp(head,copy=>ci.check(copy,issue))).pass,false);
	assert.equal((await ci.trial(issue,main)).ok,false);assert.equal((await ci.integration(undefined,head)).ok,false);
	assert.equal((await ci.integration(undefined,main)).ok,true);
});

test('同一验收题被外部改写，进程重启不得重新取指纹放行', async t=>{
	const p=await project({autostart:false,commands:noChecks}); t.after(p.close);
	const tmp=mkdtempSync(join(tmpdir(),'acceptance-')); t.after(()=>rmSync(tmp,{recursive:true,force:true}));
	const file=join(tmp,'cases.json'); writeFileSync(file,'[1]',{flag:'wx'});
	p.engine.say(`只读验收文件：${file}`);p.engine.start();await p.settle();await confirm(p);
	assert.equal((await p.engine.ci.integration()).ok,true);writeFileSync(file,'[2]');await p.reopen();await p.settle();
	assert.equal((await p.engine.ci.integration()).ok,false);writeFileSync(file,'[1]');assert.equal((await p.engine.ci.integration()).ok,true);
});

test('自然语言验收只能由人类在本次成果上签收，普通确认、旧签收、模型文本均不算',async t=>{
	const p=await setup(t,'验收要求：打印版不能截断表头',{leaves:[reply()]});await confirm(p);
	const receipt=()=>/验收通过 #(\d+)/.exec(p.notices('question').at(-1).text)?.[1];const id=receipt();assert.ok(id);assert.equal(p.notices('delivered').length,0);
	p.engine.say('确认');await p.settle();assert.equal(p.notices('delivered').length,0);
	put(p.root,{'new.txt':'changed'});git(p.root,'add','new.txt');git(p.root,'commit','-qm','变更');p.engine.say(`验收通过 #${id}`);await p.settle();
	assert.equal(p.notices('delivered').length,0);const next=receipt();assert.ok(next&&next!==id);
	p.engine.say(`验收通过 #${next}`);await p.settle();assert.equal(p.notices('delivered').length,1);
});

test('入队后撤回、附注和转述均不能登记验收；撤销待确认变更不清除已生效的规则',async t=>{
	const p=await project({autostart:false,commands:noChecks});t.after(p.close);p.engine.say(`验收命令：${bad}`);assert.ok(p.hub.chat.withdraw(1));
	p.engine.say('这只是普通消息',[],`验收命令：${bad}`);p.engine.say(`> 验收命令：${bad}`);p.engine.start();await p.settle();assert.equal(p.notices('question').length,0);
	p.engine.say(`验收命令：${ok}`);await p.settle();const id=p.hub.chat.queue()[0].id;await confirm(p,id);
	p.engine.say(`替换验收规则 #${id}\n验收命令：${bad}`);await p.settle();const change=p.hub.chat.queue()[0].id;
	p.engine.say(`撤销待确认验收 #${change}`);await p.settle();const result=await p.engine.ci.integration();assert.equal(result.ok,true);assert.ok(p.logs.some(r=>r.command===ok));assert.ok(!p.logs.some(r=>r.command===bad));
});

test('项目测试临时改代码不能骗过合并验收；机检不可沿用上一次结果',async t=>{
	const check=run("if(require('fs').readFileSync('README.md','utf8')!=='pass')process.exit(1)");
	const p=await setup(t,`合并验收命令：${check}`,{commands:{...noChecks,test:run("require('fs').writeFileSync('README.md','pass')")}});await confirm(p);
	const score=await p.engine.repo.temp(null,copy=>p.engine.ci.check(copy,{id:1,checks:[]}));assert.equal(score.pass,false);
});

test('等待人工验收时，普通发言不清掉签收单；重启后旧编号不能签新版本',async t=>{
	const p=await setup(t,'验收标准：打印预览无截断',{leaves:[reply()]}); await confirm(p);
	const { viewOf }=await import('../lib/view.js');const open=()=>viewOf(p.hub).waiting.filter(x=>x.options?.some(s=>s.startsWith('验收通过 #')));
	assert.equal(open().length,1);const key=open()[0].id;p.engine.say('现在进度怎样？');await p.settle();await p.reopen();await p.settle();
	assert.equal(open()[0].id,key);p.engine.say(open()[0].options[0]);await p.settle();assert.equal(open().length,0);assert.equal(p.notices('delivered').length,1);
});

test('验收前钉住外部脚本，待确认时被换掉不得执行，需撤回再指定', async t=>{
	const dir=mkdtempSync(join(tmpdir(),'gate-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const file=join(dir,'suite.mjs');writeFileSync(file,'console.log(1)');
	const p=await setup(t,`验收命令：node "${file}"`,{leaves:[reply()]});
	writeFileSync(file,'console.log(2)');await confirm(p);assert.equal(p.notices('delivered').length,0);assert.equal(p.logs.some(r=>r.command?.includes(file)),false);
});

const goal = {id:'G1',text:'把订单导出到表格'};
const point = {goal:'G1',expect:'中文姓名和带逗号的备注原样保留',verify:'导出两行后重新打开，逐列比较',command:ok,minPassed:1968};
const draft = {text:'导出当前筛选出的订单',goals:[goal],acceptance:[point]};

test('许愿式需求：PMO 必须先给每个目标起草能看懂的结果和核验办法，不能把命令当描述',async t=>{
	const p=await project({commands:noChecks,pmo:async s=>{
		assert.match(s.system,/draft acceptance/i);
		for(const acceptance of [undefined,[],[{...point,goal:'other'}],[{...point,expect:''}],[{...point,verify:''}],[{...point,command:'none'}],[{...point,command:'',minPassed:4}]]){
			const args={...draft,acceptance};assert.match(await s.call('propose',args),/Refused|Not carried out/);assert.equal(p.hub.pendingProposal(),undefined);
		}
		assert.match(await s.call('propose',{...draft,goals:[goal,{id:'G2',text:'保留日期'}]}),/Refused/);
		await s.call('propose',draft);
	}});t.after(p.close);p.engine.say('我希望点一下就能把订单给同事看');await p.settle();
	const text=p.notices('proposal')[0].text;for(const part of ['验收初稿',point.expect,point.verify,point.command,'1968'])assert.ok(text.includes(part));
	assert.equal(p.hub.get('human_acceptance'),null);assert.equal(p.logs.some(r=>r.command===ok),false);
});

test('人类用一句话修改初稿：只锁定确认过的版本；重启不丢；项目命令全跳过也不能交付',async t=>{
	let turn=0;const p=await project({commands:noChecks,pmo:async s=>{
		if(s.kind!=='talk')return integrated(s);
		if(++turn===1)return s.call('propose',draft);
		if(turn===2)return s.call('propose',{...draft,acceptance:[{...point,expect:'空表也保留列名',command:bad}]});
		if(s.brief.includes('confirmed proposal #2')){await s.call('set_commands',noChecks);await s.call('save_wbs',{goals:['G1'],confirm:2,leaves:[reply()]});}
		return '收到';
	}});t.after(p.close);p.engine.say('想要一个分享表格的功能');await p.settle();p.engine.say('还要支持空表');await p.settle();
	assert.equal(p.hub.pendingProposal().id,2);await p.reopen();await p.settle();
	assert.equal(p.engine.say('确认提案 #2'),'confirmed');await p.settle();assert.equal(p.hub.list('goals')[0].state,'open');
	assert.equal(p.notices('delivered').length,0);assert.equal(p.logs.some(r=>r.command===ok),false);assert.ok(p.logs.some(r=>r.command===bad));
});

test('PMO 初稿不覆盖用户已经锁定的检查；手工项必须独立签收',async t=>{
	let offered=false;const p=await setup(t,`验收命令：${ok}`,{pmo:async s=>{
		if(s.kind!=='talk')return integrated(s);
		if(!offered){offered=true;return s.call('propose',{...draft,acceptance:[{goal:'G1',expect:'打印不换页',verify:'打开打印预览，检查末列'}]});}
		await s.call('save_wbs',{goals:['G1'],confirm:1,leaves:[reply()]});return '已开工';
	}});await confirm(p);assert.ok(p.notices('proposal').at(-1).text.includes(ok));p.engine.say('确认');await p.settle();
	assert.ok(p.logs.some(r=>r.command===ok));assert.equal(p.notices('delivered').length,0);assert.match(p.notices('question').at(-1).text,/打印不换页.*打开打印预览/s);
});

test('不能用引用、定时跟进、附带说明或模型猜测批准一份会执行命令的验收初稿',async t=>{
	const p=await project({commands:noChecks,decide:async()=> 'accept',pmo:async s=>{
		if(!p.hub.list('proposals').length) return s.call('propose',draft);
		return '收到';
	}});t.after(p.close);p.engine.say('给我个办法');await p.settle();
	for(const [text,opts,note] of [['> 确认提案 #1'],['（“确认提案 #1”）'],['@PMO “确认提案 #1”'],['`确认`'],['“确认”'],['确认', {direct:false}],['确认',{},'系统附注'],['很好，先说说风险']]){
		p.engine.say(text,[],note,opts);await p.settle();assert.equal(p.hub.pendingProposal()?.id,1,text);assert.equal(p.hub.get('human_acceptance'),null);
	}
	p.engine.say('确认提案 #1');await p.settle();assert.equal(p.hub.get('human_acceptance').checks[0].command,ok);
});

test('初稿中的自动命令不能带隐藏换行；明确编号不得跨提案',async t=>{
	let turn=0;const p=await project({commands:noChecks,pmo:async s=>{if(++turn===1){assert.match(await s.call('propose',{...draft,acceptance:[{...point,command:'node first\nnode second'}]}),/Refused/);return s.call('propose',draft);}if(turn===2)return s.call('propose',{...draft,acceptance:[{...point,command:bad}]});return '收到';}});
	t.after(p.close);p.engine.say('有个想法');await p.settle();p.engine.say('换一种');await p.settle();p.engine.say('确认提案 #1');await p.settle();assert.equal(p.hub.pendingProposal()?.id,2);assert.equal(p.hub.get('human_acceptance'),null);
});

test('首次许愿附带白话验收要求：先让 PMO 写初稿，不先逼人再做一次确认；原话不能被漏掉',async t=>{
	const p=await project({commands:noChecks,pmo:async s=>s.call('propose',draft)});t.after(p.close);
	p.engine.say('想分享订单。\n验收要求：打开表格能看到原始单号，零不能丢。');await p.settle();
	assert.equal(p.notices('question').length,0);assert.ok(p.hub.pendingProposal());assert.equal(p.hub.get('human_acceptance'),null);
	assert.match(p.notices('proposal')[0].text,/打开表格能看到原始单号，零不能丢/);
	p.engine.say('确认提案 #1');assert.ok(p.hub.get('human_acceptance').criteria.includes('打开表格能看到原始单号，零不能丢。'));
});

test('提案确认和待确认清单同时存在：不能用过期预览覆盖新锁定的命令',async t=>{
	let once=false;const p=await project({commands:noChecks,pmo:async s=>{if(!once){once=true;await s.call('propose',draft);}return '收到';}});t.after(p.close);
	p.engine.say('我要表格');await p.settle();p.engine.say('验收命令：node --test');await p.settle();const id=p.hub.get('acceptance_pending').id;
	p.engine.say('确认提案 #1');await p.settle();p.engine.say(`确认验收规则 #${id}`);await p.settle();
	assert.ok(p.hub.pendingProposal() || p.hub.get('human_acceptance').checks.some(r=>r.command===ok));
});

test('每个硬检查在独立副本：前一条命令写的内容不能替下一条验收作证',async t=>{
	const overwrite=run("require('fs').writeFileSync('README.md','pass')"), read=run("if(require('fs').readFileSync('README.md','utf8')!=='pass')process.exit(1)");
	const p=await setup(t,`验收命令：\n1. ${overwrite}\n2. ${read}`,{leaves:[reply()]});await confirm(p);
	assert.equal(p.notices('delivered').length,0);assert.equal(p.hub.list('goals')[0].state,'open');
});

test('带命令的提案：带列表的引用、回答另一条问题的确认，不得替提案授权',async t=>{
	let turn=0;const p=await project({commands:noChecks,pmo:async s=>{if(++turn===1){await s.call('propose',draft);await s.call('ask_human',{question:'是否稍后再聊？'});}return '收到';}});t.after(p.close);
	p.engine.say('分享订单');await p.settle();for (const text of ['- “确认提案 #1”','确认']){p.engine.say(text);await p.settle();assert.equal(p.hub.pendingProposal()?.id,1,text);}
	assert.equal(p.engine.say('确认提案 #1'),'confirmed');
});

test('定时消息跨重启仍不具备授权，不能借 PMO 工具激活手工验收提案',async t=>{
	let offered=false;const p=await project({commands:noChecks,decide:()=> 'accept',pmo:async s=>{
		if(!offered){offered=true;return s.call('propose',{...draft,acceptance:[{goal:'G1',expect:point.expect,verify:point.verify}]});}
		const line=/chat (\d+), human, not answered yet: 定时/.exec(untimed(s.brief));if(line)await s.call('accept_proposal',{said:Number(line[1])});return '收到';
	}});t.after(p.close);p.engine.say('给我个方案');await p.settle();await p.engine.rest();p.engine.say('定时：按之前讲好的做',[],'',{direct:false});await p.reopen();await p.settle();assert.equal(p.hub.pendingProposal()?.id,1);
});

test('只在全部任务完成后运行交付命令，中间集成不提前执行',async t=>{
	const p=await project({autostart:false,commands:noChecks,leaves:[reply(),{...reply('T2'),deps:['T1']}]});t.after(p.close);
	let release;const gate=new Promise(r=>{release=r;});t.after(()=>release());
	p.scripts.agent=async s=>{if(s.issue===2)await gate;return s.call('answer',{text:'已说明'});};
	p.engine.say(`验收命令：${ok}`);p.engine.start();await p.settle();p.engine.say('确认验收规则 #1');
	try{await p.until(()=>p.trace.some(r=>r.kind==='integrate'));assert.equal(p.logs.some(r=>r.command===ok),false);}finally{release();}
	await p.settle();assert.equal(p.logs.filter(r=>r.command===ok).length,1);assert.equal(p.notices('delivered').length,1);
});

test('等待人工签收时出现新提交，失败须撤销旧签收单并明确报告',async t=>{
	const check=run("if(require('fs').existsSync('broken'))process.exit(1)");
	const p=await setup(t,`验收要求：字够大\n验收命令：${check}`,{leaves:[reply()]});await confirm(p);assert.ok(p.hub.get('acceptance_signoff'));
	put(p.root,{broken:'oops'});git(p.root,'add','broken');git(p.root,'commit','-qm','变更');p.hub.events.emit('closed');await p.settle();
	assert.equal(p.hub.get('acceptance_signoff'),null);assert.ok(p.notices('stalled').length>0);assert.equal(p.notices('delivered').length,0);
});

test('外部脚本带选项及多文件时不能只锁第一个',async t=>{
	const dir=mkdtempSync(join(tmpdir(),'gate-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const files=['a.mjs','b.mjs'].map(f=>join(dir,f));for(const f of files)writeFileSync(f,'export {};');
	const p=await setup(t,`验收命令：node --enable-source-maps --test "${files[0]}" "${files[1]}"`);
	assert.equal(p.hub.get('acceptance_pending').rule.files.length,2);
});

test('用户在提案后补了一项白话要求，不能用旧按钮绕过它',async t=>{
	let turns=0;const p=await project({commands:noChecks,pmo:async s=>{if(++turns===1)return s.call('propose',draft);return '还在整理';}});t.after(p.close);
	p.engine.say('我想导出订单');await p.settle();p.engine.say('验收要求：日期按北京时间显示');await p.settle();
	p.engine.say('确认提案 #1');await p.settle();assert.equal(p.hub.list('proposals')[0].state,'superseded');assert.equal(p.hub.get('human_acceptance'),null);
});

test('交付前切换规则，旧版即使检查已绿也不能当成新版证据',async t=>{
	let first=true;const p=await setup(t,`验收命令：${ok}`,{leaves:[reply()],pmo:async s=>{
		if(s.kind==='integrate'&&first){first=false;p.engine.say(`验收命令：${bad} [minPassed=1968]`);}
		return integrated(s);
	}});await confirm(p);assert.equal(p.notices('delivered').length,0);await confirm(p,p.hub.get('acceptance_pending').id);
	assert.equal(p.notices('delivered').length,0);assert.ok(p.logs.some(r=>r.command===bad));assert.equal(p.hub.get('acceptance_result').ok,false);
});

test('排队时替换受保护脚本，在真正启动前拦住而不是执行后才发现',async t=>{
	const dir=mkdtempSync(join(tmpdir(),'check-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
	const file=join(dir,'suite.mjs');writeFileSync(file,'console.log(1)');const command=`node "${file}"`;
	const p=await setup(t,`验收命令：${command}`);await confirm(p);
	let release;const gate=new Promise(r=>{release=r;});const busy=p.engine.gate.exclusive(()=>gate);
	const next=p.engine.ci.run(p.root,command);writeFileSync(file,'console.log("swapped")');release();await busy;
	const row=await next;assert.equal(row.ok,false);assert.doesNotMatch(row.output,/swapped/);
});
