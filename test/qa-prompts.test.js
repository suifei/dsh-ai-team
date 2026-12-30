import test from 'node:test';
import assert from 'node:assert/strict';
import { loadCatalog, resolveTeam } from '../lib/domain/catalog.js';
import { DEFAULT_PROMPTS } from '../lib/domain/team-prompts.js';
import { createTeamTool } from '../lib/host/member-tools.js';
import { loadSkillContext } from '../lib/runtime/skill-loader.js';

test('内置 QA 角色与实际加载的岗位规程、技能区分交付缺陷、未核实和错误断言', async () => {
	const catalog=loadCatalog();
	const covered=new Set();
	for (const name of catalog.teams.keys()) {
		const preset=resolveTeam(catalog,name);
		assert.equal(preset.id,name);
		for (const member of preset.team.members.filter(m=>m.duty==='qa')) {
			const talent=catalog.talents.get(member.talent.id);
			const inline=await loadSkillContext(member,[talent.dir],{vars:{},preset,ownerId:preset.team.lead});
			for (const skill of member.skills) assert.ok(inline.includes('### '+skill),skill);
			const prompt=[DEFAULT_PROMPTS.qa,member.personality,inline].join('\n');
			assert.match(prompt,/独立复跑/);
			assert.match(prompt,/登记本身不证明预期正确/);
			assert.match(prompt,/不得重写、跳过失败或重复登记/);
			assert.match(prompt,/保留待验收状态.*不得据此退回或放行/);
			assert.doesNotMatch(prompt,/不确定就退回|复现不了就退回|证据不足.{0,12}退回|支撑不足就退回|查无出处就退回/);
			// Concrete tool sequences are selected by the current assignment.
			assert.doesNotMatch(prompt,/\b(?:verify|checkpoint|requestChanges|cases)\b/);
			covered.add(talent.id);
		}
	}
	for (const name of ['qa-acceptor','game-tester','re-verifier','peer-reviewer','fact-checker'])
		assert.ok(covered.has(name),name);
});

test('team 工具明确审查人不认领，追加不覆盖，退修须引用当前有效证据', () => {
	const tool=createTeamTool({getState:()=>({}),dispatch:async()=>({})});
	const {query,body,reproduction}=tool.parameters.properties;
	assert.match(tool.description,/Reviewers do not claim/);
	assert.match(query.description,/verify\/cases\/failures.*expectedRevision.*only appends/);
	assert.match(body.description,/JSON string of new cases only/);
	assert.match(reproduction.description,/confirmed requirement.*current valid failure/);
});
