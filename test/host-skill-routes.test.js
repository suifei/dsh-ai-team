import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { apply } from '../index.js';
import { ProjectRuntime } from '../lib/host/project-runtime.js';

test('host skills are scoped to the member workspace and survive saving as a talent reference', async (t) => {
	const home = await mkdtemp(join(await realpath(tmpdir()), 'ai-team-host-skills-'));
	const projectDir = join(home, 'project-workspace');
	const memberDir = join(home, 'member-workspace');
	await Promise.all([mkdir(projectDir), mkdir(memberDir)]);
	const oldHome = process.env.DSH_HOME;
	const oldProfile = process.env.DSH_PROFILE;
	process.env.DSH_HOME = home;
	process.env.DSH_PROFILE = 'skill-test';
	let dispose;
	let server;
	t.after(async () => {
		if (server) await new Promise((done) => server.close(done));
		await dispose?.();                                                     // 关闭时还要写完账本，不等它就删目录会撞上
		if (oldHome === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = oldHome;
		if (oldProfile === undefined) delete process.env.DSH_PROFILE; else process.env.DSH_PROFILE = oldProfile;
		await rm(home, { recursive: true, force: true });
	});
	// 工作目录覆盖存于旧成员账本，复用真实的回放和 HTTP 路由。
	const runtime = await ProjectRuntime.open({ rootDir: join(home, 'ai-team', 'skill-test'), workspacePath: projectDir });
	try {
		await runtime.ledger.append({
			type: 'project/member-added', projectId: 'prj_main', actor: { kind: 'human', memberId: 'mem_human' },
			payload: { memberId: 'mem_local', name: '执行', kind: 'agent', talent: 'executor', workspace: memberDir, skills: ['delivery-checklist'] },
		});
	} finally {
		runtime.close();
	}
	const globalSkill = { name: 'personal-pack', source: 'user-dsh', description: '个人技能包' };
	const workspaceSkill = { name: 'member-pack', source: 'project-dsh', description: '成员工作区技能包' };
	const importedSkill = { name: 'imported-pack', source: 'project-dsh', description: '新导入工作区技能包' };
	const catalogCache = new Map();
	let registryReady = true;
	let imported = false;
	let invalidations = 0;
	let fileProvider;
	const services = {
		connection: { requestRejection: (req) => req.headers.origin === 'https://untrusted.example' ? 403 : undefined },
		permissionPresets: { catalog: () => ({ defaultPreset: 'danger-full-access', options: [], defaultOptions: [] }), resolve: () => ({ sandbox: 'danger-full-access', approval: 'never' }) },
		sandboxPolicy: { defaultMode: 'danger-full-access' },
	};
	let route;
	services.webServer = { register(value) { route = value; return () => {}; } };
	const skillsRegistry = {
		registerProvider(factory) {
			fileProvider = factory({ invalidate() { catalogCache.clear(); invalidations += 1; } });
			return () => {};
		},
		async list({ cwd }) {
			if (!catalogCache.has(cwd)) {
				const localSkills = (await fileProvider.list({ cwd })).filter((skill) => skill.source !== 'bundled');
				catalogCache.set(cwd, [
					globalSkill, { name: 'delivery-checklist', source: 'user-dsh' },
					{ name: 'disabled-pack', source: 'user-dsh', invocation: { modelInvocable: false } },
					{ name: 'huashu-nuwa', source: 'user-dsh' },
					cwd === memberDir ? workspaceSkill : { name: 'project-pack', source: 'project-dsh' },
					...(cwd === memberDir && imported ? [importedSkill] : []),
					...localSkills,
				]);
			}
			return catalogCache.get(cwd);
		},
	};
	apply({
		effect(fn) { dispose = fn(); },
		on() { return () => {}; },
		get(id) { return id === 'skills' ? (registryReady ? skillsRegistry : undefined) : services[id]; },
	}, { diagLevel: 'off' });
	registryReady = false;
	server = createServer((req, res) => route.handler(req, res));
	await new Promise((done) => server.listen(0, '127.0.0.1', done));
	const origin = `http://127.0.0.1:${server.address().port}`;
	const endpoint = `${origin}/ai-team/api/host-skills`;
	assert.equal((await fetch(endpoint)).status, 503, 'registry 未就绪时不可导入');
	registryReady = true;
	assert.equal((await fetch(endpoint, { headers: { origin: 'https://untrusted.example' } })).status, 403);
	const qrAsset = await readFile(new URL('../media/feedback/qq-group-515567968.jpg', import.meta.url));
	const qrResponse = await fetch(`${origin}/ai-team/api/community/qq-group.jpg`);
	assert.equal(qrResponse.status, 200);
	assert.equal(qrResponse.headers.get('content-type'), 'image/jpeg');
	assert.equal(qrResponse.headers.get('x-content-type-options'), 'nosniff');
	assert.equal(Number(qrResponse.headers.get('content-length')), qrAsset.length);
	assert.ok(Buffer.from(await qrResponse.arrayBuffer()).equals(qrAsset), '插件路由返回包内原始二维码字节');
	assert.equal((await fetch(`${origin}/ai-team/api/community/qq-group.jpg`, { headers: { origin: 'https://untrusted.example' } })).status, 403);
	assert.ok(JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).files.includes('media/feedback/*.jpg'), 'npm 分发包含二维码资源');
	assert.equal((await fetch(`${endpoint}?member=mem_local`)).status, 400);
	assert.equal((await fetch(`${endpoint}?project=missing`)).status, 404);
	assert.equal((await fetch(`${endpoint}?project=prj_main&member=missing`)).status, 404);
	const personal = await (await fetch(endpoint)).json();
	assert.deepEqual(personal, {
		workspace: null, targetRoot: 'user-dsh', skills: [globalSkill, { name: 'delivery-checklist', description: '', source: 'user-dsh' }],
	});
	const project = await (await fetch(`${endpoint}?project=prj_main`)).json();
	assert.equal(project.workspace, projectDir);
	assert.equal(project.targetRoot, 'project-dsh:' + resolve(projectDir), '导入使用文渊阁的工作目录');
	assert.ok(project.skills.some((skill) => skill.name === 'project-pack'));
	const memberEndpoint = `${endpoint}?project=prj_main&member=mem_local`;
	const member = await (await fetch(memberEndpoint)).json();
	assert.equal(member.workspace, memberDir);
	assert.equal(member.targetRoot, `project-dsh:${resolve(memberDir)}`);
	assert.ok(member.skills.some((skill) => skill.name === workspaceSkill.name));
	assert.ok(member.skills.every((skill) => !['project-pack', 'disabled-pack'].includes(skill.name)));
	imported = true;
	assert.deepEqual(await (await fetch(memberEndpoint)).json(), member);
	assert.equal(invalidations, 0, '普通读取保留 DSH 缓存');
	const refreshed = await (await fetch(`${memberEndpoint}&refresh=1`)).json();
	assert.ok(refreshed.skills.some((skill) => skill.name === importedSkill.name));
	assert.equal(invalidations, 1);
	const folder = [
		{ path: 'outer/SKILL.md', contentBase64: Buffer.from('---\nname: direct-import\ndescription: A project skill\n---\nRead references/guide.md.\n').toString('base64') },
		{ path: 'outer/references/guide.md', contentBase64: Buffer.from('中文参考文档').toString('base64') },
	];
	const upload = (files, requestOrigin = origin) => fetch(memberEndpoint, {
		method: 'POST', headers: { origin: requestOrigin, 'content-type': 'application/json' },
		body: JSON.stringify({ files, workspace: projectDir, targetRoot: 'user-dsh' }),
	});
	assert.equal((await upload(folder, 'https://untrusted.example')).status, 403);
	const invalid = await upload([...folder, { path: 'outer/../forbidden.md', contentBase64: 'YQ==' }]);
	assert.equal(invalid.status, 400);
	const results = await Promise.all([upload(folder), upload(folder)]);
	assert.deepEqual(results.map((response) => response.status).sort(), [201, 409]);
	const savedPack = await results.find((response) => response.status === 201).json();
	assert.deepEqual(savedPack.skill, { name: 'direct-import', description: 'A project skill', source: 'project-dsh' });
	const workspaceSkills = join(memberDir, '.dsh', 'skills');
	assert.deepEqual(await readdir(workspaceSkills), ['direct-import']);
	assert.equal(await readFile(join(workspaceSkills, 'direct-import', 'references', 'guide.md'), 'utf8'), '中文参考文档');
	assert.ok((await (await fetch(memberEndpoint)).json()).skills.some((skill) => skill.name === savedPack.skill.name));
	assert.ok(!(await (await fetch(endpoint)).json()).skills.some((skill) => skill.name === savedPack.skill.name));
	assert.ok(!(await (await fetch(endpoint + '?project=prj_main')).json()).skills.some((skill) => skill.name === savedPack.skill.name));
	const post = (path, body) => fetch(`${origin}/ai-team/api${path}`, {
		method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
	});
	assert.equal((await post('/projects/prj_main/commands', {
		type: 'member.skill', payload: { memberId: 'mem_local', name: workspaceSkill.name },
	})).status, 200);
	const draft = await (await fetch(`${origin}/ai-team/api/projects/prj_main/members/mem_local/talent-draft`)).json();
	assert.deepEqual(draft.draft.skills, [
		{ name: 'delivery-checklist', found: true }, { name: workspaceSkill.name, found: true, host: true },
	]);
	const savedResponse = await post('/talents', { id: 'pack-user', name: '技能包成员', role: '执行', skills: [workspaceSkill.name] });
	assert.equal(savedResponse.status, 200, await savedResponse.clone().text());
	const saved = await savedResponse.json();
	assert.deepEqual(saved.talent.skills, [workspaceSkill.name]);
	const removedResponse = await post('/projects/prj_main/commands', {
		type: 'member.skill.remove', payload: { memberId: 'mem_local', name: workspaceSkill.name },
	});
	assert.equal(removedResponse.status, 200, await removedResponse.clone().text());
	assert.equal((await removedResponse.json()).removed, true);
	const afterRemove = await (await fetch(`${origin}/ai-team/api/bootstrap`)).json();
	assert.deepEqual(afterRemove.agents.find((agent) => agent.id === 'mem_local').skills, ['delivery-checklist'], '移除后的成员投影经真实 HTTP 回读生效，且保留其他技能');
	const missingAgain = await post('/projects/prj_main/commands', {
		type: 'member.skill.remove', payload: { memberId: 'mem_local', name: workspaceSkill.name },
	});
	assert.equal(missingAgain.status, 200);
	assert.equal((await missingAgain.json()).removed, false, '重复移除幂等且不新增业务状态');
});
