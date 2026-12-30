import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { catalogRoots, listTeams, loadCatalog, resolveTeam, userCatalogDir, writeTeam } from '../lib/domain/catalog.js';
import { memberIdentity } from '../lib/domain/member-profile.js';
import { ProjectRuntime } from '../lib/host/project-runtime.js';

async function fixture(t) {
	const root = await mkdtemp(join(tmpdir(), 'team-personality-'));
	const user = userCatalogDir(root);
	const catalog = () => loadCatalog({ roots: catalogRoots({ dshHome: root }) });
	const save = (id, body) => writeTeam(user, id, body, catalog());
	const list = id => listTeams(catalog()).find(entry => entry.id === id);
	const preset = id => resolveTeam(catalog(), id);
	const projects = new Set();
	async function open(projectId, team) {
		const runtime = await ProjectRuntime.open({ rootDir: root, workspacePath: root, projectId, teamPreset: preset(team) });
		projects.add(runtime);
		return runtime;
	}
	t.after(async () => {
		for (const project of projects) project.close();
		await rm(root, { recursive: true, force: true });
	});
	return { user, catalog, save, list, preset, open };
}

test('预设个性按成员存取，同一人才可有不同工作方式，项目内改动只进该项目账本', async t => {
	const { catalog, list, save, open, preset } = await fixture(t);
	const talent = catalog().talents.get('engineer');
	const personality = '先写失败用例。\n复验时记录 "# 用例数" 和状态码。';
	const members = [
		{ talent: 'pmo-lead' },
		{ talent: 'engineer', name: '回归负责人', personality: '  ' + personality + '  ' },
		{ talent: 'engineer' },
	];
	save('regression', { name: '回归组', members });
	const [lead, first, second] = list('regression').members;
	assert.equal(first.personalityOverride, personality);
	assert.equal(first.personality, personality);
	assert.equal(first.nameOverride, '回归负责人');
	assert.equal(second.nameOverride, '');
	assert.equal(second.personalityOverride, '');
	assert.equal(second.personality, talent.personality);
	assert.notEqual(first.id, second.id);
	const project = await open('prj_first', 'regression');
	assert.equal(project.service.state.projects.prj_first.ownerMemberId, lead.id);
	assert.ok(memberIdentity(project.service.state.members[first.id]).includes(personality));
	assert.equal(project.service.state.members[second.id].personality, talent.personality);
	await project.service.dispatch({
		type: 'member.profile.update', actor: { kind: 'human', memberId: 'mem_human' }, projectId: project.id,
		payload: { memberId: first.id, personality: '仅此项目保留完整日志。' },
	});
	project.close();
	assert.equal(preset('regression').team.members[1].personality, personality);
	const next = await open('prj_second', 'regression');
	assert.equal(next.service.state.members[first.id].personality, personality);

	save('regression', { name: '回归组', overwrite: true, members: [
		{ id: lead.id, talent: lead.talent },
		{ id: first.id, talent: first.talent, personality: '  ' },
		{ id: second.id, talent: second.talent, personality: '复验性能指标。' },
	] });
	const third = await open('prj_third', 'regression');
	assert.equal(third.service.state.members[first.id].personality, talent.personality);
	assert.equal(third.service.state.members[second.id].personality, '复验性能指标。');
	assert.equal(next.service.state.members[first.id].personality, personality);
	const reopened = await open('prj_first', 'regression');
	assert.equal(reopened.service.state.members[first.id].personality, '仅此项目保留完整日志。');
	assert.deepEqual(catalog().talents.get('engineer'), talent);
});

test('内置预设另存只覆盖指定成员个性，保留原职责、负责人和技能', async t => {
	const { list, preset, save } = await fixture(t);
	const original = preset('default');
	const team = list('default');
	const members = team.members.map(({ id, talent, nameOverride, personalityOverride }) => ({
		id, talent, name: nameOverride, personality: id === 'mem_coder' ? '使用项目约定。' : personalityOverride,
	}));
	assert.throws(() => save('default', { overwrite: true, name: '覆盖默认团队', members }), /只读/);
	assert.throws(() => save('copy', { sourceTeam: 'missing', name: '不存在', members }), /不可用/);
	save('copy', { sourceTeam: team.id, name: '内部开发组', lead: team.lead, members });
	const copy = preset('copy');
	assert.equal(copy.source, 'user');
	assert.equal(copy.team.lead, original.team.lead);
	assert.deepEqual(copy.team.members, original.team.members.map(m => m.id === 'mem_coder' ? { ...m, personality: '使用项目约定。' } : m));
	assert.deepEqual(preset('default'), original);
});

test('旧版预设编辑保留手写岗位及规程，新增同一人才不抢旧 id，非法个性不改文件', async t => {
	const { user, list, save, preset } = await fixture(t);
	const dir = join(user, 'teams', 'legacy');
	const filename = join(dir, 'team.yml');
	await mkdir(dir, { recursive: true });
	await writeFile(filename, 'name: 旧团队\nprocedures: { qa: checks }\nmembers:\n  - { talent: engineer, role: 审核, duty: qa, skills: [audit] }\n');
	const old = list('legacy').members[0];
	assert.equal(old.personalityOverride, '');
	const body = { name: '旧团队', overwrite: true, lead: 1, members: [
		{ talent: 'engineer' }, { talent: old.talent, id: old.id, personality: '验'.repeat(2000) },
	] };
	save('legacy', body);
	const { team } = preset('legacy');
	assert.notEqual(team.members[0].id, old.id);
	assert.equal(team.lead, old.id);
	assert.equal(team.procedures.qa, 'checks');
	assert.equal(team.members[1].role, '审核');
	assert.equal(team.members[1].duty, 'qa');
	assert.ok(team.members[1].skills.includes('audit'));
	assert.equal(team.members[1].personality.length, 2000);
	const saved = await readFile(filename, 'utf8');
	assert.throws(() => save('legacy', { ...body, members: [{ id: old.id, talent: 'executor' }] }), /已变更/);
	for (const personality of ['长'.repeat(2001), ['坏数据']]) {
		assert.throws(() => save('legacy', { ...body, members: [{ talent: old.talent, personality }] }), /个性/);
		assert.equal(await readFile(filename, 'utf8'), saved);
	}
});
