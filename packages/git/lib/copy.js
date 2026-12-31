/** 一份工作目录：有人在里面改文件，提交、同步、比较、退回都在这里做。由 Repo 建，目录和分支归它管。 */
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const nameOf = (ref) => ref.replace(/^refs\/heads\//, '');
/** 写进忽略规则里的文件名，照字面理解。 */
const literal = (name) => `/${name.replace(/[\\*?[\]!# ]/g, '\\$&')}`;

export class Copy {
	#git; #book; #main; #branch; #what;
	/** 上一次保存时收不进提交的，和原因：repository 是那个目录自己带着 .git，unreadable 是没有权限读。 */
	left = [];

	/** book：git 给这份目录记账的地方。main、branch 是引用的全名，用完就扔的目录没有自己的分支。what：写在自动提交的说明前面，比如 “task login”。 */
	constructor({ git, dir, book, main, branch, what }) { this.dir = dir; this.#git = git; this.#book = book; this.#main = main; this.#branch = branch; this.#what = what; }

	/** 记一笔。和 git 的账记在一起：跟着目录一起删，也不会混进提交。写完要真正落盘，防的就是断电。 */
	#note(name, what) { const fd = openSync(join(this.#book, name), 'w'); try { writeFileSync(fd, JSON.stringify(what)); fsyncSync(fd); } finally { closeSync(fd); } }
	/** 没记过是 null。都是先记下再动手的，所以只写了一半就断电的，也当作没有。 */
	#noted(name) { try { return JSON.parse(readFileSync(join(this.#book, name), 'utf8')); } catch { return null; } }
	#forget(name) { rmSync(join(this.#book, name), { force: true }); }
	/** 好几步才做得完的事，先记下在做什么：中途断电，下次打开时收拾，见 recover。 */
	async #doing(what, work) { this.#note('doing', what); try { return await work(); } finally { this.#forget('doing'); } }

	head() { return this.#git.out(this.dir, 'rev-parse', 'HEAD'); }
	/** 从主分支的哪个提交分出来的。 */
	base() { return this.#git.out(this.dir, 'merge-base', this.#main, 'HEAD'); }

	async #add() { this.left = await this.#git.add(this.dir); }
	/** 现在的内容全部提交，没有改动就不提交。不写说明，就是先存一下。@returns 现在是哪个提交 */
	async commit(message = `${this.#what}: save work in progress`) {
		await this.#attach();
		await this.#add();
		const merging = await this.#git.is(this.dir, 'rev-parse', '-q', '--verify', 'MERGE_HEAD');
		if (merging || !await this.#git.is(this.dir, 'diff', '--cached', '--quiet')) await this.#git.run(this.dir, ['commit', '-q', '--no-verify', '--allow-empty', '-m', message]);
		return this.head();
	}

	/** 提交只能落在自己的分支上。有人在这里切到了别处（跑的脚本也会），切回来，文件不动：不然没审查过的内容会直接进别人的分支，甚至主分支。 */
	async #attach() {
		if (!this.#branch || (await this.#git.run(this.dir, ['symbolic-ref', '-q', 'HEAD'], { ok: false })).stdout.trim() === this.#branch) return;
		if (await this.#git.is(this.dir, 'merge-base', '--is-ancestor', this.#branch, 'HEAD')) await this.#git.run(this.dir, ['update-ref', this.#branch, 'HEAD']);      // 没在任何分支上的时候提交过的，接到自己的分支上
		await this.#git.run(this.dir, ['symbolic-ref', 'HEAD', this.#branch]);
	}

	/**
	 * 把最新的主分支合进来，自己没提交的先提交。
	 * 有冲突也照样合完、提交，由干活的人接着处理。返回哪些文件要他处理，见 #merge；以前留下、标记还在的也算：不然中途断电，再来的人不知道文件里有标记。
	 */
	async sync() {
		await this.commit();
		const message = `${this.#what}: merge ${nameOf(this.#main)}`, before = this.markers(this.#noted('conflicts') ?? []).map((file) => ({ file, kind: 'marked' }));
		return this.#doing({ sync: true }, async () => {
			const now = await this.#merge(['--no-edit', '-m', message, this.#main]), rows = [...before.filter((row) => !now.some((one) => one.file === row.file)), ...now], marked = rows.filter((row) => row.kind === 'marked').map((row) => row.file);
			if (marked.length > 0) this.#note('conflicts', marked); else this.#forget('conflicts');
			if (now.length > 0) await this.commit(`${message}, conflicts to be resolved`);
			return rows;
		});
	}
	/** 合进一个提交，用来试合并：不提交半成品，也不解决冲突。@returns 有冲突的文件，空的就是合好了 */
	merge(sha, message) { return this.#merge(['--no-ff', '--no-verify', '-m', message, sha]); }
	/**
	 * @returns {Promise<{ file: string, kind: string }[]>} 有冲突的文件。只有 marked 的文件里写着两边的内容和标记，别的 git 只能先留下一边，要有人看一眼留得对不对：
	 *   both 两边都改了，又没法一行一行合（图片之类），留的是这边的；deleted_there 那边删了，这边改了，留的是这边的；deleted_here 这边删了，那边改了，留的是那边的；moved 两边挪到了不同的地方，两份都留着
	 */
	async #merge(args) {
		const { code, stdout, stderr } = await this.#git.run(this.dir, ['merge', '-q', ...args], { ok: false }); if (code === 0) return [];
		const stages = new Map();
		for (const row of await this.#git.list(this.dir, 'ls-files', '-u', '-z')) { const at = row.indexOf('\t'), file = row.slice(at + 1); stages.set(file, `${stages.get(file) ?? ''}${row[at - 1]}`); }
		if (stages.size === 0) throw new Error(`The merge failed: ${(stderr || stdout).trim()}`);
		const marked = new Set(this.markers([...stages.keys()]));
		return [...stages].map(([file, has]) => ({ file, kind: marked.has(file) ? 'marked' : { 123: 'both', 23: 'both', 12: 'deleted_there', 13: 'deleted_here' }[has] ?? 'moved' }));
	}
	/** 这些文件里，哪些还有冲突标记。 */
	markers(files) { return files.filter((file) => { try { return /^(<{7,}|>{7,}) /m.test(readFileSync(join(this.dir, file), 'utf8')); } catch { return false; } }); }

	/** 内容从主分支重新开始。旧的留在提交历史里，不另开分支。 */
	async restart() {
		await this.commit();
		await this.reset(await this.#git.out(this.dir, 'commit-tree', `${this.#main}^{tree}`, '-p', 'HEAD', '-p', this.#main, '-m', `${this.#what}: start again from ${nameOf(this.#main)}`));
	}
	/** 回到某个提交，没提交的改动不要了。 */
	async reset(sha) {
		await this.#attach();
		await this.#doing({ reset: sha }, async () => {
			await this.#git.run(this.dir, ['reset', '-q', '--hard', sha]);
			await this.#git.run(this.dir, ['clean', '-ffdq'], { ok: false });                // 删不掉的留着
		});
	}

	/** 现在的内容是什么，一个编号：编号一样，内容就一样。不看忽略名单里的。 */
	async tree() { await this.#add(); return this.#git.out(this.dir, 'write-tree'); }
	/** 从某个提交到现在，改了哪些文件，没提交的、新增的都算。 */
	async changed(from) { await this.#add(); return this.#git.list(this.dir, 'diff', '--cached', '-z', '--no-renames', '--name-only', from); }
	/** 分出来以后一共改了什么，没提交的也算。和分叉点比：和最新的主分支比，别人刚合进去的会显示成被删掉。 */
	async diff() { await this.#add(); return this.#git.out(this.dir, 'diff', '--no-color', '--no-ext-diff', '--cached', await this.base()); }

	/** 这些文件退回到某个提交时的样子，那时没有的删掉。 */
	async restore(from, files) {
		await this.#add();                                                                // 刚新建、还没让 git 知道的也要删得掉
		const had = new Set((await this.#git.each(this.dir, files, 'ls-tree', '-r', '-z', '--name-only', from)).split('\0').filter(Boolean));
		await this.#doing({ restore: [from, files] }, async () => {
			await this.#git.each(this.dir, files.filter((file) => !had.has(file)), 'rm', '-qf', '--ignore-unmatch');      // 先删再写：原来是文件的地方，现在可能是目录
			await this.#git.each(this.dir, files.filter((file) => had.has(file)), 'checkout', '-q', from);
		});
	}

	/**
	 * 在目录里跑别的程序，跑完退回原来的内容，返回它动过哪些文件。忽略名单里的（依赖、缓存）不动，没变过的文件不重写。
	 * 跑到一半断电也一样：下次打开时先退回，不会把它留下的当成是人改的。
	 */
	async contained(work) {
		await this.#attach(); await this.#add();
		const before = { keep: this.left.map((row) => row.file), tree: await this.#git.out(this.dir, 'write-tree'), at: await this.#at() }; let files = [];
		await this.#doing({ contained: before }, async () => { try { await work(); } finally { files = await this.#undo(before); } });      // 命令出错，也要先退回再往外报
		return files;
	}
	/** 现在是哪个提交、哪个分支，两行。 */
	async #at() { return (await this.#git.run(this.dir, ['rev-parse', 'HEAD', '--symbolic-full-name', 'HEAD'], { ok: false })).stdout.trim(); }
	/** 退回到运行以前。它自己也会用 git：暂存过的、提交过的、切走的分支，也都退回去。keep：原来就在、只是收不进暂存区的，不能当成多出来的删掉。 */
	async #undo({ keep, tree, at }) {
		if (await this.#at() !== at) {
			const [sha] = at.split('\n'); if (this.#branch) await this.#git.run(this.dir, ['symbolic-ref', 'HEAD', this.#branch]);
			await this.#git.run(this.dir, ['update-ref', ...(this.#branch ? [this.#branch] : ['--no-deref', 'HEAD']), sha]);
		}
		rmSync(join(this.#book, 'MERGE_HEAD'), { force: true });                          // 合到一半就不管了的，不然下一次提交会当成是在合并
		if ((await this.#git.run(this.dir, ['write-tree'], { ok: false })).stdout.trim() !== tree) {
			rmSync(join(this.#book, 'index'), { force: true }); await this.#git.run(this.dir, ['read-tree', tree]);
			await this.#git.run(this.dir, ['update-index', '-q', '--refresh'], { ok: false });      // 没变过的文件先对上号，下面就不会重写它们
		}
		const not = (flag) => keep.flatMap((name) => [flag, literal(name)]), files = [...new Set(await this.#git.list(this.dir, 'ls-files', '-z', '-m', '-o', '--exclude-standard', '--directory', '--no-empty-directory', ...not('-x')))].filter((file) => !keep.includes(file)).sort();
		if (files.length > 0) {
			await this.#git.run(this.dir, ['checkout-index', '-a', '-f', '-q']);
			await this.#git.run(this.dir, ['clean', '-ffdq', ...not('-e')], { ok: false });       // 删不掉的（还被占用）留着，不影响结果
		}
		return files;
	}
	/** Repo 打开它时用，收拾上次断在中途的。跑到一半的程序，留下的东西退掉；合到一半的退掉，重新合，不然不知道哪些文件有冲突；退到一半的，接着退完。 */
	async recover() {
		const { contained, sync, reset, restore } = this.#noted('doing') ?? {};
		if (contained) await this.#undo(contained);
		else if (!existsSync(join(this.#book, 'index')) || !await this.#git.is(this.dir, 'ls-files', '-u')) { rmSync(join(this.#book, 'index'), { force: true }); await this.#git.run(this.dir, ['reset', '-q']); }      // 索引断电时写坏了：照上一次提交重建，文件不动
		if (sync) await this.#git.run(this.dir, ['reset', '-q', '--hard']);                // 合之前已经全部提交过
		if (reset) await this.reset(reset);
		if (restore) await this.restore(...restore);
		this.#forget('doing');
	}
}
