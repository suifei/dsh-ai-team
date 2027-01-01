/** 人类自己的目录：主分支有了新内容，跟着更新；他没提交的，一律不碰。 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, lstatSync, readlinkSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { erase, kindOf, parents, replace, stamp } from './files.js';
import { split } from './git.js';

/** 再大的文件就不读内容了，看大小和修改时间。 */
const BIG = 50 * 1024 * 1024;

export class Folder {
	#git; #main; #ref; #tmp;
	/** main 是主分支的全名。ref：记着这个目录显示到哪个提交了，只在主分支已经前进、它还没更新完的时候才有。tmp()：放临时文件的地方。 */
	constructor({ git, root, main, ref, tmp }) { this.root = root; this.#git = git; this.#main = main; this.#ref = ref; this.#tmp = tmp; }

	/** 现在开着的是不是主分支。 */
	async #here() { return (await this.#git.run(this.root, ['symbolic-ref', '-q', 'HEAD'], { ok: false })).stdout.trim() === this.#main; }
	async #shown() { return (await this.#git.run(this.root, ['rev-parse', '-q', '--verify', `${this.#ref}^{commit}`], { ok: false })).stdout.trim() || null; }
	/** 主分支要从 from 前进了：和它同一次操作里要做的事，记下这里现在显示的是哪个提交。之后断电，也知道从哪里接着更新。 */
	async before(from) { const shown = await this.#here() ? await this.#shown() ?? from : null; return shown ? `update ${this.#ref} ${shown}\n` : ''; }

	/** 没提交的文件 → 内容指纹。还没跟上主分支时，那些旧文件不是人类改的，不算。 */
	async dirty(skip) {
		const late = await this.#behind(), rows = {};
		for (const row of await this.#git.list(this.root, 'status', '--porcelain', '-z', '-uall', '--no-renames')) {
			const file = row.slice(3);
			if (!file.startsWith(skip) && !(late?.files.includes(file) && !late.theirs.has(file))) rows[file] = markOf(join(this.root, file));
		}
		return rows;
	}

	/** 跟上主分支：人类没动过的文件更新，动过的一律不碰。没做完的，下次接着做。@returns {Promise<string[]>} 保持原样的文件 */
	async catchUp() {
		const late = await this.#behind(); if (!late) return [];
		const { to, files, now, theirs, staged, stamps } = late, ours = files.filter((file) => !theirs.has(file)), at = (file) => kindOf(join(this.root, file));
		const mine = (file) => { const same = at(file) === null || stamp(join(this.root, file)) === stamps.get(file); if (!same) theirs.add(file); return same; };      // 就在这一小会儿，人类又存了一次的，算他的
		for (const file of ours) if (!now.has(file) && mine(file)) erase(this.root, file);
		const write = ours.filter((file) => now.has(file) && (now.differs(file) || at(file) === null));       // 只改了大小写的名字，刚才可能被当成旧文件删掉了
		await this.#git.each(this.root, files.filter((file) => !staged.has(file)), 'reset', '-q', to);
		const hidden = await this.#hidden(write), blocked = write.filter((file) => !hidden.has(file) && (at(file) === 'dir' || parents(file).some((dir) => at(dir) === 'file')));      // 目录和文件互换了，而原来的位置上有人类自己的东西
		await this.#write(to, write.filter((file) => !hidden.has(file) && !blocked.includes(file)), mine);
		await this.#git.run(this.root, ['update-ref', '-d', this.#ref]);
		return [...theirs, ...blocked];
	}
	/** 把这些文件写成某个提交里的样子。先在旁边写好、落盘，再一步换上去：直接写的话，写到一半断电，那半截既不是旧的也不是新的，会被当成人类改的，一直留在那里。 */
	async #write(commit, files, mine) {
		if (files.length === 0) return;
		const dir = mkdtempSync(join(this.#tmp(), 'f-')), made = join(dir, 'files'), env = { GIT_INDEX_FILE: join(dir, 'index') }; mkdirSync(made);
		try {
			await this.#git.run(this.root, ['read-tree', commit], { env });
			await this.#git.run(this.root, [`--work-tree=${made}`, 'checkout-index', '-q', '-f', '-z', '--stdin'], { env, input: files.map((file) => `${file}\0`).join('') });
			for (const file of files) if (existsSync(join(made, file)) || kindOf(join(made, file))) if (mine(file)) { mkdirSync(dirname(join(this.root, file)), { recursive: true }); replace(join(made, file), join(this.root, file)); }
		} finally { rmSync(dir, { recursive: true, force: true }); }
		await this.#git.run(this.root, ['update-index', '-q', '--refresh'], { ok: false });       // 让索引认得刚写的文件，人类那边看状态才不用重新比一遍内容
	}
	/** 人类让 git 别管的文件：只取了一部分目录的仓库，其余的都是。磁盘上没有它们，不是谁删的，也不用写出来。 */
	async #hidden(files) { return new Set(split(await this.#git.each(this.root, files, 'ls-files', '-t', '-z')).filter((row) => row.startsWith('S ')).map((row) => row.slice(2)).filter((file) => kindOf(join(this.root, file)) === null)); }

	/** 落后于主分支时，差哪些文件，哪些是人类动过的。人类动过的意思是：内容既不是更新前的，也不是更新后的，工作区和暂存区都这样看。 */
	async #behind() {
		const shown = await this.#shown();
		if (!shown || !await this.#here()) return null;
		const to = await this.#git.out(this.root, 'rev-parse', '--verify', `${this.#main}^{commit}`), files = await this.#git.list(this.root, 'diff', '-z', '--no-renames', '--name-only', shown, to), stamps = new Map(files.map((file) => [file, stamp(join(this.root, file))])), old = await this.#compare(shown, files), now = await this.#compare(to, files), hidden = await this.#hidden(files);
		const staged = new Set(files.filter((file) => old.staged.has(file) && now.staged.has(file)));
		return { to, files, now, staged, stamps, theirs: new Set(files.filter((file) => staged.has(file) || (!hidden.has(file) && old.differs(file) && now.differs(file)))) };
	}
	/** 这些文件和某个提交一不一样。另建一份只有这些文件的临时索引来比，不碰人类的索引；换行符、权限、链接都按 git 自己的规矩算。 */
	async #compare(commit, files) {
		const dir = mkdtempSync(join(this.#tmp(), 'i-')), env = { GIT_INDEX_FILE: join(dir, 'index') };
		try {
			const tree = await this.#git.each(this.root, files, 'ls-tree', '-r', '-z', commit), names = new Set(split(tree).map((row) => row.slice(row.indexOf('\t') + 1)));
			if (tree) await this.#git.run(this.root, ['update-index', '-z', '--index-info'], { env, input: tree });
			const changed = new Set(tree ? split((await this.#git.run(this.root, ['diff', '-z', '--name-only', '--no-ext-diff'], { env })).stdout) : []);
			return { has: (file) => names.has(file), differs: (file) => names.has(file) ? changed.has(file) : kindOf(join(this.root, file)) === 'file', staged: new Set(split(await this.#git.each(this.root, files, 'diff', '--cached', '-z', '--no-renames', '--name-only', commit))) };
		} finally { rmSync(dir, { recursive: true, force: true }); }
	}
}

/** 内容变没变，看这个就知道。 */
export function markOf(path) {
	try {
		const at = lstatSync(path); if (at.isSymbolicLink()) return `link:${readlinkSync(path)}`; if (!at.isFile()) return 'other';
		return at.size > BIG ? `${at.size} ${at.mtimeMs}` : createHash('sha1').update(readFileSync(path)).digest('hex');
	} catch (error) { return error.code === 'ENOENT' || error.code === 'ENOTDIR' ? 'deleted' : 'unreadable'; }
}
