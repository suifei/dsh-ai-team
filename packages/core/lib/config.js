/** 配置：内置默认值 ← 用户级 ~/.ai-team/config.yaml ← 项目级 <项目>/.ai-team/config.yaml，后者逐项覆盖前者。 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse, parseDocument } from 'yaml';
import { msg, Problem } from './messages.js';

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
function apply(base, input, file, path = '') {
	const wrong = (say, at) => { throw new Problem(msg(say, { file, at })); };
	if (!isMap(input)) wrong('config_shape', path);
	const next = { ...base };
	for (const [key, value] of Object.entries(input)) {
		const at = path ? `${path}.${key}` : key;
		if (path.startsWith('roles.')) {
			if (!ROLE_KEYS.has(key)) wrong('config_unknown', at);
			if (key === 'prompt' && typeof value !== 'string') wrong('config_text', at);
			if (key === 'models' && !(Array.isArray(value) && value.length > 0 && value.every((row) => isMap(row) && typeof row.model === 'string' && (row.provider === undefined || typeof row.provider === 'string')))) wrong('config_models', at);
			next[key] = value;
		} else if (!Object.hasOwn(base, key)) wrong('config_unknown', at);
		else if (isMap(base[key])) next[key] = apply(base[key], value, file, at);
		else if (typeof base[key] === 'string') { if (typeof value !== 'string') wrong('config_text', at); next[key] = value; }
		else if (!Number.isInteger(value) || value < 1) wrong('config_number', at);
		else next[key] = value;
	}
	return next;
}

export const fileIn = (root = homedir()) => join(root, '.ai-team', 'config.yaml');
const reading = (file, say, how) => { try { return how(); } catch (error) { throw new Problem(msg(say, { file, why: error.message.split('\n')[0] })); } };

export function loadConfig(project, home) {
	let config = DEFAULTS;
	for (const file of new Set([fileIn(home), fileIn(project)])) {
		if (!existsSync(file)) continue;
		const text = reading(file, 'config_unreadable', () => readFileSync(file, 'utf8')), input = reading(file, 'config_syntax', () => parse(text));
		if (input !== null) config = apply(config, input, file);                                     // 空文件、只有注释的，等于没写
	}
	return config;
}
/** 把人类选定的主分支写进项目的配置。别的设置和注释都不动。 */
export function chooseMain(project, name) {
	const file = fileIn(project), doc = parseDocument(existsSync(file) ? readFileSync(file, 'utf8') : '');
	doc.set('main', name);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, String(doc));
}
