/** 每条记忆是什么时候的。有两种时间：来源写的，是内容自己的；收录的，是第一次收进索引的时候。来源没写才用后一种，它只能说明“至少从那时起就有了”：索引一重建，它就从头算。 */

/** 来源写的时间，整成毫秒。没写、不是时间的，都算没有。 */
export const moment = (value) => { const at = value === null || value === undefined ? NaN : Math.round(Number(value)); return Math.abs(at) <= 8.64e15 ? at : null; };
/** @returns {{ time: number, dated: boolean }} dated：是来源写的，还是只知道什么时候收录的 */
export const age = (time, stored) => ({ time: time ?? stored, dated: time !== null });
/** 几个里面最新的一个。 */
export const newest = (rows) => rows.reduce((best, row) => best === null || row.time > best.time ? row : best, null);

const pad = (n, wide = 2) => String(n).padStart(wide, '0');
/** yyyy-MM-dd HH:mm:ss.sss，本机的时区。写全了，按字面比就是先后：没有年份，跨了年会反过来；同一分钟里的几句，只到分钟就分不出谁在后。 */
export const clock = (at) => { const day = new Date(at); return `${pad(day.getFullYear(), 4)}-${pad(day.getMonth() + 1)}-${pad(day.getDate())} ${pad(day.getHours())}:${pad(day.getMinutes())}:${pad(day.getSeconds())}.${pad(day.getMilliseconds(), 3)}`; };
/** 写给模型看的样子。只知道收录时间的要写明，不能让它当成是那时才写的。不知道的不写。 */
export const stamp = (when) => typeof when?.time === 'number' ? `${when.dated ? '' : 'known since '}${clock(when.time)}` : '';
