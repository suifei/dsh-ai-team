import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { pinFiles, verifyFiles, judgeHumanCheck } from '../lib/acceptance-proof.js';

const digest = (data) => createHash('sha256').update(data).digest('hex');
const refuse = () => undefined;
function put(path, data = 'private fixture bytes') {
	fs.mkdirSync(dirname(path), { recursive: true });
	fs.writeFileSync(path, data);
	return path;
}
function box(t, parent = tmpdir()) {
	const base = fs.mkdtempSync(join(parent, 'acceptance-'));
	t.after(() => fs.rmSync(base, { recursive: true, force: true }));
	const root = join(base, 'project'), dir = join(root, '.ai-team/tmp/copy/r');
	fs.mkdirSync(dir, { recursive: true });
	return { base, root, dir };
}

test('项目内绝对路径也在候选版核对；项目外的只核对原件，按原始字节分块取摘要', (t) => {
	const { base, root, dir } = box(t), path = join('cases', '样本.bin'), data = Buffer.alloc(256 * 1024 + 1, 255);
	const source = put(join(root, path), data), external = put(join(base, 'project-old', 'suite'));
	const pins = pinFiles(root, [source, external], refuse);
	assert.deepEqual(pins, [{ path, sha256: digest(data) }, { path: external, sha256: digest('private fixture bytes') }]);
	assert.deepEqual(pinFiles(root, [path], refuse), [pins[0]]);
	assert.match(verifyFiles(root, dir, pins, refuse), /[a-z]/i);
	put(join(dir, path), data); put(source, 'unrelated change');
	assert.equal(verifyFiles(root, dir, pins, refuse), null);
	data[data.length - 1] = 0; put(join(dir, path), data);
	assert.match(verifyFiles(root, dir, [{ ...pins[0], path: source }], refuse), /changed|mismatch/i);
	put(external, 'different');
	assert.match(verifyFiles(root, dir, [pins[1]], refuse), /changed|mismatch/i);
});

test('在打开文件前拒绝越界、内部目录、凭据、非普通文件和宿主禁止的路径，不泄露内容', (t) => {
	const { root, dir, base } = box(t), external = put(join(base, 'host'));
	const files = ['.git/config', 'nested/.AI-TEAM/hub.db', '.env.local', '.npmrc', '.netrc', '.ssh/config', 'id_ed25519', 'credentials.json', '.credentials.yaml', 'private.pem', 'secret.key'];
	for (const file of [...files, 'blocked']) for (const at of [root, dir]) put(join(at, file));
	const no = (path) => [external, join(root, 'blocked'), join(dir, 'blocked')].includes(path) ? 'denied' : undefined;
	const open = t.mock.method(fs, 'openSync');
	for (const path of [...files, '../host', 'nested', external, 'blocked', join(root, '.git/config')]) {
		assert.throws(() => pinFiles(root, [path], no), (e) => /[a-z]/i.test(e.message) && !e.message.includes('private fixture bytes'), path);
		const error = verifyFiles(root, dir, [{ path, sha256: digest('private fixture bytes') }], no);
		assert.match(error, /[a-z]/i, path); assert.doesNotMatch(error, /private fixture bytes/);
	}
	assert.equal(open.mock.callCount(), 0);
});

test('项目内外的中间层链接、候选版偷换的目录和文件链接都不跟随', (t) => {
	const { base, root, dir } = box(t), file = put(join(root, 'cases/run'));
	const pins = pinFiles(root, ['cases/run'], refuse);
	for (const path of [join(root, 'alias'), join(base, 'alias'), join(dir, 'cases')]) fs.symlinkSync(dirname(file), path, 'junction');
	for (const path of ['alias/run', join(base, 'alias/run')]) assert.throws(() => pinFiles(root, [path], refuse), /link/i);
	assert.match(verifyFiles(root, dir, pins, refuse), /link/i);
	if (process.platform !== 'win32') {
		fs.symlinkSync(file, join(root, 'link'));
		assert.throws(() => pinFiles(root, ['link'], refuse), /link/i);
	}
});

test('系统临时目录别名不算项目链接，绝对路径的两种写法都指向候选版', (t) => {
	const { root, dir } = box(t, process.platform === 'darwin' ? '/tmp' : tmpdir());
	const file = put(join(root, 'suite')), real = fs.realpathSync.native(file);
	assert.deepEqual(pinFiles(root, [real], refuse), pinFiles(root, ['suite'], refuse));
	assert.match(verifyFiles(dirname(real), dir, [{ path: file, sha256: digest('private fixture bytes') }], refuse), /[a-z]/i);
	assert.throws(() => pinFiles(root, ['suite'], (path) => path === real ? 'denied' : undefined), /refused/i);
	const otherCase = join(dirname(root), 'PROJECT', 'suite');
	if (fs.existsSync(otherCase)) assert.equal(pinFiles(root, [otherCase], refuse)[0].path, 'suite');
});

const check = { command: 'run suite', stage: 'final' };
const ok = (output) => ({ ok: true, code: 0, timedOut: false, output });
const result = (passed, failed = 0) => `AI_TEAM_RESULT passed=${passed} failed=${failed}`;

test('只在正常退出、没有失败、又未要求数量时允许没有汇总', () => {
	assert.equal(judgeHumanCheck(check, ok('done')), null);
	for (const change of [{ ok: false }, { code: 1 }, { code: null }, { timedOut: true }]) assert.match(judgeHumanCheck(check, { ...ok(result(1968)), ...change }), /[a-z]/i);
	for (const output of [result(1968, 1), '# pass 1968\n# fail 1', 'Tests: 1 failed, 3 passed, 4 total', `not ok 1 - broken\n${result(1968)}`]) {
		assert.match(judgeHumanCheck(check, ok(output)), /fail/i);
	}
});

test('最低通过数只看通过的测试，读不出来、少了、重复或冲突的汇总都不能过关', () => {
	const judge = (output) => judgeHumanCheck({ ...check, minPassed: 1968 }, ok(output));
	assert.equal(judge(result(1968)), null);
	assert.equal(judge(`> node -e "console.log('${result(1968)}')"\n${result(1968)}`), null);
	assert.equal(judge('# pass 1969\n# fail 0'), null);
	assert.match(judge('done'), /1968/);
	assert.match(judge(result(1949)), /1949.*1968/);
	assert.match(judgeHumanCheck({ ...check, minPassed: 0 }, ok('')), /[a-z]/i);
	for (const output of [
		`${result(1949)}\n${result(19)}`, `${result(984)}\n${result(984)}`, `\x1b[32m${result(1968)}\x1b[0m\r\n${result(1949)}`,
		`web: start\nweb: ${result(1)}\nweb: ${result(1968)}`, `${result(1949)}\u00a0\n${result(19)}`, `${result(1949)}\n${result(19)}${' '.repeat(500)}x`,
	]) {
		assert.match(judge(output), /[a-z]/i);
	}
});

test('最低通过数不接受自报总数掩盖原始报告的缺口',()=>{
	assert.match(judgeHumanCheck({...check,minPassed:1968},ok('# pass 1949\n# fail 0\nAI_TEAM_RESULT passed=1968 failed=0')),/1949/);
});

test('存在最低数时，不能把重复的两份 TAP 报告加起来过关',()=>{
	for(const prefix of ['#','ℹ'])assert.match(judgeHumanCheck({...check,minPassed:1968},ok(`${prefix} pass 984\n${prefix} fail 0\n`.repeat(2))),/multiple/i);
});
