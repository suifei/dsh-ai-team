/**
 * 任务中心自己要说的话。每一句有一个名字，每种语言写一份；存下来的是名字和参数，看的时候才写成文字。
 * 给人类看的用人类的语言，任务里的留言两边都会看到，所以不能写死成一种。加一种语言：照着 en 再写一份。
 */
const en = {
	in_use: () => 'another program (or another window) is already running this project. Close it there first.',
	newer_data: ({ file }) => `${file} was written by a newer version of this program. Please update the program first.`,
	// ---- 告诉人类：共识变了
	agreed: ({ id, by, member, issue, scope, text, why, old }) => `${{ human: 'Recorded as', pmo: 'The PMO has set', agent: `Proposed by ${member} in #${issue} and approved in review:` }[by]} agreement ${id}${scope.length > 0 ? ` (only for ${scope.join(', ')})` : ''}. The whole team follows it from now on: ${text}\nReason: ${why}${old ? `\nIt replaces agreement ${old.id}: ${old.rule}` : ''}\nIf this is wrong, just say so.`,
	agreement_cancelled: ({ old, text, why }) => `Agreement ${old} is cancelled and no longer applies: ${text}\nReason: ${why}\nIf this is wrong, just say so.`,
	agreement_dropped: ({ id, issue, old, now, rule, text }) => `Agreement ${id} did not take effect. While #${issue} was being merged, agreement ${old}, which it was meant to replace, became agreement ${now}: ${rule}\nWhat did not take effect: ${text}`,
	cancelling: ({ id }) => `cancel agreement ${id}`,
	// ---- 任务里的留言
	recheck: ({ changed }) => `The agreements changed after the review: ${changed.join(', ')}. The result has to be reviewed again against the current ones.`,
	agreement_ref: ({ id, gone }) => gone ? `agreement ${id} was cancelled` : `agreement ${id}`,
	outdated: ({ rows }) => `${rows.map((row) => `Agreement ${row.id} was meant to replace agreement ${row.old}, which no longer applies. The current one is agreement ${row.now}: ${row.rule}`).join('\n')}\nIf it still needs to change, record a new agreement that replaces the current one. If not, cancel your own.`,
	task_void: ({ note }) => `The goal has changed and this task is cancelled: ${note}`,
	task_rewritten: ({ note }) => `The requirements have been updated to the new goal: ${note}`,
	gave_up: ({ why }) => `Gave up: ${why}`,
	no_verdict: ({ what }) => `The rules contradict each other, so this cannot be judged: ${what}`,
	approved: ({ note }) => `Approved: ${note}`,
	merged: ({ sha }) => `Merged into the main branch as ${sha}.`,
	owner_lost: () => 'The engineer is gone. The task is open again.',
};

const zh = {
	in_use: () => '这个项目正由另一个程序（或者另一个窗口）带着，先在那边关掉。',
	newer_data: ({ file }) => `${file} 是更新版本的程序写的，请先升级程序。`,
	agreed: ({ id, by, member, issue, scope, text, why, old }) => `${{ human: '已记为', pmo: 'PMO 定了', agent: `${member}在 #${issue} 里提的，审查已通过：` }[by]}共识 ${id}${scope.length > 0 ? `（只针对 ${scope.join('、')}）` : ''}，全队照此执行：${text}\n原因：${why}${old ? `\n取代共识 ${old.id}：${old.rule}` : ''}\n不对的话直接说。`,
	agreement_cancelled: ({ old, text, why }) => `共识 ${old} 取消，不再要求：${text}\n原因：${why}\n不对的话直接说。`,
	agreement_dropped: ({ id, issue, old, now, rule, text }) => `共识 ${id} 没有生效：就在 #${issue} 合并的时候，它要取代的共识 ${old} 改成了共识 ${now}：${rule}\n没有生效的内容：${text}`,
	cancelling: ({ id }) => `取消共识 ${id}`,
	recheck: ({ changed }) => `审查之后共识有变化：${changed.join('、')}。对照现在的共识再审一次。`,
	agreement_ref: ({ id, gone }) => gone ? `共识 ${id} 取消` : `共识 ${id}`,
	outdated: ({ rows }) => `${rows.map((row) => `共识 ${row.id} 要取代的共识 ${row.old} 已经不作数了，现在是共识 ${row.now}：${row.rule}`).join('\n')}\n仍然要改的，重新记一条取代现在有效的那条；不用改了，就取消自己提的这条。`,
	task_void: ({ note }) => `目标调整，任务终止：${note}`,
	task_rewritten: ({ note }) => `要求已按新目标修改：${note}`,
	gave_up: ({ why }) => `放弃：${why}`,
	no_verdict: ({ what }) => `规则互相矛盾，没法判断对错：${what}`,
	approved: ({ note }) => `审查通过：${note}`,
	merged: ({ sha }) => `已合并到主分支，提交 ${sha}。`,
	owner_lost: () => '负责人失联，任务退回待领取。',
};

export const MESSAGES = { en, zh };
/** 一句话：名字加参数。参数里还可以有别的句子，写的时候一起写成同一种语言。 */
export const msg = (say, args = {}) => ({ say, ...args });
/** 写成文字。普通文字原样返回；没有的语言用英文。 */
export function write(value, language = 'en') {
	if (Array.isArray(value)) return value.map((one) => write(one, language));
	if (value === null || typeof value !== 'object') return value;
	const { say, ...args } = value, rest = Object.fromEntries(Object.entries(args).map(([key, one]) => [key, write(one, language)]));
	return say === undefined ? rest : (Object.hasOwn(MESSAGES, language) ? MESSAGES[language] : en)[say](rest);
}
