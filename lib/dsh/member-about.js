/**
 * 成员的设定：做事的习惯、备忘、分给他的技能。写进他自己每次会话的开头。
 * 人写的内容原样给，是什么语言就什么语言；程序的话用英文。
 */
import { readFile, stat } from 'node:fs/promises';
import { findSkill } from '../runtime/skill-loader.js';
import { isSkillExcluded } from '../runtime/skill-policy.js';
import { inspectFileSkill } from '../runtime/skill-provider.js';

/** 这么长以内的技能直接写进去；更长的只写说明，用到的时候自己打开。 */
const SHORT = 2000;

/** 分给他的技能，按顺序在这几个目录里找。找不到文件的只有名字：可能是宿主自带的，也可能已经删了。 */
export async function skillsOf(member, roots) {
	const names = [...new Set(member?.skills ?? [])].filter((name) => typeof name === 'string' && name !== '' && !isSkillExcluded(name));
	return Promise.all(names.map(async (name) => {
		const found = await findSkill(roots, name);
		if (!found) return { name };
		const about = inspectFileSkill(found.text, name).description ?? '';
		return { name, about, path: found.path, time: (await stat(found.path).catch(() => null))?.mtimeMs ?? null, text: found.text.replace(/^---\r?\n[\s\S]*?\r?\n---\s*/, '').trim() };
	}));
}

const oneSkill = ({ name, about, path, text }) => text === undefined ? `### ${name}\nOpen it with the skill tool before you do work it fits.`
	: `### ${name}\n${text.length <= SHORT ? text : `${about ? `${about}\n` : ''}It is long. Read it before you do work it fits: ${path}`}`;

/** 没有任何设定就是空的。 */
export function aboutMember({ personality, notes } = {}, skills = []) {
	const own = (notes ?? []).filter((one) => typeof one === 'string' && one.trim() !== '');
	return [personality?.trim() ? `## How you work\n${personality.trim()}` : '',
		own.length > 0 ? `## Notes from earlier work, oldest first\n${own.map((one) => `- ${one.trim()}`).join('\n')}` : '',
		skills.length > 0 ? `## Skills given to you\n${skills.map(oneSkill).join('\n\n')}` : ''].filter(Boolean).join('\n\n');
}

/** 全队的技能也给别人查：宿主登记过的不重复。@param {{id: string}[]} rows 宿主那边已经有的 */
export function skillPages(rows, skills) {
	const seen = new Set(rows.map((row) => row.id));
	return skills.filter((row) => row.text !== undefined && !seen.has(`skill ${row.name}`) && seen.add(`skill ${row.name}`)).map(({ name, about, path, time }) => ({ id: `skill ${name}`, about, time, load: () => readFile(path, 'utf8') }));
}
