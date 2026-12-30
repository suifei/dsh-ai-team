import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_PROMPTS } from '../lib/domain/team-prompts.js';
import { teamDisciplineText } from '../lib/runtime/deferral-guard.js';
import { loadSkillContext } from '../lib/runtime/skill-loader.js';

test('the project owner gets handoff guidance without a polling or reminder quota', async () => {
	const context = { ownerId: 'owner', vars: { GOAL: '交付修复' } };
	const lead = await loadSkillContext({ id: 'owner', duty: 'executor' }, [], context);
	assert.match(lead, /待验收由指定的独立验收人负责/);
	assert.match(lead, /不重复催办.*不给内部交接设 followup 轮询/);
	assert.match(lead, /漏派或有新阻碍.*开头 @当前责任人.*wakeTargets/);
	assert.match(lead, /askHuman.*decisionType=human.*taskId.*不重复提问.*NEED_HUMAN/);
	assert.doesNotMatch(lead, /催他继续|连续两轮催|没人管就 @|改写旧集/);
	for (const duty of ['qa', 'executor']) {
		const other = await loadSkillContext({ id: duty, duty }, [], context);
		assert.doesNotMatch(other, /开头 @当前责任人/);
	}
});

test('lead defaults preserve independent review and respect custom instructions', () => {
	const lead = teamDisciplineText(DEFAULT_PROMPTS, 'lead');
	assert.match(lead, /不为凑人数拆卡.*前置验收.*验收人独立复核.*主理人核对交接状态/);
	assert.doesNotMatch(lead, /汇总时验证各项结果|尽可能多的合适成员/);
	const custom = teamDisciplineText({ ...DEFAULT_PROMPTS, lead: '定制主理人职责' }, 'lead');
	assert.match(custom, /定制主理人职责/);
	assert.doesNotMatch(custom, /主理人核对交接状态/);
});
