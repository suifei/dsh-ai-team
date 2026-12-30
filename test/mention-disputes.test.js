import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyDispute,mentionBasis,mentionEvidence } from '../lib/host/mention-evidence.js';
import { decisionBrief } from '../lib/host/mention-decisions.js';
import { screenExpectations, reconcileSuite, failureRulings, diagnoseFailures } from '../lib/host/qa-expectations.js';

const members=['晓','安','晓风','知'].map((name,id)=>({id,name,kind:'agent'}));
const call=text=>classifyDispute([text,members]);
const cases=[
	['han-label','𠮷@晓风｡學會 请@晓。香港人 @安',[[0,1],[2,0,1]]],
	['han-label','@安 行@晓．公會 @知 @安',[[1,3],[1,0,3]]],
	['quotes','@安 前文 "，稍后请发给 "转交@晓风"@sub.mail.test @知',[[1,3],[1,2,3]]],
	['quotes','",说明 "@晓"@example.net',[[],[0]]],
	['at-mail','@晓风@sub.example.com @安',[[1],[2,1]]],
	['at-mail','@知 @安@web-host.example @晓',[[3,0],[3,1,0]]],
];

test('三项待确认的边界仅产生两个完整备选值，保留前后点名、长名、顺序和去重',()=>{
	const copy=structuredClone(members);
	for (const [kind,text,alternatives] of cases) {
		assert.deepEqual(call(text),{kind,alternatives});
		assert.equal(mentionEvidence([])([text,members]),undefined);
	}
	assert.deepEqual(members,copy);
});

test('参数、代码、未知尾部、重复遮蔽和同一输入含多种边界一律不推广',()=>{
	for (const [kind,text] of cases) {
		for (const args of [[text,members,{leadingOnly:true}],[text,members,{}],[text],
			[text,[...members,{id:5,kind:'agent',name:'安'}]],
			[text,members.map(m=>({...m,status:'retired'}))],[text,Object.fromEntries(members.map(m=>[m.id,m]))]]) {
			assert.equal(classifyDispute(args),undefined);
		}
		for (const value of ['`'+text+'`',text+'\n@知','    '+text,text+' @未知','\\'+text,
			text+' @晓 @安 @晓风 @知',text+' @知@other.example',text+' 请@晓。未判明']) {
			assert.equal(call(value),undefined,kind+' '+value);
		}
	}
});

test('已知后缀及其长词、其他类型邮箱、已有完整引文、同域名成员名等不进入狭义争议',()=>{
	for (const text of [
		'用@安｡香港','用@安｡香港人','字@安．中國','字@安｡組織','字@安。甲乙','用户@安．公會',
		'𠮷+标@知｡公會','用@安.组织','@晓｡公會','@晓@host','@晓@host..net','@晓@-host.net',
		'@晓@host-.net','@晓@host.123','@晓 @知','@晓@知','@晓@知.组织','请@晓@example.org',
		'@晓 "前文" 随后@安"@host.test @知','"联系@晓"@host.example',
		'前文 "，请发送给 "联系@晓"@主机','"再见" "发给@安"@mail.com',
		'前文 "，请 "收件@安"@host.org "剩余"','"甲 "收件@安"@mail.com',
		'前文 "，已通知@晓 "收件@安"@host.org',
	]) assert.equal(call(text),undefined,text);
	assert.equal(classifyDispute(['@安@mail.example',[...members,{name:'mail',id:8,kind:'agent'}]]),undefined);
});

test('开工边界基于无冲突的历史证据，禁止抄入原始实参或替用户决定争议',()=>{
	const suite=(...cases)=>({fn:'findMentions',args:[members],cases});
	const start=['@晓。中国 @安',[0,1]],plain=['@晓 "私有信息"@安 @知',[0,1,3]];
	const history=[suite(start,plain)];
	const hints=mentionBasis(history);
	assert.match(hints,/行首点名.*本地部分/);
	assert.match(hints,/裸点名.*域名后缀/);
	assert.doesNotMatch(hints,/晓|私有信息|@安/);
	assert.equal(mentionBasis([suite(start,plain,[start[0],[]],['"@晓"@安',[1]])]),'');
	assert.equal(mentionBasis([suite([...start,{}],[...plain,{leadingOnly:true}])]),'');
	const judge=mentionEvidence(history);
	for (const [,text] of cases) assert.equal(judge([text,members]),undefined);
});

test('三类规则仅按各自明确选项校正独立预期，缺省时未知失败不算实现错误也不能放行',()=>{
	const ruleSet='dsh-mentions-v1';
	const suite=rows=>({fn:'findMentions',args:[members],cases:rows});
	const history=[suite([['@安',[1]]])];
	const choices0={'han-label':0,quotes:0,'at-mail':0};
	const probe=value=>suite(cases.map(([,text,alts])=>[text,alts[value]]));
	const proposed=probe(1);
	const indices=new Set(cases.map((_,i)=>i+2));
	const unknown=screenExpectations(history,[...history,proposed],ruleSet);
	assert.equal(unknown.summary.unconfirmed,cases.length);
	assert.deepEqual(diagnoseFailures(unknown,[{index:2}]).blocked,[2]);
	assert.deepEqual(reconcileSuite(history,[],proposed,ruleSet).conflicts,[]);
	assert.deepEqual(failureRulings(history,[...history,proposed],indices,ruleSet),[]);
	assert.equal(screenExpectations(history,[...history,proposed],undefined,choices0).proofs.size,0);
	for (const value of [0,1]) {
		const decisions=value?{'han-label':1,quotes:1,'at-mail':1}:choices0;
		const opposite=probe(1-value);
		const revised=reconcileSuite(history,[],opposite,ruleSet,decisions);
		assert.deepEqual(revised.cases,probe(value).cases);
		assert.equal(revised.conflicts.length,cases.length);
		assert.deepEqual(JSON.parse(JSON.stringify(revised)),revised);
		assert.equal(screenExpectations(history,[...history,opposite],ruleSet,decisions).conflicts.size,cases.length);
		const verified=[...history,probe(value)];
		const screen=screenExpectations(history,verified,ruleSet,decisions);
		assert.equal(screen.proofs.size,cases.length);
		assert.deepEqual(diagnoseFailures(screen,[{index:2}]).defects,[2]);
		const rulings=failureRulings(history,verified,indices,ruleSet,decisions);
		assert.equal(rulings.length,3);
		assert.deepEqual(JSON.parse(JSON.stringify(rulings)),rulings);
		assert.deepEqual(new Set(rulings.flatMap(r=>r.indices)),indices);
		assert.ok(rulings.every(r=>!r.witness && r.rule.includes('受信规则已明确')));
	}
	const partial=screenExpectations(history,[...history,proposed],ruleSet,{quotes:1});
	assert.deepEqual([...partial.proofs.keys()],[4,5]);
	assert.equal(partial.summary.unconfirmed,4);
	assert.match(decisionBrief({quotes:0},2),/已确认.*带引号.*不唤醒.*2 条人工裁决.*未决.*汉字域名/);
	assert.doesNotMatch(decisionBrief(choices0),/未决|晓|@知|example/);
	assert.doesNotMatch(decisionBrief(),/已确认|唤醒/);
});
