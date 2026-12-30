import { execFile } from 'node:child_process';
import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const reject = reason => ({ ok: false, reason });
const invalidFiles = '修复范围必须是两个已跟踪的普通文件，不能包含链接或特殊路径';
const invalidChanges = '工作区存在范围外改动、未跟踪文件或非普通内容修改';
const diffOptions = ['--no-ext-diff', '--no-textconv', '--no-color', '--no-renames', '--no-relative'];

function gitEnvironment() {
	const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^GIT_/i.test(k)));
	return {...env,GIT_NO_LAZY_FETCH:'1'};
}

// The previous process may have held the only in-memory copy of the
// original export. Read a bounded blob without filters or network access.
export async function repairOriginal(workspace,base,name) {
	if (!workspace || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(base) ||
		!/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/.test(name)) return;
	try {
		const {stdout}=await run('git',['--no-optional-locks','--no-replace-objects','cat-file','blob',base+':'+name],
			{cwd:workspace,env:gitEnvironment(),timeout:10_000,maxBuffer:128*1024,windowsHide:true});
		return stdout;
	} catch { return; }
}

/** Compare the whole working tree to the direct repair's clean, committed baseline. */
export async function inspectRepairScope(workspace, base, paths, diffLimit=6000) {
	if (typeof base !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(base)) return reject('修复基线无效');
	if (!Array.isArray(paths) || paths.length !== 2 || new Set(paths).size !== 2 ||
		!paths.every(p => typeof p === 'string' && /^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/.test(p))) return reject(invalidFiles);
	try {
		const root = await realpath(workspace);
		// Never inherit another checkout's Git directory, worktree, index or diff settings.
		const env = gitEnvironment();
		const git = async (args, maxBuffer = 4 * 1024 * 1024) => (await run('git', [
			'--no-optional-locks', '--no-replace-objects', '--literal-pathspecs', '--no-pager',
			'-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'core.filemode=true', ...args,
		], { cwd: root, env, windowsHide: true, timeout: 10_000, maxBuffer })).stdout;
		const baseline = () => git(['rev-parse', '--show-toplevel', '--verify', 'HEAD^{commit}']);
		const snapshot = await baseline();
		const [top, head] = snapshot.trimEnd().split(/\r?\n/);
		if (await realpath(top) !== root) return reject('工作目录必须是 Git 仓库根目录');
		if (head !== base.toLowerCase()) return reject('当前提交与修复基线不一致');

		// A hidden index entry anywhere can make status omit a changed file.
		const index = await git(['ls-files', '-v', '--stage', '-z']);
		const tracked = new Set();
		for (const record of index.split('\0').filter(Boolean)) {
			if (!record.startsWith('H ')) return reject('无法完整核对 Git 索引中的文件');
			const file = /^H 100(?:644|755) [0-9a-f]+ 0\t(.+)$/.exec(record)?.[1];
			if (paths.includes(file)) tracked.add(file);
		}
		for (const path of paths) {
			const file = join(root, path);
			if (!tracked.has(path) || await realpath(file) !== file || !(await lstat(file)).isFile()) return reject(invalidFiles);
		}
		const status = () => git(['status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignore-submodules=none', '--no-renames']);
		const before = await status();
		// Porcelain v2 reports separate HEAD, index and worktree modes. All three must agree.
		for (const record of before.split('\0').filter(Boolean)) {
			const match = /^1 (?:\.M|M\.|MM) N\.\.\. (100644|100755) \1 \1 [0-9a-f]+ [0-9a-f]+ (.+)$/.exec(record);
			if (!match || !paths.includes(match[2])) return reject(invalidChanges);
		}
		// A staged edit can be undone in the working tree. Only count net changes.
		const changed = (await git(['diff', ...diffOptions, '--name-only', '-z', head, '--', ...paths])).split('\0').filter(Boolean);
		if (changed.some(path => !paths.includes(path))) return reject(invalidChanges);
		const result = { ok: true, changed };
		if (diffLimit===0 && before && !changed.length) return reject(invalidChanges);
		if (changed.length && diffLimit>0) {
			try {
				const diff = await git(['diff', ...diffOptions, '--unified=1', head, '--', ...paths], diffLimit * 4);
				if (diff && diff.length <= diffLimit) result.diff = diff;
			} catch (error) {
				if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error;
			}
		}
		if (before !== await status() || snapshot !== await baseline()) return reject('核对期间工作区发生变化，请重新核对');
		return result;
	} catch {
		return reject('无法读取修复基线或核对工作区文件，请检查仓库和文件状态');
	}
}
