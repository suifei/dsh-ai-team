import test from 'node:test';
import assert from 'node:assert/strict';
import { mentionChecks, mentionRules } from '../lib/host/mention-rules.js';

const agent=(id,name)=>({kind:'agent',id,name});
const people=[agent('a','甲'),{...agent('b','乙'),sessionId:'b'},agent('c','丙'),agent('n','安')];
const suite=(...cases)=>({fn:'findMentions',args:[people],cases});
const quote=['@甲 `例 "@乙`"@安.example @丙 `尾`',['a','n','c']];
const list=['@甲\n- `@[甲](dsh-session:ImIi)\n2. 继续`\n@丙',['a','b','c']];
const block=['@甲\n> `@乙\n2. 继续`\n@丙',['a','b','c']];
const history=[suite(['@甲',['a']],quote),suite(list,block)];

test('仅在解析器确认普通标签完全位于行内代码中且有历史判例时转用同一规则',()=>{
	const anchor=['> `@乙\n> 结束` @丙',['c']];
	const trusted=[suite(anchor)];
	const derive=mentionRules(trusted);
	const input='`a\n<item>\n@乙` @丙';
	const proof=derive([input,people]);
	assert.equal(proof.witness,1);
	assert.deepEqual(proof.expected,['c']);
	assert.deepEqual(proof.alternative,['b','c']);
	assert.equal(mentionRules([])([input,people]),undefined);
	assert.equal(mentionRules([suite(anchor,[input,['b','c']])])([input,people]),undefined);
	for (const text of [
		'`a\n<div>\n@乙` @丙','`a\n\n<x>\n@乙` @丙','<x> `@乙` @丙',
		'`a\n<name value>\n@乙` @丙','`a\n<x@乙>\n@乙` @丙','`a\n<x>\n@未知` @丙',
	]) assert.equal(derive([text,people]),undefined,text);
});

test('transfers a confirmed quoted-code boundary to the two independent DSH fixtures',()=>{
	const derive=mentionRules(history);
	const v7=derive(['@晴 `邮件 "@岚` "@Mira.example @岚舟',
		[agent('r','岚'),agent('s','岚舟'),agent('t','晴'),agent('m','Mira')]]);
	assert.deepEqual(v7.expected,['t','m','s']);
	assert.deepEqual(v7.alternative,['t','s']);
	assert.equal(v7.witness,2);
	const w10=derive(['@小舟长 `a " @小舟` @远山 "@小舟.com',
		[agent('x','小舟'),agent('y','远山'),agent('z','小舟长')]]);
	assert.deepEqual(w10.expected,['z','y','x']);
	assert.deepEqual(w10.alternative,['z','y']);
	assert.equal(w10.rule,v7.rule);
	assert.equal(w10.witness,2);
});

test('a top-level ordered list starts a new block, preserving IDs, order and deduplication',()=>{
	const derive=mentionRules(history);
	const roster=[agent(1,'甲'),agent(2,'甲乙'),agent(3,'林')];
	const a=derive(['- 起 `@甲乙\n2. @甲` @林',roster]);
	assert.deepEqual(a.expected,[2,1,3]);
	assert.deepEqual(a.alternative,[3]);
	assert.equal(a.witness,3);
	const b=derive(['- `开始\n2. @甲乙 ` @林',roster]);
	assert.deepEqual(b.expected,[2,3]);
	assert.deepEqual(b.alternative,[3]);
	const c=derive(['> @甲 `@甲乙\n23) @甲` @林',roster]);
	assert.deepEqual(c.expected,[1,2,3]);
	assert.deepEqual(c.alternative,[1,3]);
	assert.equal(c.witness,4);
});

test('declines other signatures, ambiguous syntax, valid quoted mailboxes and paragraph continuations',()=>{
	const derive=mentionRules(history);
	for (const text of [
		'"local `x` @乙"@example.net @丙','@甲 "a`b`c"@安.example @丙',
		'@甲 `例 "@乙`"@安．公司 @丙','@甲 `例 "@乙`"@安。正文 @丙',
		'@甲 `例 "@乙`"@安.example @丙 `','@甲 `例 "@乙`"@安.example 邮件@丙',
		'@甲 `例 "@乙`"@安.example \\@丙','@甲 `例 "@乙`"@安.example @陌生人',
		'@甲 `例 "@乙`"@安.example @安','@甲 `例 "@乙`"@安.example "x"@安.com',
		'@甲\n- `@乙\n  23) 续行`\n@丙','句子 `@乙\n2. 继续` @丙','- `@乙\n\t2. 继续` @丙',
		'- `@乙\n\n2. 继续` @丙','- ```@乙\n2. 继续` @丙','- `@乙\n2.     继续` @丙',
		'- `@[甲](dsh-session:invalid)\n2. 继续` @丙','> - `@乙\n2. 继续` @丙'
	]) assert.equal(derive([text,people]),undefined,text);
	for (const args of [[quote[0],people,{leadingOnly:true}],[quote[0],people,{}],[quote[0]],
		[quote[0],[...people,agent('x','甲')]],[quote[0],[...people,agent('a','陌生')]],
		[quote[0],[...people,{...agent('x','陌生'),sessionId:'b'}]],[quote[0],null]]) {
		assert.equal(derive(args),undefined);
	}
});

test('requires a distinguishing, undisputed witness for each boundary and supports trailing arguments',()=>{
	const args=[quote[0],people];
	const masked=['@安 `例 "@乙`"@安.example @丙',['n','c']];
	for (const evidence of [[],[suite(masked)],[suite(block,list)],[{...suite(quote),fn:'other'}],
		[suite([quote[0],quote[1],{leadingOnly:true}])]]) {
		assert.equal(mentionRules(evidence)(args),undefined);
	}
	const conflict=suite(['`" @乙` @甲 "@安.example @丙',['a','c']]);
	for (const records of [[...history,conflict],[conflict,...history]]) {
		const derive=mentionRules(records);
		assert.equal(derive(args),undefined);
		assert.deepEqual(derive([list[0],people]).expected,list[1]);
	}
	const tail={fn:'findMentions',args:[],cases:[[...quote,people]]};
	assert.deepEqual(mentionRules([tail])(args).expected,quote[1]);
	assert.equal(mentionRules([suite(block)])([list[0],people]),undefined);
});

test('带真实会话的连续名单不漏掉末位，缺证据、非名单和参数冲突时不裁决',()=>{
	const leading={leadingOnly:true};
	const witness=['@甲、@[旧](dsh-session:ImIi) @丙 正文 @安',['a','b','c'],leading];
	const sample=['@[旧](dsh-session:ImIi) @甲 @安',people,leading];
	const derive=mentionRules([suite(witness)]);
	assert.deepEqual(derive(sample).expected,['b','a','n']);
	assert.deepEqual(derive(sample).alternative,['b','a']);
	assert.equal(derive(sample).witness,1);
	assert.equal(mentionRules(history)(sample),undefined);
	assert.equal(derive([sample[0],people,{...leading,other:true}]),undefined);
	assert.equal(derive(['@[未知](dsh-session:bad) @甲 @丙',people,leading]),undefined);
	assert.equal(mentionRules([suite(witness,[witness[0],['b','c'],leading])])(sample),undefined);
});

const prose=['@甲\n> `@乙\n\n闭合`\n@丙',['a','b','c']];
const concealed=['@甲\n> ```\n> @乙\n@丙',['a','c']];
const leading={leadingOnly:true};
const session=['@[甲](dsh-session:ImIi) @甲 正文 @丙',['b','a'],leading];
const ignored=['@[旧](dsh-session:YgAA) @甲',['a']];
const trust=[suite(prose,concealed),suite(session,ignored)];

test('独立解析容器边界、可见引用、未闭合反引号，不把引用正文普遍视为代码',()=>{
	const decide=mentionChecks(trust);
	for (const [text,expected] of [
		['@甲\n> ```\n@乙\n@丙',['a','b','c']],
		['> - ```\n> @甲\n> ```\n@丙',['a','c']],
		['@甲\n> @乙\n@丙',['a','b','c']],
		['@甲\n# 标题\n`@乙\n@丙',['a','b','c']],
		['@甲\n> > ```\n> > @乙\n> @安',['a','n']],
		['@甲\n>\t  ```\n>\t  @乙\n>\t  ```\n@丙',['a','c']],
		['@安\n> @乙 `@甲` @丙\n@乙',['n','b','c']],
	]) for (const body of [text,text.replaceAll('\n','\r\n')]) {
		const proof=decide([body,people]);
		assert.equal(proof.verified,true);
		assert.equal(proof.witness,1);
		assert.deepEqual(proof.expected,expected);
	}
});

test('先核对会话引用语法，保留 ID 优先、名称后备与开头名单边界',()=>{
	const roster=[agent('a','星'),{...agent('b','海'),sessionId:'sb'},agent('c','海岸')];
	const decide=mentionChecks(trust);
	const ref=Buffer.from(JSON.stringify('sb')).toString('base64url');
	for (const [body,expected,...tail] of [
		['@[海](dsh-session:bad) @星',['a']],
		['@[海](dsh-session:c2I=) @海岸',['c']],
		['@[星](dsh-session:'+ref+') @海岸 @星',['b','c','a']],
		['@[海](dsh-session:Zm9v) @星',['b','a']],
		['\n  @ 星、 @[旧](dsh-session:c2I=)\n@海岸',['a'],leading],
		['@[旧](dsh-session:'+ref+')',['b'],leading],
		['@[旧](dsh-session:'+ref+') @星 @海岸',['b','a','c'],leading],
		['@[旧](dsh-session:'+ref+') @星\n@海岸',['b','a'],leading],
	]) {
		const proof=decide([body,roster,...tail]);
		assert.equal(proof.verified,true);
		assert.deepEqual(proof.expected,expected);
	}
});

test('任一必要证据缺失、有反例、实参不清或语法不完整时不作完整断言',()=>{
	const markdown=['@甲\n> @乙\n@丙',people];
	const bad=['@[乙](dsh-session:bad) @甲',people];
	const link=['@[甲](dsh-session:ImIi)',people,leading];
	for (const rows of [[suite(prose)],[suite(concealed)],[suite(prose,concealed,[concealed[0],['a','b','c']])]])
		assert.equal(mentionChecks(rows)(markdown),undefined);
	assert.equal(mentionChecks([suite(session)])(bad),undefined);
	assert.equal(mentionChecks([suite(ignored)])(link),undefined);
	const disputed=suite([bad[0],['b','a']]);
	for (const rows of [[...trust,disputed],[disputed,...trust]]) {
		const rule=mentionChecks(rows);
		assert.equal(rule(bad),undefined);
		assert.deepEqual(rule(markdown).expected,['a','b','c']);
	}
	const check=mentionChecks(trust);
	for (const args of [
		[markdown[0],people,leading],[link[0],people,{...leading,extra:true}],
		[link[0],null],[link[0],[...people,agent('d','乙')]],
		[link[0],[...people,{...agent('z','丁'),sessionId:'b'}]],
		['@甲\n> @未知',people],['@甲\n> \\@乙',people],['@甲\n> user@乙.org',people],
		['@甲\n> ```@乙\n> @安',people],['@甲\n> <tag> @丙',people],
		['    '+link[0],people],['  \t'+link[0],people],['`'+link[0]+'`',people],
		['@[甲](dsh-session:ImIi) @陌生人',people], [link[0]+' '.repeat(1024),people],
	]) assert.equal(check(args),undefined,JSON.stringify(args));
});

test('有同类证据才独立判断开头名单换行。前导空白与名单内的换行分开处理',()=>{
	const witness=['@甲\n> @乙\n@丙',['a'],leading];
	const proposal=['\n  @ 乙、@甲 @乙\r\n@丙',people,leading];
	const check=mentionChecks([suite(witness)]);
	assert.deepEqual(check(proposal).expected,['b','a']);
	assert.deepEqual(check(['@甲\n@乙',people,leading]).expected,['a']);
	assert.equal(check(['@甲\n@乙',people]),undefined);
	assert.equal(check(['@甲\n@陌生人',people,leading]),undefined);
	assert.equal(check(['@甲\n@乙正文',people,leading]),undefined);
	assert.equal(mentionChecks([])(proposal),undefined);
	assert.equal(mentionChecks([suite(witness,['@甲\n@乙',['a','b'],leading])])(proposal),undefined);
});

test('空有序列表标记和续行由独立块解析器判定，域名点号不能混入名单规则',()=>{
	const check=mentionChecks(trust);
	for(const token of ['1.', '2)', '  37. ']) {
		const text='@甲\n> `@乙\n'+token+'\n@丙` @安';
		assert.deepEqual(check([text,people]).expected,['a','b','c','n']);
	}
	assert.equal(check(['@甲\n> user@乙.net\n@丙',people]),undefined);
	assert.equal(check(['@甲\n> `@乙\n1.foo\n@丙` @安',people]),undefined);
});
