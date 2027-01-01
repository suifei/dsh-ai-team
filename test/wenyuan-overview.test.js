import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWenyuanOverviewTool,
  formatWenyuanOverview,
  toolCard,
  wenyuanOverviewCard,
  wenyuanOverviewSnapshot,
} from '../lib/host/wenyuan-overview.js';
import { sessionTeamCommand } from '../lib/host/session-team-command.js';

const tasks = [
  { id: 't1', number: 1, title: '写验收', status: 'pending_acceptance', assignee: '青岚', blocked: false },
  { id: 't2', number: 2, title: '改代码', status: 'in_progress', assignee: '青岚', blocked: false },
  { id: 't3', number: 3, title: '补测试', status: 'pending', assignee: '', blocked: true },
  { id: 't4', number: 4, title: '已交', status: 'done', assignee: '青岚', blocked: false },
  { id: 't5', number: 5, title: '取消', status: 'cancelled', assignee: '' },
  { id: 't6', number: 6, title: '删除', status: 'deleted', assignee: '' },
  { id: 't7', number: 7, title: '墓碑', status: 'pending', tombstone: true },
];
const bootstrap = {
  project: { id: 'p1', name: '我的项目', goal: '把事交给团队', workspacePath: 'C:/private/workspace', runState: 'running', pmoAuto: true },
  tasks: [
    ...tasks,
    ...Array.from({ length: 8 }, (_, index) => ({ id: `extra${index}`, number: 20 + index, title: `额外的未完成任务 ${index}`, status: 'pending', assignee: '', blocked: false })),
  ],
  members: [
    { id: 'h', name: '你', kind: 'human', status: 'idle' },
    { id: 'a1', name: '墨渊', kind: 'agent', status: 'idle', working: false },
    { id: 'a2', name: '青岚', kind: 'agent', status: 'running', working: true },
    { id: 'a3', name: '退休', kind: 'agent', status: 'retired' },
  ],
  inbox: [{ state: 'unread' }, { state: 'resolved' }, { state: 'resolved' }],
};
const booted = { activeProjectId: 'p1', service: { bootstrap: () => bootstrap } };

test('overview snapshot projects the existing bootstrap counts without writes or a workspace path', () => {
  let reads = 0;
  const snapshot = wenyuanOverviewSnapshot({ activeProjectId: 'p1', service: { bootstrap: () => { reads++; return bootstrap; } } });
  assert.equal(reads, 1);
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.project.name, '我的项目');
  assert.equal(snapshot.project.goal, '把事交给团队');
  assert.equal(snapshot.project.workspacePath, undefined);
  assert.deepEqual(snapshot.counts, { pending: 9, in_progress: 1, pending_acceptance: 1, done: 1, cancelled: 1, total: 12 });
  assert.deepEqual(snapshot.team, { total: 2, working: 1 });
  assert.equal(snapshot.blocked, 1);
  assert.deepEqual(snapshot.inbox, { total: 3, unread: 1 });
  assert.deepEqual(snapshot.tasks.map((task) => task.title), ['改代码', '写验收', '补测试', '额外的未完成任务 0', '额外的未完成任务 1']);
  assert.equal(JSON.stringify(snapshot).includes('private'), false);
});

test('overview snapshot is safe before boot, when bootstrap throws, and with no project', () => {
  assert.deepEqual(wenyuanOverviewSnapshot(null), { ok: false, error: { code: 'E_NOT_READY', message: '文渊阁正在载入，请稍后再查看。' } });
  const broken = { activeProjectId: 'p1', service: { bootstrap: () => { throw new Error('not ready'); } } };
  assert.equal(wenyuanOverviewSnapshot(broken).ok, false);
  const empty = wenyuanOverviewSnapshot({ service: { bootstrap: () => ({ project: null }) } });
  assert.deepEqual({ ok: empty.ok, project: empty.project, tasks: empty.tasks, counts: empty.counts.total }, { ok: true, project: null, tasks: [], counts: 0 });
});

test('text overview is useful without a model and reports the same snapshot', () => {
  const text = formatWenyuanOverview(wenyuanOverviewSnapshot(booted));
  assert.match(text, /^文渊阁 · 我的项目/);
  assert.match(text, /目标：把事交给团队/);
  assert.match(text, /任务：共 12 项 · 待领取 9 · 进行中 1 · 待验收 1 · 已完成 1/);
  assert.match(text, /团队：2 人 · 1 人正在执行 · 受阻任务 1 项/);
  assert.match(text, /收件箱：3 条 · 未读 1 条/);
  assert.match(text, /当前任务：\n- #2 改代码（进行中 · 青岚）/);
  assert.match(text, /- #3 补测试（待领取 · 未指派 · 受阻）/);
  assert.match(text, /只读摘要/);
  assert.doesNotMatch(text, /private|t6|墓碑|取消/);
  assert.match(formatWenyuanOverview(wenyuanOverviewSnapshot(null)), /正在载入/);
  assert.match(formatWenyuanOverview({ ok: true, project: null }), /还没有项目/);
});

test('DSH Go read-only card is small, JSON-only, v1 and bounded', () => {
  const view = wenyuanOverviewCard(wenyuanOverviewSnapshot(booted));
  assert.equal(view.type, 'stack');
  assert.match(view.title, /文渊阁 · 我的项目 · 1 进行中 \/ 9 待领取/);
  const metrics = view.children.find((node) => node.type === 'row').children.filter((node) => node.type === 'metric');
  assert.deepEqual(metrics.map((node) => [node.label, node.value]), [['进行中', 1], ['待验收', 1], ['待领取', 9], ['已完成', 1]]);
  const rows = view.children.find((node) => node.type === 'list').items;
  assert.equal(rows.length, 5);
  assert.equal(rows[0].title, '#2 改代码');
  assert.equal(rows[0].subtitle, '进行中 · 青岚');
  assert.equal(rows[2].subtitle, '待领取 · 未指派 · 受阻');
  assert.ok(view.children.some((node) => node.type === 'text' && node.text.includes('仅显示前 5 项')));
  const text = JSON.stringify(view);
  assert.ok(Buffer.byteLength(text, 'utf8') < 8 * 1024);
  const countNodes = (node) => typeof node === 'object' && node !== null
    ? (typeof node.type === 'string' ? 1 : 0) + Object.values(node).reduce((sum, value) => sum + countNodes(value), 0)
    : 0;
  assert.ok(countNodes(view) <= 40, `node count ${countNodes(view)}`);
  assert.deepEqual(JSON.parse(text), view);
  assert.equal(wenyuanOverviewCard({ ok: false }), null);
  const noProject = wenyuanOverviewSnapshot({ service: { bootstrap: () => ({ project: null }) } });
  assert.equal(wenyuanOverviewCard(noProject).title, '文渊阁 · 尚无项目');
});

test('toolCard never fails a tool call and drops oversized views', () => {
  const normal = toolCard(() => ({ type: 'text', text: 'ok' }));
  assert.deepEqual(normal({}, null), { 'dsh-go/view': { type: 'text', text: 'ok' } });
  assert.deepEqual(toolCard(() => { throw new Error('bad view'); })({}, null), {});
  assert.deepEqual(toolCard(() => undefined)({}, null), {});
  assert.deepEqual(toolCard(() => ({ type: 'text', text: 'x'.repeat(9 * 1024) }))({}, null), {});
  // Undefined fields are dropped before parsing, matching the documented SDK boundary.
  assert.deepEqual(toolCard(() => ({ type: 'text', text: undefined }))({}, null), { 'dsh-go/view': { type: 'text' } });
});

test('wenyuan_overview is a model-callable rc5 tool with defensive presentationMeta and no mutations', async () => {
  const diagnostics = [];
  const definition = createWenyuanOverviewTool({ readBooted: () => booted, diag: { append: (row) => diagnostics.push(row) } });
  assert.equal(definition.name, 'wenyuan_overview');
  assert.deepEqual(definition.parameters, { type: 'object', properties: {}, additionalProperties: false });
  assert.equal(typeof definition.output.schema, 'object');
  assert.equal(typeof definition.output.render, 'function');
  assert.equal(typeof definition.output.presentationMeta, 'function');
  const value = await definition.execute({}, { agent: { id: 'human-root' }, signal: new AbortController().signal });
  assert.equal(value.ok, true);
  assert.equal(value.project.name, '我的项目');
  assert.match(definition.output.render({}, value)[0].text, /"team":\{"total":2,"working":1\}/);
  const meta = definition.output.presentationMeta({}, value);
  assert.equal(meta['dsh-go/view'].type, 'stack');
  assert.equal(meta['dsh-go/view'].children.find((node) => node.type === 'row').children.length, 4);
  assert.ok(diagnostics.some((row) => row.ev === 'overview.read' && row.ok === true));
  const notReady = createWenyuanOverviewTool({ readBooted: () => null });
  const none = await notReady.execute({}, {});
  assert.equal(none.ok, false);
  assert.deepEqual(notReady.output.presentationMeta({}, none), {});
  const broken = createWenyuanOverviewTool({ readBooted: () => { throw new Error('boom'); } });
  assert.equal((await broken.execute({}, {})).ok, false);
  assert.deepEqual(broken.output.presentationMeta({}, none), {});
  const aborted = await definition.execute({}, { signal: AbortSignal.abort() });
  assert.equal(aborted.ok, false);
});

test('/ai-team 概览 is a read-only command action that needs no workspace or model', async () => {
  const events = [];
  const command = sessionTeamCommand({
    overview: () => formatWenyuanOverview(wenyuanOverviewSnapshot(booted)),
    diag: { append: (event) => events.push(event) },
  });
  assert.equal(command.name, 'ai-team');
  assert.match(command.input.hint, /概览/);
  const response = await command.handler({ agent: { session: { id: 'plain-root', header: {} } }, rawInput: '概览', signal: new AbortController().signal });
  assert.equal(response.kind, 'success');
  assert.match(response.text, /^文渊阁 · 我的项目/);
  assert.match(response.text, /只读摘要/);
  assert.deepEqual(events, [], 'the read-only command must not dispatch ledger work');
  const englishAlias = await command.handler({ rawInput: 'overview', signal: new AbortController().signal });
  assert.equal(englishAlias.kind, 'success');
  assert.match(englishAlias.text, /^文渊阁 · 我的项目/);
  const help = await command.handler({ rawInput: '', signal: new AbortController().signal });
  assert.match(help.text, /\/ai-team 概览（或 overview） 只读查看/);
  const without = sessionTeamCommand({ diag: { append: () => {} } });
  assert.equal((await without.handler({ rawInput: '概览' })).kind, 'error');
});

test('本机概览：未发布的编号、实际卡住的任务和调度方式与看板一致', () => {
  const local = { ...bootstrap, core: {}, tasks: [{ ...tasks[1], work: { state: 'blocked' } }, { ...tasks[2], number: 'T4', work: { state: 'planned' } }] };
  const snapshot = wenyuanOverviewSnapshot({ service: { bootstrap: () => local } });
  assert.equal(snapshot.blocked, 2); for (const text of [formatWenyuanOverview(snapshot), JSON.stringify(wenyuanOverviewCard(snapshot))]) {
    assert.match(text, /#T4/); assert.match(text, /计划中/); assert.match(text, /卡住/); assert.doesNotMatch(text, /自动调度/);
  }
});
