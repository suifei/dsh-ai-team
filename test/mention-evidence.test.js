import test from 'node:test';
import assert from 'node:assert/strict';
import { boundaryChecks, mentionBasis, mentionEvidence } from '../lib/host/mention-evidence.js';
import { diagnoseFailures, reconcileSuite, screenExpectations } from '../lib/host/qa-expectations.js';

const agent=(id,name)=>({kind:'agent',id,name});
const people=[agent('s','星'),agent('u','云'),agent('m','月'),agent('p','云杉')];
const suite=(...cases)=>({fn:'findMentions',args:[people],cases});
const mailbox=['@星 "local `x` @云"@example.net @月',['s','m']];
const address=['寄到 用户@云｡公司 后问@星',['s']];
const verified=[suite(['@月',['m']],mailbox),suite(address)];
const roster=[agent(1,'甲'),agent(2,'乙'),agent(3,'丙'),agent(4,'乙方')];

test('two outer prose quotes can still pair over a closed code span with its own quote',()=>{
	const derive=mentionEvidence(verified);
	const proof=derive(['@星 "a`"` @云"@月.example',people]);
	assert.equal(proof.verified,true);
	assert.equal(proof.witness,2);
	assert.deepEqual(proof.expected,['s']);
	assert.deepEqual(proof.alternative,['s','u','m']);
	assert.match(proof.rule,/CommonMark/);
	const variant=derive(['@甲 "组 @乙方 ``@甲 " 代号``"@乙.org @丙 @甲',roster]);
	assert.deepEqual(variant.expected,[1,3]);
	assert.deepEqual(variant.alternative,[1,4,2,3]);
	assert.equal(variant.witness,2);
	const partial=derive(['"@甲 `x"y`"@乙.example @丙',roster]);
	assert.deepEqual(partial.expected,[3]);
	assert.equal(partial.verified,true);
	assert.deepEqual(partial.alternative,[1,2,3]);
});

test('frozen IDNA labels distinguish multilingual email from ordinary adjacent Chinese prose',()=>{
	const derive=mentionEvidence(verified);
	for (const [label,ascii] of [['移动','xn--6frz82g'],['招聘','xn--otu796d'],['中国','xn--fiqs8s']]) {
		for (const sep of ['。','．','｡']) {
			const proof=derive(['用户@乙'+sep+label+' @丙',roster]);
			assert.deepEqual(proof.expected,[3]);
			assert.deepEqual(proof.alternative,[2,3]);
			assert.equal(proof.witness,3);
			assert.ok(proof.rule.includes(ascii));
		}
	}
	const other=derive(['@星 业务@云杉。新加坡 @月 @星',people]);
	assert.deepEqual(other.expected,['s','m']);
	assert.deepEqual(other.alternative,['s','p','m']);
	for (const suffix of ['稍后再说','移动端','招聘信息','辛苦了','公司内部','网络2','移动.正文','', '例子']) {
		assert.equal(derive(['请@乙。'+suffix+' @丙',roster]),undefined,suffix);
	}
});

test('用独立判例核对含扩展汉字的完整邮箱，真正的实现失败仍须退修',()=>{
	const seed=[suite(['@星 e\u0301@云.中国 @月',['s','m']])];
	const rule='dsh-mentions-v1';
	const derive=mentionEvidence(seed);
	assert.match(mentionBasis(seed),/Unicode 码点/);
	assert.doesNotMatch(mentionBasis(seed),/@云|e\u0301/);
	for (const local of ['𠮷','用户𠮷','𠮷甲','José+用户','𧅡.测试']) {
		for (const suffix of ['example','org','中国','公司']) {
			const proof=derive(['@甲 '+local+'@乙.'+suffix+' @乙方 @甲',roster]);
			assert.equal(proof.verified,true);
			assert.equal(proof.witness,1);
			assert.deepEqual(proof.expected,[1,4]);
			assert.deepEqual(proof.alternative,[1,2,4]);
		}
	}
	const proposal=suite(['𠮷@云.example @云杉',['u','p']],['@星 𠮷@云.org @云杉 @云',['s','p','u']]);
	const result=reconcileSuite(seed,[],proposal,rule);
	assert.deepEqual(result.conflicts.map(x=>x.row),[1]);
	assert.deepEqual(result.cases.map(r=>r[1]),[['p'],['s','p','u']]);
	const failures=[{index:2},{index:3}];
	const old=diagnoseFailures(screenExpectations(seed,[...seed,proposal],rule),failures);
	assert.deepEqual(old.blocked,[2]);
	assert.deepEqual(old.conflicts,[2]);
	const fixed=diagnoseFailures(screenExpectations(seed,[...seed,suite(...result.cases)],rule),failures);
	assert.deepEqual(fixed.blocked,[]);
	assert.deepEqual(fixed.defects,[2,3]);
});

test('单标签、非完整后缀、混合语法与不可靠的邮箱证据均不外推',()=>{
	const address=['@星 用户@云.中国 @月',['s','m']];
	const seed=[suite(address)], proof=mentionEvidence(seed);
	for (const text of [
		'𠮷@乙','a@乙。@丙','𠮷@乙。请看 @丙','𠮷@乙.中国人 @丙','𠮷@乙.例子 @丙',
		'𠮷@乙.example。@丙','𠮷@乙方言.org @丙','𠮷@乙.org @陌生','@甲 用户@乙.org 试@丙',
		'𠮷@乙.org 𠮷@甲.org','"𠮷"@乙.org','`𠮷@乙.org`','𠮷\\@乙.org',
		'    𠮷@乙.org','𠮷..乙@甲.org','𠮷'.repeat(17)+'@乙.org','\u0301@乙.org',
	]) assert.equal(proof([text,roster]),undefined,text);
	const input=['𠮷@乙.example @丙',roster];
	assert.equal(proof([...input,{leadingOnly:true}]),undefined);
	assert.equal(mentionEvidence([])(input),undefined);
	assert.equal(mentionEvidence([suite(['用户@云.中国 @云',['u']])])(input),undefined);
	const conflict=suite(['𠮷@云.org @月',['u','m']]);
	for (const history of [[conflict,...seed],[...seed,conflict]]) {
		assert.equal(mentionEvidence(history)(input),undefined);
		assert.doesNotMatch(mentionBasis(history),/Unicode/);
	}
});

test('mixed syntax, invalid arguments, non-distinguishing results and ambiguous boundaries abstain',()=>{
	const derive=mentionEvidence(verified);
	for (const text of [
		'@星 `"` @云 "@月.example','@星 "a`" @云` @月.example',
		'@星 "a`"` @云" @月.example','@星 "a`"` @云"@月。随即',
		'@星 "a`"` @云"@月.example @未知','@星 "a`"` @云"@月.example @云 @月',
		'"a`"` @云"@月.example\n@星','"a`"` @云"@月.example `x`',
		'    "x `"` @星"@月.example','@星 "a`"` @云"@月.example \\@云',
		'@星 "a`"` @云"@月.example @[旧](dsh-session:ImIi)',
		'@云 用户@云。公司 @星','用户@云杉林。招聘 @星','用户@云。招聘 @月.例子',
		'用户@云。招聘 用户@月。商店','    用户@云。招聘','人'.repeat(24)+'@云。公司',
	]) assert.equal(derive([text,people]),undefined,text);
	for (const args of [[],[address[0]],[address[0],null],[address[0],people,{leadingOnly:true}],
		[address[0],[...people,agent('s','陌')]], [address[0],[...people,agent('q','星')]],
		[address[0],[...people,{...agent('q','名'),status:'retired'}]]]) {
		assert.equal(derive(args),undefined);
	}
});

test('matched top-level fences separate quotes only with a distinguishing and consistent precedent',()=>{
	const prior=suite(['@星\n```js\n"@云\n```\n"@月.example',['s','m']]);
	const input='@甲 "联系@乙\n```\n"\n```\n"@乙方.example';
	const derive=mentionEvidence([prior,...verified]);
	assert.equal(mentionEvidence(verified)([input,roster]),undefined);
	assert.match(mentionBasis([prior]),/独立围栏/);
	for (const value of [input,input.replaceAll('```','~~~~'),input.replaceAll('\n','\r\n')]) {
		const proof=derive([value,roster]);
		assert.deepEqual(proof.expected,[1,2,4]);
		assert.deepEqual(proof.alternative,[1,2]);
		assert.equal(proof.witness,1);
	}
	for (const value of [
		input.replace('```','````'),input.replace('```','~~~'),input.replace('\n"\n','\n"\n\n'),
		input.replaceAll('```','> ```'),input.replace('联系','@未知 '),input.replace('乙方','乙'),
		input.replace('乙方','乙方甲'),input.replace('"@乙方','"收件"@乙方'),input+' @乙方',
	]) assert.equal(derive([value,roster]),undefined,value);
	assert.equal(derive([input,roster,{leadingOnly:true}]),undefined);
	const bad={fn:'findMentions',args:[roster],cases:[[input,[1,2]]]};
	assert.equal(mentionEvidence([prior,bad])([input,roster]),undefined);
	assert.equal(mentionBasis([bad,prior]),'');
});

test('only confirmed, uncontradicted history enables each distinct policy and safe explanation',()=>{
	for (const evidence of [[],[suite(['@星',['s']])],[{...suite(address,mailbox),fn:'other'}],
		[suite([...address,{leadingOnly:true}],[...mailbox,{leadingOnly:true}])]]) {
		assert.equal(mentionBasis(evidence),'');
		assert.equal(mentionEvidence(evidence)([mailbox[0],people]),undefined);
		assert.equal(mentionEvidence(evidence)([address[0],people]),undefined);
	}
	const tail=[{fn:'findMentions',args:[],cases:[[...mailbox,people]]}];
	assert.equal(mentionEvidence(tail)([mailbox[0],people]).witness,1);
	assert.doesNotMatch(mentionBasis(tail),/IANA|local|@云/);
	const bad=suite(['用户@云。招聘 @星',['u','s']]);
	for (const evidence of [[bad,...verified],[...verified,bad]]) {
		assert.equal(mentionEvidence(evidence)([address[0],people]),undefined);
		assert.ok(mentionEvidence(evidence)([mailbox[0],people]));
		assert.doesNotMatch(mentionBasis(evidence),/IANA/);
	}
	const wrong=[...verified,suite(['"a`"` @云"@月.example',['u','m']])];
	assert.equal(mentionEvidence(wrong)([mailbox[0],people]),undefined);
	assert.match(mentionBasis(wrong),/IANA/);
	assert.doesNotMatch(mentionBasis(wrong),/CommonMark|@星/);
});

test('独立解析引用中的缩进代码，空白隔开的域名前无邮箱本地部分，历史证据矛盾时不裁决',()=>{
	const block=['@星\n> > ```\n> > @月\n> > ```\n@云',['s','u']];
	const separated=['@星 "a`b`c" @月.example 请@云',['s','m','u']];
	const decide=mentionEvidence([suite(block,separated)]);
	const tab=['@甲\n>\t  ```\n>\t  @乙\n>\t  ```\n@丙',roster];
	const domain=['"@甲"\n\n@乙.org @丙',roster];
	assert.deepEqual(decide(tab).expected,[1,3]);
	assert.deepEqual(decide(tab).alternative,[1,2,3]);
	assert.equal(decide(tab).witness,1);
	assert.deepEqual(decide(domain).expected,[1,2,3]);
	assert.deepEqual(decide(domain).alternative,[1,3]);
	assert.equal(decide(domain).witness,2);
	for(const input of [tab,domain]) {
		assert.equal(mentionEvidence(verified)(input),undefined);
		assert.equal(decide([...input,{leadingOnly:true}]),undefined);
		assert.equal(mentionEvidence([suite(block,separated,[block[0],[]],[separated[0],[]])])(input),undefined);
	}
	for(const text of ['"@甲"@乙.org @丙','"@甲"\n\n@未知.org @丙','@甲\n> @乙\n@丙','@甲\n> `@乙`\n@丙'])
		assert.equal(decide([text,roster]),undefined);
});

test('边界对照只使用已确认的实名单和独立解析，原始预期不变，非指定任务不注入',()=>{
	const block=['@星\n> > ```\n> > @月\n> > ```\n@云',['s','u']];
	const seed=[suite(block,address)],copy=structuredClone(seed);
	assert.deepEqual(boundaryChecks(seed,'other'),[]);
	assert.deepEqual(boundaryChecks(verified,'dsh-mentions-v1'),[]);
	const rows=boundaryChecks(seed,'dsh-mentions-v1');
	assert.equal(rows.length,6);
	assert.deepEqual(rows.map(r=>r[1]),[['s','u','m'],['s','u','m'],['s','m'],['s','m'],['s','m'],['s','m']]);
	assert.deepEqual(seed,copy);
	assert.deepEqual(boundaryChecks([...seed,{fn:'findMentions',args:[],cases:rows}],'dsh-mentions-v1'),[]);
});

test('连续名单保持原顺序、去重、名单和开关，只改前导空白并跳过已登记文本',()=>{
	const block=['@星\n> > ```\n> > @月\n> > ```\n@云',['s','u']];
	const leading=[' @云杉 @星 @云杉 说明 @月',['p','s'],{leadingOnly:true}];
	const seed=[suite(block,leading)];
	const checks=boundaryChecks(seed,'dsh-mentions-v1').filter(r=>r.at(-1)?.leadingOnly);
	assert.deepEqual(checks.map(r=>r[0]),['\t','    ','　\t '].map(space=>space+leading[0].trimStart()));
	for (const r of checks) assert.deepEqual(r.slice(1),[leading[1],people,leading[2]]);
	assert.deepEqual(boundaryChecks([...seed,{fn:'findMentions',args:[],cases:checks}],'dsh-mentions-v1')
		.filter(r=>r.at(-1)?.leadingOnly),[]);
	assert.equal(boundaryChecks([suite(block,leading.slice(0,2))],'dsh-mentions-v1').length,3);
});

test('中文句号紧接下一点名时按独立正文处理，完整后缀、混合分隔符和缺证时不套用',()=>{
	const witness=['@星 x@云。中国团队 @月',['s','u','m']];
	const proof=mentionEvidence([suite(witness)]);
	assert.deepEqual(proof(['mail@云。@月',people]).expected,['u','m']);
	assert.equal(proof(['mail@云。中国 @月',people]),undefined);
	assert.equal(proof(['mail@云。中国.组织 @月',people]),undefined);
	assert.equal(proof(['mail@云．@月',people]),undefined);
	assert.equal(mentionEvidence([])(['mail@云。@月',people]),undefined);
	assert.equal(mentionEvidence([suite(witness,[witness[0],['s','m']])])(['mail@云。@月',people]),undefined);
});

test('历史完整地址可以反证拆分后的错误预期，不能泛化到相似地址、重叠语境或不同成员',()=>{
	const token='称呼@云．藍天';
	const history=suite(['@星 联系@云。公司 '+token+' 演示+样本@云｡政务 @月',['s','m']]);
	const only=[{...people[1],sessionId:'changed'}];
	const proof=mentionEvidence([history]);
	const item=proof([token,only]);
	assert.deepEqual(item.expected,[]);
	assert.equal(item.witness,1);
	assert.equal(item.verified,true);
	const proposed={fn:'findMentions',args:[only],cases:[[token,['u']]]};
	const check=reconcileSuite([history],[],proposed,'dsh-mentions-v1');
	assert.deepEqual(check.cases,[[token,[]]]);
	assert.equal(check.conflicts.length,1);
	assert.deepEqual(proposed.cases,[[token,['u']]]);
	for(const input of ['称呼@云．蓝天','称呼@云．藍天者','称呼@云。藍天','    '+token,'`'+token+'`',
		'"'+token+'"','称呼@云．','称呼@云.藍天','称呼@云｡藍天','\\'+token])
		assert.equal(proof([input,only]),undefined);
	for(const args of [[token,only,{leadingOnly:true}],[token,[agent(1,'云')]],[token,[agent('u','月')]],
		[token,[...only,agent('j','云')]]]) assert.equal(proof(args),undefined);
	for(const sources of [[history,suite([token,['u']])],[suite([token,['u']]),history],
		[suite(['@星 '+token+' @云',['s','u']])],[suite(['@星 '+token,[]])],[suite(['`'+token+'`',[]])]])
		assert.equal(mentionEvidence(sources)([token,only]),undefined);
	assert.deepEqual(reconcileSuite([], [history],proposed,'dsh-mentions-v1').cases,proposed.cases);
});

test('组合对照须有两类独立证据，拒绝跨块配对和用句末引号臆测邮箱',()=>{
	const block=['@星\n> > ```\n> > @月\n> > ```\n@云',['s','u']];
	const prose=['@星\n> @云',['s','u']];
	const quoted=['@星 "a @云"@月。[示例]',['s','u','m']];
	const phrase=['通知@云。明天见 @星',['u','s']];
	const rows=(...extra)=>boundaryChecks([suite(block,...extra)],'dsh-mentions-v1').slice(3);
	assert.deepEqual(rows(quoted),[]);
	assert.deepEqual(rows(phrase),[]);
	const checks=rows(prose,quoted,phrase);
	assert.deepEqual(checks.map(([text])=>text),['@星\n> `@云\n1.\n@月`','@星\n> `@云\n+\n@月`','@星 "用户@云"@月。明天见']);
	for(const [,expected,members] of checks){
		assert.deepEqual(expected,['s','u','m']);
		assert.deepEqual(members,people);
	}
	assert.equal(rows(prose,quoted,phrase,[phrase[0],['s']]).length,2);
});
