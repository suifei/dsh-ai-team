/** 本地 git。全部由程序执行，模型不写 git 命令。提交用用户自己的身份，不写入 Agent 标识。 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serial } from './proc.js';

// quotepath 关掉，中文文件名才不会被转义；自动提交不弹签名密码框，也不触发用户的提交钩子。
const BASE = ['-c', 'core.quotepath=false', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0'];

export function git(cwd, args, { ok = true } = {}) {
	return new Promise((resolve, reject) => {
		const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' };
		for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[key];
		execFile('git', [...BASE, ...args], { cwd, env, maxBuffer: 256 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
			const code = error ? (typeof error.code === 'number' ? error.code : -1) : 0;
			if (ok && code !== 0) reject(new Error(`git ${args.join(' ')}：${(stderr || error.message).trim()}`));
			else resolve({ code, stdout, stderr });
		});
	});
}
export const out = async (cwd, ...args) => (await git(cwd, args)).stdout.trim();
const list = async (cwd, ...args) => (await git(cwd, args)).stdout.split('\0').filter(Boolean);

/** 启动检查：没有 git、没有仓库、没有提交、没有身份、认不出主分支，分别给出原因。 */
export async function inspect(root, known) {
	try { await git(root, ['--version']); } catch { return { ready: false, code: 'NO_GIT', message: '没有安装 git' }; }
	const top = await git(root, ['rev-parse', '--show-toplevel'], { ok: false });
	if (top.code !== 0) return { ready: false, code: 'NO_REPO', message: '项目目录不是 git 仓库，需要先创建' };
	if ((await git(root, ['var', 'GIT_AUTHOR_IDENT'], { ok: false })).code !== 0) {
		return { ready: false, code: 'NO_IDENTITY', message: 'git 还没有设置提交身份，请先设置 user.name 和 user.email' };
	}
	if ((await git(root, ['rev-parse', '-q', '--verify', 'HEAD'], { ok: false })).code !== 0) return { ready: false, code: 'NO_COMMIT', message: '仓库还没有任何提交' };
	if (resolve(top.stdout.trim()) !== resolve(realpathSync(root))) {
		return { ready: false, code: 'NOT_TOP', message: `项目目录在仓库 ${top.stdout.trim()} 里面，请把项目目录设为仓库根目录` };
	}
	const main = known ?? await detectMain(root);
	if (main === null) {
		return { ready: false, code: 'NO_MAIN', message: '认不出哪个是主分支，请指定', branches: (await out(root, 'branch', '--format=%(refname:short)')).split('\n') };
	}
	return { ready: true, main };
}

/** 主分支 = git 的默认分支。识别不出来返回 null，由调用方询问人类。 */
export async function detectMain(root) {
	const remote = (await git(root, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], { ok: false })).stdout.trim();
	const heads = (await out(root, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')).split('\n').filter((name) => name && !name.startsWith('issue/'));
	if (remote) { const name = remote.slice(remote.indexOf('/') + 1); if (heads.includes(name)) return name; }
	const named = heads.filter((name) => name === 'main' || name === 'master');
	return named.length === 1 ? named[0] : heads.length === 1 ? heads[0] : null;
}

/** 人类同意创建仓库前，先列出首次提交会包含哪些文件。临时仓库放在系统临时目录：放在项目里，中途断电留下的会混进首次提交，也会干扰同时在跑的 git。 */
export async function previewInit(root) {
	const probe = mkdtempSync(join(tmpdir(), 'ai-team-preview-'));
	try {
		await git(root, ['init', '-q', '--bare', probe]);
		return (await git(root, [`--git-dir=${probe}`, `--work-tree=${root}`, 'ls-files', '-z', '-o', '--exclude-standard', '-x', '.ai-team*'])).stdout.split('\0').filter(Boolean);
	} finally { rmSync(probe, { recursive: true, force: true }); }
}

export async function initRepo(root) {
	await git(root, ['init', '-q', '-b', 'main']);
	const ignore = join(root, '.gitignore');
	const text = existsSync(ignore) ? await readFile(ignore, 'utf8') : '';
	if (!/^\.ai-team\/?\s*$/m.test(text)) await writeFile(ignore, `${text}${text && !text.endsWith('\n') ? '\n' : ''}.ai-team/\n`);
	await git(root, ['add', '-A']);
	await git(root, ['commit', '-q', '-m', '初始化项目']);
}

/** 当成文档的文件。 */
const DOCS = ['md', 'mdx', 'markdown', 'txt', 'rst', 'adoc'], DOC = new RegExp(`\\.(?:${DOCS.join('|')})$`, 'i');

export class Repo {
	#lock = serial();       // 建删 worktree、更新主分支会争用同一把 git 锁

	constructor(root, main) {
		this.root = root;
		this.main = main;
		this.dir = join(root, '.ai-team');
		mkdirSync(join(this.dir, 'wt'), { recursive: true });
		mkdirSync(join(this.dir, 'tmp'), { recursive: true });
	}

	path(id) { return join(this.dir, 'wt', `issue-${id}`); }
	head(ref = this.main) { return out(this.root, 'rev-parse', '--verify', `${ref}^{commit}`); }
	async contains(sha) { return (await git(this.root, ['merge-base', '--is-ancestor', sha, this.main], { ok: false })).code === 0; }

	/** 上次异常退出留下的临时目录。 */
	async cleanup() {
		await this.#lock(async () => {
			rmSync(join(this.dir, 'tmp'), { recursive: true, force: true });
			mkdirSync(join(this.dir, 'tmp'), { recursive: true });
			await git(this.root, ['worktree', 'prune']);
		});
	}

	/** 开场消息放不下的文字存成文件，返回路径。每次会话都会重写，跟着 tmp 一起清掉。 */
	save = (name, text) => { const file = join(this.dir, 'tmp', `${name}.md`); writeFileSync(file, text); return file; };

	/** 在一个全新目录里做事，做完删掉。目录里只有 git 管理的文件。 */
	async temp(ref, work) {
		const dir = join(mkdtempSync(join(this.dir, 'tmp', 'w-')), 'r');
		await this.#lock(() => git(this.root, ['worktree', 'add', '-q', '--detach', dir, ref]));
		try { return await work(dir); }
		finally { await this.#drop(dir); rmSync(join(dir, '..'), { recursive: true, force: true }); }
	}

	#drop(dir) {
		return this.#lock(async () => {
			await git(this.root, ['worktree', 'remove', '--force', dir], { ok: false });
			await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
			await git(this.root, ['worktree', 'prune'], { ok: false });
		});
	}

	/** 每条任务一个目录、一个分支。换人接手沿用，包括没提交的改动。 */
	async open(id) {
		const dir = this.path(id), branch = `issue/${id}`;
		if (existsSync(join(dir, '.git')) && (await git(dir, ['rev-parse', '--git-dir'], { ok: false })).code === 0) return dir;
		await this.#lock(async () => {
			await rm(dir, { recursive: true, force: true });
			await git(this.root, ['worktree', 'prune']);
			const exists = (await git(this.root, ['rev-parse', '-q', '--verify', `refs/heads/${branch}`], { ok: false })).code === 0;
			await git(this.root, ['worktree', 'add', '-q', ...(exists ? [dir, branch] : ['-b', branch, dir, this.main])]);
		});
		return dir;
	}

	async commit(dir, message) {
		await git(dir, ['add', '-A']);
		const merging = (await git(dir, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { ok: false })).code === 0;
		if (merging || (await git(dir, ['diff', '--cached', '--quiet'], { ok: false })).code !== 0) {
			await git(dir, ['commit', '-q', '--no-verify', '--allow-empty', '-m', message]);
		}
		return out(dir, 'rev-parse', 'HEAD');
	}

	/** 把最新主分支合进任务分支。有冲突就把标记留在文件里，返回冲突文件。 */
	async sync(dir, id) {
		const merged = await git(dir, ['merge', '-q', '--no-edit', '-m', `issue ${id}: 同步主分支`, this.main], { ok: false });
		if (merged.code === 0) return [];
		const files = await list(dir, 'diff', '-z', '--name-only', '--diff-filter=U');
		if (files.length === 0) throw new Error(`同步主分支失败：${(merged.stderr || merged.stdout).trim()}`);
		await this.commit(dir, `issue ${id}: 同步主分支，冲突待解决`);
		return files;
	}

	/** 任务被改写：旧内容留在提交历史里，文件从主分支重新开始，不另开分支。 */
	async restart(dir, id) {
		await this.commit(dir, `issue ${id}: 保存现场`);
		const sha = await out(dir, 'commit-tree', `${this.main}^{tree}`, '-p', 'HEAD', '-p', this.main, '-m', `issue ${id}: 从主分支重新开始`);
		await this.reset(dir, sha);
	}

	async reset(dir, sha) {
		await git(dir, ['reset', '-q', '--hard', sha]);
		await git(dir, ['clean', '-fdq']);
	}

	/** 退回之前先把这次的内容挂在一个引用上，随时能找回。 */
	keep(id, attempt, sha) { return git(this.root, ['update-ref', `refs/ai-team/issue-${id}/${attempt}`, sha]); }

	markers(dir, files) {
		return files.filter((file) => { try { return /^(<{7}|>{7}) /m.test(readFileSync(join(dir, file), 'utf8')); } catch { return false; } });
	}

	/** 从 from 到工作目录当前内容改了哪些文件，包括新增的。 */
	async changed(dir, from) {
		await git(dir, ['add', '-A']);
		return list(dir, 'diff', '--cached', '-z', '--no-renames', '--name-only', from);
	}

	/** 在目录里跑项目命令，跑完退回原来的内容，返回命令动过的文件。忽略名单里的（依赖、缓存）不动，没变过的文件不重写。 */
	async contained(dir, work) {
		await git(dir, ['add', '-A']);                                                   // 暂存区就是命令运行前的内容
		let files = [];
		try { await work(); } finally {                                                  // 这里不能 return，否则命令跑不起来的错误会被吞掉，检查就成了全部通过
			files = [...new Set(await list(dir, 'ls-files', '-z', '-m', '-o', '--exclude-standard', '--directory', '--no-empty-directory'))].sort();
			if (files.length > 0) {
				await git(dir, ['checkout-index', '-a', '-f', '-q']);
				await git(dir, ['clean', '-ffdq'], { ok: false });                         // 删不掉的（还被占用）留着，不影响检查结果
			}
		}
		return files;
	}

	async restore(dir, from, files) {
		for (const file of files) {
			const had = (await git(dir, ['cat-file', '-e', `${from}:${file}`], { ok: false })).code === 0;
			if (had) await git(dir, ['checkout', '-q', from, '--', file]);
			else await git(dir, ['rm', '-qf', '--ignore-unmatch', '--', file]);
		}
	}

	/** 在临时目录里试合并一条任务，返回冲突文件。 */
	async mergeInto(dir, issue) {
		const merged = await git(dir, ['merge', '-q', '--no-ff', '--no-verify', '-m', `issue ${issue.id}: ${issue.title}`, issue.head], { ok: false });
		if (merged.code === 0) return [];
		const files = await list(dir, 'diff', '-z', '--name-only', '--diff-filter=U');
		if (files.length === 0) throw new Error(`试合并失败：${(merged.stderr || merged.stdout).trim()}`);
		return files;
	}
	headOf(dir) { return out(dir, 'rev-parse', 'HEAD'); }

	diff(dir, ...args) { return out(dir, 'diff', '--no-color', ...args); }
	async touched(sha) { return list(this.root, 'diff', '-z', '--no-renames', '--name-only', `${this.main}...${sha}`); }
	/** 从 from 分出去之后，主分支合进了哪些任务。 */
	merged(from) { return out(this.root, 'log', '--no-color', '--first-parent', '--format=- %s', '-20', `${from}..${this.main}`); }
	log(from) { return out(this.root, 'log', '--no-color', '--format=%h %s', '-20', from ? `${from}..${this.main}` : this.main); }

	/** 主分支上的文档和各自的标题。只看主分支：没合并的内容还没有审查过。 */
	async docs() {
		const files = (await list(this.root, 'ls-tree', '-r', '-z', '--name-only', this.main)).filter((file) => DOC.test(file)), titles = new Map();
		for (const row of await this.grep(['^#+[[:space:]]'], { regex: true })) if (!titles.has(row.file)) titles.set(row.file, row.text.replace(/^#+\s*/, '').trim());
		return files.map((file) => ({ file, title: titles.get(file) ?? '' }));
	}
	show(file) { return out(this.root, 'show', `${this.main}:${file}`); }
	/** 主分支的文档里，包含任意一个词的每一行。 */
	async grep(words, { regex = false } = {}) {
		const { code, stdout, stderr } = await git(this.root, ['grep', '-z', '-n', '-I', '--no-color', regex ? '-E' : '-F', '-i', ...words.flatMap((word) => ['-e', word]), this.main, '--', ...DOCS.map((kind) => `:(icase)*.${kind}`)], { ok: false });
		if (code > 1) throw new Error(`查找文档失败：${stderr.trim()}`);            // 1 是没有找到
		return stdout.split('\n').filter(Boolean).map((row) => row.split('\0')).map(([file, line, ...text]) => ({ file: file.slice(this.main.length + 1), line: Number(line), text: text.join('') }));
	}

	/** 关闭任务：先删 worktree 再删分支。终止的任务保留分支，内容还找得回来。 */
	async close(id, { keepBranch = false } = {}) {
		const dir = this.path(id);
		if (existsSync(dir)) {
			if (keepBranch) await this.commit(dir, `issue ${id}: 任务终止，保存现场`).catch(() => {});
			await this.#drop(dir);
		}
		if (keepBranch) return;
		await this.#lock(async () => {
			await git(this.root, ['branch', '-q', '-D', `issue/${id}`], { ok: false });
			for (const ref of (await out(this.root, 'for-each-ref', '--format=%(refname)', `refs/ai-team/issue-${id}/`)).split('\n').filter(Boolean)) {
				await git(this.root, ['update-ref', '-d', ref], { ok: false });
			}
		});
	}

	/** 主目录里人类没提交的文件 → 内容指纹。 */
	async dirty() {
		const rows = {};
		for (const row of await list(this.root, 'status', '--porcelain', '-z', '-uall', '--no-renames')) {
			const file = row.slice(3), path = join(this.root, file);
			if (file.startsWith('.ai-team/')) continue;
			let mark = 'deleted';
			try { mark = statSync(path).isFile() ? createHash('sha1').update(readFileSync(path)).digest('hex') : 'other'; } catch { /* 已删除 */ }
			rows[file] = mark;
		}
		return rows;
	}

	/** 更新主分支，并同步人类的主目录：人类没动过的文件更新，动过的一律不碰。主分支刚被别人动过就返回 null。 */
	async advance(from, to) {
		return this.#lock(async () => {
			const here = (await git(this.root, ['symbolic-ref', '-q', '--short', 'HEAD'], { ok: false })).stdout.trim() === this.main;
			const mine = here ? await this.dirty() : {};
			if ((await git(this.root, ['update-ref', `refs/heads/${this.main}`, to, from], { ok: false })).code !== 0) return null;
			if (!here) return [];
			const rows = await list(this.root, 'diff', '-z', '--no-renames', '--name-status', from, to), kept = [], write = [], drop = [];
			for (let at = 0; at < rows.length; at += 2) {
				const [kind, file] = [rows[at], rows[at + 1]];
				if (Object.hasOwn(mine, file)) kept.push(file);
				else (kind === 'D' ? drop : write).push(file);
			}
			const each = async (files, ...args) => { for (let at = 0; at < files.length; at += 200) await git(this.root, [...args, '--', ...files.slice(at, at + 200)]); };
			await each([...write, ...drop, ...kept], 'reset', '-q', 'HEAD');
			await each(write, 'checkout', '-q');
			for (const file of drop) await rm(join(this.root, file), { force: true });
			return kept;
		});
	}

	/** 第一次规划时把 .ai-team/ 加进 .gitignore 并提交到主分支，只做这一次。动主分支之前先把新提交的编号告诉调用方。 */
	async ignoreSelf(before) {
		const from = await this.head();
		return this.temp(from, async (dir) => {
			const file = join(dir, '.gitignore'), text = existsSync(file) ? await readFile(file, 'utf8') : '';
			if (/^\/?\.ai-team\/?\s*$/m.test(text)) return null;
			await writeFile(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}.ai-team/\n`);
			const to = await this.commit(dir, '忽略 .ai-team/ 目录');
			before?.(to);
			return (await this.advance(from, to)) === null ? null : to;
		});
	}
}

/** 范围写法：`src/api/**`、`*.md`、`src/core.js`、`docs/`。 */
export function inScope(file, scope) {
	return scope.some((raw) => {
		const rule = raw.replace(/^\.?\//, '');
		if (rule.endsWith('/')) return file.startsWith(rule);
		const body = rule.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?|\*|\?/g, (token) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[token]);
		return new RegExp(`^${body}$`).test(file) || (!/[*?]/.test(rule) && file.startsWith(`${rule}/`));
	});
}
