import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseAcceptance } from '../lib/acceptance-text.js';

const result = (checks = [], files = [], criteria = []) => ({ checks, files, criteria, errors: [] });
const delivery = command => ({ command, stage: 'delivery' });

test('没有独立声明：普通消息、示例、转述、否定都不是指令', () => {
	for (const text of ['', '请运行 node --test', '测试命令：npm test', '请把验收命令：npm test 写到说明里。',
		'不要执行验收命令：node a', 'Not acceptance commands: node a', '验收命令（示例）：node a',
		'例如：验收命令：npm test', '示例：\n验收命令：npm test', 'Example:\nAcceptance commands: make test',
		'不要执行以下命令：\n验收命令：node a', '“验收命令：node a”', '`Merge checks: make test`',
		'以下仅为示例：\n验收命令：node a', 'Example:\n\nAcceptance commands: make test',
		'验收命令：不要运行 node a', 'Acceptance commands: do not run npm test', 'Acceptance commands: none',
		'请不要运行以下验收命令：\n验收命令：node a', 'Acceptance commands: example: npm test',
		'## 示例\n验收命令：node a', '验收命令：示例：node a',
		'> Acceptance commands:\n> node a', '```sh\n验收命令：node a\n```', '~~~text\nProtected files: a\n~~~',
		'````md\n```\n验收要求：不是要求\n```\n````', '```\nMerge checks: npm test'])
		assert.equal(parseAcceptance(text), null, text);
});

test('标题为空、命令和注释分不清时报告行号，不把猜测放进命令', () => {
	for (const text of ['验收命令：', '验收要求：\n\n', 'Protected files:', 'Merge checks:\n```bash\n```',
		'验收命令：\n```js\nnode x\n```', '验收命令：\n```sh\nnode x', '验收命令：node a（只能本地运行）',
		'验收命令：node a (when ready)', '验收命令：node a # please run', '验收命令：node a // optional',
		'验收命令：node a 这条只能本地运行', '验收命令：node a [optional]', '验收命令：node a — optional',
		'验收命令：\n```shell\ncat <<EOF\nnode a\nEOF\n```', '验收命令：\n```sh\nnode a\n# unknown\n```',
		'验收命令：`node a` 或 `node b`', '验收命令：`node a` please', '验收命令：`node a', '验收命令：``',
		'验收命令：\n```sh\nnode a \\\n --test\n```', '验收命令：\n> node a']) {
		const parsed = parseAcceptance(text);
		assert.deepEqual(parsed.checks, [], text);
		assert.match(parsed.errors[0] ?? '', /line \d+/i, text);
	}
	const parsed = parseAcceptance('验收命令：\n合并验收命令：\n验收标准：可离线使用');
	assert.equal(parsed.errors.length, 2);
	assert.deepEqual(parsed.criteria, ['可离线使用']);
});

test('计数必须是正的安全整数，不能截掉坏后缀再当命令执行', () => {
	for (const note of ['[minPassed=0]', '[minPassed=-1]', '[minPassed=1.5]', '[minPassed=NaN]', '[minPassed=]',
		'[minPassed=9007199254740992]', '[minPassed=1] [minPassed=2]', '[minPassed=3', '[minPassed=3] more',
		'（1,96 条已确认的历史用例）', '（约 50 条用例）', '（0 条用例）', '（2 条用例） [minPassed=2]']) {
		const parsed = parseAcceptance(`验收命令：node check.js ${note}`);
		assert.deepEqual(parsed.checks, [], note);
		assert.ok(parsed.errors.length, note);
	}
});

test('实测原文：项目根目录说明、千位分隔符和说明文字不进入命令，也不推断文件', () => {
	const parsed = parseAcceptance(`验收命令（在项目根目录运行）：
1. node --test test/rich-message.test.js
2. node /tmp/accept/mentions.mjs（1,968 条已确认的历史用例，会列出失败项，不能修改）`);
	assert.deepEqual(parsed, result([delivery('node --test test/rich-message.test.js'),
		{ ...delivery('node /tmp/accept/mentions.mjs'), minPassed: 1968 }]));
});

test('按标题分区，只有合并检查标 merge；保留内部空白、大小写、引号和参数', () => {
	const command = `node  --test --test-name-pattern="a  (b) # c" '测试 文件.js'`;
	const text = ['目标是修复测试。', '合并验收命令：npm run lint', 'Acceptance commands:', `- \`${command}\` [minPassed=1968]`,
		'* npm run test:merge', 'Merge checks: `make test`', '只读验收文件：`test/a b.js`', 'Protected files:',
		'1) /tmp/a.mjs', '2. fixtures/b.json', '验收要求：不能修改测试。', '验收标准：npm test', '人工验收：不要闪屏',
		'Acceptance criteria:', '+ Runs offline', '- Error: show a helpful message'].join('\r\n');
	assert.deepEqual(parseAcceptance(text), result([{ command: 'npm run lint', stage: 'merge' }, { ...delivery(command), minPassed: 1968 },
		delivery('npm run test:merge'), { command: 'make test', stage: 'merge' }], ['test/a b.js', '/tmp/a.mjs', 'fixtures/b.json'],
		['不能修改测试。', 'npm test', '不要闪屏', 'Runs offline', 'Error: show a helpful message']));
});

test('紧跟命令标题的 shell 围栏才是命令，结束后恢复普通文本', () => {
	const text = ['```sh', 'node unrelated', '```', 'Merge checks:', '```bash', 'npm test', 'node check.js [minPassed=42]', '```',
		'not a command', '验收命令：', '~~~shell', 'make test', '~~~', '```sh', 'node unrelated', '```', '验收标准：手工核对'].join('\n');
	assert.deepEqual(parseAcceptance(text), result([{ command: 'npm test', stage: 'merge' }, { command: 'node check.js', stage: 'merge', minPassed: 42 },
		delivery('make test')], [], ['手工核对']));
});

test('示例段结束后恢复声明；列表后的散文不当作命令', () => {
	const text = 'Example:\nAcceptance commands: make demo\n\n验收命令：\n- npm test\nPlease document the result.';
	assert.deepEqual(parseAcceptance(text), result([delivery('npm test')]));
	assert.deepEqual(parseAcceptance('示例：\n```text\n验收命令：node a\n```\n验收命令：node b'), result([delivery('node b')]));
});

test('多行声明保留顺序，空行和其它标题结束正文，文字标准不解释为命令', () => {
	const text = '验收命令：\nnode a\nnode b\n\n请同时修复文档。\nAcceptance criteria: `npm test` [minPassed=3]\n\n验收命令：\n- npm test\n说明：不改界面';
	assert.deepEqual(parseAcceptance(text), result([delivery('node a'), delivery('node b'), delivery('npm test')], [], ['`npm test` [minPassed=3]']));
});
