/** 第一次接管：只收人类看过并点名同意的那份成果。模型的解释不能替人授权写仓库。 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { msg, render } from './messages.js';
import { inspect, open, preview } from './place.js';

export const NEEDS_REPO = new Set(['no_repo', 'no_commit']), NEEDS_MAIN = new Set(['no_main', 'main_gone']);
/** 每次答复时重新检查。内容、分支或提交变了就重新问，不能拿上次的同意提交新文件。 */
export async function prepare({ root, library, history }, main, language, skipped) {
	const first = !existsSync(join(root, '.ai-team', 'hub.db')), probe = await inspect(root, main, first), label = (key) => render(msg(key), language);
	const ask = (code, what, options = [], proof = null) => ({ code, what, options, key: JSON.stringify([code, what, proof]) });
	if (!probe.ready) {
		const { code, what: why, branches } = probe;
		if (NEEDS_REPO.has(code)) {
			const expected = await preview(root, true);
			return { ...ask(code, msg('offer_create', { why, files: Object.keys(expected) }), [label('option_create')], expected), expected };
		}
		return NEEDS_MAIN.has(code) ? ask(code, msg('offer_main', { why, branches }), branches) : ask(code, msg('offer_fix', { why }));
	}
	if (!first) return probe;
	const repo = open(root, probe.main), here = await repo.here();
	if (!main && here && here !== probe.main && probe.branches.includes(here)) return ask('no_main', msg('offer_main', { why: msg('other_branch', { here, main: probe.main }), branches: probe.branches }), probe.branches);
	const { branch, leftovers, lastNumber } = history();
	if (!branch && !lastNumber && !leftovers?.length && !library?.earlier?.().length) return probe;
	const from = await repo.head();
	if (here === probe.main) {
		const dirty = await repo.dirty(), files = Object.keys(dirty);
		if (files.length) {
			const step = ask('commit', msg('offer_commit', { main: probe.main, files }), [label('option_commit'), label('option_skip')], [from, dirty]);
			if (!skipped.has(step.key)) return { ...step, repo, from, files: dirty };
		}
	}
	if (branch && probe.branches.includes(branch)) {
		const sha = await repo.head(`refs/heads/${branch}`);
		if (!await repo.contains(sha)) {
			const step = ask('merge', msg('offer_merge', { main: probe.main, branch, sha: sha.slice(0, 12) }), [label('option_merge'), label('option_skip')], [from, sha]);
			if (!skipped.has(step.key)) return { ...step, repo, from, sha };
		}
	}
	return probe;
}

/** 临时目录里试合并。文件有冲突、主分支已经变了，都不改主分支。 */
export async function bringIn({ code, repo, from, sha, files }) {
	if (code === 'commit') {
		const { left } = await repo.take('Save work from before the upgrade', { from, files });
		return left.length ? msg('not_saved', { files: left.map((row) => row.file) }) : null;
	}
	return repo.temp(from, async (trial) => {
		const conflicts = await trial.merge(sha, 'Merge previously accepted work');
		if (conflicts.length) return msg('import_conflict', { files: conflicts.map((row) => row.file) });
		if (await repo.advance(from, await trial.head())) {
			const kept = await repo.catchUp();
			if (kept.length) return msg('import_kept', { files: kept });
		}
		return null;
	});
}
