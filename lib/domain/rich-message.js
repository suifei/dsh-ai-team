/**
 * 主对话「需求内容」：文字 + 图片/文件附件 + @成员（#65）。
 *
 * 文渊阁对话框与 DSH 标准会话（宿主会话转发）共用这一份：
 * - 附件只收 DSH 附件存储已落盘的持久引用（ImageBlock / FileBlock 的 `attachment`），
 *   形状与官方 `ImageAttachmentRef` / `FileAttachmentRef` 一致，原样交给成员会话；
 * - @成员按项目花名册识别，长名优先（「玄策2」不被「玄策」截走）；
 * - 交给成员的内容 = 一段文字 + 附件块，顺序与 Human 提交时一致。
 */

import { isIP } from 'node:net';

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
export const MAX_ATTACHMENTS = 10;

const isId = (value) => typeof value === 'string' && value.trim() !== '' && value.length <= 256;
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;

/** 一个附件块 → 规范化块；形状不对返回 null（不猜、不补）。 */
export function normalizeAttachment(block) {
	const ref = block?.attachment;
	if (block?.type === 'image') {
		if (!isId(ref?.attachmentId) || !IMAGE_TYPES.has(ref?.mediaType) || !isCount(ref?.bytes) || !isCount(ref?.width) || !isCount(ref?.height)) return null;
		return {
			type: 'image',
			attachment: {
				attachmentId: ref.attachmentId,
				mediaType: ref.mediaType,
				bytes: ref.bytes,
				width: ref.width,
				height: ref.height,
				...(typeof ref.name === 'string' && ref.name !== '' ? { name: ref.name.slice(0, 200) } : {}),
				...(isCount(ref.originalDimensions?.width) && isCount(ref.originalDimensions?.height)
					? { originalDimensions: { width: ref.originalDimensions.width, height: ref.originalDimensions.height } }
					: {}),
			},
		};
	}
	if (block?.type === 'file') {
		if (!isId(ref?.attachmentId) || !isCount(ref?.bytes) || typeof ref?.name !== 'string') return null;
		return { type: 'file', attachment: { attachmentId: ref.attachmentId, bytes: ref.bytes, name: ref.name.slice(0, 200) } };
	}
	return null;
}

/** 附件列表 → 规范化列表（去掉坏块与重复，封顶 MAX_ATTACHMENTS）。 */
export function normalizeAttachments(list) {
	const out = [];
	const seen = new Set();
	for (const block of Array.isArray(list) ? list : []) {
		const normalized = normalizeAttachment(block);
		if (normalized === null) continue;
		const key = `${normalized.type}:${normalized.attachment.attachmentId}`;
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(normalized);
		if (out.length >= MAX_ATTACHMENTS) break;
	}
	return out;
}

/**
 * 正文里 @ 到的成员 id（按出现顺序去重）。只认在岗的 agent 成员；长名优先匹配，
 * 名字后面紧跟什么都行（中文里「@玄策看下」很常见）。
 */
export function findMentions(body, members, { leadingOnly = false } = {}) {
	if (typeof body !== 'string' || !body.includes('@')) return [];
	// 任务讨论用开头连续的 @ 名单定向投递。正文里的转述、邮箱和引用不追加收件人。
	if (leadingOnly) body = body.trimStart().replace(/@[ \t　]+/g, '@');
	const roster = (Array.isArray(members) ? members : Object.values(members ?? {}))
		.filter((member) => member?.kind === 'agent' && member.status !== 'retired' && typeof member.name === 'string' && member.name.trim() !== '')
		.map((member) => ({ id: member.id, name: member.name.trim(), sessionId: member.sessionId ?? null }))
		.sort((a, b) => b.name.length - a.name.length);
	const hits = [];
	const prose = mentionProse(body);
	const eligible = (at) => prose[at] === '@' && !escapedAt(body, at);
	// DSH 标准会话输入框的 @ 插入的是会话链接 `@[名字](dsh-session:<base64url 的 JSON 会话 id>)`
	// （il2c 11-17 20:53 实机：「@[tony老师](dsh-session:…)」没叫醒 tony 老师）。先按会话 id 对上成员，对不上再按名字。
	for (const match of body.matchAll(DSH_SESSION_MENTION)) {
		if (!eligible(match.index) || !prose.startsWith(match[0], match.index)) continue;
		const sessionId = decodeSessionRef(match[2]);
		const byName = roster.find((member) => member.name === match[1].trim());
		const bySession = sessionId === null ? undefined : roster.find((member) => member.sessionId === sessionId);
		const hit = bySession ?? byName;
		if (hit !== undefined) hits.push([match.index, hit.id, match.index + match[0].length]);
	}
	for (let at = body.indexOf('@'); at !== -1; at = body.indexOf('@', at + 1)) {
		if (!eligible(at)) continue;
		const hit = roster.find((member) => prose.startsWith(member.name, at + 1));
		if (hit !== undefined) hits.push([at, hit.id, at + 1 + hit.name.length]);
	}
	const ids = [];
	let end = 0;
	for (const [at, id, next] of hits.sort((a, b) => a[0] - b[0])) {
		if (leadingOnly && !/^[ \t　,，、]*$/.test(body.slice(end, at))) break;
		if (!ids.includes(id)) ids.push(id);
		end = next;
	}
	return ids;
}

function escapedAt(text, at) {
	let start = at;
	while (start > 0 && text[start - 1] === '\\') start--;
	return (at - start) % 2 === 1;
}

function markdownColumns(line) {
	let extra = 0;
	return line.replace(/\t/g, (_, index) => {
		const width = 4 - (index + extra) % 4;
		extra += width - 1;
		return ' '.repeat(width);
	});
}

// Thematic breaks take precedence over list markers. A setext underline
// also terminates the preceding paragraph, including any open code span.
function paragraphEnd(line, inParagraph) {
	return /^ {0,3}(?:(?:\* *){3,}|(?:- *){3,}|(?:_ *){3,})$/.test(line) ||
		(inParagraph && /^ {0,3}(?:=+|-+) *$/.test(line));
}

// A backtick in the info string prevents a backtick fence from opening,
// including when deciding whether a lazy continuation exits a container.
const FENCE_OPENER = /^ {0,3}(`{3,}(?!`)(?=[^`]*$)|~{3,})/;

// Accept bracketed IP literals only after checking the original spelling.
const EMAIL = /(?:"(?:\\[^\r\n]|[^"\\\r\n])*"|(?<![\p{L}\p{M}\p{N}!#$%&'*+\/=?^_`{|}~.-])[\p{L}\p{M}\p{N}!#$%&'*+\/=?^_`{|}~.-]+)@(?:(?:[\p{L}\p{M}\p{N}-]+\.)+[\p{L}\p{M}\p{N}-]+|\[(?:[Ii][Pp][Vv]6:)?[a-fA-F0-9:.]+\])/gu;

// A hint only for ambiguous Chinese full stops. Han labels decoded from
// https://data.iana.org/TLD/tlds-alpha-by-domain.txt (2026122900).
// Never look up a user's message on the network.
const hanDomainSuffixes = new Set([
	'世界 中信 中国 中國 中文网 亚马逊 企业 佛山 信息 健康 八卦 公司 公益 台湾 台灣',
	'商城 商店 商标 嘉里 嘉里大酒店 在线 大拿 天主教 娱乐 家電 广东 微博 慈善 我爱你 手机',
	'招聘 政务 政府 新加坡 新闻 时尚 書籍 机构 淡马锡 游戏 澳門 点看 移动 组织机构 网址',
	'网店 网站 网络 联通 谷歌 购物 通販 集团 電訊盈科 飞利浦 食品 餐厅 香格里拉 香港',
].join(' ').split(' '));

// Preserve offsets for both mention forms. The marker also keeps skipped text
// from looking like a separator in the leading list.
function mentionProse(text) {
	const masked = text.split('');
	const hide = (start, end) => masked.fill('\0', start, end);
	let paragraph = '';
	let paragraphStart = 0;
	const flush = () => {
		const runs = [...paragraph.matchAll(/`+/g)];
		const next = new Map();
		const closes = [];
		for (let i = runs.length - 1; i >= 0; i--) {
			const length = runs[i][0].length;
			// A backslash escapes the first tick only in the opening run.
			closes[i] = next.get(length - Number(escapedAt(paragraph, runs[i].index)));
			next.set(length, i);
		}
		// Resolve code spans before matching quotes. A quoted local part can
		// surround an entire span, but neither quote may come from inside it.
		for (let i = 0; i < runs.length; i++) {
			const { index, 0: run } = runs[i];
			const escaped = escapedAt(paragraph, index);
			const length = run.length - Number(escaped);
			const close = closes[i];
			if (!length || close === undefined) continue;
			hide(paragraphStart + index + Number(escaped), paragraphStart + runs[close].index + length);
			i = close;
		}
		// A Chinese full stop can also separate domain labels. For an
		// ambiguous Chinese sentence prefer a real mention unless there
		// is an address cue such as a tagged mailbox or ASCII labels.
		const prose = runs.length ? masked.slice(paragraphStart, paragraphStart + paragraph.length).join('') : paragraph;
		const addresses = prose.replace(/[。．｡]/g, '.');
		const emails = [...addresses.matchAll(EMAIL)].filter(({index, 0: address}) => {
			const at = address.lastIndexOf('@');
			const domain = paragraph.slice(index + at + 1, index + address.length);
			if (domain.startsWith('[')) {
				const literal = domain.slice(1, -1);
				return /^IPv6:/i.test(literal) ? isIP(literal.slice(5)) === 6 : isIP(literal) === 4;
			}
			return domain.includes('.') || /[A-Za-z0-9][。．｡][A-Za-z0-9]/.test(domain) ||
				hanDomainSuffixes.has(domain.split(/[。．｡]/).at(-1)) ||
				/[\p{L}\p{N}][+._-][\p{L}\p{N}]/u.test(prose.slice(index, index + at));
		});
		// Ignore @ inside quoted local parts as well as the address separator.
		for (const email of emails) {
			const start = paragraphStart + email.index;
			for (const { index } of email[0].matchAll(/@/g)) hide(start + index, start + index + 1);
		}
		paragraph = '';
	};
	const containers = [];
	let fence;
	for (const { 0: raw, index } of text.matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
		if (!raw) break;
		// Expand tabs only for block detection. Inline ranges use raw offsets.
		let line = markdownColumns(raw.replace(/[\r\n]+$/, ''));
		let depth = 0;
		for (const container of containers) {
			const prefix = container === 'quote' ? /^ {0,3}>[ \t]?/.exec(line)?.[0]
				: line.startsWith(' '.repeat(container)) ? ' '.repeat(container) : undefined;
			if (prefix === undefined) break;
			line = line.slice(prefix.length);
			depth++;
		}
		const blank = /^[ \t]*$/.test(line);
		// Blank lines inside a list fence may omit the list indentation.
		// A missing blockquote marker still ends that quote and its fence.
		if (fence && blank && !containers.slice(depth,fence.depth).includes('quote')) {
			hide(index, index + raw.length);
			continue;
		}
		const nextBlock = FENCE_OPENER.test(line) || /^ {0,3}(?:>|(?:[-+*]|\d{1,9}[.)])[ \t]+|#{1,6}(?:\s|$))/.test(line);
		const lazy = !fence && paragraph && !blank && !nextBlock;
		if (depth < containers.length && !lazy) {
			flush();
			if (fence && depth < fence.depth) fence = undefined;
			// A blank can separate paragraphs within a list item.
			if (!blank || containers.slice(depth).includes('quote')) containers.length = depth;
		}
		if (fence) {
			hide(index, index + raw.length);
			const end = /^ {0,3}(`+|~+)[ \t]*$/.exec(line)?.[1];
			if (end?.[0] === fence.marker[0] && end.length >= fence.marker.length) fence = undefined;
			continue;
		}
		if (paragraphEnd(line, !!paragraph)) {
			flush();
			continue;
		}
		// An ordered list starting at a number other than one cannot
		// interrupt prose within the same block. On exiting a quote or
		// list item the previous paragraph has already been flushed.
		const continuation = paragraph && /^ {0,3}(\d{1,9})[.)] +/.exec(line);
		if (!blank && (!continuation || Number(continuation[1]) === 1)) {
			for (let prefix; (prefix = /^ {0,3}(?:>[ \t]?|(?:[-+*]|\d{1,9}[.)])[ \t]{1,4})/.exec(line));) {
				flush();
				containers.push(prefix[0].includes('>') ? 'quote' : prefix[0].length);
				line = line.slice(prefix[0].length);
				if (paragraphEnd(line, false)) break;
			}
		}
		const opener = FENCE_OPENER.exec(line)?.[1];
		if (opener) {
			flush();
			fence = { marker: opener, depth: containers.length };
			hide(index, index + raw.length);
		} else if (/^[ \t]*$/.test(line)) {
			flush();
		} else {
			const heading = /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line);
			if (heading) flush();
			if (!paragraph) paragraphStart = index;
			paragraph += raw;
			if (heading) flush();
		}
	}
	flush();
	return masked.join('');
}

const DSH_SESSION_MENTION = /@\[([^\]\n]{1,64})\]\(dsh-session:([A-Za-z0-9_-]{4,400})\)/g;

/** `dsh-session:` 后面的引用 = base64url 编码的 JSON 字符串（会话 id）；解不开返回 null。 */
function decodeSessionRef(ref) {
	try {
		const value = JSON.parse(Buffer.from(ref, 'base64url').toString('utf8'));
		return typeof value === 'string' && value !== '' ? value : null;
	} catch {
		return null;
	}
}

/** 主对话里把 DSH 会话链接显示成「@名字」（链接只对 DSH 自己的界面有意义，在文渊阁里是一串乱码）。 */
export function plainMentionLinks(body) {
	return typeof body === 'string' ? body.replace(DSH_SESSION_MENTION, (_, name) => '@' + name.trim()) : body;
}

/** 附件的一行文字说明（主对话摘要、提示词里给模型看清有几张图几个文件）。 */
export function describeAttachments(attachments) {
	const list = Array.isArray(attachments) ? attachments : [];
	const images = list.filter((block) => block.type === 'image').length;
	const files = list.filter((block) => block.type === 'file').map((block) => block.attachment.name);
	const parts = [];
	if (images > 0) parts.push(`${images} 张图片`);
	if (files.length > 0) parts.push(`${files.length} 个文件（${files.join('、')}）`);
	return parts.length === 0 ? '' : `附：${parts.join('，')}`;
}

/** 交给成员会话的内容：没有附件时保持纯文字（与原唤醒路径一致），有附件时 = 文字块 + 附件块。 */
export function messageContent(text, attachments) {
	const list = normalizeAttachments(attachments);
	return list.length === 0 ? text : [{ type: 'text', text }, ...list];
}
/**
 * Human 在主对话 @ 了这个成员、而成员还没在主对话回过话时，返回那条点名消息；否则 null。
 * 主对话平时只有负责人发言；被点名的成员可以直接回这一次（il2c 11-17 21:44：tony 老师被 @ 后 say 被拒，只能请墨渊代发）。
 * 每次点名只换一次发言：成员在点名之后发过一条，这次点名就算答过了。
 */
export function unansweredMention(stream, memberId, projectId) {
	const entries = (Array.isArray(stream) ? stream : []).filter((entry) => projectId === undefined || projectId === null || entry.projectId === undefined || entry.projectId === projectId);
	let mention = null;
	for (const entry of entries) {
		if (entry.kind === 'human_message' && Array.isArray(entry.mentions) && entry.mentions.includes(memberId)) mention = entry;
		else if (mention !== null && entry.authorId === memberId && entry.seq > mention.seq) mention = null;
	}
	return mention;
}
