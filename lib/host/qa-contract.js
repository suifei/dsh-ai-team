// Validate only incoming QA data. Never load or execute the submitted module.
// Recognize simple public declarations and attached primitive JSDoc types.
// Unknown syntax (expressions, overloads, nested patterns) supplies no proof.
function signature(text,fn) {
	if (typeof text!=='string') return;
	const matches=[...text.matchAll(/^export\s+(?:async\s+)?function\s+([\w$]+)\s*\(([^()]{0,2048})\)\s*\{/gm)]
		.filter(m=>m[1]===fn);
	if (matches.length!==1) return;
	const match=matches[0], raw=match[2].trim();
	const prefix=text.slice(Math.max(0,match.index-4096),match.index).trimEnd();
	const start=prefix.lastIndexOf('/**');
	const comment=start>=0 && prefix.indexOf('*/',start)===prefix.length-2 ? prefix.slice(start) : '';
	const types=new Map();
	for (const m of comment.matchAll(/@param\s+\{(string|boolean|number|Array|Object)\}\s+(\[?)([\w$]+)(?=[\s=\]]|$)/g))
		types.set(m[3],{type:m[1],optional:!!m[2]});
	const params=[];
	// Ignore commas inside a single-level destructuring pattern. Do not
	// infer primitive types from a default value or from past test inputs.
	const parts=raw.replace(/\{[^{}]*\}|\[[^[\]]*\]/g,s=>s.replaceAll(',',' ')).split(',');
	for (const part of parts) {
		const p=part.trim();
		if (!p) continue;
		if (/^\.\.\.[\w$]+$/.test(p)) break;
		const param=p.match(/^([\w$]+|\{[\w$\s=:]*\}|\[[\w$\s]*\])\s*(=\s*(?:true|false|null|\d+|\{\s*\}|\[\s*\]))?$/);
		if (!param) return;
		const name=param[1], doc=types.get(name);
		params.push({name,type:doc?.type ?? (name.startsWith('{')?'Object':name.startsWith('[')?'iterable':undefined),
			optional:!!param[2] || !!doc?.optional});
	}
	return params;
}

const object=x=>x!==null && typeof x==='object' && !Array.isArray(x);
function matchesType(type,value) {
	if (type==='Object') return object(value);
	if (type==='Array') return Array.isArray(value);
	if (type==='iterable') return typeof value==='string' || Array.isArray(value);
	return typeof value===type;
}

// Check the DSH escape rule only on standalone plain mentions. Code, email,
// links and competing boundaries still require the independent reviewer.
// In particular a JSON string is decoded once, never a second time.
function escapeConflict(input,members,expected) {
	if (typeof input!=='string' || !input.includes('\\') || !Array.isArray(expected)) return;
	const roster=Array.isArray(members)?members:Object.values(members);
	if (!roster.length || roster.length>64 || roster.some(m=>!m || typeof m.id!=='string' ||
		m.kind!=='agent' || m.status==='retired' || typeof m.name!=='string' || !/^[\p{L}\d]+$/u.test(m.name))) return;
	const names=new Map(roster.map(m=>[m.name,m.id]));
	if (names.size!==roster.length || new Set(names.values()).size!==roster.length) return;
	const seen=new Set();
	let literal=false;
	for (const token of input.split(/ +/)) {
		if (!token) continue;
		const m=token.match(/^(\\*)(u005[cC])?@([\p{L}\d]+)$/u);
		if (!m || !names.has(m[3]) || (m[2] && !m[1])) return;
		if (m[2]) literal=true;
		if (m[2] || m[1].length%2===0) seen.add(names.get(m[3]));
	}
	if ([...seen].some(id=>!expected.includes(id)) || expected.some(id=>!seen.has(id)))
		return (literal?'解码后仍含字面文本 \\u005c，@ 前是 c，不能二次解码。':'')+
			'只数紧邻 @ 的反斜杠，奇数转义，偶数保留。请核对真实输入及独立预期。';
}

function mentionIssue(args,expected) {
	const [input,members,options]=args;
	if (args.length<2 || args.length>3 || (!Array.isArray(members) && !object(members)))
		return '应传正文、成员数组或成员表、可选的配置对象。检查 args 与每行尾参是否重复或漏套一层数组。';
	if (options!==undefined && (!object(options) || Object.keys(options).some(k=>k!=='leadingOnly') ||
		(Object.hasOwn(options,'leadingOnly') && typeof options.leadingOnly!=='boolean')))
		return '第 3 参仅接受配置对象，如 {"leadingOnly":true}。裸布尔值不会启用连续名单。';
	if (!options?.leadingOnly) return escapeConflict(input,members,expected);
}

export function validateQaContract({target,baseline,suite,ruleSet}) {
	if (!target?.fn || target.fn!==suite.fn) throw new Error('新增验收用例必须匹配指定导出函数。');
	const text=typeof baseline==='string'?baseline:baseline?.name===target.file?baseline?.text:undefined;
	const params=signature(text,target.fn);
	const mentions=target.fn==='findMentions' && target.file==='lib/domain/rich-message.js' &&
		(ruleSet==='dsh-mentions-v1' || /\bleadingOnly\b/.test(params?.[2]?.name ?? ''));
	if (!mentions && !params?.some(p=>p.type)) return;
	const issues=new Map();
	for (const [i,[input,expected,...tail]] of suite.cases.entries()) {
		const args=[input,...suite.args,...tail];
		let issue;
		if (mentions) issue=mentionIssue(args,expected);
		else for (const [k,p] of params.entries()) {
			if (!p.type || (args[k]===undefined && p.optional) || matchesType(p.type,args[k])) continue;
			issue='第 '+(k+1)+' 参应为 '+p.type+'。请按首参、展开 args、展开尾参的顺序核对基线签名。';
			break;
		}
		if (!issue) continue;
		if (!issues.has(issue)) issues.set(issue,[]);
		issues.get(issue).push(i+1);
	}
	if (!issues.size) return;
	const summary=[...issues].slice(0,5).map(([reason,rows])=>
		'本批第 '+rows.slice(0,12).join('、')+(rows.length>12?' 等 '+rows.length:'')+' 行：'+reason).join(' ');
	throw new Error('本批 QA 用例未登记、未执行。'+summary+' 请纠正用例并完整重送本批，保留覆盖范围，不要据此退修实现。');
}
