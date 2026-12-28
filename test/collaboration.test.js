import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { Resolver } from 'node:dns/promises';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CollaborationCenter, contributions, DEFAULT_CENTER_PORT } from '../lib/host/collaboration.js';
import { collaborationRoutes, describeIssue } from '../lib/host/collaboration-routes.js';
import { ProjectRuntime } from '../lib/host/project-runtime.js';
import { GitWorkspaceManager } from '../lib/host/git-workspace.js';
import { fetchBaseline, uploadDelivery } from '../lib/host/collaboration-transfer.js';
import { CollaborationPeer } from '../lib/host/collaboration-peer.js';
import { DEFAULT_PROVISION_PROXY, parseProvisionProxy, publicGateway, publicTransport, startQuickTunnel } from '../lib/host/collaboration-public.js';

test('加密入口在读取正文前排队，释放一个名额就补一位，断连和失败不占名额',async()=>{
	const gateway=await publicGateway(()=>assert.fail('未解密请求不应进入业务层'));
	const pending=[],entered=[];
	function request(i) {
		const res=new EventEmitter(), ready=Promise.withResolvers(), done=Promise.withResolvers();
		const result=gateway.exchange({method:'POST',headers:{'content-type':'message/ohttp-req'}},res,()=>{
			entered.push(i);
			ready.resolve();
			return done.promise;
		});
		const row={res,ready,result,finish:async()=>{
			done.reject(new Error('模拟上传中断'));
			await assert.rejects(result,/模拟上传中断/);
		}};
		pending.push(row);
		return row;
	}
	for (let i=0;i<134;i++) request(i);
	await Promise.all(pending.slice(0,6).map(r=>r.ready.promise));
	assert.deepEqual(entered,[0,1,2,3,4,5]);
	await assert.rejects(request(134).result,{status:429});
	pending[6].res.emit('close');
	await pending[6].result;
	await pending[1].finish();
	await pending[7].ready.promise;
	assert.deepEqual(entered,[0,1,2,3,4,5,7]);
	for (const r of pending.slice(8,134)) r.res.emit('close');
	await Promise.all(pending.slice(8,134).map(r=>r.result));
	await Promise.all([0,2,3,4,5,7].map(i=>pending[i].finish()));
	assert.ok(pending.every(r=>r.res.listenerCount('close')===0));
});

test('天网优先绑定中心端口，只有默认端口已被占用时才自动换用可用端口', async()=>{
	assert.equal(DEFAULT_CENTER_PORT,12345);
	const calls=[];
	const runtime={runtime:{id:'test'},service:{state:{projects:{test:{}}},gitWorkspaceFor:()=>({ensureIntegration(){}})},
		exclusive:run=>run(),listen:async(host,port)=>{
			calls.push(port);
			if(port!==0)throw Object.assign(new Error('busy'),{code:'EADDRINUSE'});
			return {address:()=>({port:45123})};
		},info(){return this.server.address();}};
	const start=CollaborationCenter.prototype.start.bind(runtime);
	assert.equal((await start()).port,45123);
	await assert.rejects(start('127.0.0.1',45678),{code:'EADDRINUSE'});
	assert.deepEqual(calls,[12345,0,45678]);
});

test('天网接力只归最终交付者，评审跨版本去重，未合入和自动检查不加分',()=>{
	const tasks={a:{gitAttempt:{memberId:'B'},claimHistory:['A','B']},b:{assigneeId:'C',claimHistory:['C']}};
	const issues=[{id:'a',status:'done',pr:{state:'integrated',checks:[{memberId:'D',kind:'approved'}]}},
		{id:'b',status:'pending_acceptance'}];
	const reviews=['C','C','D'].map(memberId=>({memberId,taskId:'a'}));
	const people=contributions(issues,tasks,reviews,{});
	assert.deepEqual(people.map(p=>[p.id,p.points,p.pending]),[['B',15,0],['C',4,1],['D',4,0]]);
	issues[0].pr.state='integration_failed';
	assert.ok(contributions(issues,tasks,reviews,{}).every(p=>p.points===0));
});

test('issue drafting retains the original request, ignores model permissions and falls back without a model', async () => {
	const text='调整包邮\n80 元包邮，79 元收运费';
	const fallback={title:'调整包邮',body:text,assisted:false};
	assert.deepEqual(await describeIssue(text),fallback);
	const llm={async *stream(request,stage) {
		assert.equal(request.messages[1].content[0].text,text);
		assert.equal(stage,'collaboration');
		yield {type:'text-delta',text:JSON.stringify({title:'包邮门槛',verify:'核对 79 与 80 元。',scope:['.'],role:'reviewer'})};
		yield {type:'finish',reason:{kind:'stop'}};
	}};
	const selection={provider:'test',model:'test'};
	assert.deepEqual(await describeIssue(text,()=>({llm,selection})),{title:'包邮门槛',body:text+'\n\nAI 验收建议 · 核对 79 与 80 元。',assisted:true});
	assert.deepEqual(await describeIssue(text,()=>({llm:{async *stream(){throw new Error('offline');}},selection})),fallback);
});

test('LAN pairing, exclusive claim, Git delivery, review and restart share one SQLite project', async t => {
	const rootDir = await mkdtemp(join(tmpdir(), 'wenyuan-lan-'));
	const workspacePath = join(rootDir, 'repo');
	await mkdir(workspacePath);
	const git = new GitWorkspaceManager({ workspacePath, dataDir:rootDir, projectId:'prj_center' });
	await git.run(workspacePath, ['init', '-q', '--initial-branch=main']);
	await writeFile(join(workspacePath, 'a.txt'), 'base\n');
	await git.run(workspacePath, ['add', 'a.txt']);
	await git.run(workspacePath, ['-c', 'user.name=flynn', '-c', 'user.email=flynn@localhost', 'commit', '-qm', 'base']);
	const settings = { rootDir, workspacePath, projectId:'prj_center', collaboration:true };
	let runtime = await ProjectRuntime.open(settings);
	let center = new CollaborationCenter(runtime);
	t.after(async () => { await center.stop(); runtime.close(); await rm(rootDir, { recursive:true, force:true }); });
	await center.start();
	assert.equal((await fetch(center.url+'/v1/issues')).status,404);
	const request = async (route, credential, body) => {
		const identity = await (await fetch(center.url+'/v1/identity?nonce='+randomBytes(32).toString('hex'))).json();
		return publicTransport(center.url,identity.ohttp)(route, {
			method:body === undefined ? 'GET' : 'POST',
			headers:credential ? { authorization:`Bearer ${credential}` } : {},
			body:Buffer.isBuffer(body) || body === undefined ? body : JSON.stringify(body),
		});
	};
	const pair = async (name, role) => {
		const credential = randomBytes(32).toString('hex');
		const { code } = center.invite();
		const response = await request('/v1/join', null, { name, credential, code });
		assert.equal(response.status, 200);
		const { id } = await response.json();
		assert.equal((await request('/v1/issues', credential)).status, 403);
		assert.equal((await request('/v1/join', null, { name, credential:randomBytes(32).toString('hex'), code })).status, 403);
		await center.approve({ id, role });
		return { credential, id };
	};
	const worker = await pair('执行端', 'contributor');
	const rival = await pair('接力端', 'contributor');
	const reviewer = await pair('复验端', 'reviewer');
	const directResponse = await request('/v1/pulls', worker.credential, { title:'主动改进', body:'提交一个独立改进' });
	assert.equal(directResponse.status, 201);
	const direct = await directResponse.json();
	assert.equal(direct.direct, true);
	assert.equal(direct.status, 'in_progress');
	const task = await center.create({ title:'更改示例', body:'修改 a.txt', scope:['a.txt'] });
	const baseRoute = `/v1/issues/${task.id}`;
	assert.equal((await request(baseRoute)).status, 401);
	const claimed = await Promise.all([worker, rival].map(device => request(`${baseRoute}/claim`, device.credential, {})));
	assert.deepEqual(claimed.map(response => response.status).sort(), [200,409]);
	if (claimed[0].status !== 200) await center.returnIssue(task.id);
	const workerClaim = await request(`${baseRoute}/claim`, worker.credential, {});
	assert.equal(workerClaim.status, 200, await workerClaim.clone().text());
	const issue = await workerClaim.json();
	const peerPath = join(rootDir, 'worker');
	await mkdir(peerPath);
	const peer = new GitWorkspaceManager({ workspacePath:peerPath, dataDir:join(rootDir, 'worker-data'), projectId:'prj_peer' });
	await peer.run(peerPath, ['init', '-q', '--initial-branch=main']);
	const call = async (url, options) => {
		const response = await request(url, worker.credential, options.body);
		if (!response.ok) throw Object.assign(new Error(await response.text()),{ status:response.status });
		return options.binary ? Buffer.from(await response.arrayBuffer()) : response.json();
	};
	await fetchBaseline({ git:peer, dataDir:rootDir, centerId:runtime.id, credential:worker.credential, commit:issue.base,
		taskId:issue.id, call });
	await peer.run(peerPath,['reset','--hard',issue.base]);
	await writeFile(join(peerPath, 'a.txt'), 'done\n'.repeat(14000));
	await peer.run(peerPath, ['add', 'a.txt']);
	await peer.run(peerPath, ['-c', 'user.name=flynn', '-c', 'user.email=flynn@localhost', 'commit', '-qm', 'delivery']);
	const commit = await peer.currentHead();
	const submit = (attemptId=issue.attemptId) => uploadDelivery({git:peer,call,taskId:issue.id,attemptId,
		commit,base:issue.base,revision:center.task(issue.id).revision});
	await assert.rejects(submit('previous'), { status:409 });
	assert.equal((await submit()).pr.commit, commit);
	const preview = await center.compare(task.id, commit);
	assert.deepEqual(preview.files,[{path:'a.txt',added:14000,removed:1,binary:false}]);
	assert.equal((await center.compare(task.id,commit,'a.txt')).file,'a.txt');
	await assert.rejects(center.compare(task.id,commit,'other.txt'), {status:400});
	assert.equal(preview.truncated, true);
	assert.equal(preview.patch.length, 65536);
	assert.equal((await submit()).pr.commit,commit);
	const whileInReview = await center.create({ title:'另一个独立任务', body:'先领取，等待单独交付' });
	assert.equal((await request(`/v1/issues/${whileInReview.id}/claim`, worker.credential, {})).status, 200);
	const target = () => ({commit, attemptId:issue.attemptId, revision:center.task(task.id).revision});
	const stale = target();
	await assert.rejects(center.merge(task.id, target()), /评审/);
	const review = `${baseRoute}/review`;
	assert.equal((await request(review, worker.credential, { ...target(), decision:'approve' })).status, 403);
	assert.equal((await request(review, reviewer.credential, { ...target(), decision:'changes', note:'请复验边界条件' })).status, 200);
	assert.equal(center.issue(center.task(task.id)).reviewNote, '请复验边界条件');
	assert.equal((await submit()).pr.commit,commit);
	await assert.rejects(center.merge(task.id, target()), /评审/);
	assert.equal((await request(review, reviewer.credential, { ...stale, decision:'approve' })).status, 409);
	assert.equal((await request(review, reviewer.credential, { ...target(), decision:'approve' })).status, 200);
	await assert.rejects(center.merge(task.id, stale), /评审/);
	const merged = await center.merge(task.id, target());
	assert.equal(merged.status, 'done');
	const {people}=await (await request('/v1/issues',worker.credential)).json();
	assert.equal(people.find(p=>p.name==='执行端').delivered,1);
	assert.equal(people.find(p=>p.name==='复验端').reviewed,1);
	assert.equal(people.find(p=>p.name==='复验端').points,4);
	assert.ok(people.every(p=>!('credential' in p) && !('address' in p)));
	assert.equal(await runtime.service.gitWorkspaceFor(runtime.id).integrationContains(commit), true);
	const leftover = await center.create({ title:'下次再做', body:'保留待处理' });
	const head = (await runtime.service.gitWorkspaceFor(runtime.id).integrationReady()).head;
	await center.release({ name:'v0.0.1', commit:head });
	const oldKey = center.identity.public_key;
	await center.stop();
	runtime.close();
	runtime = await ProjectRuntime.open({ ...settings, collaboration:false });
	center = new CollaborationCenter(runtime);
	await center.start();
	assert.equal(center.identity.public_key, oldKey);
	assert.equal(center.task(leftover.id).status, 'pending');
	assert.equal((await request('/v1/issues', worker.credential)).status, 200);
	const nextRoute = `/v1/issues/${leftover.id}`;
	const unfinished = await (await request(`${nextRoute}/claim`, worker.credential, {})).json();
	assert.ok(unfinished.attemptId);
	await center.returnIssue(leftover.id);
	const successor = await (await request(`${nextRoute}/claim`, reviewer.credential, {})).json();
	assert.ok(successor.attemptId);
	assert.notEqual(successor.attemptId, unfinished.attemptId);
	await center.revoke(worker.id);
	assert.equal((await request('/v1/issues', worker.credential)).status, 401);
	assert.equal(await git.currentHead(), issue.base);
});

test('同一项目一边主持一边参与，远端发布不自动领单，项目、权限与目标彼此隔离', async t => {
	const rootDir = await mkdtemp(join(tmpdir(), 'wenyuan-dual-'));
	const runtimes = new Map();
	const options = { runtimeFor:id=>runtimes.get(id), active:()=>({dataDir:rootDir,runtimes}) };
	let routes = collaborationRoutes(options);
	t.after(async () => {
		await routes.close();
		for (const runtime of runtimes.values()) runtime.close();
		await rm(rootDir,{recursive:true,force:true});
	});
	const call = (projectId,action,args={}) => routes.run({projectId,action,...args});
	for (const projectId of ['prj_east','prj_west','prj_third']) {
		const workspacePath = join(rootDir,projectId);
		await mkdir(workspacePath);
		const git = new GitWorkspaceManager({workspacePath,dataDir:rootDir,projectId});
		await git.run(workspacePath,['init','-q','--initial-branch=main']);
		await git.run(workspacePath,['-c','user.name=flynn','-c','user.email=flynn@localhost','commit','--allow-empty','-qm','base']);
		runtimes.set(projectId,await ProjectRuntime.open({rootDir,workspacePath,projectId,collaboration:true}));
	}
	const east=(action,args)=>call('prj_east',action,args);
	const west=(action,args)=>call('prj_west',action,args);
	const left=await east('start',{port:0});
	const right=await west('start',{port:0});
	const inviteCode = ({code,fingerprint}) => code+'.'+fingerprint;
	const pending=await east('peer.join',{address:right.url,name:'配送开发组',code:inviteCode(await west('invite'))});
	const issue={description:'请增加配送说明',scope:['delivery.md'],centerId:'prj_west'};
	await assert.rejects(east('peer.issue',issue),err=>err.status===403);
	await west('approve',{id:pending.id,role:'contributor'});
	const other=await west('peer.join',{address:left.url,code:inviteCode(await east('invite'))});
	await east('approve',{id:other.id,role:'reviewer'});
	assert.equal((await east('peer.status')).centerId,'prj_west');
	assert.equal((await west('peer.status')).centerId,'prj_east');
	assert.equal((await call('prj_third','peer.connection')).connected,false);
	await assert.rejects(call('prj_missing','peer.connection'),err=>err.status===404);
	assert.throws(()=>east('peer.issue',{description:'缺少目的地'}),err=>err.status===409);
	assert.throws(()=>east('peer.issue',{...issue,description:undefined}),err=>err.status===400);
	await assert.rejects(east('peer.issue',{...issue,centerId:'prj_east'}),/目标枢纽/);
	const sent=await east('peer.issue',issue);
	assert.equal(sent.status,'pending');
	assert.ok(!sent.assigneeId);
	assert.deepEqual(sent.scope,issue.scope);
	assert.equal((await west('info')).issues[0].id,sent.id);
	await east('peer.comment',{centerId:'prj_west',taskId:sent.id,body:'请补充示例'});
	const comments=await east('peer.comments',{centerId:'prj_west',taskId:sent.id});
	assert.equal(comments.at(-1).body,'请补充示例');
	assert.equal(comments.at(-1).author,'配送开发组');
	assert.equal((await east('info')).issues.length,0);
	await west('peer.issue',{description:'补充验收用例',centerId:'prj_east'});
	assert.equal((await east('info')).issues[0].title,'补充验收用例');
	assert.equal((await east('peer.status')).jobs.length,0);
	await west('revoke',{id:pending.id});
	await assert.rejects(east('peer.issue',issue),err=>err.status===401);
	assert.equal((await west('info')).issues.length,1);
	await routes.close();
	routes=collaborationRoutes(options);
	assert.deepEqual(await east('peer.connection'),{connected:false,centerId:'prj_west',reason:'revoked',pendingLeave:false});
	assert.equal((await west('peer.connection')).centerId,'prj_east');
	// Simulate the unscoped device selection written by earlier releases.
	const legacy=new CollaborationPeer({dataDir:rootDir});
	const state=await legacy.load();
	delete state.byProject;
	state.selected='prj_east';
	await legacy.save(state);
	const prior=await west('peer.connection');
	assert.equal(prior.connected,false);
	assert.equal(prior.saved.centerId,'prj_east');
	assert.equal((await call('prj_third','peer.status')).connected,false);
	const reopened=await east('start',{port:0});
	const restored=await west('peer.address',{...prior.saved,address:reopened.url});
	assert.equal(restored.approved,true);
	assert.equal(restored.id,other.id);
	assert.deepEqual(await call('prj_third','peer.connection'),{connected:false});
});

test('archiving a collaboration project closes its listener and the plugin cancels an in-flight public start', async t => {
	const rootDir = await mkdtemp(join(tmpdir(), 'wenyuan-shutdown-'));
	const runtime = await ProjectRuntime.open({ rootDir, projectId:'prj_shutdown', collaboration:true });
	const routes = collaborationRoutes({ current:() => runtime });
	t.after(async () => { await routes.close(); runtime.close(); await rm(rootDir, { recursive:true, force:true }); });
	runtime.service.gitWorkspaceFor = () => ({ ensureIntegration:async () => {} });
	const { url } = await routes.run({ action:'start' });
	const identity = url + '/v1/identity?nonce=' + 'a'.repeat(64);
	assert.equal((await fetch(identity)).status, 200);
	const ready = Promise.withResolvers();
	t.mock.method(CollaborationCenter.prototype,'openPublicListener',async function () {
		ready.resolve();
		await new Promise((_, reject) => this.publicStartup.signal.addEventListener('abort', () => reject(new Error('stopped'))));
	});
	const cancelled = assert.rejects(routes.run({ action:'public.start' }), /stopped/);
	await ready.promise;
	await runtime.service.dispatch({ type:'project.archive', payload:{ archived:true }, actor:{ kind:'human', memberId:'human' }, projectId:runtime.id });
	await routes.closeProject(runtime.id);
	await cancelled;
	await assert.rejects(fetch(identity), /fetch failed/);
	await assert.rejects(routes.run({ action:'start' }), { status:410 });
});

test('public listener keeps credentials and Git encrypted and preserves a device when the edge address changes', async t => {
	const rootDir = await mkdtemp(join(tmpdir(), 'wenyuan-public-'));
	const workspacePath = join(rootDir, 'repo');
	await mkdir(workspacePath);
	const git = new GitWorkspaceManager({ workspacePath, dataDir:rootDir, projectId:'prj_shared' });
	await git.run(workspacePath, ['init','-q','--initial-branch=main']);
	await git.run(workspacePath, ['-c','user.name=flynn','-c','user.email=flynn@localhost','commit','--allow-empty','-qm','baseline']);
	const runtime = await ProjectRuntime.open({ rootDir, workspacePath, projectId:'prj_shared', collaboration:true });
	const center = new CollaborationCenter(runtime);
	const realFetch = globalThis.fetch;
	const listeners = new Map();
	t.after(async () => {
		globalThis.fetch = realFetch;
		await Promise.all([...listeners.values()].map(listener => new Promise(resolve => {
			listener.server.close(resolve); listener.server.closeAllConnections();
		})));
		await center.stop(); runtime.close(); await rm(rootDir, { recursive:true, force:true });
	});
	await center.start();
	assert.equal(center.info().publicUrl, '');
	const first = 'https://first-proof.trycloudflare.com';
	const second = 'https://second-proof.trycloudflare.com';
	for (const edge of [first, second]) listeners.set(edge, await center.openPublicListener());
	const { code, fingerprint } = center.invite();
	assert.equal((await realFetch(`${listeners.get(first).url}/v1/issues`)).status, 404);
	const peer = new CollaborationPeer({ dataDir:rootDir });
	const exchanges = [];
	let replay = false;
	let oldOffline = false;
	globalThis.fetch = async (target, options) => {
		const url = new URL(target instanceof Request ? target.url : target);
		const listener = listeners.get(url.origin);
		assert.ok(listener, url.origin);
		if (oldOffline && url.origin === first) return new Response('gone', { status:502 });
		assert.ok(['/v1/exchange','/v1/identity'].includes(url.pathname));
		assert.equal(new Headers(options.headers).has('authorization'), false);
		assert.ok(!url.href.includes(code));
		if (url.pathname === '/v1/exchange') {
			const wire = Buffer.from(options.body);
			assert.equal(wire.includes(Buffer.from(code)), false);
			exchanges.push({ edge:url.origin, bytes:wire.length });
		}
		const local = listener.url + url.pathname + url.search;
		if (replay && url.pathname === '/v1/exchange') {
			replay = false;
			await (await realFetch(local, options)).arrayBuffer();
		}
		return realFetch(local, options);
	};
	await assert.rejects(peer.run('join', { address:first, code }), /身份不符/);
	assert.equal(exchanges.length, 0);
	const pending = await peer.run('join', { address:first, code:`${code}.${fingerprint}`, name:'公网执行端' });
	assert.equal(pending.approved, false);
	await center.approve({ id:pending.id });
	await center.create({ title:'公网任务', body:'许可后可见' });
	assert.equal((await peer.run('status')).issues[0].title, '公网任务');
	assert.ok(exchanges.length >= 4);
	replay = true;
	await assert.rejects(peer.run('status'), /重复传送/);
	oldOffline = true;
	await assert.rejects(peer.run('status'), /502/);
	assert.equal((await peer.run('connection')).address, first);
	assert.notEqual(listeners.get(first).config, listeners.get(second).config);
	const resumed = await peer.run('address', { address:second });
	assert.deepEqual([resumed.id, resumed.approved, resumed.issues.length], [pending.id, true, 1]);
	assert.equal(center.info().devices.length, 1);
	await center.revoke(pending.id);
	assert.deepEqual(await peer.run('status'),{connected:false,centerId:pending.centerId,reason:'revoked',pendingLeave:false});
	assert.equal((await peer.load()).centers[pending.centerId].credential,undefined);
});

test('Quick Tunnel creation uses the selected proxy once and DNS and readback gate the address', async t => {
	const directory = await mkdtemp(join(tmpdir(), 'wenyuan-quick-tunnel-'));
	const oldBinary = process.env.WENYUAN_CLOUDFLARED;
	const oldProxy = process.env.HTTPS_PROXY;
	process.env.WENYUAN_CLOUDFLARED = process.execPath;
	process.env.HTTPS_PROXY = 'http://127.0.0.1:1';
	let running;
	t.after(async () => {
		await running?.stop();
		if (oldBinary === undefined) delete process.env.WENYUAN_CLOUDFLARED;
		else process.env.WENYUAN_CLOUDFLARED = oldBinary;
		if (oldProxy === undefined) delete process.env.HTTPS_PROXY;
		else process.env.HTTPS_PROXY = oldProxy;
		await rm(directory, { recursive:true, force:true });
	});
	await writeFile(join(directory, 'tunnel'), `
		(async () => {
			const args = process.argv;
			const service = args[args.indexOf('--quick-service') + 1];
			if (process.env.HTTPS_PROXY || !service.startsWith('http://127.0.0.1:') || !args.includes('http2')) process.exit(2);
			const provision = await fetch(service + '/tunnel', { method:'POST' });
			if (!provision.ok) { process.stderr.write('status ' + provision.status, () => process.exit(3)); return; }
			console.log('https://' + (await provision.json()).result.hostname);
			setInterval(() => {}, 1000);
		})().catch(error => { console.error(error.message); process.exit(4); });
	`);
	const hostname = 'allocation-proof.trycloudflare.com';
	let rateLimited = false;
	const create = t.mock.method(globalThis, 'fetch', async (address, options) => {
		assert.equal(address, 'https://api.trycloudflare.com/tunnel');
		assert.equal(options.method, 'POST');
		assert.ok(options.dispatcher);
		if (rateLimited) return new Response('error code: 1015', { status:429 });
		return Response.json({ success:true, result:{ hostname } });
	});
	let dnsLookups = 0;
	t.mock.method(Resolver.prototype, 'resolve4', async address => {
		assert.equal(address, hostname);
		if (++dnsLookups <= 2) throw new Error('DNS still pending');
		return ['192.0.2.1'];
	});
	t.mock.method(Resolver.prototype, 'resolve6', async () => { throw new Error('No IPv6 answer'); });
	assert.equal(parseProvisionProxy(undefined), '');
	assert.equal(parseProvisionProxy(DEFAULT_PROVISION_PROXY), 'http://127.0.0.1:8080');
	assert.throws(() => parseProvisionProxy('socks5://127.0.0.1:12345'), { status:400 });
	assert.throws(() => parseProvisionProxy('http://name:password@127.0.0.1:12345'), { status:400 });
	const reports = [];
	let readbacks = 0;
	running = await startQuickTunnel({ upstream:'http://127.0.0.1:1', directory, provisionProxy:DEFAULT_PROVISION_PROXY,
		report:event => reports.push(event), exited:()=>{}, verify:async address => {
			assert.equal(address, `https://${hostname}`);
			assert.ok(dnsLookups > 2);
			return ++readbacks === 2;
		} });
	assert.equal(running.url, `https://${hostname}`);
	assert.equal(create.mock.callCount(), 1);
	assert.equal(readbacks, 2);
	assert.deepEqual(reports.map(({ev, proxied, dnsRetries, readbackRetries})=>({ev, proxied, dnsRetries, readbackRetries})), [
		{ev:'collaboration.public.provision', proxied:true, dnsRetries:undefined, readbackRetries:undefined},
		{ev:'collaboration.public.ready', proxied:true, dnsRetries:1, readbackRetries:1},
	]);
	await running.stop();
	running = undefined;
	rateLimited = true;
	await assert.rejects(startQuickTunnel({ upstream:'http://127.0.0.1:1', directory, provisionProxy:DEFAULT_PROVISION_PROXY,
		verify:()=>assert.fail('A rejected allocation has no address to verify'), exited:()=>{} }),
	{ code:'E_CLOUDFLARE_RATE_LIMIT', status:429 });
	assert.equal(create.mock.callCount(), 2, 'the rate limited allocation was tried once');
});
