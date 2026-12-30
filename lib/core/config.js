/** 配置：内置默认值 ← 用户级 ~/.ai-team/config.yaml ← 项目级 <项目>/.ai-team/config.yaml，后者逐项覆盖前者。 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';

export const DEFAULTS = Object.freeze({
	main: '',               // 主分支。留空就按 git 的默认分支识别
	quota: 3,               // 每个 Agent 开发中加待返工的任务上限
	max_sessions: 8,        // 同时运行的模型会话总数
	poll_seconds: 30,       // 空闲轮询间隔
	lease_minutes: 5,       // Agent 失联多久后任务退回 open
	session_minutes: 120,   // Agent、PMO 单次会话上限
	review_minutes: 60,     // QA 审查超时
	command_minutes: 30,    // 单条项目命令超时
	retry_minutes: 10,      // 模型服务故障后多久重试
	max_tries: 3,           // 审查没有结论时的重投上限
	max_round: 4,           // QA 打回上限
	max_reopen: 3,          // PMO 重开同一条卡住任务的上限，之后由人类决定
	remind_extra: 10,       // 一个目标每补充这么多轮，提醒一次人类
	max_extra: 255,         // 一个目标的补充轮次上限
	loop: Object.freeze({
		steps: 40,          // 一次尝试最多调用多少次模型
		context: 0,         // 0 是不限，由宿主按模型窗口管理。想省 token 可以设一个数：上下文超过它就收场，写下交接笔记换新会话
		tokens: 2_000_000,  // 一条任务累计用量上限，到了转 blocked，由 PMO 拆小或改要求
		flat_checks: 4,     // 一次尝试里连续多少次检查没有改善就提前结束
		rethink: 2,         // 连续多少次尝试没有改善就换思路
		escalate: 4,        // 连续多少次尝试没有改善就升级模型
		attempts: 12,       // 一条任务最多尝试多少次
	}),
	roles: Object.freeze({ pmo: Object.freeze({}), agent: Object.freeze({}), qa: Object.freeze({}) }),
});

const isMap = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const ROLE_KEYS = new Set(['models', 'prompt']);

/** 写错的配置必须报出来，不能悄悄忽略，否则用户以为改了其实没生效。 */
function apply(base, input, where, path = '') {
	if (!isMap(input)) throw new Error(`${where}：${path || '顶层'}必须是键值对`);
	const next = { ...base };
	for (const [key, value] of Object.entries(input)) {
		const at = path ? `${path}.${key}` : key;
		if (path.startsWith('roles.')) {
			if (!ROLE_KEYS.has(key)) throw new Error(`${where}：不认识的配置项 ${at}`);
			if (key === 'prompt' && typeof value !== 'string') throw new Error(`${where}：${at} 必须是文字`);
			if (key === 'models' && !(Array.isArray(value) && value.length > 0 && value.every((row) => isMap(row) && typeof row.provider === 'string' && typeof row.model === 'string'))) {
				throw new Error(`${where}：${at} 必须是列表，每项写明 provider 和 model，从弱到强排列`);
			}
			next[key] = value;
		} else if (!(key in base)) throw new Error(`${where}：不认识的配置项 ${at}`);
		else if (isMap(base[key])) next[key] = apply(base[key], value, where, at);
		else if (typeof base[key] === 'string') { if (typeof value !== 'string') throw new Error(`${where}：${at} 必须是文字`); next[key] = value; }
		else if (at === 'loop.context' && value === 0) next[key] = 0;
		else if (!Number.isInteger(value) || value < 1) throw new Error(`${where}：${at} 必须是正整数`);
		else next[key] = value;
	}
	return next;
}

export function loadConfig(project, home = homedir()) {
	let config = DEFAULTS;
	for (const root of new Set([home, project])) {
		const file = join(root, '.ai-team', 'config.yaml');
		if (!existsSync(file)) continue;
		const input = parse(readFileSync(file, 'utf8'));
		if (input !== null && input !== undefined) config = apply(config, input, file);
	}
	return config;
}
