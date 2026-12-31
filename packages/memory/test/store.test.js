/** 索引文件：坏了、版本不对、放不了、写到一半断电，都不影响找；不是自己的文件，一个字节都不动。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Memory } from '../index.js';
import { after, breaking, failed, folder, found, note, notes, open, random } from './kit.js';

const ROWS = Array.from({ length: 60 }, (_, n) => note(n, `第 ${n} 条，说的是${['日期', '金额', '排序'][n % 3]}，${'说明文字'.repeat(n)}`)), WANT = ROWS.filter((_, n) => n % 3 === 1).map((row) => row.id).sort();
const check = async (memory, why = '') => assert.deepEqual((await found(memory, '金额', { most: 100 })).sort(), WANT, why);
/** 做好一个完整的索引文件。 */
async function made(t, rows = ROWS) { const dir = folder(t), file = join(dir, 'memory.db'), memory = new Memory(file, { sources: [notes(rows)] }); await memory.search('金额'); await memory.close(); return { dir, file, bytes: readFileSync(file) }; }

test('关掉再打开，索引还在，不用重抄；删掉文件，自己重建', async (t) => {
	const { dir, file } = await made(t), db = new DatabaseSync(file); assert.equal(db.prepare('select count(*) n from records').get().n, 60); const { n } = db.prepare('select max(n) n from records').get(); db.close(); assert.deepEqual(readdirSync(dir), ['memory.db'], '正常关掉以后，旁边没有剩下的文件');
	const again = open(t, notes(ROWS), { file }); await check(again); await again.close(); const same = new DatabaseSync(file); assert.equal(same.prepare('select max(n) n from records').get().n, n, '没有重抄'); same.close();
	const other = join(dir, 'new.db'), fresh = open(t, notes(ROWS), { file: other }); await check(fresh); assert.ok(statSync(other).size > 0 || existsSync(`${other}-wal`));
});

test('文件里随便哪个字节坏了：要么照样能用，要么换一个新的重抄，找到的一样多', async (t) => {
	const { dir, bytes } = await made(t), { int } = random(7); let renewed = 0;
	for (let n = 0; n < 120; n += 1) {
		const file = join(dir, `bad-${n}.db`), bad = Buffer.from(bytes), at = n < 40 ? 100 + int(3900) : 100 + int(bad.length - 200); for (let k = 0; k < 1 + int(64); k += 1) bad[at + k] = int(256); writeFileSync(file, bad);        // 前四十个专坏第一页：表的定义在那里
		const memory = open(t, notes(ROWS), { file }); await check(memory, `第 ${n} 个，从 ${at} 起坏了`); if (memory.troubles.length > 0) renewed += 1; await memory.close();
	}
	assert.ok(renewed > 10, `只换过 ${renewed} 个新的，说明没坏到要紧的地方，这个测试就没有意义`);
});

test('文件只剩半截、是空的、是别的版本写的：换新的，找到的一样多', async (t) => {
	const { dir, bytes } = await made(t), old = (sql) => (file) => { writeFileSync(file, bytes); const db = new DatabaseSync(file); db.exec(sql); db.close(); };
	for (const [name, make] of Object.entries({ 空的: (file) => writeFileSync(file, ''), 半截: (file) => writeFileSync(file, bytes.subarray(0, 4096 * 3)), 只有头: (file) => writeFileSync(file, bytes.subarray(0, 4096)), 新版本: old('pragma user_version=99'), 旧版本少了表: old('pragma user_version=0; drop table vectors'), 少了一列: old('alter table pieces drop column line') })) {
		const file = join(dir, `${name}.db`); make(file); const memory = open(t, notes(ROWS), { file }); await check(memory, name); await memory.close(); const db = new DatabaseSync(file); assert.equal(db.prepare('pragma user_version').get().user_version, 1, name); db.close();
	}
});

test('不是自己的文件，一个字节都不动：别的数据库、普通文件、文件夹；改放内存，照样能找，并且说一声', async (t) => {
	const dir = folder(t), other = join(dir, 'app.db'), text = join(dir, '日记.txt'), sub = join(dir, 'sub'); mkdirSync(sub); writeFileSync(join(sub, 'a'), 'a'); writeFileSync(text, '亲爱的日记\n'.repeat(50)); { const db = new DatabaseSync(other); db.exec("create table users(name text); insert into users values('张三')"); db.close(); }
	const fake = join(dir, '巧合.bin'); writeFileSync(fake, Buffer.concat([Buffer.alloc(68, 'x'), Buffer.from('memo'), Buffer.alloc(200, 'x')]));        // 只有那四个字节碰巧一样，也不是自己的
	for (const file of [other, text, fake]) { const before = readFileSync(file), memory = open(t, notes(ROWS), { file }); await check(memory, file); await memory.close(); assert.ok(readFileSync(file).equals(before), file); assert.match(memory.troubles.at(-1).join(' '), /^index .* was not made by this library, so it is left alone/); }
	const memory = open(t, notes(ROWS), { file: sub }); await check(memory); await memory.close(); assert.deepEqual(readdirSync(sub), ['a']); assert.equal(memory.troubles[0][0], 'index'); assert.deepEqual(readdirSync(dir).sort(), ['app.db', 'sub', '巧合.bin', '日记.txt'].sort());
	assert.equal((await made(t)).bytes.toString('latin1', 68, 72), 'memo', '记号不能改：改了，以前的文件就都认不出来了');
});

test('放不了文件：文件夹没有、不让写；磁盘写满了；别的程序一直占着：改放内存，照样能找', { skip: process.platform === 'win32' || process.getuid?.() === 0 ? '这里的权限不管用' : false }, async (t) => {
	const dir = folder(t), locked = join(dir, 'locked'); mkdirSync(locked); chmodSync(locked, 0o500); after(t, () => chmodSync(locked, 0o700));
	for (const file of [join(dir, '没有的文件夹', 'm.db'), join(locked, 'm.db')]) { const memory = open(t, notes(ROWS), { file }); await check(memory, file); assert.equal(memory.troubles.length, 1); assert.equal(memory.troubles[0][0], 'index'); }
	const { file } = await made(t); chmodSync(file, 0o400); const readonly = open(t, notes([...ROWS, note('新', '新的金额')]), { file }); assert.equal((await found(readonly, '金额', { most: 100 })).length, 21); assert.equal(readonly.troubles[0][0], 'index'); chmodSync(file, 0o600);
	const { exec } = DatabaseSync.prototype; after(t, () => { DatabaseSync.prototype.exec = exec; }); let small = true; DatabaseSync.prototype.exec = function (sql) { const value = exec.call(this, sql); if (small && /journal_mode/.test(sql)) exec.call(this, 'pragma max_page_count=20'); return value; };
	const full = new Memory(join(dir, 'full.db'), { sources: [notes(ROWS)], trouble: (what, error) => { small = false; said.push(error.message); } }), said = []; after(t, () => full.close()); await check(full, '写满了'); assert.match(said[0], /full/); DatabaseSync.prototype.exec = exec;
	const taken = await made(t), holder = new DatabaseSync(taken.file); holder.exec('pragma locking_mode=exclusive; begin immediate; create table x(y); commit;'); after(t, () => holder.close()); const memory = open(t, notes(ROWS), { file: taken.file }); await check(memory, '占着'); assert.match(memory.troubles[0][1], /locked/);
});

/** 另一个进程：不停地改来源、不停地找。 */
const CHILD = `import { Memory } from ${JSON.stringify(new URL('../index.js', import.meta.url).href)}; const [file, seed] = process.argv.slice(-2);
	for (let n = Number(seed); ; n += 1) { const rows = Array.from({ length: 40 }, (_, k) => ({ id: 'note ' + k, title: 'Note ' + k, parts: [{ at: 'Text', text: (k % 4 === 0 ? '金额 ' : '日期 ') + (k % 3 === 0 ? n : '') + '说明'.repeat(k * 5) }] }));
		const memory = new Memory(file, { sources: [{ name: 'note', records: () => rows }], trouble: (what, error) => { if (!/locked/.test(error.message)) { console.log('出错', what, error.message); process.exit(8); } } }), got = await memory.search('金额', { most: 100 }); if (got.rows.length !== 10) { console.log('只找到', got.rows.length); process.exit(9); } await memory.close(); console.log(n); }`;
/** 起一个，说满 n 行才算真的跑起来。 */
const started = (one, n) => new Promise((resolve) => { const look = () => { if (one.said.split('\n').length > n) resolve(); }; one.stdout.on('data', look); one.on('close', resolve); });
const child = (file, seed) => { const one = spawn(process.execPath, ['--no-warnings', '--input-type=module', '-e', CHILD, '--', file, String(seed)], { stdio: ['ignore', 'pipe', 'pipe'] }); one.said = ''; one.stdout.on('data', (data) => { one.said += data; }); one.stderr.on('data', (data) => { one.said += data; }); one.over = new Promise((resolve) => { one.on('close', (code, signal) => resolve({ code, signal })); }); return one; };

test('写到一半进程被杀掉：再打开照样能用，找到的一样多', async (t) => {
	const dir = folder(t), file = join(dir, 'memory.db'), { int } = random(3);
	for (let n = 0; n < 15; n += 1) { const one = child(file, n * 1000); await new Promise((resolve) => { one.stdout.once('data', () => setTimeout(resolve, int(40))); one.on('close', resolve); }); one.kill('SIGKILL'); await one.over; assert.doesNotMatch(one.said, /[^\d\s]/, one.said); const copy = join(dir, `copy-${n}.db`); for (const tail of ['', '-wal']) if (existsSync(file + tail)) copyFileSync(file + tail, copy + tail); const memory = open(t, notes(ROWS), { file: copy }); await check(memory, `第 ${n} 次`); await memory.close(); }
});

test('两个程序同时用一个索引文件：谁都不出错，各自找到的都对', async (t) => {
	const file = join(folder(t), 'memory.db'), both = [child(file, 0), child(file, 0), child(file, 500)]; await Promise.all(both.map((one) => started(one, 6))); for (const one of both) one.kill('SIGKILL'); for (const one of both) { await one.over; assert.doesNotMatch(one.said, /[^\d\s]/, one.said); assert.ok(one.said.split('\n').length > 6, one.said); }
});

test('程序写错了的 SQL，换了新文件也一样错：不会一直换下去，最后把真正的原因报出来', async (t) => {
	const file = join(folder(t), 'memory.db'), memory = open(t, notes(ROWS), { file }), { prepare } = DatabaseSync.prototype; after(t, () => { DatabaseSync.prototype.prepare = prepare; });
	DatabaseSync.prototype.prepare = function (sql) { return prepare.call(this, /^select place, stamp/.test(sql) ? 'select x from nowhere' : sql); }; await assert.rejects(memory.search('金额'), /no such table: nowhere/); assert.deepEqual(memory.troubles.map(([what]) => what), Array(4).fill('index'), '换三次新的，还不行就放内存');
	DatabaseSync.prototype.prepare = prepare; await check(memory, '好了以后照常');
});

test('正在找的时候，别的程序改了索引：找到的是同一刻的，不会漏掉正好被改的那一条', async (t) => {
	const file = join(folder(t), 'memory.db'), memory = open(t, notes([note(1, '金额一'), note(2, '金额二')]), { file }); await memory.sync(); const other = new DatabaseSync(file); after(t, () => other.close());
	const row = Object.getPrototypeOf(other.prepare('select 1')), { all } = row; after(t, () => { row.all = all; }); let hit = 0;
	row.all = function (...args) { const rows = all.apply(this, args); if (/bm25/.test(this.sourceSQL) && hit === 0) { hit += 1; other.exec("begin immediate; delete from pieces; delete from texts; delete from records; commit"); } return rows; };
	const { rows } = await memory.search('金额'); assert.equal(hit, 1); assert.deepEqual(rows.map((one) => [one.id, one.parts[0].text]), [['note 1', '金额一'], ['note 2', '金额二']]); row.all = all; assert.deepEqual(await found(memory, '金额'), ['note 1', 'note 2'], '下一次又抄齐了');
});

/** 旧文件里留一个记号，看它后来还在不在：不在了，就是换了新的。 */
const marked = async (t) => { const it = await made(t), db = new DatabaseSync(it.file); db.exec("insert into meta values('旧的','1')"); db.close(); return { ...it, bytes: readFileSync(it.file), old: () => { const now = new DatabaseSync(it.file); try { return now.prepare("select count(*) n from meta where k='旧的'").get().n === 1; } finally { now.close(); } } }; };

test('出了错怎么办，看是哪一种：换个新文件也没用的，放内存里，原来的文件不动；别的都换新文件', async (t) => {
	for (const code of [5, 8, 10, 13, 14, 5 + 256, 10 + 3 * 256]) { const { dir, file, bytes } = await marked(t), now = breaking(t, /^select place, stamp/, failed(code)), memory = open(t, notes(ROWS), { file }); await check(memory, code); await memory.close(); now.stop(); assert.equal(now.hits, 1); assert.deepEqual(memory.troubles, [['index', `code ${code}`]]); assert.ok(readFileSync(file).equals(bytes), `${code}：原来的文件不动`); assert.deepEqual(readdirSync(dir), ['memory.db']); }
	for (const code of [1, 4, 6, 7, 9, 11, 12, 15, 17, 19, 26, 11 + 256]) { const { file, old } = await marked(t), now = breaking(t, /^select place, stamp/, failed(code)), memory = open(t, notes(ROWS), { file }); await check(memory, code); await memory.close(); now.stop(); assert.deepEqual(memory.troubles, [['index', `code ${code}`]]); assert.equal(old(), false, `${code}：换了新的`); }
});

test('不是数据库的错，照实抛出去：索引不动，下次照常；做到一半的写入都撤掉', async (t) => {
	const { file, old } = await marked(t), memory = open(t, notes([...ROWS, note('新', '新的金额')]), { file }), now = breaking(t, /^insert into words/, new TypeError('程序写错了')); await assert.rejects(memory.search('金额'), TypeError); assert.equal(now.hits, 1); assert.deepEqual(memory.troubles, []);
	assert.equal((await found(memory, '金额', { most: 100 })).length, 21, '下次接着抄，不缺也不重'); await memory.close(); assert.equal(old(), true); const db = new DatabaseSync(file); assert.deepEqual([db.prepare('select count(*) n from records').get().n, db.prepare('select count(*) n from texts').get().n], [61, 122], '每份一个标题、一段内容'); db.close();
});

test('什么都坏了，内存里也不行：说的是原来的错，不是“数据库没有打开”', async (t) => {
	const { exec } = DatabaseSync.prototype, memory = open(t, notes(ROWS), { file: join(folder(t), 'memory.db') }); await memory.sync(); after(t, () => { DatabaseSync.prototype.exec = exec; });
	const now = breaking(t, /bm25/, failed(11, '第一个错')); DatabaseSync.prototype.exec = function (sql) { if (/journal_mode/.test(sql)) throw failed(11, '哪里都不行'); return exec.call(this, sql); }; await assert.rejects(memory.search('金额'), /^Error: 哪里都不行$/); assert.equal(now.hits, 1); assert.equal(memory.troubles[0][1], '第一个错'); await assert.rejects(memory.search('金额'), /closed/);
});

test('换新的，连旁边的两个文件一起换掉：里面有上一个文件没写完的内容', async (t) => {
	const { dir, file } = await made(t), { exec } = DatabaseSync.prototype, seen = []; { const db = new DatabaseSync(file); db.exec('pragma user_version=99'); db.close(); } after(t, () => { DatabaseSync.prototype.exec = exec; });
	for (const tail of ['-wal', '-shm']) writeFileSync(file + tail, '上一个文件的'); DatabaseSync.prototype.exec = function (sql) { if (/journal_mode/.test(sql)) seen.push(readdirSync(dir).length); return exec.call(this, sql); };
	const memory = open(t, notes(ROWS), { file }); assert.deepEqual(seen, [3, 1], '第二次打开的时候，只有它自己'); await check(memory);
});

test('坏了，又删不掉：放内存里，说一声；别的程序正开着，也一样能用', async (t) => {
	const { file } = await made(t), holder = new DatabaseSync(file); after(t, () => holder.close()); holder.exec('pragma user_version=99'); const memory = open(t, notes(ROWS), { file }); await check(memory, 'Windows 上开着的文件删不掉，别的系统上删得掉');
	if (process.platform === 'win32' || process.getuid() === 0) return; const other = await made(t), bad = Buffer.from(other.bytes); bad.fill(0xff, 16, 24); writeFileSync(other.file, bad); chmodSync(other.dir, 0o500); after(t, () => chmodSync(other.dir, 0o700));
	const stuck = open(t, notes(ROWS), { file: other.file }); await check(stuck, '文件夹不让改'); assert.match(stuck.troubles.map(([what, why]) => `${what} ${why}`).join('\n'), /^index [^\n]*\nindex EACCES/); await stuck.close(); assert.ok(readFileSync(other.file).equals(bad));
});

test('打开过的文件都关掉了：认不得的、坏了换掉的、放不了的、打不开的、正常关掉的', { skip: process.platform === 'win32' ? '没有 /dev/fd' : false }, async (t) => {
	const text = join(folder(t), 'a.txt'), handles = () => readdirSync('/dev/fd').length, { file } = await made(t), one = async (path) => { const memory = open(t, notes(ROWS), { file: path }); await memory.search('金额'); await memory.close(); return memory; }; writeFileSync(text, '别的文件'.repeat(50)); await one(file); const before = handles();
	for (let n = 0; n < 5; n += 1) {
		await one(text); for (const code of [11, 14]) { const now = breaking(t, /^select place, stamp/, failed(code)); assert.equal((await one(file)).troubles.length, 1); now.stop(); }
		const now = breaking(t, /user_version/, new TypeError('写错了')); assert.throws(() => open(t, notes(ROWS), { file }), TypeError); now.stop();
	}
	assert.equal(handles(), before);
});

test('别的程序正在写：找东西不用等它，要抄新的就等一小会儿，不算出错', async (t) => {
	const { file } = await made(t), memory = open(t, notes(ROWS), { file }); await check(memory); const holder = new DatabaseSync(file); after(t, () => holder.close()); holder.exec('begin immediate'); await check(memory); assert.deepEqual(memory.troubles, [], '没有要抄的，不用等它写完'); holder.exec('rollback');
	const busy = spawn(process.execPath, ['--no-warnings', '-e', "const { DatabaseSync } = require('node:sqlite'), db = new DatabaseSync(process.argv[1]); db.exec('begin immediate'); console.log('占着'); setTimeout(() => db.exec('commit'), 400);", file], { stdio: ['ignore', 'pipe', 'inherit'] }); await new Promise((resolve) => { busy.stdout.once('data', resolve); });
	const late = open(t, notes([...ROWS, note('新', '新的金额')]), { file }); assert.equal((await found(late, '金额', { most: 100 })).length, 21); assert.deepEqual(late.troubles, []); await late.close(); const db = new DatabaseSync(file); assert.equal(db.prepare('select count(*) n from records').get().n, 61); db.close();
});

test('同一个程序里又开一个、再关一个，都不碰别人的锁：别的程序进来一趟再走，正在用的索引还是完整的', async (t) => {
	const { dir, file } = await made(t), first = open(t, notes(ROWS), { file }); await check(first); const visit = () => new Promise((resolve) => { spawn(process.execPath, ['--no-warnings', '-e', "const { DatabaseSync } = require('node:sqlite'), db = new DatabaseSync(process.argv[1]); db.prepare('select count(*) n from records').get(); db.close();", file], { stdio: 'inherit' }).on('close', resolve); });
	const app = join(dir, 'app.db'), mine = new DatabaseSync(app); after(t, () => mine.close()); mine.exec("pragma journal_mode=wal; create table users(name text); insert into users values('张三')"); await open(t, notes(ROWS), { file: app }).close();        // 路径填错了，指到程序自己正在用的库上
	const second = open(t, notes(ROWS), { file }); await check(second); await visit(); assert.ok(existsSync(`${file}-wal`), '还有人在用，日志不能被别的程序当成没人要的删掉'); await second.close(); await visit(); assert.ok(existsSync(`${file}-wal`), '关掉一个，另一个还在用');
	await new Promise((resolve) => { spawn(process.execPath, ['--no-warnings', '-e', "const { DatabaseSync } = require('node:sqlite'), db = new DatabaseSync(process.argv[1]); db.exec(\"insert into users values('李四')\"); db.close();", app], { stdio: 'inherit' }).on('close', resolve); }); assert.ok(existsSync(`${app}-wal`), '别人的库也一样'); mine.exec("insert into users values('王五')"); assert.equal(mine.prepare('select count(*) n from users').get().n, 3);
	const db = new DatabaseSync(file); try { assert.equal(db.prepare('pragma integrity_check').get().integrity_check, 'ok'); assert.equal(db.prepare('select count(*) n from records').get().n, 60); } finally { db.close(); }
});
