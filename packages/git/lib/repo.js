/**
 * 一个本地仓库，几个人同时在里面干活。
 *
 * 每人一个目录、一个分支，互相看不见改到一半的东西。合并先在用完就扔的目录里试，试好了主分支一步前进到位。
 * 人类自己的目录跟着主分支更新，他没提交的内容一律不碰。哪一步断电都接得上。
 * 提交用用户自己的身份。同一个仓库，同一时间只能有一个程序这样用它。
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { Copy } from './copy.js';
import { remove } from './files.js';
import { Folder } from './folder.js';
import { BATCH, Git, MB, split } from './git.js';
import { create, escaped, ignore, inspect, preview, real, saveReviewed, settings, valid } from './start.js';

/** 一次只做一件。 */
function serial() { let last = Promise.resolve(); return (work) => { const now = last.then(work); last = now.catch(() => {}); return now; }; }
/** 人类可能只取了一部分目录；干活的要有全部文件。 */
const FULL = { 'core.sparseCheckout': false };
/** .git 里写着记账的地方。 */
const bookOf = (dir) => resolve(dir, readFileSync(join(dir, '.git'), 'utf8').replace(/^gitdir:\s*/, '').trim());

export class Repo {
	#git; #folder; #label; #how; #ours; #books; #main;
	#opened = new Map();
	#lock = serial();       // 建删工作目录、更新主分支会争用同一把 git 锁

	/** 能不能在这里干活。能就给出主分支；不能，code 是原因的代号，why 是英文的一句话。main：已经知道主分支叫什么。 */
	static inspect(root, options) { return inspect(root, options); }
	/** 建仓库以前，先看首次提交会有哪些文件。不动项目里的任何东西。 */
	static preview(root, options) { return preview(root, options); }
	/** 建仓库，把现有的文件提交一次。已经有提交的，什么都不动。 */
	static create(root, options) { return create(root, options); }

	/** patience：锁被占着最多等多久。cleared：清掉了一把没有主人的锁时说一声。 */
	constructor(root, { main, patience, cleared, ...options }) {
		const { home, label } = settings(options);
		Object.assign(this, { root, main, home, dir: join(root, home) }); this.#label = label; this.#main = `refs/heads/${main}`;      // 写全名：标签也可以叫 main
		this.#ours = new RegExp(`[\\\\/]${escaped(home)}[\\\\/](?:wt|tmp)[\\\\/]`); this.#how = { patience, cleared, ours: (dir) => this.#ours.test(dir) };
		this.#git = new Git(this.#how, { top: root });
		this.#folder = new Folder({ git: this.#git, root, main: this.#main, ref: this.#ref('shown'), tmp: () => this.#room('tmp') });
		this.#room('wt');
	}
	get patience() { return this.#how.patience; }
	set patience(ms) { this.#how.patience = ms; }
	/** 自己的目录可能被人删掉，用之前补上。 */
	#room(name) { const dir = join(this.dir, name); mkdirSync(dir, { recursive: true }); return dir; }
	/** 自己记事用的引用都放在这下面。 */
	#ref(...names) { return ['refs', this.home.slice(1), ...names].join('/'); }

	// ---------------------------------------------------------------- 各人的工作目录
	#folderOf(name) { return `${this.#label}-${valid(name, 'The name')}`; }
	path(name) { return join(this.dir, 'wt', this.#folderOf(name)); }
	/** 现在有哪几份。 */
	copies() { const start = `${this.#label}-`; return readdirSync(this.#room('wt')).filter((name) => name.startsWith(start)).map((name) => name.slice(start.length)); }
	#copy(dir, name) {
		const book = bookOf(dir), git = new Git(this.#how, { settings: FULL, book, dir });
		return new Copy({ git, dir, book, main: this.#main, ...(name === undefined ? { what: 'temporary copy' } : { branch: this.#branch(name), what: `${this.#label} ${name}` }) });
	}
	#add(...args) { return new Git(this.#how, { settings: FULL, top: this.root }).run(this.root, ['worktree', 'add', '-q', ...args]); }
	#branch(name) { return `refs/heads/${this.#label}/${name}`; }

	/** 打开一份，没有就建。换人接手沿用，包括没提交的改动。再打开一次，给的是同一份。 */
	async open(name) {
		const dir = this.path(name), branch = `${this.#label}/${name}`;
		return this.#lock(async () => {
			const found = await this.#found(name); if (found) return found;
			await this.#drop(dir);
			const exists = await this.#git.is(this.root, 'rev-parse', '-q', '--verify', this.#branch(name));
			await this.#add(...(exists ? [dir, branch] : ['-b', branch, dir, this.#main]));
			return this.#remember(name, this.#copy(dir, name));
		});
	}
	/** 已经建好的那份。没有、或者建到一半的是 null：文件不全，也还没有索引，接着用的话，没写出来的文件会被当成有人删掉的。 */
	async #found(name) {
		const dir = this.path(name), book = await this.#linked(dir), whole = book && (existsSync(join(book, 'index')) || !existsSync(join(book, 'locked')));      // git 建的时候锁着，文件和索引都写完了才解开
		if (!whole) { this.#opened.delete(name); return null; }
		if (this.#opened.has(name)) return this.#opened.get(name);
		const copy = this.#copy(dir, name); await copy.recover();                          // 断在中途的，只会是上一个程序留下的
		return this.#remember(name, copy);
	}
	#remember(name, copy) { this.#opened.set(name, copy); return copy; }
	/** git 给这份目录记账的地方，没有是 null。项目整个搬了地方、或者复制了一份，两头记的绝对路径都还指着老地方：改成现在的。不改的话，没提交的内容就丢了；复制出来的更糟，提交会跑到原来那个仓库里去。 */
	async #linked(dir) {
		const own = real(dir); if (own === null) return null;
		let at = null; try { at = bookOf(dir); } catch { /* 有人把 .git 删了，或者在这里另建了一个仓库 */ }
		const here = at ? join(await this.#booksDir(), basename(at)) : (await this.#allBooks()).find((one) => this.#dirOf(one) === own); if (!here || !existsSync(join(here, 'gitdir'))) return null;
		if (at === null || real(at) !== real(here)) { rmSync(join(dir, '.git'), { recursive: true, force: true }); writeFileSync(join(dir, '.git'), `gitdir: ${here}\n`); }
		if (this.#dirOf(here) !== own) writeFileSync(join(here, 'gitdir'), `${join(own, '.git')}\n`);
		return here;
	}

	/** 用完了，收拾干净；里面还在跑的程序要先停掉。keep：没提交的先提交，分支留着，内容还找得回来。目录最后删：它还在，就知道上次没收拾完，再来一遍就行。@returns {Promise<boolean>} 目录删干净了没有 */
	async close(name, { keep = false } = {}) {
		const dir = this.path(name), folder = this.#folderOf(name);
		return this.#lock(async () => {
			if (keep) await (await this.#found(name))?.commit(`${this.#label} ${name}: closed, save work in progress`);
			this.#opened.delete(name);
			return this.#drop(dir, async () => {
				if (keep) return;
				await this.#git.run(this.root, ['branch', '-q', '-D', `${this.#label}/${name}`], { ok: false });
				for (const ref of (await this.#git.out(this.root, 'for-each-ref', '--format=%(refname)', `${this.#ref(folder)}/`)).split('\n').filter(Boolean)) await this.#git.run(this.root, ['update-ref', '-d', ref], { ok: false });
			});
		});
	}
	/** 把一个提交挂上名字，随时能找回。跟着这份工作目录一起收走。 */
	async keep(name, title, sha) { await this.#git.run(this.root, ['update-ref', this.#ref(this.#folderOf(name), valid(title, 'The title')), sha]); }

	/** 在一个全新的目录里做事，做完删掉。里面是哪个提交的文件；null 就是主分支。 */
	async temp(ref, work) {
		const dir = join(mkdtempSync(join(this.#room('tmp'), 'w-')), 'r');
		try { await this.#lock(() => this.#add('--detach', dir, ref ?? this.#main)); return await work(this.#copy(dir)); }
		finally { await this.#lock(() => this.#drop(dir)); await remove(dirname(dir)); }
	}

	/** 开始用之前调一次：清掉上次异常退出留下的临时目录，和 git 替它们记的账。还让这台机器上的 git 不去管放自己东西的目录：人类随手 git add，不会把它收进去。 */
	async cleanup() {
		await this.#lock(async () => {
			await this.#hide();
			const tmp = this.#room('tmp'), half = new RegExp(`^(?:${escaped(this.#label)}-.+|r\\d*)$`);
			for (const name of readdirSync(tmp)) await remove(join(tmp, name));
			for (const name of this.copies()) await this.#linked(this.path(name));
			await this.#forget((at, dir) => dir ? this.#ours.test(`${dir}/`) && !existsSync(join(dir, '.git')) : half.test(basename(at)));
			for (const lock of await this.#branchLocks()) await this.#git.clear(lock);
		});
	}
	/** 这台机器上的 git 从此不看放自己东西的目录。 */
	async #hide() { await ignore(dirname(await this.#booksDir()), this.home, 'info/exclude'); }
	/** 自己的分支上留着的锁。删分支时刚好断电，分支没了，锁还在：以后没有命令再碰到它，不收就一直在。 */
	async #branchLocks() {
		const mine = join(dirname(await this.#booksDir()), 'refs', 'heads', this.#label); let names = []; try { names = readdirSync(mine); } catch { /* 还没有自己的分支 */ }
		return names.filter((name) => name.endsWith('.lock')).map((name) => join(mine, name));
	}
	async #booksDir() { return this.#books ??= join(resolve(this.root, await this.#git.out(this.root, 'rev-parse', '--git-common-dir')), 'worktrees'); }
	/** 一本账记的是哪个目录。建到一半断电的，可能还没写下来。 */
	#dirOf(at) { try { const dir = dirname(resolve(at, readFileSync(join(at, 'gitdir'), 'utf8').trim())); return real(dir) ?? dir; } catch { return null; } }
	/** 让 git 忘掉自己建的某些工作目录。不用 git worktree prune：建到一半断电的它不清，人类放在移动硬盘上、暂时没接上的它反而会清掉。先删 gitdir：没有它就不算数了，剩下的删到一半断电，也不会被当成还能用的，下次开工再清。 */
	async #forget(gone) { for (const at of await this.#allBooks()) if (gone(at, this.#dirOf(at))) { rmSync(join(at, 'gitdir'), { force: true }); rmSync(at, { recursive: true, force: true }); } }
	async #allBooks() { const books = await this.#booksDir(); return existsSync(books) ? readdirSync(books).map((name) => join(books, name)) : []; }
	async #drop(dir, before = async () => {}) {
		const own = join(real(dirname(dir)) ?? dirname(dir), basename(dir));               // git 记的是真实路径
		await this.#forget((_at, of) => of === own);
		await before();
		return remove(dir);
	}

	// ---------------------------------------------------------------- 主分支
	/** 某个提交、分支、标签现在是哪个提交。不写就是主分支。 */
	head(ref = this.#main) { return this.#git.out(this.root, 'rev-parse', '--verify', `${ref}^{commit}`); }
	/** 主分支上有没有这个提交。 */
	contains(sha) { return this.#git.is(this.root, 'merge-base', '--is-ancestor', sha, this.#main); }
	/** 从主分支的哪个提交分出去的。 */
	base(sha) { return this.#git.out(this.root, 'merge-base', this.#main, sha); }
	/** 从主分支分出去以后，改了哪些文件。 */
	touched(sha) { return this.#git.list(this.root, 'diff', '-z', '--no-renames', '--name-only', `${this.#main}...${sha}`); }
	/** 两个提交差在哪。stat：只要每个文件改了几行。 */
	diff(from, to, { stat = false } = {}) { return this.#git.out(this.root, 'diff', '--no-color', '--no-ext-diff', ...(stat ? ['--stat'] : []), from, to); }
	/** 主分支上最近的提交，新的在前，time 是毫秒。from：只要它以后的。merges：只看主分支自己走的每一步，一次合并算一步。 */
	async log({ from = null, most = 20, merges = false } = {}) {
		const text = await this.#git.out(this.root, 'log', '--no-color', ...(merges ? ['--first-parent'] : []), '--format=%H%x09%h%x09%ct%x09%s', `-${most}`, from ? `${from}..${this.#main}` : this.#main, '--');
		return text.split('\n').filter(Boolean).map((row) => { const [sha, short, time, ...title] = row.split('\t'); return { sha, short, time: Number(time) * 1000, title: title.join('\t') }; });
	}

	/** 主分支从 from 前进到 to。@returns {Promise<boolean>} 主分支刚被别人动过就是 false */
	advance(from, to) {
		return this.#lock(async () => {
			const { code, error } = await this.#git.run(this.root, ['update-ref', '--stdin'], { ok: false, input: `${await this.#folder.before(from)}update ${this.#main} ${to} ${from}\n` });
			if (code !== 0 && await this.head() === from) throw error;
			return code === 0;
		});
	}
	/** 把放自己东西的目录写进 .gitignore，提交到主分支。已经写了的什么都不做。动主分支之前，先把新提交的编号告诉调用方。@returns 新的提交，没有就是 null */
	async ignore(before) {
		const from = await this.head();
		return this.temp(from, async (copy) => {
			if (!await ignore(copy.dir, this.home)) return null;
			const to = await copy.commit(`Ignore ${this.home}/`);
			before?.(to);
			return await this.advance(from, to) ? to : null;
		});
	}
	/** 人类的目录跟上主分支：没动过的文件更新，动过的一律不碰。没做完的，下次接着做。@returns {Promise<string[]>} 保持原样的文件 */
	catchUp() { return this.#lock(() => this.#folder.catchUp()); }
	/** 人类的目录里没提交的文件 → 内容指纹。 */
	dirty() { return this.#lock(() => this.#folder.dirty(`${this.home}/`)); }
	/** 人类的目录里开着哪个分支，不一定是主分支。停在某个提交上、没有开着分支的，是 null。 */
	async here() { return (await this.#git.run(this.root, ['symbolic-ref', '-q', 'HEAD'], { ok: false })).stdout.trim().replace(/^refs\/heads\//, '') || null; }
	/**
	 * 把人类目录里没提交的，按现在的样子提交到主分支，先问过他再用。他开着别的分支、合并做到一半的时候不行：那不是主分支该有的内容。
	 * @returns {Promise<{ sha: string | null, left: { file: string, why: string }[] }>} sha：新的提交，没有什么要提交的是 null。left：收不进来的
	 */
	take(message, expected) {
		return this.#lock(async () => {
			const here = await this.here(); if (here !== this.main) throw new Error(`The folder ${this.root} has ${here ? `the branch ${here}` : 'no branch'} open, not ${this.main}`);
			for (const name of ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD']) if (await this.#git.is(this.root, 'rev-parse', '-q', '--verify', name)) throw new Error(`${this.root} is in the middle of a merge. Finish or abort it first`);
			await this.#folder.catchUp();                                                     // 还没更新完的旧文件不是他改的，提交了就把别人的退回去了
			await this.#hide();
			// add -A 会抹掉部分暂存的版本。检查索引和工作目录的两列状态，连冲突与暂存后又删掉的也挡住。
			const changes = await this.#git.list(this.root, 'status', '--porcelain', '-z', '-uall', '--no-renames');
			for (const row of changes) {
				const file = row.slice(3);
				if (file === this.home || file.startsWith(`${this.home}/`) || (row[0] !== ' ' && row[1] !== ' ' && row[0] !== '?')) throw new Error(`Check the index before committing: ${file} has staged changes that cannot be safely included`);
			}
			if (expected) {
				const { from, files } = expected;
				if (await this.head() !== from || !isDeepStrictEqual(await this.#folder.dirty(`${this.home}/`), files)) throw new Error('The files or branch have changed. Review them again');
				const left = Object.entries(files).filter(([, mark]) => mark === 'other' || mark === 'unreadable').map(([file, mark]) => ({ file, why: mark === 'other' ? 'repository' : mark }));
				return { sha: await saveReviewed(this.#git, this.root, this.#main, from, files, message), left };
			}
			const left = await this.#git.add(this.root, this.home);
			if (await this.#git.is(this.root, 'diff', '--cached', '--quiet', '--no-ext-diff')) return { sha: null, left };
			await this.#git.run(this.root, ['commit', '-q', '-m', message]);
			return { sha: await this.head(), left };
		});
	}

	// ---------------------------------------------------------------- 提交里的文件。不写 ref 就是主分支
	/** 有哪些文件，各自的内容编号：编号一样，内容就一样。@returns {Promise<Map<string, string>>} */
	async files(ref = this.#main) { return blobs(await this.#git.list(this.root, 'ls-tree', '-r', '-z', '--full-tree', ref)); }
	/** 这些文件的内容，顺序和问的一样，没有的是 null。 */
	async read(files, ref = this.#main) {
		const ids = blobs(split(await this.#git.each(this.root, files, 'ls-tree', '-r', '-z', '--full-tree', ref))), wanted = [...new Set(files.map((file) => ids.get(file)).filter(Boolean))], texts = new Map(); if (wanted.length === 0) return files.map(() => null);
		const { stdout } = await this.#git.run(this.root, ['cat-file', '--batch'], { raw: true, input: `${wanted.join('\n')}\n` });
		for (let at = 0; at < stdout.length;) { const line = stdout.indexOf(10, at), [id, , size] = stdout.toString('utf8', at, line).split(' '), end = line + 1 + Number(size); texts.set(id, stdout.toString('utf8', line + 1, end)); at = end + 1; }
		return files.map((file) => texts.get(ids.get(file)) ?? null);
	}
	/** 这些文件最后一次改动是什么时候，毫秒，顺序和问的一样。删掉也算改动，从来没有过的是 null。只看主分支自己走的每一步：分支上改的，合并进来的那一刻才算。 */
	async dates(files, ref = this.#main) {
		const when = new Map(), asked = [...new Set(files)], look = ['log', '--first-parent', '-m', '--no-renames', '--no-color', '--name-only', '-z', '--format=%x01%ct', ref]; let at = null, first = false;
		// 问得多，就把历史从头到尾看一遍：每个提交都拿几千个文件名去比，要几十秒。历史大得读不下的，还是一批一批问
		const whole = asked.length > BATCH ? await this.#git.run(this.root, [...look, '--'], { ok: false, room: 64 * MB }) : null, text = whole?.code === 0 ? whole.stdout : await this.#git.each(this.root, asked, ...look);
		for (const one of split(text)) {
			if (one.startsWith('\x01')) { at = Number(one.slice(1)) * 1000; first = true; continue; }
			const file = first ? one.slice(1) : one; first = false; if (!when.has(file)) when.set(file, at);             // 新的在前，第一次出现就是最后一次改；每个提交的第一个文件名前面有一个换行
		}
		return files.map((file) => when.get(file) ?? null);
	}
}
/** 每行是 “权限 类型 编号\t文件名”。子模块不是文件。 */
const blobs = (rows) => new Map(rows.map((row) => { const at = row.indexOf('\t'), [, kind, id] = row.slice(0, at).split(' '); return [row.slice(at + 1), kind, id]; }).filter(([, kind]) => kind === 'blob').map(([file, , id]) => [file, id]));
