/** 设置：默认值、两级覆盖、写错了怎么说、怎么把主分支写进去。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chooseMain, DEFAULTS, loadConfig } from '../lib/config.js';
import { Problem } from '../lib/messages.js';

const folder = () => mkdtempSync(join(tmpdir(), 'ai-team-config-')), at = (dir) => join(dir, '.ai-team', 'config.yaml');
const write = (dir, text) => { mkdirSync(join(dir, '.ai-team'), { recursive: true }); writeFileSync(at(dir), text); return dir; };

test('没写设置就用默认值；项目的盖过用户的，一项一项地盖；默认值不会被改掉', () => {
	const home = folder(), root = folder(), before = JSON.stringify(DEFAULTS);
	assert.deepEqual(loadConfig(root, home), { main: '', quota: 3, max_sessions: 8, poll_seconds: 30, lease_minutes: 5, command_minutes: 30, retry_minutes: 10, roles: { pmo: {}, agent: {}, qa: {} } });
	for (const text of ['', '# 只有注释\n', '---\n']) assert.deepEqual(loadConfig(write(root, text), home), DEFAULTS, JSON.stringify(text));
	write(home, 'quota: 2\nretry_minutes: 1\nroles:\n  agent: {models: [{model: 用户的}], prompt: 用户的}\n  qa: {prompt: 严格一点}\n'); write(root, 'main: dev\nretry_minutes: 20\nroles:\n  agent: {models: [{provider: p, model: 弱}, {model: 强}]}\n  pmo: {}\n');
	assert.deepEqual(loadConfig(root, home), { ...DEFAULTS, main: 'dev', quota: 2, retry_minutes: 20, roles: { pmo: {}, agent: { models: [{ provider: 'p', model: '弱' }, { model: '强' }], prompt: '用户的' }, qa: { prompt: '严格一点' } } });
	assert.equal(loadConfig(home, home).quota, 2, '项目就是用户目录的，同一个文件'); assert.equal(JSON.stringify(DEFAULTS), before);
});

test('写错的都报出来，说清是哪个文件、哪一项、应该怎么写', () => {
	const table = [
		['quote: 3', 'config_unknown', 'quote'], ['toString: 3', 'config_unknown', 'toString'], ['constructor: {}', 'config_unknown', 'constructor'], ['roles: {ceo: {}}', 'config_unknown', 'roles.ceo'], ['roles: {agent: {temperature: 1}}', 'config_unknown', 'roles.agent.temperature'],
		['- a', 'config_shape', ''], ['随便一句话', 'config_shape', ''], ['roles: 3', 'config_shape', 'roles'], ['roles: [agent]', 'config_shape', 'roles'], ['roles:', 'config_shape', 'roles'], ['roles: {agent: gpt}', 'config_shape', 'roles.agent'],
		['main: 3', 'config_text', 'main'], ['main:', 'config_text', 'main'], ['roles: {qa: {prompt: 3}}', 'config_text', 'roles.qa.prompt'],
		...['0', '-1', '1.5', '"3"', 'true', '', '[3]'].map((value) => [`quota: ${value}`, 'config_number', 'quota']),
		...['m', '[]', '[m]', '[{provider: p}]', '[{model: 3}]', '[{model: m, provider: 3}]', '[{model: m}, m]', '{model: m}', ''].map((value) => [`roles:\n  agent:\n    models: ${value}`, 'config_models', 'roles.agent.models']),
	];
	for (const [text, say, key] of table) for (const [root, home] of [[write(folder(), text), folder()], [folder(), write(folder(), text)]]) {
		const file = at(existsSync(at(root)) ? root : home);
		assert.throws(() => loadConfig(root, home), (error) => { assert.ok(error instanceof Problem, error.stack); assert.deepEqual(error.what, { say, file, at: key }, text); return true; });
	}
	const bad = write(folder(), 'quota: 2\nmain: [a\n'); assert.throws(() => loadConfig(bad, folder()), (error) => { assert.deepEqual([error.what.say, error.what.file], ['config_syntax', at(bad)]); assert.match(error.what.why, /^[^\n]+ at line \d+, column \d+:$/); return true; });
	const dir = folder(); mkdirSync(at(dir), { recursive: true }); assert.throws(() => loadConfig(dir, folder()), (error) => { assert.equal(error.what.say, 'config_unreadable'); assert.match(error.what.why, /EISDIR/); return true; });
});

test('把主分支写进设置：没有文件就建，有的话别的设置和注释都不动', () => {
	const root = folder(); chooseMain(root, 'dev'); assert.equal(readFileSync(at(root), 'utf8'), 'main: dev\n');
	write(root, '# 我们组的设置\nquota: 2 # 人少\n'); chooseMain(root, 'release/1.0'); assert.equal(readFileSync(at(root), 'utf8'), '# 我们组的设置\nquota: 2 # 人少\nmain: release/1.0\n');
	chooseMain(root, '1.0'); assert.equal(loadConfig(root, folder()).main, '1.0', '像数字的名字也还是文字'); assert.equal(loadConfig(root, folder()).quota, 2);
});
