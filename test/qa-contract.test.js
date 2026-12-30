import test from 'node:test';
import assert from 'node:assert/strict';
import { parseSuite } from '../lib/host/qa-cases.js';
import { validateQaContract } from '../lib/host/qa-contract.js';

const target={fn:'findMentions',file:'lib/domain/rich-message.js',test:'test/rich-message.test.js'};
const members=[{name:'甲',kind:'agent',id:'a'},{name:'乙',kind:'agent',id:'b'}];
const baseline={name:target.file,text:'export function findMentions(body, members, { leadingOnly = false } = {}) { throw "never execute"; }'};
const check=(cases,args=[members],extra={})=>validateQaContract({target,baseline,suite:{fn:target.fn,args,cases},...extra});

test('同批报告二次转义和裸布尔值，逐行核对完整实参且不改写用例',()=>{
	const rows=[
		[String.raw`\u005c@甲 \\@乙`,['b']],
		['@乙， @甲',['b'],true],
		['@乙 secret @甲',['b'],true],
		['@乙\n@甲',['b'],true],
	];
	const before=structuredClone(rows);
	for (const context of [{},{baseline:undefined,ruleSet:'dsh-mentions-v1'}]) {
		assert.throws(()=>check(rows,[members],context),err=>{
			assert.match(err.message,/第 1 行.*二次解码/);
			assert.match(err.message,/第 2、3、4 行.*leadingOnly/);
			assert.doesNotMatch(err.message,/secret|@乙/);
			return true;
		});
	}
	assert.deepEqual(rows,before);
	assert.doesNotThrow(()=>check([
		[String.raw`\u005c@甲 \\@乙`,['a','b']],
		[String.raw`\@甲 \\@乙`,['b']],
		['@乙 secret @甲',['b'],{leadingOnly:true}],
		['@乙\n@甲',['b','a'],{leadingOnly:false}],
	]));
});

test('校验固定和尾部参数，识别缺少成员数组、错误配置类型、无效转义和参量重复',()=>{
	assert.throws(()=>check([['@甲',['a']]],[]),/成员数组/);
	assert.throws(()=>check([['@甲',['a']]],[members,false]),/第 3 参/);
	for (const invalid of [null, [], 3, 'true', {leadingOnly:'true'}, {leading_only:true}])
		assert.throws(()=>check([['@甲',['a'],invalid]]),/第 3 参/);
	assert.throws(()=>check([['@甲',['a'],{}]],[members,{}]),/重复/);
	assert.throws(()=>check([[String.raw`\@甲`,['a']]]),/奇数/);
	assert.doesNotThrow(()=>check([['@甲',['a'],members,{leadingOnly:false}]],[]));
	assert.doesNotThrow(()=>check([['@甲',['a']]],[Object.fromEntries(members.map(m=>[m.id,m]))]));
	assert.doesNotThrow(()=>check([['`\\u005c@甲`',[]]]));
	const body=String.raw`{"fn":"probe","args":[],"cases":[["secret\q",[]]]}`;
	assert.throws(()=>parseSuite(body,'probe'),err=>{
		assert.match(err.message,/解析失败位置.*JSON 转义/);
		assert.doesNotMatch(err.message,/secret/);
		return true;
	});
});

test('只依据开工文件与公开参数声明，不调用被测函数，不用历史常见值推测类型',()=>{
	const target={file:'parse.js',fn:'parse'};
	const validate=(text,params,name='parse.js')=>validateQaContract({
		target,baseline:{name,text},suite:{fn:'parse',args:params.slice(1),cases:[[params[0],0]]},
		history:[{fn:'parse',args:[],cases:[['1',1],['2',2]]}],
	});
	const header='/** @param {number} value */\nexport function parse(value, {flag, limit = 0} = {}, [head] = []) { throw Error(); }';
	assert.throws(()=>validate(header,['1']),/第 1 参.*number/);
	assert.throws(()=>validate(header,[1,true]),/第 2 参.*Object/);
	assert.throws(()=>validate(header,[1,{},1]),/第 3 参.*iterable/);
	assert.doesNotThrow(()=>validate(header,[1]));
	assert.doesNotThrow(()=>validate(header,[1,{limit:3},[0]]));
	assert.doesNotThrow(()=>validate(header,['1'],'wrong.js'));
	assert.doesNotThrow(()=>validate('export function parse(x, ...rest) {}',[7,true,1]));
	assert.doesNotThrow(()=>validate('export function parse(x, o = make()) {}',[1,2]));
	assert.doesNotThrow(()=>validate('export function parse(value) {}',[false]));
	assert.throws(()=>validateQaContract({target,suite:{fn:'unrelated',args:[],cases:[[1,2]]}}),/指定导出/);
});
