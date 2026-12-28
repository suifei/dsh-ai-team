import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { lookup } from 'node:dns';
import { Resolver } from 'node:dns/promises';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { Aes128Gcm, DhkemX25519HkdfSha256, HkdfSha256 } from '@hpke/core';
import { createOhttpClient, createOhttpGateway, createOhttpGatewayHandler, createStandardEncoding, ohttpFetch } from '@hpke/ohttp';
import { Agent, ProxyAgent } from 'undici';
import { collabFailure, TRANSFER_CHUNK } from './collaboration-git.js';
import { resolveCloudflared } from './cloudflared.js';

const origin = 'https://wenyuan.invalid';
const exchangePath = '/v1/exchange';
const publicHost = /^[a-z0-9-]+\.trycloudflare\.com$/;
const nonceWindow = 5 * 60_000;
const primitives = { kem:new DhkemX25519HkdfSha256(), kdf:new HkdfSha256(), aead:new Aes128Gcm(), encoding:createStandardEncoding() };

export const isPublicAddress = url => url.protocol === 'https:' && !url.port && publicHost.test(url.hostname);
export const DEFAULT_PROVISION_PROXY = 'http://127.0.0.1:8080';
export const fingerprint = key => createHash('sha256').update(key).digest().subarray(0, 16).toString('base64url');
export const identityMessage = (id, nonce, config) => config ? `wenyuan/public/v1:${id}:${nonce}:${config}` : `wenyuan/v1:${id}:${nonce}`;

const quickDnsErrors = ['ENOTFOUND', 'EAI_AGAIN'];
const connectErrors = [...quickDnsErrors, 'ENETUNREACH', 'EHOSTUNREACH', 'ETIMEDOUT', 'UND_ERR_CONNECT_TIMEOUT'];

export async function fetchPublicAddress(address, options = {}) {
	for (let attempt = 0; ; attempt++) {
		try { return await fetch(address, { ...options, dispatcher:directTunnel }); }
		catch (error) {
			if (attempt >= 2 || options.method && options.method !== 'GET' || !connectErrors.includes(error.cause?.code)) throw error;
			await delay(400 * (attempt + 1), null, { signal:options.signal });
		}
	}
}

export function publicTransport(address, config) {
	const keyConfig = Uint8Array.from(Buffer.from(config, 'base64url'));
	// The library passes relayUrl directly to fetch. A Request keeps the direct
	// dispatcher on this outer request without changing the host's global fetch.
	const relayUrl = new Request(new URL(exchangePath, address), { dispatcher:directTunnel });
	const client = { ...createOhttpClient({ ...primitives, keyConfig }), relayUrl };
	return (path, options) => ohttpFetch(client, new URL(path, origin), { ...options,
		headers:{ ...options.headers, 'x-wenyuan-request-id':`${Date.now()}-${randomBytes(16).toString('hex')}` },
	});
}

export async function publicGateway(handle) {
	const { privateKey, publicKey } = await primitives.kem.generateKeyPair();
	const gateway = createOhttpGateway({ ...primitives, privateKey, publicKey, keyId:1,
		kdfAeadPairs:[{ kdf:primitives.kdf, aead:primitives.aead }] });
	const recent = new Map();
	const forward = async request => {
		const url = new URL(request.url);
		if (url.origin !== origin || !url.pathname.startsWith('/v1/') || [exchangePath, '/v1/identity'].includes(url.pathname)) {
			return new Response(null, { status:403 });
		}
		const nonce = request.headers.get('x-wenyuan-request-id') ?? '';
		const time = Number(/^(\d{13})-[a-f0-9]{32}$/.exec(nonce)?.[1]);
		const now = Date.now();
		for (const [used, expires] of recent) {
			if (expires > now) break;
			recent.delete(used);
		}
		if (!Number.isFinite(time) || Math.abs(now - time) >= nonceWindow || recent.has(nonce)) {
			return Response.json({ error:{ message:'请求已过期或被重复传送，请重试并确认设备时间正确' } }, { status:409 });
		}
		if (recent.size >= 65_536) return Response.json({ error:{ message:'请求过多，请稍后继续传输' } }, { status:429 });
		// Keep insertion order monotonic even when the peer's clock is ahead.
		recent.set(nonce, now + 2 * nonceWindow);
		const req = request.body ? Readable.fromWeb(request.body) : Readable.from([]);
		Object.assign(req, { method:request.method, url:url.pathname + url.search, headers:Object.fromEntries(request.headers) });
		let response;
		const res = { headersSent:false, writeHead(status, headers) { this.headersSent = true; this.init = { status, headers }; },
			end(body) { response = new Response(body, this.init); } };
		try { await handle(req, res); return response; }
		finally {
			if (!response || [400, 401, 403, 404].includes(response.status)) recent.delete(nonce);
			req.destroy();
		}
	};
	const receive = createOhttpGatewayHandler({ gateway, forward });
	const config = Buffer.from(await gateway.publicKeyConfig).toString('base64url');
	// Bound both decoded buffers and waiting sockets. Leave queued bodies in
	// the transport and admit them in arrival order as each slot is released.
	let active = 0;
	const waiting = new Set();
	const busy = () => collabFailure(429, '同时传输的请求较多，请稍后继续');
	function acquire(res) {
		if (active < 6) { active++; return true; }
		if (waiting.size >= 128) throw busy();
		return new Promise((resolve,reject)=>{
			const remove = () => {
				clearTimeout(timer);
				res.off('close',cancel);
				waiting.delete(admit);
			};
			const admit = () => { remove(); resolve(true); };
			const cancel = () => { remove(); resolve(false); };
			const timer = setTimeout(()=>{ remove(); reject(busy()); },45_000);
			timer.unref();
			res.once('close',cancel);
			waiting.add(admit);
			if (res.destroyed) cancel();
		});
	}
	return { config, async exchange(req, res, readBody) {
		if (req.method !== 'POST' || req.headers['content-type'] !== 'message/ohttp-req') throw collabFailure(415, '协作需要加密请求');
		if (!await acquire(res)) return;
		try {
			if (res.destroyed) return;
			const body = await readBody(req, TRANSFER_CHUNK + 128 * 1024);
			const result = await receive(new Request(`${origin}${exchangePath}`, { method:'POST', body, headers:{'content-type':'message/ohttp-req'} }));
			const bytes = Buffer.from(await result.arrayBuffer());
			res.writeHead(result.status, { 'content-type':result.headers.get('content-type') || 'application/octet-stream', 'cache-control':'no-store' });
			res.end(bytes);
		} finally {
			const next = waiting.values().next().value;
			if (next) next();
			else active--;
		}
	} };
}

export function parseProvisionProxy(value) {
	if (value == null || typeof value === 'string' && !value.trim()) return '';
	const proxy = typeof value === 'string' && URL.parse(value.trim());
	if (!proxy || !['http:', 'https:'].includes(proxy.protocol) || !proxy.hostname || proxy.username || proxy.password
		|| proxy.pathname !== '/' || proxy.search || proxy.hash) {
		throw collabFailure(400, '请输入无需认证的 HTTP 代理地址，例如 ' + DEFAULT_PROVISION_PROXY);
	}
	return proxy.origin;
}

// cloudflared does not use HTTP_PROXY for Quick Tunnel allocation. Its quick-service
// override calls this one-shot loopback endpoint. The tunnel origin is a different port.
async function provisionThroughProxy(proxy, report) {
	const agent = new ProxyAgent(proxy);
	const path = '/' + randomBytes(16).toString('hex');
	const controller = new AbortController();
	let attempted = false;
	let failed = false;
	let status;
	const server = createServer(async (req, res) => {
		if (req.method !== 'POST' || req.url !== path + '/tunnel' || req.headers['transfer-encoding']
			|| Number(req.headers['content-length'] ?? 0) !== 0) { res.writeHead(404).end(); return; }
		if (attempted) { res.writeHead(409).end(); return; }
		attempted = true;
		try {
			const response = await fetch('https://api.trycloudflare.com/tunnel', {
				method:'POST', headers:{ 'content-type':'application/json', 'user-agent':req.headers['user-agent'] || 'cloudflared' },
				redirect:'error', dispatcher:agent,
				signal:AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
			});
			const chunks = [];
			let size = 0;
			for await (const chunk of response.body ?? []) {
				size += chunk.byteLength;
				if (size > 1024 * 1024) throw new Error('Quick Tunnel response too large');
				chunks.push(chunk);
			}
			status = response.status;
			report?.({ ev:'collaboration.public.provision', proxied:true, status:response.status, ray:response.headers.get('cf-ray') });
			res.writeHead(response.status, { 'content-type':response.headers.get('content-type') || 'application/json',
				'cache-control':'no-store' }).end(Buffer.concat(chunks, size));
		} catch (error) {
			failed = true;
			report?.({ ev:'collaboration.public.provision.fail', proxied:true, code:error.cause?.code ?? error.code ?? error.name });
			res.writeHead(502).end();
		}
	});
	const close = async () => {
		controller.abort();
		await Promise.all([new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }), agent.destroy()]);
	};
	try {
		await new Promise((resolve, reject) => {
			server.once('error', reject);
			server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
		});
		return { url:`http://127.0.0.1:${server.address().port}${path}`, close,
			get failed() { return failed; }, get status() { return status; } };
	} catch (error) { await close(); throw error; }
}

// Query DNS before the first HTTP readback to avoid priming the OS negative cache
// while Cloudflare is still publishing the hostname. Neither lookup uses the proxy.
const freshDns = new Resolver({ timeout:1200, tries:1 });
const cloudflareDns = new Resolver({ timeout:1200, tries:1 });
cloudflareDns.setServers(['1.1.1.1', '1.0.0.1']);

function resolvePublicDns(hostname, family) {
	const method = family === 6 ? 'resolve6' : 'resolve4';
	return freshDns[method](hostname).catch(() => cloudflareDns[method](hostname))
		.then(addresses => addresses.map(address => ({ address, family })));
}

const addressInDns = hostname => Promise.any([resolvePublicDns(hostname, 4), resolvePublicDns(hostname, 6)]);
const directTunnel = new Agent({ connect:{ lookup(hostname, options, done) {
	lookup(hostname, options, (error, address, family) => {
		const onlyV6 = !error && !options.family && (options.all ? address.every(entry => entry.family === 6) : family === 6);
		if (!publicHost.test(hostname) || !onlyV6 && !quickDnsErrors.includes(error?.code)) {
			done(error, address, family);
			return;
		}
		const addresses = options.family === 6 ? resolvePublicDns(hostname, 6) : resolvePublicDns(hostname, 4)
			.catch(failure => onlyV6 || options.family === 4 ? Promise.reject(failure) : resolvePublicDns(hostname, 6));
		addresses.then(list => {
			if (!list.length) { done(error, address, family); return; }
			if (options.all) done(null, onlyV6 ? [...list, ...address] : list);
			else done(null, list[0].address, list[0].family);
		}, () => done(error, address, family));
	});
} } });

const failedProvision = (status, code, message) => Object.assign(collabFailure(status, message), { code });

/** Own only the process opened by this plugin, and require a readback through Cloudflare before sharing the address. */
export async function startQuickTunnel({ upstream, directory, rootDir, verify, exited, provisionProxy = '', signal:stopping, report }) {
	const { binary } = await resolveCloudflared(rootDir);
	if (!binary) throw collabFailure(409,'请先在「临时公网」中确认下载，或手动安装官方 cloudflared');
	await mkdir(directory, { recursive:true });
	const config = join(directory, 'quick-tunnel.yml');
	await writeFile(config, '{}\n', { mode:0o600 });
	const relay = provisionProxy ? await provisionThroughProxy(provisionProxy, report) : null;
	try {
		stopping?.throwIfAborted();
		return await launchQuickTunnel({ binary, config, directory, upstream, relay, verify, exited, stopping, report });
	} finally { await relay?.close(); }
}

async function launchQuickTunnel({ binary, config, directory, upstream, relay, verify, exited, stopping, report }) {
	const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^(?:https?|all|no)_proxy$/i.test(key)));
	const child = spawn(binary, ['tunnel', '--config', config, '--no-autoupdate', '--protocol', 'http2',
		...(relay ? ['--quick-service', relay.url] : []), '--url', upstream], {
		cwd:directory, env, windowsHide:true, stdio:['ignore','pipe','pipe'],
	});
	const controller = new AbortController();
	let output = '';
	let url;
	let childError;
	const closed = new Promise(resolve => {
		child.once('error', error => { childError = error; controller.abort(); });
		child.once('close', () => { controller.abort(); resolve(); exited(); });
	});
	for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', text => {
		output = (output + text).slice(-8192);
		url ||= [...output.matchAll(/https:\/\/[a-z0-9-]+\.trycloudflare\.com\b/g)]
			.map(match => match[0]).find(address => address !== 'https://api.trycloudflare.com');
	});
	const stop = async () => { if (child.exitCode === null && child.signalCode === null && child.pid) child.kill(); await closed; };
	const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(90_000), ...(stopping ? [stopping] : [])]);
	const began = Date.now();
	let dnsReady = false;
	let dnsRetries = 0;
	let readbackRetries = 0;
	let lastReadbackCode;
	try {
		while (!signal.aborted) {
			if (url) {
				if (!dnsReady) {
					dnsReady = await addressInDns(new URL(url).hostname).then(() => true, () => false);
					if (!dnsReady) dnsRetries++;
				}
				if (dnsReady && !signal.aborted) {
					if (await verify(url, signal).catch(error => { lastReadbackCode = error.cause?.code ?? error.code; return false; }) && !signal.aborted) {
						report?.({ ev:'collaboration.public.ready', proxied:Boolean(relay), dnsRetries, readbackRetries, ms:Date.now() - began });
						return { url, stop, active:() => !controller.signal.aborted };
					}
					readbackRetries++;
				}
			}
			await delay(Math.min(2000, 500 * (1 + dnsRetries + readbackRetries)), null, { signal });
		}
		throw signal.reason;
	} catch {
		await stop();
		stopping?.throwIfAborted();
		if (childError?.code === 'ENOENT') throw collabFailure(503, '请在发起人的电脑安装 Cloudflare 官方 cloudflared，再开启公网入口');
		if (relay?.status === 429 || /status 429\b/.test(output)) {
			throw failedProvision(429, 'E_CLOUDFLARE_RATE_LIMIT', 'Cloudflare 暂时限制新建临时隧道，请稍后再试');
		}
		if (relay?.failed) throw failedProvision(503, 'E_CLOUDFLARE_PROVISION_PROXY', '无法通过所选代理申请公网地址，请检查代理地址和网络');
		report?.({ ev:'collaboration.public.readback.fail', proxied:Boolean(relay), dnsRetries, readbackRetries, code:lastReadbackCode });
		if (url && (!dnsReady || quickDnsErrors.includes(lastReadbackCode))) {
			throw failedProvision(503, 'E_CLOUDFLARE_DNS_NOT_READY', '临时地址的 DNS 尚未就绪，请稍后再开启公网入口');
		}
		throw collabFailure(503, 'Cloudflare 临时地址未能回连。请检查本机网络、cloudflared 和到 Cloudflare 的连接');
	}
}
