/** 成员的工具能碰什么：在自己的目录里随便干活，运行团队的程序谁都别动。误伤和漏网都要看。 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { leaveAlone, stay } from '../lib/guard.js';
import { approve, BASE, leaf, plan, project, until } from './kit.js';

const WINDOWS = process.platform === 'win32', LIBRARY = fileURLToPath(new URL('..', import.meta.url)), SELF = { pids: [4321, 4320], name: 'node', line: '/opt/node/bin/node /opt/host/bin/host --profile web --port 33280', ports: () => [33280, 40001] };
const OUTSIDE = /is outside this project\. Nothing outside the project is yours to change/, ITSELF = /would stop or take over the program/, OURS = /belongs to the program that runs this team/, DATA = /database of the program that runs this team/;

/** 按 macOS 和 Linux 的写法认，不管现在是哪种系统。Windows 的另有一条。 */
const alone = (root, dir, more) => leaveAlone(root, dir, { windows: false, ...more }), inside = (root, dir, more) => stay(root, dir, { windows: false, ...more });

test('停进程、接调试器：碰到运行团队的这个进程就拦下，停自己开的随便', async (t) => {
	const ask = alone('/work/p', '/work/p/.ai-team/wt/issue-1', { self: SELF }), run = (command) => ask('bash', { command });
	for (const command of ['kill 4321', 'kill 4320', 'kill -9 4321', 'kill -TERM 1 4321', 'sudo kill 4321;', "node -e 'process._debugProcess(4321)'", 'const PID=4321\nprocess._debugProcess(PID)', 'kill -USR1 4321', 'node inspect -p 4321', 'lldb -p 4321', 'taskkill /F /PID 4321', 'taskkill //PID 4321 //F', 'Stop-Process -Id 4321',
		'pkill node', 'pkill node.exe', 'killall NODE.EXE', 'pkill -f node.exe', 'pkill -f node', 'pkill -9 -f "node"', "pkill -f 'profile web'", 'pkill -f 33280', 'pkill .', 'pkill --signal KILL node', 'killall node', 'killall -9 node', 'killall -s KILL Node', 'cd /tmp && pkill -f host; true', 'kill $(pgrep node)', 'kill -9 `pgrep -f "host --profile"`', 'kill -9 -1', 'kill -s KILL -- -1',
		'taskkill /F /IM node.exe', 'taskkill //F //IM node.exe', 'taskkill /IM "node.exe" /F', 'taskkill /im n*.exe', 'Stop-Process -Name node -Force', 'Get-Process node | Stop-Process', 'taskkill /F /IM NODE.EXE', 'sudo kill -9 -1',
		'pkill --full 33280', 'pkill -fu suifei profile', 'killall vite node', 'killall -m "no.e"', 'killall -r nod.*', 'killall --regexp n.de', ...['gdb', 'strace', 'dtruss', 'sudo dtrace'].map((tool) => `${tool} -p 4321`), ...['signal', 'parent', 'euid', 'uid', 'group', 'terminal', 'pgroup', 'session', 'pidfile'].map((one) => `pkill --${one} x node`), 'pkill -P 1 node', 'pkill -HUP node', 'pkill -STOP node', 'pkill -u suifei', 'pkill -9 --uid 501', 'pkill --euid 501', 'pkill vite node', 'killall -u suifei', 'killall --user suifei', 'killall -9 -u $USER',
		'lsof -ti:33280 | xargs kill -9', 'kill $(lsof -t -i tcp:40001)', 'npx kill-port 33280', 'fuser -k 40001/tcp', 'Stop-Process -Id (Get-NetTCPConnection -LocalPort 33280).OwningProcess'])
		assert.match(run(command) ?? '', ITSELF, command);
	for (const command of ['kill 43210', 'kill 14321', 'kill $!', 'kill %1', 'kill -0 99', 'kill -1 99', 'echo 4321', 'sleep 4321', 'node server.js --port 4321 & echo $!', 'curl localhost:4321/kill', 'pkill -f "node server.js"', 'pkill -f vite', 'pkill python', 'pkill -u node server', 'killall vite', 'killall nodemon', 'pgrep node', 'pgrep -f node | wc -l', 'pkill', 'pkill -f',
		'lsof -ti:3000 | xargs kill', 'npm run kill-server', 'node skill.js', 'echo "do not killall node_modules"', 'taskkill /F /PID 99', 'taskkill /IM chrome.exe', 'Get-Process node', 'find . -name node', 'rg --name-only kill', 'npm run inspect', 'grep -r overkill src',
		"pkill -f 'node server'", 'pkill profile', 'pkill -x host', 'pkill -u 501 -f vite', 'killall no', 'killall n.de', 'killall -u root vite', 'killall -r vite.*', 'pkill -9', 'lsof -ti:3000 | xargs kill -9', 'npx kill-port 3328', 'kill $!; curl localhost:133280', 'curl localhost:33280', ...['signal', 'parent', 'group', 'terminal', 'pgroup', 'session', 'pidfile'].map((one) => `pkill --${one} node`), 'taskkill /IM nodemon.exe', 'taskkill /IM node-red.exe', 'which git'])
		assert.equal(run(command), undefined, command);
	assert.match(run('pkill -f "ho(st"') ?? '无', /无/); assert.match(run('pkill -f "--profile web ("') ?? '无', /无/);           // 写错的正则当普通文字找，对不上就算了
	const other = (more) => alone('/work/p', '/work/p', { self: { ...SELF, ...more } }); assert.match(other({ line: 'node a(b' })('bash', { command: 'pkill -f "a(b"' }), ITSELF); assert.match(other({ name: 'my.host' })('bash', { command: 'taskkill /IM my.host.exe' }), ITSELF); assert.equal(other({ name: 'my-host' })('bash', { command: 'taskkill /IM my.host.exe' }), undefined);
	assert.match(ask('run_code', { code: "process.kill(4321, 'SIGKILL')" }), ITSELF); assert.equal(ask('run_code', { code: 'inspect(await tools.read({ file_path: "a.js" }))' }), undefined);     // 有的宿主让模型写程序来调工具
	for (const pid of [process.pid, process.ppid]) assert.match(alone('/work/p', '/work/p')('bash', { command: `kill ${pid}` }), ITSELF);          // 不指定时就是现在这个进程，和起它的那个
	const server = createServer(), mine = alone('/work/p', '/work/p'); await new Promise((done) => server.listen(0, '127.0.0.1', done)); t.after(() => server.close());
	for (const command of [`lsof -ti:${server.address().port} | xargs kill`, ...(WINDOWS ? [] : [`pkill -f ${process.argv[1]}`, `pkill -f ${process.execPath}`]), `pkill ${basename(process.execPath)}`]) assert.match(mine('bash', { command }) ?? '', ITSELF, command);
});

test('核心和宿主自己的代码、凭据：换个写法、隔着符号链接也认得；技能和别处的文件照常', (t) => {
	const box = realpathSync.native(mkdtempSync(join(tmpdir(), 'ai-team-guard-'))); t.after(() => rmSync(box, { recursive: true, force: true }));
	for (const dir of ['host/lib', 'host/skills/a b', 'my host/lib', 'p']) mkdirSync(join(box, dir), { recursive: true });
	writeFileSync(join(box, 'host/lib/x.js'), ''); writeFileSync(join(box, 'host/.credentials.yaml'), ''); symlinkSync(join(box, 'host'), join(box, 'alias'), 'junction');
	const dir = join(box, 'p'), ask = leaveAlone(dir, dir, { offLimits: [join(box, 'host/lib'), join(box, 'my host/lib'), join(box, 'host/.credentials.yaml'), join(homedir(), '.ai-team')], self: SELF });
	for (const command of [`cat ${box}/host/lib/x.js`, `node -e "fs.writeFileSync('${box}/host/lib/x.js','')"`, `FILE=${box}/host/lib/x.js; vi $FILE`, `cp a ${box}/host/lib`, `ls "${box}/alias/lib"`, `cat ${box}/host/.credentials.yaml`, `cat <${LIBRARY}lib/ci.js`, `PATH=/bin${delimiter}${LIBRARY}lib x`, 'cat ~/.ai-team/config.yaml', 'cat "$HOME/.ai-team/config.yaml"', 'cat ${HOME}/.ai-team/config.yaml', 'cat ../host/lib/x.js', `cd /tmp; F='../host/.credentials.yaml'`, `cat "${box}/my host/lib/x.js"`, '~/.ai-team/run.sh', 'diff ~/a.yaml ~/.ai-team/config.yaml'])
		assert.match(ask('bash', { command }) ?? '', OURS, command);
	for (const command of [`cat "${box}/host/skills/a b/SKILL.md"`, `ls ${box}/host`, `ls ${box}/host/library`, 'cat ~/notes.txt', 'echo ~', 'ls /', 'curl http://localhost:3000/lib/x.js', 'cat lib/ci.js', 'echo "//lib"']) assert.equal(ask('bash', { command }), undefined, command);
	for (const [name, args] of [['read', { file_path: join(LIBRARY, 'lib/ci.js') }], ['edit', { file_path: `${box}/alias/lib/x.js` }], ['grep', { pattern: 'x', path: `${box}/host/lib` }], ['read', { file_path: '../host/lib/x.js' }], ['read', { path: '../host/.credentials.yaml' }]]) assert.match(ask(name, args) ?? '', OURS, JSON.stringify(args));
	for (const [name, args] of [['read', { file_path: 'lib/ci.js' }], ['read', { file_path: `${box}/host/skills/a b/SKILL.md` }], ['skill', { name: 'x' }], ['glob', { pattern: '**/*.js' }], ['read', undefined]]) assert.equal(ask(name, args), undefined, JSON.stringify(args));
	// 任务库只有程序能动，成员要看的都有工具；别的文件照常
	mkdirSync(join(dir, '.ai-team/wt/issue-1'), { recursive: true }); const task = leaveAlone(dir, join(dir, '.ai-team/wt/issue-1'), { self: SELF });
	for (const [guard, command] of [[ask, 'sqlite3 .ai-team/hub.db .dump'], [ask, `sqlite3 ${dir}/.ai-team/hub.db-wal`], [task, 'cp ../../hub.db /tmp/x']]) assert.match(guard('bash', { command }) ?? '', DATA, command);
	assert.match(task('read', { file_path: '../../hub.db' }), DATA); assert.match(ask('grep', { path: '.ai-team/hub.db' }), DATA); assert.match(task('read', { file_path: '../../memory.db' }), DATA, '里面有对话和会话的副本'); assert.match(ask('bash', { command: 'sqlite3 .ai-team/memory.db .dump' }), DATA);
	for (const [guard, command] of [[ask, 'cat .ai-team/TEAM.md'], [ask, 'grep -rn hub.db src/'], [ask, 'sqlite3 data/hub.db'], [task, 'cat test/.ai-team/hub.db']]) assert.equal(guard('bash', { command }), undefined, command);
	// 正在开发的项目就是它自己，或者项目就放在它的目录里：不拦，照项目里的规矩来
	for (const root of [join(LIBRARY, '../..'), join(LIBRARY, 'examples')]) assert.equal(leaveAlone(root, root, { self: SELF })('read', { file_path: join(LIBRARY, 'lib/ci.js') }), undefined, root);
});

test('项目以外的文件只能看不能改，验收要用的那份也一样；临时目录随便用', (t) => {
	const dir = '/work/p/.ai-team/wt/issue-1', ask = alone('/work/p', dir, { offLimits: ['/work/host'], self: SELF }), run = (command, more) => ask('bash', { command, ...more });
	for (const command of ['chmod u+w /work/accept/cases.json', 'set -e\nfixture=/work/accept/cases.json\ntest "$(stat -f %Sp "$fixture")" = 444\nchmod u+w "$fixture"\ntrap \'chmod 444 /work/accept/cases.json\' EXIT', "node --input-type=module <<'EOF'\nimport { writeFileSync } from 'node:fs';\nconst path = '/work/accept/cases.json';\nwriteFileSync(path, '[]');\nEOF",
		'rm -rf /work/other', 'echo x > ~/.zshrc', 'cat > "$HOME/notes.md" <<EOF\nx\nEOF', 'cd /work/accept && rm cases.json', 'cd ../../../../accept; echo x >> cases.json', 'mv /work/accept/cases.json .', 'cp a.js /work/pp/a.js', 'touch /work/p2', 'mkdir -p ~/.cache/tool', 'rm /dev/disk2', 'echo x > /dev/nullx']) if (!WINDOWS || !/~|HOME/.test(command)) assert.match(run(command) ?? '', OUTSIDE, command);
	assert.match(run('rm /work/accept/x'), /^That changes \/work\/accept\/x, which .*not even a file your work is checked with\. .*mktemp -d.*give_up/); assert.match(run('rm cases.json', { workdir: '/work/accept' }), OUTSIDE); assert.match(run('rm x', { workdir: '../../../../accept' }), OUTSIDE);
	assert.match(ask('run_code', { code: "require('fs').writeFileSync('/work/accept/cases.json', '')" }), OUTSIDE); assert.equal(ask('run_code', { code: "const keep = rows.filter((row) => row > /work/accept/); await tools.bash({ command: 'ls' })" }), undefined);
	for (const command of ['cat /work/accept/cases.json', 'node /work/accept/check.mjs > out.txt 2>&1', 'cp /work/accept/cases.json fixture.json', 'cp /work/accept/cases.json /tmp/x.json && chmod u+w /tmp/x.json', 'D=$(mktemp -d); cp -R . "$D"; rm -rf "$D"', `rm -rf ${tmpdir()}/abc`, 'rm -rf "${TMPDIR:-/tmp}/abc"', 'npm test >/dev/null 2>/dev/stderr', 'echo x | tee /dev/tty > /dev/fd/3', 'cat < a > /dev/stdout', 'exec 0>/dev/stdin', 'rm -rf dist && mkdir -p dist', 'sed -i "" s/a/b/ src/a.js', 'rm /var/tmp/x', 'echo x > /work/p/a']) assert.equal(run(command), undefined, command);
	assert.match(run('cd /work/host; echo x > lib.js'), OURS, '换了目录再写，也认得出是宿主的'); assert.match(run('cd ../..; echo x > hub.db'), DATA);
	// 隔着符号链接进去的，和还没有的文件，都按真正的位置算
	const box = realpathSync.native(mkdtempSync(join(tmpdir(), 'ai-team-guard-'))); t.after(() => rmSync(box, { recursive: true, force: true })); mkdirSync(join(box, 'host/lib'), { recursive: true }); mkdirSync(join(box, 'p')); symlinkSync(join(box, 'host'), join(box, 'p/link'), 'junction'); symlinkSync(join(box, 'p'), join(box, 'alias'), 'junction');
	const linked = leaveAlone(join(box, 'p'), join(box, 'p'), { offLimits: [join(box, 'host/lib')], self: SELF }); assert.match(linked('bash', { command: 'echo x > link/lib/new/a.js' }), OURS); assert.match(linked('read', { file_path: 'link/lib/new.js' }), OURS);
	const mine = stay(join(box, 'alias'), join(box, 'alias/.ai-team/wt/issue-1')); assert.equal(mine('bash', { command: `echo x > ${join(box, 'alias/.ai-team/wt/issue-1/a.js')}` }), undefined, '自己的目录换个写法，还是自己的'); assert.match(mine('bash', { command: `echo x > ${join(box, 'p/a.js')}` }), /only change files inside/);
});

test('同一个项目里别的目录也不改：人类的、别的任务的；临时副本外面那一层是它自己的', () => {
	const at = '/work/p/.ai-team/wt/issue-1', ask = inside('/work/p', at), copy = inside('/work/p', '/work/p/.ai-team/tmp/w-abc/r', { readOnly: true }), pmo = inside('/work/p', '/work/p', { readOnly: true }), DIR = /only change files inside the directory of this task/;
	for (const command of ['echo x > ../issue-2/a.js', 'cd ../../.. && rm README.md', 'rm -rf ../../wt', "node -e \"fs.rmSync('../issue-2')\""]) assert.match(ask('bash', { command }) ?? '', DIR, command);
	assert.match(copy('bash', { command: 'rm ../../w-other/r/a.js' }), DIR); assert.match(copy('bash', { command: 'cd ../../../..; touch a.js' }), DIR); assert.equal(copy('bash', { command: 'node --test > ../out.tap 2>&1; tail -n 5 ../out.tap' }), undefined); assert.equal(copy('bash', { command: 'npm test > out.tap' }), undefined);
	for (const args of [{ command: 'echo x > a.js; cd src && touch b.js' }, { command: 'echo x > ../a.js', workdir: 'src' }, { command: 'echo x > /tmp/a.js' }]) assert.equal(ask('bash', args), undefined, args.command); assert.match(ask('bash', { command: 'echo x > ../../a.js', workdir: 'src' }), DIR);
	// PMO 的命令在主分支的副本里跑，相对路径碰不到人类的目录，写全了的才碰得到
	assert.match(pmo('bash', { command: 'echo x > /work/p/a.js' }), /cannot modify files/); for (const command of ['npm ci && npm test > out.txt', 'rm -rf dist', 'cat /work/p/README.md', 'cd sub && echo x > y']) assert.equal(pmo('bash', { command }), undefined, command);
});

test('只在自己的目录里干活；只读的角色不改文件；git 不许用', () => {
	const at = '/work/p/.ai-team/wt/issue-1', ask = inside('/work/p', at), read = inside('/work/p', at, { readOnly: true }), main = inside('/work/p', '/work/p', { readOnly: true });
	const DIR = /inside the directory of this task/, table = [
		[ask, 'bash', { command: 'npm test' }], [ask, 'bash', { command: `cat ${at}/a.js` }], [ask, 'bash', { command: 'cat /work/p/README.md' }, DIR], [ask, 'pwsh', { script: 'type \\work\\p\\README.md' }, DIR], [ask, 'bash', { command: 'cat /work/other/x' }],
		[ask, 'bash', { command: 'ls', workdir: '/work/p' }, DIR], [ask, 'bash', { command: 'ls', workdir: '../issue-10' }, DIR], [ask, 'bash', { command: 'ls', workdir: 'src' }], [ask, 'bash', { command: 'ls', workdir: '/tmp' }],
		[ask, 'bash', { command: 'git status' }, /git commands are disabled/], [ask, 'bash', { command: 'x; /usr/bin/git push' }, /git commands are disabled/], [ask, 'bash', { command: '"git" log' }, /git commands are disabled/], [ask, 'bash', { command: 'git.exe log' }, /git commands are disabled/], [ask, 'bash', { command: 'cat .gitignore; echo digit; ls git/' }],
		[ask, 'write', { file_path: 'src/a.js' }], [ask, 'write', { file_path: `${at}/src/a.js` }], [ask, 'write', { file_path: '../x' }, DIR], [ask, 'edit', { path: '/etc/hosts' }, DIR], [ask, 'write', { file_path: '.' }, DIR], [ask, 'read', { file_path: '/etc/hosts' }], [ask, 'write', {}],
		[read, 'write', { file_path: 'src/a.js' }, /cannot modify files/], [read, 'read', { file_path: 'src/a.js' }], [main, 'bash', { command: 'cat /work/p/README.md' }], [main, 'edit', { file_path: 'a' }, /cannot modify files/], [ask, 'skill', undefined], [ask, 'run_code', { code: "tools.bash({ command: 'git status' })" }, /git commands are disabled/], [ask, 'run_code', { code: "tools.read({ file_path: '/work/p/a' })" }, DIR],
	];
	for (const [guard, name, args, want] of table) if (want) assert.match(guard(name, args) ?? '', want, JSON.stringify(args)); else assert.equal(guard(name, args), undefined, JSON.stringify(args));
});

test('Windows 的写法：盘符、反斜杠、PowerShell 和 cmd 的命令，规矩一样', () => {
	const top = 'D:\\work\\p', dir = `${top}\\.ai-team\\wt\\issue-1`, more = { windows: true, self: SELF, offLimits: ['D:\\work\\host'] }, ask = leaveAlone(top, dir, more), run = (command, rest) => ask('pwsh', { command, ...rest });
	for (const command of ["Set-Content D:\\work\\accept\\cases.json '[]'", 'echo x > ..\\..\\..\\..\\accept\\a.txt', 'Remove-Item -Recurse -Force "D:\\work\\other one"', 'del /q D:\\work\\other\\x', 'cd D:/work/accept; rm cases.json', 'Copy-Item a.js -Destination D:\\work\\pp', 'New-Item -ItemType Directory C:\\tools', 'Set-Content $env:USERPROFILE\\x 1', 'echo x | Out-File C:\\x', 'node -e "require(\'fs\').writeFileSync(\'D:/work/accept/x\', \'\')"']) assert.match(run(command) ?? '', OUTSIDE, command);
	assert.match(run('rm C:\\x'), /temporary folder \(in \$env:TEMP\)/); assert.match(run('rm x', { workdir: 'D:\\work\\accept' }), OUTSIDE);
	for (const command of ['type D:\\work\\host\\lib\\x.js', 'Get-Content "D:/work/host/a b.js"', 'cd D:\\work\\host; echo x > lib.js']) assert.match(run(command) ?? '', OURS, command); assert.match(run('sqlite3 ..\\..\\hub.db .dump'), DATA); assert.match(ask('read', { file_path: 'D:\\work\\p\\.ai-team\\memory.db' }), DATA); assert.match(run('taskkill /F /PID 4321'), ITSELF);
	for (const command of ['npm test > out.txt 2>&1', 'Set-Content src\\a.js x', 'Remove-Item -Recurse dist', 'rd /s /q dist', 'echo x > $null', 'Set-Content $env:TEMP\\x 1', 'type D:\\work\\accept\\cases.json', 'dir C:\\']) assert.equal(run(command), undefined, command);
	const mine = stay(top, dir, { windows: true }), DIR = /inside the directory of this task/, go = (command, rest) => mine('pwsh', { command, ...rest });
	for (const [command, rest] of [['type D:\\work\\p\\README.md'], ['type D:/work/p/README.md'], ['cd ..\\..\\..; rm README.md'], ['ls', { workdir: 'D:\\work\\p' }], ['ls', { workdir: '..\\issue-10' }]]) assert.match(go(command, rest) ?? '', DIR, command); for (const [command, rest] of [[`type ${dir}\\a.js`], ['ls', { workdir: 'src' }], ['ls', { workdir: 'C:\\' }]]) assert.equal(go(command, rest), undefined, command);
	for (const path of ['..\\x', 'C:\\x', 'D:\\work\\p\\x', 'E:x']) assert.match(mine('write', { file_path: path }) ?? '', DIR, path); for (const path of ['src\\a.js', 'src/a.js', `${dir}\\a.js`]) assert.equal(mine('write', { file_path: path }), undefined, path); assert.match(go('git.exe status'), /git commands are disabled/);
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
		await s.call('resolve', { issue: 1, action: 'reopen', restart: false, note: '命令改对了', set: { checks: [made, `${WINDOWS ? 'set ROOT=1&& ' : 'ROOT=1 '}node -e "process.exit(process.env.ROOT ? 0 : 1)"`] } });
	}, qa: async (s) => { got.push(['qa', s.guard('read', { file_path: own })]); await approve(s); } });
	t.after(p.close); await until(p, () => p.hub.issue(1)?.result === 'done');
	const of = (who) => got.find(([one]) => one === who).slice(1);
	assert.match(of('agent')[0], OURS); assert.match(of('agent')[1], ITSELF); assert.match(of('qa')[0], OURS); assert.match(of('pmo')[0], OURS); assert.match(of('pmo')[1], OURS);
	for (const [, text] of got.filter(([who]) => who === 'declare')) assert.match(text, /is not a file of this project, so it cannot be declared/);
	assert.deepEqual(of('ok'), ['Recorded', ['docs/a.md']]);
	const HINT = /the command itself is wrong/; assert.doesNotMatch(of('first')[0], HINT); assert.match(of('second')[0], HINT); assert.match(of('finish')[0], HINT);
	assert.equal(p.hub.list('runs', { issue: 1, role: 'agent' }).length, 2);
	// 验收命令是程序自己跑的，一样不许：PMO 和 QA 登记时就看到理由
	const row = await p.engine.kit.ci.run(p.root, `kill ${process.pid}; npm test`); assert.equal(row.ok, false); assert.equal(row.code, 126); assert.match(row.output, ITSELF);
	assert.match((await p.engine.kit.ci.run(p.root, 'chmod u+w /etc/hosts && npm test')).output, OUTSIDE); assert.match((await p.engine.kit.ci.run(p.root, `cat ${own}`)).output, OURS); assert.equal((await p.engine.kit.ci.run(p.root, 'node tests/run.mjs')).ok, true);
});
