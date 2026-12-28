import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { cloudflaredAsset, CLOUDFLARED_VERSION as version, installCloudflared, resolveCloudflared } from '../lib/host/cloudflared.js';
import { collaborationRoutes } from '../lib/host/collaboration-routes.js';
import { ProjectRuntime } from '../lib/host/project-runtime.js';

const binary = Buffer.from('controlled cloudflared test fixture');
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
async function fixture(t, archive=false) {
	const rootDir = await mkdtemp(join(tmpdir(),'wenyuan-tool-'));
	t.after(()=>rm(rootDir,{recursive:true,force:true}));
	const bytes = archive ? gzipSync(Buffer.concat([Buffer.alloc(512),binary,Buffer.alloc(512)])) : binary;
	const asset = {...cloudflaredAsset(archive?'darwin-arm64':'win32-x64'),size:bytes.length,sha256:hash(bytes),
		binarySize:binary.length,binarySha256:hash(binary)};
	const checkVersion = t.mock.fn(async(path)=>{
		assert.deepEqual(await readFile(path),binary);
		return version;
	});
	const download = t.mock.method(globalThis,'fetch',async(url,{redirect})=>{
		assert.equal(redirect,'manual');
		if (url===asset.url) return Response.redirect('https://release-assets.githubusercontent.com/file');
		assert.equal(url,'https://release-assets.githubusercontent.com/file');
		return new Response(bytes);
	});
	const deps = {asset,checkVersion,env:{}};
	const install = options=>installCloudflared({rootDir,version,confirmed:true,...options},deps);
	return {rootDir,deps,download,install,checkVersion,lookup:()=>resolveCloudflared(rootDir,deps)};
}

test('cloudflared 仅支持固定官方发行文件，未明确确认或已有程序时不下载',async t=>{
	for (const key of ['win32-x64','win32-ia32','linux-x64','linux-arm64','linux-arm','linux-ia32','darwin-x64','darwin-arm64']) {
		const asset=cloudflaredAsset(key);
		assert.ok(asset.url.startsWith('https://github.com/cloudflare/cloudflared/releases/download/'+version+'/cloudflared-'));
		assert.match(asset.sha256,/^[0-9a-f]{64}$/);
		assert.match(asset.binarySha256,/^[0-9a-f]{64}$/);
	}
	assert.equal(cloudflaredAsset('unknown'),null);
	const {install,lookup,download,deps,checkVersion}=await fixture(t);
	assert.equal((await lookup()).source,'missing');
	await assert.rejects(install({confirmed:false}),{status:400});
	await assert.rejects(install({version:'latest'}),{status:400});
	deps.env.WENYUAN_CLOUDFLARED='./untrusted';
	await assert.rejects(install(),{status:400});
	deps.env.WENYUAN_CLOUDFLARED=process.execPath;
	assert.equal(await install(),'system');
	assert.equal((await lookup()).binary,process.execPath);
	assert.equal(download.mock.callCount(),0);
	assert.equal(checkVersion.mock.callCount(),0);
});

for (const archive of [false,true]) test('cloudflared 下载后校验、私有复用并拒绝篡改 · '+(archive?'macOS 压缩包':'二进制'),async t=>{
	const {install,lookup,download,checkVersion}=await fixture(t,archive);
	const {directory}=await lookup();
	assert.equal(await install({proxy:'http://127.0.0.1:8080'}),'private');
	assert.ok(download.mock.calls[0].arguments[1].dispatcher);
	const tool=await lookup();
	assert.equal(tool.source,'private');
	assert.equal((await readdir(directory)).length,1);
	assert.deepEqual(await readFile(tool.binary),binary);
	assert.equal(await install(),'private');
	assert.equal(download.mock.callCount(),2);
	assert.equal(checkVersion.mock.callCount(),1);
	await writeFile(tool.binary,Buffer.alloc(binary.length));
	await assert.rejects(lookup(),/SHA-256/);
	await assert.rejects(install(),/SHA-256/);
	assert.equal(download.mock.callCount(),2);
});

test('cloudflared 拒绝外站、降级、错误摘要、截断、错误版本和取消，失败后不留下可执行文件',async t=>{
	const {install,lookup,download,checkVersion}=await fixture(t);
	const {directory}=await lookup();
	for (const url of ['https://example.org/a','http://release-assets.githubusercontent.com/a','https://user@objects.githubusercontent.com/a']) {
		download.mock.mockImplementationOnce(async()=>Response.redirect(url));
		await assert.rejects(install(),/不可信/);
	}
	for (const delta of [-1,0,1]) {
		download.mock.mockImplementationOnce(async()=>new Response(Buffer.alloc(binary.length+delta)));
		await assert.rejects(install(),/SHA-256|文件长度/);
	}
	assert.equal(checkVersion.mock.callCount(),0);
	checkVersion.mock.mockImplementationOnce(async()=>'old-version');
	await assert.rejects(install(),/版本校验/);
	await assert.rejects(install({signal:AbortSignal.abort()}),{status:408});
	assert.deepEqual(await readdir(directory),[]);
});

test('中枢 public.tool 与 public.install 不暴露路径、不隐式开放公网或接受调用方自定下载地址',async t=>{
	const {rootDir,download}=await fixture(t);
	const runtime=await ProjectRuntime.open({rootDir,projectId:'prj_tool',collaboration:true});
	const routes=collaborationRoutes({current:()=>runtime});
	const old=process.env.WENYUAN_CLOUDFLARED;
	process.env.WENYUAN_CLOUDFLARED=process.execPath;
	try {
		const inspect=await routes.run({action:'public.tool'});
		assert.deepEqual(JSON.parse(JSON.stringify(inspect)),{source:'system'});
		await assert.rejects(routes.run({action:'public.install'}),{status:400});
		const installed=await routes.run({action:'public.install',confirmed:true,version,url:'https://example.org',binary:'./untrusted'});
		assert.deepEqual(installed,inspect);
		assert.equal(download.mock.callCount(),0);
	} finally {
		if(old===undefined) delete process.env.WENYUAN_CLOUDFLARED;
		else process.env.WENYUAN_CLOUDFLARED=old;
		await routes.close();
		runtime.close();
	}
});
