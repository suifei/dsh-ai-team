/** 磁盘上的文件和目录。 */
import { chmodSync, closeSync, fsyncSync, lstatSync, openSync, readdirSync, renameSync, rmdirSync, rmSync, unlinkSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';

/** 链接算文件，不看它指向哪里。 */
export const kindOf = (path) => { try { return lstatSync(path).isDirectory() ? 'dir' : 'file'; } catch { return null; } };
/** 上面各级目录，从近到远，不含仓库根目录。 */
export const parents = (file) => { const dirs = []; for (let dir = dirname(file); dir !== '.'; dir = dirname(dir)) dirs.push(dir); return dirs; };

/** 删掉一个文件，空了的目录也一起删，和 git 自己的做法一样。 */
export function erase(root, file) {
	if (kindOf(join(root, file)) !== 'file') return;
	rmSync(join(root, file), { force: true });
	for (const dir of parents(file)) try { rmdirSync(join(root, dir)); } catch { return; }
}

/** 这个文件有没有被人动过，看这个就知道。没有是 null。 */
export const stamp = (path) => { try { const at = lstatSync(path); return `${at.ino} ${at.size} ${at.mtimeMs}`; } catch { return null; } };
/** 用写好的文件换掉原来的：要么是旧的，要么是新的，断电也不会剩下半截。 */
export function replace(from, to) {
	if (lstatSync(from).isFile()) { const fd = openSync(from, 'r+'); try { fsyncSync(fd); } finally { closeSync(fd); } }
	renameSync(from, to);
}

/**
 * 删掉整个目录。里面有不让写的目录（测试留下的），先把权限改回来；刚结束的程序、杀毒软件会把文件占住一小会儿，过一下再删。
 * 不用 rm 自带的重试：它在每一层目录都重试一遍，深一层就多等 6 倍，删不掉的文件埋得深一点，几个小时都回不来。
 * @returns {Promise<boolean>} 删干净了没有：别的用户建的（容器里的程序留下的），怎么都删不掉
 */
export async function remove(dir) {
	for (const wait of [0, 100, 400, 1000]) {
		if (wait > 0) await new Promise((done) => { setTimeout(done, wait); });
		try { await rm(dir, { recursive: true, force: true }); return true; } catch { if (sweep(dir)) return true; }
	}
	return false;
}
/** 一个一个删：有一个删不掉，不耽误别的。 */
function sweep(path) {
	const kind = kindOf(path); if (kind === null) return true;
	const attempt = () => { try { if (kind === 'dir') rmdirSync(path); else unlinkSync(path); return true; } catch (error) { return error.code === 'ENOENT'; } };
	if (kind === 'dir') { try { chmodSync(path, 0o700); for (const name of readdirSync(path)) sweep(join(path, name)); } catch { /* 不是自己的目录，改不了，也看不了 */ } return attempt(); }
	return attempt() || writable(path) && attempt();
}
/** Windows 上只读的文件删不掉，先去掉只读。链接不碰：改的会是它指着的那个文件。 */
function writable(path) { try { if (!lstatSync(path).isFile()) return false; chmodSync(path, 0o600); return true; } catch { return false; } }
