import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { access, chmod, link, lstat, mkdir, rm, stat, writeFile } from 'node:fs/promises';
import { delimiter, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { ProxyAgent } from 'undici';
import { collabFailure } from './collaboration-git.js';

// Pinned from https://github.com/cloudflare/cloudflared/releases/tag/2026.12.2 .
// Darwin publishes a tarball, so also pin the digest and size of the executable inside it.
export const CLOUDFLARED_VERSION = '2026.12.2';
const releases = {
	'win32-x64':['windows-amd64.exe',56006800,'6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264'],
	'win32-ia32':['windows-386.exe',38506120,'017709a6d7e6bebb1e6691a0e856002a78ba1431531a31495ce85a04c69305b1'],
	'linux-x64':['linux-amd64',40733367,'758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2'],
	'linux-ia32':['linux-386',38100524,'ebd67ce26bd6853563b4c1d54ab08f9a48dae125a5de07fd3274c9e1dccc85a2'],
	'linux-arm':['linux-arm',37518209,'e175a36a85d351d0eb2078bd1f7b7b1ce65330644ab85ce30849244f4eb60010'],
	'linux-arm64':['linux-arm64',38129246,'4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947'],
	'darwin-x64':['darwin-amd64.tgz',22082726,'f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97',
		42939504,'9baf2bba0c2d8e7cf4e78e7a452cd69a045d4c02d4b46e2267d2bb8e5230bbe7'],
	'darwin-arm64':['darwin-arm64.tgz',20120113,'9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3',
		39933952,'fc141a98e7ea45a691b9c5b72fde614b1e5f17bf4ae3e499084a8da6d6595082'],
};
const version = CLOUDFLARED_VERSION;
const filename = process.platform==='win32' ? 'cloudflared.exe' : 'cloudflared';

export function cloudflaredAsset(key = process.platform+'-'+process.arch) {
	if (!releases[key]) return null;
	const [suffix,size,sha256,binarySize=size,binarySha256=sha256] = releases[key];
	return {url:'https://github.com/cloudflare/cloudflared/releases/download/'+version+'/cloudflared-'+suffix,
		size,sha256,binarySize,binarySha256};
}

async function executable(path) {
	try { await access(path,constants.X_OK); return (await stat(path)).isFile(); }
	catch { return false; }
}

async function verifyBinary(path, asset) {
	const file = await lstat(path);
	if (file.isFile() && file.size===asset.binarySize) {
		const hash = createHash('sha256');
		for await (const chunk of createReadStream(path)) hash.update(chunk);
		if (hash.digest('hex')===asset.binarySha256) return;
	}
	throw collabFailure(409,'cloudflared 文件 SHA-256 校验未通过，已停止。请检查插件数据目录或手动安装官方版本');
}

export async function resolveCloudflared(rootDir, { env=process.env, asset=cloudflaredAsset() }={}) {
	const configured = env.WENYUAN_CLOUDFLARED;
	if (configured) {
		if (!isAbsolute(configured)) throw collabFailure(400,'cloudflared 的配置路径必须是绝对路径');
		if (!await executable(configured)) throw collabFailure(400,'无法执行已配置的 cloudflared，请检查路径或取消该配置');
		return {binary:configured,source:'system'};
	}
	for (const directory of (env.PATH || '').split(delimiter)) {
		if (isAbsolute(directory) && await executable(join(directory,filename))) return {binary:join(directory,filename),source:'system'};
	}
	if (!asset || !rootDir) return {source:'unsupported'};
	const directory = join(rootDir,'tools','cloudflared',version);
	const binary = join(directory,filename);
	try { await verifyBinary(binary,asset); }
	catch (error) {
		if (error.code==='ENOENT') return {source:'missing',directory,version,bytes:asset.size};
		throw error;
	}
	if (!await executable(binary)) throw collabFailure(409,'插件目录中的 cloudflared 缺少执行权限');
	return {source:'private',binary,version};
}

async function download(asset, signal, dispatcher) {
	let url = asset.url;
	for (let i=0; i<3; i++) {
		const response = await fetch(url,{ signal,dispatcher,redirect:'manual',credentials:'omit' });
		if (response.status===200 && response.body) {
			const bytes = Buffer.allocUnsafe(asset.size);
			let offset = 0;
			for await (const chunk of response.body) {
				if (offset+chunk.length>bytes.length) throw collabFailure(502,'cloudflared 文件长度不符，已停止下载');
				bytes.set(chunk,offset);
				offset += chunk.length;
			}
			if (offset!==bytes.length || createHash('sha256').update(bytes).digest('hex')!==asset.sha256)
				throw collabFailure(502,'cloudflared 下载不完整或 SHA-256 校验未通过，已停止安装');
			if (asset.binarySha256===asset.sha256) return bytes;
			// Both verified archives contain exactly one executable at byte 512.
			// Never extract archive paths onto the host filesystem.
			const tar = await promisify(gunzip)(bytes,{maxOutputLength:asset.binarySize+16384});
			return tar.subarray(512,512+asset.binarySize);
		}
		await response.body?.cancel();
		if (![301,302,303,307,308].includes(response.status)) throw collabFailure(502,'Cloudflare 官方文件下载失败，HTTP '+response.status);
		const next = URL.parse(response.headers.get('location'));
		if (!next || next.protocol!=='https:' || next.port || next.username || next.password ||
			!['release-assets.githubusercontent.com','objects.githubusercontent.com'].includes(next.hostname)) break;
		url = next.href;
	}
	throw collabFailure(502,'cloudflared 下载跳转地址不可信，已停止');
}

async function probe(binary,signal) {
	const {stdout} = await promisify(execFile)(binary,['--version'],{signal,timeout:10_000,windowsHide:true,maxBuffer:4096});
	return /^cloudflared version (\S+)/.exec(stdout)?.[1];
}

// Only the local host can supply the storage root and dependencies. Never forward
// HTTP request fields as download URLs, expected digests, executable names or paths.
export async function installCloudflared({ rootDir, confirmed, version:requested, proxy, signal:stop },
	{ env=process.env,asset=cloudflaredAsset(),checkVersion=probe }={}) {
	if (confirmed!==true || requested!==version) throw collabFailure(400,'请确认从 Cloudflare 官方下载 cloudflared '+version);
	const current = await resolveCloudflared(rootDir,{env,asset});
	if (current.binary) return current.source;
	if (!current.directory) throw collabFailure(409,'当前平台暂不支持自动获取，请手动安装官方 cloudflared');
	const signal = AbortSignal.any([AbortSignal.timeout(180_000),...(stop?[stop]:[])]);
	const temp = join(current.directory,randomUUID()+'-'+filename);
	const agent = proxy ? new ProxyAgent(proxy) : undefined;
	try {
		signal.throwIfAborted();
		const bytes = await download(asset,signal,agent);
		signal.throwIfAborted();
		await mkdir(current.directory,{recursive:true,mode:0o700});
		await writeFile(temp,bytes,{flag:'wx',mode:0o600,signal});
		await verifyBinary(temp,asset);
		await chmod(temp,0o700);
		if (await checkVersion(temp,signal)!==version) throw collabFailure(409,'cloudflared 版本校验未通过，已停止安装');
		signal.throwIfAborted();
		const binary = join(current.directory,filename);
		try { await link(temp,binary); }
		catch (error) { if (error.code!=='EEXIST') throw error; await verifyBinary(binary,asset); }
		return 'private';
	} catch (error) {
		if (error.status) throw error;
		if (signal.aborted) throw collabFailure(408,'cloudflared 获取已取消或超时');
		throw collabFailure(502,'cloudflared 安装未完成，请检查网络、磁盘与执行权限，或手动安装官方版本');
	} finally {
		await agent?.destroy();
		await rm(temp,{force:true});
	}
}
