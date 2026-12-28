/**
 * Fixed Git baselines and incremental deliveries over the encrypted collaboration API.
 * Only a block, never an entire pack, needs to fit into an OHTTP envelope.
 */
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, lstat, mkdir, open, readFile, readdir, realpath, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { basename, join, relative } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { GitWorkspaceManager } from './git-workspace.js';
import { checkSharedTree, collabFailure, exportCommit, isCommit, LocalTransfer, TRANSFER_CHUNK } from './collaboration-git.js';

const key = value => createHash('sha256').update(value).digest('hex');
const digestPattern = /^[a-f0-9]{64}$/;
const finiteSize = value => Number.isSafeInteger(value) && value >= 0;
const ensure = path => mkdir(path, { recursive:true, mode:0o700 });
const statSize = file => stat(file).then(s => s.size, e => { if (e.code !== 'ENOENT') throw e; return 0; });
const cacheDir = (dataDir,centerId,credential) => join(dataDir,'collaboration-cache',key(centerId+'/'+credential));
const locks = new Map();
async function exclusive(path, fn) {
	const pending = (locks.get(path) ?? Promise.resolve()).then(fn, fn);
	locks.set(path, pending);
	try { return await pending; }
	finally { if (locks.get(path) === pending) locks.delete(path); }
}

// Only our own data subdirectories can be pruned. Never traverse a Windows
// junction or a symlink to a checkout outside this plugin's private state.
async function privateDir(dataDir,dir) {
	const path = relative(dataDir,dir);
	if (!path || path.startsWith('..')) return false;
	const [root,actual] = await Promise.all([realpath(dataDir),realpath(dir)]);
	return join(root,path) === actual && !(await lstat(dir)).isSymbolicLink();
}

/** Call only after the new workspace and undo entry are durably saved. */
export async function discardBaseline(dataDir, centerId, center, generation, diag) {
	if (typeof generation!=='string' || [center.workspace?.generation,center.previous?.generation,center.pendingReset].includes(generation)) return;
	const dir = cacheDir(dataDir,centerId,center.credential+generation);
	await exclusive(dir,async()=>{
		try {
			if (!await privateDir(dataDir,dir) || await readFile(join(dir,'.managed'),'utf8')!==basename(dir)) return;
			await rm(dir,{recursive:true,force:true,maxRetries:3});
			diag?.append({ev:'collaboration.cache.removed',centerId});
		} catch (error) {
			if (error.code!=='ENOENT') diag?.append({ev:'collaboration.cache.cleanup.fail',centerId,code:error.code});
		}
	});
}

// Temporary transfer files, including abandoned partials, may be regenerated.
// Never evict the verified Git object store, current transfer or undo state.
const obsolete = 7 * 24 * 60 * 60 * 1000;
// The tiny .seen receipts authorize a prior tree for a delta; deleting one
// between the manifest and its first block would change the requested pack.
const generated = /^([a-f0-9]{40,64}(?:-[a-f0-9]{0,64})?\.(?:pack|bundle|partial))(?:\.json|\.[a-f0-9-]{36}(?:\.shallow)?)?$/;
const swept = new Map();
async function pruneTransfers(dataDir,dir,current) {
	const now=Date.now();
	if ((swept.get(dir) ?? 0)>now || !await privateDir(dataDir,dir)) return;
	if (swept.size>=128) swept.delete(swept.keys().next().value);
	swept.set(dir,now+3_600_000);
	for(const item of await readdir(dir,{withFileTypes:true})) {
		const base=item.isFile() && generated.exec(item.name)?.[1];
		if(!base || base===current || locks.has(join(dir,base))) continue;
		const file=join(dir,item.name);
		await exclusive(join(dir,base),async()=>{
			const info=await lstat(file).catch(()=>null);
			if(info?.isFile() && now-info.mtimeMs>obsolete) await rm(file,{force:true}).catch(()=>{});
		});
	}
}

async function renew(file) {
	const now = new Date();
	await Promise.all([file,file+'.json'].map(name => utimes(name,now,now)));
}

async function digest(file) {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(file)) hash.update(chunk);
	return hash.digest('hex');
}

async function readBlock(file, offset, size) {
	if (!finiteSize(offset) || offset >= size) throw collabFailure(416, '传输位置无效');
	const handle = await open(file, 'r');
	try {
		const bytes = Buffer.allocUnsafe(Math.min(TRANSFER_CHUNK, size - offset));
		const { bytesRead } = await handle.read(bytes, 0, bytes.length, offset);
		if (!bytesRead) throw collabFailure(409, '文件已变化，请重新同步');
		return bytes.subarray(0, bytesRead);
	} finally { await handle.close(); }
}

// Reuse the exact compressed bytes on retry, including across a restart. A manifest
// is written last, so interrupted generations can never be advertised as complete.
async function artifact(file, generate) {
	const manifest = file + '.json';
	try {
		const info = JSON.parse(await readFile(manifest, 'utf8'));
		if (info.size > 0 && info.size === await statSize(file) && digestPattern.test(info.sha256)) return info;
	} catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
	const tmp = file + '.' + randomUUID();
	try {
		await generate(tmp);
		const info = { size:await statSize(tmp), sha256:await digest(tmp) };
		await rename(tmp, file);
		await writeFile(manifest, JSON.stringify(info), { mode:0o600 });
		return info;
	} finally { await rm(tmp, { force:true }); }
}

// Git's shallow boundary preserves the real commit ID while preventing traversal
// of parents. --revs excludes a previously fetched tree, not its ancestors.
async function pipeGit(cwd, args, { input, output, signal }) {
	const child = spawn('git', args, {
		cwd, windowsHide:true, signal, env:{ ...process.env, GIT_NO_LAZY_FETCH:'1', GIT_NO_REPLACE_OBJECTS:'1' },
		stdio:['pipe','pipe','pipe'],
	});
	let stderr = '';
	child.stderr.setEncoding('utf8').on('data', s => { stderr = (stderr+s).slice(-1000); });
	const done = new Promise((resolve,reject) => {
		child.once('error',reject);
		child.once('close', code => code === 0 ? resolve() : reject(new Error(stderr || 'Git 传输失败')));
	});
	if (!output) child.stdout.resume();
	try {
		await Promise.all([done, pipeline(input, child.stdin, { signal }),
			output && pipeline(child.stdout, createWriteStream(output,{ flags:'wx', mode:0o600 }),{ signal })]);
	} catch (error) {
		child.kill();
		throw error;
	}
}

async function packBaseline(git, file, commit, have) {
	const boundary = file + '.shallow';
	try {
		await writeFile(boundary, commit+'\n', { flag:'wx', mode:0o600 });
		// Shallow commits have no common history in this walk. Excluding the
		// commit alone would therefore resend unchanged files. Exclude its tree.
		await pipeGit(git.workspacePath, ['--shallow-file',boundary,'pack-objects','--stdout','--revs'],
			{ input:[commit+'\n'+(have ? '^'+have+'^{tree}\n' : '')], output:file });
	} finally { await rm(boundary,{ force:true }); }
}

export async function serveBaseline(git, params, memberId) {
	const commit = params.get('commit');
	const have = params.get('have');
	if (!isCommit(commit) || have && (!isCommit(have) || have.length !== commit.length || have === commit)) {
		throw collabFailure(400, '基线提交无效');
	}
	if (params.get('probe') === '1') return { commit };
	const dir = join(git.dataDir,'git','published');
	await ensure(dir);
	// Only an already authorised baseline for this device may be used as a delta base.
	const receipt = sha => join(dir,key(memberId)+'-'+sha+'.seen');
	const prior = have && await statSize(receipt(have)) ? have : '';
	const file = join(dir,commit+'-'+prior+'.pack');
	return exclusive(file, async () => {
		const meta = await artifact(file, async temp => {
			await checkSharedTree(git,commit);
			await packBaseline(git,temp,commit,prior);
		});
		if (!params.has('offset')) {
			await renew(file);
			await pruneTransfers(git.dataDir,dir,basename(file));
			await writeFile(receipt(commit),'1',{ mode:0o600 });
			return { ...meta, commit };
		}
		if (params.get('sha256') !== meta.sha256) throw collabFailure(409,'缓存包已更新，请继续同步');
		return readBlock(file, Number(params.get('offset')), meta.size);
	});
}

async function download(call, request, dataDir, dir, commit, progress, signal) {
	const meta = await call(request, { signal, timeout:300_000 });
	if (meta.commit !== commit || !finiteSize(meta.size) || !meta.size || !digestPattern.test(meta.sha256)) {
		throw collabFailure(400, '基线包信息不完整');
	}
	const file = join(dir,meta.sha256+'.partial');
	await pruneTransfers(dataDir,dir,basename(file));
	let offset = await statSize(file);
	progress?.({ phase:'downloading', received:offset, total:meta.size, reused:offset });
	while (offset < meta.size) {
		signal?.throwIfAborted();
		const chunk = await call(request+'&sha256='+meta.sha256+'&offset='+offset,{ binary:true, signal });
		if (!chunk?.length || chunk.length > TRANSFER_CHUNK || offset+chunk.length > meta.size) {
			throw collabFailure(409,'基线分块不完整，请继续同步');
		}
		await appendFile(file,chunk,{ mode:0o600 });
		offset += chunk.length;
		progress?.({ phase:'downloading', received:offset, total:meta.size });
	}
	progress?.({phase:'verifying', received:offset, total:meta.size});
	if (offset !== meta.size || await digest(file) !== meta.sha256) {
		await rm(file,{ force:true });
		throw collabFailure(409,'基线包校验失败，请重新同步');
	}
	return file;
}

const refFor = commit => 'refs/heads/baseline/'+commit;
async function cached(repo, ref) {
	try {
		const { stdout } = await repo.run(repo.workspacePath,['rev-parse','--verify',ref+'^{commit}']);
		return stdout.trim();
	} catch { return null; }
}

/** Populate a per-grant object store. No checkout or branch switch in the caller's workspace. */
export async function fetchBaseline({ git, dataDir, centerId, credential, call, commit, taskId, progress, signal }) {
	if (!isCommit(commit) || !centerId || !credential) throw collabFailure(400,'缺少版本或设备授权');
	const dir = cacheDir(dataDir,centerId,credential);
	const root = join(dir,'source.git');
	const cache = new GitWorkspaceManager({ workspacePath:root, dataDir:dir, projectId:centerId });
	const params = new URLSearchParams({commit,...(taskId?{taskId}:{})});
	const request = '/v1/baseline?'+params;
	const ref = refFor(commit);
	return exclusive(dir,async () => {
		signal?.throwIfAborted();
		for (const path of [join(dataDir,'collaboration-cache'),dir,root]) {
			await ensure(path);
			if (!await privateDir(dataDir,path)) throw collabFailure(409,'工作区缓存路径无效，请重置');
		}
		await writeFile(join(dir,'.managed'),basename(dir),{mode:0o600,flag:'wx'}).catch(error=>{
			if(error.code!=='EEXIST') throw error;
		});
		if (!await statSize(join(root,'HEAD'))) {
			await cache.run(root,['init','--bare','-q','--object-format='+(commit.length===64?'sha256':'sha1')]);
		}
		if (await cached(cache,ref) === commit) {
			await call(request+'&probe=1',{ signal });
			progress?.({phase:'cached', received:0,total:0,reused:true});
		} else {
			const previous = await cached(cache,'refs/skynet/last');
			const file = await download(call,request+(previous && previous!==commit ? '&have='+previous : ''),dataDir,dir,commit,progress,signal);
			signal?.throwIfAborted();
			// The cache is plugin-owned and bare. Publish the ref only after all
			// named Git objects and their connectivity have been checked.
			const shallow = join(root,'shallow');
			const known = await readFile(shallow,'utf8').catch(error => { if (error.code !== 'ENOENT') throw error; return ''; });
			if (!known.split('\n').includes(commit)) await appendFile(shallow,commit+'\n',{mode:0o600});
			try {
				await pipeGit(root,['index-pack','--stdin','--fsck-objects'],{ input:createReadStream(file),signal });
				await cache.run(root,['fsck','--connectivity-only','--no-dangling',commit],{ timeout:0 });
				await checkSharedTree(cache,commit,{signal});
				await cache.run(root,['update-ref',ref,commit]);
				await cache.run(root,['update-ref','refs/skynet/last',commit]);
			} finally { await rm(file,{force:true}); }
		}
		if (git) {
			signal?.throwIfAborted();
			await git.run(git.workspacePath,['-c','fetch.fsckObjects=true','fetch','--no-tags','--no-write-fetch-head',
				'--no-recurse-submodules','--depth=1',root,ref+':refs/skynet/baselines/'+commit],{timeout:0});
			if (await cached(git,'refs/skynet/baselines/'+commit)!==commit) throw collabFailure(409,'工作区基线不一致');
		}
		return commit;
	});
}

export async function uploadDelivery({git, call, taskId, attemptId, commit, base, summary, revision, verification, progress, signal}) {
	if (!isCommit(base) || !isCommit(commit)) throw collabFailure(400,'交付缺少有效的起始版本和提交');
	const route = '/v1/issues/'+encodeURIComponent(taskId);
	const dir = join(git.dataDir,'git','outbox');
	await ensure(dir);
	const file = join(dir,base+'-'+commit+'.bundle');
	return exclusive(file,async () => {
		await pruneTransfers(git.dataDir,dir,basename(file));
		const meta = await artifact(file, temp => exportCommit(git,commit,base,temp));
		await renew(file);
		const endpoint = route+'/transfer?'+new URLSearchParams({ attempt:attemptId, commit, ...meta });
		const clear = () => Promise.all([file,file+'.json'].map(path=>rm(path,{force:true})));
		const status = await call(endpoint, { signal });
		if (status.issue?.pr?.commit === commit && status.issue.attemptId === attemptId) {
			await clear();
			return status.issue;
		}
		let { offset } = status;
		if (!finiteSize(offset) || offset > meta.size) throw collabFailure(409,'交付进度不一致');
		progress?.({phase:'uploading', received:offset, total:meta.size, reused:offset});
		while (offset < meta.size) {
			signal?.throwIfAborted();
			const chunk = await readBlock(file,offset,meta.size);
			const ack = await call(endpoint+'&offset='+offset,{method:'POST',body:chunk,signal});
			if (ack.offset !== offset+chunk.length) throw collabFailure(409,'交付回执不一致，请继续同步');
			offset = ack.offset;
			progress?.({phase:'uploading',received:offset,total:meta.size});
		}
		const issue = await call(route+'/submit',{ method:'POST',signal,timeout:300_000,
			body:{ attemptId, commit, base, revision, summary, verification, transfer:meta } });
		await clear();
		return issue;
	});
}

// An actor can write one partial bundle for the active claim. Offsets are
// checked against durable length, never trusted as arbitrary seek positions.
export async function acceptDeliveryBlock(git, task, memberId, params, bytes, finish) {
	const { attempt, commit, sha256 } = params;
	const size = Number(params.size);
	if (task.assigneeId !== memberId || !task.gitAttempt) throw collabFailure(403,'只有本轮执行者可以交付');
	if (task.gitAttempt.id !== attempt) throw collabFailure(409,'认领已变化，请刷新任务');
	if (!isCommit(commit) || !digestPattern.test(sha256) || !finiteSize(size) || !size) {
		throw collabFailure(400,'无效的交付信息');
	}
	const dir = join(git.dataDir,'git','incoming');
	await ensure(dir);
	const file = join(dir,key(task.id+'/'+memberId)+'.partial');
	const tag = file+'.json';
	const signature = key(JSON.stringify([attempt,commit,sha256,size]));
	return exclusive(file,async () => {
		const same = await readFile(tag,'utf8').catch(error => {
			if (error.code !== 'ENOENT') throw error;
			return '';
		}) === signature;
		const offset = same ? await statSize(file) : 0;
		if (finish) {
			if (!same || offset !== size) throw collabFailure(409,'请先传完所有分块');
			if (await digest(file)!==sha256) {
				await rm(file,{force:true});
				throw collabFailure(409,'交付包校验失败，请重新传输');
			}
			const result = await finish(new LocalTransfer(file));
			await Promise.all([file,tag].map(path=>rm(path,{force:true})));
			return result;
		}
		if (!bytes) {
			if (offset) await renew(file);
			await pruneTransfers(git.dataDir,dir,basename(file));
			return {offset};
		}
		if (Number(params.offset) !== offset || !bytes.length || bytes.length > TRANSFER_CHUNK || offset+bytes.length > size) {
			throw collabFailure(409,'交付分块已变化，请按实际进度续传');
		}
		if (!same) {
			await rm(file,{force:true});
			await writeFile(tag,signature,{mode:0o600});
		}
		await appendFile(file,bytes,{mode:0o600});
		return {offset:offset+bytes.length};
	});
}
