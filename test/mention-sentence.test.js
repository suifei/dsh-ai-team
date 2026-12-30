import assert from 'node:assert/strict';
import test from 'node:test';
import { mentionEvidence } from '../lib/host/mention-evidence.js';

const roster=(...names)=>names.map((name,id)=>({kind:'agent',name,id}));
const original=roster('一','二','三');
const members=roster('林','林海','云');
const quoted=['@一 "a @二"@三。[提示]',[0,1,2]];
const prose=['客户@二。继续阅读 @一',[1,0]];
const input=['@林 "部门@云"@林海。继续阅读',members];
const seed=(...cases)=>[{fn:'findMentions',args:[original],cases}];

test('句尾组合只转用引号内外点名与精确正文短语两条独立证据',()=>{
	const decide=mentionEvidence(seed(quoted,prose));
	for (const prefix of ['部门','']) {
		const proof=decide([input[0].replace('部门',prefix),members]);
		assert.equal(proof.witness,2);
		assert.match(proof.rule,/第 1 条.*第 2 条/);
		assert.deepEqual(proof.expected,[0,2,1]);
		assert.deepEqual(proof.alternative,[0]);
		assert.equal(proof.verified,true);
	}
	const prior=['@一 "客户@二"@三。继续阅读',[0,1,2]];
	for (const rows of [[quoted],[prose],[prior,prose],[quoted,prior]]) {
		assert.equal(mentionEvidence(seed(...rows))(input),undefined);
	}
	for (const wrong of [[prose[0],[0]],[quoted[0],[0]],[prior[0],[0]]]) {
		for (const rows of [[wrong,quoted,prose],[quoted,prose,wrong]])
			assert.equal(mentionEvidence(seed(...rows))(input),undefined);
	}
});

test('不按短语前缀、未收录域名、标点变体或重复点名外推',()=>{
	const decide=mentionEvidence(seed(quoted,prose,['客户@二。中国 @一',[1,0]]));
	for (const suffix of ['。继续','。继续阅读中','。中国','。未知后缀','．继续阅读','.继续阅读','。继续阅读。']) {
		assert.equal(decide([input[0].replace('。继续阅读',suffix),members]),undefined);
	}
	for (const text of ['@林 "部门@林"@林海。继续阅读','@林 "部门@云"@林。继续阅读',
		'@林 "部门@云"@林海人。继续阅读','@林 "部门@陌"@林海。继续阅读',
		'@林 "部门\\@云"@林海。继续阅读','@林 "部门@云"@林海。继续阅读 @云'])
		assert.equal(decide([text,members]),undefined);
	assert.equal(decide([...input,{leadingOnly:true}]),undefined);
	assert.equal(decide([input[0],[...members,{kind:'agent',id:3,name:'云'}]]),undefined);
});
