/** 配置：内置默认值 ← 用户级 ~/.ai-team/config.yaml ← 项目级 <项目>/.ai-team/config.yaml，后者逐项覆盖前者。 */
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parse } from 'yaml';

// 这里只放程序运转要用的数。不放“做到多少次、多少步、多少用量、多长时间就停”的限制：程序不替模型喊停。
export const DEFAULTS = Object.freeze({
	main: '',               // 主分支。留空就按 git 的默认分支识别
	quota: 3,               // 每个 Agent 同时在手的任务数
	max_sessions: 8,        // 同时运行的模型会话总数
	poll_seconds: 30,       // 空闲轮询间隔
	lease_minutes: 5,       // Agent 失联多久后任务退回 open
	command_minutes: 30,    // 单条项目命令超时。命令是程序在跑，挂住了没有别人能停它
	retry_minutes: 10,      // 模型服务故障后多久重试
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
