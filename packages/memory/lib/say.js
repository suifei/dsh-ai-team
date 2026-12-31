/** 查到的东西怎么说给模型听。一律英文，写明看原文要填的编号。 */
import { spot } from './find.js';
import { around, pieces, places, tidy } from './text.js';
import { clock, moment, newest, stamp } from './time.js';

const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const listing = (rows) => rows.map((row) => `- ${row}`).join('\n');
/** 意思相近的给几份：字面上已经找到了，只补几份。总有“最相近”的，不等于真有关系。 */
const NEAR = 3, ALONE = 8;
/** 总共最多给几行。 */
export const LINES = 30;
/** 每份最多给几处。先让每一份都露一处，还有空位再给第二处。只在一份里找，最多给 MOST 处。 */
const EACH = 5, MOST = 20;
function share(rows) { const given = rows.slice(0, LINES).map(() => 1); let left = LINES - given.length; for (let n = 2; n <= EACH; n += 1) for (let at = 0; at < given.length && left > 0; at += 1) if (rows[at].parts.length >= n) { given[at] = n; left -= 1; } return given; }

/** 几处没有列出来的。里面有比列出来的都新的，写明是哪一处：不然会把看得到的当成最新的。 */
const later = (hidden, shown) => { const [last, seen] = [hidden, shown].map((rows) => newest(rows.filter((row) => row?.dated))); return last && !(seen?.time >= last.time) ? `, the latest of them ${[last.id, clock(last.time)].filter(Boolean).join(', ')}` : ''; };
const titled = (part) => [part.at, moment(part.time) !== null && clock(moment(part.time))].filter(Boolean).join(', ');

/** 作不作数。标题、原文里已经写了的不重复。 */
const flagOf = ({ flag }, text) => flag && !text.includes(flag) ? flag : '';
/** 整份的抬头：标题，作不作数，什么时候的，现在几点。各段自己有时间的，写在各段上。 */
export const heading = (record, when, now) => [`# ${record.title}`, flagOf(record, record.title) && `(${record.flag})`, `${when ? `${when.dated ? 'Last changed' : 'Known since'} ${clock(when.time)}${when.dated ? '' : ', but it may be older'}. ` : ''}It is now ${clock(now)}.`].filter(Boolean).join('\n');
/** 整份的正文。 */
export const whole = (parts) => parts.map((part) => { const at = titled(part); return `${at ? `## ${at}\n` : ''}${part.text}`; }).join('\n\n');

/** 只在一份里找。已经点名要这一份，全局不找的内容也找。太多列不完的，各段有时间就留最近的几处，没有就留最前面的。 */
export function within(record, parts, find, asked, when, now) {
	const rows = [{ at: 'Title', text: record.title }, ...parts.flatMap(pieces)].map((row) => ({ ...row, at: spot(row), n: new Set(places(`${row.at}\n${row.text}`, asked).map((hit) => hit.word)).size })), top = Math.max(0, ...rows.map((row) => row.n)), best = rows.filter((row) => row.n === top);
	if (top === 0) return `Nothing found for “${find}” in ${record.id}. Give only the id to read all of it.`;
	const about = [flagOf(record, ''), when && `${when.dated ? 'last changed ' : ''}${stamp(when)}`, `it is now ${clock(now)}`].filter(Boolean).join(', '), dated = best.some((row) => moment(row.time) !== null), some = dated ? best.slice(-MOST) : best.slice(0, MOST), left = best.length - some.length;
	return `${top < asked.length ? `Nothing contains all ${asked.length} words in one place. These contain ${top} of them.\n` : ''}Found in ${count(best.length, 'place')} in ${record.id} (${about}):\n\n${some.map((row) => `## ${titled(row) || record.title}\n${row.text}`).join('\n\n')}${left > 0 ? `\n\n${count(left, `${dated ? 'earlier' : 'more'} place`)} not listed. Add a word to narrow it down.` : ''}`;
}

const gist = (lead, asked) => `${lead.at ? `${lead.at}: ` : ''}${around(lead.text, asked, 240)}`;
/** 还有哪几份提到它。 */
export const mentions = (rows, records) => rows.length === 0 ? '' : `\n\nAlso mentioned in: ${rows.slice(0, LINES).map(({ parts: [part] }) => `${part.id} (${stamp(part)})`).join(', ')}${records > LINES ? ` and ${records - LINES} more` : ''}.`;
/** 命中的那一段只有几个字的，看不出这份记录讲什么，带上它的正文。有自己编号的一段（对话里的一句）不用：开头那一句和它没有关系。 */
const line = (row, part, asked, room) => `${part.id} | ${[stamp(part), flagOf(row, part.text), part.at.replace(`${part.id}, `, '')].filter(Boolean).join(', ')}: ${around(part.text, asked, room)}${part.id === row.id && part.text.length < 80 && row.lead && row.lead.text !== part.text ? ` — ${gist(row.lead, asked)}` : ''}`;
const tail = (notes) => notes.some(Boolean) ? ` (${notes.filter(Boolean).join('; ')})` : '';
/** 一样的内容还在哪里。别处更晚的，写明最晚是什么时候：说过一次、改了、又说回来，算数的是最后一次。 */
const same = ({ also, time }) => { const last = newest(also.filter((row) => row.dated)); return also.length > 0 ? `the same is in ${also.slice(0, 5).map((row) => row.id).join(', ')}${also.length > 5 ? ` and ${also.length - 5} more` : ''}${last?.time > time ? `, last on ${clock(last.time)}` : ''}` : ''; };
/** 找遍全部的结果：点了名的；含有这些词的；意思相近、上面没有列出来的。一样的内容只给一次，写明还在哪几份里。now：现在几点。 */
export function found(find, asked, { named, rows, places: all, records, latest, close, lost }, now) {
	const note = lost.length > 0 ? `\n(Cannot be read right now, so this may be incomplete: ${lost.slice(0, 5).join(', ')}${lost.length > 5 ? ` and ${lost.length - 5} more` : ''}.)` : '';
	const room = all <= 5 ? 800 : 240, given = share(rows), left = records - given.length, listed = new Set(rows.slice(0, given.length).map((row) => row.id)), near = close.filter((row) => !listed.has(row.id)).slice(0, rows.length > 0 ? NEAR : ALONE);
	const shown = given.map((n, at) => rows[at].parts.slice(0, n)), known = [...named, ...shown.flat(), ...near.map((row) => row.parts[0])].some((row) => row.time !== null && !row.dated);
	const how = `Each is marked with when it was last changed; it is now ${clock(now)}.${known ? ' “known since” is only when it was first seen here, so it may be older.' : ''} Give the id to read the original, or both id and find to see every place in one record`;
	const lines = shown.flatMap((parts, at) => parts.map((part, k) => { const rest = rows[at].parts.slice(parts.length); return `${line(rows[at], part, asked, room)}${tail([same(part), k === parts.length - 1 && rest.length > 0 && `${rest.length} more in ${rows[at].id}${later(rest, parts)}`])}`; }));
	const text = [
		named.length > 0 && `Records you named:\n${listing(named.map((row) => `${entry(row, row)}${row.lead ? ` — ${gist(row.lead, asked)}` : ''}`))}`,
		rows.length > 0 && `Found in ${count(all, 'place')}, ${count(records, 'record')}, the best match first. ${how}:\n${listing(lines)}${left > 0 ? `\n${count(left, 'more record')} not listed${later([latest], shown.flat())}. Add a word to narrow it down.` : ''}`,
		near.length > 0 && `${rows.length > 0 ? 'Not listed above, but close in meaning' : `Nothing ${named.length > 0 ? 'else ' : ''}contains these words. This is the closest in meaning. ${how}`}:\n${listing(near.map((row) => `${line(row, row.parts[0], asked, 240)}${tail([same(row.parts[0])])}`))}`,
		rows.length + near.length === 0 && (named.length > 0 ? `Nothing else found for “${find}”.` : `Nothing found for “${find}”. Try other words, or the same in another language. Leave everything empty to see which records there are.`),
	];
	return `${text.filter(Boolean).join('\n')}${note}`;
}

/** 清单里的一行。 */
export const entry = (record, when) => `${record.id} | ${[stamp(when), flagOf(record, record.title), tidy(record.title)].filter(Boolean).join(', ')}`;
/** 目录里每一类列最前面几份。 */
export const FIRST = 20;
/** 有哪些来源、各有多少、最前面的几份。when：每一份是什么时候的。 */
export const contents = (rows, now) => rows.every((row) => row.records.length === 0 && !row.error) ? 'There is nothing here yet.' : [`It is now ${clock(now)}.`, ...rows.map(({ name, records, when, error }) => error ? `## ${name}\nCannot be read right now: ${error?.message ?? error}` : [`## ${name} (${records.length})`, ...records.slice(0, FIRST).map((one, n) => `- ${entry(one, when[n])}`), ...(records.length > FIRST ? [`- ${records.length - FIRST} more; the id “${name}” lists them all`] : [])].join('\n'))].join('\n\n');
