/**
 * 执行闭环：模型负责解决问题，程序负责控制过程。
 *
 * 量基线 → 开一个短会话改代码 → 程序检查 → 和最佳成果比较：
 *   有改善：保存为新的最佳；没变化：保留现场再试一次，连续两次就退回最佳、换思路；变差：退回最佳。
 *   连续四次没有改善：换更强的模型。没有更强的模型，或试满上限：转 blocked，附完整记录交 PMO。
 * 每次尝试都是新会话，开场内容长度固定，不会越滚越长。最佳成果和计数都在任务库里，重启后接着来。
 */
import { isAbsolute, relative, resolve } from 'node:path';
import { agentBrief, attemptsText, HANDOFF, HANDOFF_BY, replyBrief } from './prompts.js';
import { out } from './repo.js';
import { clip, compare, describe, lostTests } from './score.js';

export const FILE_TOOLS = ['bash', 'pwsh', 'read', 'write', 'edit', 'glob', 'grep', 'skill'];
export const READ_TOOLS = ['bash', 'pwsh', 'read', 'glob', 'grep', 'skill'];
const text = (description) => ({ type: 'string', description });
export const params = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });

/** 会话里禁用 git，也不让碰任务目录以外的项目文件。这能防误操作，防不住蓄意绕过。 */
export function sandbox(root, dir, { readOnly = false } = {}) {
	const slash = (path) => path.replaceAll('\\', '/');
	const [top, here] = [slash(root), slash(dir)];
	return (name, args) => {
		const command = args?.command ?? args?.script, at = args?.workdir;
		if (typeof at === 'string' && here !== top && slash(resolve(dir, at)).startsWith(top) && !slash(resolve(dir, at)).startsWith(here)) return `只能在当前任务目录里操作：${dir}`;
		if (typeof command === 'string') {
			if (/(^|[\s;&|(`"'/\\])git(\.exe)?(?=\s|$|["'`;|&)])/.test(command)) return 'git 命令已禁用。提交、同步、合并都由程序完成，看改动用 diff 工具';
			if (here !== top && slash(command).replaceAll(here, '').includes(top)) return `只能在当前任务目录里操作：${dir}`;
		}
		const path = args?.file_path ?? args?.path;
		if ((name === 'write' || name === 'edit') && typeof path === 'string') {
			if (readOnly) return '这个角色不能修改文件';
			const rel = relative(dir, resolve(dir, path));
			if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return `只能修改当前任务目录里的文件：${dir}`;
		}
		return undefined;
	};
}

/** @returns {Promise<'submitted'|'blocked'|'down'|'paused'|'stale'>} */
export async function solve(kit, agent, id, signal) {
	return kit.hub.need(id).kind === 'reply' ? answer(kit, agent, id, signal) : code(kit, agent, id, signal);
}

const mine = (hub, agent, id, epoch) => {
	const issue = hub.issue(id);
	return issue.owner === agent.name && (issue.status === 'claimed' || issue.status === 'changes_requested') && issue.epoch === epoch ? issue : null;
};

/** 起步用哪一档模型：从最弱的开始，跳过已经证明做不好的。 */
function startTier(hub, models) {
	let tier = 0;
	while (tier < models.length - 1) { const rate = hub.ability(models[tier].model); if (rate === null || rate >= 0.5) break; tier += 1; }
	return tier;
}

async function code(kit, agent, id, signal) {
	const { hub, repo, check, config } = kit, rules = config.loop;
	let issue = hub.need(id);
	const epoch = issue.epoch, dir = await repo.open(id);

	// ---- 开工：保存现场，退回变差的半成品，同步最新主分支，量基线
	// 测试数以主分支为准，不能拿现场当基线：现场可能已经被删过测试。先读数再同步，主分支此刻前进也只会偏宽，不会误判
	const base = { total: hub.get('main_tests') };
	let conflicts = [];
	await repo.commit(dir, `issue ${id}: 保存现场`);
	if (issue.fresh) await repo.restart(dir, id);
	else {
		if (issue.best && issue.best !== await out(dir, 'rev-parse', 'HEAD')) {
			const now = await check(dir, issue, { signal });
			if (compare(now, issue.best_score) === 'worse' || (lostTests(base, now) > 0 && !hub.allowsLostTests(issue))) await repo.reset(dir, issue.best);
		}
		conflicts = await repo.sync(dir, id);
	}
	let score = await check(dir, issue, { conflicts, signal });
	if (!score.pass && score.stage > 0) score = await check(dir, issue, { conflicts, signal, exclusive: true });
	if (signal.aborted || !mine(hub, agent, id, epoch)) return 'stale';
	const started = score;
	const best = { sha: await out(dir, 'rev-parse', 'HEAD'), score };
	const attempts = hub.attempts(id, epoch);
	hub.track(id, { fresh: false, best: best.sha, best_score: score, base_score: issue.base_score ?? score, ...(attempts.length === 0 && issue.tier === 0 ? { tier: startTier(hub, agent.models) } : {}) });

	const keepBest = (sha, value) => { best.sha = sha; best.score = value; hub.track(id, { best: sha, best_score: value }); };
	const stronger = (issue, why) => {
		if (issue.tier + 1 >= agent.models.length) return false;
		hub.track(id, { tier: issue.tier + 1, stall: 0 });
		hub.say(id, '系统', `${why}，换用更强的模型 ${agent.models[issue.tier + 1].model}`);
		return true;
	};
	const stuck = (why) => {
		hub.block(agent.name, id, `${why}\n最佳成果：${describe(best.score)}，已保留在任务分支上。\n尝试记录：\n${attemptsText(hub.attempts(id, epoch))}`);
		return 'blocked';
	};

	for (;;) {
		issue = mine(hub, agent, id, epoch);
		if (signal.aborted || !issue) return 'stale';
		if (hub.paused) return 'paused';
		const tried = hub.attempts(id, epoch);
		if (tried.length >= rules.attempts) return stuck(`已经尝试 ${tried.length} 次，仍没有全部通过。可能任务太大，或要求本身有问题`);
		const spent = hub.spent(id, epoch);
		if (spent >= rules.tokens) return stuck(`这条任务已经用了 ${spent} token，到达上限。说明任务太大或要求不清，需要拆小`);
		if (issue.stall >= rules.escalate) {
			if (!stronger(issue, `连续 ${issue.stall} 次尝试没有改善`)) return stuck(`连续 ${issue.stall} 次尝试没有改善，换过思路，也没有更强的模型可用`);
			continue;
		}
		const mode = issue.stall >= rules.rethink || (issue.stall === 0 && tried.at(-1) && tried.at(-1).tier < issue.tier) ? 'rethink' : 'normal';
		if (mode === 'rethink') await repo.reset(dir, best.sha);
		const from = await out(dir, 'rev-parse', 'HEAD'), before = best.score, model = agent.models[Math.min(issue.tier, agent.models.length - 1)];

		// ---- 一次尝试
		const said = {}, seen = new Map();
		let flat = 0;
		const outside = async () => (await repo.changed(dir, from)).filter((file) => !hub.allowed(hub.issue(id), file));
		/** 量当前内容，决定进退。要扔掉成果之前，先独占重跑一次确认，避免被别的命令干扰而误判。 */
		const measure = async () => {
			await repo.changed(dir, from);
			const tree = await out(dir, 'write-tree');
			let now = seen.get(tree);
			if (!now) {
				now = await check(dir, hub.issue(id), { conflicts, signal });
				if (compare(now, best.score) === 'worse') now = await check(dir, hub.issue(id), { conflicts, signal, exclusive: true });
				if (!signal.aborted) seen.set(tree, now);
			}
			const lost = hub.allowsLostTests(hub.issue(id)) ? 0 : lostTests(base, now);
			return { now, tree, lost, verdict: lost > 0 ? 'worse' : compare(now, best.score) };
		};
		const tools = [
			{ name: 'check', description: '由程序运行构建、测试和验收命令，和最佳成果比较。有改善会自动保存。', parameters: params({}), run: async () => {
				const extra = await outside();
				if (extra.length > 0) return `没有运行。这些文件不在允许的范围里：${extra.join('、')}。确实要改就先用 declare 说明理由，否则改回去。`;
				const { now, lost, verdict } = await measure();
				flat = verdict === 'better' || (now.pass && lost === 0) ? 0 : flat + 1;       // 已经全过就没有可改善的，不能当成原地打转
				if (verdict === 'better') keepBest(await repo.commit(dir, `issue ${id}: ${issue.title}`), now);
				const head = { better: '有改善，已保存为最佳成果', same: '和最佳成果相比没有变化', worse: `比最佳成果差（最佳：${describe(best.score)}）。用 restore_best 退回，再换一个做法` }[verdict];
				if (flat >= rules.flat_checks) return { text: `${describe(now)}。连续 ${flat} 次检查没有改善，这次尝试到此结束。`, end: 'flat' };
				return `${describe(now)}。${lost > 0 ? `测试少了 ${lost} 个，不能算改善。` : ''}${head}。${now.pass && lost === 0 ? '可以调用 finish 了。' : ''}${now.names.length > 0 ? `\n失败项：${now.names.slice(0, 20).join('、')}` : ''}${now.output ? `\n${clip(now.output, 4000)}` : ''}${now.extra ? `\n检查命令还生成或改动了 ${now.extra} 个文件，没有保存：${now.made.join('、')}${now.extra > now.made.length ? ' 等' : ''}。任务确实要交这些内容的，自己运行命令生成后再 check；不需要的不用管。` : ''}`;
			} },
			{ name: 'restore_best', description: '放弃当前改动，回到最佳成果。', parameters: params({}), run: async () => { await repo.commit(dir, `issue ${id}: 退回前的内容`); await repo.reset(dir, best.sha); return `已回到最佳成果：${describe(best.score)}`; } },
			{ name: 'diff', description: '看这条任务相对主分支的全部改动。', parameters: params({}), run: async () => {
				await repo.changed(dir, from);
				const fork = await out(dir, 'merge-base', repo.main, 'HEAD');       // 和分叉点比。和最新主分支比，别人刚合进去的会显示成被删掉
				return clip(await repo.diff(dir, '--cached', fork), 20_000) || '没有改动';
			} },
			{ name: 'main_log', description: '看主分支最近的提交。', parameters: params({}), run: () => repo.log() },
			{ name: 'declare', description: '声明例外并写明理由，QA 会审查。what=path：要改范围外的文件，target 写文件或目录；what=tests：任务确实要求删测试，target 写哪些测试。', parameters: params({ what: { type: 'string', enum: ['path', 'tests'] }, target: text('文件、目录或测试'), reason: text('为什么必须这样') }), run: (args) => { hub.declare(agent.name, id, args); return '已记录'; } },
			{ name: 'finish', description: '这次尝试做完了。程序会再检查一遍，全部通过才会提交给 QA。', parameters: params({ approach: text('用了什么做法，一两句话'), note: text('改动说明和自测结果；返工时逐条回复上一轮的问题') }), run: (args) => { Object.assign(said, args, { finished: true }); return { text: '收到', end: 'done' }; } },
			{ name: 'already_solved', description: '同步主分支后发现别的提交已经解决了这条任务。', parameters: params({ commit: text('主分支上的提交号'), note: text('为什么说已经解决') }), run: async (args) => {
				const sha = await repo.head(args.commit).catch(() => null);
				if (!sha || !await repo.contains(sha)) return '主分支上没有这个提交，请用 main_log 核对';
				Object.assign(said, { solved: sha, note: args.note }); return { text: '收到', end: 'done' };
			} },
			{ name: 'give_up', description: '做不下去。必须写明原因和还缺什么。', parameters: params({ kind: { type: 'string', enum: ['missing', 'hard'], description: 'missing：缺资料、缺权限、要求矛盾，交给 PMO；hard：条件都有，但自己解决不了，换更强的模型接手' }, reason: text('原因，以及需要什么才能继续') }), run: (args) => { if (!args.reason?.trim()) return '必须写原因'; said.gaveUp = args.reason; said.hard = args.kind === 'hard'; return { text: '收到', end: 'done' }; } },
		];
		const session = await kit.session({
			role: 'agent', member: agent.name, kind: 'code', issue: id, title: `#${id} ${issue.title}`, cwd: dir, model, baseTools: FILE_TOOLS, guard: sandbox(repo.root, dir), tools,
			brief: agentBrief({ issue, talk: hub.talk(id), best, files: await repo.touched(from), attempts: tried, mode, conflicts: repo.markers(dir, conflicts), limits: rules }),
			maxSteps: rules.steps, maxContext: rules.context, timeoutMs: config.session_minutes * 60_000, signal, handoff: HANDOFF,
		});
		if (session.handoff) hub.say(id, HANDOFF_BY, session.handoff, agent.name);

		// ---- 收场：先保住现场，再由程序判定
		if (session.ended === 'down') { await repo.commit(dir, `issue ${id}: 保存现场`); return 'down'; }
		if (signal.aborted || !mine(hub, agent, id, epoch)) { await repo.commit(dir, `issue ${id}: 保存现场`); return 'stale'; }
		if (said.gaveUp) {
			if (said.hard && stronger(issue, `没能解决：${clip(said.gaveUp, 500)}`)) { await repo.reset(dir, best.sha); continue; }
			await repo.commit(dir, `issue ${id}: 保存现场`);
			return stuck(said.gaveUp);
		}
		if (said.solved) { hub.submit(agent.name, id, { mode: 'solved', head: said.solved, note: said.note || `已被 ${said.solved.slice(0, 10)} 解决`, epoch }); return 'submitted'; }

		const extra = await outside();
		if (extra.length > 0) await repo.restore(dir, from, extra);
		const { now, lost, verdict } = await measure();
		if (signal.aborted) return 'stale';
		const cut = session.ended === 'steps' || session.ended === 'timeout';       // 没做完就到了上限，不等于做法不对
		const approach = said.approach || clip(session.text, 300) || null;
		const sha = await repo.commit(dir, `issue ${id}: ${issue.title}`);
		const limit = session.ended === 'timeout' ? '会话到了时间上限' : session.steps >= rules.steps ? `会话到了 ${rules.steps} 步上限` : rules.context > 0 ? '会话的上下文到了上限' : '会话的上下文或单次输出到了模型的上限';
		const remark = [extra.length > 0 ? `范围外的改动已还原：${extra.join('、')}` : '', lost > 0 ? `测试少了 ${lost} 个` : '', session.ended === 'error' ? `会话出错：${clip(session.error, 200)}` : '',
			cut ? `${limit}，没做完就结束了` : '', session.handoff ? '留下了交接笔记' : '', sha === from ? '没有留下任何改动' : ''].filter(Boolean).join('；');
		const log = (value, sha, after = now, more = '') => hub.recordAttempt({ issue: id, epoch, tier: issue.tier, model: model?.model, approach, verdict: value, before, after, sha, note: [more, remark].filter(Boolean).join('；') });
		await repo.keep(id, `${epoch}-${tried.length + 1}`, sha);

		const done = now.pass && lost === 0 && (!cut || !started.pass);              // 检查本来就全过时，没做完的不能当成做完
		if (done && (await repo.touched(sha)).length > 0) {
			keepBest(sha, now);
			log('solved', sha);
			hub.submit(agent.name, id, { mode: 'code', head: sha, note: said.note || approach || '已完成', epoch });
			return 'submitted';
		}
		const improved = compare(best.score, before) === 'better';                   // 途中保存过更好的成果，也算有改善
		if (verdict === 'worse') {
			await repo.reset(dir, best.sha);
			if (improved) log('better', best.sha, best.score, `最后的改动变差（${describe(now)}），已退回途中保存的最佳成果`);
			else log('worse', sha);
			hub.track(id, { stall: improved ? 0 : issue.stall + 1 });
		} else if (verdict === 'better' || improved) { keepBest(sha, now); log('better', sha); hub.track(id, { stall: 0 }); }
		else { if (cut) keepBest(sha, now); log('same', sha); if (!cut) hub.track(id, { stall: issue.stall + 1 }); }
	}
}

/** 非编程任务：产物是写进任务的答复，没有分支和合并。 */
async function answer(kit, agent, id, signal) {
	const { hub, repo, config } = kit, epoch = hub.need(id).epoch;
	for (;;) {
		const issue = mine(hub, agent, id, epoch);
		if (signal.aborted || !issue) return 'stale';
		if (hub.paused) return 'paused';
		const said = {}, model = agent.models[Math.min(issue.tier, agent.models.length - 1)];
		const session = await repo.temp(repo.main, (dir) => kit.session({
			role: 'agent', member: agent.name, kind: 'reply', issue: id, title: `#${id} ${issue.title}`, cwd: dir, model, baseTools: [...READ_TOOLS, 'web_search', 'web_fetch'], guard: sandbox(repo.root, dir, { readOnly: true }),
			brief: replyBrief({ issue, talk: hub.talk(id) }), maxSteps: config.loop.steps, timeoutMs: config.session_minutes * 60_000, signal, handoff: HANDOFF,
			tools: [
				{ name: 'answer', description: '交回这条任务的答复。', parameters: params({ text: text('完整答复') }), run: (args) => { if (!args.text?.trim()) return '答复不能为空'; said.text = args.text; return { text: '收到', end: 'done' }; } },
				{ name: 'give_up', description: '做不下去，写明原因和还缺什么。', parameters: params({ reason: text('原因') }), run: (args) => { if (!args.reason?.trim()) return '必须写原因'; said.gaveUp = args.reason; return { text: '收到', end: 'done' }; } },
			],
		}));
		if (session.handoff) hub.say(id, HANDOFF_BY, session.handoff, agent.name);
		if (session.ended === 'down') return 'down';
		if (signal.aborted || !mine(hub, agent, id, epoch)) return 'stale';
		if (said.gaveUp) { hub.block(agent.name, id, said.gaveUp); return 'blocked'; }
		if (said.text) { hub.submit(agent.name, id, { mode: 'reply', head: said.text, note: '已答复', epoch }); return 'submitted'; }
		hub.recordAttempt({ issue: id, epoch, tier: issue.tier, model: model?.model, approach: clip(session.text, 300), verdict: 'same', note: '没有交回答复' });
		if (hub.attempts(id, epoch).length >= config.loop.rethink) { hub.block(agent.name, id, `会话 ${config.loop.rethink} 次结束都没有交回答复`); return 'blocked'; }
	}
}
