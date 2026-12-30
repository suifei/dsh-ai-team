import { createHash } from 'node:crypto';
import { ERRORS, fail } from '../domain/errors.js';
import { compareFailures } from './rework.js';

// The delivery book is scoped to a card, revision and session. Keep only
// hashes and historical indices. Neither the private QA journal nor a
// developer's explanation can establish passing test evidence.
const tracks=new WeakMap();
const digest=value=>createHash('sha256').update(value).digest('hex');

function method(args) {
	const text=args.summary??args.body;
	if (typeof text!=='string' || text.length>4096) return;
	const match=/(?:根因|原因|root cause)\s*[:：]([^\n;；]{2,256})[,，。;；\n]\s*(?:新方案|改用|方案|new plan)\s*[:：]([^\n;；。]+)/iu.exec(text);
	if (!match) return;
	const [cause,plan]=match.slice(1).map(s=>s.toLowerCase().replace(/[^\p{L}\p{N}]/gu,''));
	if (cause==='具体原因' || plan==='改用什么方法') return;
	if (cause.length>=3 && plan.length>=3 && cause!==plan) return digest(plan);
}

export const changeMethod='请修改实现，下一次 submit 在 summary 开头写「根因：具体原因。新方案：改用什么方法」。保留断言、已修复行为和完整回归。';

export function clearPreflight(book) { tracks.delete(book); }

export function requireNewMethod(book,key,source,args) {
	const track=tracks.get(book);
	if (!track?.required || track.key!==key()) return;
	const plan=method(args);
	if (!plan || track.methods.has(plan) || track.known.has(source))
		fail(ERRORS.INVALID_STATE,'尚未交单。本版自查已要求换方案，不能重复已失败的实现或方案。'+changeMethod+
			'缺少必要依据时，带 taskId 用 askHuman 提交具体障碍。');
}

// Prioritize the family that gained the most newly broken inputs. Return
// its existing page cursor, never a second copy of all historical failures.
function focus(pages,best) {
	let selected;
	for (const [i,[kind,rows]] of pages.groups.entries()) {
		let count=0, offset;
		for (const [j,row] of rows.entries()) if (!Object.hasOwn(best.failures,row.index)) {
			count++;
			offset??=j;
		}
		if (!selected || count>selected.regressed) selected={
			kind,regressed:count,query:pages.patterns[i].query,offset:offset??0,example:rows[offset??0].index,
		};
	}
	return selected;
}

export function recordPreflight(book,{key,source,args,failures,total,pages}) {
	const latest={failed:Object.keys(failures).length,source,failures};
	let track=tracks.get(book);
	if (!track || track.key!==key) {
		track={key,known:new Set(),methods:new Set(),stalls:0};
		tracks.set(book,track);
	}
	const {best,previous}=track;
	const progress=compareFailures(previous?.failures,failures,total);
	const plan=method(args);
	if (plan) track.methods.add(plan);
	track.known.add(source);
	track.previous=latest;
	if (!best || latest.failed<best.failed) {
		track.best=latest;
		track.stalls=0;
		track.required=false;
		return {progress};
	}
	// Identical resubmissions are not additional implementation attempts.
	// Compare against the minimum, not a temporary jump (744→927→786).
	if (previous.source!==source) track.stalls++;
	const diff=compareFailures(best.failures,failures,total);
	const severe=latest.failed-best.failed>=Math.max(2,Math.ceil(best.failed/5));
	// A single moving failure may be a different edge case each time.
	const limit=best.failed===1 && diff.resolved===1 ? 3 : 2;
	if (severe || track.stalls>=limit) track.required=true;
	if (!track.required) return {progress};
	return {progress,strategy:{
		reason:severe?'regressed':'stalled',bestFailed:best.failed,bestSource:best.source,stalls:track.stalls,
		regressed:diff.regressed,resolved:diff.resolved,focus:focus(pages,best),
	}};
}

export function strategyHint({strategy:s,failed}) {
	const f=s.focus;
	return '【停止当前方案】历史自查最低失败 '+s.bestFailed+'，当前 '+failed+'，相对最低版新增失败 '+s.regressed+'。'+
		'先核对「'+f.kind+'」第 '+f.example+' 条与邻近对照，找出首个错误分支。缺样本才用 checkpoint 带原 taskId、expectedRevision、strategy.focus 的 query 和 offset。'+
		changeMethod;
}
