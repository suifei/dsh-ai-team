const plain = (path) => path.replaceAll('\\', '/');
/** 任务可以改哪些文件，范围写法：`src/api/**`、`*.md`、`src/core.js`、`docs/`。Windows 上常写成 `src\api`，一样认。 */
export function inScope(name, scope) {
	const file = plain(name);
	return scope.some((raw) => {
		const rule = plain(raw).replace(/^\.?\//, '');
		if (rule.endsWith('/')) return file.startsWith(rule);
		const body = rule.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*\/?|\*|\?/g, (token) => ({ '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' })[token]);
		return new RegExp(`^${body}$`).test(file) || (!/[*?]/.test(rule) && file.startsWith(`${rule}/`));
	});
}
