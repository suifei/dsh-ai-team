/** 只读人类明确列出的声明。不补文件、不判断是否授权，也不运行命令。 */
import { titles, bullet, example, denied, location, countNote } from './acceptance-names.js';
const isCommand = kind => kind === 'merge' || kind === 'delivery';

// 冒号前必须整个标题相符。只认已知的运行位置，不能吞掉“示例”“不要执行”等限定词。
function heading(line) {
	const match = /^([^:：]+)[:：]\s*(.*)$/.exec(line.replace(/^#{1,6}\s+/, ''));
	if (!match) return null;
	const label = match[1].trim().toLowerCase();
	const kind = titles.get(label.replace(location, ''));
	return kind && { kind, value: match[2] };
}

function unquote(text) {
	if (!text.includes('`')) return text;
	return /^`([^`]+)`$/.exec(text)?.[1].trim() ?? '';
}

// 先拆确定的后缀，再拆 Markdown。不拆词再拼接命令，以免改写参数、引号或空格。
function check(text, stage, shell) {
	const note = countNote.exec(text);
	const body = note ? text.slice(0, note.index).trimEnd() : text;
	const command = shell ? body : unquote(body);
	const item = { command, stage };
	if (note) {
		const count = note[1] ?? note[2];
		item.minPassed = Number(count.replaceAll(',', ''));
		if (!/^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(count) || !Number.isSafeInteger(item.minPassed) || item.minPassed < 1)
			return 'Expected a positive safe integer for minPassed.';
	}
	// 引号里的注释符、括号是参数。遇到不明注释或多行脚本，不替用户猜命令边界。
	const bare = command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, 'arg');
	if (/\[\s*minPassed/i.test(bare)) return 'Invalid or repeated minPassed suffix.';
	const comment = /[`'"（）()，。；]|\s(?:#|\/\/|—|\[|\p{Script=Han}+(?:\s|$))/u;
	if (denied.test(bare) || !/^[\w./~$]/.test(bare) || comment.test(bare) || /<<|(?:\\|&&|\|)$/.test(bare))
		return 'Ambiguous acceptance command. Use one command per line without commentary.';
	return item;
}

/** 声明以行为单位；没声明和声明了却无法解析是两种结果。 */
export function parseAcceptance(text) {
	const lines = text.split(/\r\n?|\n/);
	const result = { checks: [], files: [], criteria: [], errors: [] };
	let section, declared = false, inExample = false;
	const error = (at, message) => result.errors.push(`Line ${at + 1}: ${message}`);
	function end() {
		if (section?.empty) error(section.at, 'Empty acceptance declaration.');
		section = null;
	}
	function add(value, at, shell = false) {
		section.empty = false;
		const { kind } = section;
		if (kind === 'criteria') result.criteria.push(value);
		else if (kind === 'files') {
			const path = unquote(value);
			if (!path || (path === value && /\s/.test(path))) error(at, 'Use one file per line; wrap paths containing spaces in backticks.');
			else result.files.push(path);
		} else {
			const item = check(value, kind, shell);
			if (typeof item === 'string') error(at, item);
			else result.checks.push(item);
		}
	}
	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i].trim();
		if (!raw) {
			if (!section?.empty) end();
			inExample = false;
			continue;
		}
		const line = raw.replace(bullet, '');
		const fence = /^(`{3,}|~{3,})(.*)$/.exec(line);
		if (fence) {
			// 围栏内不识别声明；只有紧跟命令标题、完整闭合的 shell 块能提供命令。
			const start = i, marker = fence[1];
			const close = new RegExp(`^${marker[0]}{${marker.length},}$`);
			while (++i < lines.length && !close.test(lines[i].trim())) { /* 找到配对的围栏 */ }
			if (section?.empty && isCommand(section.kind)) {
				if (i === lines.length || !/^(?:sh|bash|shell|zsh)$/i.test(fence[2].trim())) {
					error(start, 'Expected a closed shell code block.');
					section.empty = false;
				} else {
					// 同一块里可能有续行或脚本正文，不能只拿其中看似有效的几行。
					const before = result.checks.length, errors = result.errors.length;
					for (let j = start + 1; j < i; j++) if (lines[j].trim()) add(lines[j].trim(), j, true);
					if (errors !== result.errors.length) result.checks.length = before;
				}
			}
			end();
			inExample = false;
			continue;
		}
		if (example.exec(line)?.[0] === line || (denied.test(line) && /[:：]$/.test(line))) {
			inExample = true;
			while (i + 1 < lines.length && !lines[i + 1].trim()) i++;
		}
		if (inExample || line.startsWith('>')) { end(); continue; }
		const title = heading(line);
		if (title) {
			end();
			if (isCommand(title.kind) && (denied.test(title.value) || example.test(title.value))) continue;
			declared = true;
			section = { kind: title.kind, at: i, empty: true, list: bullet.test(title.value) };
			if (title.value) add(title.value.replace(bullet, ''), i);
		} else if (section) {
			if (raw !== line) section.list = true;
			else if (section.list || /^(?:#{1,6}\s|[\p{L} ]+：|[\p{L} ]+:\s)/u.test(line)) { end(); continue; }
			add(line, i);
		}
	}
	end();
	return declared ? result : null;
}
