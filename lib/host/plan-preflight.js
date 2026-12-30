import { accessSync, constants, realpathSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { probeGitWorkspace } from './git-status.js';
import { ERRORS, fail } from '../domain/errors.js';
import { teamRoles } from '../domain/policy.js';
import { availableEngineer, freeForWork, isEngineer, memberSpecialty, specialtyLabels, workSpecialty } from '../domain/work-matching.js';
export { availableEngineer, isEngineer };
import { TASK_TEXT_LIMIT } from '../domain/task.js';
import { canSkipDecomposition, implementationTarget } from './delivery-progress.js';

// 只在本次交办可唯一定位时采用其约束。不能把最近一条消息猜作计划来源。
function planRequest(events, projectId, refs) {
	if (!Array.isArray(refs) || refs.length !== 1) return;
	const event = events.findLast(e => e.projectId === projectId && e.type === 'stream/posted');
	const request = event?.payload;
	if (event?.id === refs[0] && event?.actor?.kind === 'human' && request.kind === 'human_message'
		&& !request.adjustPlan && !request.parentEventId && !request.taskIds?.length) return request;
}

const separate = /拆(?:成|为|分|卡)|分(?:开|步|阶段|卡|工)|分别(?:由|交|让|给|安排|指派|负责|执行|完成|处理|建|开|验收|提交|实现|修复)|独立(?:交付|建卡|步骤)|多(?:个|张|步)|[二两三四五六七八九十\d]\s*(?:张|步|个任务|名成员|个人)|并行|先等|里程碑|\b(?:separate|split|stages?|phases?|parallel|milestones?)\b/i;
const repair = /修复|修正|\bfix\b/i;
const supporting = /^(?:复现|定位|排查|诊断|回归|复验|验证|测试|验收|核对|汇报|汇总|总结|同步结果|独立(?:验收|复验|复核)|(?:运行|跑|补充?|新增)(?:回归|单元)?测试|reproduce\b|diagnose\b|test\b|verify\b|report\b)/i;
const additionalOutput = /另行|单独|新增(?!回归测试|单元测试|测试)|生成|交付物|文档|报告文件|脚本|清单文件|迁移|改造|重构|部署|发布|上线|推送|人工验收|手动验收|\b(?:document|generate|script|migrate|refactor|deploy|publish|push)\b/i;

// An explicit file and a test don't establish that a change is local or reversible.
// Apply the same veto before bypassing the owner and before merging a proposed plan.
export function needsPlanning(text) {
	return /权限|鉴权|认证|授权|凭据|密钥|密码|令牌|登录|隐私|脱敏|敏感|加密|签名|安全|支付|扣款|生产环境|数据库|迁移|回滚|清空|删除|不可逆|审批|人工|等我|确认后|多人|各自|不同成员/i.test(text)
		|| /(?:^|[^a-z0-9])(?:auth(?:n|z|entication|orization)?|oauth|acl|permissions?|credentials?|secrets?|passwords?|tokens?|privacy|redact(?:ion)?|security|crypto|signing|payments?|billing|database|migrations?|rollback|production|irreversible|approval|destructive|delete|drop|purge|wipe|truncate|sudo)(?=$|[^a-z0-9])/i.test(text);
}

// A clean baseline, a small bounded transformation and an exact regression
// command permit a shorter handoff. Any ambiguity keeps the full inspection.
export function boundedRepair(repair) {
	const { body, payload: { writeScopes } } = repair;
	const test = writeScopes.find(p => p !== repair.target);
	const runs = [...body.matchAll(/\bnode\s+--test\s+([\w./-]+)(?=$|[\s。，；,;！!])/g)];
	return !!test && runs.length === 1 && runs[0][1] === test &&
		/(?:只改|仅改|只修改|仅修改|only (?:edit|change|modify))/i.test(body) &&
		/(?:补(?:充)?(?:回归|测试|单测)|add (?:regression )?tests?)/i.test(body);
}

export function repairDepth(repair, bounded) {
	const { body, bytes, payload: { writeScopes } } = repair;
	if (!bounded || bytes > 8192 || body.length > 400 || writeScopes.length !== 2) return 'checked';
	if (/解析|语法|嵌套|转义|协议|并发|跨行|异步|持久化|兼容性|状态机|缓存|路由|序列化|重试|parse|markdown|concurren|async|protocol|persist|schema|cache|parser/i.test(body)) return 'checked';
	return /格式|显示|文案|空白|空格|大小写|排序|换行|截断|舍入|format|display|whitespace|trimm?ing|rounding/i.test(body) ? 'focused' : 'checked';
}

// 仅从分类用的临时文本去掉明确禁止发布的短语，保留原文和所有其他限制。
function repairScope(text) {
	return text.replace(/(?:不要|不得|禁止|无需|不)(?:进行)?(?:提交|推送|发布|部署|上线)(?:(?:或|和|、)(?:提交|推送|发布|部署|上线))*/g, '')
		.replace(/\b(?:do not|don't|no|without) (?:commit|push|publish|deploy)(?: (?:or|and) (?:commit|push|publish|deploy))*\b/gi, '');
}

// 只接受一处生产文件和至多一处同名测试，不把任意 tests/ 目录当作同一目标。
function repairTarget(body, scope, writes) {
	const paths = [...new Set(scope.match(/[\p{L}\p{N}_./\\:*?~-]+\.[a-z]+\b/giu))];
	if (paths.length > 2) return;
	const test = paths.find(path => /(?:^|\/)(?:test_[\w.-]+|[\w.-]+(?:\.test|\.spec|_test))\.[a-z]+$/i.test(path));
	if (test) {
		if (!/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/.test(test)) return;
		const main = paths.find(path => path !== test);
		const stem = path => path.split('/').at(-1).replace(/\.[a-z]+$/i, '');
		if (!main || test.split('.').at(-1) !== main.split('.').at(-1)
			|| stem(test).replace(/^test_|(?:\.test|\.spec|_test)$/gi, '') !== stem(main)) return;
		scope = scope.replaceAll(test, '');
		body = body.replaceAll(test, '');
	}
	const target = implementationTarget(body, scope);
	if (canSkipDecomposition(body, scope, target, writes.length ? writes.filter(p => p !== test) : undefined)) return target;
}

// 不改变已有执行人或写入范围。仅合并同一目标下一个修复步骤和无独立产物的辅助步骤。
function oneRepair(state, project, request, commands, inTurn) {
	if (commands.length < 2 || project.autoReview === false || project.pmoAuto === false || request.attachments?.length
		|| request.mentions?.length || !repair.test(request.body) || separate.test(request.body)) return;
	const steps = commands.map(c => c.payload);
	if (commands.some(c => c.goalPath !== commands[0].goalPath)
		|| steps.some(s => s.irreversible || typeof s.title !== 'string' || !s.title.trim() || s.title.length > 200
			|| typeof s.resultDefinition !== 'string' || !s.resultDefinition.trim()
			|| (s.qaChecklist !== undefined && (!Array.isArray(s.qaChecklist) || s.qaChecklist.some(q => typeof q !== 'string' || !q.trim())))
			|| (s.qaRequired && !s.qaChecklist?.length))) return;
	const work = steps.filter(s => repair.test(s.title) && !supporting.test(s.title));
	if (work.length !== 1) return;
	const [step] = work;
	const { developers, qas } = teamRoles(state);
	const available = m => freeForWork(state, m, inTurn);
	if (!developers.some(m => m.id === step.assigneeId && isEngineer(m) && available(m)) || !qas.some(available)) return;
	const other = steps.filter(s => s !== step);
	if (other.some(s => !supporting.test(s.title) || (s.writeScopes?.length && s.assigneeId !== step.assigneeId))) return;
	const writes = [...new Set(steps.flatMap(s => s.writeScopes ?? []))];
	const scope = repairScope([request.body, commands[0].goalPath.title, ...writes,
		...steps.flatMap(s => [s.title, s.resultDefinition, ...(s.qaChecklist ?? [])])].join('\n'));
	if (scope.length > TASK_TEXT_LIMIT || additionalOutput.test(scope) || needsPlanning(scope)) return;
	const target = repairTarget(repairScope(request.body), scope, writes);
	if (!target || (step.writeScopes && !step.writeScopes.includes(target))
		|| (!step.writeScopes?.length && ![step.title, step.resultDefinition].some(t => t.includes(target)))) return;

	const checks = new Set(steps.flatMap(s => s.qaChecklist ?? []));
	for (const s of other) checks.add(s.title + '：' + s.resultDefinition);
	if (checks.size > 12) return;
	const resultDefinition = steps.map(s => s === step ? s.resultDefinition : s.title + '：' + s.resultDefinition).join('\n');
	return { ...commands[steps.indexOf(step)], after: [], payload: {
		...step, resultDefinition, writeScopes: writes, qaRequired: true, qaChecklist: [...checks],
	} };
}

// 描述命令、准备材料、演练及核对已有回执不等于执行远端变更。
function requiresExternalAction(text) {
	return text.split(/[，,。；;！!\n]/u).some(clause => {
		if (/不(?:要|得|用|需|执行|推送|部署|发布)|无需|禁止|只读|模拟|演练|示例|说明|文档|方案|脚本|教程|草稿|日志|排查|失败|问题|修复|dry.run|\b(?:no|not|never|without|example|docs?|explain|script|prepare|inspect|how to)\b/i.test(clause)) return false;
		return /^(?:请|继续|实际|直接|执行|并|再|然后|立即|完成|(?:please|run|execute)\s+)*\s*(?:推送(?:分支|代码|到远端|至远端)|部署到生产|生产部署|正式上线|发布到生产|发布到\s*npm|git\s+push\b|npm\s+publish\b|deploy\s+to\s+production\b)(?!\s*(?:命令|日志|回执|检查|验证|配置|策略|说明|教程|流程))/i.test(clause.trim());
	});
}

const handoff = '成员不得自行 git push。先备好操作步骤，核对授权和工具权限。无法执行时用 askHuman 带 taskId、decisionType=human 请求用户实际操作并提供可核验回执，不索取密钥，不把批准当作成功。';

export function checkWorkRole(task, member, step) {
	const required = workSpecialty(task);
	if (!required || !member) return;
	const actual = memberSpecialty(member);
	// A custom or multi-skilled role is not evidence of a mismatch. Automatic
	// selection still requires a positive match before picking anyone.
	if (actual === required || (!actual && member.role !== '执行' && member.talent !== 'executor')) return;
	const subject = step ? '第 ' + step + ' 步' : '本卡';
	fail(ERRORS.NOT_ELIGIBLE, subject + '需要' + specialtyLabels[required] + '岗位。用 team members 核对分工，缺少合适成员时请用户明确安排。',
		{ details: { ...(step && {step}), requires: required, memberId: member.id } });
}

/** 在暂存前一次检查，不探测远端、不启动成员，也不改写用户交办。 */
export function preflightPlan({ state, project, projectId, events, originRefs, commands, inTurn }) {
	const request = planRequest(events, projectId, originRefs);
	// Human-authored plans bypass this preflight. Never silently substitute
	// another person in the lead's plan, especially for a dependent step.
	for (const [i, { payload: step }] of commands.entries()) {
		const member = state.members[step.assigneeId];
		if (!request?.mentions?.includes(step.assigneeId)) checkWorkRole(step, member, i+1);
	}
	if (!request) return { commands };
	if (!request.attachments?.length && /^(?:请|必须|先|需要|仅)*(?:根据|使用|读取|处理|提取|分析|核对)(?:本条消息|这条消息|本次)(?:中|里)?(?:提供|附带|上传)?的?附件/.test(request.body)) {
		fail(ERRORS.NOT_READY, '本条交办没有附上指定附件。请先核对已有资料，仍缺输入时用 askHuman、decisionType=human 请用户补充附件或可访问的位置，再提交计划。', { details: { missing: 'attachment' } });
	}
	let needsWorkspace = false;
	let external = false;
	for (const [i, { payload: step }] of commands.entries()) {
		const text = [step.title, step.resultDefinition].join('\n');
		if ((step.writeScopes?.length || /\.[a-z]+\b/i.test(step.title)) && /^(?:修复|修改|写入|编辑|重构|(?:fix|edit|patch|write|refactor)\b)/i.test(step.title)) needsWorkspace = true;
		if (!requiresExternalAction(text)) continue;
		if (step.irreversible !== true) fail(ERRORS.INVALID_ARGUMENT,
			'第 ' + (i + 1) + ' 步涉及真实外部操作。请将该步标为 irreversible=true，保留人工确认。' + handoff,
			{ details: { step: i + 1, requires: 'irreversible' } });
		external = true;
		if (typeof step.resultDefinition === 'string' && step.resultDefinition.trim()) step.resultDefinition += '\n' + handoff;
	}
	if (needsWorkspace) {
		try {
			if (!statSync(project.workspacePath).isDirectory()) throw new Error();
			accessSync(project.workspacePath, constants.R_OK | constants.X_OK);
		} catch {
			fail(ERRORS.NOT_READY, '本地修改需要可访问的项目工作目录。请用 askHuman、decisionType=human 请用户在项目设置选择有效目录并检查访问权限，再提交计划。', { details: { missing: 'workspace' } });
		}
	}
	if (external) return { commands, planNote: handoff };
	const single = oneRepair(state, project, request, commands, inTurn);
	return single ? { commands: [single], planNote: '同一修复只派一张卡，复现、测试及汇报要求已合入原执行步骤，交单后由独立 QA 验收。' } : { commands };
}

// Carry the complete request into both execution and independent review.
export function directRepair(state, project, request, inTurn) {
	const body = request?.body;
	if (!project?.workspacePath || project.blueprint || project.status !== 'active' || project.runState === 'stopped'
		|| project.pmoAuto === false || project.autoReview === false || state.goalPlanLocked
		|| request?.kind !== 'human_message' || request.parentEventId || request.taskIds?.length
		|| request.adjustPlan || request.attachments?.length || request.mentions?.length
		|| typeof body !== 'string' || body.length > 1200 || !/^(?:请\s*)?(?:修复|修正|fix\s)/i.test(body)) return;
	const scope = repairScope(body);
	if (separate.test(scope) || additionalOutput.test(scope) || needsPlanning(scope)
		|| /[?？]|是否|能否|怎么|如何|先别|只看|暂缓|暂停|征求|等我|如果|需要确认|不要动|指定|交给|由.+负责|外部|远端|生产环境|授权|密钥|提交|上传|联网|安装|附件|\b(?:if|ask|only explain|commit|install|upload|remote|credentials?)\b/i.test(scope)) return;
	const paths = [...new Set(scope.match(/[\p{L}\p{N}_./\\:*?~-]+\.[a-z]+\b/giu))];
	const target = repairTarget(scope, scope, paths);
	if (!target || paths.some(p => !/^[\w-][\w.-]*(?:\/[\w-][\w.-]*)*$/.test(p))) return;
	const engineer = availableEngineer(state, inTurn, target);
	if (!engineer || inTurn?.(state.members[project.ownerMemberId]?.sessionId)) return;
	let bytes = 0;
	try {
		const root = realpathSync(project.workspacePath);
		for (const p of paths) {
			const file = resolve(root, p);
			if (realpathSync(file) !== file) return;
			const stat = statSync(file);
			if (!stat.isFile()) return;
			bytes += stat.size;
			accessSync(file, constants.R_OK | constants.W_OK);
		}
	} catch { return; }
	const title = body.split(/[。\n]/)[0].slice(0, 180);
	return { target, body, bytes, payload: { title, resultDefinition: body, assigneeId: engineer.id, writeScopes: paths,
		qaRequired: true, qaChecklist: ['按原始需求独立验证修复和兼容行为，复跑相关测试并核对修改范围。'] } };
}

export async function includeBaseline(workspacePath, step) {
	const baseline = await probeGitWorkspace(workspacePath, { baselineOnly: true });
	const note = baseline.ready
		? '开工基线 ' + baseline.head + '。交单和验收时对照该提交核对修改范围，包含未跟踪文件。'
		: '没有可直接比对的干净 Git 基线。动手前先保留可复核的变更前文件清单和指纹，交单附前后差异。无法取证时先用 askHuman 说明缺口，不要初始化仓库或覆盖已有改动。';
	if (step.resultDefinition.length + note.length + 1 <= TASK_TEXT_LIMIT) step.resultDefinition += '\n' + note;
	return baseline.ready ? baseline.head : undefined;
}
