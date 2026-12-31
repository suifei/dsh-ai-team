/** 一条命令明写着要改哪些文件：写得明白的都要认出来，拿不准的一律不报。 */
import assert from 'node:assert/strict';
import { homedir, tmpdir } from 'node:os';
import { posix, win32 } from 'node:path';
import { test } from 'node:test';
import { written } from '../lib/writes.js';

const HOME = posix.resolve('/work/p', homedir()), TMP = posix.resolve('/work/p', tmpdir()), { join } = posix, at = (text, more) => [...new Set(written(text, '/work/p', { windows: false, ...more }))];

test('命令：直接写着的路径、同一条命令里赋过值的变量、换过的目录，都认得', () => {
	for (const [text, ...want] of [
		['echo x > /a/b', '/a/b'], ['echo x >/a/b', '/a/b'], ['echo x >>"/a/b c"', '/a/b c'], ["echo x 2> '/a/e' 1>/a/o", '/a/e', '/a/o'], ['x &> /a/all', '/a/all'], ['x >| /a/b', '/a/b'], ['x >& /a/b', '/a/b'], ['> /a/empty', '/a/empty'], ['x > ~/b', `${HOME}/b`], ['x > "$HOME/b"', `${HOME}/b`], ['x > ${HOME}/b', `${HOME}/b`],
		['chmod u+w /a/b', '/work/p/u+w', '/a/b'], ['chmod -w /a/b', '/a/b'], ['chmod -R 755 /a', '/work/p/755', '/a'], ['sudo chown me /a/b', '/work/p/me', '/a/b'], ['rm -rf /a /b', '/a', '/b'], ['rm -f /a', '/a'], ['rm -r /a', '/a'], ['/bin/rm /a', '/a'], ['sudo -n rm /a', '/a'], ['timeout 5 rm /a', '/a'], ['FORCE=1 rm /a', '/a'], ['mkdir -p /a/b', '/a/b'], ['touch -r /ref /a', '/a'], ['truncate -s 0 /a', '/work/p/0', '/a'], ['x | tee -a /a', '/a'], ['x | xargs rm /a', '/a'],
		['mv /a b', '/a', '/work/p/b'], ['cp /a b', '/work/p/b'], ['cp b c /a', '/a'], ['cp -R src "/a"/', '/a'], ['ln -sf x /a', '/a'], ['install -m 755 x /a', '/a'], ['rsync -a dist/ /a/', '/a'],
		["sed -i '' 's/a/b/' /a", '/a'], ["sed -i 's/a/b/' /a /b", '/a', '/b'], ["sed -i.bak -e '/x/d' -e 's/a/b/' /a", '/a'], ["sed --in-place '/x/d' /a", '/a'], ["perl -pi -e 's/a/b/' /a", '/a'], ["perl -i -pe 's/a/b/' /a", '/a'],
		['FILE=/a/b\nchmod u+w "$FILE"', '/work/p/u+w', '/a/b'], ['export FILE=/a; rm ${FILE}', '/a'], ['DIR=/a && rm -rf "$DIR/x" $DIR/y', '/a/x', '/a/y'], ['A=/a; B=$A/b; rm "$B"', '/a/b'], ['A=/a; A=c; rm $A', '/work/p/c'], ['rm ${NOPE:-/a}', '/a'], ['rm ${TMPDIR:-/tmp}/x', join(TMP, 'x')], ['rm "$PWD/x"', '/work/p/x'],
		['cd /a && rm b', '/a/b'], ['cd /a; cd ../b; rm c', '/b/c'], ['(cd /a && rm b); rm c', '/a/b', '/work/p/c'], ['cd && rm x', `${HOME}/x`], ['cd -- /a; rm b', '/a/b'], ['cd "$NOPE"; rm /a b', '/a'], ['pushd /a; rm b; popd; rm c /d', '/a/b', '/d'], ['cd -; rm b'], ['cd /a; pushd /b; popd; rm c'],
		...['sudo', 'doas', 'env', 'command', 'exec', 'time', 'timeout 9', 'nohup', 'nice -n 5', 'x | xargs -0', 'if', 'if x; elif', 'while', 'until', 'if x; then', 'for a in b; do', 'if x; then y; else', '!', '{', 'A=1', 'sudo -n env B=2'].map((before) => [`${before} rm /a`, '/a']), ...['export', 'local', 'readonly', 'declare', 'typeset'].map((before) => [`${before} F=/a; rm $F`, '/a']),
		['rm /a>/b', '/a', '/b'], ['cat</x>/b', '/b'], ['cat <<<x>/b', '/b'], ['cat<<EOF>/b\nrm /c\nEOF', '/b'], ['rm /a<<EOF\nEOF', '/a'], ['x <> /a; rm /b', '/b'], ['x >; rm /a', '/a'], ['x > # y\n/a; rm /b', '/b'], ['cat <<EOF; rm /b\nx > /y\nEOF', '/b'], ['cat <<FINISH\nrm /b\nFINISH\nrm /d', '/d'], ['cat <<EOF\nrm /b', ...[]], ['rm $A$B $TMP/x ${TEMP}/y', join(TMP, 'x'), join(TMP, 'y')], ['A=/a; B=b; rm $A/$B', '/a/b'], ['rm ${PWD}/x', '/work/p/x'], ['cd $(x); rm $PWD/a /b', '/b'], ['rm "/a\\\nb"', '/ab'], ['rm /a; echo "没配上; rm /b', '/a'],
		['export HOME=/h; rm ~/x $HOME/y', '/h/x', '/h/y'], ['HOME=$(mktemp -d); echo x > ~/y; rm /a', '/a'], ['dd if=/x of=/a bs=1', '/a'], ['find /a /b -name x -delete', '/a', '/b'], ...['rm', 'mv', 'chmod 644', 'chown me', 'sed -i s/a/b/'].map((tool) => [`find /a -type f -exec ${tool} {} +`, '/a']), ['find /a -execdir rm {} +', '/a'], ["trap 'rm -f /a' EXIT", '/a'],
		['if [ -e /a ]; then rm /a; fi', '/a'], ['for f in 1 2; do rm /a/$f /b; done', '/b'], ['clean() { rm -f /a; }\nclean', '/a'], ['a || rm /a', '/a'], ['a & rm /a', '/a'], ['! rm /a', '/a'], ['rm \\\n  -f \\\n  /a', '/a'], ['rm /a # 删掉 "/b', '/a'], ['rm a#b /c', '/work/p/a#b', '/c'], ['rm "a \\"q\\" b" \'/c d\'', '/work/p/a "q" b', '/c d'], ['rm /a\\ b', '/a b'],
		["bash -c 'rm /a && cd /b && rm c'", '/a', '/b/c'], ['bash -lc "rm /a"', '/a'], ['sh -s <<EOF\nrm /a\nEOF', '/a'], ['X=/a; bash -c "rm $X"', '/a'], ["eval 'rm /a'", '/a'], ['cd /b; bash -c "rm a"', '/b/a'], ...['sh', 'zsh', 'dash', 'ksh', '/bin/bash'].map((shell) => [`${shell} -c 'rm /a'`, '/a']),
		['cat > /a <<\'EOF\'\nrm /b > /c\nEOF\nrm /d', '/a', '/d'], ['cat <<-EOF > /a\n\trm /b\n\tEOF\nrm /d', '/a', '/d'], ['cat <<A <<"B" > /a\nrm /x\nA\nrm /y\nB\nrm /d', '/a', '/d'], ['cat <<< x\nrm /b', '/b'], ['echo > /a /b', '/a'], ['rm /a>&1', '/a'], ['rm /a</x', '/a'], ['cat <<< "x" > /a', '/a'], ['diff <(sort /x) <(sort /y) > /a', '/a'],
		['Remove-Item -Recurse /a', '/a'], ['Set-Content -Path /a -Value 1', '/a', '/work/p/1'], ['Copy-Item x -Destination /a', '/a'], ['Set-Location /a; Remove-Item b', '/a/b'],
	]) assert.deepEqual(at(text).sort(), want.sort(), text);
});

test('命令：只是读、只是提到、算出来的，都不报', () => {
	for (const text of ['cat /a/b', 'ls -la /a > /dev/null 2>&1', 'grep -rn "rm /a" src', 'echo "chmod u+w /a"', "echo 'x > /a'", 'echo rm /a', 'cat < /a', 'sort 0</a', 'x 2>&1 >&2 <&-', "sed 's/a/b/' /a", "sed -n '/x/p' /a", 'cp /a', 'dd if=/a', 'find /a -name "*.js"', 'find /a -exec cat {} +', 'grep -i x /a', 'node -e "if (a > /x/.length) b"', 'test 3 -gt 2', "awk '$1 > /a/' f", 'rm "$(mktemp -d)/x"', 'D=$(mktemp -d); rm -rf "$D" $D/x', 'cd $(mktemp -d); rm x ../y', 'rm `pwd`/x', 'rm $1 "$@"', 'read F; rm $F', 'F=/a; F=$(x); rm "$F"', 'printf "%s" > "$OUT"', '# rm /a', 'x # > /a', '', '   ', '"', "'", '\\', '<<', '<<EOF', ')', '(((', 'rm', 'cd'])
		assert.deepEqual(at(text).filter((one) => one !== '/dev/null'), [], text);
});

test('命令里带的程序：写文件的调用，路径写着或者刚赋给变量的认得；写进文件、不在这里跑的不看', () => {
	const js = (code) => `node --input-type=module <<'EOF'\n${code}\nEOF`, py = (code) => `python3 - <<'EOF'\n${code}\nEOF`;
	for (const [text, ...want] of [
		[js("import { writeFileSync } from 'node:fs';\nconst path = '/a/b';\nwriteFileSync(path, JSON.stringify(x));"), '/a/b'], [js("fs.writeFileSync('/a', '')"), '/a'], [js('await writeFile(`/a/b`, x)'), '/a/b'], [js("const dir = '/a'; writeFileSync(join(dir, 'b'), x)"), '/a'], [js("const dir = '/a';\nfs.appendFileSync(`${dir}/b`, x)"), '/a/b'], [js("fs.rmSync('/a', { recursive: true })"), '/a'], [js("fs.chmodSync('/a', 0o644)"), '/a'], [js("renameSync('/a', '/b')"), '/a', '/b'], [js("copyFileSync('/a', '/b')"), '/b'], [js("cpSync(join(x, 'y'), '/b')"), '/b'], [js("createWriteStream('/a')"), '/a'], [js("openSync('/a', 'w')"), '/a'], [js("writeFileSync('b', '')"), '/work/p/b'], [js("writeFileSync('../b', '')"), '/work/b'], [js("writeFileSync('~/b', '')"), '/work/p/~/b'], [js("const a = '/a', b = 'b'; writeFileSync(`${a}/${b}/${c}`, '')")], [js("const a = '/a', b = 'b'; writeFileSync(`${a}/${b}`, '')"), '/a/b'],
		...['node', 'nodejs', 'deno', 'bun', 'tsx', 'ts-node', '/usr/bin/node', 'python3.12', 'python', 'ruby', 'perl', 'php', 'node.exe'].map((tool) => [`${tool} -e "unlink('/a')"`, '/a']),
		['node -e "require(\'fs\').writeFileSync(\'/a\',\'\')"', '/a'], ["node -e 'fs.unlinkSync(\"/a\")'", '/a'], ['F=/a; node -e "fs.writeFileSync(\'$F\', 1)"', '/a'], ['npx tsx -e "fs.rmSync(\'/a\')"', '/a'], ['cd /a && node -e "fs.rmSync(\'b\')"', '/a/b'],
		[py("open('/a', 'w').write('x')"), '/a'], [py('with open("/a", mode="a") as f: pass'), '/a'], [py('p = "/a"\nopen(p, "wb")'), '/a'], [py("from pathlib import Path\nPath('/a').write_text('x')"), '/a'], [py("p = Path('/a')\np.write_text('x')"), '/a'], [py("(Path('/a') / 'b').write_text('x')"), '/a'], [py("os.remove('/a')\nshutil.rmtree('/b')\nshutil.copy('/c', '/d')\nos.replace('/e', '/f')"), '/a', '/b', '/d', '/e', '/f'], ["python -c \"open('/a','w')\"", '/a'],
	]) assert.deepEqual(at(text).sort(), want.sort(), text);
	for (const text of [js("readFileSync('/a')"), js("const p = '/a'; console.log(p > /x/)"), js("openSync('/a', 'r')"), js("open('/a')"), js('writeFileSync(file, x)'), js("writeFileSync('/a' + name, x)"), js("writeFileSync(join(tmpdir(), 'a'), x)"), js("copyFileSync('/a', target)"), js("rows.filter((row) => row > /a/)"), py("open('/a')"), py("open('/a', 'r')"), py("open('/a', encoding='utf-8')"), py("Path('/a').read_text()"), py("shutil.copy('/a', target)"),
		"cat > /dev/null <<'EOF'\nwriteFileSync('/a', '')\nEOF", 'echo "writeFileSync(\'/a\', 1)"']) assert.deepEqual(at(text).filter((one) => one !== '/dev/null'), [], text);
	// 有的宿主让模型写一段程序来调工具：那不是命令，不按命令看
	assert.deepEqual(at("const a = '/a'; if (x > /b/.length) await tools.bash({ command: 'ls' }); require('fs').writeFileSync(a, '')", { program: true }), ['/a']);
});

test('不知道在哪个目录里跑，只认绝对路径；Windows 的写法', () => {
	assert.deepEqual(written('rm a /b; cd c; rm d; cd /e; rm f', undefined, { windows: false }), ['/b', '/e/f']);
	const win = (text) => written(text, 'D:\\work\\p', { windows: true });
	for (const [text, ...want] of [['echo x > C:\\a\\b', 'C:\\a\\b'], ['rm "C:\\a b\\c"', 'C:\\a b\\c'], ['Remove-Item C:\\a', 'C:\\a'], ['cd C:\\a; rm b', 'C:\\a\\b'], ['rm ..\\x', 'D:\\work\\x'], ['node -e "fs.rmSync(\'C:/a/b\')"', 'C:\\a\\b'], ['Set-Content $env:USERPROFILE\\x 1', win32.resolve('D:\\work\\p', homedir(), 'x'), 'D:\\work\\p\\1'],
		['del /q C:\\a\\b', 'C:\\a\\b'], ['rd /s /q ..\\x', 'D:\\work\\x'], ['copy a.txt C:\\a', 'C:\\a'], ['move /y C:\\a b', 'C:\\a', 'D:\\work\\p\\b'], ['echo x | Out-File -FilePath C:\\a', 'C:\\a'], ['type C:\\a'], ['echo x > $null']]) assert.deepEqual(win(text), want, text);
});

/** 自己用掉了多少 CPU 时间，毫秒。不看钟：机器忙的时候，钟走得再久也不是它慢。 */
const spent = (work) => { const from = process.cpuUsage(); work(); const { user, system } = process.cpuUsage(from); return (user + system) / 1000; };
test('再长再怪的命令也很快', () => {
	for (const text of ['"'.repeat(20_000), "'\\".repeat(20_000), `rm ${'a '.repeat(50_000)}`, `${'('.repeat(20_000)}rm /a`, `node -e "${'writeFileSync('.repeat(5000)}"`, `node -e "${"x = '".repeat(8000)}"`, `cat ${'<<A '.repeat(3000)}\n${'x\n'.repeat(3000)}`, `node -e "${'join('.repeat(8000)}"`, `x > ${'$'.repeat(30_000)}`, '\\\n'.repeat(20_000)]) {
		const took = spent(() => written(text, '/work/p')); assert.ok(took < 1500, `${text.slice(0, 20)}… 用了 ${Math.round(took)} 毫秒`);
	}
});
