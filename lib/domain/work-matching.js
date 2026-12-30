import { isQaMember } from './member-profile.js';
import { isLeadMember, pairedReviewer, teamRoles } from './policy.js';

// A generic executor is not necessarily a software engineer. Use declared
// roles and talent IDs, never names, personality text or the contents of files.
const design = /^(?:UX|UI|UI\/UX|UX\/UI|交互|视觉|用户体验)\s*(?:设计师?|designer)?$/i;
const business = /^(?:业务|商务|商业|市场|运营|需求)(?:分析师?|研究员?)?$|^business analyst$/i;
const engineering = /^(?:编程|程序员|游戏程序|(?:前端|后端|全栈|软件|客户端|服务端)?(?:开发|工程师|开发工程师)|(?:software |front[- ]?end |back[- ]?end |full[- ]?stack )?(?:engineer|developer|programmer))$/i;
const source = /\.(?:[cm]?[jt]sx?|py|rs|go|java|cs|cpp|c|h|rb|swift|kt|vue|php|css|html)\b/i;
const tests = /(?:^|[\\/])(?:tests?|__tests__)[\\/]|(?:\.test|\.spec|_test)\.\w+$|(?:^|[\\/])test_/i;

export function memberSpecialty(member) {
	if (isQaMember(member)) return 'qa';
	const role = member?.role?.trim();
	if (design.test(role) || member?.talent === 'ux-designer') return 'design';
	if (business.test(role) || member?.talent === 'biz-analyst') return 'business';
	if (engineering.test(role) || ['engineer','gameplay-programmer'].includes(member?.talent)) return 'engineering';
}

export function isEngineer(member) {
	return memberSpecialty(member) === 'engineering';
}

export function workSpecialty(task) {
	const title = task?.title ?? '';
	if (/^(?:独立\s*(?:验收|复验|QA)|QA\s*验收|independent (?:review|qa)\b)/i.test(title)) return 'qa';
	if (task?.codeDelivery || (Array.isArray(task?.writeScopes) && task.writeScopes.some(path => source.test(path) && !tests.test(path)))) return 'engineering';
	if (/^(?:只读|核对|测试|验证|评估|分析|复现|排查|仅分析|review\b|test\b|verify\b)/i.test(title)) return;
	if (/(?:修复|修正|修改|实现|编写|改写|重构|开发|\b(?:fix|implement|modify|patch|refactor|code)\b)/i.test(title) &&
		(source.test(title) || /代码|接口|函数|组件|前端|后端|程序|模块|\b(?:API|code|function)\b/i.test(title))) return 'engineering';
	if (/交互设计|界面设计|设计原型|用户体验设计|(?:UI|UX)\s*设计/i.test(title)) return 'design';
	if (/商业分析|业务分析|需求调研|市场调研|商务谈判|竞品分析/.test(title)) return 'business';
}

export const specialtyLabels = { engineering:'编程', qa:'独立验收', design:'交互设计', business:'业务分析' };

// A bound session stays 'running' between turns. Only the live turn and
// outstanding assignments (including review work) make a ready member busy.
export function freeForWork(state, member, inTurn) {
	if (member?.kind !== 'agent' || !['running','idle'].includes(member.status) || isLeadMember(member,state) ||
		(member.sessionId && inTurn?.(member.sessionId))) return false;
	return !Object.values(state.tasks ?? {}).some(t => !t.tombstone &&
		['pending','in_progress','pending_acceptance'].includes(t.status) &&
		(t.assigneeId === member.id || (t.status === 'pending_acceptance' && pairedReviewer(state,t)?.id === member.id)));
}

// Prefer a matching specialty only when the file gives an unambiguous signal.
// Equal choices stay with the lead rather than silently picking a favourite.
export function availableEngineer(state, inTurn, target) {
	const { developers, qas } = teamRoles(state);
	if (!qas.some(m => freeForWork(state,m,inTurn))) return;
	const available = developers.filter(m => isEngineer(m) && freeForWork(state,m,inTurn));
	if (available.length < 2) return available[0];
	const ui = /\.(?:[jt]sx|vue|html|css)$/i.test(target);
	const matches = available.filter(m => ui && /前端|front[- ]?end/i.test(m.role));
	if (matches.length === 1) return matches[0];
}
