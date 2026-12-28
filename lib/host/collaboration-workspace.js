/**
 * A workspace is one private Git reference per claim. All path lookups are in
 * immutable trees. Neither the user's checkout nor a shared index is touched.
 */
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, readFile, realpath, rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { isUtf8 } from 'node:buffer';
import { pipeline } from 'node:stream/promises';
import { collabFailure, credentialPath, isCommit, TRANSFER_CHUNK, verifyDeliveryTree } from './collaboration-git.js';

const fail = (code, message) => { throw collabFailure(code, message); };
const denied = () => fail(403, '当前范围不可访问，请申请访问或换用已授权资料');
const stale = () => fail(409, '草稿或文件已更新，请重新读取后再修改');
const busy = () => fail(409, '草稿正在更新，请查询回执后重试');
const digest = text => createHash('sha256').update(text).digest('hex');
const dispatch = callback => callback();
const root = 'refs/dsh-ai-team/';
const key = value => {
	if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value)) fail(400, '缺少有效的认领或操作编号');
	return value;
};
const branch = id => root + 'workspace/' + key(id);
const receiptRef = (id, op) => root + 'receipt/' + key(id) + '/' + digest(key(op));
const gitArgs = ['--no-replace-objects','--literal-pathspecs','-c','core.fsmonitor=false'];
const env = { ...process.env, GIT_NO_LAZY_FETCH:'1', GIT_TERMINAL_PROMPT:'0', GIT_OPTIONAL_LOCKS:'0' };
async function run(git, args) {
	return (await git.run(git.workspacePath, [...gitArgs,...args], {env})).stdout;
}

// The manager's standard runner returns UTF-8 strings. Use pipes for raw blobs,
// NUL-delimited tree input and atomic update-ref transactions only.
async function pipe(git, args, input, {offset = 0, length = 1024 * 1024, env:options = env} = {}) {
	const child = spawn('git', ['-C',git.workspacePath,'--no-pager',...gitArgs,...args],
		{env:options,windowsHide:true,stdio:['pipe','pipe','ignore'],timeout:args[0]==='hash-object'?0:120_000});
	const ended = new Promise(resolve => {
		child.once('error', () => resolve(-1));
		child.once('close', code => resolve(code));
	});
	const fed = pipeline(input ?? [],child.stdin).then(()=>true,()=>false);
	const chunks = [];
	let total = 0, clipped = false;
	for await (const part of child.stdout) {
		const begin = Math.max(0,offset-total);
		const end = Math.min(part.length,offset+length-total);
		if (end>begin) chunks.push(part.subarray(begin,end));
		total += part.length;
		if (total>offset+length) {
			clipped = true;
			child.kill();
			break;
		}
	}
	const code = await ended;
	if (!await fed || !clipped && code !== 0) fail(409, '无法完成版本操作，请核对存储空间或刷新草稿');
	return Buffer.concat(chunks);
}

async function ref(git, name) {
	try { return (await run(git,['rev-parse','--verify','-q',name+'^{commit}'])).trim(); }
	catch (error) { if (error.code === 1) return null; throw error; }
}
export async function prepareRemote(git, {id,base,verifyIntegration=false}) {
	if (!isCommit(base)) fail(409,'共享版本不可用');
	const name = branch(id);
	if (verifyIntegration) {
		// Verify the previously observed integration tip and create the private
		// ref in one transaction. Never use a stale tip after a concurrent merge.
		await pipe(git,['update-ref','--stdin'],[
			'verify refs/heads/'+git.integrationBranch+' '+base+'\ncreate '+name+' '+base+'\n']);
	} else {
		if (!await ref(git,base)) fail(409,'共享版本不可用');
		await run(git,['update-ref',name,base,'0'.repeat(base.length)]);
	}
	return {id,base,branch:name,mode:'remote'};
}

const prefix = 'Wenyuan workspace ';
function parseMetadata(id,log) {
	if (!log.startsWith(prefix)) stale();
	let record;
	try { record = JSON.parse(log.slice(prefix.length)); } catch { stale(); }
	if (record.id!==id || !isCommit(record.base)) stale();
	return record;
}
async function metadata(git, id, commit) {
	return parseMetadata(id,await run(git,['show','--no-patch','--format=%B',commit]));
}
async function snapshot(git, attempt) {
	if (!isCommit(attempt?.base)) denied();
	if (attempt.mode==='readonly') return {head:attempt.base,base:attempt.base};
	if (attempt.mode!=='remote' || attempt.branch!==branch(attempt.id)) denied();
	let record;
	try {
		record=await run(git,['show','--no-patch','--no-show-signature','--format=%H%n%T%n%cI%n%B',attempt.branch]);
	} catch { fail(409,'本次认领的草稿已不可用'); }
	const [head,tree,timestamp,...body]=record.split('\n');
	if (!isCommit(head) || !isCommit(tree)) stale();
	const base = head===attempt.base ? head : parseMetadata(attempt.id,body.join('\n')).base;
	return {head,base,tree,timestamp};
}
async function commitTree(git, tree, parent, text, timestamp) {
	const args = ['-c','user.name=flynn','-c','user.email=flynn@localhost','-c','commit.gpgsign=false',
		'commit-tree',tree,'-p',parent,'-F','-'];
	const options = timestamp ? { ...env,GIT_AUTHOR_DATE:timestamp,GIT_COMMITTER_DATE:timestamp } : env;
	return (await pipe(git,args,[Buffer.from(text+'\n')],{env:options})).toString().trim();
}

const fold = name => name.normalize('NFKC').toLowerCase();
function validPath(path) {
	if (typeof path!=='string' || !path || path.length>4096 || !path.isWellFormed() || path.includes('\ufffd')
		|| path!==path.normalize('NFC') || credentialPath.test(fold(path))) return false;
	return path.split('/').every(part=>{
		const value = fold(part);
		return value && !/[ /\\.:]$/.test(value) && !/[<>:"|?*/\\\x00-\x1f\x7f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/.test(value)
			&& !/^(?:aux|prn|con|nul|com\d|lpt\d|conin\$|conout\$)(?:\.|$)/i.test(value)
			&& !/^(?:\.git(?:attributes|modules|config|-credentials)?|\.?git~\d+|\.aws|\.gnupg|\.docker|\.kube|\.dsh|\.ptc|\.codex|\.claude|\.envrc|\.pypirc|\.yarnrc(?:\.yml)?|\.DS_Store|id_(?:ecdsa|dsa))$/i.test(value);
	});
}
function pathOf(value, allowRoot=false) {
	if (allowRoot && (value===undefined || value==='' || value==='.')) return '';
	if (!validPath(value)) denied();
	return value;
}
function writable(path, scopes) {
	if (scopes?.length && !scopes.some(scope=>path===scope || path.startsWith(scope+'/'))) denied();
	if (/(?:^|\/)(?:\.github\/workflows\/|\.gitlab-ci\.yml$|[^/]+\.(?:cmd|bat|ps1|sh|exe|com|dll|msi)$)/i.test(fold(path)))
		fail(403,'这项修改需要维护者确认，请联系项目负责人');
}
const normal = item => item && ['100644','100755'].includes(item.mode);
const parentOf = path => path.slice(0,Math.max(0,path.lastIndexOf('/')));
const childName = path => path.slice(path.lastIndexOf('/')+1);
const at = (dir,name) => dir ? dir+'/'+name : name;
const descriptor = (path,item) => ({name:childName(path),path,version:item.oid,
	type:item.type==='tree'?'directory':'file', ...(normal(item)?{size:item.size}:{})});

// Directory metadata only. Share reads by immutable Git object, never by
// mutable branch or path. Each center owns its manager and its memory budget.
const directoryCaches = new WeakMap();
function directoryIndex(git,oid) {
	let cache=directoryCaches.get(git);
	if (!cache) {
		cache={rows:new Map(),cost:0};
		directoryCaches.set(git,cache);
	}
	const hit=cache.rows.get(oid);
	if (hit) {
		cache.rows.delete(oid);
		cache.rows.set(oid,hit);
		return hit.value;
	}
	const slot={cost:0};
	cache.rows.set(oid,slot);
	slot.value=readDirectory(git,oid).then(result=>{
		if (cache.rows.get(oid)!==slot) return result;
		slot.cost=result.cost;
		cache.cost+=slot.cost;
		while (cache.rows.size>128 || cache.cost>2*1024*1024) {
			const [key,oldest]=cache.rows.entries().next().value;
			cache.rows.delete(key);
			cache.cost-=oldest.cost;
		}
		return result;
	},error=>{
		if (cache.rows.get(oid)===slot) cache.rows.delete(oid);
		throw error;
	});
	return slot.value;
}

async function readDirectory(git,oid) {
	const entries=new Map(), keys=new Map();
	const raw=await run(git,['ls-tree','-z','-l',oid]);
	if (raw.includes('\ufffd')) fail(409,'目录含有不能安全识别的文件名');
	for (const line of raw.split('\0')) {
		if (!line) continue;
		const pos=line.indexOf('\t'), name=line.slice(pos+1);
		const [mode,type,hash,size]=line.slice(0,pos).split(/ +/);
		entries.set(name,{mode,type,oid:hash,size:Number(size)});
		const index=fold(name);
		keys.set(index,keys.has(index)?null:name);
	}
	return {entries,keys,cost:256+4*raw.length+384*entries.size};
}

// Resolve one directory at a time. Never let Git parse a client-provided
// revision expression, follow links, or silently fold a case/Unicode alias.
function view(git, head) {
	const dirs = new Map();
	async function load(dir) {
		const parent = dir ? await lookup(dir) : null;
		if (parent && parent.type!=='tree') denied();
		const oid = dir ? parent?.oid : head;
		return oid ? directoryIndex(git,oid) : {entries:new Map(),keys:new Map()};
	}
	const directory = dir => {
		if (!dirs.has(dir)) dirs.set(dir,load(dir));
		return dirs.get(dir);
	};
	async function lookup(path) {
		const {entries,keys} = await directory(parentOf(path));
		const name = childName(path);
		if (keys.has(fold(name)) && keys.get(fold(name))!==name) denied();
		const entry = entries.get(name);
		if (entry && entry.type!=='tree' && !normal(entry)) denied();
		return entry;
	}
	async function file(path) {
		const item = await lookup(path);
		if (item && !normal(item)) denied();
		return item;
	}
	async function rebuild(changes) {
		const updates = new Map();
		for (const [path,item] of changes) {
			const dir = parentOf(path);
			if (!updates.has(dir)) updates.set(dir,new Map());
			updates.get(dir).set(childName(path),item);
			for (let d=dir;d;d=parentOf(d)) {
				if (!updates.has(parentOf(d))) updates.set(parentOf(d),new Map());
			}
		}
		for (const dir of [...updates.keys()].sort((a,b)=>b.length-a.length)) {
			const entries = new Map((await directory(dir)).entries);
			for (const [name,item] of updates.get(dir)) {
				if (item) entries.set(name,item);
				else entries.delete(name);
			}
			if (entries.size!==new Set([...entries.keys()].map(fold)).size) denied();
			const rows = [...entries].map(([name,item])=>item.mode+' '+item.type+' '+item.oid+'\t'+name+'\0');
			const oid = entries.size || !dir ? (await pipe(git,['mktree','-z'],[Buffer.from(rows.join(''))])).toString().trim() : null;
			if (!dir) return oid;
			updates.get(parentOf(dir)).set(childName(dir),oid?{mode:'040000',type:'tree',oid}:null);
		}
	}
	return {directory,lookup,file,rebuild};
}

function number(value, fallback, max=Number.MAX_SAFE_INTEGER) {
	if (value===undefined) return fallback;
	if (!Number.isSafeInteger(value) || value<0 || value>max) fail(400,'请核对起点、页数或片段大小');
	return value;
}
const pointer = bytes => bytes.subarray(0,100).toString().startsWith('version https://git-lfs.github.com/spec/v1');
// Share the same in-flight Git read only after each caller has resolved
// its own path and permissions. Never retain file content after completion.
const activeBlobs = new WeakMap();
function readBlob(git,oid,offset,length) {
	let pending=activeBlobs.get(git);
	if (!pending) activeBlobs.set(git,pending=new Map());
	const key=oid+'/'+offset+'/'+length;
	if (!pending.has(key)) pending.set(key,
		pipe(git,['cat-file','blob',oid],undefined,{offset,length}).finally(()=>pending.delete(key)));
	return pending.get(key);
}
async function readFilePart(git,item,input) {
	const offset = number(input.offset,0,item.size);
	const length = number(input.length,128*1024,TRANSFER_CHUNK);
	if (!length) fail(400,'读取长度应大于零');
	const raw = await readBlob(git,item.oid,offset,length);
	if (!offset && pointer(raw)) fail(409,'此文件由 Git LFS 管理，需要维护者提供实际内容');
	const binary = input.encoding==='base64';
	let end = raw.length;
	if (!binary) {
		while (offset+raw.length<item.size && raw.length-end<3 && end && !isUtf8(raw.subarray(0,end))) end--;
		if ((!end && raw.length) || !isUtf8(raw.subarray(0,end)) || raw.includes(0)) fail(415,'片段不是完整 UTF-8 文本，请调整范围或使用 base64 读取');
	}
	return {encoding:binary?'base64':'utf8',content:raw.subarray(0,end).toString(binary?'base64':'utf8'),
		offset,nextOffset:offset+end<item.size?offset+end:null};
}
const receipt = (head,data) => ({head,operationId:data.operationId,version:data.version,files:data.files,base:data.base});
async function getReceipt(git,attempt,operationId,hash) {
	const head = await ref(git,receiptRef(attempt.id,operationId));
	if (!head) return null;
	const data = await metadata(git,attempt.id,head);
	if (data.operationId!==operationId || hash && data.hash!==hash) fail(409,'操作编号已用于其他内容，请核对回执');
	return receipt(head,data);
}
async function search(git, head, path, input) {
	const query = input.query;
	if (typeof query!=='string' || !query.trim() || query.length>512 || /[\0\r\n]/.test(query)) fail(400,'请提供一行要搜索的内容');
	const limit = number(input.limit,40,100), offset = number(input.offset,0);
	if (!limit) fail(400,'请设置正数页长');
	const matches = [];
	let skipped = 0;
	const args = input.namesOnly
		? ['ls-tree','-rz','--name-only',head,'--']
		: ['grep','--no-textconv','-I','-F','-n','-z','-e',query,head,'--'];
	if (path) args.push(path);
	let output;
	try { output = await run(git,args); }
	catch (e) {
		if (e.code===1) return {matches:[],nextOffset:null};
		fail(413,'匹配范围过大，请缩小目录或搜索更完整的词');
	}
	const tree = view(git,head);
	for (const row of output.split(input.namesOnly?'\0':'\n')) {
		if (!row) continue;
		const [name,line,text] = row.split('\0');
		const file = input.namesOnly ? name : name.slice(head.length+1);
		if (!validPath(file) || input.namesOnly && !file.includes(query)) continue;
		let item;
		try { item = await tree.file(file); } catch (e) { if (e.status===403) continue; throw e; }
		if (!item || skipped++<offset) continue;
		if (matches.length>=limit) return {matches,nextOffset:offset+matches.length};
		matches.push({path:file,version:item.oid,...(line?{line:Number(line),text:text?.slice(0,500)}:{})});
	}
	return {matches,nextOffset:null};
}
async function differences(git, base, head, path) {
	const options = ['diff','--no-ext-diff','--no-textconv','--no-renames'];
	const output = await run(git,[...options,'--name-only','-z',base,head,'--',...(path?[path]:[])]);
	const files = output.split('\0').filter(Boolean);
	if (!files.length) return {files,diff:'',truncated:false};
	// Changes can only originate in this attempt. Do not fall back to a
	// repository-wide diff when the list of visible paths is empty.
	if (!files.every(validPath)) denied();
	const limit = 256*1024;
	const data = await pipe(git,['-c','core.quotePath=false',...options,'--no-color',base,head,'--',...(path?[path]:[])],undefined,{length:limit+1});
	return {files,diff:data.subarray(0,limit).toString(),truncated:data.length>limit};
}

export async function workspaceRead(git,attempt,input) {
	const {head,base,tree:rootTree} = await snapshot(git,attempt);
	const {op} = input;
	if (op==='receipt') {
		if (attempt.mode!=='remote') denied();
		const saved = await getReceipt(git,attempt,input.operationId);
		if (saved) return saved;
		return {head,pending:true,nextOffset:await uploaded(git,attempt,input.operationId)};
	}
	if (input.head!=null && input.head!==head) stale();
	if (op==='batch') {
		if (!Array.isArray(input.paths) || !input.paths.length || input.paths.length>16) fail(400,'每批可读取 1 至 16 个文件');
		const items=[], tree=view(git,rootTree ?? head);
		for (const path of input.paths) {
			const item=await tree.file(pathOf(path));
			if (!item) fail(404,'没有此文件，请刷新草稿');
			const part=await readFilePart(git,item,{encoding:input.encoding,length:Math.floor(TRANSFER_CHUNK/input.paths.length)});
			items.push({...descriptor(path,item),...part});
		}
		return {head,base,items};
	}
	const path = pathOf(input.path,!['read','stat'].includes(op));
	const tree = view(git,rootTree ?? head);
	const result = {head,base};
	if (op==='diff') return {...result,...await differences(git,base,head,path)};
	if (op==='search') return {...result,...await search(git,head,path,input)};
	const item = path ? await tree.lookup(path) : null;
	if (path && !item) fail(404,'没有此文件或目录，请刷新草稿');
	if (op==='stat') return {...result,...descriptor(path,item)};
	if (op==='list') {
		if (path && item.type!=='tree') fail(400,'请选择一个目录');
		const {entries,keys} = await tree.directory(path);
		const offset = number(input.offset,0), limit = number(input.limit,100,500);
		if (!limit) fail(400,'请设置正数页长');
		const rows = [];
		let skipped = 0;
		for (const [name,entry] of entries) {
			const file = at(path,name);
			if (!validPath(file) || keys.get(fold(name))!==name || entry.type!=='tree' && !normal(entry)) continue;
			if (skipped++<offset) continue;
			if (rows.length>=limit) return {...result,entries:rows,nextOffset:offset+rows.length};
			rows.push(descriptor(file,entry));
		}
		return {...result,entries:rows,nextOffset:null};
	}
	if (op!=='read' || !normal(item)) fail(400,'请选择一个普通文件');
	return {...result,...descriptor(path,item),...await readFilePart(git,item,input)};
}

function bytesOf(input) {
	if (typeof input.content!=='string' || !input.content.isWellFormed()) fail(400,'请提供有效的文件内容');
	const bytes = Buffer.from(input.content,input.encoding==='base64'?'base64':'utf8');
	if (input.encoding==='base64' && bytes.toString('base64')!==input.content) fail(400,'base64 内容无法识别');
	if (bytes.length>TRANSFER_CHUNK) fail(413,'请分块上传文件');
	return bytes;
}
function checkBytes(bytes) {
	if (pointer(bytes)) fail(409,'请提供文件正文，不可写入 Git LFS 指针');
	if (/-----BEGIN (?:[A-Z0-9 ]+ )?PRIVATE KEY-----/.test(bytes.toString())) denied();
}
const uploadDir = (git,attempt)=>join(git.dataDir,'workspace-upload',digest(branch(attempt.id)));
const staging = (git,attempt,operationId)=>join(uploadDir(git,attempt),digest(key(operationId)));
async function checkStage(git,attempt,create=false) {
	const root=join(git.dataDir,'workspace-upload'), dir=uploadDir(git,attempt);
	if (create) await mkdir(git.dataDir,{recursive:true,mode:0o700});
	const data=await realpath(git.dataDir);
	for (const path of [root,dir]) {
		if (create) await mkdir(path,{recursive:true,mode:0o700});
		const info=await lstat(path);
		if (!info.isDirectory() || info.isSymbolicLink() || await realpath(path)!==
			(path===root?join(data,'workspace-upload'):join(data,'workspace-upload',basename(dir)))) denied();
	}
	return dir;
}
async function stageSize(path) {
	try {
		const info=await lstat(path);
		if (!info.isFile() || info.isSymbolicLink() || info.nlink!==1) denied();
		return info.size;
	} catch (error) { if (error.code==='ENOENT') return 0; throw error; }
}
async function uploaded(git,attempt,id) {
	try { await checkStage(git,attempt); return await stageSize(staging(git,attempt,id)); }
	catch (e) { if (e.code==='ENOENT') return 0; throw e; }
}
const uploads = new Map();
async function stage(git,attempt,input,hash,guard) {
	const path=staging(git,attempt,input.operationId), offset=number(input.offset,0), size=number(input.size,0);
	const bytes=bytesOf(input);
	if (!size || !bytes.length || offset>size-bytes.length || typeof input.sha256!=='string' ||
		!/^[a-f0-9]{64}$/.test(input.sha256) || input.encoding!=='base64')
		fail(400,'请核对分块大小、位置和校验值');
	if (uploads.has(path)) busy();
	uploads.set(path,true);
	try {
		await guard();
		await checkStage(git,attempt,true);
		await stageSize(path);
		await stageSize(path+'.hash');
		const fd=await open(path,'a+',0o600);
		try {
			const pos=(await fd.stat()).size;
			if (!pos) {
				await rm(path+'.hash',{force:true});
				const stamp=await open(path+'.hash','wx',0o600);
				try { await stamp.writeFile(hash); } finally { await stamp.close(); }
			}
			if (await readFile(path+'.hash','utf8')!==hash) fail(409,'请为新的上传另选操作编号');
			if (offset>pos || offset<pos && offset+bytes.length>pos) fail(409,'分块位置有误，请先查询上传进度');
			if (offset===pos) await fd.writeFile(bytes);
			else {
				const existing=Buffer.alloc(bytes.length);
				await fd.read(existing,0,bytes.length,offset);
				if (!existing.equals(bytes)) fail(409,'已有分块与本次内容不一致');
			}
			const nextOffset=(await fd.stat()).size;
			if (nextOffset<size) return {pending:true,nextOffset,operationId:input.operationId};
		} finally { await fd.close(); }
		const hasher=createHash('sha256');
		let previous=Buffer.alloc(0);
		for await (const chunk of createReadStream(path)) {
			const window=Buffer.concat([previous,chunk]);
			checkBytes(window);
			previous=window.subarray(-128);
			hasher.update(chunk);
		}
		if (hasher.digest('hex')!==input.sha256) {
			await rm(path,{force:true});
			fail(409,'文件校验失败，请从头重新上传');
		}
		const oid=(await pipe(git,['hash-object','-w','--stdin'],createReadStream(path))).toString().trim();
		return {oid,path};
	} finally { uploads.delete(path); }
}

async function inverse(git,attempt,input,current,tree) {
	const target=input.undoOperationId
		? await getReceipt(git,attempt,input.undoOperationId)
		: await metadata(git,attempt.id,current.head);
	if (!target?.operationId || current.base!==target.base) fail(409,'当前没有可以直接撤销的修改');
	const data=await metadata(git,attempt.id,target.head??current.head);
	const old=view(git,data.parent), after=view(git,target.head??current.head);
	const changes=new Map();
	for (const path of data.files) {
		const from=await after.file(path), now=await tree.file(path);
		if (from?.oid!==now?.oid || from?.mode!==now?.mode) stale();
		changes.set(path,await old.file(path));
	}
	return changes;
}
async function edit(git,tree,input,scopes,staged) {
	const changes=new Map();
	const batch=input.op==='batch'?input.changes:[input];
	if (!Array.isArray(batch) || !batch.length || batch.length>128) fail(400,'请每批提交 1 至 128 项修改');
	const check=path=>{
		writable(pathOf(path),scopes);
		for (const old of changes.keys()) {
			if (path===old || path.startsWith(old+'/') || old.startsWith(path+'/')) fail(409,'同一批不能重复操作同一路径');
		}
	};
	for (const entry of batch) {
		if (!entry || typeof entry!=='object') fail(400,'修改内容无效，请核对操作与文件路径');
		const {op,path,version}=entry;
		check(path);
		const item=await tree.file(path);
		if ((item?.oid??null)!==version || op!=='write' && !item) stale();
		if (op==='move' || op==='delete') {
			changes.set(path,null);
			if (op==='move') {
				check(entry.to);
				if (await tree.file(entry.to)) stale();
				changes.set(entry.to,item);
			}
			continue;
		}
		let oid=staged?.oid;
		if (!oid) {
			let bytes;
			if (op==='patch') {
				const {oldText,newText}=entry;
				if (!oldText || typeof oldText!=='string' || typeof newText!=='string') fail(400,'请给出精确的原文与替换内容');
				if (item.size>TRANSFER_CHUNK) fail(413,'大文件请使用分块写入');
				const {content}=await readFilePart(git,item,{length:TRANSFER_CHUNK});
				const index=content.indexOf(oldText);
				if (index<0 || content.lastIndexOf(oldText)!==index) fail(409,'原文已变化或有多处匹配，请提供唯一片段');
				bytes=bytesOf({content:content.slice(0,index)+newText+content.slice(index+oldText.length)});
			} else if (op==='write') bytes=bytesOf(entry);
			else fail(400,'不支持此修改方式');
			checkBytes(bytes);
			oid=(await pipe(git,['hash-object','-w','--stdin'],[bytes])).toString().trim();
		}
		if (oid!==item?.oid) changes.set(path,{mode:item?.mode??'100644',type:'blob',oid});
	}
	return changes;
}

function canonical(value) {
	if (Array.isArray(value)) return value.map(canonical);
	if (value && typeof value==='object') return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));
	return value;
}
export async function workspaceWrite(git,attempt,input,{writeScopes,guard=async()=>{},publish=dispatch}={}) {
	if (attempt?.mode!=='remote') denied();
	const {operationId,head,op}=input;
	const chunked=op==='write' && input.size!=null && input.sha256!=null;
	const hash=digest(JSON.stringify(canonical(chunked?{...input,offset:null,content:null}:input)));
	const refName=receiptRef(attempt.id,operationId);
	if (!isCommit(head)) stale();
	let staged;
	for (let retry=0;retry<3;retry++) {
		const current=await snapshot(git,attempt);
		const known=await getReceipt(git,attempt,operationId,hash);
		if (known) { await guard(); return known; }
		if (current.head!==head) {
			// Never pass an arbitrary peer-supplied object ID to Git. It must
			// already be in this claim's private first-parent chain.
			if (op==='undo') stale();
			if (head!==current.base) {
				const prior=await run(git,['rev-list','--first-parent',current.head,'^'+current.base]);
				if (!prior.split('\n').includes(head) || (await metadata(git,attempt.id,head)).base!==current.base) stale();
			}
		}
		const tree=view(git,current.tree);
		if (chunked && !staged) {
			writable(pathOf(input.path),writeScopes);
			if (((await tree.file(input.path))?.oid??null)!==input.version) stale();
			staged=await stage(git,attempt,input,hash,guard);
			if (staged.pending) return {...staged,head:current.head};
		}
		const changes=op==='undo' ? await inverse(git,attempt,input,current,tree) : await edit(git,tree,input,writeScopes,staged);
		if (!changes.size) fail(409,'本次操作没有改变文件');
		const previous=current.head===head?null:view(git,head);
		for (const path of changes.keys()) {
			writable(pathOf(path),writeScopes);
			if (previous) {
				const before=await previous.file(path), now=await tree.file(path);
				if (before?.oid!==now?.oid || before?.mode!==now?.mode) stale();
			}
		}
		const treeId=await tree.rebuild(changes);
		const version=changes.get(input.to??input.path)?.oid??null;
		const data={id:attempt.id,operationId,hash,files:[...changes.keys()],version,parent:current.head,base:current.base};
		const next=await commitTree(git,treeId,current.head,prefix+JSON.stringify(data));
		// The marker and the mutable branch are in one transaction. If the
		// response is lost, even a restarted process can replay the exact result.
		const applied=await publish(async()=>{
			await guard();
			const updates='update '+attempt.branch+' '+next+' '+current.head+'\ncreate '+refName+' '+next+'\n';
			try { await pipe(git,['update-ref','--stdin'],[updates]); return true; }
			catch (error) {
				if (await ref(git,attempt.branch)===current.head) throw error;
				return false;
			}
		});
		if (!applied) continue;
		if (staged) await Promise.allSettled([rm(staged.path),rm(staged.path+'.hash')]);
		return receipt(next,data);
	}
	busy();
}

async function rebaseTree(git,current,base,{resolveBase,resolutions,writeScopes}) {
	try { await run(git,['merge-base','--is-ancestor',current.base,base]); }
	catch { fail(409,'共享历史已改写，请维护者确认基线'); }
	const args=['merge-tree','--write-tree','-z','--name-only','--no-messages','--merge-base='+current.base,base,current.head];
	try {
		const result=await run(git,args);
		if (resolveBase && resolveBase!==base) stale();
		return result.split('\0')[0].trim();
	} catch (error) {
		if (error.status) throw error;
		if (error.code!==1) fail(409,'无法自动核对新基线，请确认中枢 Git 支持三方合并预检');
		const [merged,...paths]=String(error.stdout).split('\0').filter(Boolean);
		if (!isCommit(merged) || !paths.length || !paths.every(validPath)) fail(409,'共享版本有复杂冲突，请维护者核对');
		const from=view(git,current.base), upstream=view(git,base), draft=view(git,current.head);
		for (const path of paths) writable(path,writeScopes);
		const result=view(git,merged), changes=new Map();
		const conflict=()=>{ throw Object.assign(collabFailure(409,'上游存在冲突，请对照共享版本后确认保留的内容'),{conflicts:paths}); };
		if (resolveBase!==base || !Array.isArray(resolutions) || resolutions.length!==paths.length) conflict();
		for (const path of paths) {
			const selected=resolutions.find(item=>item?.path===path);
			const a=await from.file(path), b=await upstream.file(path), c=await draft.file(path);
			if (!a || !b || !c || !await result.file(path) || a.mode!==b.mode || b.mode!==c.mode || selected?.version!==c.oid) conflict();
			changes.set(path,c);
		}
		return result.rebuild(changes);
	}
}

export async function remoteCandidate(git,attempt,options) {
	const {head,base,writeScopes,guard=async()=>{},publish=dispatch}=options;
	if (attempt?.mode!=='remote') denied();
	const current=await snapshot(git,attempt);
	// A frozen PR may have advanced its private ref just before a crash.
	// Only a retry of that exact PR can resume the automatic rebase.
	if (!isCommit(base) || head!==current.head && !(options.resumeFrozen && head===attempt.draftHead &&
		current.base!==attempt.base && isCommit(attempt.commit))) stale();
	const same=base===current.base;
	const tree=same ? current.tree : await rebaseTree(git,current,base,options);
	if (!isCommit(tree)) fail(409,'无法核实合并目录树');
	if (current.head===base) fail(409,'尚未修改文件');
	const next=same?current.head:await commitTree(git,tree,current.head,prefix+JSON.stringify({id:attempt.id,base}));
	const timestamp=same ? current.timestamp : (await run(git,['show','--format=%cI','--no-patch',next])).trim();
	// Only the reviewed tree is published. No draft commit, intermediate
	// content, or receipt belongs in the submitted commit's ancestry.
	const commit=await commitTree(git,tree,base,'天网协作 '+attempt.id,timestamp);
	// commitTree above creates exactly one commit on base. No intervening
	// history to rescan. Still validate the entire delivered tree diff.
	await verifyDeliveryTree(git,{base,commit,writeScopes,emptyMessage:same?'尚未修改文件':'上游已包含本次变更，请维护者核对',validateFiles:async files=>{
		// A three-way merge can follow upstream renames into a protected path.
		const before=view(git,base), after=view(git,tree);
		for (const path of files) {
			writable(pathOf(path),writeScopes);
			await before.file(path);
			await after.file(path);
		}
	}});
	const target=root+'candidate/'+attempt.id+'/'+commit;
	await publish(async()=>{
		await guard();
		const change=(same?'verify '+attempt.branch+' '+current.head:'update '+attempt.branch+' '+next+' '+current.head)+'\n';
		try { await pipe(git,['update-ref','--stdin'],[change+'update '+target+' '+commit+'\n']); }
		catch { stale(); }
	});
	return {commit,base,head:next};
}

/** Called only after the integration event is durable. Returned or abandoned
 * drafts stay sealed. Never prune earlier deliveries without an authoritative
 * list of published revisions, and never follow an upload directory link. */
export async function finalizeRemote(git,attempt) {
	if (attempt?.mode!=='remote' || attempt.state!=='integrated' || !isCommit(attempt.commit) ||
		attempt.branch!==branch(attempt.id)) return false;
	const deliveries=attempt.deliveredCommits;
	const keep=Array.isArray(deliveries) && deliveries.every(isCommit) ? new Set([...deliveries,attempt.commit]) : null;
	const receipts=root+'receipt/'+attempt.id+'/', candidates=root+'candidate/'+attempt.id+'/';
	const refs=await run(git,['for-each-ref','--format=%(refname) %(objectname)',attempt.branch,receipts,candidates]);
	const updates=[];
	for (const line of refs.trim().split('\n')) {
		const [name,oid]=line.split(' ');
		if (!isCommit(oid)) continue;
		if (name===attempt.branch) {
			if (attempt.draftHead!==oid) return false;
		} else if (name.startsWith(receipts)) {
			if (!/^[0-9a-f]{64}$/.test(name.slice(receipts.length))) continue;
		} else if (!keep || keep.has(oid) || name!==candidates+oid) continue;
		updates.push('delete '+name+' '+oid+'\n');
	}
	if (updates.length) await pipe(git,['update-ref','--stdin'],updates);
	try {
		const dir=await checkStage(git,attempt);
		await rm(dir,{recursive:true,force:true,maxRetries:3});
	} catch (error) { if (error.code!=='ENOENT') throw error; }
	return true;
}
