import { compareVersions } from '../domain/catalog-sync.js';
import { randomUUID } from 'node:crypto';

const PACKAGE = '@suifei/dsh-ai-team';
const SOURCE = 'https://registry.npmjs.org/';
const REGISTRY = SOURCE + '@suifei%2fdsh-ai-team/latest';
const CACHE_MS = 6 * 60 * 60_000;
const RETRY_MS = 30_000;
const MAX_BYTES = 256 * 1024;

function stable(version) {
	return typeof version === 'string' && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version)
		&& version.split('.').every(n => Number.isSafeInteger(Number(n)));
}

async function readJson(fetch, url) {
	const response = await fetch(url, {
		redirect:'error', credentials:'omit', signal:AbortSignal.timeout(8_000),
		headers:{accept:'application/json', 'user-agent':'dsh-ai-team'},
	});
	if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > MAX_BYTES) {
		await response.body?.cancel();
		throw new Error();
	}
	// 流式计数限制解压后的正文，包括没有 Content-Length 的响应。
	const chunks = [];
	let bytes = 0;
	for await (const chunk of response.body) {
		bytes += chunk.byteLength;
		if (bytes > MAX_BYTES) throw new Error();
		chunks.push(chunk);
	}
	return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8'));
}

const unavailable = () => Object.assign(new Error('暂时无法从 npm 确认最新正式版本，请稍后重试。'), {status:503});
const unknownVersion = () => Object.assign(new Error('请先检查更新，再查看对应版本的更新说明。'), {status:400});

export function createPluginUpdate({current, fetch = globalThis.fetch, now = Date.now} = {}) {
	let result, checking, release;
	let retryAt = 0;

	async function check({force = false} = {}) {
		if (checking) return checking;
		const time = now();
		if (time < retryAt) throw unavailable();
		if (result && time - result.checkedAt < (force ? RETRY_MS : CACHE_MS)) return result;
		checking = readJson(fetch, REGISTRY).then(data => {
			const latest = data?.version;
			// 0.7.0 已撤回，不再作为安装目标，也不自动把旧安装降级到 0.6.x。
			if (data?.name !== PACKAGE || !stable(current) || !stable(latest) || latest === '0.7.0') throw unavailable();
			result = Object.freeze({current, latest, available:compareVersions(latest, current) > 0, checkedAt:now()});
			release = undefined;
			return result;
		}).catch(() => {
			result = release = undefined;
			retryAt = now() + RETRY_MS;
			throw unavailable();
		}).finally(() => { checking = undefined; });
		return checking;
	}

	async function notes(version) {
		if (!result || version !== result.latest) throw unknownVersion();
		if (!release) {
			const tag = 'v' + version;
			const url = 'https://github.com/suifei/dsh-ai-team/releases/tag/' + tag;
			release = readJson(fetch, 'https://api.github.com/repos/suifei/dsh-ai-team/releases/tags/' + tag)
				.then(data => data?.tag_name === tag && !data.draft && !data.prerelease && typeof data.body === 'string'
					? data.body.trim() : '')
				.catch(() => '')
				.then(notes => Object.freeze({version, notes, url}));
		}
		const info = await release;
		if (version !== result?.latest) throw unknownVersion();
		return info;
	}

	return {check, notes};
}

const updateError = (message, status = 409) => Object.assign(new Error(message), { code:'E_PLUGIN_UPDATE', status });

// The host owns the active profile, lockfile, compatibility check, reload and rollback.
// Neither a package spec nor a profile, registry or command ever comes from the browser.
export function createProfileUpdater({ updates, profile, manager, busy, pause, log }) {
	let installing = false;
	const profileId = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}$/.test(profile) ? profile : '';
	async function installedRegistryBundle(pm) {
		try {
			const rows = await pm.listBundles({names:[PACKAGE]});
			// DSH 可能先读到版本号，再报告插件不兼容或加载失败。安装与回滚都需要核实同一个配置下的可用包。
			return rows.find(row => row.name === PACKAGE && row.installed === true && row.availability === 'profile'
				&& row.update === 'registry' && row.enabled !== false && !row.error);
		} catch { return undefined; }
	}
	async function inspect(info, owner, pm) {
		const state = {...info, profile:profileId, canInstall:false};
		if (!info.available) return state;
		if (!owner) return {...state, reason:'请使用 DSH 所有者账户更新插件。'};
		if (installing) return {...state, reason:'正在更新文渊阁，请稍候。'};
		if (!pm?.listBundles || !pm?.updateBundle) {
			return {...state, reason:'当前 DSH 不支持直接更新。请在插件管理中更新，或退出 DSH 后用命令行更新。',
				...(profileId && {command:`dsh plugin --profile ${profileId} add "${PACKAGE}@${info.latest}"`})};
		}
		const bundle = await installedRegistryBundle(pm);
		if (bundle?.version === info.latest) return {...state, restartRequired:true, reason:'新版已安装，请重启 DSH 以加载新版。'};
		if (!bundle || bundle.version !== info.current) {
			return {...state, reason:'请在 DSH 插件管理中核对安装来源、版本和启用状态。'};
		}
		if (busy()) return {...state, reason:'当前配置还有任务或会话在运行。请等成员空闲后再检查更新。'};
		return {...state, canInstall:true};
	}
	async function status(owner, force) {
		const info = await updates.check({force});
		return inspect(info, owner, owner && info.available ? manager() : null);
	}
	async function install(payload, peer) {
		if (peer?.principal?.kind !== 'owner' || peer.signal?.aborted) throw updateError('只有 DSH 所有者可以更新插件。',403);
		if (payload?.confirm !== true || !stable(payload.version)) throw updateError('请先确认要更新的版本。',400);
		if (installing) throw updateError('正在更新文渊阁，请勿重复操作。');
		const info = await updates.check({force:true});
		if (!info.available || payload.version !== info.latest) throw updateError('版本信息已变化，请重新检查并确认。');
		const pm = manager();
		const state = await inspect(info,true,pm);
		if (!state.canInstall) throw updateError(state.reason);
		// The profile or another request may have changed while listBundles was reading.
		if (installing || busy() || peer.signal.aborted) throw updateError('当前无法更新，请稍后重试。');
		installing = true;
		const version = info.latest;
		try {
			pause(true);
			log({ev:'plugin.update.start', version});
			let receipt;
			try {
				receipt = await pm.updateBundle(PACKAGE,version,{registry:SOURCE,requestId:randomUUID()});
			} catch {
				throw updateError('未收到 DSH 更新结果，请先在插件管理中核对已安装版本。',502);
			}
			const applied = receipt?.result?.application;
			if (receipt?.step !== 'install' || receipt.to !== version || !['applied','restart-required'].includes(applied)) {
				const restored = ['applied','restart-required'].includes(receipt?.restore?.application)
					&& (await installedRegistryBundle(pm))?.version === info.current;
				throw updateError(restored ? '更新失败，DSH 已恢复原版本。' : '未能完成更新，请在 DSH 插件管理中查看安装结果。',502);
			}
			if ((await installedRegistryBundle(pm))?.version !== version) throw updateError('未能核实安装版本，请在 DSH 插件管理中查看结果。',502);
			log({ev:'plugin.update.done', version, application:applied});
			return {version, restartRequired:applied==='restart-required'};
		} catch (error) {
			log({ev:'plugin.update.fail', version});
			throw error;
		} finally {
			installing = false;
			pause(false);
		}
	}
	return {status, install};
}
