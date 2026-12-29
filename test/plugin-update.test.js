import test from 'node:test';
import assert from 'node:assert/strict';
import { createPluginUpdate, createProfileUpdater } from '../lib/host/plugin-update.js';

const npm = 'https://registry.npmjs.org/@suifei%2fdsh-ai-team/latest';
const tag = 'https://github.com/suifei/dsh-ai-team/releases/tag/v0.6.10';
const manifest = (version = '0.6.10') => Response.json({name:'@suifei/dsh-ai-team', version});

test('原生升级的热重载、回滚、读回不符和不支持场景均不误报成功', async () => {
	const updates=createPluginUpdate({current:'0.6.9',fetch:async()=>manifest()});
	const peer={principal:{kind:'owner'},signal:new AbortController().signal};
	const request={confirm:true,version:'0.6.10'};
	const state={name:'@suifei/dsh-ai-team',version:'0.6.9',installed:true,availability:'profile',update:'registry'};
	const held=[];
	let pm;
	const target=createProfileUpdater({updates,profile:'desktop',manager:()=>pm,busy:()=>false,
		pause:v=>held.push(v),log:()=>{}});
	assert.equal((await target.status(true)).command,'dsh plugin --profile desktop add "@suifei/dsh-ai-team@0.6.10"');
	await assert.rejects(target.install(request,peer),{status:409});
	pm={listBundles:async()=>[state],updateBundle:async()=>{throw new Error('private diagnostic');}};
	state.update='git';
	assert.equal((await target.status(true)).canInstall,false);
	state.update='registry';
	await assert.rejects(target.install(request,peer),e=>e.status===502 && !e.message.includes('private'));
	pm.updateBundle=async()=>({step:'install',to:request.version,result:{application:'failed'},restore:{application:'applied'}});
	await assert.rejects(target.install(request,peer),/恢复原版本/);
	const list = pm.listBundles;
	let reads = 0;
	pm.listBundles=async()=> ++reads===1 ? [state] : [{...state,version:request.version}];
	await assert.rejects(target.install(request,peer),/查看安装结果/);
	pm.listBundles=list;
	pm.updateBundle=async()=>({step:'install',to:request.version,result:{application:'applied'}});
	await assert.rejects(target.install(request,peer),/核实安装版本/);
	pm.updateBundle=async(name,to)=>{state.version=to;return {step:'install',to,result:{application:'applied'}};};
	assert.deepEqual(await target.install(request,peer),{version:request.version,restartRequired:false});
	assert.deepEqual(held,[true,false,true,false,true,false,true,false,true,false]);
});

test('禁用、加载报错、来源改变或回读失败的包不能用于更新、提示重启或确认回滚', async () => {
	const original = {name:'@suifei/dsh-ai-team', version:'0.6.9', installed:true, enabled:true, availability:'profile', update:'registry'};
	const request = {confirm:true, version:'0.6.10'};
	const peer = {principal:{kind:'owner'}, signal:new AbortController().signal};
	const updates = createPluginUpdate({current:original.version, fetch:async()=>manifest()});
	for (const invalid of [{enabled:false}, {error:{code:'incompatible-version'}}, {update:'git'}, {update:undefined}, null]) {
		let row = original, rollback = false, calls = 0;
		const pm = {
			async listBundles() {
				if (!row) throw new Error('private diagnostic');
				return [row];
			},
			async updateBundle(name, to) {
				calls++;
				row = invalid && {...original, version:rollback ? original.version : to, ...invalid};
				return rollback
					? {step:'install', to, result:{application:'failed'}, restore:{application:'applied'}}
					: {step:'install', to, result:{application:'restart-required'}};
			},
		};
		const target = createProfileUpdater({updates, profile:'desktop', manager:()=>pm, busy:()=>false, pause:()=>{}, log:()=>{}});
		await assert.rejects(target.install(request, peer), /未能核实安装版本/);
		const state = await target.status(true);
		assert.equal(state.restartRequired, undefined);
		assert.equal(state.canInstall, false);
		row = original;
		rollback = true;
		await assert.rejects(target.install(request, peer), /查看安装结果/);
		await assert.rejects(target.install(request, peer), {status:409});
		assert.equal(calls, 2);
	}
});

test('更新检查只问 npm 正式源，合并请求，自动缓存六小时，手动刷新限频', async () => {
	let time = 0;
	const requests = [];
	const updates = createPluginUpdate({
		current:'0.6.9', now:() => time, fetch:async (url, init) => {
			requests.push({url, init});
			return manifest();
		},
	});
	const [first, second] = await Promise.all([updates.check(), updates.check({force:true})]);
	assert.deepEqual(first, {current:'0.6.9', latest:'0.6.10', available:true, checkedAt:0});
	assert.equal(first, second);
	assert.equal(requests.length, 1);
	assert.equal(requests[0].url, npm);
	assert.equal(requests[0].init.credentials, 'omit');
	assert.equal(requests[0].init.redirect, 'error');
	assert.ok(requests[0].init.signal instanceof AbortSignal);
	time = 29_999;
	assert.equal(await updates.check({force:true}), first);
	time++;
	const refreshed = await updates.check({force:true});
	assert.equal(refreshed.checkedAt, time);
	time += 6 * 3600_000 - 1;
	assert.equal(await updates.check(), refreshed);
	time++;
	assert.equal((await updates.check()).checkedAt, time);
	assert.equal(requests.length, 3);
});

test('不建议降级或重复安装，拒绝错误包名、撤回版本、预发布和非法版本号', async () => {
	for (const current of ['0.6.10','0.6.100','0.7.0','1.0.0']) {
		const updates = createPluginUpdate({current, fetch:async () => manifest()});
		assert.equal((await updates.check()).available, false);
	}
	for (const invalid of ['0.7.0','0.6.10-rc.1','v0.6.10','0.6.010','0.6.10/extra','1.0','1.0.9007199254740992',null]) {
		const updates = createPluginUpdate({current:'0.6.9', fetch:async () => manifest(invalid)});
		await assert.rejects(updates.check(), {status:503});
		await assert.rejects(updates.notes(invalid), {status:400});
	}
	const other = createPluginUpdate({current:'0.6.9', fetch:async () => Response.json({name:'another',version:'1.0.0'})});
	await assert.rejects(other.check(), {status:503});
});

test('网络错误不泄露原始内容，失败也会限频，恢复后重新检查', async () => {
	let time = 0, calls = 0;
	const updates = createPluginUpdate({current:'0.6.9', now:() => time, fetch:async () => {
		if (++calls === 1) throw new Error('private address');
		return manifest();
	}});
	for (const force of [false,true]) await assert.rejects(updates.check({force}), error =>
		error.status === 503 && !error.message.includes('private') && !error.cause);
	assert.equal(calls, 1);
	time = 30_000;
	assert.equal((await updates.check()).available, true);
	assert.equal(calls, 2);
});

test('更新检查拒绝 HTTP 错误、非 JSON 以及声明或流式超限正文', async () => {
	for (const response of [
		new Response('bad', {status:503}), new Response('not json'),
		new Response('{}', {headers:{'content-length':'300000'}}),
		new Response(' '.repeat(300000) + await manifest().text()),
	]) {
		const updates = createPluginUpdate({current:'0.6.9', fetch:async () => response});
		await assert.rejects(updates.check(), {status:503});
	}
});

test('npm 和 GitHub 请求都有限时，超时只返回安全错误或链接', async t => {
	const deadlines = [];
	t.mock.method(AbortSignal, 'timeout', ms => {
		deadlines.push(ms);
		return AbortSignal.abort(new Error('private timeout detail'));
	});
	let time = 0;
	const updates = createPluginUpdate({current:'0.6.9', now:() => time, fetch:async (url,{signal}) => {
		if (!time || url !== npm) signal.throwIfAborted();
		return manifest();
	}});
	await assert.rejects(updates.check(), error => error.status === 503 && !error.message.includes('private'));
	time = 30_000;
	await updates.check();
	assert.deepEqual(await updates.notes('0.6.10'), {version:'0.6.10',notes:'',url:tag});
	assert.deepEqual(deadlines,[8000,8000,8000]);
});

test('查到新版本后，仍在路上的旧说明不能覆盖新结果', async () => {
	const old = Promise.withResolvers();
	let time = 0;
	const updates = createPluginUpdate({current:'0.6.9', now:() => time, fetch:async url => {
		if (url === npm) return manifest(time === 0 ? '0.6.10' : '0.6.11');
		if (url.endsWith('v0.6.10')) return old.promise;
		return Response.json({tag_name:'v0.6.11',body:'新版本'});
	}});
	await updates.check();
	const first = updates.notes('0.6.10');
	time = 30_000;
	await updates.check({force:true});
	assert.equal((await updates.notes('0.6.11')).notes, '新版本');
	old.resolve(Response.json({tag_name:'v0.6.10',body:'旧版本'}));
	await assert.rejects(first, {status:400});
	assert.equal((await updates.notes('0.6.11')).notes, '新版本');
});

test('更新说明仅取最近查到的版本，按需请求并缓存，切换版本后拒绝旧版本', async () => {
	let time = 0;
	const urls = [];
	const updates = createPluginUpdate({current:'0.6.9', now:() => time, fetch:async url => {
		urls.push(url);
		if (url === npm) return manifest(time === 0 ? '0.6.10' : '0.6.11');
		return Response.json({tag_name:'v0.6.10',body:'\n## 新功能\n\n修复错误。\n'});
	}});
	await assert.rejects(updates.notes('0.6.10'), {status:400});
	await updates.check();
	await assert.rejects(updates.notes('../../other'), {status:400});
	assert.deepEqual(urls,[npm]);
	const [a,b] = await Promise.all([updates.notes('0.6.10'),updates.notes('0.6.10')]);
	assert.deepEqual(a,{version:'0.6.10', notes:'## 新功能\n\n修复错误。', url:tag});
	assert.equal(a,b);
	assert.deepEqual(urls,[npm,'https://api.github.com/repos/suifei/dsh-ai-team/releases/tags/v0.6.10']);
	time = 30_000;
	await updates.check({force:true});
	await assert.rejects(updates.notes('0.6.10'), {status:400});
});

test('GitHub 无法读取或返回不匹配的版本时，保留官方发布链接，不采信响应里的链接', async () => {
	for (const reply of [
		() => { throw new Error('private'); },
		() => new Response('',{status:403}),
		() => Response.json({tag_name:'v0.6.8',body:'旧版本',html_url:'https://invalid.example'}),
		() => Response.json({tag_name:'v0.6.10',draft:true,body:'草稿'}),
		() => Response.json({tag_name:'v0.6.10',body:'x'.repeat(300000)}),
	]) {
		const updates = createPluginUpdate({current:'0.6.9', fetch:async url => url === npm ? manifest() : reply()});
		await updates.check();
		assert.deepEqual(await updates.notes('0.6.10'),{version:'0.6.10',notes:'',url:tag});
	}
});
