/**
 * Bridge-free Wenyuan status for DSH hosts.
 *
 * The same read-only snapshot feeds two native surfaces available over
 * ds-harness-remote: the `/ai-team 概览` command text and the
 * `wenyuan_overview` tool's DSH Go tool card. The snapshot is a projection of
 * the existing service.bootstrap() read model; it never dispatches commands.
 */

const TASK_ORDER = { in_progress: 0, pending_acceptance: 1, pending: 2, done: 3, cancelled: 4 };
const CARD_TASK_LIMIT = 5;
const TOOL_CARD_MAX_BYTES = 8 * 1024;
const clip = (value, limit) => [...String(value ?? '')].slice(0, limit).join('');
const flat = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

const EMPTY_COUNTS = () => ({ pending: 0, in_progress: 0, pending_acceptance: 0, done: 0, cancelled: 0, total: 0 });

function unavailable(message) {
  return { ok: false, error: { code: 'E_NOT_READY', message } };
}

/**
 * Pure projection over the already-published bootstrap read model. No new
 * ledger, no writes and no workspace path (the tool call may be persisted).
 */
export function wenyuanOverviewSnapshot(booted) {
  if (!booted || typeof booted.service?.bootstrap !== 'function') {
    return unavailable('文渊阁正在载入，请稍后再查看。');
  }
  let data;
  try {
    data = booted.service.bootstrap(booted.activeProjectId ?? booted.runtime?.id);
  } catch {
    return unavailable('文渊阁暂时无法读取当前项目，请稍后重试。');
  }
  const counts = EMPTY_COUNTS();
  if (!data?.project) {
    return { ok: true, project: null, counts, team: { total: 0, working: 0 }, blocked: 0, inbox: { total: 0, unread: 0 }, tasks: [] };
  }
  const tasks = Array.isArray(data.tasks) ? data.tasks : [];
  const liveTasks = tasks.filter((task) => task?.tombstone !== true && task?.status !== 'deleted');
  for (const task of liveTasks) if (Object.hasOwn(TASK_ORDER, task?.status)) counts[task.status] += 1;
  counts.total = liveTasks.filter((task) => task?.status !== 'cancelled').length;
  const activeTasks = liveTasks
    .filter((task) => ['pending', 'in_progress', 'pending_acceptance'].includes(task?.status))
    .sort((left, right) => (TASK_ORDER[left.status] ?? 9) - (TASK_ORDER[right.status] ?? 9));
  const agents = (Array.isArray(data.members) ? data.members : [])
    .filter((member) => member?.kind === 'agent' && member.status !== 'retired');
  const inbox = Array.isArray(data.inbox) ? data.inbox : [];
  const project = data.project;
  return {
    ok: true,
    project: {
      id: project.id ?? '',
      name: clip(flat(project.name ?? project.id), 80),
      goal: clip(flat(project.goal), 240),
      runState: project.runState ?? 'running',
      ...(data.core ? { core: true } : { pmoAuto: project.pmoAuto !== false }),
    },
    counts,
    team: {
      total: agents.length,
      working: agents.filter((member) => member.working === true).length,
    },
    blocked: activeTasks.filter((task) => task.blocked === true || task.work?.state === 'blocked').length,
    inbox: { total: inbox.length, unread: inbox.filter((item) => item?.state === 'unread').length },
    tasks: activeTasks.slice(0, CARD_TASK_LIMIT).map((task) => ({
      id: String(task.id ?? ''),
      number: Number.isFinite(task.number) || (data.core && typeof task.number === 'string') ? task.number : null,
      ...(task.work ? { work: task.work.state } : {}),
      title: clip(flat(task.title) || '未命名任务', 96),
      status: String(task.status ?? ''),
      assignee: clip(flat(task.assignee), 32),
      blocked: task.blocked === true || task.work?.state === 'blocked',
    })),
  };
}

function statusLabel(status, work) {
  const state = { blocked: '卡住了', planned: '计划中', left: '升级前没做完', merging: '正在合并', changes_requested: '返工中' };
  if (Object.hasOwn(state, work)) return state[work];
  return ({ pending: '待领取', in_progress: '进行中', pending_acceptance: '待验收', done: '已完成', cancelled: '已取消' })[status] ?? status ?? '未知状态';
}

/** Plain text for `/ai-team 概览`; works in every DSH client and over Remote. */
export function formatWenyuanOverview(snapshot) {
  if (!snapshot?.ok) return snapshot?.error?.message ?? '文渊阁暂时无法读取当前项目。';
  if (!snapshot.project) return '文渊阁 · 还没有项目。可在工作台建队，或发送 /ai-team 建队 <目标>。';
  const { project, counts, team, inbox } = snapshot;
  const lines = [
    `文渊阁 · ${project.name}`,
    `目标：${project.goal || '未填写'}`,
    `状态：${project.runState === 'stopped' ? '已暂停' : '运行中'} · ${project.core ? '负责人协调' : `自动调度${project.pmoAuto ? '开启' : '关闭'}`}`,
    `任务：共 ${counts.total} 项 · 待领取 ${counts.pending} · 进行中 ${counts.in_progress} · 待验收 ${counts.pending_acceptance} · 已完成 ${counts.done}`,
    `团队：${team.total} 人 · ${team.working} 人正在执行 · 受阻任务 ${snapshot.blocked} 项`,
    `收件箱：${inbox.total} 条 · 未读 ${inbox.unread} 条`,
  ];
  if (snapshot.tasks.length > 0) {
    lines.push('当前任务：');
    for (const task of snapshot.tasks) {
      lines.push(`- ${task.number === null ? '' : `#${task.number} `}${task.title}（${statusLabel(task.status, task.work)}${task.assignee ? ` · ${task.assignee}` : ' · 未指派'}${task.blocked ? ' · 受阻' : ''}）`);
    }
  } else lines.push('当前没有进行中的任务。');
  lines.push('只读摘要；完整看板请在 DSH Web 打开文渊阁。');
  return lines.join('\n');
}

/** Read-only DSH Go tool card. Only v1 components are used so old apps degrade safely. */
export function wenyuanOverviewCard(snapshot) {
  if (!snapshot?.ok) return null;
  if (!snapshot.project) {
    return {
      type: 'stack',
      title: '文渊阁 · 尚无项目',
      children: [{ type: 'text', text: '当前还没有项目。可打开 DSH Web 文渊阁，或在会话中发送 /ai-team 建队 <目标>。', tone: 'muted' }],
    };
  }
  const { project, counts, team, inbox, tasks } = snapshot;
  const metrics = [
    { type: 'metric', label: '进行中', value: counts.in_progress, ...(counts.in_progress > 0 ? { tone: 'info' } : {}) },
    { type: 'metric', label: '待验收', value: counts.pending_acceptance, ...(counts.pending_acceptance > 0 ? { tone: 'warn' } : {}) },
    { type: 'metric', label: '待领取', value: counts.pending },
    { type: 'metric', label: '已完成', value: counts.done, ...(counts.done > 0 ? { tone: 'good' } : {}) },
  ];
  const children = [];
  if (project.goal) children.push({ type: 'text', text: `目标：${project.goal}`, tone: 'muted' });
  children.push({ type: 'row', children: metrics });
  children.push({
    type: 'keyValue',
    items: [
      ['团队', `${team.total} 人 · ${team.working} 人正在执行`],
      ['收件箱', `${inbox.unread} 未读 / ${inbox.total} 条`],
      ['受阻任务', `${snapshot.blocked} 项`],
      project.core ? ['协调方式', '负责人协调'] : ['自动调度', project.pmoAuto ? '开启' : '关闭'],
    ],
  });
  if (tasks.length > 0) {
    children.push({
      type: 'list',
      items: tasks.map((task) => ({
        title: `${task.number === null ? '' : `#${task.number} `}${task.title}`,
        subtitle: `${statusLabel(task.status, task.work)} · ${task.assignee || '未指派'}${task.blocked ? ' · 受阻' : ''}`,
      })),
    });
    if (counts.pending + counts.in_progress + counts.pending_acceptance > tasks.length) {
      children.push({ type: 'text', text: `仅显示前 ${tasks.length} 项未完成任务；共 ${counts.total} 项任务。`, tone: 'muted' });
    }
  } else children.push({ type: 'callout', tone: 'info', text: '当前没有进行中的任务。' });
  children.push({ type: 'text', text: '只读概览 · 完整工作台请打开文渊阁网页；修改请用工作台或 /ai-team 命令。', tone: 'muted' });
  return {
    type: 'stack',
    title: `文渊阁 · ${project.name} · ${counts.in_progress} 进行中 / ${counts.pending} 待领取`,
    children,
  };
}

/**
 * The same defensive boundary as @dsh-go/plugin-kit toolCard(): invalid,
 * non-lossless or oversized views degrade to the ordinary tool row instead of
 * failing the tool call. presentationMeta must never throw.
 */
export function toolCard(build, maxBytes = TOOL_CARD_MAX_BYTES) {
  return (args, value) => {
    try {
      const view = build(args, value);
      if (!view) return {};
      const text = JSON.stringify(view);
      if (typeof text !== 'string' || Buffer.byteLength(text, 'utf8') > maxBytes) return {};
      return { 'dsh-go/view': JSON.parse(text) };
    } catch {
      return {};
    }
  };
}

/**
 * Model-callable read-only overview. Unlike the member-facing `team` tool,
 * the Human root session can call this; it only projects bootstrap().
 */
export function createWenyuanOverviewTool({ readBooted, diag } = {}) {
  return {
    name: 'wenyuan_overview',
    description: 'Read-only Wenyuan Pavilion overview. Call when the user asks about the current project, team, board, progress, active tasks or inbox summary. Returns a compact snapshot and renders a read-only native card in DSH Go. Never changes project, task or member state.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value) }];
      },
      presentationMeta: toolCard((_args, value) => wenyuanOverviewCard(value)),
    },
    async execute(_args, exec) {
      if (exec?.signal?.aborted) return unavailable('这次概览读取已取消。');
      let value;
      try {
        value = wenyuanOverviewSnapshot(readBooted?.());
      } catch (error) {
        value = unavailable('文渊阁暂时无法读取当前项目，请稍后重试。');
        diag?.append?.({ ev: 'overview.read.fail', message: error?.message ?? String(error) });
      }
      diag?.append?.({ ev: 'overview.read', ok: value.ok, projectId: value.project?.id ?? null });
      return value;
    },
  };
}
