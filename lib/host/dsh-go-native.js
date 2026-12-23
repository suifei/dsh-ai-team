// Optional DSH Go native surface. The manifest in package.json declares one
// drawer shortcut and one "home" panel; the host registers the matching view
// only when the dsh-go bridge provides `ctx.dshGo`. The panel is a projection
// of the existing bootstrap read model plus two small, reversible Human
// controls: setting the workspace and pausing/resuming team dispatch. Official
// DSH Web / Desktop hosts do not have `dshGo` and never execute this.

const ZH = {
  noProject: '还没有项目。可在 DSH Web 文渊阁或会话中用 /ai-team 建队。',
  preparing: '文渊阁正在准备中，稍后再打开这个面板。',
  goal: '目标',
  noGoal: '未填写目标',
  noWorkspace: '尚未设置工作区。请在 DSH Web 文渊阁中设置工作目录。',
  noWorkspaceTitle: '尚未设置工作区',
  noWorkspaceAction: '点此填写主机上已存在的工作目录',
  setWorkspace: '设置工作区',
  changeWorkspace: '更改',
  workspacePromptTitle: '设置工作区',
  workspacePromptDescription: '输入运行 DSH 的主机上已存在的绝对路径。',
  workspaceFieldLabel: '主机工作目录',
  workspaceSubmit: '保存',
  workspaceSaved: '工作区已设置',
  workspaceSaveFailed: '设置失败',
  members: '成员',
  team: '团队',
  workingNow: '正在执行',
  idle: '空闲',
  blockedTasks: '受阻任务',
  blocked: '受阻',
  unassigned: '未指派',
  inbox: '收件箱',
  unread: '未读',
  tasks: '任务',
  pending: '待领取',
  inProgress: '进行中',
  pendingAcceptance: '待验收',
  accepted: '已验收',
  cancelled: '已取消',
  untitled: '未命名任务',
  noTasks: '还没有任务。',
  activeTasks: '当前任务',
  moreTasks: '另有 {n} 项未显示，完整列表在 DSH Web 工作台。',
  moreTasksInPanel: '另有 {n} 项 · 去“任务”页看全部',
  recentlyAccepted: '最近验收',
  recentActivity: '最近动态',
  workspace: '工作区',
  refresh: '刷新',
  pauseDispatch: '暂停派发',
  resumeDispatch: '继续派发',
  pausedToast: '已暂停派发',
  resumedToast: '已恢复派发',
  runStateFailed: '切换派发状态失败',
  overviewTab: '概览',
  boardTab: '看板',
  taskCenterTab: '任务',
  teamTab: '团队',
  runningBadge: '派发中',
  pausedBadge: '已暂停',
  autoDispatch: '自动调度',
  on: '开启',
  off: '关闭',
  disableAuto: '关闭自动调度',
  enableAuto: '开启自动调度',
  autoDisabled: '已关闭自动调度',
  autoEnabled: '已开启自动调度',
  autoDispatchFailed: '切换自动调度失败',
  boardEmpty: '暂无任务',
  boardMore: '还有 {n} 项',
  taskCenterHint: '点开分组查看全部任务，点任务看详情。',
  directChat: '直接对话',
  adjustParams: '调整参数',
  memberCard: '成员卡牌',
  noSession: '该成员还没有可用的会话',
  chatOpenFailed: '打开成员对话失败',
  role: '角色',
  duty: '职责',
  preset: '工作预设',
  model: '模型',
  reasoningEffort: '推理档位',
  maxTokens: '最大输出 tokens',
  contextWindow: '上下文窗口',
  compactionThreshold: '上下文压缩阈值',
  skills: '技能',
  notesCount: '备注',
  modelDefault: '模型默认',
  personalitySummary: '人格与工作法',
  memberCountLabel: '名成员',
  editMemberTitle: '调整成员参数',
  editMemberDescription: '仅修改以下 DSH 文渊阁成员配置，由宿主校验，下次唤醒生效。',
  presetField: '工作预设',
  maxTokensField: '最大输出（留空为模型默认）',
  compactionField: '压缩阈值 0.5–0.95',
  saveChanges: '保存',
  memberSaved: '成员参数已保存',
  memberSaveFailed: '保存成员参数失败',
  memberMissing: '成员不存在或已退出',
  staleMember: '成员配置已变化，请重新打开卡牌',
  memberChangedBy: '来自 DSH Go 原生成员卡牌',
  assignTask: '改派执行人',
  assignTaskTitle: '改派执行人',
  transferOwner: '转移负责人',
  transferOwnerTitle: '转移负责人',
  assigneeField: '新的执行人',
  ownerField: '新的负责人',
  assignHint: '选择在职 Agent；提交时校验 revision，避免覆盖并发修改。',
  ownerHint: '选择新的负责人；不改执行人或任务内容，提交时校验 revision。',
  assignSaved: '执行人已改派给 {name}',
  assignSame: '执行人没有变化',
  assignFailed: '改派执行人失败',
  assignUnavailable: '当前状态不可改派执行人',
  ownerSaved: '负责人已转移给 {name}',
  ownerSame: '负责人没有变化',
  ownerFailed: '转移负责人失败',
  ownerUnavailable: '当前状态不可转移负责人',
  taskMissing: '任务不存在或状态已变化',
  staleTask: '任务已更新，请重新打开详情',
  prerequisites: '前置任务',
  back: '返回概览',
  status: '状态',
  owner: '负责人',
  assignee: '执行人',
  reviewRound: '评审轮次',
  resultDefinition: '结果定义',
  submission: '交付摘要',
  evidence: '证据',
  blockedDetail: '当前任务受阻，需先完成它的前置任务。',
  summary: '项目概览 · 完整工作台在 DSH Web 文渊阁中',
};

const EN = {
  noProject: 'No project yet. Create one in DSH Web Wenyuan Pavilion or use /ai-team in a chat.',
  preparing: 'Wenyuan Pavilion is still preparing. Try this panel again shortly.',
  goal: 'Goal',
  noGoal: 'No goal set',
  noWorkspace: 'No workspace set. Choose a working directory in DSH Web Wenyuan Pavilion.',
  noWorkspaceTitle: 'No workspace set',
  noWorkspaceAction: 'Tap to enter an existing directory on the host',
  setWorkspace: 'Set workspace',
  changeWorkspace: 'Change',
  workspacePromptTitle: 'Set workspace',
  workspacePromptDescription: 'Enter an absolute path that already exists on the host running DSH.',
  workspaceFieldLabel: 'Host directory',
  workspaceSubmit: 'Save',
  workspaceSaved: 'Workspace saved',
  workspaceSaveFailed: 'Could not save workspace',
  members: 'Members',
  team: 'Team',
  workingNow: 'Working now',
  idle: 'Idle',
  blockedTasks: 'Blocked tasks',
  blocked: 'Blocked',
  unassigned: 'Unassigned',
  inbox: 'Inbox',
  unread: 'Unread',
  tasks: 'Tasks',
  pending: 'Pending',
  inProgress: 'In progress',
  pendingAcceptance: 'Awaiting review',
  accepted: 'Accepted',
  cancelled: 'Cancelled',
  untitled: 'Untitled task',
  noTasks: 'No tasks yet.',
  activeTasks: 'Active tasks',
  moreTasks: '{n} more not shown; open the full workbench in DSH Web.',
  moreTasksInPanel: '{n} more · open the Tasks tab for all',
  recentlyAccepted: 'Recently accepted',
  recentActivity: 'Recent activity',
  workspace: 'Workspace',
  refresh: 'Refresh',
  pauseDispatch: 'Pause dispatch',
  resumeDispatch: 'Resume dispatch',
  pausedToast: 'Dispatch paused',
  resumedToast: 'Dispatch resumed',
  runStateFailed: 'Could not change dispatch state',
  overviewTab: 'Overview',
  boardTab: 'Board',
  taskCenterTab: 'Tasks',
  teamTab: 'Team',
  runningBadge: 'Dispatching',
  pausedBadge: 'Paused',
  autoDispatch: 'Auto dispatch',
  on: 'On',
  off: 'Off',
  disableAuto: 'Disable auto-dispatch',
  enableAuto: 'Enable auto-dispatch',
  autoDisabled: 'Auto-dispatch disabled',
  autoEnabled: 'Auto-dispatch enabled',
  autoDispatchFailed: 'Could not change auto-dispatch',
  boardEmpty: 'No tasks',
  boardMore: '{n} more',
  taskCenterHint: 'Open a group to see every task; tap a task for details.',
  directChat: 'Chat',
  adjustParams: 'Adjust',
  memberCard: 'Member card',
  noSession: 'This member has no available session',
  chatOpenFailed: 'Could not open the member chat',
  role: 'Role',
  duty: 'Duty',
  preset: 'Preset',
  model: 'Model',
  reasoningEffort: 'Reasoning effort',
  maxTokens: 'Max output tokens',
  contextWindow: 'Context window',
  compactionThreshold: 'Compaction threshold',
  skills: 'Skills',
  notesCount: 'Notes',
  modelDefault: 'Model default',
  personalitySummary: 'Persona & working style',
  memberCountLabel: 'members',
  editMemberTitle: 'Edit member',
  editMemberDescription: 'Only existing ai-team config; host-validated and applied on next wake.',
  presetField: 'Working preset',
  maxTokensField: 'Max output tokens',
  compactionField: 'Compaction 0.50–0.95',
  saveChanges: 'Save',
  memberSaved: 'Member parameters saved',
  memberSaveFailed: 'Could not save member parameters',
  memberMissing: 'Member not found or retired',
  staleMember: 'Member config changed; reopen the card',
  memberChangedBy: 'DSH Go native member card',
  assignTask: 'Assignee',
  assignTaskTitle: 'Assignee',
  transferOwner: 'Owner',
  transferOwnerTitle: 'Transfer owner',
  assigneeField: 'New assignee',
  ownerField: 'New owner',
  assignHint: 'Pick an active Agent; revision is checked on submit.',
  ownerHint: 'Pick a new owner; executor and task text stay. Revision checked.',
  assignSaved: 'Assigned to {name}',
  assignSame: 'Assignee unchanged',
  assignFailed: 'Could not assign',
  assignUnavailable: 'This task cannot be assigned in its current state',
  ownerSaved: 'Owner changed to {name}',
  ownerSame: 'Owner unchanged',
  ownerFailed: 'Could not change owner',
  ownerUnavailable: 'This task cannot change owner in its current state',
  taskMissing: 'Task missing or state changed',
  staleTask: 'Task changed; reopen its detail',
  prerequisites: 'Prerequisites',
  back: 'Back to overview',
  status: 'Status',
  owner: 'Owner',
  assignee: 'Assignee',
  reviewRound: 'Review round',
  resultDefinition: 'Result definition',
  submission: 'Submission summary',
  evidence: 'Evidence',
  blockedDetail: 'This task is blocked: finish its prerequisite tasks first.',
  summary: 'Project overview · open the full workbench in DSH Web',
};

const TASK_ORDER = { in_progress: 0, pending_acceptance: 1, pending: 2, done: 3, cancelled: 4 };
const words = (locale) => (typeof locale === 'string' && locale.toLowerCase().startsWith('en') ? EN : ZH);
const clip = (value, limit) => [...String(value ?? '')].slice(0, limit).join('');
const flat = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

/**
 * Small view of the existing bootstrap read model. Counts and task details are
 * derived from the same task/member arrays as the Web workbench; no new state
 * is kept and no bootstrap logic is reimplemented.
 */
export function dshGoSnapshot(booted) {
  const empty = {
    ready: false, project: null, projects: [], tasks: [], recentDone: [], recentActivity: [], counts: { pending: 0, in_progress: 0, pending_acceptance: 0, done: 0, cancelled: 0, total: 0 },
    members: 0, working: 0, blocked: 0, inboxTotal: 0, inboxUnread: 0, defaultWorkspace: '', workspaceExample: '',
  };
  if (!booted || typeof booted.service?.bootstrap !== 'function') return empty;
  let data;
  try {
    data = booted.service.bootstrap(booted.activeProjectId ?? booted.runtime?.id);
  } catch {
    return empty;
  }
  const project = data.project
    ? {
      id: data.project.id, name: data.project.name ?? data.project.id, goal: data.project.goal ?? '', workspacePath: data.project.workspacePath ?? '',
      runState: data.project.runState ?? 'running', pmoAuto: data.project.pmoAuto !== false, owner: data.project.owner ?? '', ownerMemberId: data.project.ownerMemberId ?? '',
    }
    : null;
  const tasks = Array.isArray(data.tasks) ? data.tasks : [];
  const liveTasks = tasks.filter((task) => task?.tombstone !== true && task?.status !== 'deleted');
  const counts = { pending: 0, in_progress: 0, pending_acceptance: 0, done: 0, cancelled: 0, total: liveTasks.filter((task) => task?.status !== 'cancelled').length };
  for (const task of liveTasks) if (Object.hasOwn(TASK_ORDER, task.status)) counts[task.status] += 1;
  const activeTasks = liveTasks.filter((task) => !['done', 'cancelled'].includes(task.status)).sort((left, right) => (TASK_ORDER[left.status] ?? 9) - (TASK_ORDER[right.status] ?? 9));
  const recentDone = liveTasks.filter((task) => task.status === 'done')
    .sort((left, right) => (right.completedAt ?? right.updatedAt ?? 0) - (left.completedAt ?? left.updatedAt ?? 0))
    .slice(0, 3);
  const agents = (Array.isArray(data.members) ? data.members : []).filter((member) => member?.kind === 'agent' && member.status !== 'retired');
  const inbox = Array.isArray(data.inbox) ? data.inbox : [];
  const stream = Array.isArray(data.stream) ? data.stream : [];
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const taskView = (task) => ({
    id: task.id, number: task.number ?? null, title: task.title ?? '', status: task.status ?? '',
    assignee: task.assignee ?? '', owner: task.owner ?? '', blocked: task.blocked === true,
    blockedBy: Array.isArray(task.blockedBy) ? task.blockedBy.length : 0, reviewRound: task.reviewRound ?? 0,
    revision: Number.isSafeInteger(task.revision) ? task.revision : null, ownerId: task.ownerId ?? '', assigneeId: task.assigneeId ?? null,
    awaitingDecomposition: task.awaitingDecomposition === true,
    blockedByTasks: (Array.isArray(task.blockedBy) ? task.blockedBy : []).slice(0, 5).map((id) => {
      const dependency = taskById.get(id);
      return dependency ? { number: dependency.number ?? null, title: clip(flat(dependency.title), 56), status: dependency.status ?? '' } : null;
    }).filter(Boolean),
    acceptedBy: task.acceptedBy ?? '', completedAt: task.completedAt ?? task.acceptedAt ?? null,
    resultDefinition: typeof task.resultDefinition === 'string' ? task.resultDefinition : '',
    submission: task.submission?.summary ? { summary: task.submission.summary, evidence: Array.isArray(task.submission.evidence) ? task.submission.evidence.length : 0 } : null,
  });
  return {
    ready: true,
    project,
    projects: Array.isArray(data.projects) ? data.projects.map((entry) => ({ id: entry.id, name: entry.name ?? entry.id, goal: entry.goal ?? '', active: entry.active === true, runState: entry.runState ?? 'running' })) : [],
    tasks: activeTasks.map(taskView),
    recentDone: recentDone.map(taskView),
    recentActivity: stream.slice(-3).map((entry) => ({ seq: entry.seq ?? null, author: entry.author?.name ?? '', kind: entry.kind ?? '', body: String(entry.body ?? '') })),
    agents: agents.map((agent) => ({
      id: agent.id, name: agent.name ?? '', role: agent.role ?? '', status: agent.status ?? '', working: agent.working === true,
      duty: agent.duty ?? '', preset: agent.config?.preset ?? agent.preset ?? '', model: agent.config?.model ?? '',
      provider: agent.config?.provider ?? '', reasoningEffort: agent.config?.reasoningEffort ?? '',
      maxTokens: Number.isSafeInteger(agent.config?.maxTokens) ? agent.config.maxTokens : null,
      contextWindow: Number.isSafeInteger(agent.config?.contextWindow) ? agent.config.contextWindow : null,
      compactionThreshold: typeof agent.config?.compactionThreshold === 'number' ? agent.config.compactionThreshold : null,
      configVersion: Number.isSafeInteger(agent.configVersion) ? agent.configVersion : null,
      skills: Array.isArray(agent.skills) ? agent.skills.filter((skill) => typeof skill === 'string') : [],
      personality: typeof agent.personality === 'string' ? agent.personality : '',
      notesCount: Array.isArray(agent.notes) ? agent.notes.length : 0,
      sessionId: typeof agent.sessionId === 'string' && agent.sessionId !== '' ? agent.sessionId : null,
    })),
    counts,
    members: agents.length,
    working: agents.filter((member) => member.working === true).length,
    blocked: activeTasks.filter((task) => task.blocked === true).length,
    inboxTotal: inbox.length,
    inboxUnread: inbox.filter((item) => item?.state === 'unread').length,
    // Existing boot state (the Web /api/bootstrap route adds it outside
    // service.bootstrap()). It is only a prefill suggestion; DSH validates
    // every submitted path on the host.
    defaultWorkspace: typeof booted.defaultWorkspace === 'string' ? booted.defaultWorkspace : (typeof data.defaultWorkspace === 'string' ? data.defaultWorkspace : ''),
    workspaceExample: typeof data.workspaceExample === 'string' ? data.workspaceExample : '',
  };
}

function taskDetailView(snapshot, task, w) {
  const title = `${task.number === null ? '' : `#${task.number} `}${task.title || w.untitled}`;
  const children = [
    { type: 'text', text: title },
    { type: 'keyValue', items: [
      [w.status, statusLabel(w, task.status)],
      [w.assignee, task.assignee || w.unassigned],
      [w.owner, task.owner || '—'],
      [w.reviewRound, String(task.reviewRound ?? 0)],
    ] },
  ];
  if (task.blocked) children.push({ type: 'callout', tone: 'warn', text: w.blockedDetail });
  if (task.blockedByTasks?.length) {
    const dependencies = task.blockedByTasks.map((dependency) => `#${dependency.number ?? '?'} ${clip(dependency.title, 48)} · ${statusLabel(w, dependency.status)}`).join('\n');
    children.push({ type: 'text', text: `${w.prerequisites}:\n${dependencies}`, tone: 'muted' });
  }
  if (task.resultDefinition) {
    children.push({ type: 'text', text: w.resultDefinition, tone: 'muted' });
    children.push({ type: 'text', text: clip(task.resultDefinition, 900) });
  }
  if (task.submission?.summary) {
    children.push({ type: 'text', text: w.submission, tone: 'muted' });
    children.push({ type: 'text', text: clip(task.submission.summary, 600) });
  }
  if (task.submission?.evidence !== undefined && task.submission.evidence > 0) {
    children.push({ type: 'text', text: `${w.evidence}: ${task.submission.evidence}`, tone: 'muted' });
  }
  const actions = [
    { label: w.back, action: 'show-home', icon: 'home' },
    { label: w.refresh, action: 'refresh', icon: 'refresh' },
  ];
  if (task.status === 'pending' && task.awaitingDecomposition !== true && Number.isSafeInteger(task.revision)) {
    actions.push({ label: w.assignTask, action: { id: 'assign-task', args: { taskId: task.id } }, icon: 'agent' });
  }
  if (['pending', 'in_progress', 'pending_acceptance'].includes(task.status) && Number.isSafeInteger(task.revision)) {
    actions.push({ label: w.transferOwner, action: { id: 'transfer-owner', args: { taskId: task.id } }, icon: 'team' });
  }
  children.push({ type: 'actions', items: actions });
  return { type: 'stack', children };
}

function statusLabel(w, status) {
  const key = status === 'pending_acceptance' ? 'pendingAcceptance' : status === 'in_progress' ? 'inProgress' : status === 'done' ? 'accepted' : status === 'pending' || status === 'cancelled' ? status : null;
  return key ? w[key] : String(status ?? '');
}
function taskLine(w, task) { return `${statusLabel(w, task.status)}${task.assignee ? ` · ${task.assignee}` : ` · ${w.unassigned}`}${task.blocked ? ` · ${w.blocked}` : ''}`; }
function taskTitle(task, w) { return `${task.number === null ? '' : `#${task.number} `}${clip(flat(task.title) || w.untitled, 110)}`; }
function taskRow(task, w) { return { title: taskTitle(task, w), subtitle: taskLine(w, task), action: { id: 'open-task', args: { taskId: task.id } } }; }
function taskList(tasks, w) { return { type: 'list', items: tasks.map((task) => taskRow(task, w)) }; }
const v2DashboardAvailable = (caps) => ['tabs', 'collapsible', 'grid', 'accordion', 'badge'].every((name) => caps?.components?.includes?.(name) === true);

/**
 * Richer layout for DSH Go apps with v2 components. Local tabs, collapses and
 * member cards are presentation only: all data and writes still come from the
 * existing ai-team bootstrap and Human commands.
 */
function dshGoV2Dashboard(snapshot, w, caps) {
  const project = snapshot.project;
  const pending = snapshot.tasks.filter((task) => task.status === 'pending');
  const inProgress = snapshot.tasks.filter((task) => task.status === 'in_progress');
  const pendingAcceptance = snapshot.tasks.filter((task) => task.status === 'pending_acceptance');
  const summary = `${w.team}: ${snapshot.members} · ${w.workingNow}: ${snapshot.working} · ${w.blockedTasks}: ${snapshot.blocked}`;
  const intro = [
    { type: 'text', text: project.name, style: { size: 'title', weight: 'bold' } },
    { type: 'text', text: `${w.goal}: ${project.goal || w.noGoal}`, style: { size: 'caption', color: 'gray' } },
  ];
  const stateBadge = { type: 'badge', text: project.runState === 'stopped' ? w.pausedBadge : w.runningBadge, tone: project.runState === 'stopped' ? 'warn' : 'good' };
  const pmoBadge = { type: 'badge', text: `${w.autoDispatch} ${project.pmoAuto ? w.on : w.off}`, tone: project.pmoAuto ? 'info' : 'muted' };
  const metricRow = { type: 'row', children: [
    { type: 'metric', label: w.pending, value: String(snapshot.counts.pending) },
    { type: 'metric', label: w.inProgress, value: String(snapshot.counts.in_progress) },
    { type: 'metric', label: w.pendingAcceptance, value: String(snapshot.counts.pending_acceptance) },
    { type: 'metric', label: w.accepted, value: String(snapshot.counts.done), caption: snapshot.counts.total > 0 ? `${Math.round(snapshot.counts.done * 100 / snapshot.counts.total)}%` : '' },
  ] };
  const progress = snapshot.counts.total > 0
    ? [{ type: 'progress', value: snapshot.counts.done, max: snapshot.counts.total, label: w.accepted, tone: 'good', caption: `${Math.round(snapshot.counts.done * 100 / snapshot.counts.total)}%` }]
    : [];
  const overviewChildren = [
    { type: 'row', children: [stateBadge, pmoBadge] },
    metricRow,
    ...progress,
    { type: 'text', text: summary, style: { size: 'caption', color: 'gray' } },
    ...(snapshot.inboxTotal > 0 ? [{ type: 'text', text: `${w.inbox}: ${snapshot.inboxTotal} · ${w.unread}: ${snapshot.inboxUnread}`, style: { size: 'caption', color: 'gray' } }] : []),
    { type: 'list', items: [{
      title: project.workspacePath ? w.workspace : w.noWorkspaceTitle,
      subtitle: project.workspacePath || w.noWorkspaceAction,
      icon: 'folder',
      ...(project.workspacePath ? {} : { tone: 'warn' }),
      trailing: project.workspacePath ? w.changeWorkspace : w.setWorkspace,
      action: { id: 'set-workspace' },
    }] },
    { type: 'actions', items: [
      { label: w.refresh, action: 'refresh', icon: 'refresh' },
      { label: project.runState === 'stopped' ? w.resumeDispatch : w.pauseDispatch, action: 'toggle-run', icon: project.runState === 'stopped' ? 'play' : 'pause' },
      { label: project.pmoAuto ? w.disableAuto : w.enableAuto, action: 'toggle-pmo', icon: 'automation' },
    ] },
    { type: 'collapsible', label: `${w.activeTasks} · ${snapshot.tasks.length}`, expanded: false, children: snapshot.tasks.length === 0
      ? [{ type: 'text', text: w.noTasks, style: { size: 'caption', color: 'gray' } }]
      : [
        taskList(snapshot.tasks.slice(0, 5), w),
        ...(snapshot.tasks.length > 5 ? [{ type: 'text', text: w.moreTasksInPanel.replace('{n}', String(snapshot.tasks.length - 5)), style: { size: 'caption', color: 'gray' } }] : []),
      ] },
    ...(snapshot.recentActivity.length > 0 ? [{ type: 'text', text: `${w.recentActivity} · ${snapshot.recentActivity.at(-1).author}: ${clip(flat(snapshot.recentActivity.at(-1).body), 96)}`, style: { size: 'caption', color: 'gray' } }] : []),
  ];
  const boardCard = (label, count, tasks) => ({
    type: 'stack', style: { card: 'surface', padding: 'M', gap: 'S' }, children: [
      { type: 'text', text: `${label} · ${count}`, style: { size: 'subtitle', weight: 'semibold' } },
      tasks.length === 0 ? { type: 'text', text: w.boardEmpty, style: { size: 'caption', color: 'gray' } } : taskList(tasks.slice(0, 3), w),
      ...(tasks.length > 3 ? [{ type: 'text', text: w.boardMore.replace('{n}', String(tasks.length - 3)), style: { size: 'caption', color: 'gray' } }] : []),
    ],
  });
  const boardChildren = [
    // A phone is too narrow for two readable task columns; one full-width card
    // per status keeps task numbers and titles readable, while the tab still
    // reads as a status board.
    { type: 'grid', columns: 1, children: [
      boardCard(w.inProgress, snapshot.counts.in_progress, inProgress),
      boardCard(w.pendingAcceptance, snapshot.counts.pending_acceptance, pendingAcceptance),
      boardCard(w.pending, snapshot.counts.pending, pending),
      boardCard(w.accepted, snapshot.counts.done, snapshot.recentDone),
    ] },
  ];
  const accordionGroup = (label, items) => ({ label: `${label} · ${items.length}`, children: items.length === 0
    ? [{ type: 'text', text: w.boardEmpty, style: { size: 'caption', color: 'gray' } }]
    : [taskList(items.slice(0, 50), w), ...(items.length > 50 ? [{ type: 'text', text: w.moreTasksInPanel.replace('{n}', String(items.length - 50)), style: { size: 'caption', color: 'gray' } }] : [])] });
  const taskCenterChildren = [
    { type: 'text', text: w.taskCenterHint, style: { size: 'caption', color: 'gray' } },
    { type: 'accordion', expanded: true, items: [
      accordionGroup(w.inProgress, inProgress),
      accordionGroup(w.pendingAcceptance, pendingAcceptance),
      accordionGroup(w.pending, pending),
      accordionGroup(w.recentlyAccepted, snapshot.recentDone),
    ] },
  ];
  const memberItems = (snapshot.agents ?? []).map((agent) => ({
    label: `${agent.name || '—'} · ${agent.role || w.team}${agent.working ? ` · ${w.workingNow}` : ''}`,
    children: [
      { type: 'row', children: [
        { type: 'badge', text: agent.role || w.team, tone: 'info' },
        { type: 'badge', text: agent.working ? w.workingNow : w.idle, tone: agent.working ? 'good' : 'muted' },
        ...(agent.duty ? [{ type: 'badge', text: agent.duty, tone: 'muted' }] : []),
      ] },
      { type: 'keyValue', items: [
        [w.preset, agent.preset || '—'],
        [w.model, agent.model || '—'],
        [w.reasoningEffort, agent.reasoningEffort || w.modelDefault],
        [w.maxTokens, agent.maxTokens === null ? w.modelDefault : String(agent.maxTokens)],
        [w.compactionThreshold, agent.compactionThreshold === null ? '—' : String(agent.compactionThreshold)],
        [w.skills, agent.skills?.length ? agent.skills.join('、') : '—'],
        [w.notesCount, String(agent.notesCount ?? 0)],
      ] },
      ...(agent.personality ? [{ type: 'text', text: `${w.personalitySummary}: ${clip(flat(agent.personality), 96)}`, style: { size: 'caption', color: 'gray' } }] : []),
      { type: 'actions', items: [
        { label: w.directChat, action: { id: 'chat-member', args: { memberId: agent.id } }, icon: 'chat' },
        { label: w.adjustParams, action: { id: 'edit-member', args: { memberId: agent.id } }, icon: 'settings' },
      ] },
    ],
  }));
  // DSH Go v2 accordion accepts at most 8 groups. Chunk instead of letting the
  // App truncate the ninth member (知微 in the real il2c team).
  const memberAccordions = [];
  for (let index = 0; index < memberItems.length; index += 8) memberAccordions.push({ type: 'accordion', expanded: false, items: memberItems.slice(index, index + 8) });
  const teamChildren = [
    { type: 'text', text: `${w.memberCard} · ${snapshot.members} · ${w.workingNow}: ${snapshot.working}`, style: { size: 'caption', color: 'gray' } },
    ...memberAccordions,
    ...(snapshot.recentActivity.length > 0 ? [{ type: 'collapsible', label: w.recentActivity, expanded: false, children: snapshot.recentActivity.slice(-2).map((item) => ({ type: 'text', text: `${item.author || w.team} · ${clip(flat(item.body), 320)}`, style: { size: 'caption', color: 'gray' } })) }] : []),
  ];
  return {
    v: 2, type: 'stack', style: { gap: 'L' },
    children: [
      ...intro,
      { type: 'tabs', items: [
        { label: w.overviewTab, children: overviewChildren },
        { label: w.boardTab, children: boardChildren },
        { label: `${w.taskCenterTab} ${snapshot.tasks.length}`, children: taskCenterChildren },
        { label: `${w.teamTab} ${snapshot.members}`, children: teamChildren },
      ] },
    ],
  };
}

/** Build the declarative v1 panel view. Pure function for tests and the bridge. */
export function dshGoPanelViewV1(snapshot, locale, caps = {}, state = {}) {
  const w = words(locale);
  if (!snapshot?.ready) {
    return { type: 'stack', children: [{ type: 'callout', tone: 'info', text: w.preparing }] };
  }
  const project = snapshot.project;
  if (!project) {
    return { type: 'stack', children: [{ type: 'callout', tone: 'info', text: w.noProject }] };
  }
  if (state?.taskId) {
    const task = [...snapshot.tasks, ...snapshot.recentDone].find((entry) => entry.id === state.taskId);
    if (task) return taskDetailView(snapshot, task, w);
  }
  const children = [
    { type: 'text', text: project.name },
    { type: 'text', text: `${w.goal}: ${project.goal || w.noGoal}`, tone: 'muted' },
    {
      type: 'row',
      children: [
        { type: 'metric', label: w.pending, value: String(snapshot.counts.pending) },
        { type: 'metric', label: w.inProgress, value: String(snapshot.counts.in_progress) },
        { type: 'metric', label: w.pendingAcceptance, value: String(snapshot.counts.pending_acceptance) },
      ],
    },
  ];
  if (snapshot.counts.total > 0) {
    children.push({ type: 'progress', value: snapshot.counts.done, max: snapshot.counts.total, label: w.accepted, tone: 'good', caption: `${Math.round(snapshot.counts.done * 100 / snapshot.counts.total)}%` });
  }
  children.push({ type: 'text', text: `${w.team}: ${snapshot.members} · ${w.workingNow}: ${snapshot.working} · ${w.blockedTasks}: ${snapshot.blocked}`, tone: 'muted' });
  if (snapshot.inboxTotal > 0) children.push({ type: 'text', text: `${w.inbox}: ${snapshot.inboxTotal} · ${w.unread}: ${snapshot.inboxUnread}`, tone: 'muted' });
  const actionable = caps?.features?.includes?.('prompt') === true;
  if (actionable) {
    // `callout` has no action in the DSH Go view schema. Use a clickable list
    // row so the warning itself is the thing the phone user taps.
    children.push({ type: 'list', items: [{
      title: project.workspacePath ? w.workspace : w.noWorkspaceTitle,
      subtitle: project.workspacePath || w.noWorkspaceAction,
      icon: 'folder',
      ...(project.workspacePath ? {} : { tone: 'warn' }),
      trailing: project.workspacePath ? w.changeWorkspace : w.setWorkspace,
      action: { id: 'set-workspace' },
    }] });
  } else if (!project.workspacePath) children.push({ type: 'callout', tone: 'warn', text: w.noWorkspace });
  else children.push({ type: 'text', text: `${w.workspace}: ${project.workspacePath}`, tone: 'muted' });
  children.push({ type: 'actions', items: [
    { label: w.refresh, action: 'refresh', icon: 'refresh' },
    { label: project.runState === 'stopped' ? w.resumeDispatch : w.pauseDispatch, action: 'toggle-run', icon: project.runState === 'stopped' ? 'play' : 'pause', style: 'plain' },
  ] });
  if (snapshot.tasks.length === 0) children.push({ type: 'text', text: w.noTasks, tone: 'muted' });
  else {
    children.push({ type: 'text', text: `${w.activeTasks} · ${snapshot.tasks.length}`, tone: 'muted' });
    children.push({ type: 'list', items: snapshot.tasks.slice(0, 20).map((task) => ({
      title: taskTitle(task, w), subtitle: taskLine(w, task), action: { id: 'open-task', args: { taskId: task.id } },
    })) });
    if (snapshot.tasks.length > 20) children.push({ type: 'text', text: w.moreTasks.replace('{n}', String(snapshot.tasks.length - 20)), tone: 'muted' });
  }
  if (snapshot.recentDone.length > 0) {
    children.push({ type: 'text', text: w.recentlyAccepted, tone: 'muted' });
    children.push({ type: 'list', items: snapshot.recentDone.map((task) => ({ title: taskTitle(task, w), subtitle: taskLine(w, task) })) });
  }
  if (snapshot.members > 0) {
    // Agent roles come from the existing bootstrap members; `working` is its
    // live in-turn flag rather than member.status (which can stay "running"
    // while the member is idle).
    const agents = snapshot.agents ?? [];
    if (agents.length > 0) {
      children.push({ type: 'text', text: `${w.team} · ${agents.length}`, tone: 'muted' });
      children.push({ type: 'list', items: agents.map((agent) => ({ title: agent.name || '—', subtitle: `${agent.role || w.team} · ${agent.working ? w.workingNow : w.idle}`, icon: 'agent' })) });
    }
  }
  if (snapshot.recentActivity.length > 0) {
    children.push({ type: 'text', text: w.recentActivity, tone: 'muted' });
    for (const item of snapshot.recentActivity.slice(-2)) {
      children.push({ type: 'text', text: `${item.author || w.team} · ${clip(flat(item.body), 260)}`, tone: 'muted' });
    }
  }
  children.push({ type: 'text', text: w.summary, tone: 'muted' });
  return { type: 'stack', children };
}

/**
 * Route to the richer v2 dashboard only when the App advertises all of the
 * components it uses. Otherwise keep the v1 fallback that older DSH Go
 * releases already render.
 */
export function dshGoPanelView(snapshot, locale, caps = {}, state = {}) {
  const w = words(locale);
  if (!snapshot?.ready) return { type: 'stack', children: [{ type: 'callout', tone: 'info', text: w.preparing }] };
  if (!snapshot.project) return { type: 'stack', children: [{ type: 'callout', tone: 'info', text: w.noProject }] };
  if (state?.taskId) {
    const task = [...snapshot.tasks, ...snapshot.recentDone].find((entry) => entry.id === state.taskId);
    if (task) return taskDetailView(snapshot, task, w);
  }
  if (v2DashboardAvailable(caps)) return dshGoV2Dashboard(snapshot, w, caps);
  return dshGoPanelViewV1(snapshot, locale, caps, state);
}

/**
 * Register the optional panel. Do not put `dshGo` in the plugin's top-level
 * inject list: hosts without the bridge still load the rest of ai-team.
 */
export function registerDshGoUi(ctx, { readBooted, updateWorkspace, updateRunState, updatePmo, updateMemberConfig, updateTaskAssignee, transferTaskOwner } = {}) {
  if (typeof ctx?.inject !== 'function') return null;
  const openTaskByScope = new Map();
  const pendingMemberEdit = new Map();
  const pendingTaskEdit = new Map();
  const scopeKey = (scope) => typeof scope?.sessionId === 'string' ? scope.sessionId : '';
  const home = (scope) => { openTaskByScope.delete(scopeKey(scope)); return { refresh: true }; };
  return ctx.inject(['dshGo'], (scoped) => scoped.effect(
    () => scoped.dshGo.panel('home', {
      view: (scope, caps) => dshGoPanelView(dshGoSnapshot(readBooted()), caps?.locale, caps, { taskId: openTaskByScope.get(scopeKey(scope)) ?? null }),
      actions: {
        refresh: () => ({ refresh: true }),
        'show-home': (scope) => home(scope),
        'open-task': (scope, event) => {
          if (typeof event?.value?.taskId !== 'string') return undefined;
          openTaskByScope.set(scopeKey(scope), event.value.taskId);
          return { refresh: true };
        },
        'chat-member': (_scope, event) => {
          const w = words(event?.locale);
          const agent = dshGoSnapshot(readBooted()).agents?.find((entry) => entry.id === event?.value?.memberId);
          if (!agent) return { toast: w.memberMissing };
          if (!agent.sessionId) return { toast: w.noSession };
          // `open` is an App-whitelisted effect; its session page accepts the
          // existing DSH session id, so no extra API or message path is added.
          return { type: 'open', page: 'session', params: { sessionId: agent.sessionId } };
        },
        'edit-member': async (scope, event) => {
          const w = words(event?.locale);
          const key = scopeKey(scope);
          const snapshot = dshGoSnapshot(readBooted());
          if (event?.value?.submitted === true) {
            const pending = pendingMemberEdit.get(key);
            pendingMemberEdit.delete(key);
            const agent = snapshot.agents?.find((entry) => entry.id === pending?.memberId);
            const project = snapshot.project;
            if (!pending || !agent || !project) return { toast: w.staleMember };
            if (typeof updateMemberConfig !== 'function') return { toast: w.memberSaveFailed };
            const values = event.value.values ?? {};
            const patch = {};
            if (typeof values.memberPreset === 'string') patch.preset = values.memberPreset;
            if ('maxTokens' in values) {
              const value = values.maxTokens;
              if (value === null || value === undefined || value === '') patch.maxTokens = null;
              else if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) patch.maxTokens = value;
              else return { toast: w.memberSaveFailed };
            }
            if ('compactionThreshold' in values) {
              if (typeof values.compactionThreshold !== 'number' || !Number.isFinite(values.compactionThreshold)) return { toast: w.memberSaveFailed };
              patch.compactionThreshold = values.compactionThreshold;
            }
            try {
              await updateMemberConfig(project.id, agent.id, patch, pending.configVersion);
              return [{ type: 'refresh' }, { type: 'toast', text: w.memberSaved }];
            } catch (error) {
              if (error?.code === 'E_REVISION') return { toast: w.staleMember };
              const detail = flat(error?.message ?? error);
              const text = detail ? `${w.memberSaveFailed}: ${detail}` : w.memberSaveFailed;
              return { toast: [...text].slice(0, 40).join('') };
            }
          }
          if (event?.value?.submitted === false) {
            pendingMemberEdit.delete(key);
            return undefined;
          }
          const agent = snapshot.agents?.find((entry) => entry.id === event?.value?.memberId);
          if (!agent) return { toast: w.memberMissing };
          pendingMemberEdit.set(key, { memberId: agent.id, configVersion: agent.configVersion });
          return {
            type: 'prompt', action: 'edit-member',
            title: `${w.editMemberTitle} · ${clip(agent.name || w.memberCard, 10)}`,
            description: w.editMemberDescription, submitLabel: w.saveChanges,
            fields: [
              { name: 'memberPreset', type: 'select', label: w.presetField, default: agent.preset || 'standard', options: [
                { value: 'standard', label: '标准 · standard' }, { value: 'ptc', label: 'PTC · ptc' },
                { value: 'minimal', label: '精简 · minimal' }, { value: 'cordis', label: 'Cordis · cordis' },
              ] },
              { name: 'maxTokens', type: 'number', label: w.maxTokensField, min: 1, max: 1000000, ...(agent.maxTokens === null ? {} : { default: agent.maxTokens }) },
              { name: 'compactionThreshold', type: 'number', label: w.compactionField, min: 0.5, max: 0.95, default: agent.compactionThreshold ?? 0.8 },
            ],
          };
        },
        'toggle-pmo': async (_scope, event) => {
          const w = words(event?.locale);
          const project = dshGoSnapshot(readBooted()).project;
          if (!project || typeof updatePmo !== 'function') return { toast: w.autoDispatchFailed };
          const next = !project.pmoAuto;
          try {
            await updatePmo(project.id, next);
            return [{ type: 'refresh' }, { type: 'toast', text: next ? w.autoEnabled : w.autoDisabled }];
          } catch (error) {
            const detail = flat(error?.message ?? error);
            const text = detail ? `${w.autoDispatchFailed}: ${detail}` : w.autoDispatchFailed;
            return { toast: [...text].slice(0, 40).join('') };
          }
        },
        'assign-task': async (scope, event) => {
          const w = words(event?.locale);
          const key = scopeKey(scope);
          const snapshot = dshGoSnapshot(readBooted());
          if (event?.value?.submitted === true) {
            const pending = pendingTaskEdit.get(key);
            pendingTaskEdit.delete(key);
            const task = snapshot.tasks.find((entry) => entry.id === pending?.taskId);
            const project = snapshot.project;
            if (!pending || !task || !project) return { toast: w.taskMissing };
            if (task.status !== 'pending' || task.awaitingDecomposition === true) return { toast: w.assignUnavailable };
            if (task.revision !== pending.expectedRevision) return { toast: w.staleTask };
            const nextAssigneeId = event.value.values?.assigneeId;
            const nextMember = snapshot.agents?.find((agent) => agent.id === nextAssigneeId);
            if (!nextMember) return { toast: w.assignFailed };
            if (nextMember.id === task.assigneeId) return { toast: w.assignSame };
            if (typeof updateTaskAssignee !== 'function') return { toast: w.assignFailed };
            try {
              await updateTaskAssignee(project.id, task.id, nextMember.id, pending.expectedRevision);
              return [{ type: 'refresh' }, { type: 'toast', text: w.assignSaved.replace('{name}', nextMember.name) }];
            } catch (error) {
              if (error?.code === 'E_REVISION') return { toast: w.staleTask };
              const detail = flat(error?.message ?? error);
              const text = detail ? `${w.assignFailed}: ${detail}` : w.assignFailed;
              return { toast: [...text].slice(0, 40).join('') };
            }
          }
          if (event?.value?.submitted === false) {
            pendingTaskEdit.delete(key);
            return undefined;
          }
          const task = snapshot.tasks.find((entry) => entry.id === event?.value?.taskId);
          if (!task) return { toast: w.taskMissing };
          if (task.status !== 'pending' || task.awaitingDecomposition === true) return { toast: w.assignUnavailable };
          if (!Number.isSafeInteger(task.revision) || typeof updateTaskAssignee !== 'function') return { toast: w.assignFailed };
          const options = (snapshot.agents ?? []).filter((agent) => typeof agent.id === 'string' && agent.id !== '').map((agent) => ({ value: agent.id, label: `${agent.name || w.team} · ${agent.role || w.team}` }));
          if (options.length === 0) return { toast: w.assignFailed };
          pendingTaskEdit.set(key, { taskId: task.id, expectedRevision: task.revision });
          return {
            type: 'prompt', action: 'assign-task', title: `${w.assignTaskTitle} · #${task.number ?? '?'}`,
            description: w.assignHint, submitLabel: w.saveChanges,
            fields: [{ name: 'assigneeId', type: 'select', label: w.assigneeField, required: true, options, ...(options.some((option) => option.value === task.assigneeId) ? { default: task.assigneeId } : {}) }],
          };
        },
        'transfer-owner': async (scope, event) => {
          const w = words(event?.locale);
          const key = scopeKey(scope);
          const snapshot = dshGoSnapshot(readBooted());
          if (event?.value?.submitted === true) {
            const pending = pendingTaskEdit.get(key);
            pendingTaskEdit.delete(key);
            const task = snapshot.tasks.find((entry) => entry.id === pending?.taskId);
            const project = snapshot.project;
            if (!pending || !task || !project) return { toast: w.taskMissing };
            if (!['pending', 'in_progress', 'pending_acceptance'].includes(task.status)) return { toast: w.ownerUnavailable };
            if (task.revision !== pending.expectedRevision) return { toast: w.staleTask };
            const nextOwnerId = event.value.values?.ownerId;
            const nextOwner = snapshot.agents?.find((agent) => agent.id === nextOwnerId);
            if (!nextOwner) return { toast: w.ownerFailed };
            if (nextOwner.id === task.ownerId) return { toast: w.ownerSame };
            if (typeof transferTaskOwner !== 'function') return { toast: w.ownerFailed };
            try {
              await transferTaskOwner(project.id, task.id, nextOwner.id, pending.expectedRevision);
              return [{ type: 'refresh' }, { type: 'toast', text: w.ownerSaved.replace('{name}', nextOwner.name) }];
            } catch (error) {
              if (error?.code === 'E_REVISION') return { toast: w.staleTask };
              const detail = flat(error?.message ?? error);
              const text = detail ? `${w.ownerFailed}: ${detail}` : w.ownerFailed;
              return { toast: [...text].slice(0, 40).join('') };
            }
          }
          if (event?.value?.submitted === false) {
            pendingTaskEdit.delete(key);
            return undefined;
          }
          const task = snapshot.tasks.find((entry) => entry.id === event?.value?.taskId);
          if (!task) return { toast: w.taskMissing };
          if (!['pending', 'in_progress', 'pending_acceptance'].includes(task.status)) return { toast: w.ownerUnavailable };
          if (!Number.isSafeInteger(task.revision) || typeof transferTaskOwner !== 'function') return { toast: w.ownerFailed };
          const options = (snapshot.agents ?? []).filter((agent) => typeof agent.id === 'string' && agent.id !== '').map((agent) => ({ value: agent.id, label: `${agent.name || w.team} · ${agent.role || w.team}` }));
          if (options.length === 0) return { toast: w.ownerFailed };
          pendingTaskEdit.set(key, { taskId: task.id, expectedRevision: task.revision });
          return {
            type: 'prompt', action: 'transfer-owner', title: `${w.transferOwnerTitle} · #${task.number ?? '?'}`,
            description: w.ownerHint, submitLabel: w.saveChanges,
            fields: [{ name: 'ownerId', type: 'select', label: w.ownerField, required: true, options, ...(options.some((option) => option.value === task.ownerId) ? { default: task.ownerId } : {}) }],
          };
        },
        'toggle-run': async (_scope, event) => {
          const w = words(event?.locale);
          const snapshot = dshGoSnapshot(readBooted());
          const project = snapshot.project;
          if (!project || typeof updateRunState !== 'function') return { toast: w.runStateFailed };
          const next = project.runState === 'stopped' ? 'running' : 'stopped';
          try {
            await updateRunState(project.id, next);
            return [{ type: 'refresh' }, { type: 'toast', text: next === 'stopped' ? w.pausedToast : w.resumedToast }];
          } catch (error) {
            const detail = flat(error?.message ?? error);
            const text = detail ? `${w.runStateFailed}: ${detail}` : w.runStateFailed;
            return { toast: [...text].slice(0, 40).join('') };
          }
        },
        'set-workspace': async (scope, event) => {
          const w = words(event?.locale);
          if (event?.value?.submitted === true) {
            const workspacePath = typeof event.value.values?.workspacePath === 'string' ? event.value.values.workspacePath.trim() : '';
            const projectId = dshGoSnapshot(readBooted()).project?.id;
            if (!projectId || !workspacePath || typeof updateWorkspace !== 'function') return { toast: w.workspaceSaveFailed };
            try {
              await updateWorkspace(projectId, workspacePath);
              return [{ type: 'refresh' }, { type: 'toast', text: w.workspaceSaved }];
            } catch (error) {
              const detail = flat(error?.message ?? error);
              const text = detail ? `${w.workspaceSaveFailed}: ${detail}` : w.workspaceSaveFailed;
              return { toast: [...text].slice(0, 40).join('') };
            }
          }
          if (event?.value?.submitted === false) return undefined;
          const snapshot = dshGoSnapshot(readBooted());
          return {
            type: 'prompt', action: 'set-workspace', title: w.workspacePromptTitle,
            description: w.workspacePromptDescription, submitLabel: w.workspaceSubmit,
            fields: [{
              name: 'workspacePath', type: 'text', label: w.workspaceFieldLabel,
              placeholder: snapshot.workspaceExample || 'D:/works/my-project',
              default: snapshot.project?.workspacePath || snapshot.defaultWorkspace || snapshot.workspaceExample || '',
              required: true, maxLength: 500,
            }],
          };
        },
      },
    }),
    'ai-team: dsh-go native panel',
  ));
}
