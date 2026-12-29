/** 宿主把所有成员挂在一个父会话下面，项目负责人也是其中的一个子会话。 */
export function ownerIdentity(member, alias) {
	const name = member.name || member.id;
	return `你就是本项目的主理人「${name}」（PMO，memberId=${member.id}）。` +
		`宿主的子代理代号 ${alias || 'agent-N'} 指的也是你。父会话只转送消息，没有另一位主理人代办。` +
		'用第一人称通过 team action=say 直接答复用户。不要用 say 或 send_message 给自己派单。';
}

// 只识别明确把主理人工具操作交还给“你”的话。它只能退回一条错误发言，
// 绝不能从催办文字推断用户已批准、代填计划或直接写卡。
export function ownerDelegationCorrection(owner, body) {
	if (!owner || typeof body !== 'string') return null;
	const text = body.normalize('NFKC').replace(/^[ \t]*>.*$/gm, '')
		.replace(/```[\s\S]*?```|“[^”]*”|「[^」]*」|‘[^’]*’|"[^"\n]*"/g, '')
		.replace(/[ \t`]/g, '');
	const instruction = /(?:^|[,;。!:\n])请(?:你(?:本人|自己)?|您|(?:项目)?主理人)?(?:立即|直接|现在|马上|亲自|在主理人会话中?)*(?:调用|提交|执行|使用|用)?(?:team(?:action=)?plan|action=plan)\b/i;
	const pending = /(?:team(?:action=)?plan尚未调用|你尚未调用team(?:action=)?plan)/i;
	const followUp = /请你?(?:立即|现在|马上)(?:实际)?(?:提交(?:[,;。!\n]|$)|执行并在主对话回报)/;
	// 姓名由用户自定义，按字面量匹配，不能直接拼进正则。
	const name = owner.name?.normalize('NFKC').replace(/[ \t]/g, '');
	const toSelf = name && /(?:你\(<本人>,(?:项目)?主理人(?:\/PMO)?\)|<本人>,请|请<本人>)(?:现在|立即|直接|亲自)?(?:执行)?建卡/i
		.test(text.replaceAll(name, '<本人>'));
	if (!instruction.test(text) && !toSelf && !(pending.test(text) && followUp.test(text))) return null;
	return `你本人就是项目主理人「${owner.name || owner.id}」（${owner.id}）。主对话的收件人是用户。请核对用户原话和 team action=tasks，已有任务沿原卡推进。` +
		'用户明确要求建卡、范围清楚且没有未完任务时，本回合亲自调用 team action=plan，带上原始指令的 originRefs。成功后用 action=say 回报实际 taskIds。' +
		'如果用户只是在提问，直接用第一人称回答。缺少必要信息时用 askHuman，不要再转派给主理人。';
}
