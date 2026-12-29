import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import test from 'node:test';

const root = new URL('../', import.meta.url);
const read = path => readFileSync(new URL(path, root));
const shots = JSON.parse(read('site/screens.json'));

test('官网最近更新与 README 顺序一致，0.6.3 包含完整功能和旧版升级提醒', () => {
	const sections = read('CHANGELOG.md').toString('utf8').split(/^## /m).slice(1);
	const versions = sections.map(section => section.split(' - ')[0]);
	const recent = read('README.md').toString('utf8').split('## 最近更新')[1].split(/^## /m)[0];
	const highlights = [...recent.matchAll(/^\*\*(\d+\.\d+\.\d+)\*\*/gm)].map(match => match[1]);
	// 官网依次将前四个二级标题映射为 changes.html#part-1 至 #part-4。
	assert.ok(highlights.length >= 4);
	assert.deepEqual(highlights, versions.slice(0, highlights.length));
	assert.ok(!sections.some(section => section.startsWith('0.7.0 - 2026-12-28')));
	const index = versions.indexOf('0.6.3');
	assert.deepEqual(versions.slice(index - 1, index + 2), ['0.6.4', '0.6.3', '0.6.2']);
	for (const feature of ['天网协同', '动态派单', 'Git 自动验收', '故障换模', '内存保护', '日常操作']) {
		assert.ok(sections[index].includes('**' + feature + '**'), feature);
	}
	assert.match(sections[index], /0\.7\.0.*手动.*0\.6\.x.*无需迁移项目/);
});

test('截图索引保留原有分享编号，图片目录仅收录审核过的 PNG', () => {
	const keys = shots.map(row => row[2]);
	assert.deepEqual(keys.slice(0, 24), [
		'single-qa', 'add-qa', 'dual-qa', 'parallel-review', 'conversation', 'new-project',
		'quick-find', 'board', 'tasks', 'overview', 'team', 'inbox', 'workflow', 'large-canvas',
		'fit-canvas', 'independent', 'compare', 'compact-tasks', 'compact-inbox', 'dark-canvas',
		'dark-overview', 'dispatch', 'source', 'replay',
	]);
	assert.deepEqual(readdirSync(new URL('site/screens/', root)).sort(), keys.map(key => key + '.png').sort());
	for (const key of keys) {
		const image = read('site/screens/' + key + '.png');
		assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
		let start = 8, chunk;
		while (start < image.length) {
			chunk = image.toString('ascii', start + 4, start + 8);
			assert.ok(['IHDR','IDAT','IEND','sRGB','pHYs'].includes(chunk), key + ' 图片含额外数据 ' + chunk);
			start += image.readUInt32BE(start) + 12;
		}
		assert.equal(start, image.length);
		assert.equal(chunk, 'IEND');
	}
});

test('README 的文渊阁截图都能直接定位到对应场景', () => {
	const home = JSON.parse(read('package.json')).homepage;
	assert.equal(home, 'https://suifei.github.io/dsh-ai-team/');
	const lines = read('README.md').toString('utf8').split('\n').filter(line => line.includes('/site/screens/'));
	assert.ok(lines.length >= 3);
	for (const line of lines) {
		const [, key, number] = line.match(/\/site\/screens\/([a-z-]+)\.png\)\]\((?:https:[^#]+)#(\d+)\)/) ?? [];
		assert.ok(key && line.includes(home + 'gallery.html#' + number + ')'), line);
		assert.equal(shots[number-1]?.[2], key);
	}
});
