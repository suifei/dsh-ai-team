import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';

// This bounds a *single* encrypted request; a transfer has no plugin size ceiling.
export const TRANSFER_CHUNK = 2 * 1024 * 1024;
export const isCommit = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
export const collabFailure = (status, message) => Object.assign(new Error(message), { status });

export const credentialPath=/(?:^|\/)(?:\.env(?:\.(?!example$|sample$|template$)[^/]+)?|\.npmrc|\.netrc|\.ssh|credentials?(?:\.json)?|id_(?:rsa|ed25519)|[^/]*\.(?:pem|p12|pfx|key))(?=\/|$)/i;

// Check object metadata before checkout. Never let Git reach out to an
// unapproved submodule or mistake an LFS pointer for the actual artifact.
export async function checkSharedTree(git,commit,{local=true,signal,changedFiles}={}) {
	if (!isCommit(commit)) throw collabFailure(400,'无效的共享版本');
	// Recheck only the delta against a verified base. Fall back to the whole
	// tree for long argument lists or paths that may not round-trip UTF-8.
	const paths=changedFiles?.length && changedFiles.length<=128 && changedFiles.join('\0').length<8192 &&
		!changedFiles.some(file=>file.includes('\uFFFD')) ? changedFiles : [];
	const tree=spawn('git',['--literal-pathspecs','ls-tree','-rz',commit,'--',...paths],{cwd:git.workspacePath,signal,windowsHide:true,stdio:['ignore','pipe','ignore']});
	const ended=new Promise(resolve=>{tree.on('error',()=>resolve(-1));tree.on('close',resolve);});
	let tail='',reason;
	tree.stdout.setEncoding('utf8');
	for await (const part of tree.stdout) {
		const rows=(tail+part).split('\0');
		tail=rows.pop();
		for (const row of rows) {
			const path=row.slice(row.indexOf('\t')+1);
			if (local && credentialPath.test(path)) reason ??= '版本包含疑似私有配置或密钥，请先核对并移出共享版本：'+path;
			if (row.startsWith('160000 ')) reason ??= '此版本需要独立授权的 Git 子模块，尚未取得：'+path;
		}
	}
	if (await ended!==0 || tail) throw collabFailure(409,'无法完整核对 Git 文件树');
	if (reason) throw collabFailure(409,reason);
	let pointers;
	try {
		pointers=(await git.run(git.workspacePath,['--literal-pathspecs','grep','-I','-l','-z','--no-textconv','-e','^version https://git-lfs[.]github[.]com/spec/v1$',commit,'--',...paths],{signal,timeout:0})).stdout;
	} catch (error) { if (error.code===1) return; throw error; }
	if (pointers) throw collabFailure(409,'Git LFS 文件尚未取回，请先补齐大文件内容：'+pointers.split('\0')[0].slice(commit.length+1));
}

export async function exportCommit(git, commit, base, file) {
	if (!isCommit(commit) || !isCommit(base)) throw collabFailure(400, '提交号无效');
	const ref = `refs/dsh-ai-team/transfer/${randomUUID()}`;
	await git.run(git.workspacePath, ['update-ref', ref, commit]);
	try {
		await git.run(git.workspacePath, ['bundle', 'create', file, ref, `^${base}`], { timeout:0 });
	} finally {
		await git.run(git.workspacePath, ['update-ref', '-d', ref]);
	}
}

export async function importCommit(git, transfer, commit, use) {
	if (!isCommit(commit) || !(transfer instanceof LocalTransfer)) throw collabFailure(400, '无效的 Git 交付包');
	const file = transfer.path;
	const { stdout } = await git.run(git.workspacePath, ['bundle', 'list-heads', file]);
	const match = /^(\S+) (refs\/dsh-ai-team\/transfer\/[a-f0-9-]+)$/.exec(String(stdout).trim());
	if (!match || match[1] !== commit) throw collabFailure(400, '交付包必须只包含指定的提交分支');
	const [, , source] = match;
	const ref = `refs/dsh-ai-team/incoming/${randomUUID()}`;
	try {
		await git.run(git.workspacePath, ['-c', 'fetch.fsckObjects=true', 'fetch',
			'--no-write-fetch-head', '--no-tags', '--no-recurse-submodules', file, `${source}:${ref}`], { timeout:0 });
		return await use(commit);
	} finally {
		await git.run(git.workspacePath, ['update-ref', '-d', ref]);
	}
}

// Only the receiving process may select an on-disk path. Never accept a JSON file path from a peer.
export class LocalTransfer {
	constructor(path) { this.path = path; }
}

function outsideScope(names,writeScopes) {
	const sensitive=names.find(file=>credentialPath.test(file));
	if (sensitive) throw collabFailure(409,'交付包含疑似私有配置或密钥，请移出交付历史：'+sensitive);
	return writeScopes?.length ? names.find(file=>file &&
		!writeScopes.some(scope => file === scope || file.startsWith(`${scope}/`))) : null;
}

// For hub-created, single-parent commits. Imported history must always pass
// verifyDelivery below, including its ancestry and intermediate file checks.
export async function verifyDeliveryTree(git,{base,commit,writeScopes,validateFiles,emptyMessage}) {
	if (!isCommit(base) || !isCommit(commit)) throw collabFailure(400,'交付版本无效');
	const { stdout } = await git.run(git.workspacePath, ['diff', '--name-only', '--no-renames', '-z', base, commit, '--']);
	const files = String(stdout).split('\0').filter(Boolean);
	if (!files.length) throw collabFailure(409, emptyMessage || '这次交付与认领基线的文件内容相同');
	await validateFiles?.(files);
	const changed=outsideScope(files,writeScopes);
	if (changed) throw collabFailure(409, `修改超出这张卡的工作范围：${changed}`);
	await checkSharedTree(git,commit,{local:false,changedFiles:files});
}

export async function verifyDelivery(git, {base,commit,writeScopes,previous}) {
	if (!isCommit(base) || !isCommit(commit) || previous && !isCommit(previous)) throw collabFailure(400,'交付版本无效');
	if (base === commit) throw collabFailure(409, '这次交付没有代码改动');
	try { await git.run(git.workspacePath, ['merge-base', '--is-ancestor', base, commit]); }
	catch { throw collabFailure(409, '交付提交必须从认领时的 Git 基线派生'); }
	await verifyDeliveryTree(git,{base,commit,writeScopes});
	if (previous===commit) return;
	// An endpoint diff alone misses files added and reverted in earlier commits.
	// The only allowed roots are the confirmed target and a provider-verified
	// head already on that same branch. Never send unrelated repository roots.
	const range=[commit,'^'+base,...(previous?['^'+previous]:[]),'--'];
	const roots=await git.run(git.workspacePath,['rev-list','--max-count=1','--max-parents=0',...range]);
	if (roots.stdout.trim()) throw collabFailure(409,'交付历史含有未确认的仓库基线，已停止传输');
	const history=await git.run(git.workspacePath,['log','--format=','--no-renames','--no-ext-diff','--no-textconv',
		'--diff-merges=combined','--name-only','-z',...range]);
	const prior=outsideScope(history.stdout.split('\0'),writeScopes);
	if (prior) throw collabFailure(409,`中间提交超出这张卡的工作范围：${prior}。请整理提交历史后再交付`);
}
