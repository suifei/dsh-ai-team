import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dshGoPanelView, dshGoSnapshot, registerDshGoUi } from '../lib/host/dsh-go-native.js';

const tasks = [
  { id: 't1', number: 1, title: '写验收', status: 'pending_acceptance', assignee: '青岚', assigneeId: 'a2', owner: '墨渊', ownerId: 'a1', revision: 3, blocked: false },
  { id: 't2', number: 2, title: '改代码', status: 'in_progress', assignee: '青岚', assigneeId: 'a2', owner: '墨渊', ownerId: 'a1', revision: 2, blocked: false, resultDefinition: '交付可运行的代码和验证证据。' },
  { id: 't3', number: 3, title: '补测试', status: 'pending', assignee: '青岚', assigneeId: 'a2', owner: '墨渊', ownerId: 'a1', revision: 1, blocked: true, blockedBy: ['t2'] },
  { id: 't4', number: 4, title: '已交', status: 'done', assignee: '青岚', assigneeId: 'a2', owner: '墨渊', ownerId: 'a1', revision: 4, blocked: false, completedAt: 200 },
  { id: 't5', number: 5, title: '取消', status: 'cancelled', assignee: '' },
  { id: 't6', number: 6, title: '删除', status: 'deleted', assignee: '' },
  { id: 't7', number: 7, title: '墓碑', status: 'pending', tombstone: true },
];
const bootstrap = {
  project: { id: 'p1', name: '我的项目', goal: '把事交给团队', workspacePath: '', runState: 'running', pmoAuto: true },
  projects: [{ id: 'p1', name: '我的项目', active: true, goal: '把事交给团队', runState: 'running' }],
  tasks,
  members: [
    { id: 'h', name: '你', kind: 'human', status: 'idle' },
    { id: 'a1', name: '墨渊', role: '主理人', kind: 'agent', status: 'idle', working: false, sessionId: 'sess-a1', preset: 'standard', configVersion: 2, config: { preset: 'standard', provider: 'qwen', model: 'qwen-test', reasoningEffort: 'high', maxTokens: null, contextWindow: null, compactionThreshold: 0.8 }, personality: '先定义可验收的结果。', skills: ['ai-team-core'], notes: ['n1', 'n2'] },
    { id: 'a2', name: '青岚', role: '执行', kind: 'agent', status: 'running', working: true, sessionId: 'sess-a2', preset: 'standard', configVersion: 1, config: { preset: 'standard', model: 'qwen-test', reasoningEffort: 'high', maxTokens: 2048, compactionThreshold: 0.8 }, personality: '认领 Task 后直接推进。', skills: [], notes: [] },
    { id: 'a3', name: '退休', kind: 'agent', status: 'retired' },
  ],
  inbox: [{ state: 'read' }, { state: 'resolved' }, { state: 'resolved' }],
  stream: [
    { seq: 1, kind: 'milestone', author: { name: '墨渊' }, body: '旧动态' },
    { seq: 2, kind: 'human_message', author: { name: '你' }, body: '请继续推进' },
    { seq: 3, kind: 'milestone', author: { name: '青岚' }, body: '本轮实现已经提交，等待验收。' },
  ],
};
const booted = { activeProjectId: 'p1', runtime: { id: 'p1' }, defaultWorkspace: 'C:/Users/SuiFei', service: { bootstrap: () => bootstrap } };
const V2_CAPS = { locale: 'zh-CN', features: ['prompt'], components: ['tabs', 'collapsible', 'grid', 'accordion', 'badge'] };

test('dshGoSnapshot counts from the same bootstrap model and keeps only the compact task view', () => {
  const snapshot = dshGoSnapshot(booted);
  assert.equal(snapshot.ready, true);
  assert.equal(snapshot.project.name, '我的项目');
  assert.equal(snapshot.members, 2);
  assert.equal(snapshot.working, 1);
  assert.equal(snapshot.blocked, 1);
  assert.equal(snapshot.inboxTotal, 3);
  assert.equal(snapshot.inboxUnread, 0);
  assert.equal(snapshot.defaultWorkspace, 'C:/Users/SuiFei');
  assert.deepEqual(snapshot.counts, { pending: 1, in_progress: 1, pending_acceptance: 1, done: 1, cancelled: 1, total: 4 });
  assert.deepEqual(snapshot.tasks.map((task) => task.title), ['改代码', '写验收', '补测试']);
  assert.deepEqual(snapshot.recentDone.map((task) => task.title), ['已交']);
  assert.equal(snapshot.tasks[0].resultDefinition, '交付可运行的代码和验证证据。');
  assert.equal(snapshot.agents[1].name, '青岚');
  assert.equal(snapshot.agents[1].working, true);
  assert.equal(snapshot.recentActivity.at(-1).author, '青岚');
});

test('dshGoSnapshot is safe before boot and when bootstrap throws', () => {
  assert.equal(dshGoSnapshot(null).ready, false);
  const broken = { activeProjectId: 'p1', service: { bootstrap: () => { throw new Error('not ready'); } } };
  assert.equal(dshGoSnapshot(broken).ready, false);
});

test('the panel is small declarative v1 JSON and renders project/task metrics', () => {
  const snapshot = dshGoSnapshot(booted);
  const view = dshGoPanelView(snapshot, 'zh-CN');
  assert.equal(view.type, 'stack');
  assert.ok(view.children.some((node) => node.type === 'text' && node.text === '我的项目'));
  const metrics = view.children.find((node) => node.type === 'row').children.filter((node) => node.type === 'metric');
  assert.deepEqual(metrics.map((node) => node.label), ['待领取', '进行中', '待验收']);
  assert.ok(view.children.some((node) => node.type === 'callout' && node.tone === 'warn'));
  const progress = view.children.find((node) => node.type === 'progress');
  assert.deepEqual({ label: progress.label, value: progress.value, max: progress.max, caption: progress.caption }, { label: '已验收', value: 1, max: 4, caption: '25%' });
  assert.ok(view.children.some((node) => node.type === 'list' && node.items.some((item) => item.title === '#2 改代码' && item.action?.id === 'open-task')));
  assert.ok(view.children.some((node) => node.type === 'list' && node.items.some((item) => item.title === '#4 已交')));
  assert.ok(view.children.some((node) => node.type === 'list' && node.items.some((item) => item.title === '青岚' && item.subtitle === '执行 · 正在执行')));
  assert.ok(view.children.some((node) => node.type === 'text' && node.text.includes('收件箱: 3 · 未读: 0')));
  assert.ok(view.children.some((node) => node.type === 'text' && node.text.includes('本轮实现已经提交')));
  assert.ok(view.children.some((node) => node.type === 'actions' && node.items.some((item) => item.action === 'toggle-run' && item.label === '暂停派发')));
  assert.ok(!view.children.some((node) => node.type === 'list' && node.items.some((item) => item.title.includes('取消'))));
  assert.ok(Buffer.byteLength(JSON.stringify(view)) < 32768);
});

test('English locale is supported and cancelled tasks stay out of the list', () => {
  const view = dshGoPanelView(dshGoSnapshot(booted), 'en-US');
  const metrics = view.children.find((node) => node.type === 'row').children.filter((node) => node.type === 'metric');
  assert.deepEqual(metrics.map((node) => node.label), ['Pending', 'In progress', 'Awaiting review']);
  assert.ok(!JSON.stringify(view).includes('取消'));
});

test('an active task row opens its native detail view and can return home', () => {
  const snapshot = dshGoSnapshot(booted);
  const detail = dshGoPanelView(snapshot, 'zh-CN', { features: ['prompt'] }, { taskId: 't2' });
  assert.ok(detail.children[0].text.startsWith('#2 改代码'));
  const values = detail.children.find((node) => node.type === 'keyValue').items;
  assert.deepEqual(values.find(([label]) => label === '状态'), ['状态', '进行中']);
  assert.ok(detail.children.some((node) => node.type === 'text' && node.text.includes('交付可运行的代码')));
  assert.ok(detail.children.some((node) => node.type === 'actions' && node.items.some((item) => item.action === 'show-home')));

  const blocked = dshGoPanelView(snapshot, 'zh-CN', { features: ['prompt'] }, { taskId: 't3' });
  assert.ok(blocked.children.some((node) => node.type === 'callout' && node.tone === 'warn'));
  assert.ok(blocked.children.some((node) => node.type === 'callout' && node.text.includes('受阻')));
});

test('prompt-capable DSH Go makes the workspace warning itself tappable', () => {
  const empty = dshGoPanelView(dshGoSnapshot(booted), 'zh-CN', { features: ['prompt'] });
  const row = empty.children.find((node) => node.type === 'list')?.items[0];
  assert.equal(row.title, '尚未设置工作区');
  assert.equal(row.subtitle, '点此填写主机上已存在的工作目录');
  assert.equal(row.tone, 'warn');
  assert.equal(row.trailing, '设置工作区');
  assert.deepEqual(row.action, { id: 'set-workspace' });

  const withWorkspace = { ...dshGoSnapshot(booted), project: { ...bootstrap.project, workspacePath: 'E:/works/dsh-ai-team' } };
  const row2 = dshGoPanelView(withWorkspace, 'zh-CN', { features: ['prompt'] }).children.find((node) => node.type === 'list').items[0];
  assert.equal(row2.title, '工作区');
  assert.equal(row2.subtitle, 'E:/works/dsh-ai-team');
  assert.equal(row2.trailing, '更改');
  assert.deepEqual(row2.action, { id: 'set-workspace' });
});

test('v2 dashboard has tabs, a collapsed task list, a board, task center and member cards', () => {
  const view = dshGoPanelView(dshGoSnapshot(booted), 'zh-CN', V2_CAPS);
  assert.equal(view.v, 2);
  assert.equal(view.type, 'stack');
  assert.equal(view.children[0].text, '我的项目');
  const tabs = view.children.find((node) => node.type === 'tabs');
  assert.deepEqual(tabs.items.map((item) => item.label), ['概览', '看板', '任务 3', '团队 2']);
  const [overview, board, center, team] = tabs.items.map((item) => item.children);
  const collapse = overview.find((node) => node.type === 'collapsible');
  assert.equal(collapse.label, '当前任务 · 3');
  assert.equal(collapse.expanded, false);
  assert.deepEqual(collapse.children[0].items.map((item) => item.title), ['#2 改代码', '#1 写验收', '#3 补测试']);
  assert.ok(overview.some((node) => node.type === 'actions' && node.items.some((item) => item.action === 'toggle-pmo' && item.label === '关闭自动调度')));
  const boardGrid = board.find((node) => node.type === 'grid');
  assert.equal(boardGrid.columns, 1);
  assert.equal(boardGrid.children.length, 4);
  assert.ok(boardGrid.children.some((card) => card.children[0].text === '待领取 · 1'));
  const centerAccordion = center.find((node) => node.type === 'accordion');
  assert.equal(centerAccordion.items.length, 4);
  assert.ok(centerAccordion.items[0].children[0].items.some((item) => item.title === '#2 改代码'));
  const members = team.find((node) => node.type === 'accordion');
  assert.equal(members.items.length, 2);
  assert.match(members.items[0].label, /^墨渊 · 主理人/);
  assert.ok(members.items[0].children.some((node) => node.type === 'actions' && node.items.some((item) => item.action?.id === 'chat-member' && item.action.args.memberId === 'a1')));
  assert.ok(members.items[0].children.some((node) => node.type === 'keyValue' && node.items.some(([label, value]) => label === '模型' && value === 'qwen-test')));
  assert.ok(Buffer.byteLength(JSON.stringify(view)) < 32768);
});

test('v2 keeps all nine members visible by chunking accordion groups to the App limit', () => {
  const agent = bootstrap.members.find((member) => member.kind === 'agent');
  const many = {
    ...bootstrap,
    members: Array.from({ length: 9 }, (_, index) => ({
      ...agent, id: `m${index + 1}`, name: `成员${index + 1}`, sessionId: `s${index + 1}`,
    })),
  };
  const readMany = { ...booted, service: { bootstrap: () => many } };
  const view = dshGoPanelView(dshGoSnapshot(readMany), 'zh-CN', V2_CAPS);
  const tabs = view.children.find((node) => node.type === 'tabs');
  const team = tabs.items[3].children;
  const accordions = team.filter((node) => node.type === 'accordion');
  assert.equal(accordions.length, 2);
  assert.deepEqual(accordions.map((node) => node.items.length), [8, 1]);
  assert.equal(accordions.flatMap((node) => node.items).length, 9);
  assert.ok(accordions.every((node) => node.items.length <= 8));
});

test('package declares only the small optional native surface, with no top-level dshGo dependency', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.dshGo.v, 1);
  assert.equal(pkg.dshGo.minApp, '2.3.0');
  assert.equal(pkg.dshGo.icon, 'team');
  assert.deepEqual(pkg.dshGo.contributes['drawer.shortcuts'], [{
    id: 'ai-team-home',
    label: { zh: '文渊阁', en: 'Wenyuan' },
    icon: 'team',
    panel: 'home',
  }]);
  assert.deepEqual(pkg.dshGo.contributes.panels[0].placement, ['features']);
  assert.deepEqual(pkg.dshGo.contributes['composer.actions'], [{
    id: 'open-home',
    label: { zh: '文渊阁', en: 'Wenyuan' },
    icon: 'team',
    effect: { type: 'open', page: 'panel:home' },
  }]);
  assert.deepEqual(pkg.dshGo.contributes['chat.header.actions'], [{
    id: 'ai-team-header',
    label: { zh: '文渊阁', en: 'Wenyuan' },
    icon: 'team',
    panel: 'home',
  }]);
  assert.ok(!JSON.stringify(pkg.dsh).includes('dshGo'));
  assert.ok(!JSON.stringify(pkg.dependencies ?? {}).includes('dsh-go'));
});

test('registerDshGoUi waits for an optional bridge, registers the panel, and disposes it', async () => {
  let disposed = false;
  let panel;
  let effectLabel;
  let workspacePath = '';
  const updated = [];
  const readBooted = () => ({
    ...booted,
    service: { bootstrap: () => ({ ...bootstrap, project: { ...bootstrap.project, workspacePath } }) },
  });
  const scoped = {
    effect(fn, label) { effectLabel = label; return fn(); },
    dshGo: { panel(id, definition) { panel = { id, definition }; return () => { disposed = true; }; } },
  };
  const ctx = {
    inject(deps, callback) {
      assert.deepEqual(deps, ['dshGo']);
      callback(scoped);
      return { dispose: () => { disposed = true; } };
    },
  };
  const scope = registerDshGoUi(ctx, {
    readBooted,
    updateWorkspace: async (projectId, nextWorkspace) => {
      updated.push([projectId, nextWorkspace]);
      workspacePath = nextWorkspace;
      return nextWorkspace;
    },
  });
  assert.equal(panel.id, 'home');
  assert.equal(effectLabel, 'ai-team: dsh-go native panel');
  const caps = { locale: 'zh-CN', features: ['prompt'] };
  assert.equal(panel.definition.view({}, caps).children[0].text, '我的项目');
  const action = panel.definition.actions['set-workspace'];
  const prompt = await action({}, { locale: 'zh-CN' });
  assert.equal(prompt.type, 'prompt');
  assert.equal(prompt.action, 'set-workspace');
  assert.equal(prompt.fields[0].name, 'workspacePath');
  assert.equal(prompt.fields[0].default, 'C:/Users/SuiFei');
  assert.equal(prompt.fields[0].required, true);
  assert.equal(await action({}, { locale: 'zh-CN', value: { submitted: false } }), undefined);
  const effects = await action({}, { locale: 'zh-CN', value: { submitted: true, values: { workspacePath: ' E:/works/dsh-ai-team ' } } });
  assert.deepEqual(updated, [['p1', 'E:/works/dsh-ai-team']]);
  assert.deepEqual(effects, [{ type: 'refresh' }, { type: 'toast', text: '工作区已设置' }]);
  assert.equal(panel.definition.view({}, caps).children.find((node) => node.type === 'list').items[0].subtitle, 'E:/works/dsh-ai-team');
  assert.equal((await action({}, { locale: 'zh-CN' })).fields[0].default, 'E:/works/dsh-ai-team');

  scope.dispose();
  assert.equal(disposed, true);

  // No bridge service: the callback is never entered and nothing throws.
  const noBridge = { inject: (_deps, _callback) => ({ dispose() {} }) };
  assert.doesNotThrow(() => registerDshGoUi(noBridge, { readBooted: () => null }));
});

test('set-workspace turns host validation failure into a bounded toast', async () => {
  let definition;
  const scoped = {
    effect(fn) { return fn(); },
    dshGo: { panel(_id, next) { definition = next; return () => {}; } },
  };
  const ctx = { inject(_deps, callback) { callback(scoped); return { dispose() {} }; } };
  registerDshGoUi(ctx, { readBooted: () => booted, updateWorkspace: async () => { throw new Error('工作目录不存在或不可读，请选择已存在的目录。'); } });
  const result = await definition.actions['set-workspace']({}, { locale: 'zh-CN', value: { submitted: true, values: { workspacePath: 'Z:/nope' } } });
  assert.equal(result.refresh, undefined);
  assert.ok(result.toast.startsWith('设置失败: '));
  assert.ok([...result.toast].length <= 40);
});

test('task drilldown, refresh and pause/resume use registered panel actions', async () => {
  let panel;
  let runState = 'running';
  const stateUpdates = [];
  const scoped = {
    effect(fn) { return fn(); },
    dshGo: { panel(_id, next) { panel = next; return () => {}; } },
  };
  const ctx = { inject(_deps, callback) { callback(scoped); return { dispose() {} }; } };
  const readBooted = () => ({
    ...booted,
    service: { bootstrap: () => ({ ...bootstrap, project: { ...bootstrap.project, runState } }) },
  });
  registerDshGoUi(ctx, {
    readBooted,
    updateWorkspace: async () => {},
    updateRunState: async (projectId, next) => { stateUpdates.push([projectId, next]); runState = next; return next; },
  });
  const caps = { locale: 'zh-CN', features: ['prompt'] };
  assert.deepEqual(panel.actions['open-task']({}, { value: { taskId: 't2' } }), { refresh: true });
  assert.ok(panel.view({}, caps).children[0].text.startsWith('#2 改代码'));
  assert.deepEqual(panel.actions['show-home']({}, {}), { refresh: true });
  assert.equal(panel.view({}, caps).children[0].text, '我的项目');
  assert.deepEqual(panel.actions.refresh(), { refresh: true });
  assert.deepEqual(await panel.actions['toggle-run']({}, { locale: 'zh-CN' }), [{ type: 'refresh' }, { type: 'toast', text: '已暂停派发' }]);
  assert.deepEqual(stateUpdates, [['p1', 'stopped']]);
  const toggle = panel.view({}, caps).children.find((node) => node.type === 'actions').items.find((item) => item.action === 'toggle-run');
  assert.equal(toggle.label, '继续派发');
  assert.equal(toggle.icon, 'play');
});

test('member card opens the existing session, validates the prompt, and edits through host callbacks', async () => {
  let panel;
  const configCalls = [];
  const pmoCalls = [];
  const scoped = {
    effect(fn) { return fn(); },
    dshGo: { panel(_id, next) { panel = next; return () => {}; } },
  };
  const ctx = { inject(_deps, callback) { callback(scoped); return { dispose() {} }; } };
  registerDshGoUi(ctx, {
    readBooted: () => booted,
    updatePmo: async (projectId, value) => { pmoCalls.push([projectId, value]); return value; },
    updateMemberConfig: async (projectId, memberId, patch, expectedConfigVersion) => {
      configCalls.push([projectId, memberId, patch, expectedConfigVersion]);
      return { changed: true, configVersion: 3 };
    },
  });
  assert.deepEqual(await panel.actions['chat-member']({}, { locale: 'zh-CN', value: { memberId: 'a1' } }),
    { type: 'open', page: 'session', params: { sessionId: 'sess-a1' } });
  assert.deepEqual(await panel.actions['chat-member']({}, { locale: 'zh-CN', value: { memberId: 'missing' } }), { toast: '成员不存在或已退出' });

  for (const locale of ['zh-CN', 'en-US']) {
    const prompt = await panel.actions['edit-member']({}, { locale, value: { memberId: 'a1' } });
    assert.equal(prompt.type, 'prompt');
    assert.equal(prompt.action, 'edit-member');
    assert.deepEqual(prompt.fields.map((field) => field.name), ['memberPreset', 'maxTokens', 'compactionThreshold']);
    assert.equal(prompt.fields[0].default, 'standard');
    assert.equal(prompt.fields[1].default, undefined);
    assert.equal(prompt.fields[2].default, 0.8);
    assert.ok([...prompt.title].length <= 24);
    assert.ok([...prompt.description].length <= 80);
    assert.ok([...prompt.submitLabel].length <= 12);
    assert.ok(prompt.fields.every((field) => [...field.label].length <= 24));
    assert.ok(prompt.fields[0].options.every((option) => [...option.label].length <= 24));
  }
  assert.deepEqual(await panel.actions['edit-member']({}, { locale: 'zh-CN', value: { submitted: false } }), undefined);
  const prompt = await panel.actions['edit-member']({}, { locale: 'zh-CN', value: { memberId: 'a1' } });
  assert.ok(prompt.title.includes('墨渊'));
  const effects = await panel.actions['edit-member']({}, { locale: 'zh-CN', value: { submitted: true, values: { memberPreset: 'ptc', maxTokens: 4096, compactionThreshold: 0.85 } } });
  assert.deepEqual(configCalls, [['p1', 'a1', { preset: 'ptc', maxTokens: 4096, compactionThreshold: 0.85 }, 2]]);
  assert.deepEqual(effects, [{ type: 'refresh' }, { type: 'toast', text: '成员参数已保存' }]);

  await panel.actions['edit-member']({}, { locale: 'zh-CN', value: { memberId: 'a1' } });
  const bad = await panel.actions['edit-member']({}, { locale: 'zh-CN', value: { submitted: true, values: { memberPreset: 'ptc', maxTokens: -1, compactionThreshold: 0.85 } } });
  assert.equal(bad.toast, '保存成员参数失败');
  assert.equal(configCalls.length, 1);
  assert.deepEqual(await panel.actions['toggle-pmo']({}, { locale: 'zh-CN' }), [{ type: 'refresh' }, { type: 'toast', text: '已关闭自动调度' }]);
  assert.deepEqual(pmoCalls, [['p1', false]]);
});

test('workspace prompt labels fit the bridge limits in both languages', async () => {
  let panel;
  const scoped = { effect(fn) { return fn(); }, dshGo: { panel(_id, next) { panel = next; return () => {}; } } };
  registerDshGoUi({ inject(_deps, callback) { callback(scoped); return { dispose() {} }; } }, { readBooted: () => booted });
  for (const locale of ['zh-CN', 'en-US']) {
    const prompt = await panel.actions['set-workspace']({}, { locale });
    assert.ok([...prompt.title].length <= 24);
    assert.ok([...prompt.description].length <= 80);
    assert.ok([...prompt.submitLabel].length <= 12);
    assert.ok(prompt.fields.every((field) => [...field.label].length <= 24));
  }
});

test('task detail offers revision-checked assignment and owner transfer using real member choices', async () => {
  let panel;
  let currentRevision = 1;
  const assignCalls = [];
  const ownerCalls = [];
  const scoped = { effect(fn) { return fn(); }, dshGo: { panel(_id, next) { panel = next; return () => {}; } } };
  const readBooted = () => ({ ...booted, service: { bootstrap: () => ({ ...bootstrap, tasks: bootstrap.tasks.map((task) => task.id === 't3' ? { ...task, revision: currentRevision } : task) }) } });
  registerDshGoUi({ inject(_deps, callback) { callback(scoped); return { dispose() {} }; } }, {
    readBooted,
    updateTaskAssignee: async (...args) => { assignCalls.push(args); return { assigneeId: args[2], revision: args[3] + 1 }; },
    transferTaskOwner: async (...args) => { ownerCalls.push(args); return { ownerId: args[2], revision: args[3] + 1 }; },
  });
  const caps = { locale: 'zh-CN', features: ['prompt'] };
  assert.deepEqual(panel.actions['open-task']({}, { value: { taskId: 't3' } }), { refresh: true });
  const detail = panel.view({}, caps);
  assert.ok(detail.children.some((node) => node.type === 'text' && node.text.startsWith('前置任务:') && node.text.includes('#2 改代码') && node.text.includes('进行中')));
  const detailActions = detail.children.find((node) => node.type === 'actions').items;
  assert.ok(detailActions.some((item) => item.action?.id === 'assign-task'));
  assert.ok(detailActions.some((item) => item.action?.id === 'transfer-owner'));

  for (const locale of ['zh-CN', 'en-US']) {
    const assignPrompt = await panel.actions['assign-task']({}, { locale, value: { taskId: 't3' } });
    assert.equal(assignPrompt.type, 'prompt');
    assert.equal(assignPrompt.action, 'assign-task');
    assert.deepEqual(assignPrompt.fields[0].options.map((option) => option.value), ['a1', 'a2']);
    assert.equal(assignPrompt.fields[0].default, 'a2');
    assert.equal(assignPrompt.fields[0].placeholder, undefined);
    assert.ok([...assignPrompt.title].length <= 24 && [...assignPrompt.description].length <= 80 && [...assignPrompt.fields[0].label].length <= 24);
    const ownerPrompt = await panel.actions['transfer-owner']({}, { locale, value: { taskId: 't3' } });
    assert.equal(ownerPrompt.type, 'prompt');
    assert.equal(ownerPrompt.fields[0].name, 'ownerId');
    assert.equal(ownerPrompt.fields[0].default, 'a1');
    assert.equal(ownerPrompt.fields[0].placeholder, undefined);
    assert.ok([...ownerPrompt.title].length <= 24 && [...ownerPrompt.description].length <= 80 && [...ownerPrompt.fields[0].label].length <= 24);
  }

  const effects = await panel.actions['assign-task']({}, { locale: 'zh-CN', value: { submitted: true, values: { assigneeId: 'a1' } } });
  assert.deepEqual(assignCalls, [['p1', 't3', 'a1', 1]]);
  assert.deepEqual(effects, [{ type: 'refresh' }, { type: 'toast', text: '执行人已改派给 墨渊' }]);
  await panel.actions['assign-task']({}, { locale: 'zh-CN', value: { taskId: 't3' } });
  assert.deepEqual(await panel.actions['assign-task']({}, { locale: 'zh-CN', value: { submitted: true, values: { assigneeId: 'a2' } } }), { toast: '执行人没有变化' });
  assert.equal(assignCalls.length, 1);

  await panel.actions['transfer-owner']({}, { locale: 'zh-CN', value: { taskId: 't3' } });
  const ownerEffects = await panel.actions['transfer-owner']({}, { locale: 'zh-CN', value: { submitted: true, values: { ownerId: 'a2' } } });
  assert.deepEqual(ownerCalls, [['p1', 't3', 'a2', 1]]);
  assert.deepEqual(ownerEffects, [{ type: 'refresh' }, { type: 'toast', text: '负责人已转移给 青岚' }]);

  await panel.actions['assign-task']({}, { locale: 'zh-CN', value: { taskId: 't3' } });
  currentRevision = 2;
  assert.deepEqual(await panel.actions['assign-task']({}, { locale: 'zh-CN', value: { submitted: true, values: { assigneeId: 'a1' } } }), { toast: '任务已更新，请重新打开详情' });
  assert.equal(assignCalls.length, 1);
});
