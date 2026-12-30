import test from 'node:test';
import assert from 'node:assert/strict';
import { mentionBasis, mentionEvidence, mentionStrategy } from '../lib/host/mention-evidence.js';

const roster=['流云','明清','霜'].map((name,id)=>({id,name,kind:'agent'}));
const suite=(...cases)=>({fn:'findMentions',args:[roster],cases});
const domain=['问@流云。公司 @霜',[2]];
const tag=['机密+标签@明清。某地 @霜',[2]];
const extra=['@霜 联系@明清。公司 联系@明清．組織',[2]];
const prose=['问@流云。公司名 @霜',[0,2]];
const wide=['问@流云｡香港岛 @霜',[0,2]];

test('首交策略从已确认实参选择邮箱差异，不回显私有数据，也不将实施提示变成裁决',()=>{
	const seed=[suite(domain,tag,extra,prose,wide)];
	const copy=structuredClone(seed);
	const basis=mentionBasis(seed);
	assert.match(basis,/\+标签/);
	assert.match(basis,/組織/);
	assert.match(basis,/更长正文/);
	assert.match(basis,/． 和 ｡/);
	assert.doesNotMatch(basis,/机密|明清|流云|某地|香港岛|@霜/);
	assert.equal(mentionEvidence(seed)(['另一个+组@流云。某地',roster]),undefined);
	assert.deepEqual(seed,copy);
	assert.equal(mentionBasis([suite(tag,extra,wide)]),'');
	assert.doesNotMatch(mentionBasis([suite(domain,prose)]),/組織|\+标签|． 和 ｡/);
	assert.match(mentionBasis([{fn:'findMentions',args:[],cases:[[...domain,roster],[...tag,roster]]}]),/\+标签/);
});

test('语义矛盾、姓名重复、参数混用和已有点名遮蔽结果时不推广',()=>{
	const conflict=[tag[0],[1,2]];
	for (const rows of [[tag,conflict],[conflict,tag],[['@明清 '+tag[0],[1,2]]],
		[[...tag,{leadingOnly:true}]], [['   '+tag[0],[2]]]]) {
		assert.doesNotMatch(mentionBasis([suite(domain,...rows)]),/\+标签/);
	}
	const other={...suite(tag),fn:'other'};
	const names={...suite(tag),args:[[...roster,{...roster[0],id:4}]]};
	assert.doesNotMatch(mentionBasis([suite(domain),other,names]),/\+标签/);
	assert.doesNotMatch(mentionBasis([suite(domain,extra,[extra[0],[2,1]])]),/組織/);
});

test('首次实施说明保留名单预处理，明确共享位置、容器退出与代码判定顺序',()=>{
	assert.match(mentionStrategy,/leadingOnly.*原下标/);
	assert.match(mentionStrategy,/退出容器.*前导零/);
	assert.match(mentionStrategy,/说明.*开栏无效/);
	assert.match(mentionStrategy,/等长反引号.*有效域名/);
	assert.match(mentionStrategy,/普通续行.*省略 > 或列表缩进.*同段.*跨行闭合/);
	assert.match(mentionStrategy,/标题、分隔线、有效围栏须断段/);
	assert.match(mentionStrategy,/同容器有序项.*非空/);
	assert.match(mentionStrategy,/代码外引号.*句号后正文/);
	assert.ok(mentionStrategy.length<=377);
});
