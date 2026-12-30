import { Parser } from 'commonmark';
import { isDeepStrictEqual } from 'node:util';

// A deliberately small, independent grammar for the opt-in findMentions
// contract. No implementation, observed return value or free text is consulted.
// Only whole, unambiguous tokens can contribute to a derived expectation.
const word = /^[\p{Script=Han}A-Za-z0-9]{1,64}$/u;
const plain = /^[\p{Script=Han}A-Za-z0-9 ]*$/u;

function memberMap(members) {
	if (!Array.isArray(members) || !members.length || members.length>64) return;
	const names=new Map(), sessions=new Map(), ids=new Set();
	for (const member of members) {
		if (member?.kind!=='agent' || Object.keys(member).some(k=>!['kind','name','id','sessionId'].includes(k))) return;
		const {name,id,sessionId}=member;
		if (typeof name!=='string' || !word.test(name) || names.has(name) || ids.has(id) ||
			!(typeof id==='string' && id.length && id.length<=128 || Number.isSafeInteger(id))) return;
		names.set(name,id);
		ids.add(id);
		if (sessionId===undefined) continue;
		if (typeof sessionId!=='string' || !sessionId.length || sessionId.length>128) return;
		const key=Buffer.from(JSON.stringify(sessionId)).toString('base64url');
		if (sessions.has(key)) return;
		sessions.set(key,id);
	}
	return {names,sessions};
}

function dictionary(members) {
	const map=memberMap(members);
	if (!map) return;
	const {names,sessions}=map;
	return text=>{
		const result=[];
		for (const token of text.split(' ')) {
			if (plain.test(token)) continue;
			if (token.startsWith('@') && names.has(token.slice(1))) {
				result.push(names.get(token.slice(1)));
				continue;
			}
			const link=/^@\[[\p{Script=Han}A-Za-z0-9]+\]\(dsh-session:([A-Za-z0-9_-]+)\)$/u.exec(token);
			if (!link || !sessions.has(link[1])) return;
			result.push(sessions.get(link[1]));
		}
		return result;
	};
}

function boundary(text) {
	// A single quoted character inside the first span and the only other
	// quote immediately before a domain. A genuine quoted local part, escapes,
	// multiple delimiters or a second possible interpretation are out of scope.
	if (!text.includes('\n')) {
		const parts=text.split('`');
		// The converse error: treating a session link inside a closed code
		// span as live. An unmatched outer quote does not split that span.
		if (parts.length===3 && !/^ {4}/.test(text)) {
			const link=/^(?:"@[\p{Script=Han}A-Za-z0-9]+\.[A-Za-z]{2,63} +)?(@\[[^\]]+\]\(dsh-session:[A-Za-z0-9_-]+\))$/u.exec(parts[1]);
			if (link && (!parts[0].endsWith('"') || parts[1].startsWith('"'))) {
				return {rule:'完整行内代码中的会话链接不唤醒成员',hidden:true,
					before:parts[0].replace(/"$/,''),across:link[1],after:parts[2]};
			}
		}
		if (![3,5].includes(parts.length) || /^ {4}/.test(text) ||
			!/^[\p{Script=Han}A-Za-z0-9 @]*"[\p{Script=Han}A-Za-z0-9 @]*$/u.test(parts[1])) return;
		if (parts.length===5 && (!parts[3] || !plain.test(parts[3]))) return;
		const match=/^([^"]*)"(@[\p{Script=Han}A-Za-z0-9]+)\.[A-Za-z]{2,63}(?= |$)(.*)$/u.exec(parts[2]);
		if (!match || (match[1] && !match[1].endsWith(' '))) return;
		return {rule:'行内代码中的引号不能与正文引号配成邮箱',before:parts[0]+' '+match[1],
			across:match[2],after:match[3]+' '+(parts[4]??'')};
	}

	// No indentation, lazy paragraph continuations, nested containers, fences
	// or blank lines. Each of the two adjacent blocks has one unmatched tick.
	const match=/^(?:(@[^\n`]+)\n)?([-+*>]) (?! )([^\n`]*)`([^\n`]*)\n(?:[2-9]|[1-9]\d{1,8})[.)] (?! )([^\n`]*)`([^\n`]*)(?:\n(@[^\n`]+))?$/u.exec(text);
	if (!match) return;
	const [,prefix='',marker,start,left,right,end,suffix='']=match;
	return {rule:marker==='>'?'顶格有序列表退出引用，行内代码不能跨块':'顶格有序列表退出无序列表，行内代码不能跨块',
		before:prefix+' '+start,across:left+' '+right,after:end+' '+suffix};
}

// Use a separate parser, never the implementation being reviewed. Even
// apparently indented fences may in fact be part of a single inline span.
// Restrict the transfer to one closed span with clearly separated names.
function inline(text,read) {
	if (!text.includes('`') || /[^\p{Script=Han}A-Za-z0-9 @\n.<>"`]/u.test(text)) return;
	const walker=new Parser().parse(text).walker();
	let before='',after='',code;
	for (let step; (step=walker.next());) {
		if (!step.entering) continue;
		const {type,literal}=step.node;
		if (type==='code') {
			if (code!==undefined) return;
			code=literal;
		} else if (type==='text') {
			if (code===undefined) before+=literal;
			else after+=literal;
		} else if (['softbreak','linebreak','paragraph','block_quote'].includes(type)) {
			if (code===undefined) before+=' ';
			else after+=' ';
		} else if (type!=='document') return;
	}
	if (!code) return;
	// Treat a simple tag as inert only after the independent parser has
	// placed it wholly inside the single code span. Real HTML nodes above
	// still abort the derivation. Never strip a tag before parsing.
	if (text.includes('<')) {
		if (before.includes('<') || after.includes('<') || !/(?:^| )<[A-Za-z][A-Za-z0-9]*>(?= |$)/.test(code)) return;
		code=code.replace(/(^| )<[A-Za-z][A-Za-z0-9]*>(?= |$)/g,'$1');
		if (code.includes('<')) return;
	}
	// A closing quote within code cannot terminate an email begun in prose.
	// Quotes and domain labels otherwise remain outside this small rule.
	const crosses=/^[^"]*"[^"]*$/.test(before) && /^[^"]*"@[\p{Script=Han}A-Za-z0-9]+\.[A-Za-z]{2,63}(?: |$)[^"]*$/u.test(code);
	if (crosses) {
		before=before.replace('"',' ');
		code=code.replace(/"@[\p{Script=Han}A-Za-z0-9]+\.[A-Za-z]{2,63}/u,' ');
	}
	const left=read(before), hidden=read(code.replace(/(?<=\p{Script=Han})@/gu,' @').replaceAll('`',' ')), right=read(after.replaceAll('`',' '));
	if (!left || !hidden || !right) return;
	const expected=[...new Set([...left,...right])];
	const visible=[...new Set([...left,...hidden,...right])];
	const truncated=[...new Set(left)];
	const includesHidden=!isDeepStrictEqual(expected,visible);
	const missesRight=!isDeepStrictEqual(expected,truncated);
	if (!includesHidden && !missesRight) return;
	// If the first delimiter was mistaken for part of a quoted email,
	// the closing tick and one trailing literal tick were paired instead.
	const rest=crosses ? after.split('`') : [];
	const suffix=rest.length===2 && read(rest[1]);
	const shifted=suffix && [...new Set([...left,...suffix])];
	return {rule:'按 CommonMark 划分行内代码，保留闭合后的正文点名',expected,
		alternative:includesHidden?visible:truncated,anchor:includesHidden && missesRight,
		...(shifted && !isDeepStrictEqual(shifted,expected) && {shifted})};
}

function derive(args) {
	const [text,members,options]=args;
	if (typeof text!=='string' || text.length>1024) return;
	const read=dictionary(members);
	if (!read) return;
	if (args.length===3 && options?.leadingOnly===true && Object.keys(options).length===1) {
		// Only complete, individually resolvable names and links. Stop at
		// ordinary prose. Unknown tokens must not turn into partial answers.
		const expected=[];
		for (const part of text.trimStart().split(/[ \t　,，、]+/u)) {
			if (!part) continue;
			if (word.test(part)) break;
			const ids=read(part);
			if (ids?.length!==1) return;
			if (!expected.includes(ids[0])) expected.push(ids[0]);
		}
		if (expected.length>=2) return {rule:'开头连续名单按出现顺序保留全部有效成员，正文才结束名单',
			expected,alternative:expected.slice(0,-1)};
		return;
	}
	if (args.length!==2) return;
	const split=boundary(text);
	if (!split) return inline(text,read);
	const before=read(split.before), across=read(split.across), after=read(split.after);
	if (!before || !across?.length || !after) return;
	const expected=[...new Set([...before,...across,...after])];
	const alternative=[...new Set([...before,...after])];
	if (!isDeepStrictEqual(expected,alternative)) return split.hidden ?
		{rule:split.rule,expected:alternative,alternative:expected} : {rule:split.rule,expected,alternative};
}

export function mentionRules(history) {
	const witnesses=new Map(), disputed=new Set();
	let index=0;
	for (const {fn,args,cases} of history) for (const [first,value,...tail] of cases) {
		++index;
		if (fn!=='findMentions') continue;
		const proof=derive([first,...args,...tail]);
		if (!proof) continue;
		const {rule,expected}=proof;
		if (!isDeepStrictEqual(expected,value)) disputed.add(rule);
		else if (proof.anchor!==false && !witnesses.has(rule)) witnesses.set(rule,index);
	}
	return args=>{
		const proof=derive(args);
		if (!proof || disputed.has(proof.rule) || !witnesses.has(proof.rule)) return;
		return {...proof,witness:witnesses.get(proof.rule)};
	};
}

// Full-vector checks for two closed subsets of the private DSH contract.
// The Markdown pass never tokenizes mail, links, escapes or rich markup.
// A heading or a quote is prose unless CommonMark actually entered code.
function markdownCheck(text,{names}) {
	if (!/[\r\n]/.test(text) || /[A-Za-z0-9]@/.test(text)) return;
	// Permit dot/parenthesis only in a potential ordered-list marker,
	// never in a domain. Parse the original text so CommonMark decides
	// whether this marker interrupts the current paragraph or container.
	const tokens=text.replace(/^[ >\t]*[0-9]{1,9}[.)](?=[ \t\r\n]|$)/gm,'');
	if (!/^[\p{Script=Han}A-Za-z0-9 @#~`>+\t,，、\r\n-]+$/u.test(tokens)) return;
	const walker=new Parser().parse(text).walker();
	const shown=new Set(), hidden=new Set();
	let container=false, code=false, count=0;
	for (let step;(step=walker.next());) {
		if (!step.entering) continue;
		const {type,literal}=step.node;
		if (type==='block_quote' || type==='heading' || type==='list') container=true;
		else if (type==='text' || type==='code' || type==='code_block') {
			const visible=type==='text';
			if (!visible) code=true;
			for (const match of literal.matchAll(/@([\p{Script=Han}A-Za-z0-9]*)/gu)) {
				const name=match[1];
				if (!names.has(name)) return;
				(visible?shown:hidden).add(names.get(name));
				++count;
			}
		} else if (!['document','item','paragraph','softbreak','linebreak','thematic_break'].includes(type)) return;
	}
	// E.g. a mention in fence info would otherwise silently disappear.
	if (!container || !count || count!==text.split('@').length-1) return;
	const supports=[];
	if (shown.size && [...hidden].some(id=>!shown.has(id))) supports.push('hidden');
	if (!code && shown.size>=2) supports.push('prose');
	return {expected:[...shown],supports,needs:['prose','hidden'],
		rule:'按 CommonMark 区分标题、列表、引用正文和实际代码节点。退出容器后的正文、未配对的反引号旁照常点名'};
}

// Restrict this proof to separated names and session tokens. The DSH
// envelope must match *before* JSON decoding or any display-name fallback.
// In particular a padded or short reference is not a malformed JSON payload
// in a valid envelope. No data from the candidate implementation is used.
function sessionCheck(text,{names,sessions},leading) {
	const body=leading?text.trimStart().replace(/@[ \t　]+/g,'@'):text;
	if (!leading && /[\r\n]|^ {4}|^ *\t/.test(body)) return;
	const ids=new Set();
	let linked=false, ignored=false, stopped=false;
	for (const token of body.split(/([ \t　,，、]+|\r?\n)/u)) {
		if (!token || /^[ \t　,，、]+$/u.test(token)) continue;
		if (leading && (/^\r?\n$/.test(token) || word.test(token))) {
			stopped=true;
			continue;
		}
		if (token.startsWith('@') && names.has(token.slice(1))) {
			if (!stopped) ids.add(names.get(token.slice(1)));
			continue;
		}
		const ref=/^@\[([\p{Script=Han}A-Za-z0-9]{1,64})\]\(dsh-session:([A-Za-z0-9_-]{1,400}={0,2})\)$/u.exec(token);
		if (!ref || ref[1].length>64) return;
		if (stopped) continue;
		const [,label,key]=ref;
		let id;
		if (key.length>=4 && !key.includes('=')) {
			// A non-canonical encoding may decode to the same ID. Resolve it
			// only when a complete JSON string can be read unambiguously.
			let value;
			try { value=JSON.parse(Buffer.from(key,'base64url').toString('utf8')); } catch {}
			if (typeof value==='string' && value) {
				if (value.includes('\uFFFD')) return;
				id=sessions.get(Buffer.from(JSON.stringify(value)).toString('base64url'));
				if (id!==undefined && id!==names.get(label)) linked=true;
			}
			id??=names.get(label);
		}
		if (id===undefined) {
			ignored=true;
			if (leading) stopped=true;
		} else ids.add(id);
	}
	const supports=[];
	if (linked) supports.push('session');
	if (ignored && ids.size) supports.push('ignored');
	if (leading && linked && stopped && ids.size>=2) supports.push('leading');
	return {expected:[...ids],supports,needs:[...(ignored?['ignored']:[]),...(leading?['leading']:[]),'session'],
		rule:'会话引用限定为 4 至 400 位无填充 base64url。格式通过后才按 JSON 会话 ID 优先、显示名称后备解析。'+
			(leading?'只取开头连续名单，换行、无效引用或正文中断名单。':'按生效位置去重。')};
}

// Only whitespace before the list is stripped. Once the list has begun,
// a line break is not a separator. Require a witnessed stop and two
// distinguishable, completely resolvable sides, not just a single name.
function leadingLines(text,{names}) {
	const body=text.trimStart().replace(/@[ \t　]+/g,'@');
	const [head,...rest]=body.split(/\r?\n/);
	if (!rest.length) return;
	const pick=line=>{
		const ids=new Set();
		for (const token of line.split(/[ \t　,，、]+/u)) {
			if (!token) continue;
			if (!token.startsWith('@') || !names.has(token.slice(1))) return;
			ids.add(names.get(token.slice(1)));
		}
		return [...ids];
	};
	const expected=pick(head);
	if (!expected?.length) return;
	const tail=rest.map(line=>pick(line.replace(/^> +/,'')));
	if (tail.some(row=>!row) || !tail.flat().some(id=>!expected.includes(id))) return;
	return {expected,needs:['lineStop'],supports:['lineStop'],
		rule:'开头连续名单仅在同一行内延续。开头空白先去除，名单开始后的换行结束名单'};
}

// These forms require distinct, complete roster entries. Other occurrences of
// the same member would make a positive historical result ambiguous.
function isolatedMentions(text,{names}) {
	function vector(kind,labels,rule,{hidden=false,witnessOnly=false}={}) {
		if (new Set(labels).size!==labels.length || !labels.every(label=>names.has(label))) return;
		const ids=labels.map(label=>names.get(label));
		return {needs:[kind],supports:[kind],expected:hidden?ids.slice(0,1):ids,rule,witnessOnly};
	}
	const body=text.replaceAll('\r\n','\n');
	const open=/^@([\p{Script=Han}A-Za-z0-9]+)\n```\n@([\p{Script=Han}A-Za-z0-9]+)$/u.exec(body);
	if (open) {
		const block=new Parser().parse(body).firstChild?.next;
		if (block?.type!=='code_block' || block.next || block.literal!=='@'+open[2]+'\n') return;
		return vector('openFence',open.slice(1),'顶格三反引号开启的围栏未闭合，代码区持续到文末。',{hidden:true});
	}
	const quote=/^@(\p{Script=Han}+)(?: "[\p{Script=Han}A-Za-z0-9]+(?: ?@(\p{Script=Han}+))?)?\n\n"@(\p{Script=Han}+)\.[A-Za-z]{2,63}(?: @(\p{Script=Han}+))?$/u.exec(body);
	if (quote) {
		const first=new Parser().parse(body).firstChild;
		if (first?.type!=='paragraph' || first.next?.type!=='paragraph' || first.next.next) return;
		return vector('loneQuote',quote.slice(1).filter(Boolean),'空行已分段。新段开头的孤立引号无法构成邮箱本地部分，点名保留。');
	}
	const rule='点名前没有邮箱本地部分，姓名后的中文句号和正文不影响点名。';
	const bare=/^@(\p{Script=Han}+)。\p{Script=Han}+ @(\p{Script=Han}+)$/u.exec(text);
	if (bare) return vector('bareStop',bare.slice(1),rule);
	// A confirmed contrast can supply evidence for the bare token only.
	// Never extrapolate the mailbox in its prefix to a new input.
	const contrast=/^@(\p{Script=Han}+) \p{Script=Han}+@(\p{Script=Han}+)[｡．。]\p{Script=Han}+ @(\p{Script=Han}+)。\p{Script=Han}+ @(\p{Script=Han}+)$/u.exec(text);
	if (contrast) {
		const item=vector('bareStop',contrast.slice(1),rule,{witnessOnly:true});
		if (item) item.expected.splice(1,1);
		return item;
	}
}

function checkInput(args) {
	if (!Array.isArray(args)) return;
	const [text,members,options]=args;
	if (typeof text!=='string' || text.length>1024 || !text.includes('@')) return;
	const leading=args.length===3 && options?.leadingOnly===true && Object.keys(options).length===1;
	if (args.length!==2 && !leading) return;
	const map=memberMap(members);
	if (!map) return;
	if (text.includes('dsh-session:')) return sessionCheck(text,map,leading);
	return leading?leadingLines(text,map):isolatedMentions(text,map) ?? markdownCheck(text,map);
}

// Each required capability needs a distinguishing trusted example. A single
// contradictory full vector vetoes that family, irrespective of row order.
export function mentionChecks(history) {
	const witnesses=new Map(), disputed=new Set();
	let index=0;
	for (const {fn,args,cases} of history) for (const [text,expected,...tail] of cases) {
		++index;
		if (fn!=='findMentions') continue;
		const item=checkInput([text,...args,...tail]);
		if (!item) continue;
		if (!isDeepStrictEqual(expected,item.expected)) {
			disputed.add(item.needs[0]);
			continue;
		}
		for (const kind of item.supports) if (!witnesses.has(kind)) witnesses.set(kind,index);
	}
	return args=>{
		const item=checkInput(args);
		if (!item || item.witnessOnly || item.needs.some(k=>disputed.has(k) || !witnesses.has(k))) return;
		const {expected,rule,needs}=item;
		return {expected,rule,witness:witnesses.get(needs[0]),verified:true};
	};
}
