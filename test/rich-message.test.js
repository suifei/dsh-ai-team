import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLedger } from '../lib/ledger/writer.js';
import { TeamService } from '../lib/host/service.js';
import { planWakes } from '../lib/host/waker.js';
import { describeAttachments, findMentions, messageContent, normalizeAttachments, plainMentionLinks } from '../lib/domain/rich-message.js';
import { attachmentAt, displayName, readAttachment, uploadAttachment } from '../lib/host/attachment-routes.js';

// #65：主对话的「需求内容」= 文字 + 图片/文件 + @成员；文渊阁对话框与 DSH 标准会话共用这一份实现。
const image = { type: 'image', attachment: { attachmentId: 'img-1', mediaType: 'image/png', bytes: 10, width: 4, height: 3, name: '报错.png' } };
const file = { type: 'file', attachment: { attachmentId: 'f-1', bytes: 20, name: 'spec.pdf' } };
const human = { kind: 'human', memberId: 'h1' };

test('attachments keep only well-formed DSH image/file references, deduplicated and capped', () => {
	const bad = [
		{ type: 'image', attachment: { attachmentId: 'x', mediaType: 'image/bmp', bytes: 1, width: 1, height: 1 } },
		{ type: 'image', attachment: { attachmentId: '', mediaType: 'image/png', bytes: 1, width: 1, height: 1 } },
		{ type: 'file', attachment: { attachmentId: 'f', bytes: -1, name: 'a' } },
		{ type: 'text', text: 'hi' },
		null,
	];
	assert.deepEqual(normalizeAttachments([image, file, image, ...bad]), [image, file]);
	const many = Array.from({ length: 14 }, (_, i) => ({ type: 'file', attachment: { attachmentId: `f${i}`, bytes: 1, name: `${i}.txt` } }));
	assert.equal(normalizeAttachments(many).length, 10);
	assert.equal(describeAttachments([image, file]), '附：1 张图片，1 个文件（spec.pdf）');
	assert.equal(messageContent('看图', []), '看图');
	assert.deepEqual(messageContent('看图', [image]), [{ type: 'text', text: '看图' }, image]);
});

test('@ mentions resolve against the roster, longest name first, active agents only', () => {
	const members = {
		h1: { id: 'h1', name: 'Human', kind: 'human' },
		a1: { id: 'a1', name: '玄策', kind: 'agent', status: 'idle' },
		a2: { id: 'a2', name: '玄策2', kind: 'agent', status: 'idle' },
		a3: { id: 'a3', name: '白砚', kind: 'agent', status: 'retired' },
		a4: { id: 'a4', name: '青岚', kind: 'agent', status: 'running' },
	};
	assert.deepEqual(findMentions('@玄策2 和 @玄策看下这张图，@青岚 也看，@玄策 再说一次', members), ['a2', 'a1', 'a4']);
	assert.deepEqual(findMentions('@白砚 @Human @无名', members), []);
	assert.deepEqual(findMentions('没有点名', members), []);
});

test('an @ inserted by the DSH standard session composer (a dsh-session link) names the member by session id (il2c 11-17 20:53)', () => {
	// 实机原文：「@[tony老师](dsh-session:…) 你看看你的任务」——账本没有 mentions，tony 老师没被直接叫醒。
	const live = '@[tony老师](dsh-session:IjFlMmJjOGU5LTAzNjMtNDQ3Yy1iZmEyLWJjYzVlOTYzMmI4ZCI) 你看看你的任务';
	const members = {
		tony: { id: 'tony', name: 'tony老师', kind: 'agent', status: 'idle', sessionId: '1e2bc8e9-0363-447c-bfa2-bcc5e9632b8d' },
		renamed: { id: 'renamed', name: '玄策', kind: 'agent', status: 'idle', sessionId: 'sess-x' },
		lead: { id: 'lead', name: '墨渊', kind: 'agent', status: 'idle', sessionId: 'sess-lead' },
	};
	assert.deepEqual(findMentions(live, members), ['tony']);
	assert.equal(plainMentionLinks(live), '@tony老师 你看看你的任务');
	// 会话 id 对不上（旧会话）时按链接里的名字；与普通 @ 混用按出现顺序。
	const stale = '@墨渊 先看，再叫 @[玄策](dsh-session:' + Buffer.from(JSON.stringify('old-session')).toString('base64url') + ')';
	assert.deepEqual(findMentions(stale, members), ['lead', 'renamed']);
	assert.equal(findMentions('@[陌生人](dsh-session:bm90LWpzb24) hi', members).length, 0);
});

test('mentions share escape and Markdown boundaries for names and session links', () => {
	const members = [
		{ id: 'hit', name: '玄策', kind: 'agent', sessionId: 'target' },
		{ id: 'label', name: '显示名', kind: 'agent' },
		{ id: 'before', name: '青岚', kind: 'agent' },
		{ id: 'after', name: '墨渊', kind: 'agent' },
	];
	const ref = Buffer.from(JSON.stringify('target')).toString('base64url');
	for (const mention of ['@玄策', `@[显示名](dsh-session:${ref})`]) {
		const cases = [
			[`请${mention}看一下 ${mention}`, ['hit']],
			...Array.from({ length: 5 }, (_, n) => ['\\'.repeat(n) + mention, n % 2 ? [] : ['hit']]),
			[`@青岚 \`\`x \`${mention}\`\` @墨渊`, ['before', 'after']],
			[`\`未闭合 ${mention}`, ['hit']],
			[`~~~\n${mention}\n~~~\n@墨渊`, ['after']],
			[`> \`打开\n> ${mention}\n> 关闭\` @墨渊`, ['after']],
			[`> \`打开\n${mention} 关闭\` @墨渊`, ['after']],
			[`> \`打开\n\n${mention} 关闭\` @墨渊`, ['hit', 'after']],
			[`@青岚\r\n  \`\`\`\`js\r\n\`\`\`\r\n${mention}\r\n   \`\`\`\`\`\r\n@墨渊`, ['before', 'after']],
			[`~~~\n${mention}\n\n\`\`\`\n${mention}`, []],
			[`@青岚 \`${mention}\n  ## ${mention}\` @墨渊`, ['before', 'hit', 'after']],
			[`# @青岚 \`${mention}\n${mention}\` @墨渊`, ['before', 'hit', 'after']],
			[`@青岚 \`open\n# \`${mention}\n## close\` ${mention} @墨渊`, ['before', 'hit', 'after']],
		];
		for (const [marker, indent] of [['- ', '\t'], [' 1. ', '\t'], ['  12. ', '  \t  ']]) {
			cases.push([`@青岚\n${marker}步骤\n${indent}\`\`\`\n${indent}${mention}\n${indent}\`\`\`\n${indent}\`\`\`\n${indent}${mention}\n${indent}\`\`\`\n@墨渊`, ['before', 'after']]);
		}
		for (const shape of ['AA', 'AB', 'BA', 'ABA', 'BB']) {
			const open = [...shape].map((kind) => kind === 'A' ? '> ' : '- ').join('');
			const stay = [...shape].map((kind) => kind === 'A' ? '> ' : '  ').join('');
			cases.push([`@青岚\n ${open}\`\`\`js\n ${stay}${mention}\n ${stay}\`\`\`\n\n@墨渊`, ['before', 'after']]);
			cases.push([`${open}\`\`\`\n${stay}${mention}\n@墨渊`, ['after']]);
		}
		for (const [body, expected] of cases) assert.deepEqual(findMentions(body, members), expected, body);
		assert.deepEqual(findMentions(`  @ 青岚、${mention} ，@墨渊 正文 @显示名`, members, { leadingOnly: true }), ['before', 'hit', 'after']);
		assert.deepEqual(findMentions(`@青岚 \`${mention}\` @墨渊`, members, { leadingOnly: true }), ['before']);
	}
});

test('addresses are ignored without losing adjacent mentions in international prose', () => {
	const members = [{ id: 'agent', name: '玄策', kind: 'agent' }];
	for (const local of ['dev.tag+ops', '用户', 'équipe', '"local @ part"', '"escaped\\\" local"']) {
		const address = `${local}@玄策.公司`;
		assert.deepEqual(findMentions(`<${address}>`, members), [], address);
		assert.deepEqual(findMentions(`${address}，请@玄策看`, members), ['agent'], address);
	}
});

test('stream.post shows a DSH session @ as "@name" and records the mention', async () => {
	const root = await mkdtemp(join(tmpdir(), 'ai-team-link-'));
	const ledger = openLedger({ dir: join(root, 'ledger'), projectId: 'prj_link', fsync: false });
	try {
		const service = new TeamService({ ledger });
		await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'h1', name: 'Human', kind: 'human' } });
		await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'tony', name: 'tony老师', kind: 'agent' } });
		await service.dispatch({ type: 'project.create', actor: human, payload: { name: 'L', ownerId: 'h1', workspacePath: root } });
		const ref = Buffer.from(JSON.stringify('no-such-session')).toString('base64url');
		const { entry } = await service.dispatch({ type: 'stream.post', actor: human, projectId: 'prj_link', payload: { body: `@[tony老师](dsh-session:${ref}) 你看看你的任务` } });
		assert.deepEqual([entry.body, entry.mentions], ['@tony老师 你看看你的任务', ['tony']]);
	} finally {
		ledger.close?.();
		await rm(root, { recursive: true, force: true });
	}
});

test('stream.post stores attachments and mentions, accepts an image-only message, and the ledger replays them', async () => {
	const root = await mkdtemp(join(tmpdir(), 'ai-team-rich-'));
	const dir = join(root, 'ledger');
	let ledger = openLedger({ dir, projectId: 'prj_rich', fsync: false });
	try {
		const service = new TeamService({ ledger });
		await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'h1', name: 'Human', kind: 'human' } });
		await service.dispatch({ type: 'member.add', actor: human, payload: { id: 'a1', name: '玄策', kind: 'agent' } });
		await service.dispatch({ type: 'project.create', actor: human, payload: { name: 'R', ownerId: 'h1', workspacePath: root } });
		await service.dispatch({ type: 'stream.post', actor: human, projectId: 'prj_rich', payload: { body: '@玄策 看下这张图', attachments: [image, { type: 'image', attachment: { attachmentId: 'evil' } }] } });
		await service.dispatch({ type: 'stream.post', actor: human, projectId: 'prj_rich', payload: { body: '  ', attachments: [file] } });
		await assert.rejects(service.dispatch({ type: 'stream.post', actor: human, projectId: 'prj_rich', payload: { body: '' } }), /body is required/);
		const tail = service.bootstrap('prj_rich').stream.slice(-2);
		assert.deepEqual(tail.map((entry) => [entry.body, entry.attachments, entry.mentions]), [
			['@玄策 看下这张图', [image], ['a1']],
			['附：1 个文件（spec.pdf）', [file], undefined],
		]);
		ledger.close?.();
		ledger = openLedger({ dir, projectId: 'prj_rich', fsync: false });
		const replayed = new TeamService({ ledger });
		await replayed.ready?.();
		const again = (replayed.state.stream ?? []).slice(-2);
		assert.deepEqual(again.map((entry) => [entry.attachments, entry.mentions]), [[[image], ['a1']], [[file], undefined]]);
	} finally {
		ledger.close?.();
		await rm(root, { recursive: true, force: true });
	}
});

test('Human @ wakes the owner and the named member, both with the images and files (#65)', () => {
	const state = {
		members: {
			h1: { id: 'h1', name: 'Human', kind: 'human', status: 'idle' },
			lead: { id: 'lead', name: '墨渊', kind: 'agent', status: 'idle', sessionId: 's0' },
			a1: { id: 'a1', name: '玄策', kind: 'agent', status: 'idle', sessionId: 's1' },
			a2: { id: 'a2', name: '白砚', kind: 'agent', status: 'retired', sessionId: 's2' },
		},
		tasks: {}, inbox: {},
		projects: { p1: { id: 'p1', ownerMemberId: 'lead' } },
	};
	const event = { type: 'stream/posted', seq: 12, payload: { kind: 'human_message', authorId: 'h1', body: '@玄策 @墨渊 @白砚 看下这张图', attachments: [image], mentions: ['a1', 'lead', 'a2'] } };
	const plans = planWakes(state, { event }, {});
	assert.deepEqual(plans.map((plan) => [plan.memberId, plan.reason]), [['lead', 'human_message'], ['a1', 'human_mention']]);
	assert.deepEqual(plans.map((plan) => plan.attachments), [[image], [image]]);
	assert.match(plans[0].prompt, /点名了 玄策、墨渊（你本人）/);
	assert.match(plans[0].prompt, /1 张图片/);
	assert.match(plans[1].prompt, /点名你：“@玄策 @墨渊 @白砚 看下这张图”/);
	assert.match(plans[1].prompt, /墨渊）也收到了/);
	const plain = planWakes(state, { event: { type: 'stream/posted', seq: 13, payload: { kind: 'human_message', authorId: 'h1', body: '继续' } } }, {});
	assert.deepEqual(plain.map((plan) => [plan.memberId, plan.attachments]), [['lead', undefined]]);
});

function fakeStore() {
	const saved = [];
	return {
		saved,
		imageLimits: { maxImageBytes: 8 },
		async saveImages(inputs) { saved.push(...inputs); return inputs.map((input, i) => ({ attachmentId: `img-${i}`, mediaType: input.mediaType, bytes: input.data.byteLength, width: 2, height: 2, ...(input.name ? { name: input.name } : {}) })); },
		async saveFile(input) { saved.push(input); return { attachmentId: 'file-1', bytes: input.data.byteLength, name: input.name }; },
		async readImage(ref) { return { ref, data: new Uint8Array([1, 2, 3]) }; },
		async *readFileStream() { yield new Uint8Array([7]); yield new Uint8Array([8]); },
	};
}
const body = (bytes) => (async function* () { yield Buffer.from(bytes); })();
const at = (query) => new URL(`http://x/ai-team/api/attachments?${query}`);

test('uploads go into the DSH attachment store and come back as message blocks; reads follow the ledger only', async () => {
	const store = fakeStore();
	const up = await uploadAttachment({ store, req: body([1, 2, 3]), url: at('kind=image&type=image/png&name=' + encodeURIComponent('C:\\tmp\\截图.png')) });
	assert.deepEqual(up, { status: 200, body: { ok: true, block: { type: 'image', attachment: { attachmentId: 'img-0', mediaType: 'image/png', bytes: 3, width: 2, height: 2, name: '截图.png' } } } });
	const doc = await uploadAttachment({ store, req: body([9, 9]), url: at('kind=file&name=spec.pdf') });
	assert.deepEqual(doc.body.block, { type: 'file', attachment: { attachmentId: 'file-1', bytes: 2, name: 'spec.pdf' } });
	assert.equal((await uploadAttachment({ store, req: body([1]), url: at('kind=image&type=image/bmp') })).status, 415);
	assert.equal((await uploadAttachment({ store, req: body(new Array(9).fill(0)), url: at('kind=image&type=image/png') })).status, 413);
	assert.equal((await uploadAttachment({ store: undefined, req: body([1]), url: at('kind=file') })).status, 503);
	assert.equal(displayName('../../etc/passwd\u0007'), 'passwd');

	const state = { stream: [{ seq: 5, attachments: [up.body.block, doc.body.block] }] };
	assert.deepEqual(attachmentAt(state, 5, 1), doc.body.block);
	assert.equal(attachmentAt(state, 5, 2), null);
	const shown = await readAttachment({ store, state, url: new URL('http://x/c?seq=5&index=0') });
	assert.deepEqual([shown.status, shown.contentType, [...shown.bytes]], [200, 'image/png', [1, 2, 3]]);
	const download = await readAttachment({ store, state, url: new URL('http://x/c?seq=5&index=1') });
	const chunks = [];
	for await (const chunk of download.bytes) chunks.push(...chunk);
	assert.deepEqual([download.contentType, download.name, chunks], ['application/octet-stream', 'spec.pdf', [7, 8]]);
	assert.equal((await readAttachment({ store, state, url: new URL('http://x/c?seq=6&index=0') })).status, 404);
});

test('index.js wires uploads, reads, wake content and activation through the one rich-message implementation', () => {
	const index = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
	assert.match(index, /url\.pathname === '\/ai-team\/api\/attachments'\) \{\s*try \{\s*const result = await uploadAttachment\(\{ store: serviceOf\(ctx, 'attachments'\), req, url \}\)/);
	assert.match(index, /url\.pathname === '\/ai-team\/api\/attachments\/content'/);
	assert.match(index, /const wakeContent = async \(plan, member, options = \{\}\) => messageContent\(await wakePrompt\(plan, member, options\), plan\.attachments\);/);
	assert.match(index, /prompt: await wakeContent\(plan, member, \{ includeThread:/);
	assert.match(index, /\.\.\.\(Array\.isArray\(plan\.attachments\) \? \{ attachments: plan\.attachments \} : \{\}\)/);
	assert.match(index, /prompt: messageContent\(`\$\{memberIdentity\(\w+\)\}[\s\S]*?`, body\.payload\?\.attachments\),/);
});

test('ordered list continuation and exit keep code spans in their own Markdown block', () => {
	const members = [
		{ kind:'agent', id:'a', name:'甲' },
		{ kind:'agent', id:'b', name:'乙', sessionId:'b' },
		{ kind:'agent', id:'c', name:'丙' },
	];
	for (const mention of ['@乙', '@[甲](dsh-session:ImIi)']) {
		for (const [open,stay] of [['> ','> '],['- ','  ']]) {
			for (const marker of ['2.', '23)']) {
				const prefix='@甲\n'+open+'`'+mention+'\n';
				const rest=marker+' 继续`\n@丙';
				assert.deepEqual(findMentions(prefix+stay+rest,members),['a','c']);
				assert.deepEqual(findMentions(prefix+rest,members),['a','b','c']);
				assert.deepEqual(findMentions(prefix+stay+'1. 新列表`\n@丙',members),['a','b','c']);
			}
		}
	}
});

test('a quote inside code does not start an address that consumes the next real mention', () => {
	const members = ['甲','乙','安','丙'].map(name=>({name,id:name,kind:'agent'}));
	assert.deepEqual(findMentions('@甲 `例 "@乙`"@安.example @丙 `尾`',members),['甲','安','丙']);
	assert.deepEqual(findMentions('@甲 "例 @乙"@安.example @丙',members),['甲','丙']);
});

test('a heading underline or a thematic break cannot close an inline span across blocks', () => {
	const members = ['甲','乙','丙'].map(name=>({name,id:name,kind:'agent',sessionId:name==='乙'?'b':null}));
	for (const mention of ['@乙','@[甲](dsh-session:ImIi)']) {
		for (const divider of ['---','==','***','_ _ _','  - - -']) {
			assert.deepEqual(findMentions('@甲 `'+mention+'\n'+divider+'\n继续` @丙',members),['甲','乙','丙']);
		}
		assert.deepEqual(findMentions('@甲 `'+mention+'\n**\n继续` @丙',members),['甲','丙']);
	}
});

test('blank lines continue a fenced list item but do not extend a missing quote prefix', () => {
	const members = ['甲','乙','丙'].map(name=>({name,id:name,kind:'agent',sessionId:name==='乙'?'b':null}));
	for (const mention of ['@乙','@[甲](dsh-session:ImIi)']) {
		assert.deepEqual(findMentions('@甲\n- ```\n  已有内容\n\n  '+mention+'\n  ```\n@丙',members),['甲','丙']);
		assert.deepEqual(findMentions('@甲\n> - ```\n>\n>   '+mention+'\n>   ```\n@丙',members),['甲','丙']);
		assert.deepEqual(findMentions('@甲\n> ```\n\n> '+mention+'\n@丙',members),['甲','乙','丙']);
	}
});

test('quoted local parts stay private for valid address literals, never for broken brackets or links', () => {
	const members = [{name:'松',id:1,kind:'agent'}, {name:'柳青',id:2,kind:'agent',sessionId:'b'}];
	for (const host of ['10.0.0.1','192.0.2.1','IPv6:2001:db8::1','ipv6:::1']) {
		assert.deepEqual(findMentions('"@松"@['+host+'] @柳青',members),[2]);
		assert.deepEqual(findMentions('"@松"@['+host+'] @柳青 @松',members),[2,1]);
	}
	for (const host of ['256.0.0.1','192。0。2。1','::1','IPv6:10.0.0.1','IPv6:bad::ip','旧名']) {
		assert.deepEqual(findMentions('"@松"@['+host+'] @柳青',members),[1,2]);
	}
	assert.deepEqual(findMentions('"@松"@[旧名](dsh-session:ImIi)',members),[1,2]);
});

test('alternate domain separators do not consume the next Chinese sentence', () => {
	const members = ['ann','安'].map(name=>({name,id:name,kind:'agent'}));
	for (const dot of ['。','．','｡']) {
		assert.deepEqual(findMentions('δοκιμή@ann'+dot+'example，再请@安',members),['安']);
		assert.deepEqual(findMentions('请确认“用户+夜班@安'+dot+'公司”，再找@ann',members),['ann']);
		assert.deepEqual(findMentions('请@ann'+dot+'再请@安'+dot+'回复',members),['ann','安']);
		assert.deepEqual(findMentions('已收到!@安'+dot+'请确认',members),['安']);
		assert.deepEqual(findMentions('用户!@安'+dot+'公司',members),[]);
		assert.deepEqual(findMentions('联系 用户@安'+dot+'网络，再请@ann',members),['ann']);
	}
});

test('Chinese prose following a full stop preserves the first and next mentions', () => {
	const members=['小雨','山河','甲','玄策','青岚'].map(name=>({name,id:name,kind:'agent'}));
	assert.deepEqual(findMentions('请@小雨。再来@山河',members),['小雨','山河']);
	assert.deepEqual(findMentions('甲方@甲。收到。继续',members),['甲']);
	assert.deepEqual(findMentions('请@玄策。然后@青岚。',members),['玄策','青岚']);
	assert.deepEqual(findMentions('用户+标签@玄策。公司。然后@青岚。',members),['青岚']);
});

test('a quote cannot span inline code and turn a bare mention into an email', () => {
	const members=['晴','岚','岚舟','Mira'].map(name=>({name,id:name,kind:'agent'}));
	assert.deepEqual(findMentions('@晴 `邮件 "@岚` "@Mira.example @岚舟',members),['晴','Mira','岚舟']);
	assert.deepEqual(findMentions('@晴 "邮件 @岚"@Mira.example @岚舟',members),['晴','岚舟']);
	members[0].sessionId='s';
	for (const form of ['@晴','@[旧显示名](dsh-session:InMi)']) {
		assert.deepEqual(findMentions('示例 ``"开始`'+form+'`结束``"@Mira.example，请@岚舟',members),['Mira','岚舟']);
		assert.deepEqual(findMentions('请@岚舟 `"旧'+form+'`，再看`新`"@Mira.example @岚舟',members),['岚舟','Mira']);
	}
});

test('an apparent mailbox crossing a code boundary cannot expose a name inside code', () => {
	const members = ['甲', '乙', '丙', 'mail'].map(name => ({ name, id: name, kind: 'agent' }));
	members[1].sessionId = 'b';
	for (const mention of ['@乙', '@[旧名](dsh-session:ImIi)']) {
		assert.deepEqual(findMentions('@甲 "`"@mail.example ' + mention + '` @丙', members), ['甲', '丙']);
		assert.deepEqual(findMentions('@甲 "联系`人"@example.org ' + mention + ' `后记` @丙', members), ['甲', '丙']);
		assert.deepEqual(findMentions('@甲 "联系`人"@example.org` ' + mention + ' @丙', members), ['甲', '乙', '丙']);
		assert.deepEqual(findMentions('@甲 "完整`正文` ' + mention + '"@mail.example @丙', members), ['甲', '丙']);
	}
});

test('only a valid opening fence interrupts lazy paragraph continuation', () => {
	const members = ['甲', '乙', '丙'].map(name => ({ name, id: name, kind: 'agent' }));
	members[1].sessionId = 'b';
	for (const mention of ['@乙', '@[旧名](dsh-session:ImIi)']) {
		const prefix = '@甲\n> `字\n';
		assert.deepEqual(findMentions(prefix + '```例 ' + mention + '` @丙', members), ['甲', '丙']);
		assert.deepEqual(findMentions(prefix + '```例` ' + mention + ' @丙', members), ['甲', '乙', '丙']);
		assert.deepEqual(findMentions(prefix + '    续 ' + mention + '` @丙', members), ['甲', '丙']);
		assert.deepEqual(findMentions('@甲\n    ```\n' + mention + '\n    ```\n@丙', members), ['甲', '丙']);
		assert.deepEqual(findMentions(prefix + '```例\n' + mention + '\n```\n@丙', members), ['甲', '丙']);
		assert.deepEqual(findMentions(prefix + '~~~例`\n' + mention + '\n~~~\n@丙', members), ['甲', '丙']);
	}
});
