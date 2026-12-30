import { Parser } from 'commonmark';
import { domainToASCII } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { mentionChecks } from './mention-rules.js';

// Private dsh-mentions-v1 policy only. Independently frozen from the IANA
// root zone, never imported from a submission or queried with user text.
// https://data.iana.org/TLD/tlds-alpha-by-domain.txt   version 2026122900
// SHA-256 869a3c1bf6d80ac6755ebfe600399d50547d2169376dc495c82a4a1ae8d3853a
// Select XN-- labels whose IDNA decoding consists entirely of Han characters.
const labels = [
	'佛山 慈善 集团 在线 点看 八卦 公益 公司 香格里拉 网站 移动 我爱你 联通 时尚 微博',
	'淡马锡 商标 商店 商城 新闻 家電 中文网 中信 中国 中國 娱乐 谷歌 電訊盈科 购物',
	'通販 网店 餐厅 网络 香港 亚马逊 食品 飞利浦 台湾 台灣 手机 澳門 政府 机构',
	'组织机构 健康 招聘 大拿 世界 書籍 网址 天主教 游戏 企业 信息 嘉里大酒店 嘉里 广东 新加坡 政务',
].join(' ');
const suffixes = new Set(labels.split(' '));
const quoted = '按 CommonMark 先识别完整行内代码。代码内引号不参与配对，正文两侧引号仍可包围整个代码段，带引号邮箱内和分隔处的 @ 均不点名';
const fenced = '独立围栏切断段落。引号不能跨块配对，下一段开头的孤立引号不能把点名变为邮箱';
const domain = '国际化分隔符 。．｡ 后完整标签命中 IANA 2026122900 汉字顶级域，按已确认规则识别邮箱';
const unicodeMail = '邮箱本地部分按 Unicode 码点识别，勿将扩展汉字拆成两个 UTF-16 单元。完整邮箱中的 @ 不点名';
const atom = /^[\p{Script=Han}A-Za-z0-9]{1,64}$/u;

// This fragment intentionally has no links, punctuation, escaping, flags or
// prefix guessing. Unknown or overlapping token boundaries must abstain.
function roster(members) {
	if (!Array.isArray(members) || !members.length || members.length>64) return;
	const names=new Map(), ids=new Set();
	for (const m of members) {
		if (m?.kind!=='agent' || Object.keys(m).some(k=>!['id','name','kind','sessionId'].includes(k)) ||
			typeof m.name!=='string' || !atom.test(m.name) || names.has(m.name) || ids.has(m.id) ||
			!(Number.isSafeInteger(m.id) || typeof m.id==='string' && m.id.length && m.id.length<=128)) return;
		names.set(m.name,m.id);
		ids.add(m.id);
	}
	return names;
}

function mentions(text,names) {
	const found=[];
	for (const token of text.split(' ')) {
		if (!token || atom.test(token)) continue;
		const match=/^[\p{Script=Han}]*@([\p{Script=Han}A-Za-z0-9]+)$/u.exec(token);
		if (!match || !names.has(match[1])) return;
		found.push(names.get(match[1]));
	}
	return found;
}

// A question is not a precedent. Return both outcomes in the same order
// as the human choices, never pick one here. Require a single disputed
// span, a complete parse of both sides and an exact ordinary invocation.
export function classifyDispute(argv) {
	if (!Array.isArray(argv) || argv.length!==2) return;
	const [text,members]=argv;
	if (typeof text!=='string' || text.length>512 || text.startsWith('    ') ||
		/[^\p{Script=Han}A-Za-z0-9@ "，,。．｡.-]/u.test(text)) return;
	const names=roster(members);
	if (!names) return;
	const domainHost=host=>host.length<=253 && /^[A-Za-z]{2,63}$/.test(host.split('.').at(-1)) &&
		host.includes('.') && host.split('.').every(t=>/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(t)) &&
		![...names.keys()].some(n=>host.startsWith(n));
	let selected,kind;
	const before=[],after=[];
	const words=text.trim().split(/ +/);
	for (let i=0;i<words.length;i++) {
		const word=words[i];
		if (atom.test(word)) continue;
		const ordinary=/^@([\p{Script=Han}A-Za-z0-9]+)$/u.exec(word);
		// The witnessed demonym contrast is prose after a sentence stop.
		// No other adjacent phrase is assumed to have the same boundary.
		const prose=/^请@([\p{Script=Han}]+)。([\p{Script=Han}]+)人$/u.exec(word);
		if (ordinary || prose) {
			if (prose && (!suffixes.has(prose[2]) || suffixes.has(prose[2]+'人'))) return;
			const name=(ordinary??prose)[1];
			if (!names.has(name)) return;
			(kind?after:before).push(names.get(name));
			continue;
		}
		if (kind) return;
		const han=/^\p{Script=Han}@([\p{Script=Han}]+)[．｡]([\p{Script=Han}]{2,24})$/u.exec(word);
		const mail=/^@([\p{Script=Han}A-Za-z0-9]+)@([A-Za-z0-9.-]+)$/u.exec(word);
		if (han) {
			if (han[2]==='組織' || [...suffixes].some(s=>han[2].startsWith(s))) return;
			const ascii=domainToASCII(han[1]+'.'+han[2]);
			if (!ascii || ascii.split('.').some(s=>s.length>63)) return;
			kind='han-label';
			selected=han[1];
		} else if (mail) {
			if (!domainHost(mail[2]) || Buffer.byteLength(mail[1])>64) return;
			kind='at-mail';
			selected=mail[1];
		} else if (/^"[,，][\p{Script=Han}A-Za-z0-9]+$/u.test(word)) {
			// Excludes a complete prose quotation followed by an unmatched
			// quote. A code span or an escape requires a different parse.
			const pair=/^"[\p{Script=Han}A-Za-z0-9]*@([\p{Script=Han}A-Za-z0-9]+)"@([A-Za-z0-9.-]+)$/u.exec(words[++i]??'');
			if (!pair || !domainHost(pair[2]) || Buffer.byteLength(words[i].split('"@')[0])+1>64) return;
			kind='quotes';
			selected=pair[1];
		} else return;
	}
	if (!kind || !names.has(selected)) return;
	const id=names.get(selected);
	if (before.includes(id) || after.includes(id)) return;
	const unique=ids=>[...new Set(ids)];
	return {kind,alternatives:[unique([...before,...after]),unique([...before,id,...after])]};
}

function quotedAddress(text,names) {
	if (/[^\p{Script=Han}A-Za-z0-9 @"`.]/u.test(text)) return;
	const walker=new Parser().parse(text).walker();
	let left='',right='',code=false;
	for (let part; (part=walker.next());) {
		if (!part.entering) continue;
		const {type,literal}=part.node;
		if (type==='text') {
			if (code) right+=literal;
			else left+=literal;
		} else if (type==='code' && !code) code=true;
		else if (type!=='paragraph' && type!=='document') return;
	}
	if (!code || left.includes('`') || right.includes('`')) return;
	const a=/^([^"]*)"([^"]*)$/.exec(left);
	const b=/^([^"]*)"@([\p{Script=Han}A-Za-z0-9]+)\.[a-zA-Z]{2,63}(?= |$)(.*)$/u.exec(right);
	if (!a || !b || a[1] && !a[1].endsWith(' ')) return;
	const inside=mentions(a[2]+' '+b[1],names);
	if (!inside) return;
	if (names.has(b[2])) inside.push(names.get(b[2]));
	else if ([...names.keys()].some(name=>b[2].startsWith(name))) return;
	return {kind:'quote',rule:quoted,left:a[1],right:b[3],inside};
}

function hanAddress(text,names) {
	const match=/(?:^| )([\p{Script=Han}A-Za-z0-9]+)@([\p{Script=Han}]+)[。．｡]([\p{Script=Han}]+)(?= |$)/u.exec(text);
	if (!match || !suffixes.has(match[3]) || !names.has(match[2])) return;
	const ascii=domainToASCII(match[2]);
	if (!ascii || ascii.length>63 || Buffer.byteLength(match[1])>64) return;
	return {kind:'domain',rule:domain+'。'+match[3]+' 对应 '+domainToASCII(match[3]),
		left:text.slice(0,match.index),right:text.slice(match.index+match[0].length),inside:[names.get(match[2])]};
}

// A Chinese sentence stop is not a domain continuation when the next
// token is itself a mention. Require a distinguishing historical example
// with a complete non-TLD phrase, never infer this from a suffix prefix.
function sentenceStop(text,names) {
	const match=/(?:^| )([A-Za-z0-9]{1,64})@([\p{Script=Han}]+)。(@[\p{Script=Han}]+|[\p{Script=Han}]{3,})(?= |$)/u.exec(text);
	if (!match || !names.has(match[2]) || suffixes.has(match[3])) return;
	const next=match[3].startsWith('@');
	if (!next && !labels.split(' ').some(label=>match[3].startsWith(label))) return;
	const left=mentions(text.slice(0,match.index),names);
	const right=mentions((next?match[3]:'')+text.slice(match.index+match[0].length),names);
	if (!left || !right) return;
	const expected=[...new Set([...left,names.get(match[2]),...right])];
	const alternative=[...new Set([...left,...right])];
	if (isDeepStrictEqual(expected,alternative)) return;
	return {kind:'sentence',rule:'中文句号后紧接另一点名或完整正文，缺少独立域名后缀。保留两侧有效点名',
		expected,alternative};
}

// An unquoted international local part and an explicit ASCII dot. Keep
// sentence punctuation, partial labels and unsupported mailbox syntax out.
// Match the domain component exactly, never a roster-name prefix.
function unicodeAddress(text,names) {
	const match=/(?:^| )([^ @]+)@([\p{Script=Han}A-Za-z0-9]+)\.([A-Za-z]{2,63}|[\p{Script=Han}]+)(?= |$)/u.exec(text);
	if (!match) return;
	const [,local,name,suffix]=match;
	if (!names.has(name) || !/^[A-Za-z]+$/.test(suffix) && !suffixes.has(suffix)) return;
	if (Buffer.byteLength(local)>64 || !/[^\x00-\x7f]/.test(local) ||
		!/^[\p{L}\p{Nd}][\p{L}\p{M}\p{Nd}]*(?:[.+][\p{L}\p{Nd}][\p{L}\p{M}\p{Nd}]*)*$/u.test(local)) return;
	const ascii=domainToASCII(name);
	if (!ascii || ascii.length>63) return;
	const left=text.slice(0,match.index), right=text.slice(match.index+match[0].length);
	if (/[^ ]@/.test(left+' '+right)) return;
	return {kind:'unicodeMail',rule:unicodeMail,left,right,inside:[names.get(name)]};
}

// The fence is a block, not an inline span. Require a complete top-level
// fence with a single quoted line, and two unambiguous prose paragraphs.
function acrossFence(text,names) {
	const lines=text.split(/\r?\n/);
	if (lines.length!==5 || !/^(`{3,}|~{3,})[A-Za-z0-9]*$/.test(lines[1]) ||
		!/^"[\p{Script=Han}A-Za-z0-9 @]*$/u.test(lines[2]) ||
		!/^(?:`{3,}|~{3,})$/.test(lines[3])) return;
	const left=/^([\p{Script=Han}A-Za-z0-9 @]+)(?:"([\p{Script=Han}A-Za-z0-9 @]*))?$/u.exec(lines[0]);
	const right=/^"@([\p{Script=Han}A-Za-z0-9]+)\.[a-zA-Z]{2,63}(?= |$)(.*)$/u.exec(lines[4]);
	if (!left || !right || !names.has(right[1]) || (left[2]!==undefined && !left[1].endsWith(' '))) return;
	const nodes=new Parser().parse(text);
	const block=nodes.firstChild?.next;
	if (nodes.firstChild?.type!=='paragraph' || block?.type!=='code_block' ||
		block.literal!==lines[2]+'\n' || block.next?.type!=='paragraph' || block.next.next) return;
	const before=mentions(left[1]+(left[2]??''),names), after=mentions(right[2],names);
	if (!before || !after) return;
	const expected=[...new Set([...before,names.get(right[1]),...after])];
	const alternative=[...new Set([...before,...after])];
	if (!isDeepStrictEqual(expected,alternative)) return {kind:'fence',rule:fenced,expected,alternative};
}

// Transfer only the two bounded forms with unambiguous token boundaries.
// Both the historical witness and a new row must pass the same checks.
function isolatedDomain(text,names) {
	if (!/^[\p{Script=Han}A-Za-z0-9 "@.`\r\n]+$/u.test(text)) return;
	const tree=new Parser().parse(text);
	const first=tree.firstChild, last=tree.lastChild;
	if (first?.type!=='paragraph' || last.type!=='paragraph' || first!==last && first.next!==last) return;
	const match=/^([^"]*)"([^"]*)"(?: +|\r?\n\r?\n)@([\p{Script=Han}A-Za-z0-9]+)\.[A-Za-z]{2,63}(?= |$)(.*)$/u.exec(text);
	if (!match || !names.has(match[3]) || match[1] && !match[1].endsWith(' ')) return;
	const quotedPart=match[2].replace(/`[A-Za-z0-9\p{Script=Han}]+`/gu,' ');
	const before=mentions(match[1]+' '+quotedPart,names), after=mentions(match[4],names);
	if (!before || !after) return;
	const expected=[...new Set([...before,names.get(match[3]),...after])];
	const alternative=[...new Set([...before,...after])];
	if (!isDeepStrictEqual(expected,alternative)) return {kind:'isolated',expected,alternative,
		rule:'引号结束后已有空白或空行，后续点名前没有紧邻的邮箱本地部分'};
}

function quotedCode(text,names) {
	if (!text.includes('>') || !text.includes('`') || /[^\p{Script=Han}A-Za-z0-9 @>`\r\n\t]/u.test(text)) return;
	const first=new Parser().parse(text).firstChild;
	const quote=first?.next, last=quote?.next;
	if (first?.type!=='paragraph' || quote?.type!=='block_quote' || last?.type!=='paragraph' || last.next ||
		first.firstChild?.type!=='text' || first.firstChild.next || last.firstChild?.type!=='text' || last.firstChild.next) return;
	let code=quote;
	while (code.type==='block_quote' && code.firstChild && !code.firstChild.next) code=code.firstChild;
	if (code.type!=='code_block') return;
	const left=mentions(first.firstChild.literal,names),right=mentions(last.firstChild.literal,names);
	const hidden=mentions(code.literal.replace(/[`\r\n\t]/g,' '),names);
	if (!left || !right || !hidden?.length) return;
	const expected=[...new Set([...left,...right])];
	const alternative=[...new Set([...left,...hidden,...right])];
	if (!isDeepStrictEqual(expected,alternative)) return {kind:'quoteBlock',expected,alternative,
		rule:'按 CommonMark 解析引用与 Tab 列宽，完整代码块中的点名无效，两侧正文保留'};
}

function classify(args) {
	if (!Array.isArray(args) || args.length!==2) return;
	const [text,members]=args;
	if (typeof text!=='string' || text.length>1024 || /^ {4}/.test(text) ||
		!/[.。．｡`~"]/.test(text)) return;
	const names=roster(members);
	if (!names) return;
	if (text.includes('"') && text.includes('.')) {
		const isolated=isolatedDomain(text,names);
		if (isolated) return isolated;
	}
	if (/[\r\n]/.test(text)) return acrossFence(text,names) ?? quotedCode(text,names);
	if (text.includes('。')) {
		const stop=sentenceStop(text,names);
		if (stop) return stop;
	}
	const parts=text.includes('`') ? quotedAddress(text,names) :
		text.includes('.') ? unicodeAddress(text,names) : hanAddress(text,names);
	if (!parts) return;
	const before=mentions(parts.left,names),after=mentions(parts.right,names);
	if (!before || !after) return;
	const expected=[...new Set([...before,...after])];
	const alternative=[...new Set([...before,...parts.inside,...after])];
	if (parts.kind==='unicodeMail' || !isDeepStrictEqual(expected,alternative))
		return {kind:parts.kind,rule:parts.rule,expected,alternative};
}

// Only immutable, previously reviewed vectors can establish a precedent.
// An unresolved contradiction disables transfer for that entire rule family.
function anchors(history) {
	const proofs=new Map();
	let index=0;
	for (const {fn,args,cases} of history) for (const [first,value,...tail] of cases) {
		++index;
		if (fn!=='findMentions') continue;
		const item=classify([first,...args,...tail]);
		if (!item) continue;
		if (!isDeepStrictEqual(item.expected,value)) proofs.set(item.kind,null);
		// A later genuine mention of the same member can hide an email
		// parsing error through deduplication. It cannot establish a rule.
		else if (!proofs.has(item.kind) && !isDeepStrictEqual(item.expected,item.alternative)) proofs.set(item.kind,index);
	}
	return proofs;
}

// Extract only a negative fact about an entire, space-delimited mailbox.
// A positive result can't be projected this way: some other token could
// have mentioned the same person. Neither candidate code nor proposed
// labels are a source of evidence. Preserve spelling and separator width.
function mailParts(args) {
	if (args.length!==2 || typeof args[0]!=='string' || args[0].length>1024 ||
		!args[0].includes('@') || !/[．｡.]/u.test(args[0])) return;
	const names=roster(args[1]);
	if (!names) return;
	const shown=new Set(), parts=[];
	for (const token of args[0].split(' ')) {
		if (token.startsWith('@') && names.has(token.slice(1))) {
			shown.add(names.get(token.slice(1)));
			continue;
		}
		const m=/^([\p{L}\p{Nd}]+(?:\+[\p{L}\p{Nd}]+)?)@([\p{Script=Han}]+)([。．｡.])([\p{L}]{2,63})$/u.exec(token);
		if (!m || !names.has(m[2]) || Buffer.byteLength(m[1])>64 ||
			(m[3]==='。' && !suffixes.has(m[4]))) return;
		const id=names.get(m[2]);
		parts.push({id,key:JSON.stringify([token,id]),transfer:m[3]!=='。'});
	}
	if (parts.length) return {parts,shown:[...shown]};
}

function mailboxWitnesses(history) {
	const anchors=new Map();
	let index=0;
	for (const {fn,args,cases} of history) for (const [text,expected,...tail] of cases) {
		++index;
		if (fn!=='findMentions') continue;
		const item=mailParts([text,...args,...tail]);
		if (!item) continue;
		for (const {key,id,transfer} of item.parts) {
			if (!transfer || item.shown.includes(id)) continue;
			if (!isDeepStrictEqual(item.shown,expected)) anchors.set(key,null);
			else if (!anchors.has(key)) anchors.set(key,index);
		}
	}
	return args=>{
		const item=mailParts(args);
		if (!item || item.parts.length!==1 || item.shown.length || args[0].includes(' ')) return;
		const [{key,id}]=item.parts;
		const witness=anchors.get(key);
		if (witness) return {witness,expected:[],alternative:[id],verified:true,
			rule:'历史样本中同一完整地址由空格独立分隔，成员姓名与 ID 相同且未被点名。单独提取该地址仍不点名'};
	};
}

// Combine two independent facts: a quoted and an adjoining mention
// survive a non-domain stop, and the *exact* following phrase has already
// been treated as prose after an otherwise plausible mailbox. A quoted
// target cannot supply either premise of its own proof.
function quotedSentences(history) {
	const phrases=new Map();
	let quote, index=0;
	function read(args) {
		if (!Array.isArray(args) || args.length!==2) return;
		const [text,members]=args;
		if (typeof text!=='string' || text.length>512 || !text.includes('。')) return;
		const quoted=/^@([\p{Script=Han}]+) "[\p{Script=Han}A-Za-z0-9]{0,32} ?@([\p{Script=Han}]+)"@([\p{Script=Han}]+)。(?:\[([\p{Script=Han}]{1,24})\]|([\p{Script=Han}]{2,24}))$/u.exec(text);
		const plain=!quoted && /^[\p{Script=Han}]{1,16}@([\p{Script=Han}]+)。([\p{Script=Han}]{2,24})(?: @([\p{Script=Han}]+))?$/u.exec(text);
		if (!quoted && !plain) return;
		const names=roster(members);
		const tokens=quoted?quoted.slice(1,4):[plain[1],plain[3]].filter(Boolean);
		if (!names || new Set(tokens).size!==tokens.length || !tokens.every(name=>names.has(name))) return;
		const phrase=quoted?quoted[5]:plain[2];
		if (phrase && suffixes.has(phrase)) return;
		return {phrase,quoted:!!quoted,expected:tokens.map(name=>names.get(name))};
	}
	for (const {fn,args,cases} of history) for (const [text,value,...tail] of cases) {
		++index;
		if (fn!=='findMentions') continue;
		const item=read([text,...args,...tail]);
		if (!item) continue;
		const {phrase,expected}=item;
		const agrees=isDeepStrictEqual(expected,value);
		if (!phrase) {
			if (!agrees) quote=null;
			else if (quote===undefined) quote=index;
		} else if (!agrees) phrases.set(phrase,null);
		else if (!item.quoted && !phrases.has(phrase)) phrases.set(phrase,index);
	}
	return args=>{
		if (!quote) return;
		const item=read(args);
		if (!item?.quoted) return;
		const witness=phrases.get(item.phrase);
		if (witness) return {witness,expected:item.expected,alternative:item.expected.slice(0,1),verified:true,
			rule:'第 '+quote+' 条确认句末引号内外的点名均有效。第 '+witness+' 条确认句号后完全相同的短语属于正文，不能跨句组成邮箱'};
	};
}

// An address needs both a local part and a domain. Transfer only from
// confirmed complete, unambiguous calls. Never match an extra @, a domain
// following the closing quote, multiple possible pairs or a leadingOnly call.
function bareMentions(history) {
	const witnesses=new Map();
	function read(args) {
		if (args.length!==2 || typeof args[0]!=='string' || args[0].length>512) return;
		const [text,members]=args;
		const head=/^@([\p{Script=Han}]+)[。．｡.]([\p{Script=Han}]{2,24})(?: @([\p{Script=Han}]+))?$/u.exec(text);
		const pair=!head && /^(?:@([\p{Script=Han}]+) )?"[\p{Script=Han} ]*@([\p{Script=Han}]+)( +`"`)?"@([\p{Script=Han}]+)(?: @([\p{Script=Han}]+))?$/u.exec(text);
		if (!head && !pair) return;
		const names=roster(members);
		const tokens=(head?[head[1],head[3]]:[pair[1],pair[2],pair[4],pair[5]]).filter(Boolean);
		if (!names || new Set(tokens).size!==tokens.length || !tokens.every(name=>names.has(name))) return;
		return {kind:head?'start':'pair',suffix:head?.[2],code:!!pair?.[3],expected:tokens.map(name=>names.get(name))};
	}
	function record(kind,index,agrees) {
		if (!agrees) witnesses.set(kind,null);
		else if (!witnesses.has(kind)) witnesses.set(kind,index);
	}
	let index=0;
	for (const {fn,args,cases} of history) for (const [text,value,...tail] of cases) {
		++index;
		const argv=[text,...args,...tail];
		if (fn!=='findMentions' || argv.length!==2 || typeof text!=='string' || text.length>512) continue;
		const row=read(argv);
		if (row) {
			const agrees=isDeepStrictEqual(row.expected,value);
			// A sentence after a Chinese stop is insufficient evidence.
			// Require a positive control with a real suffix at line start.
			if (!agrees || !row.suffix || suffixes.has(row.suffix)) record(row.kind,index,agrees);
		}
		// A plain quoted phrase immediately followed by a bare mention
		// demonstrates the boundary without relying on any domain list.
		const plain=/^@([\p{Script=Han}]+) "[\p{Script=Han} ]+"@([\p{Script=Han}]+) @([\p{Script=Han}]+)$/u.exec(text);
		if (!plain) continue;
		const names=roster(argv[1]), tokens=plain.slice(1);
		if (names && new Set(tokens).size===3 && tokens.every(n=>names.has(n)))
			record('plain',index,isDeepStrictEqual(tokens.map(n=>names.get(n)),value));
	}
	const basis=[
		witnesses.get('start') && '行首点名后紧接域名后缀，缺少邮箱本地部分，保留点名。',
		witnesses.get('plain') && witnesses.get('pair')!==null &&
			'闭引号后的裸点名缺少域名后缀，保留引号内外的点名。',
	].filter(Boolean).join('');
	const resolve=args=>{
		const row=read(args);
		if (!row || witnesses.get(row.kind)===null) return;
		const start=row.kind==='start';
		const witness=witnesses.get(start?'start':'plain');
		if (!witness) return;
		return {witness,verified:true,expected:row.expected,rule:start?
			'行首点名前没有邮箱本地部分，单独的域名后缀不能遮蔽点名':
			(row.code?'完整行内代码中的引号不参与配对。':'')+'闭引号后点名没有域名后缀，不能构成完整邮箱，正文内外点名均保留'};
	};
	return {resolve,basis};
}

export function mentionEvidence(history) {
	const proofs=anchors(history);
	const mailbox=mailboxWitnesses(history);
	const sentence=quotedSentences(history), bare=bareMentions(history).resolve;
	return args=>{
		const item=classify(args);
		if (!item) return mailbox(args) ?? sentence(args) ?? bare(args);
		const {kind,rule,expected,alternative}=item;
		const witness=proofs.get(kind);
		// The bounded mailbox grammars account for every ID even if
		// the proposed list contains only a subset of the mistaken names.
		if (witness) return {expected,alternative,rule,witness,...((kind==='quote' || kind==='unicodeMail') && {verified:true})};
		if (!proofs.has(kind)) return mailbox(args);
	};
}

// Prompt-only contrasts. Match a narrowly defined whole vector, including
// the order of its other mentions. Never paste a name, local part or label
// from a private test into the prompt, or turn a hint into a QA verdict.
function addressHints(history) {
	const facts=new Map();
	for (const {fn,args,cases} of history) for (const [text,expected,...tail] of cases) {
		if (fn!=='findMentions' || args.length+tail.length!==1 || typeof text!=='string' ||
			text.length>512 || !/[。．｡]/.test(text) || !text.includes('@')) continue;
		const names=roster(args.length?args[0]:tail[0]);
		if (!names) continue;
		const shown=[], hidden=new Set(), kinds=new Set();
		let valid=true;
		for (const word of text.split(' ')) {
			if (word.startsWith('@') && names.has(word.slice(1))) {
				shown.push(names.get(word.slice(1)));
				continue;
			}
			const m=/^([\p{Script=Han}A-Za-z0-9]+)(\+[\p{Script=Han}A-Za-z0-9]+)?@([\p{Script=Han}]+)([。．｡])([\p{Script=Han}]{2,24})$/u.exec(word);
			if (!m || !names.has(m[3]) || Buffer.byteLength(m[1]+(m[2]??''))>64) { valid=false; break; }
			const id=names.get(m[3]);
			if (suffixes.has(m[5])) hidden.add(id);
			else if (m[2]) { hidden.add(id); kinds.add('tag'); }
			else if (m[4]==='．' && m[5]==='組織') { hidden.add(id); kinds.add('traditional'); }
			else if (labels.split(' ').some(label=>m[5].startsWith(label))) {
				shown.push(id);
				kinds.add(m[4]==='。'?'longer':'wide');
			} else { valid=false; break; }
		}
		// Deduplication can hide the distinction. A contradiction disables
		// the affected contrast even if more positive examples follow it.
		if (!valid || !kinds.size || shown.some(id=>hidden.has(id)) || new Set(shown).size!==shown.length) continue;
		const matches=isDeepStrictEqual(shown,expected);
		for (const kind of kinds) facts.set(kind,matches && facts.get(kind)!==false);
	}
	return [
		facts.get('tag') && '本地部分含 +标签 时，合法汉字域名即使末级不在表内也按邮箱处理。',
		facts.get('traditional') && '历史另确认全角点 ． 后的完整「組織」可作邮箱后缀。',
		facts.get('longer') && '中文紧邻点名后，若后缀只是更长正文词的前缀，仍点名。',
		facts.get('wide') && '． 和 ｡ 也不能仅凭汉字后缀前缀判作邮箱。',
	].filter(Boolean).join('');
}

export function mentionBasis(history) {
	const proofs=anchors(history);
	return [
		bareMentions(history).basis,
		proofs.get('quote') && quoted+'。',
		proofs.get('unicodeMail') && unicodeMail+'。',
		proofs.get('sentence') && '句号后紧跟另一点名时没有域名后缀。',
		proofs.get('fence') && fenced+'。',
		proofs.get('domain') && domain+'。逐个完整标签判断，命中后不要再吞后一句。'+addressHints(history)+'汉字后缀表为 '+labels+'。',
		proofs.get('isolated') && '引号后隔空白的点名没有紧邻的邮箱本地部分。',
		proofs.get('quoteBlock') && '引用内先按列宽识别代码块。',
	].filter(Boolean).join('');
}

// Synthetic contrasts for the opt-in Markdown contract. Use a witnessed
// roster and an independent block parser. No proposed or actual return
// values from the current task determine these expectations.
export function boundaryChecks(history,ruleSet) {
	if (ruleSet!=='dsh-mentions-v1') return [];
	const proofs=anchors(history);
	const at=proofs.get('quoteBlock');
	if (!at) return [];
	const [members]=history.flatMap(g=>g.cases.map(([, ,...tail])=>[...g.args,...tail]))[at-1];
	const entries=[...roster(members)].filter(([name])=>/^\p{Script=Han}+$/u.test(name));
	if (entries.length<3 || JSON.stringify(members).length>512) return [];
	const [[a,x],[b,y],[c,z]]=entries;
	const checks=[];
	for (const delimiter of ['<article>','<!-- note -->','<span>']) {
		const text='@'+a+' `示例\n'+delimiter+'\n@'+b+'`\n\n@'+c;
		const parser=new Parser().parse(text);
		const walker=parser.walker();
		let block=false,inline=false;
		for (let step;(step=walker.next());) {
			if (!step.entering) continue;
			if (step.node.type==='html_block') block=true;
			if (step.node.type==='code' && step.node.literal.includes('@'+b)) inline=true;
		}
		if (block!==inline) checks.push([text,inline?[x,z]:[x,y,z],members]);
	}
	if (proofs.get('domain')) {
		for (const sep of ['。','｡','．']) {
			const text='@'+a+' contact@'+b+sep+'公司。通知@'+c;
			checks.push([text,[x,z],members]);
		}
	}
	const seen=new Set(history.flatMap(g=>g.cases.map(([s])=>s)));
	// A list marker at the edge of a quotation and one inside a paragraph
	// can have different effects. Require witnesses for both Markdown prose
	// and code, and let the independent parser decide each new expectation.
	const markdown=mentionChecks(history);
	for (const marker of ['1.','+']) {
		const text='@'+a+'\n> `@'+b+'\n'+marker+'\n@'+c+'`';
		const proof=markdown([text,members]);
		if (proof?.verified) checks.push([text,proof.expected,members]);
	}
	// Recombine a complete sentence continuation with an ordinary quotation.
	// No suffix is accepted solely because it is absent from a domain list.
	const resolve=quotedSentences(history), phrasesSeen=new Set();
	phrases: for (const {cases} of history) for (const [text] of cases) {
		if (typeof text!=='string') continue;
		const phrase=/。([\p{Script=Han}]{3,16})(?= |$)/u.exec(text)?.[1];
		if (!phrase || phrasesSeen.has(phrase)) continue;
		phrasesSeen.add(phrase);
		const probe='@'+a+' "用户@'+b+'"@'+c+'。'+phrase;
		const proof=resolve([probe,members]);
		if (!proof?.verified || !isDeepStrictEqual(proof.expected,[x,y,z])) continue;
		checks.push([probe,proof.expected,members]);
		break phrases;
	}
	// The original leadingOnly contract trims the entire prefix before
	// scanning. Mutate only this prefix, never a body or a Markdown block.
	// Transfer an already accepted nonempty list, including its options.
	outer: for (const {fn,args,cases} of history) for (const [body,ids,...tail] of cases) {
		const rest=[...args,...tail];
		if (fn!=='findMentions' || rest.length!==2 || rest[1]?.leadingOnly!==true ||
			Object.keys(rest[1]).length!==1 || typeof body!=='string' || !/^[ \t　]*@/.test(body) ||
			/[\r\n`~\\]/.test(body) || !Array.isArray(ids) || ids.length<2 ||
			Buffer.byteLength(JSON.stringify([body,ids,...rest]))>1024) continue;
		const valid=roster(rest[0]);
		if (!valid || !ids.every(id=>[...valid.values()].includes(id))) continue;
		for (const prefix of ['\t','    ','　\t ']) checks.push([prefix+body.trimStart(),ids,...rest]);
		break outer;
	}
	return checks.filter(([text])=>!seen.has(text));
}

export const mentionStrategy=[
	'保留 leadingOnly 预处理与原匹配。按原下标标记跳过区间，链接和普通点名共用。连续名单遇换行或代码即停。',
	'CRLF 算一次，Tab 补至四列位，判空仅空格和 Tab。逐层匹配引用与列表。段中普通续行即使省略 > 或列表缩进仍属同段，可跨行闭合。空行、标题、分隔线、有效围栏须断段。退出容器遇新列表，空项或非 1 也断段。同容器有序项仅数值 1 且非空才断段，含前导零。',
	'缩进≤3 列时 div、section、article 和 HTML 注释断段但仍可点名，span、自定义标签不断。反引号围栏说明含反引号则开栏无效，按行内解析。',
	'同段配对等长反引号串，仅开串首个可转义。再判邮箱、奇数反斜杠。代码外引号可跨行内代码配对，闭引号紧接 @ 和有效域名才屏蔽引号内点名，句号后正文不算域名。兼顾多级国际域名和 IP。',
].join('');
