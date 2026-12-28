import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign, verify } from 'node:crypto';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { networkInterfaces } from 'node:os';
import { join } from 'node:path';
import { collabFailure, importCommit, isCommit, TRANSFER_CHUNK, verifyDelivery } from './collaboration-git.js';
import { acceptDeliveryBlock, serveBaseline } from './collaboration-transfer.js';
import { prepareRemote, remoteCandidate, workspaceRead, workspaceWrite } from './collaboration-workspace.js';
import { DEFAULT_PROVISION_PROXY, fetchPublicAddress, fingerprint, identityMessage, parseProvisionProxy, publicGateway, startQuickTunnel } from './collaboration-public.js';
import { installCloudflared, resolveCloudflared } from './cloudflared.js';
import { HUMAN_ID } from './project-runtime.js';
import { dependenciesDone } from '../domain/policy.js';
import { hasPreparedClaim } from '../domain/task.js';
import { getUpstream, refreshUpstream, requireUpstreamReady, syncUpstreamPR } from './collaboration-upstream.js';

const owner = { kind: 'human', memberId: HUMAN_ID };
const isReport = task => task?.originRefs?.includes('collaboration-report') === true;
const digest = value => createHash('sha256').update(value).digest('hex');
const tokenPattern = /^[a-f0-9]{64}$/;
const invitePattern = /^[a-f0-9]{12}$/;
const MINUTE = 60_000;
export const DEFAULT_CENTER_PORT = 12345;
const pathScope = /^(?!\/)(?!.*(?:^|\/)\.\.?($|\/))[^\\\x00-\x1f:]+$/;

function json(res, body, status = 200) {
	res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
	res.end(JSON.stringify(body));
}

const deviceExpired = row => row.expires_at !== null && row.expires_at <= Date.now();

function requireActiveDevice(row) {
	if (!row) throw collabFailure(401, '设备未授权');
	if (row.revoked_at !== null) throw Object.assign(collabFailure(401, '设备授权已撤销'), { code:'DEVICE_REVOKED' });
	if (deviceExpired(row)) {
		throw Object.assign(collabFailure(401, '设备授权已到期'), { code:'DEVICE_EXPIRED' });
	}
}

async function bodyOf(req, limit) {
	if (Number(req.headers['content-length']) > limit) throw collabFailure(413, '请求超过传输上限');
	const chunks = [];
	let size = 0;
	for await (const chunk of req) {
		size += chunk.length;
		if (size > limit) throw collabFailure(413, '请求超过传输上限');
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}

function closeServer(server) {
	return new Promise(resolve => { server.close(resolve); server.closeAllConnections(); });
}

export function localCollaborationAddresses() {
	return ['127.0.0.1', ...new Set(Object.values(networkInterfaces()).flat()
		.filter(entry => entry?.family === 'IPv4' && !entry.internal)
		.map(entry => entry.address))];
}

// Credit the actual executor of the integrated revision. Reviewers who found
// defects on earlier revisions also count, once per person per accepted issue.
export function contributions(issues, tasks, reviews, members) {
	const rows = new Map();
	const reviewed = new Map();
	for (const {taskId,memberId} of reviews) {
		if (!reviewed.has(taskId)) reviewed.set(taskId,new Set());
		reviewed.get(taskId).add(memberId);
	}
	function participant(id,issue) {
		if (!rows.has(id)) rows.set(id,{
			id, name:id===HUMAN_ID?'中心维护者':members[id]?.name || '协作节点',
			active:0, pending:0, delivered:0, reviewed:0, relays:0, points:0, issues:[],
		});
		const row=rows.get(id);
		row.issues.push(issue.id);
		return row;
	}
	for (const issue of issues) {
		const task=tasks[issue.id];
		const author=task.gitAttempt?.memberId || task.assigneeId;
		if (!author || issue.status==='cancelled') continue;
		const merged=issue.status==='done' && (issue.type==='report'
			? issue.report?.checks.some(c=>c.kind==='approved' && c.memberId!==author)
			: issue.pr?.state==='integrated' && issue.pr.checks.some(c=>c.kind==='approved' && c.memberId!==author));
		const row=participant(author,issue);
		if (issue.status==='in_progress') row.active++;
		if (issue.status==='pending_acceptance') row.pending++;
		if (merged) {
			row.delivered++;
			if (task.claimHistory.some(id=>id!==author)) row.relays++;
		}
		for (const id of reviewed.get(issue.id) ?? []) {
			if (id===author) continue;
			const reviewer=participant(id,issue);
			if (merged) reviewer.reviewed++;
		}
	}
	const result=[...rows.values()];
	for (const row of result) row.points=10*row.delivered+5*row.relays+4*row.reviewed;
	return result.sort((a,b)=>b.points-a.points || b.delivered-a.delivered || b.active-a.active || a.id.localeCompare(b.id));
}

/**
 * Network adapter for one ProjectRuntime. TeamService still owns task transitions,
 * the Git workspace manager still owns snapshots and integration.
 */
export class CollaborationCenter {
	// Presence of the project-local setting is durable. Never infer the mode
	// from the caller's capabilities (an older peer can otherwise pull a pack).
	static enableWorkspace(db) {
		db.exec(`CREATE TABLE IF NOT EXISTS collab_workspace (
			singleton INTEGER PRIMARY KEY CHECK(singleton=1), mode TEXT NOT NULL
		) STRICT;
		INSERT OR IGNORE INTO collab_workspace VALUES(1,'remote')`);
	}

	enableWorkspace() {
		if (this.workspaceMode==='remote') return;
		if (getUpstream(this) || this.url || this.publicTunnel || this.publicStartup ||
			Object.values(this.service.state.tasks).some(t=>!t.tombstone && t.status!=='cancelled' &&
				(t.gitAttempt && t.gitAttempt.state!=='integrated' || ['in_progress','pending_acceptance'].includes(t.status)))) {
			throw collabFailure(409, '请先结束在途交付，关闭监听后再升级工作区');
		}
		CollaborationCenter.enableWorkspace(this.db);
		this.workspaceMode='remote';
	}

	constructor(runtime, diag) {
		if (!runtime.collaboration) throw collabFailure(409, '请选择协作项目');
		this.runtime = runtime;
		this.service = runtime.service;
		this.db = runtime.ledger.writer.database;
		this.workspaceMode = this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='collab_workspace'").get()
			? this.db.prepare('SELECT mode FROM collab_workspace WHERE singleton=1').get()?.mode : undefined;
		this.diag = diag;
		this.serial = Promise.resolve();
		this.invites = new Map();
		this.db.exec(`
			CREATE TABLE IF NOT EXISTS collab_identity (
				singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
				public_key TEXT NOT NULL, private_key TEXT NOT NULL
			) STRICT;
			CREATE TABLE IF NOT EXISTS collab_devices (
				id TEXT PRIMARY KEY, name TEXT NOT NULL, credential_hash TEXT NOT NULL UNIQUE,
				member_id TEXT, role TEXT, expires_at INTEGER, created_at INTEGER NOT NULL, revoked_at INTEGER
			) STRICT;
			CREATE TABLE IF NOT EXISTS collab_reviews (
				task_id TEXT NOT NULL, commit_id TEXT NOT NULL, member_id TEXT NOT NULL,
				kind TEXT NOT NULL, note TEXT NOT NULL, at INTEGER NOT NULL,
				PRIMARY KEY (task_id, commit_id, member_id, kind)
			) STRICT;
			CREATE TABLE IF NOT EXISTS collab_read_versions (
				attempt_id TEXT PRIMARY KEY, snapshot TEXT NOT NULL
			) STRICT;
		`);
		// Existing approvals are still visible for history. An old approval with no
		// submission identity cannot authorize a new merge, even for the same SHA.
		if (!this.db.prepare('PRAGMA table_info(collab_reviews)').all().some(c => c.name === 'submission')) {
			this.db.exec('ALTER TABLE collab_reviews ADD COLUMN submission TEXT');
		}
		this.identity = this.db.prepare('SELECT public_key, private_key FROM collab_identity').get();
		if (!this.identity) {
			const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
				publicKeyEncoding: { type: 'spki', format: 'pem' },
				privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
			});
			this.db.prepare('INSERT INTO collab_identity VALUES (1, ?, ?)').run(publicKey, privateKey);
			this.identity = { public_key: publicKey, private_key: privateKey };
		}
	}

	exclusive(action) {
		const operation = this.serial.then(action);
		this.serial = operation.catch(() => {});
		return operation;
	}

	get url() {
		const addr = this.server?.address();
		return addr ? `http://${addr.address}:${addr.port}` : '';
	}

	async start(host = '127.0.0.1', port) {
		return this.exclusive(async () => {
			requireUpstreamReady(this);
			const preferred = port === undefined ? DEFAULT_CENTER_PORT : port;
			if (this.service.state.projects[this.runtime.id]?.status === 'archived') throw collabFailure(409, '协作项目已归档');
			if (this.url) return this.info();
			if (isIP(host) !== 4 || !localCollaborationAddresses().includes(host)
				|| !Number.isInteger(preferred) || preferred < 0 || preferred > 65535) {
				throw collabFailure(400, '请选择本机可用的局域网地址和端口');
			}
			this.integrationHead = (await this.service.gitWorkspaceFor(this.runtime.id).ensureIntegration())?.head;
			try { this.server = await this.listen(host, preferred); }
			catch (error) {
				if (port !== undefined || error.code !== 'EADDRINUSE') throw error;
				// Another project may already be serving on this adapter. Keep its endpoint intact.
				this.server = await this.listen(host, 0);
			}
			this.diag?.append({ ev:'collaboration.listen', projectId:this.runtime.id, host, port:this.server.address().port });
			return this.info();
		});
	}

	async listen(host, port, gateway) {
		// A stop between revocation and task release must not leave abandoned
		// claims after either the LAN or public listener is restarted.
		const inactive = this.db.prepare(`SELECT member_id FROM collab_devices
			WHERE member_id IS NOT NULL AND (revoked_at IS NOT NULL OR expires_at <= ?)`).all(Date.now());
		if (inactive.length) {
			const released = await this.releaseUnsubmitted(new Set(inactive.map(row=>row.member_id)));
			if (released) this.diag?.append({ev:'collaboration.device.recovered', projectId:this.runtime.id, released});
		}
		gateway ??= await publicGateway((req, res) => this.handle(req, res));
		const server = createServer({ requestTimeout:60_000, headersTimeout:15_000 },
			(req, res) => void this.handle(req, res, gateway));
		await new Promise((resolve, reject) => {
			server.once('error', reject);
			server.listen(port, host, () => { server.off('error', reject); resolve(); });
		});
		server.on('error', error => this.diag?.append({ ev:'collaboration.listen.fail', projectId:this.runtime.id, message:error.message }));
		return server;
	}

	async openPublicListener() {
		const gateway = await publicGateway((req, res) => this.handle(req, res));
		const server = await this.listen('127.0.0.1', 0, gateway);
		return { server, config:gateway.config, url:`http://127.0.0.1:${server.address().port}` };
	}

	async publicTool() {
		const {source,version,bytes} = await resolveCloudflared(this.runtime.rootDir);
		return {source,version,bytes};
	}

	async installPublic({confirmed,version,provisionProxy}) {
		requireUpstreamReady(this);
		if (this.publicStartup || this.publicTunnel) throw collabFailure(409,'公网入口正在使用，请稍后再试');
		const proxy = parseProvisionProxy(provisionProxy);
		const startup = this.publicStartup = new AbortController();
		try {
			this.toolInstall = installCloudflared({rootDir:this.runtime.rootDir,confirmed,version,proxy,signal:startup.signal});
			const source = await this.toolInstall;
			this.diag?.append({ev:'collaboration.public.install',projectId:this.runtime.id,source});
			return this.publicTool();
		} catch (error) {
			this.diag?.append({ev:'collaboration.public.install.fail',projectId:this.runtime.id,status:error.status});
			throw error;
		} finally {
			this.publicStartup = this.toolInstall = null;
		}
	}

	async startPublic(proxy) {
		return this.exclusive(async () => {
			requireUpstreamReady(this);
			if (this.service.state.projects[this.runtime.id]?.status === 'archived') throw collabFailure(409, '协作项目已归档');
			if (this.publicTunnel) return this.info();
			if (this.toolInstall) throw collabFailure(409,'cloudflared 正在安装，请稍后再试');
			const provisionProxy = parseProvisionProxy(proxy);
			const startup = this.publicStartup = new AbortController();
			let listener;
			try {
				await this.service.gitWorkspaceFor(this.runtime.id).ensureIntegration();
				startup.signal.throwIfAborted();
				listener = await this.openPublicListener();
				const tunnel = await startQuickTunnel({
					upstream:listener.url, directory:join(this.runtime.dir, 'public-collaboration'),
					rootDir:this.runtime.rootDir, provisionProxy, signal:startup.signal,
					report:event => this.diag?.append({ ...event, projectId:this.runtime.id }),
					verify:async (url, signal) => {
						const nonce = randomBytes(32).toString('hex');
						const response = await fetchPublicAddress(`${url}/v1/identity?nonce=${nonce}`, {
							redirect:'error', signal:AbortSignal.any([signal, AbortSignal.timeout(4000)]),
						});
						if (!response.ok) { await response.body?.cancel(); return false; }
						const identity = await response.json();
						return identity.id === this.runtime.id && identity.ohttp === listener.config && verify(null,
							Buffer.from(identityMessage(identity.id, nonce, identity.ohttp)), this.identity.public_key, Buffer.from(identity.proof, 'base64'));
					},
					exited:() => {
						if (this.publicListener === listener) {
							this.publicTunnel = null;
							this.publicListener = null;
							void closeServer(listener.server);
							this.diag?.append({ ev:'collaboration.public.exited', projectId:this.runtime.id });
						}
					},
				});
				if (startup.signal.aborted) { await tunnel.stop(); startup.signal.throwIfAborted(); }
				if (!tunnel.active()) throw collabFailure(503, '公网隧道在回连后退出，请重新开启');
				this.publicTunnel = tunnel;
				this.publicListener = listener;
				this.provisionProxy = provisionProxy;
				this.diag?.append({ ev:'collaboration.public.started', projectId:this.runtime.id });
				return this.info();
			} catch (error) {
				if (listener) await closeServer(listener.server);
				this.diag?.append({ ev:'collaboration.public.fail', projectId:this.runtime.id, code:error.code, message:error.message });
				throw error;
			} finally {
				this.publicStartup = null;
			}
		});
	}

	async stopPublic() {
		this.publicStartup?.abort();
		await this.toolInstall?.catch(()=>{});
		const { publicTunnel:tunnel, publicListener:listener } = this;
		this.publicTunnel = null;
		this.publicListener = null;
		await Promise.all([tunnel?.stop(), listener ? closeServer(listener.server) : undefined]);
	}

	async stopLan() {
		const server = this.server;
		this.server = null;
		if (server) await closeServer(server);
	}

	async stop() {
		this.publicStartup?.abort();
		await this.exclusive(() => Promise.all([this.stopLan(), this.stopPublic()]));
		this.invites.clear();
	}

	info() {
		const devices = this.db.prepare(`SELECT id, name, member_id AS memberId, role,
			expires_at AS expiresAt, revoked_at AS revokedAt, created_at AS createdAt
			FROM collab_devices ORDER BY created_at DESC`).all();
		return { workspaceMode:this.workspaceMode, url:this.url, publicUrl:this.publicTunnel?.url ?? '', projectId:this.runtime.id, addresses:localCollaborationAddresses(),
			devices, provisionProxy:this.provisionProxy ?? '', defaultProvisionProxy:DEFAULT_PROVISION_PROXY };
	}

	invite() {
		if (!this.url && !this.publicTunnel) throw collabFailure(409, '请先开启协作服务');
		const now = Date.now();
		for (const [key, expiry] of this.invites) if (expiry <= now) this.invites.delete(key);
		if (this.invites.size >= 20) throw collabFailure(429, '仍有未使用的邀请码，请稍后重试');
		const code = randomBytes(6).toString('hex');
		const expiresAt = now + 10 * MINUTE;
		this.invites.set(code, expiresAt);
		return { code, expiresAt, fingerprint:fingerprint(this.identity.public_key) };
	}

	async approve({ id, role = 'contributor', expiresAt = null }) {
		return this.exclusive(async () => {
			const device = this.db.prepare('SELECT * FROM collab_devices WHERE id = ?').get(String(id));
			if (!device || device.revoked_at !== null) throw collabFailure(404, '申请不存在或已撤销');
			if (!['contributor', 'reviewer'].includes(role) || (expiresAt !== null &&
				(!Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()))) throw collabFailure(400, '成员权限或到期时间无效');
			const memberId = `mem_collab_${device.id.replaceAll('-', '')}`;
			if (!this.service.state.members[memberId]) {
				await this.dispatch('member.add', { id: memberId, name: device.name, kind:'agent', role: '协作节点' });
			}
			this.db.prepare('UPDATE collab_devices SET member_id = ?, role = ?, expires_at = ? WHERE id = ?')
				.run(memberId, role, expiresAt, device.id);
			this.diag?.append({ ev:'collaboration.device.approved', projectId:this.runtime.id, memberId, role });
			return this.info();
		});
	}

	revoke(id) {
		return this.exclusive(async () => {
			const row = this.db.prepare('SELECT id, member_id FROM collab_devices WHERE id = ?').get(String(id));
			if (row) await this.removeDevice(row, 'revoked');
			return this.info();
		});
	}

	// Both paths run under exclusive(). Revoke before awaiting Git cleanup so
	// a concurrent download or queued claim cannot reuse the departing grant.
	async removeDevice({ id, member_id:memberId }, reason) {
		this.db.prepare('UPDATE collab_devices SET revoked_at = ? WHERE id = ? AND revoked_at IS NULL').run(Date.now(), id);
		const released = memberId ? await this.releaseUnsubmitted(new Set([memberId])) : 0;
		this.diag?.append({ev:'collaboration.device.'+reason, projectId:this.runtime.id, memberId, released});
		return { left:true, released };
	}

	async releaseUnsubmitted(memberIds) {
		let released = 0;
		let failure;
		for (const task of Object.values(this.service.state.tasks)) {
			if (task.tombstone || !memberIds.has(task.assigneeId)) continue;
			if (task.status !== 'in_progress' && !hasPreparedClaim(task)) continue;
			// Returned submissions also appear in progress. Keep their PR or
			// report and review history until a maintainer explicitly returns it.
			if (task.gitAttempt?.native || task.gitAttempt?.commit || (isReport(task) && task.submittedRevision)) continue;
			try {
				await this.returnIssue(task.id);
				released++;
			} catch (error) {
				this.diag?.append({ev:'collaboration.device.release.fail', projectId:this.runtime.id, taskId:task.id, code:error.code});
				failure ??= error;
			}
		}
		if (failure) throw failure;
		return released;
	}

	dispatch(type, payload, actor = owner, extra = {}) {
		return this.service.dispatch({ type, payload, actor, projectId: this.runtime.id, ...extra });
	}

	workspaceGit() {
		const current=this.service.gitWorkspaceFor(this.runtime.id);
		if (!this.remoteGit || this.remoteGit.workspacePath!==current?.workspacePath ||
			this.remoteGit.dataDir!==current?.dataDir) this.remoteGit=current;
		return this.remoteGit;
	}

	async refreshHead() {
		this.integrationHead = (await this.service.gitWorkspaceFor(this.runtime.id)?.integrationReady?.())?.head ?? null;
		return this.integrationHead;
	}

	issue(task) {
		const attempt = task.gitAttempt;
		const report = isReport(task);
		const record = report && task.submittedRevision && task.reportAttemptId
			? task.reportAttemptId + '/' + task.submittedRevision : attempt?.commit;
		const checks = record ? this.db.prepare(`SELECT kind, member_id AS memberId, note, at, submission
			FROM collab_reviews WHERE task_id = ? AND commit_id = ? ORDER BY at`).all(task.id, record) : [];
		const remote = report ? null : getUpstream(this);
		const upstream = this.integrationHead;
		const status = task.status === 'done' && attempt && attempt.state !== 'integrated' ? 'pending_acceptance' : task.status;
		const needsUpdate = Boolean(!remote && !attempt?.native && attempt?.base && upstream && upstream !== attempt.base
			&& ['pending_acceptance', 'in_progress'].includes(status) && attempt.state !== 'queued');
		return {
			id: task.id, number: task.number, title: task.title, body: task.resultDefinition, status,
			type:report ? 'report' : 'code', workspaceMode:this.workspaceMode,
			report:report && record ? {body:task.summary, evidence:task.evidence, checks:checks.map(({submission,...row})=>row)} : null,
			remote, native:attempt?.native ?? null, upstream, needsUpdate,
			revision: task.revision, updatedAt: Math.max(task.updatedAt,...checks.map(c=>c.at)), assigneeId: task.assigneeId, ownerId: task.ownerId, blockedBy: task.blockedBy,
			scope: task.writeScopes, checklist: task.qaChecklist, summary: task.summary,
			parentId: task.originRefs?.find(ref => ref.startsWith('collaboration-parent:'))?.slice('collaboration-parent:'.length) ?? null,
			direct: task.originRefs?.includes('collaboration-direct') ?? false,
			pr: attempt?.commit ? { branch: attempt.branch, commit:attempt.commit, base:attempt.base, draftHead:attempt.draftHead,
				state:attempt.state, integrationCommit:attempt.integrationCommit ?? null, integrationError:attempt.integrationError ?? null,
				checks:checks.flatMap(({submission, ...row}) => {
					const proof = submission ? JSON.parse(submission) : null;
					if (row.kind === 'approved' && !remote && !attempt.native && attempt.state !== 'integrated' &&
						(!proof || proof.attemptId !== attempt.id || proof.revision !== task.submittedRevision)) return [];
					return [{...row, ...(proof ? {items:proof.items} : {})}];
				}) } : null,
			base: attempt?.base ?? null,
			attemptId: attempt?.id ?? task.reportAttemptId ?? null,
			reviewNote: task.reopenedAt && task.reopenedAt >= (task.lastReview?.at ?? 0)
				? task.reopenReason || attempt?.integrationError : task.lastReview?.note ?? null,
		};
	}

	snapshot() {
		const tasks = Object.values(this.service.state.tasks).filter(task => !task.tombstone);
		const issues = tasks.map(task => this.issue(task)).sort((a,b)=>b.updatedAt-a.updatedAt || b.number-a.number);
		const reviews = this.db.prepare("SELECT DISTINCT task_id AS taskId, member_id AS memberId FROM collab_reviews WHERE kind IN ('approved','changes')").all();
		const people = contributions(issues, this.service.state.tasks, reviews, this.service.state.members);
		return { issues, people, remote:getUpstream(this), workspaceMode:this.workspaceMode };
	}

	async compare(id, commit, file = null) {
		const task = this.task(id);
		this.requireLocal(task);
		if (!isCommit(commit) || commit !== task.gitAttempt?.commit) throw collabFailure(409, '请重新选择当前 PR 提交');
		const git = this.service.gitWorkspaceFor(this.runtime.id);
		const base = task.gitAttempt.base;
		const args = ['--literal-pathspecs', 'diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--no-color'];
		const stats = await git.run(git.workspacePath, [...args, '--numstat', '-z', base, commit, '--']);
		const files = String(stats.stdout).split('\0').filter(Boolean).map(line => {
			const [added, removed, ...name] = line.split('\t');
			return { path:name.join('\t'), binary:added==='-', added:Number(added)||0, removed:Number(removed)||0 };
		});
		if (file != null && !files.some(item=>item.path===file)) throw collabFailure(400, '请选择此次变更中的文件');
		const { stdout } = await git.run(git.workspacePath, [...args, base, commit, '--', ...(file == null ? [] : [file])]);
		const text = String(stdout);
		return { commit, base, files, file, patch:text.slice(0, 65_536), truncated:text.length > 65_536 };
	}

	comments(id) {
		const { threads, members } = this.service.state;
		return (threads?.[id]?.entries ?? []).map(({ seq, authorId, body, at }) => ({
			seq, authorId, author:members[authorId]?.name, body, at,
		}));
	}

	task(id) {
		const task = this.service.state.tasks[String(id)];
		if (!task || task.tombstone) throw collabFailure(404, '问题不存在');
		return task;
	}

	async create({ title, body, parentId, blockedBy, scope = [], checklist = [], direct = false, type = 'code' }, actor, localKey) {
		requireUpstreamReady(this);
		if (!Array.isArray(scope) || scope.length > 64 || scope.some(item => typeof item !== 'string' || !pathScope.test(item))
			|| !Array.isArray(checklist) || checklist.some(item => typeof item !== 'string')) {
			throw collabFailure(400, '工作范围应是仓库相对文件或目录，验收条件应是文本列表');
		}
		const originRefs = [];
		if (localKey && actor.kind==='human') originRefs.push(localKey);
		if (!['code','report'].includes(type) || type === 'report' && (scope.length || direct)) {
			throw collabFailure(400,'纯调研只交正文和依据，不能同时要求修改仓库');
		}
		if (type === 'report') originRefs.push('collaboration-report');
		if (parentId) originRefs.push(`collaboration-parent:${this.task(parentId).id}`);
		if (direct) originRefs.push('collaboration-direct');
		const { task } = await this.dispatch('task.create', {
			title, resultDefinition: body, ownerId: HUMAN_ID, blockedBy, originRefs,
			writeScopes: scope.map(item => item.replace(/\/+$/, '')), qaChecklist: checklist,
		}, actor);
		return this.issue(task);
	}

	async claim(id, actor, request = {}) {
		const report = isReport(this.task(id));
		if (!report && getUpstream(this)) {
			const target = await refreshUpstream(this);
			if (request.base !== target.base || request.repoId !== target.repoId || request.branch !== target.branch) {
				throw collabFailure(409, '请先确认最新远端版本和任务分支权限');
			}
		}
		const fastClaim=this.workspaceMode==='remote' && !report && (!request.base || request.base===this.integrationHead) &&
			!this.task(id).gitAttempt && isCommit(this.integrationHead);
		if (!fastClaim) await this.refreshHead();
		let task = this.task(id);
		if (task.assigneeId === actor.memberId && task.status === 'in_progress') return this.issue(task);
		if (request.base && request.base!==this.integrationHead) throw collabFailure(409,'准备期间上游已更新，请重新领取，尚未占单');
		if (task.status !== 'pending' || (task.assigneeId && task.assigneeId !== actor.memberId)
			|| (task.gitAttempt && task.gitAttempt.memberId !== actor.memberId)) throw collabFailure(409, '这个问题已有执行者');
		if (!dependenciesDone(task, this.service.state.tasks)) throw collabFailure(409, '请等前置问题验收并合入后再认领');
		if (report) {
			const result = await this.dispatch('task.claim', { taskId:id, expectedRevision:task.revision }, actor);
			if (this.workspaceMode==='remote') this.db.prepare('INSERT OR IGNORE INTO collab_read_versions VALUES(?,?)')
				.run(result.task.reportAttemptId,this.integrationHead);
			return this.issue(result.task);
		}
		const git = this.service.gitWorkspaceFor(this.runtime.id);
		if (!task.gitAttempt) {
			let attempt;
			if (this.workspaceMode==='remote') {
				const reserve=base=>prepareRemote(git,{id:'att_'+randomUUID().replaceAll('-',''),base,verifyIntegration:true});
				const seen=this.integrationHead;
				try { attempt=await reserve(seen); }
				catch (error) {
					const current=await this.refreshHead();
					if (!fastClaim || !current || seen===current) throw error;
					if (request.base) throw collabFailure(409,'准备期间上游已更新，请重新领取，尚未占单');
					attempt=await reserve(current);
				}
			} else attempt=await git.prepareAttempt({taskNumber:task.number});
			try {
				task = await this.service.prepareGitAttempt({
					projectId: this.runtime.id, taskId: task.id, memberId: actor.memberId, attempt: { ...attempt, createdAt: Date.now() },
				});
			} catch (error) {
				if (attempt.worktree) await git.removeWorktree(attempt.worktree);
				else await git.run(git.workspacePath,['update-ref','-d',attempt.branch,attempt.base]).catch(()=>{});
				throw error;
			}
		}
		const sessionId = `collaboration:${actor.memberId}`;
		task = await this.service.recordGitAttemptSession({
			projectId: this.runtime.id, taskId: task.id, attemptId:task.gitAttempt.id, sessionId,
		});
		const result = await this.dispatch('task.claim', { taskId:id, expectedRevision:task.revision }, actor, { sessionId });
		return this.issue(result.task);
	}

	requireLocal(task) {
		if (isReport(task)) throw collabFailure(409, '调研单只收报告，无需提交代码或合并');
		if (getUpstream(this) || task?.gitAttempt?.native) throw collabFailure(409, '请在原仓库中查看和处理 PR');
	}

	async submitReport(id, {attemptId,revision,body,evidence}, actor) {
		const task = this.task(id);
		if (!isReport(task) || task.gitAttempt) throw collabFailure(409,'代码任务必须通过 Git 交付');
		if (task.assigneeId !== actor.memberId) throw collabFailure(403,'只有本轮执行方能交付报告');
		if (!attemptId || attemptId !== task.reportAttemptId || revision !== task.revision || task.status !== 'in_progress') {
			throw collabFailure(409,'本轮调研已更新，请同步后交付');
		}
		if (typeof body !== 'string' || !body.trim() || !Array.isArray(evidence) || !evidence.length ||
			evidence.some(item=>typeof item !== 'string' || !item.trim() || item.trim() === body.trim())) {
			throw collabFailure(400,'请分别提供调研正文和可复核依据');
		}
		// Report citations are prose, never paths or commands for the hub to open.
		const result = await this.dispatch('task.submit', {taskId:id,expectedRevision:revision,summary:body,
			evidence:evidence.map(item=>'调研依据 · '+item.trim().replace(/[\r\n]+/g,' '))},actor);
		this.diag?.append({ev:'collaboration.report.received',taskId:id,revision});
		return this.issue(result.task);
	}

	async workspace(req, action, input) {
		if (this.workspaceMode!=='remote' || getUpstream(this)) throw collabFailure(409,'该项目没有启用远程工作区');
		const {taskId:id,attemptId}=input;
		const git=this.workspaceGit();
		const check=()=>{
			const device=this.device(req);
			if (this.service.state.projects[this.runtime.id]?.status==='archived') throw collabFailure(410,'中枢已归档');
			const task=this.task(id);
			if (task.assigneeId!==device.member_id) throw collabFailure(403,'只能访问自己认领的工作区');
			if (!attemptId || attemptId!==(task.gitAttempt?.id ?? task.reportAttemptId) ||
				!['in_progress','pending_acceptance'].includes(task.status)) throw collabFailure(409,'认领已变化，请刷新后重试');
			if (action==='write' && (task.status!=='in_progress' || task.gitAttempt?.mode!=='remote')) {
				throw collabFailure(403,'当前版本只读，不能继续修改');
			}
			return task;
		};
		const task=check();
		if (input.revision!=null && input.revision!==task.revision) throw collabFailure(409,'任务已变化，请刷新后重试');
		const guard=async()=>{
			if (action==='write' && input.upstream!=null && await this.refreshHead()!==input.upstream) {
				throw collabFailure(409,'共享版本已更新，请先核对再修改');
			}
			if (check().revision!==task.revision) throw collabFailure(409,'任务版本已变化，请刷新后重试');
		};
		const publish=callback=>this.exclusive(callback);
		let attempt=task.gitAttempt;
		if (isReport(task)) {
			const row=this.db.prepare('SELECT snapshot FROM collab_read_versions WHERE attempt_id=?').get(attemptId);
			if (!row || action!=='read') throw collabFailure(403,'调研任务只读');
			attempt={base:row.snapshot,mode:'readonly'};
		} else if (attempt?.mode!=='remote') throw collabFailure(409,'任务尚未切换到远程工作区');
		if (input.source==='upstream') {
			if (action!=='read' || isReport(task)) throw collabFailure(403,'上游仅允许查看');
			const base=await this.refreshHead();
			if (!base || input.head!==base) throw collabFailure(409,'上游版本已变化，请重新比较');
			attempt={mode:'readonly',base};
		}
		const result=action==='write'
			? await workspaceWrite(git,attempt,input,{writeScopes:task.writeScopes,guard,publish})
			: await workspaceRead(git,attempt,input);
		await guard();
		this.diag?.append({ev:'collaboration.workspace.'+action,taskId:id,attemptId,op:input.op,head:result.head});
		return result;
	}

	async submitWorkspace(req,id,input) {
		const actor={kind:'agent',memberId:this.device(req).member_id};
		const task=this.task(id);
		const attempt=task.gitAttempt;
		if (!attempt || attempt.mode!=='remote' || attempt.id!==input.attemptId || task.assigneeId!==actor.memberId) {
			throw collabFailure(403,'需要本轮工作区的认领者提交');
		}
		if (!isCommit(input.head)) throw collabFailure(409,'请先查看要提交的草稿版本');
		const base=await this.refreshHead();
		if ((task.status==='done' || task.status==='pending_acceptance' && attempt.base===base) && attempt.commit &&
			[attempt.requestedHead,attempt.draftHead].includes(input.head)) return this.issue(task);
		const guard=()=>{
			this.device(req);
			const current=this.task(id);
			if (this.service.state.projects[this.runtime.id]?.status==='archived' || current.revision!==input.revision ||
				current.gitAttempt?.id!==attempt.id || current.assigneeId!==actor.memberId ||
				!(current.status==='in_progress' || current.status==='pending_acceptance' && attempt.base!==base)) {
				throw collabFailure(409,'交付状态或认领已变化，请刷新后重试');
			}
		};
		guard();
		const git=this.workspaceGit();
		let candidate;
		try {
			candidate=await remoteCandidate(git,attempt,{head:input.head,base,guard,
				resumeFrozen:task.status==='pending_acceptance',
				writeScopes:task.writeScopes,resolveBase:input.resolveBase,resolutions:input.resolutions,
				publish:callback=>this.exclusive(callback)});
		} catch(error) {
			if (error.conflicts && task.status==='pending_acceptance') {
				await this.exclusive(async()=>{
					guard();
					await this.dispatch('task.request_changes',{taskId:id,expectedRevision:task.revision,note:'上游有冲突，保留原稿，请核对后再提交'});
				});
			}
			throw error;
		}
		const check=await this.checkDelivery(git,base,candidate.commit);
		return this.exclusive(async()=>{
			guard();
			return this.submit(id,null,{...input,base,commit:candidate.commit},actor,
				{draftHead:candidate.head,requestedHead:input.head,guard,check});
		});
	}

	async checkDelivery(git,base,head) {
		try {
			await git.run(git.workspacePath, ['diff', '--check', base, head, '--']);
			return { kind:'check_passed', note:'git diff --check 通过' };
		} catch (error) {
			return { kind:'check_failed', note:String(error.stdout || 'git diff --check 未通过').slice(0, 4000) };
		}
	}

	async submit(id, bytes, { attemptId, commit, base, revision, summary, verification }, actor, remote) {
		// The final task.submit validates draft, frozen commit and upstream in
		// one Git call. Refresh early only before changing an existing PR.
		const upstream = remote && this.task(id).status==='in_progress' ? this.integrationHead : await this.refreshHead();
		let task = this.task(id);
		this.requireLocal(task);
		const attempt = task.gitAttempt;
		if (task.assigneeId !== actor.memberId || !attempt) throw collabFailure(403, '只有当前认领者可以交付');
		if (attempt.id !== attemptId) throw collabFailure(409, '这次认领已结束，请使用当前任务分支');
		if (attempt.commit === commit && ['pending_acceptance', 'done'].includes(task.status)) return this.issue(task);
		if (revision !== task.revision) throw collabFailure(409, '任务已更新，请先同步评审意见');
		if (!isCommit(base) || base !== upstream) throw collabFailure(409, '上游已更新，请同步最新版并复验后再交付');
		const replacing = task.status === 'pending_acceptance' && base !== attempt.base;
		if (task.status !== 'in_progress' && !replacing) throw collabFailure(409, '请先结束当前轮评审');
		const git = this.service.gitWorkspaceFor(this.runtime.id);
		const receive=async head => {
			if (!remote) await verifyDelivery(git, { base, commit:head, writeScopes:task.writeScopes });
			const check=remote?.check ?? await this.checkDelivery(git,base,head);
			if (!remote && await this.refreshHead() !== base) throw collabFailure(409, '上游在接收期间已更新，请重新同步');
			remote?.guard();
			if (replacing) {
				({task} = await this.dispatch('task.request_changes', {
					taskId:id, note:'上游已更新，复验新版提交', expectedRevision:task.revision,
				}));
			}
			if (!remote) await git.run(attempt.worktree, ['reset', '--hard', head]);
			// Persist the immutable candidate's checks first. A crash can leave
			// unused evidence, never a published PR with no check to review.
			this.db.prepare("DELETE FROM collab_reviews WHERE task_id = ? AND commit_id = ? AND kind IN ('approved','check_passed','check_failed','participant')")
				.run(id, head);
			this.recordReview(id, head, 'system', check.kind, check.note);
			// A peer can explain its local verification. It cannot certify our checks.
			if (typeof verification === 'string' && verification.trim()) this.recordReview(id, head, actor.memberId, 'participant', verification);
			const result = await this.dispatch('task.submit', {
				taskId:id, expectedRevision:task.revision, summary:String(summary || '提交 Git 变更').slice(0, 8000),
				evidence:[`Git 提交 ${head}`, check.note],
			}, actor, { collaborationSubmission:{base,head,draftHead:remote?.draftHead,requestedHead:remote?.requestedHead} });
			this.diag?.append({ev:'collaboration.pr.received', taskId:id, commit:head, base, check:check.kind});
			return this.issue(result.task);
		};
		return remote ? receive(commit) : importCommit(git, bytes, commit, receive);
	}

	async returnIssue(id, actor = owner) {
		let task = this.task(id);
		if (task.gitAttempt?.native) {
			if (actor.kind!=='human' || task.gitAttempt.native.state!=='closed' ||
				(await syncUpstreamPR(this,id)).native.state!=='closed') {
				throw collabFailure(409,'仅维护者可在原变更确认关闭后退回待领');
			}
			task=this.task(id);
		}
		await this.dispatch('task.release', { taskId:id, expectedRevision:task.revision }, actor, { collaborationRelease:true });
		if (task.gitAttempt?.worktree) await this.service.gitWorkspaceFor(this.runtime.id).removeWorktree(task.gitAttempt.worktree);
		return this.issue(this.task(id));
	}

	recordReview(taskId, commit, memberId, kind, note, submission = null) {
		this.db.prepare('INSERT OR REPLACE INTO collab_reviews (task_id, commit_id, member_id, kind, note, at, submission) VALUES (?, ?, ?, ?, ?, ?, ?)')
			.run(taskId, commit, memberId, kind, String(note ?? '').slice(0, 8000), Date.now(), submission && JSON.stringify(submission));
	}

	async review(id, { commit, attemptId, revision, decision, note, checks = [] }, actor) {
		const task = this.task(id);
		const report = isReport(task);
		if (!report) this.requireLocal(task);
		if (task.status !== 'pending_acceptance' || task.revision !== revision || !attemptId ||
			(report ? task.reportAttemptId !== attemptId || !task.summary || !task.evidence?.length || commit != null
				: !isCommit(commit) || task.gitAttempt?.commit !== commit || task.gitAttempt.id !== attemptId)) {
			throw collabFailure(409, '交付已经变化，请重新查看后评审');
		}
		if (task.claimHistory.includes(actor.memberId)) throw collabFailure(403, '执行过此问题的成员不能评审其交付');
		const record = report ? attemptId+'/'+task.submittedRevision : commit;
		if (decision === 'changes') {
			await this.dispatch('task.request_changes', { taskId:id, note, expectedRevision:task.revision }, actor, { collaborationReview:true });
			this.db.prepare("DELETE FROM collab_reviews WHERE task_id = ? AND commit_id = ? AND kind = 'approved'").run(id, record);
		} else if (decision === 'approve') {
			if (!Array.isArray(checks) || checks.length !== task.qaChecklist.length ||
				checks.some((row,index) => row?.item !== task.qaChecklist[index] || row.passed !== true)) {
				throw collabFailure(409, '请按清单逐项复核后再批准');
			}
			if (report) {
				await this.dispatch('task.accept', {taskId:id,expectedRevision:revision,note,confirmed:true,checks}, actor,
					{collaborationReview:true,collaborationMerge:true});
			} else {
				if (await this.refreshHead() !== task.gitAttempt.base) throw collabFailure(409, '上游已更新，请等待执行方同步并复验');
				if (!this.issue(task).pr.checks.some(row => row.kind === 'check_passed')) throw collabFailure(409, '请先解决检查失败项');
			}
		} else throw collabFailure(400, '请选择通过或退回');
		this.recordReview(id, record, actor.memberId, decision === 'approve' ? 'approved' : 'changes', note,
			{attemptId, revision:task.submittedRevision, items:decision === 'approve' ? checks.map(({item,passed})=>({item,passed})) : []});
		this.diag?.append({ev:'collaboration.pr.review', taskId:id, commit, decision});
		return this.issue(this.task(id));
	}

	async merge(id, { commit, revision, attemptId }, { wait = true } = {}) {
		const upstream = await this.refreshHead();
		const task = this.task(id);
		this.requireLocal(task);
		if (!isCommit(commit) || task.gitAttempt?.commit !== commit || task.gitAttempt.id !== attemptId) throw collabFailure(409, 'PR 评审版本已变化');
		if (task.gitAttempt.state === 'integrated') return this.issue(task);
		if (task.gitAttempt.state === 'integration_failed') throw collabFailure(409, task.gitAttempt.integrationError ?? '合入检查未通过，请重新打开问题');
		if (task.gitAttempt.state !== 'queued') {
			if (task.status !== 'pending_acceptance' || revision !== task.revision) throw collabFailure(409, 'PR 评审版本已变化');
			if (upstream !== task.gitAttempt.base) throw collabFailure(409, '上游已更新，请等待执行方同步并复验');
			const checks = this.issue(task).pr.checks;
			const approval = checks.find(row => row.kind === 'approved' && !task.claimHistory.includes(row.memberId));
			if (!approval || !checks.some(row => row.kind === 'check_passed')) throw collabFailure(409, '此提交需要通过检查和独立评审');
			await this.dispatch('task.accept', {
				taskId:id, expectedRevision:task.revision, confirmed:true, checks:approval.items,
			}, owner, { collaborationMerge:true });
		} else {
			this.service.queueGitIntegration(this.runtime.id, id);
		}
		if (wait) {
			await this.service.waitForGitIntegration();
			await this.refreshHead();
		}
		return this.issue(this.task(id));
	}

	async reopen(id, {commit, attemptId, revision, reason}) {
		const task = this.task(id);
		this.requireLocal(task);
		if (task.gitAttempt?.state !== 'integration_failed' || task.gitAttempt.commit !== commit ||
			task.gitAttempt.id !== attemptId || task.revision !== revision) throw collabFailure(409, 'PR 已变化，请刷新合入状态');
		await this.dispatch('task.reopen', {taskId:id, expectedRevision:revision, reason:reason || task.gitAttempt.integrationError});
		this.db.prepare("DELETE FROM collab_reviews WHERE task_id = ? AND commit_id = ? AND kind = 'approved'").run(id, commit);
		return this.issue(this.task(id));
	}

	async release({ name, commit }) {
		if (!/^[0-9A-Za-z][0-9A-Za-z._-]{0,80}$/.test(name ?? '') || !isCommit(commit)) throw collabFailure(400, '版本名或提交号无效');
		const git = this.service.gitWorkspaceFor(this.runtime.id);
		if (!await git.integrationContains(commit)) throw collabFailure(409, '请选择中心集成分支上的提交');
		await git.run(git.workspacePath, ['tag', '--', name, commit]);
		return { name, commit };
	}

	deviceRecord(req) {
		const credential = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
		return credential && this.db.prepare('SELECT * FROM collab_devices WHERE credential_hash = ?').get(digest(credential));
	}

	device(req, allowPending = false) {
		const row = this.deviceRecord(req);
		requireActiveDevice(row);
		if (!allowPending && !row.member_id) throw collabFailure(403, '等待发起人批准此设备');
		return row;
	}

	async handle(req, res, gateway) {
		try {
			if (this.service.state.projects[this.runtime.id]?.status === 'archived') throw collabFailure(410, '协作项目已归档');
			const url = new URL(req.url, 'http://local');
			const route = url.pathname;
			const method = req.method;
			const post = async () => JSON.parse((await bodyOf(req, 64 * 1024)).toString('utf8') || '{}');
			if (method === 'GET' && route === '/v1/identity') {
				const nonce = url.searchParams.get('nonce') ?? '';
				if (!tokenPattern.test(nonce)) throw collabFailure(400, '无效的中心身份请求');
				const proof = sign(null, Buffer.from(identityMessage(this.runtime.id, nonce, gateway?.config)), this.identity.private_key).toString('base64');
				return json(res, { id:this.runtime.id, key:this.identity.public_key, proof, ...(gateway ? { ohttp:gateway.config } : {}) });
			}
			if (gateway) {
				if (route !== '/v1/exchange') throw collabFailure(404, '仅接受加密协作请求，请更新参与端');
				return await gateway.exchange(req, res, bodyOf);
			}
			if (method === 'POST' && route === '/v1/join') {
				const { code, name, credential } = await post();
				if (!tokenPattern.test(credential ?? '') || !invitePattern.test(code ?? '') || typeof name !== 'string' || !name.trim() || name.length > 80) {
					throw collabFailure(400, '邀请码或设备资料不正确');
				}
				const deviceId = await this.exclusive(() => {
					const hash = digest(credential);
					const existing = this.db.prepare('SELECT id, revoked_at, expires_at FROM collab_devices WHERE credential_hash = ?').get(hash);
					if (existing) {
						requireActiveDevice(existing);
						return existing.id;
					}
					if ((this.invites.get(code) ?? 0) <= Date.now()) throw collabFailure(403, '邀请码已使用或过期');
					const id = randomUUID();
					this.db.prepare('INSERT INTO collab_devices (id,name,credential_hash,created_at) VALUES (?,?,?,?)')
						.run(id, name.trim(), hash, Date.now());
					this.invites.delete(code);
					return id;
				});
				return json(res, { id:deviceId, projectName:this.service.state.projects[this.runtime.id].name });
			}
			if (method === 'GET' && route === '/v1/device') {
				const row = this.device(req, true);
				return json(res, { id:row.id, approved:Boolean(row.member_id), role:row.role, memberId:row.member_id,
					projectName:this.service.state.projects[this.runtime.id].name, expiresAt:row.expires_at });
			}
			if (method === 'POST' && route === '/v1/leave') {
				await post();
				return json(res, await this.exclusive(async () => {
					const row = this.deviceRecord(req);
					if (row?.member_id && (row.revoked_at !== null || deviceExpired(row))) {
						await this.releaseUnsubmitted(new Set([row.member_id]));
					}
					requireActiveDevice(row);
					return this.removeDevice(row, 'left');
				}));
			}
			const row = this.device(req);
			const actor = { kind:'agent', memberId:row.member_id };
			if (method==='POST' && (route==='/v1/workspace/read' || route==='/v1/workspace/write')) {
				const input=JSON.parse((await bodyOf(req,TRANSFER_CHUNK)).toString('utf8'));
				if (!input || typeof input.op!=='string') throw collabFailure(400,'请选择工作区操作');
				return json(res,await this.workspace(req,route.endsWith('/read')?'read':'write',input));
			}
			if (method === 'GET' && route === '/v1/baseline') {
				if (this.workspaceMode==='remote') throw collabFailure(403,'远程工作区不提供整库下载，请更新参与端');
				const git = this.service.gitWorkspaceFor(this.runtime.id);
				const commit = url.searchParams.get('commit');
				const taskId = url.searchParams.get('taskId');
				const task = taskId && this.task(taskId);
				this.requireLocal(task);
				const assigned = task && task.assigneeId === actor.memberId && commit === task.gitAttempt?.base;
				if (!assigned && commit !== await this.refreshHead()) {
					throw collabFailure(409, '目标版本已更新，请同步任务后继续');
				}
				const result = await serveBaseline(git,url.searchParams,actor.memberId);
				this.device(req);
				if (!Buffer.isBuffer(result)) return json(res,result);
				res.writeHead(200, { 'content-type':'application/octet-stream', 'cache-control':'no-store' });
				return res.end(result);
			}
			if (method === 'GET' && route === '/v1/issues') {
				const head = await (this.listHead ??= this.refreshHead().finally(()=>{this.listHead=null;}));
				this.device(req);
				return json(res, { name:this.service.state.projects[this.runtime.id].name, head, ...this.snapshot() });
			}
			if (method === 'POST' && route === '/v1/issues') {
				const input = await post();
				return json(res, await this.exclusive(() => {
					this.device(req);
					return this.create(input, actor);
				}), 201);
			}
			if (method === 'POST' && route === '/v1/pulls') {
				this.requireLocal();
				const input = await post();
				return json(res, await this.exclusive(async () => {
					this.device(req);
					const draft = await this.create({ ...input, direct:true }, actor);
					return this.claim(draft.id, actor);
				}), 201);
			}
			const match = /^\/v1\/issues\/([A-Za-z0-9_]+)(?:\/(claim|return|transfer|submit|report|native|review|comments|compare))?$/.exec(route);
			if (!match) throw collabFailure(404, '接口不存在');
			const [, id, action] = match;
			const task = this.task(id);
			if (method === 'GET' && !action) {
				await this.refreshHead();
				this.device(req);
				return json(res, this.issue(this.task(id)));
			}
			if (method === 'GET' && action === 'compare') {
				const comparison = await this.compare(id, url.searchParams.get('commit'), url.searchParams.get('file'));
				this.device(req);
				return json(res, comparison);
			}
			if (method === 'GET' && action === 'comments') return json(res, this.comments(id));
			if (action === 'transfer' && ['GET','POST'].includes(method)) {
				if (this.workspaceMode==='remote') throw collabFailure(403,'请使用远程工作区提交修改');
				this.requireLocal(task);
				const block = method === 'POST' ? await bodyOf(req,TRANSFER_CHUNK) : null;
				if (!block && task.gitAttempt?.id === url.searchParams.get('attempt') &&
					task.gitAttempt?.commit === url.searchParams.get('commit') && task.assigneeId === actor.memberId &&
					['pending_acceptance','done'].includes(task.status)) return json(res, { issue:this.issue(task) });
				return json(res, await acceptDeliveryBlock(this.service.gitWorkspaceFor(this.runtime.id),
					this.task(id),this.device(req).member_id,Object.fromEntries(url.searchParams),block));
			}
			if (method !== 'POST') throw collabFailure(404, '接口不存在');
			if (action === 'submit') {
				this.requireLocal(task);
				const input = await post();
				if (this.workspaceMode==='remote') return json(res,await this.submitWorkspace(req,id,input));
				const params = { attempt:input.attemptId,commit:input.commit,sha256:input.transfer?.sha256,size:input.transfer?.size };
				const received = await acceptDeliveryBlock(this.service.gitWorkspaceFor(this.runtime.id),task,actor.memberId,params,null,
					bytes=>this.exclusive(()=>{ this.device(req); return this.submit(id,bytes,input,actor); }));
				return json(res, received);
			}
			const input = await post();
			const result = await this.exclusive(() => {
				const active = this.device(req);
				if (action === 'claim') return this.claim(id, actor, input);
				if (action === 'report') return this.submitReport(id,input,actor);
				if (action === 'native') return syncUpstreamPR(this, id, input, actor);
				if (action === 'return') return this.returnIssue(id, actor);
				if (action === 'review' && active.role === 'reviewer') return this.review(id, input, actor);
				if (action === 'comments') return this.dispatch('thread.post', { taskId:id, body:input.body }, actor);
				throw collabFailure(403, '没有执行该操作的权限');
			});
			return json(res, result);
		} catch (error) {
			const status = error.status ?? ({ E_NOT_FOUND:404, E_UNAUTHORIZED:403, E_CONFLICT:409, E_INVALID_STATE:409,
				E_ALREADY_CLAIMED:409, E_NOT_ELIGIBLE:409, E_BLOCKED:409, E_INVALID_ARGUMENT:400 }[error.code]) ?? (error instanceof SyntaxError ? 400 : 500);
			if (status >= 500) this.diag?.append({ ev:'collaboration.request.fail', projectId:this.runtime.id, message:error.message });
			if (!res.headersSent) json(res, { error:{ code:error.code ?? 'E_COLLABORATION',
				...(status===409 && Array.isArray(error.conflicts) ? {conflicts:error.conflicts} : {}),
				message:status >= 500 ? '协作操作失败，请查阅中心诊断日志' : error.message } }, status);
		}
	}
}
