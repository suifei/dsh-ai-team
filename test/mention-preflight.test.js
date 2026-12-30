import test from 'node:test';
import assert from 'node:assert/strict';
import { mentionChecks } from '../lib/host/mention-rules.js';
import { reconcileSuite } from '../lib/host/qa-expectations.js';

const members=['云','海','山','光'].map((name,id)=>({kind:'agent',name,id}));
const suite=(...cases)=>({fn:'findMentions',args:[members],cases});
const fence=['@海\n```\n@云',[1]];
const contrast=['@光 编辑@山．公司 @云。出发 @海',[3,0,1]];
const quote=['@云 "词 @光\n\n"@海.test @山',[0,3,1,2]];
const history=[suite(fence,contrast,quote)];

test('登记前按未闭合围栏、无本地部分点名和跨段引号的独立证据校正，保留三条回归',()=>{
	const proposed=suite(['@云\r\n```\r\n@海',[0,1]],['@山。通知 @光',[3]],['@光\n\n"@云.example',[3]]);
	const checked=reconcileSuite(history,[],proposed,'dsh-mentions-v1');
	assert.deepEqual(checked.conflicts.map(c=>c.witness),[1,2,3]);
	assert.deepEqual(checked.cases.map(c=>c[1]),[[0],[2,3],[3,0]]);
	assert.deepEqual(reconcileSuite(history,[],proposed,undefined).conflicts,[]);
	assert.deepEqual(reconcileSuite([],[],proposed,'dsh-mentions-v1').conflicts,[]);
});

test('单条矛盾也禁用对应推断，重复成员、未知映射、邮箱和附加开关不能外推',()=>{
	const conflict=suite([fence[0],[1,0]],[contrast[0],[3,1]],[quote[0],[0,3,2]]);
	for (const groups of [[...history,conflict],[conflict,...history]]) {
		const derive=mentionChecks(groups);
		for (const text of ['@山\n```\n@云','@山。出发 @光','@光\n\n"@云.test']) assert.equal(derive([text,members]),undefined);
	}
	const prove=mentionChecks(history);
	for(const text of ['@光\n```\n@光','@光\n```\n@晨','编辑@光。公司 @海','"正文"@云.example','@光\n"@云.test','@山。出发 @山',contrast[0]])
		assert.equal(prove([text,members]),undefined);
	assert.equal(prove([fence[0],members,{leadingOnly:true}]),undefined);
	assert.equal(prove([fence[0],[...members,members[0]]]),undefined);
});
