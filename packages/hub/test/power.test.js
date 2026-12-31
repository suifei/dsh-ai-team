/**
 * 随时断电。每写完一次库，就把那一刻的文件抄一份，当成断电后留下的：说过写好了的都在，写到一半的一点都没有，接着做还能做完。
 * CUT_EVERY=1 每一刻都接着做到底；平时每隔几刻做一次。最后再真的杀几次程序。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, readFileSync, statSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Hub } from '../index.js';
import { elsewhere, everything, folder, opened } from './kit.js';
import { next, play, wrong } from './story.js';

const EVERY = Number(process.env.CUT_EVERY ?? 6), KILLS = Number(process.env.KILLS ?? 12);

test('一次做到底：什么都碰到过一次，该有的都有', (t) => { const hub = opened(t, join(folder(t), 'hub.db')); play(hub); assert.deepEqual(wrong(hub), []); });

test('断在任何一次写库之后：写好的都在；断在写到一半：那一次当没发生过。收拾好以后接着做，还是做得完，不重不漏', (t) => {
	const at = folder(t), file = join(at, 'hub.db'), size = () => existsSync(`${file}-wal`) ? statSync(`${file}-wal`).size : 0; let n = 0, last = null, torn = 0, tried = 0;
	/** 那一刻的文件。cut：预写日志只写到第几个字节。 */
	const copy = (cut) => { const to = join(at, `at-${n}${cut === undefined ? '' : `-${cut}`}.db`); copyFileSync(file, to); if (size() > 0) copyFileSync(`${file}-wal`, `${to}-wal`); if (cut !== undefined) truncateSync(`${to}-wal`, cut); return to; };
	const after = () => {
		if (!hub) return; n += 1; const now = everything(hub), wal = size(), then = new Hub(copy()); assert.equal(everything(then), now, `第 ${n} 次写完：说写好了的，要都在`);
		if (last && wal > last.wal) { torn += 1; const cut = last.wal + 1 + ((n * 7919) % (wal - last.wal - 1)), half = new Hub(copy(cut)); assert.equal(everything(half), last.now, `第 ${n} 次写到一半（${cut}，${last.wal} 到 ${wal}）：要和没写一样`); half.close(); }
		then.recover(); assert.equal(then.runs.busy, 0); assert.equal(then.list('events', { state: 'taken' }).length + then.list('chat', { state: 'taken' }).length + then.list('issues', { status: 'in_review' }).filter((row) => row.reviewer).length, 0, '做到一半的都放回去了');
		if (n % EVERY === 0) { tried += 1; play(then); assert.deepEqual(wrong(then), [], `第 ${n} 次写完以后断电，再接着做`); } then.close(); last = { now, wal };
	};
	let hub = null; hub = opened(t, file, { changed: after }); play(hub); assert.deepEqual(wrong(hub), []); assert.ok(n > 80 && torn > 60 && tried >= Math.floor(n / EVERY), `写了 ${n} 次，其中 ${torn} 次试过写到一半，${tried} 次接着做到底`); t.diagnostic(`写了 ${n} 次，${torn} 次试过写到一半，${tried} 次接着做到底`);
});

test('真的把程序杀掉，一次又一次：锁不会留下，接着打开接着做，最后照样做完', async (t) => {
	const file = join(folder(t), 'hub.db'), story = new URL('story.js', import.meta.url).href; let kills = 0, done = false;
	for (let turn = 0; turn < KILLS * 3 && !done; turn += 1) {
		const most = kills < KILLS ? 2 + (turn * 5) % 11 : Infinity, row = await elsewhere(`const { play } = await import(args[1]); const hub = new Hub(args[0], { exclusive: true, changed: () => writeSync(1, '.') }); hub.recover(); play(hub); hub.close(); writeSync(1, 'DONE');`, [file, story], { started: (child, { out }) => { if (out.length >= most) child.kill('SIGKILL'); } });
		if (row.out.endsWith('DONE')) done = true; else { assert.equal(row.err, '', `第 ${turn + 1} 次打开`); kills += 1; }
	}
	assert.ok(done, '一直没做完'); assert.ok(kills >= 5, `只杀了 ${kills} 次`); const hub = opened(t, file); assert.deepEqual(wrong(hub), []); const db = new DatabaseSync(file); assert.equal(db.prepare('pragma integrity_check').get().integrity_check, 'ok'); db.close(); t.diagnostic(`杀了 ${kills} 次`);
});

test('磁盘坏了、满了：报出来的是真正的原因，前面写好的都还在，之后照样能用', (t) => {
	const file = join(folder(t), 'hub.db'), hub = opened(t, file); hub.chat.hear('先说一句'); const before = everything(hub), { exec } = DatabaseSync.prototype;
	const mock = t.mock.method(DatabaseSync.prototype, 'exec', function run(sql) { if (sql === 'commit') { exec.call(this, 'rollback'); throw new Error('database or disk is full'); } return exec.call(this, sql); });
	assert.throws(() => hub.chat.hear('再说一句'), /^Error: database or disk is full$/); mock.mock.restore(); assert.equal(everything(hub), before); hub.chat.hear('又说一句'); assert.deepEqual(hub.list('chat').map((row) => row.text), ['先说一句', '又说一句']);
});

test('每次写完都等到真的落在盘上才算数：断电丢不了刚说写好的', (t) => {
	const said = [], { exec } = DatabaseSync.prototype; t.mock.method(DatabaseSync.prototype, 'exec', function run(sql) { said.push(sql); return exec.call(this, sql); }); const hub = opened(t, join(folder(t), 'hub.db')); hub.set('a', 1);
	for (const want of ['journal_mode=wal', 'synchronous=full', 'fullfsync=1', 'checkpoint_fullfsync=1']) assert.ok(said.findIndex((sql) => sql.includes(want)) !== -1 && said.findIndex((sql) => sql.includes(want)) < said.findIndex((sql) => sql.startsWith('begin')), want); assert.equal(readFileSync(new URL('../lib/store.js', import.meta.url), 'utf8').includes('synchronous=off'), false); writeFileSync(join(folder(t), 'x'), '');
});
