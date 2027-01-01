/** 人类显式验收声明的词表。只有完整的控制词和编号才能批准，不能从语义猜授权。 */
export const titles = new Map([
	['验收命令', 'delivery'], ['交付验收命令', 'delivery'], ['acceptance commands', 'delivery'],
	['合并验收命令', 'merge'], ['merge checks', 'merge'], ['merge acceptance commands', 'merge'],
	['只读验收文件', 'files'], ['protected files', 'files'],
	['验收要求', 'criteria'], ['验收标准', 'criteria'], ['人工验收', 'criteria'], ['acceptance criteria', 'criteria'],
]);
export const bullet = /^(?:[-+*•]|\d+[.)、])\s+/;
export const example = /^(?:#{1,6}\s+)?(?:(?:(?:以下|下面)(?:仅|只)?[是为])?(?:示例|例子|例如|举例|引用|反例)|examples?|for example)\s*(?:[:：]|$)/i;
export const denied = /^(?:请?不要|别|请勿|无需|不必|不用|禁止|无$|(?:do not|don't|never|none|no|not|n\/a)\b)/i;
export const location = /(?<=验收命令)\s*(?:（在项目根目录运行）|\(在项目根目录运行\))$/;
export const countNote = /\s+\[minPassed=(\d+)\]$|（([\d,]+)\s*条(?:已确认的)?(?:历史)?用例(?:，会列出失败项，不能修改)?）$/;
export const change = /^(替换验收规则|清空验收规则|replace acceptance rules|clear acceptance rules)[ \t]+#(\d+)[ \t]*(?:\r?\n|$)/i;
export const decision = /^(确认验收规则|撤销待确认验收|验收通过|confirm acceptance rules|discard pending acceptance|accept result)[ \t]+#(\d+)$/i;
export const clearRules = /^(清空|clear)/i;
export const controls = {
	zh: { confirm: '确认验收规则', discard: '撤销待确认验收', sign: '验收通过' },
	en: { confirm: 'confirm acceptance rules', discard: 'discard pending acceptance', sign: 'accept result' },
};
export const actionOf = word => Object.values(controls).flatMap(words => Object.entries(words)).find(([, name]) => name === word)?.[0];
