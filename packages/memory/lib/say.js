/** 查到的东西怎么说给模型听。一律英文，写明看原文要填的编号。 */
import { spot } from './find.js';
import { pieces } from './sources.js';
import { around, places, tidy } from './text.js';

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const listing = (rows) => rows.map((row) => `- ${row}`).join('\n');
/** 意思相近的给几份：字面上已经找到了，只补几份。总有“最相近”的，不等于真有关系。 */
const NEAR = 3, ALONE = 8;
/** 总共最多给几行。 */
export const LINES = 30;
/** 每份最多给几处。先让每一份都露一处，还有空位再给第二处。 */
const EACH = 5;
function share(rows) { const given = rows.slice(0, LINES).map(() => 1); let left = LINES - given.length; for (let n = 2; n <= EACH; n += 1) for (let at = 0; at < given.length && left > 0; at += 1) if (rows[at].parts.length >= n) { given[at] = n; left -= 1; } return given; }

/** 整份。 */
export const whole = (record, parts) => [`# ${record.title}`, ...parts.map((part) => `${part.at ? `## ${part.at}\n` : ''}${part.text}`)].join('\n\n');

/** 只在一份里找。已经点名要这一份，全局不找的内容也找。 */
export function within(record, parts, find, asked) {
	const rows = [{ at: 'Title', text: record.title }, ...parts.flatMap(pieces)].map((row) => ({ ...row, at: spot(row), n: new Set(places(`${row.at}\n${row.text}`, asked).map((hit) => hit.word)).size })), top = Math.max(0, ...rows.map((row) => row.n)), best = rows.filter((row) => row.n === top);
	if (top === 0) return `Nothing found for “${find}” in ${record.id}. Give only the id to read all of it.`;
	return `${top < asked.length ? `Nothing contains all ${asked.length} words in one place. These contain ${top} of them.\n` : ''}Found in ${count(best.length, 'place')} in ${record.id}:\n\n${best.slice(0, 20).map((row) => `## ${row.at || record.title}\n${row.text}`).join('\n\n')}${best.length > 20 ? `\n\n${count(best.length - 20, 'more place')} not listed. Add a word to narrow it down.` : ''}`;
}

const gist = (lead, asked) => `${lead.at ? `${lead.at}: ` : ''}${around(lead.text, asked, 240)}`;
/** 还有哪几份提到它。 */
export const mentions = (rows, records) => rows.length === 0 ? '' : `\n\nAlso mentioned in: ${rows.slice(0, LINES).map((row) => row.parts[0].id).join(', ')}${records > LINES ? ` and ${records - LINES} more` : ''}.`;
/** 命中的那一段只有几个字的，看不出这份记录讲什么，带上它的正文。有自己编号的一段（对话里的一句）不用：开头那一句和它没有关系。 */
const line = (row, part, asked, room) => `${part.id} | ${[[!part.text.includes(row.flag) && row.flag, part.at.replace(`${part.id}, `, '')].filter(Boolean).join(', '), around(part.text, asked, room)].filter(Boolean).join(': ')}${part.id === row.id && part.text.length < 80 && row.lead && row.lead.text !== part.text ? ` — ${gist(row.lead, asked)}` : ''}`;
const tail = (notes) => notes.some(Boolean) ? ` (${notes.filter(Boolean).join('; ')})` : '', same = ({ also }) => also.length > 0 ? `the same is in ${also.slice(0, 5).join(', ')}${also.length > 5 ? ` and ${also.length - 5} more` : ''}` : '';
/** 找遍全部的结果：点了名的；含有这些词的；意思相近、上面没有列出来的。一样的内容只给一次，写明还在哪几份里。 */
export function found(find, asked, { named, rows, places: all, records, close, lost }) {
	const note = lost.length > 0 ? `\n(Cannot be read right now, so this may be incomplete: ${lost.slice(0, 5).join(', ')}${lost.length > 5 ? ` and ${lost.length - 5} more` : ''}.)` : '';
	const room = all <= 5 ? 800 : 240, given = share(rows), left = records - given.length, listed = new Set(rows.slice(0, given.length).map((row) => row.id)), near = close.filter((row) => !listed.has(row.id)).slice(0, rows.length > 0 ? NEAR : ALONE);
	const how = 'Give the id to read the original, or both id and find to see every place in one record';
	const lines = given.flatMap((n, at) => rows[at].parts.slice(0, n).map((part, k) => `${line(rows[at], part, asked, room)}${tail([same(part), k === n - 1 && rows[at].parts.length > n && `${rows[at].parts.length - n} more in ${rows[at].id}`])}`));
	const text = [
		named.length > 0 && `Records you named:\n${listing(named.map((row) => `${row.id} | ${[row.flag, row.title].filter(Boolean).join(', ')}${row.lead ? ` — ${gist(row.lead, asked)}` : ''}`))}`,
		rows.length > 0 && `Found in ${count(all, 'place')}, ${count(records, 'record')}, the best match first. ${how}:\n${listing(lines)}${left > 0 ? `\n${count(left, 'more record')} not listed. Add a word to narrow it down.` : ''}`,
		near.length > 0 && `${rows.length > 0 ? 'Not listed above, but close in meaning' : `Nothing ${named.length > 0 ? 'else ' : ''}contains these words. This is the closest in meaning. ${how}`}:\n${listing(near.map((row) => `${line(row, row.parts[0], asked, 240)}${tail([same(row.parts[0])])}`))}`,
		rows.length + near.length === 0 && (named.length > 0 ? `Nothing else found for “${find}”.` : `Nothing found for “${find}”. Try other words, or the same in another language. Leave everything empty to see which records there are.`),
	];
	return `${text.filter(Boolean).join('\n')}${note}`;
}

/** 有哪些来源、各有多少、最前面的几份。 */
export const contents = (rows) => rows.every((row) => row.records.length === 0 && !row.error) ? 'There is nothing here yet.' : rows.map(({ name, records, error }) => error ? `## ${name}\nCannot be read right now: ${error?.message ?? error}` : [`## ${name} (${records.length})`, ...records.slice(0, 20).map((one) => `- ${one.id}: ${tidy(one.title)}`), ...(records.length > 20 ? [`- ${records.length - 20} more; the id “${name}” lists them all`] : [])].join('\n')).join('\n\n');
