import { createHash } from 'node:crypto';
import fs, { constants } from 'node:fs';
import { isAbsolute, join, parse, relative, resolve, sep } from 'node:path';
import { parseTests } from './counters.js';

const privateName = /^(?:\.git|\.ai-team|\.env(?:\..*)?|\.npmrc|\.netrc|\.git-credentials|\.ssh|\.aws|\.gnupg|\.kube|\.?credentials?(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)|.*\.(?:pem|p12|pfx|key))$/i;
// 只展开系统自带的别名，不能用 realpath 把人类指定的路径里的链接也抹掉。
const systemPath = (path) => process.platform === 'darwin' ? path.replace(/^\/(tmp|var|etc)(?=\/|$)/, '/private/$1') : path;

function regular(file) {
	let at = parse(file).root, stat;
	for (const part of file.slice(at.length).split(sep)) {
		at = join(at, part);
		stat = fs.lstatSync(at, { bigint: true });
		if (stat.isSymbolicLink()) throw new Error(`Symbolic links are not allowed in acceptance files: ${at}`);
	}
	if (!stat.isFile()) throw new Error(`Expected a regular acceptance file: ${file}`);
	return stat;
}

function digest(path, refuse) {
	const file = systemPath(path), before = regular(file), real = fs.realpathSync.native(file);
	if (refuse?.(path) !== undefined || (real !== path && refuse?.(real) !== undefined)) throw new Error('The host refused access to an acceptance file.');
	const fd = fs.openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
	// 打开后再核对文件身份；读完后确认取摘要期间没有被改写。
	function unchanged() {
		const stat = fs.fstatSync(fd, { bigint: true });
		if (!stat.isFile() || ['dev', 'ino', 'size', 'mtimeNs', 'ctimeNs'].some((key) => stat[key] !== before[key])) throw new Error(`Acceptance file changed while reading: ${path}`);
	}
	try {
		unchanged();
		const hash = createHash('sha256'), chunk = Buffer.allocUnsafe(64 * 1024);
		let n;
		while ((n = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) hash.update(chunk.subarray(0, n));
		unchanged();
		return hash.digest('hex');
	} finally { fs.closeSync(fd); }
}

const outside = (rel) => isAbsolute(rel) || rel === '..' || rel.startsWith(`..${sep}`);
function proof(root, dir, name, refuse) {
	if (typeof name !== 'string' || !name || name.split(/[\\/]/).includes('..') || /^[a-z]:(?![\\/])/i.test(name)) throw new Error('Invalid acceptance file path.');
	const source = resolve(root, name);
	// 只检查指定路径中的保留名，宿主的临时工作树本身就在 .ai-team/tmp 下。
	const parts = source.slice(parse(source).root.length).split(sep);
	if (parts.some((part) => privateName.test(part) || (process.platform === 'win32' && /:|[. ]$/.test(part)))) throw new Error('Private files cannot be used for acceptance.');
	let rel = relative(systemPath(resolve(root)), systemPath(source));
	if (outside(rel)) {
		if (!isAbsolute(name)) throw new Error('External acceptance files require an absolute path.');
		// 不区分大小写的卷上，同一项目的另一种拼写不能当成外部文件。
		regular(systemPath(source));
		rel = relative(fs.realpathSync.native(root), fs.realpathSync.native(source));
	}
	const path = outside(rel) ? source : rel;
	return { path, sha256: digest(resolve(dir, path), refuse) };
}

export function pinFiles(root, files, refuse) {
	return files.map((file) => proof(root, root, file, refuse));
}

export function verifyFiles(root, dir, pins, refuse) {
	try {
		for (const { path, sha256 } of pins) {
			if (proof(root, dir, path, refuse).sha256 !== sha256) return `Acceptance file changed: ${path}`;
		}
		return null;
	} catch (error) { return `Cannot verify acceptance file: ${error.message}`; }
}

export function judgeHumanCheck({ minPassed }, row) {
	if (row.timedOut) return 'Acceptance command timed out.';
	if (!row.ok || row.code !== 0) return 'Acceptance command failed.';
	// 普通统计会累加多份自报且忽略其他报告；人类验收不允许叠加，也不能盖住工具报出的失败。
	const text = String(row.output).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '');
	if (minPassed && (text.match(/^(?:\S+[:|]\s+)?[#ℹ]\s+pass\s+\d+\s*$/gm) ?? []).length > 1) return 'Multiple TAP summaries cannot be used for a minimum test count.';
	if (text.includes('AI_TEAM_RESULT')) {
		// 和 parseTests 一样先截取每行开头再去掉行尾空白；不能把回显命令里的字符串也当成报告。
		const reports = text.split(/\r\n?|\n/).filter(line => /AI_TEAM_RESULT passed=\d+ failed=\d+$/.test(line.slice(0, 500).trimEnd()));
		if (reports.length > 1) return 'Multiple AI_TEAM_RESULT summaries cannot be used for acceptance.';
		const native = parseTests(text.replaceAll('AI_TEAM_RESULT', ''));
		if (native.failed > 0) return 'The test report contains failures.';
		if (minPassed && native.passed !== null && native.passed < minPassed) return `Only ${native.passed} tests passed; at least ${minPassed} required.`;
	}
	const { passed, failed } = parseTests(text);
	if (failed > 0) return 'The test report contains failures.';
	if (minPassed === undefined) return null;
	if (!Number.isSafeInteger(minPassed) || minPassed < 1) return 'Invalid minimum test count.';
	if (!Number.isSafeInteger(passed)) return `Cannot count passed tests; at least ${minPassed} required.`;
	return passed < minPassed ? `Only ${passed} tests passed; at least ${minPassed} required.` : null;
}
