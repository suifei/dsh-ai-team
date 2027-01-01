/** 自带的最小宿主从命令行真的跑一遍：另起一个进程，模型服务是假的，git、任务库、工具、网络都是真的。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { modelServer } from '../contract/index.js';
import { BASE, COMMANDS, git, leaf, most, put, repo, WAIT } from './kit.js';

const MAIN = fileURLToPath(new URL('../examples/terminal/main.js', import.meta.url)), textOf = ({ content }) => typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('');
/** 按剧本回答的模型。看工具认出自己是谁，看会话里已经有几个工具结果认出做到第几步。 */
function play({ messages, tools }) {
	const has = (name) => tools.some((tool) => tool.function.name === name), done = messages.filter((row) => row.role === 'tool').length, brief = messages.filter((row) => row.role === 'user').map(textOf).join('\n'), call = (name, args = {}) => ({ calls: [{ name, args }] });
	if (has('approve_integration')) return call('approve_integration', { summary: '没有缺口。' });
	if (has('verdict')) return call('verdict', { pass: true, note: '照任务说明看过，没有问题' });
	if (has('finish')) { const files = Object.entries(JSON.parse(/^\{.*\}$/m.exec(brief)[0]).files); return done < files.length ? call('write', { file_path: files[done][0], content: files[done][1] }) : done === files.length ? call('bash', { command: 'echo "key=[$AI_TEAM_KEY] model=[$AI_TEAM_MODEL]"; node tests/run.mjs' }) : done === files.length + 1 ? call('check') : call('finish', { approach: '照说明写', note: '写好了' }); }
	if (/The human has confirmed proposal/.test(brief)) return [call('set_commands', COMMANDS), call('save_wbs', { goals: ['G1'], confirm: 1, leaves: [leaf('a', { 'src/a.mjs': 'export const a = 1;\n' }), leaf('b', { 'src/b.mjs': 'export const b = 2;\n' }, { deps: ['a'] })] }), { text: '计划写好了，开工。' }][done];
	if (/加两个常量/.test(brief) && !/Goal G1/.test(brief)) return done === 0 ? call('propose', { acceptance: [{ goal: 'G1', expect: '现有功能仍可用', verify: '重跑项目回归，全部通过', command: 'node tests/run.mjs' }], text: '方案：加两个常量', goals: [{ id: 'G1', text: '加两个常量' }] }) : { text: '方案放在上面了。' };
	return { text: '没有缺口。' };
}

/** 开一个终端里的团队，像人一样打字、看屏幕。 */
const terminal = ({ home, root, server, running }) => () => {
	const child = spawn(process.execPath, [MAIN, root], { env: { ...process.env, HOME: home, GIT_CONFIG_GLOBAL: join(home, 'gitconfig'), AI_TEAM_URL: server.url, AI_TEAM_KEY: 'k-1234', AI_TEAM_MODEL: 'team', AI_TEAM_LANGUAGE: 'zh-CN' } }), one = { out: '', type: (line) => child.stdin.write(`${line}\n`) }; running.add(child);
	/* Node 22 自己会打印一行提示，不是这个程序说的 */
	for (const stream of [child.stdout, child.stderr]) stream.setEncoding('utf8').on('data', (text) => { one.out += text.replace(/^\(node:\d+\) ExperimentalWarning: .*\n|^\(Use `node --trace-warnings .*\n/gm, ''); }); one.over = new Promise((resolve) => { child.on('close', (code) => { running.delete(child); resolve(code); }); }); one.quit = (how = 'SIGINT') => { child.kill(how); return one.over; };
	one.until = async (pattern) => { for (let n = 0; n < WAIT / 20; n += 1) { if (pattern.test(one.out)) return; if (child.exitCode !== null) break; await new Promise((resolve) => { setTimeout(resolve, 20); }); } assert.fail(`等不到 ${pattern}：\n${one.out}`); }; return one;
};

test('命令行里从一个普通文件夹走到交付：建仓库、提案、确认、开发、审查、合并；Ctrl-C 干净退出；再打开，说过的不重复；不能开两个；断电以后照样打得开', { timeout: most(120_000), skip: process.platform === 'win32' && '剧本里的命令按 bash 写' }, async (t) => {
	const home = mkdtempSync(join(tmpdir(), 'ai-team-terminal-')), root = join(home, 'proj'), server = await modelServer({ team: play }), running = new Set(); mkdirSync(root); put(root, BASE); writeFileSync(join(home, 'gitconfig'), '[user]\nname = 张三\nemail = zhang@example.com\n');
	t.after(async () => { for (const child of running) child.kill('SIGKILL'); await server.close(); rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); });
	const start = terminal({ home, root, server, running });
	const first = start(); await first.until(/不是 git 仓库[\s\S]*回复“创建仓库”/); first.type('加两个常量'); await first.until(/已记下/); assert.equal(existsSync(join(root, '.git')), false); first.type('好'); await first.until(/方案：加两个常量[\s\S]*回复“确认”/); first.type('确认');
	await first.until(/全部目标已完成，可以验收/); assert.match(first.out, /计划写好了，开工。/); for (const line of [/· #1 a: claimed, Ben/, /· #1 a: in_review/, /· #1 a: done/, /· #2 b: done/]) assert.match(first.out, line); assert.equal(await first.quit(), 0, first.out);
	assert.deepEqual(['src/a.mjs', 'src/b.mjs'].map((file) => readFileSync(join(root, file), 'utf8')), ['export const a = 1;\n', 'export const b = 2;\n']); assert.match(git(root, 'log', '--format=%s'), /^issue 2: b$[\s\S]*^issue 1: a$/m); assert.equal(git(root, 'status', '--porcelain'), '', '工作区是干净的');
	const records = readdirSync(join(root, '.ai-team', 'sessions')).map((name) => readFileSync(join(root, '.ai-team', 'sessions', name), 'utf8')); assert.ok(records.length >= 6, '提案、计划、两次开发、两次审查，都有记录'); assert.ok(records.some((text) => /called write/.test(text) && /src\/a\.mjs/.test(text)));
	assert.ok(server.asked.team.every((row) => row.authorization === 'Bearer k-1234'), '问模型时带着钥匙'); assert.ok(records.some((text) => text.includes('key=[] model=[team]')), '成员跑的命令拿不到它'); assert.ok(records.every((text) => !text.includes('k-1234')) && !first.out.includes('k-1234'), '记录里、屏幕上都没有');
	const again = start(); await new Promise((resolve) => { setTimeout(resolve, 1500); }); assert.equal(again.out.replace(/^ {2}· .*\n/gm, ''), '', '说过的不再说一遍'); again.type('现在怎么样了？'); await again.until(/没有缺口。/); 
	const other = start(); await other.until(/另一个程序（或者另一个窗口）带着/); assert.equal(await other.quit(), 0); assert.equal(await again.quit('SIGKILL'), null); const last = start(); last.type('还在吗？'); await last.until(/没有缺口。/); assert.doesNotMatch(last.out, /另一个程序/, '断电以后锁自己就开了'); assert.equal(await last.quit(), 0);
	assert.equal(await new Promise((resolve) => { spawn(process.execPath, [MAIN], { env: { PATH: process.env.PATH }, stdio: 'ignore' }).on('close', resolve); }), 2, '没说模型在哪，不能开工');
});

test('PMO 还在忙的时候接着打字：说的话排队，一句一句答，回复上面引着原话；! 开头的马上送过去，单独一个 ! 送排在最前面的', { timeout: most(60_000) }, async (t) => {
	let go; const held = new Promise((resolve) => { go = resolve; }), said = (text) => [...text.matchAll(/^chat \d+, human, [\d:. -]+(?:, not answered yet)?: (.*)$/gm)].map(([, line]) => line), home = mkdtempSync(join(tmpdir(), 'ai-team-terminal-')), root = repo(), running = new Set();
	const server = await modelServer({ team: ({ messages }, n) => { const [brief, ...more] = messages.filter((row) => row.role === 'user').map(textOf); return n === 1 ? { hold: held, calls: [{ name: 'read_memory' }] } : { text: `答：${[said(brief).at(-1), ...more.flatMap(said)].join('、')}` }; } });
	t.after(async () => { for (const child of running) child.kill('SIGKILL'); await server.close(); rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 }); });
	const one = terminal({ home, root, server, running })(); one.type('一'); for (let n = 0; n < 500 && server.asked.team.length === 0; n += 1) await new Promise((resolve) => { setTimeout(resolve, 20); });
	one.type('二'); await one.until(/· 1 waiting/); one.type('三'); await one.until(/· 2 waiting/); one.type('!'); one.type('!四'); one.type('五'); await one.until(/· 2 waiting[\s\S]*· 2 waiting/); go(); await one.until(/答：五/);
	assert.match(one.out, /\n> 一\n> 二\n> 四\n答：一、二、四\n[\s\S]*\n> 三\n答：三\n[\s\S]*\n> 五\n答：五\n/); assert.equal(await one.quit(), process.platform === 'win32' ? null : 0);       // Windows 上从别的进程发不了 Ctrl-C，只能直接停
});
