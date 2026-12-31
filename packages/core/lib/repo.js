/** 本地 git。全部由程序执行，模型不写 git 命令。提交用用户自己的身份，不写入 Agent 标识。 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { msg } from './messages.js';
import { cleanEnv, serial } from './proc.js';

// quotepath 关掉，中文文件名才不会被转义；自动提交不弹签名密码框，也不触发用户的提交钩子。
const BASE = ['-c', 'core.quotepath=false', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-c', 'gc.auto=0'];

/** 索引锁被占着时最多等多久。人类的编辑器、终端也在用同一个仓库，占一下就放。 */
const PATIENCE = 10_000;

/** 看状态时不顺手刷新索引（GIT_OPTIONAL_LOCKS=0），否则会占住锁，和正在进行的合并、和人类自己的 git 互相顶掉。 */
function run(cwd, args, { input, env: more }) {
	return new Promise((resolve) => {
		const env = cleanEnv({ GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', ...more });
		const child = execFile('git', [...BASE, ...args], { cwd, env, maxBuffer: 256 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => resolve({ code: error ? (typeof error.code === 'number' ? error.code : -1) : 0, stdout, stderr: stderr || (error?.message ?? '') }));
		if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); }
	});
}
export async function git(cwd, args, { ok = true, patience = PATIENCE, ...more } = {}) {
	for (const end = Date.now() + patience; ;) {
		const row = await run(cwd, args, more);
		if (row.code !== 0 && /index\.lock': File exists/.test(row.stderr) && Date.now() < end) { await sleep(100); continue; }            // 没拿到锁就什么都没做，重来是安全的
		if (ok && row.code !== 0) throw new Error(`git ${args.join(' ')}: ${row.stderr.trim()}`);
		return row;
	}
}
export const out = async (cwd, ...args) => (await git(cwd, args)).stdout.trim();
const split = (text) => text.split('\0').filter(Boolean);
const list = async (cwd, ...args) => split((await git(cwd, args)).stdout);

/** 启动检查：目录、git、仓库、提交、身份、主分支，缺哪样就给出哪样的原因。code 是原因的代号，what 是说给人类听的话。known：配置里写明的主分支。 */
export async function inspect(root, known) {
	const no = (code, more = {}, what = msg(code, more)) => ({ ready: false, code, what, ...more });
	if (!statSync(root, { throwIfNoEntry: false })?.isDirectory()) return no('no_folder', { root });      // 目录不在了，git 也起不来，不能说成没装 git
	try { await git(root, ['--version']); } catch { return no('no_git'); }
	const top = await git(root, ['rev-parse', '--show-toplevel'], { ok: false });
	if (top.code !== 0) return [resolve(homedir()), dirname(resolve(root))].includes(resolve(root)) ? no('too_wide', { root }) : no('no_repo');      // 整个用户目录、整个磁盘不能建成仓库
	if ((await git(root, ['var', 'GIT_AUTHOR_IDENT'], { ok: false })).code !== 0) return no('no_identity');
	if ((await git(root, ['rev-parse', '-q', '--verify', 'HEAD'], { ok: false })).code !== 0) return no('no_commit');
	if (resolve(top.stdout.trim()) !== resolve(realpathSync(root))) return no('not_top', { top: top.stdout.trim() });
	const branches = (await out(root, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')).split('\n').filter((name) => name && !name.startsWith('issue/'));
	if (known) return branches.includes(known) ? { ready: true, main: known } : no('no_main', { branches }, msg('main_gone', { name: known }));
	const main = await detectMain(root, branches);
	return main === null ? no('no_main', { branches }) : { ready: true, main };
}

/** 主分支 = git 的默认分支。识别不出来返回 null，由调用方询问人类。 */
async function detectMain(root, branches) {
	const remote = (await git(root, ['symbolic-ref', '-q', '--short', 'refs/remotes/origin/HEAD'], { ok: false })).stdout.trim();
	if (remote) { const name = remote.slice(remote.indexOf('/') + 1); if (branches.includes(name)) return name; }
	const named = branches.filter((name) => name === 'main' || name === 'master');
	return named.length === 1 ? named[0] : branches.length === 1 ? branches[0] : null;
}

/** 人类同意创建仓库前，先列出首次提交会包含哪些文件。临时仓库放在系统临时目录：放在项目里，中途断电留下的会混进首次提交，也会干扰同时在跑的 git。 */
export async function previewInit(root) {
	const probe = mkdtempSync(join(tmpdir(), 'ai-team-preview-'));
	try {
		await git(root, ['init', '-q', '--bare', probe]);
		return (await git(root, [`--git-dir=${probe}`, `--work-tree=${root}`, 'ls-files', '-z', '-o', '--exclude-standard', '-x', '.ai-team*'])).stdout.split('\0').filter(Boolean);
	} finally { rmSync(probe, { recursive: true, force: true }); }
}

/** 人类同意以后建仓库，把现有的文件提交一次。从问到答隔了多久都有可能：这中间他自己建好了，就什么都不动，他没提交的东西不能替他提交。 */
export async function initRepo(root) {
	if ((await git(root, ['rev-parse', '-q', '--verify', 'HEAD'], { ok: false })).code === 0) return;
	await git(root, ['init', '-q', '-b', 'main']);
	const ignore = join(root, '.gitignore');
	const text = existsSync(ignore) ? await readFile(ignore, 'utf8') : '';
	if (!/^\.ai-team\/?\s*$/m.test(text)) await writeFile(ignore, `${text}${text && !text.endsWith('\n') ? '\n' : ''}.ai-team/\n`);
	await git(root, ['add', '-A']);
	await git(root, ['commit', '-q', '-m', 'Initial commit']);
}

/** 当成文档的文件。 */
const DOCS = ['md', 'mdx', 'markdown', 'txt', 'rst', 'adoc'], DOC = new RegExp(`\\.(?:${DOCS.join('|')})$`, 'i');

/** 主目录显示到哪个提交了。只在主分支已经前进、主目录还没更新完的时候才有。 */
const SHOWN = 'refs/ai-team/shown';
/** 链接算文件，不看它指向哪里。 */
const kindOf = (path) => { try { return lstatSync(path).isDirectory() ? 'dir' : 'file'; } catch { return null; } };
/** 上面各级目录，从近到远，不含仓库根目录。 */
const parents = (file) => { const dirs = []; for (let dir = dirname(file); dir !== '.'; dir = dirname(dir)) dirs.push(dir); return dirs; };

export class Repo {
	#lock = serial();       // 建删 worktree、更新主分支会争用同一把 git 锁
	patience = PATIENCE;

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
		const merged = await git(dir, ['merge', '-q', '--no-edit', '-m', `issue ${id}: merge ${this.main}`, this.main], { ok: false });
		if (merged.code === 0) return [];
		const files = await list(dir, 'diff', '-z', '--name-only', '--diff-filter=U');
		if (files.length === 0) throw new Error(`Could not merge ${this.main} into the task: ${(merged.stderr || merged.stdout).trim()}`);
		await this.commit(dir, `issue ${id}: merge ${this.main}, conflicts to be resolved`);
		return files;
	}

	/** 任务被改写：旧内容留在提交历史里，文件从主分支重新开始，不另开分支。 */
	async restart(dir, id) {
		await this.commit(dir, `issue ${id}: save work in progress`);
		const sha = await out(dir, 'commit-tree', `${this.main}^{tree}`, '-p', 'HEAD', '-p', this.main, '-m', `issue ${id}: start again from ${this.main}`);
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
		if (files.length === 0) throw new Error(`The trial merge failed: ${(merged.stderr || merged.stdout).trim()}`);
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
		if (code > 1) throw new Error(`Could not search the documents: ${stderr.trim()}`);            // 1 是没有找到
		return stdout.split('\n').filter(Boolean).map((row) => row.split('\0')).map(([file, line, ...text]) => ({ file: file.slice(this.main.length + 1), line: Number(line), text: text.join('') }));
	}

	/**
	 * 项目规则（各级目录里叫 names 的文件）在 range 里改了哪些，主分支上现在是什么内容，删掉的 text 是 null。
	 * 宿主只按会话所在的目录加载它们，任务分支落后于主分支时，成员看到的是旧的。
	 */
	async rules(names, range, dir = this.root) {
		const files = await list(dir, 'diff', '-z', '--no-renames', '--name-only', ...range, '--', ...names.map((name) => `:(top,glob,icase)**/${name}`));
		return Promise.all(files.map(async (file) => { const { code, stdout } = await git(this.root, ['show', `${this.main}:${file}`], { ok: false }); return { file, text: code === 0 ? stdout : null }; }));
	}

	/** 关闭任务：先删 worktree 再删分支。终止的任务保留分支，内容还找得回来。 */
	async close(id, { keepBranch = false } = {}) {
		const dir = this.path(id);
		if (existsSync(dir)) {
			if (keepBranch) await this.commit(dir, `issue ${id}: task cancelled, save work in progress`).catch(() => {});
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

	// ---------------------------------------------------------------- 人类的主目录
	/** 主目录里人类没提交的文件 → 内容指纹。主目录还没跟上主分支时，那些旧文件不是人类改的，不算。 */
	dirty() {
		return this.#lock(async () => {
			const late = await this.#behind(), rows = {};
			for (const row of await list(this.root, 'status', '--porcelain', '-z', '-uall', '--no-renames')) {
				const file = row.slice(3), path = join(this.root, file);
				if (file.startsWith('.ai-team/') || (late?.files.includes(file) && !late.theirs.has(file))) continue;
				let mark = 'deleted';
				try { mark = statSync(path).isFile() ? createHash('sha1').update(readFileSync(path)).digest('hex') : 'other'; } catch { /* 已删除 */ }
				rows[file] = mark;
			}
			return rows;
		});
	}

	/** 主分支前进到 to。同时记下主目录现在显示的是哪个提交，两件事是同一次操作，所以之后断电也知道从哪里接着更新。@returns {boolean} 主分支刚被别人动过就是 false */
	advance(from, to) {
		return this.#lock(async () => {
			const shown = await this.#here() ? await this.#shown() ?? from : null;
			const { code, stderr } = await git(this.root, ['update-ref', '--stdin'], { ok: false, input: `${shown ? `update ${SHOWN} ${shown}\n` : ''}update refs/heads/${this.main} ${to} ${from}\n` });
			if (code !== 0 && await this.head() === from) throw new Error(`Could not update ${this.main}: ${stderr.trim()}`);
			return code === 0;
		});
	}

	/** 把合进主分支的内容更新到主目录：人类没动过的文件更新，动过的一律不碰。没做完的，下次接着做。@returns {Promise<string[]>} 保持原样的文件 */
	catchUp() {
		return this.#lock(async () => {
			const late = await this.#behind();
			if (!late) return [];
			const { to, files, now, theirs, staged } = late, ours = files.filter((file) => !theirs.has(file)), at = (file) => kindOf(join(this.root, file));
			for (const file of ours) if (!now.has(file)) this.#erase(file);
			const write = ours.filter((file) => now.has(file) && (now.differs(file) || at(file) === null));       // 只改了大小写的名字，刚才可能被当成旧文件删掉了
			const blocked = write.filter((file) => at(file) === 'dir' || parents(file).some((dir) => at(dir) === 'file'));          // 目录和文件互换了，而原来的位置上有人类自己的东西
			await this.#each(files.filter((file) => !staged.has(file)), 'reset', '-q', to);
			await this.#each(write.filter((file) => !blocked.includes(file)), 'checkout', '-q');
			await git(this.root, ['update-ref', '-d', SHOWN]);
			return [...theirs, ...blocked];
		});
	}
	async #here() { return (await git(this.root, ['symbolic-ref', '-q', '--short', 'HEAD'], { ok: false })).stdout.trim() === this.main; }
	async #shown() { return (await git(this.root, ['rev-parse', '-q', '--verify', `${SHOWN}^{commit}`], { ok: false })).stdout.trim() || null; }
	/** 主目录落后于主分支时，差哪些文件，哪些是人类动过的。人类动过的意思是：内容既不是更新前的，也不是更新后的，工作区和暂存区都这样看。 */
	async #behind() {
		const shown = await this.#shown();
		if (!shown || !await this.#here()) return null;
		const to = await this.head(), files = await list(this.root, 'diff', '-z', '--no-renames', '--name-only', shown, to), old = await this.#compare(shown, files), now = await this.#compare(to, files);
		const staged = new Set(files.filter((file) => old.staged.has(file) && now.staged.has(file)));
		return { to, files, now, staged, theirs: new Set(files.filter((file) => staged.has(file) || (old.differs(file) && now.differs(file)))) };
	}
	/** 主目录里的这些文件和某个提交一不一样。另建一份只有这些文件的临时索引来比，不碰人类的索引；换行符、权限、链接都按 git 自己的规矩算。 */
	async #compare(commit, files) {
		const dir = mkdtempSync(join(this.dir, 'tmp', 'i-')), env = { GIT_INDEX_FILE: join(dir, 'index') };
		try {
			const tree = await this.#each(files, 'ls-tree', '-r', '-z', commit), names = new Set(split(tree).map((row) => row.slice(row.indexOf('\t') + 1)));
			if (tree) await git(this.root, ['update-index', '-z', '--index-info'], { env, input: tree });
			const changed = new Set(tree ? split((await git(this.root, ['diff', '-z', '--name-only', '--no-ext-diff'], { env })).stdout) : []);
			return { has: (file) => names.has(file), differs: (file) => names.has(file) ? changed.has(file) : kindOf(join(this.root, file)) === 'file', staged: new Set(split(await this.#each(files, 'diff', '--cached', '-z', '--no-renames', '--name-only', commit))) };
		} finally { rmSync(dir, { recursive: true, force: true }); }
	}
	/** 文件名照字面理解：不然名叫 [id].js 的文件会连带匹配到 i.js。 */
	async #each(files, ...args) {
		let text = '';
		for (let at = 0; at < files.length; at += 200) text += (await git(this.root, ['--literal-pathspecs', ...args, '--', ...files.slice(at, at + 200)], { patience: this.patience })).stdout;
		return text;
	}
	/** 删掉文件，空了的目录也一起删，和 git 自己的做法一样。 */
	#erase(file) {
		if (kindOf(join(this.root, file)) !== 'file') return;
		rmSync(join(this.root, file), { force: true });
		for (const dir of parents(file)) try { rmdirSync(join(this.root, dir)); } catch { return; }
	}

	/** 第一次规划时把 .ai-team/ 加进 .gitignore 并提交到主分支，只做这一次。动主分支之前先把新提交的编号告诉调用方。 */
	async ignoreSelf(before) {
		const from = await this.head();
		return this.temp(from, async (dir) => {
			const file = join(dir, '.gitignore'), text = existsSync(file) ? await readFile(file, 'utf8') : '';
			if (/^\/?\.ai-team\/?\s*$/m.test(text)) return null;
			await writeFile(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}.ai-team/\n`);
			const to = await this.commit(dir, 'Ignore .ai-team/');
			before?.(to);
			return await this.advance(from, to) ? to : null;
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
