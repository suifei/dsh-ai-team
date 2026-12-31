/** 成员的工具能碰什么：在自己的目录里随便干活，运行团队的程序谁都别动。误伤和漏网都要看。 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { leaveAlone, stay } from '../lib/guard.js';
import { approve, BASE, leaf, plan, project, until } from './kit.js';

const LIBRARY = fileURLToPath(new URL('..', import.meta.url)), SELF = { pids: [4321, 4320], name: 'node', line: '/opt/node/bin/node /opt/host/bin/host --profile web --port 33280', ports: () => [33280, 40001] };
const ITSELF = /would stop or take over the program/, OURS = /belongs to the program that runs this team/, DATA = /database of the program that runs this team/;

test('停进程、接调试器：碰到运行团队的这个进程就拦下，停自己开的随便', async (t) => {
	const ask = leaveAlone('/work/p', '/work/p/.ai-team/wt/issue-1', { self: SELF }), run = (command) => ask('bash', { command });
	for (const command of ['kill 4321', 'kill 4320', 'kill -9 4321', 'kill -TERM 1 4321', 'sudo kill 4321;', "node -e 'process._debugProcess(4321)'", 'const PID=4321\nprocess._debugProcess(PID)', 'kill -USR1 4321', 'node inspect -p 4321', 'lldb -p 4321', 'taskkill /F /PID 4321', 'taskkill //PID 4321 //F', 'Stop-Process -Id 4321',
		'pkill node', 'pkill -f node', 'pkill -9 -f "node"', "pkill -f 'profile web'", 'pkill -f 33280', 'pkill .', 'pkill --signal KILL node', 'killall node', 'killall -9 node', 'killall -s KILL Node', 'cd /tmp && pkill -f host; true', 'kill $(pgrep node)', 'kill -9 `pgrep -f "host --profile"`', 'kill -9 -1', 'kill -s KILL -- -1',
		'taskkill /F /IM node.exe', 'taskkill //F //IM node.exe', 'taskkill /IM "node.exe" /F', 'taskkill /im n*.exe', 'Stop-Process -Name node -Force', 'Get-Process node | Stop-Process', 'taskkill /F /IM NODE.EXE', 'sudo kill -9 -1',
		'pkill --full 33280', 'pkill -fu suifei profile', 'killall vite node', 'killall -m "no.e"', 'killall -r nod.*', 'killall --regexp n.de', ...['gdb', 'strace', 'dtruss', 'sudo dtrace'].map((tool) => `${tool} -p 4321`), ...['signal', 'parent', 'euid', 'uid', 'group', 'terminal', 'pgroup', 'session', 'pidfile'].map((one) => `pkill --${one} x node`), 'pkill -P 1 node', 'pkill -HUP node', 'pkill -STOP node', 'pkill -u suifei', 'pkill -9 --uid 501', 'pkill --euid 501', 'pkill vite node', 'killall -u suifei', 'killall --user suifei', 'killall -9 -u $USER',
		'lsof -ti:33280 | xargs kill -9', 'kill $(lsof -t -i tcp:40001)', 'npx kill-port 33280', 'fuser -k 40001/tcp', 'Stop-Process -Id (Get-NetTCPConnection -LocalPort 33280).OwningProcess'])
		assert.match(run(command) ?? '', ITSELF, command);
	for (const command of ['kill 43210', 'kill 14321', 'kill $!', 'kill %1', 'kill -0 99', 'kill -1 99', 'echo 4321', 'sleep 4321', 'node server.js --port 4321 & echo $!', 'curl localhost:4321/kill', 'pkill -f "node server.js"', 'pkill -f vite', 'pkill python', 'pkill -u node server', 'killall vite', 'killall nodemon', 'pgrep node', 'pgrep -f node | wc -l', 'pkill', 'pkill -f',
		'lsof -ti:3000 | xargs kill', 'npm run kill-server', 'node skill.js', 'echo "do not killall node_modules"', 'taskkill /F /PID 99', 'taskkill /IM chrome.exe', 'Get-Process node', 'find . -name node', 'rg --name-only kill', 'npm run inspect', 'grep -r overkill src',
		"pkill -f 'node server'", 'pkill profile', 'pkill -x host', 'pkill -u 501 -f vite', 'killall no', 'killall n.de', 'killall -u root vite', 'killall -r vite.*', 'pkill -9', 'lsof -ti:3000 | xargs kill -9', 'npx kill-port 3328', 'kill $!; curl localhost:133280', 'curl localhost:33280', 'taskkill /IM nodemon.exe', 'taskkill /IM node-red.exe', 'which git'])
		assert.equal(run(command), undefined, command);
	assert.match(run('pkill -f "ho(st"') ?? '无', /无/); assert.match(run('pkill -f "--profile web ("') ?? '无', /无/);           // 写错的正则当普通文字找，对不上就算了
	const other = (more) => leaveAlone('/work/p', '/work/p', { self: { ...SELF, ...more } }); assert.match(other({ line: 'node a(b' })('bash', { command: 'pkill -f "a(b"' }), ITSELF); assert.match(other({ name: 'my.host' })('bash', { command: 'taskkill /IM my.host.exe' }), ITSELF); assert.equal(other({ name: 'my-host' })('bash', { command: 'taskkill /IM my.host.exe' }), undefined);
	assert.match(ask('run_code', { code: "process.kill(4321, 'SIGKILL')" }), ITSELF); assert.equal(ask('run_code', { code: 'inspect(await tools.read({ file_path: "a.js" }))' }), undefined);     // 有的宿主让模型写程序来调工具
	for (const pid of [process.pid, process.ppid]) assert.match(leaveAlone('/work/p', '/work/p')('bash', { command: `kill ${pid}` }), ITSELF);          // 不指定时就是现在这个进程，和起它的那个
	const server = createServer(), mine = leaveAlone('/work/p', '/work/p'); await new Promise((done) => server.listen(0, '127.0.0.1', done)); t.after(() => server.close());
	for (const command of [`lsof -ti:${server.address().port} | xargs kill`, `pkill -f ${process.argv[1]}`, `pkill -f ${process.execPath}`, `pkill ${basename(process.execPath)}`]) assert.match(mine('bash', { command }) ?? '', ITSELF, command);
});

test('核心和宿主自己的代码、凭据：换个写法、隔着符号链接也认得；技能和别处的文件照常', (t) => {
	const box = realpathSync(mkdtempSync(join(tmpdir(), 'ai-team-guard-'))); t.after(() => rmSync(box, { recursive: true, force: true }));
	for (const dir of ['host/lib', 'host/skills/a b', 'my host/lib', 'p']) mkdirSync(join(box, dir), { recursive: true });
	writeFileSync(join(box, 'host/lib/x.js'), ''); writeFileSync(join(box, 'host/.credentials.yaml'), ''); symlinkSync(join(box, 'host'), join(box, 'alias'));
	const dir = join(box, 'p'), ask = leaveAlone(dir, dir, { offLimits: [join(box, 'host/lib'), join(box, 'my host/lib'), join(box, 'host/.credentials.yaml'), join(homedir(), '.ai-team')], self: SELF });
	for (const command of [`cat ${box}/host/lib/x.js`, `node -e "fs.writeFileSync('${box}/host/lib/x.js','')"`, `FILE=${box}/host/lib/x.js; vi $FILE`, `cp a ${box}/host/lib`, `ls "${box}/alias/lib"`, `cat ${box}/host/.credentials.yaml`, `cat <${LIBRARY}lib/ci.js`, `PATH=/bin:${LIBRARY}lib x`, 'cat ~/.ai-team/config.yaml', 'cat "$HOME/.ai-team/config.yaml"', 'cat ${HOME}/.ai-team/config.yaml', 'cat ../host/lib/x.js', `cd /tmp; F='../host/.credentials.yaml'`, `cat "${box}/my host/lib/x.js"`, '~/.ai-team/run.sh', 'diff ~/a.yaml ~/.ai-team/config.yaml'])
		assert.match(ask('bash', { command }) ?? '', OURS, command);
	for (const command of [`cat "${box}/host/skills/a b/SKILL.md"`, `ls ${box}/host`, `ls ${box}/host/library`, 'cat ~/notes.txt', 'echo ~', 'ls /', 'curl http://localhost:3000/lib/x.js', 'cat lib/ci.js', 'echo "//lib"']) assert.equal(ask('bash', { command }), undefined, command);
	for (const [name, args] of [['read', { file_path: join(LIBRARY, 'lib/ci.js') }], ['edit', { file_path: `${box}/alias/lib/x.js` }], ['grep', { pattern: 'x', path: `${box}/host/lib` }], ['read', { file_path: '../host/lib/x.js' }], ['read', { path: '../host/.credentials.yaml' }]]) assert.match(ask(name, args) ?? '', OURS, JSON.stringify(args));
	for (const [name, args] of [['read', { file_path: 'lib/ci.js' }], ['read', { file_path: `${box}/host/skills/a b/SKILL.md` }], ['skill', { name: 'x' }], ['glob', { pattern: '**/*.js' }], ['read', undefined]]) assert.equal(ask(name, args), undefined, JSON.stringify(args));
	// 任务库只有程序能动，成员要看的都有工具；别的文件照常
	mkdirSync(join(dir, '.ai-team/wt/issue-1'), { recursive: true }); const task = leaveAlone(dir, join(dir, '.ai-team/wt/issue-1'), { self: SELF });
	for (const [guard, command] of [[ask, 'sqlite3 .ai-team/hub.db .dump'], [ask, `sqlite3 ${dir}/.ai-team/hub.db-wal`], [task, 'cp ../../hub.db /tmp/x']]) assert.match(guard('bash', { command }) ?? '', DATA, command);
	assert.match(task('read', { file_path: '../../hub.db' }), DATA); assert.match(ask('grep', { path: '.ai-team/hub.db' }), DATA);
	for (const [guard, command] of [[ask, 'cat .ai-team/TEAM.md'], [ask, 'grep -rn hub.db src/'], [ask, 'sqlite3 data/hub.db'], [task, 'cat test/.ai-team/hub.db']]) assert.equal(guard('bash', { command }), undefined, command);
	// 正在开发的项目就是它自己，或者项目就放在它的目录里：不拦，照项目里的规矩来
	for (const root of [join(LIBRARY, '../..'), join(LIBRARY, 'examples')]) assert.equal(leaveAlone(root, root, { self: SELF })('read', { file_path: join(LIBRARY, 'lib/ci.js') }), undefined, root);
});

test('只在自己的目录里干活；只读的角色不改文件；git 不许用', () => {
	const at = '/work/p/.ai-team/wt/issue-1', ask = stay('/work/p', at), read = stay('/work/p', at, { readOnly: true }), main = stay('/work/p', '/work/p', { readOnly: true });
	const DIR = /inside the directory of this task/, table = [
		[ask, 'bash', { command: 'npm test' }], [ask, 'bash', { command: `cat ${at}/a.js` }], [ask, 'bash', { command: 'cat /work/p/README.md' }, DIR], [ask, 'pwsh', { script: 'type \\work\\p\\README.md' }, DIR], [ask, 'bash', { command: 'cat /work/other/x' }],
		[ask, 'bash', { command: 'ls', workdir: '/work/p' }, DIR], [ask, 'bash', { command: 'ls', workdir: '../issue-10' }, DIR], [ask, 'bash', { command: 'ls', workdir: 'src' }], [ask, 'bash', { command: 'ls', workdir: '/tmp' }],
		[ask, 'bash', { command: 'git status' }, /git commands are disabled/], [ask, 'bash', { command: 'x; /usr/bin/git push' }, /git commands are disabled/], [ask, 'bash', { command: '"git" log' }, /git commands are disabled/], [ask, 'bash', { command: 'git.exe log' }, /git commands are disabled/], [ask, 'bash', { command: 'cat .gitignore; echo digit; ls git/' }],
		[ask, 'write', { file_path: 'src/a.js' }], [ask, 'write', { file_path: `${at}/src/a.js` }], [ask, 'write', { file_path: '../x' }, DIR], [ask, 'edit', { path: '/etc/hosts' }, DIR], [ask, 'write', { file_path: '.' }, DIR], [ask, 'read', { file_path: '/etc/hosts' }], [ask, 'write', {}],
		[read, 'write', { file_path: 'src/a.js' }, /cannot modify files/], [read, 'read', { file_path: 'src/a.js' }], [main, 'bash', { command: 'cat /work/p/README.md' }], [main, 'edit', { file_path: 'a' }, /cannot modify files/], [ask, 'skill', undefined], [ask, 'run_code', { code: "tools.bash({ command: 'git status' })" }, /git commands are disabled/], [ask, 'run_code', { code: "tools.read({ file_path: '/work/p/a' })" }, DIR],
	];
	for (const [guard, name, args, want] of table) if (want) assert.match(guard(name, args) ?? '', want, JSON.stringify(args)); else assert.equal(guard(name, args), undefined, JSON.stringify(args));
});

test('真的会话里每个角色都拦得住；登记例外只认项目里的文件；命令写错了交回去，PMO 改命令，做好的东西还在', async (t) => {
	const got = [], own = join(LIBRARY, 'lib/ci.js'), made = `node -e "require('fs').statSync('src/a.mjs')"`, checks = [made, 'node -e "process.exit(process.env.ROOT ? 0 : 1)"'];
	const p = await project({ files: BASE, leaves: [leaf('T1', { 'src/a.mjs': 'export const a = 1;\n' }, { checks, scope: ['src/'] })], agent: async (s) => {
		if (got.some(([who]) => who === 'agent')) return s.call('finish', { approach: '没有再改', note: '命令改好了' });
		s.put(plan(p.hub.issue(1)).files);
		got.push(['agent', s.guard('bash', { command: `cat ${own}` }), s.guard('bash', { command: `kill ${process.pid}` })]);
		for (const target of [own, '../x', '~/x', '/etc/hosts']) got.push(['declare', await s.call('declare', { what: 'path', target, reason: '要改' })]);
		got.push(['ok', await s.call('declare', { what: 'path', target: join(s.cwd, 'docs/a.md'), reason: '说明也要改' }), p.hub.issue(1).declared.map((row) => row.target)]);
		got.push(['first', await s.call('check')], ['second', await s.call('check')], ['finish', await s.call('finish', { approach: 'a', note: 'b' })]);
		return s.call('give_up', { kind: 'missing', reason: '验收命令读 ROOT，没有人设过，永远过不了。应当先 export ROOT=$PWD' });
	}, pmo: async (s) => {
		if (s.kind !== 'blocked') return;
		got.push(['pmo', s.guard('read', { file_path: own }), await s.call('run_on_main', { command: `cat ${own}` })]);
		await s.call('resolve', { issue: 1, action: 'reopen', restart: false, note: '命令改对了', set: { checks: [made, 'ROOT=1 node -e "process.exit(process.env.ROOT ? 0 : 1)"'] } });
	}, qa: async (s) => { got.push(['qa', s.guard('read', { file_path: own })]); await approve(s); } });
	t.after(p.close); await until(p, () => p.hub.issue(1)?.result === 'done');
	const of = (who) => got.find(([one]) => one === who).slice(1);
	assert.match(of('agent')[0], OURS); assert.match(of('agent')[1], ITSELF); assert.match(of('qa')[0], OURS); assert.match(of('pmo')[0], OURS); assert.match(of('pmo')[1], OURS);
	for (const [, text] of got.filter(([who]) => who === 'declare')) assert.match(text, /is not a file of this project, so it cannot be declared/);
	assert.deepEqual(of('ok'), ['Recorded', ['docs/a.md']]);
	const HINT = /the command itself is wrong/; assert.doesNotMatch(of('first')[0], HINT); assert.match(of('second')[0], HINT); assert.match(of('finish')[0], HINT);
	assert.equal(p.hub.all('select * from runs where issue=1 and role=?', 'agent').length, 2);
	// 验收命令是程序自己跑的，一样不许：PMO 和 QA 登记时就看到理由
	const row = await p.engine.kit.ci.run(p.root, `kill ${process.pid}; npm test`); assert.equal(row.ok, false); assert.equal(row.code, 126); assert.match(row.output, ITSELF);
	assert.match((await p.engine.kit.ci.run(p.root, `cat ${own}`)).output, OURS); assert.equal((await p.engine.kit.ci.run(p.root, 'node tests/run.mjs')).ok, true);
});
