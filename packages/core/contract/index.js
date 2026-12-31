/**
 * 宿主验收。给一个新的 agent 软件写适配，只要它的 session 通过这里的每一条，核心就能在它上面跑。
 * 每一条都是真的开一次会话，用假的模型服务按剧本回答，看宿主实际发了什么、做了什么。
 *
 *   import { contract } from '@suifei/ai-team-core/contract';
 *   contract(test, async ({ url, models }) => ({ session, library, model: (id) => ({ provider: '…', model: id }), close }));
 *
 * url 是模型服务的地址，models 是会用到的模型名；session 和 library 就是交给 Project 的那两样。
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { modelServer } from './server.js';

export { modelServer };

const SYSTEM = 'You are a tester in a contract check. Follow the brief.', params = (properties = {}) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const note = (run, more = {}) => ({ name: 'note', description: 'Write something down.', parameters: params({ text: { type: 'string', description: 'What to write down' } }), run, ...more });
const finish = (more = {}) => ({ name: 'finish', description: 'Hand in.', parameters: params({ text: { type: 'string', description: 'What was done' } }), final: true, run: () => ({ text: 'Handed in.', end: 'done' }), ...more });
const call = (name, args = {}) => ({ calls: [{ name, args }] });
/** 一次请求里的文字。有的宿主把一条消息拆成几段，拼起来看。 */
const textOf = ({ content }) => typeof content === 'string' ? content : (content ?? []).map((part) => part.text ?? '').join('');
const said = (request, role) => request.messages.filter((row) => row.role === role).map(textOf);
const results = (request) => said(request, 'tool');
const offered = (request) => (request.tools ?? []).map((tool) => tool.function.name);
const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
/** 模型迟迟不回答。叫停以后不用等它。 */
const slow = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref(); });
/** 剧本里的模型照着宿主给的工具说明填参数：各家的参数名不一样（file_path、filePath、path……）。 */
const FIELD = { path: /path/i, content: /^(?:content|contents|text)$/i, command: /^(?:command|cmd|script)$/i, description: /^description$/i };
function using(request, name, values) {
	const tool = (request.tools ?? []).find((row) => row.function.name === name)?.function, keys = Object.keys(tool?.parameters?.properties ?? {});
	return { name, args: Object.fromEntries(Object.entries(values).map(([what, value]) => [keys.find((key) => FIELD[what].test(key)), value]).filter(([key]) => key)) };
}
/** 开场消息里写的 NAME=值。 */
const given = (request, name) => new RegExp(`${name}=(\\S+)`).exec(request.messages.map(textOf).join('\n'))?.[1];

/** play：模型怎么回答。check({ open, asked, dir, host })：开会话，看结果。asked 是模型收到的每一次请求。 */
export const CHECKS = [
	{ id: 'prompt', name: '系统提示词就是给的那一份，开场消息一个字不改', play: () => ({ text: 'ok' }), check: async ({ open, asked }) => {
		const brief = 'Look at @[a](x-session:1), /help, $HOME, {{name}} and `code`.\n\n第二段：“引号”、emoji 👍、反斜杠 \\n。', result = await open({ brief });
		assert.equal(result.ended, 'done'); assert.equal(result.text, 'ok'); assert.deepEqual(said(asked[0], 'system').concat(said(asked[0], 'developer')).map((text) => text.trim()), [SYSTEM], '系统提示词里不能有别的：别的指令会和团队的分工冲突');
		assert.ok(said(asked[0], 'user').some((text) => text.includes(brief)), `开场消息被改过：${said(asked[0], 'user').join('\n---\n').slice(0, 600)}`); assert.equal(asked.length, 1, '一问一答就够，宿主不能背地里再调模型');
	} },
	{ id: 'tools', name: '模型拿到的工具正好是这个角色该有的：说明和参数原样，别的一个都没有', play: () => ({ text: 'ok' }), check: async ({ open, asked, shell }) => {
		const tool = note(() => 'x', { parameters: params({ text: { type: 'string', description: '写什么' }, more: { type: 'array', description: 'Rows', items: params({ at: { type: 'integer', description: 'Line' } }) } }) }); await open({ baseTools: [shell, 'read', 'write', 'edit', 'glob', 'grep'], tools: [tool] });
		assert.deepEqual(offered(asked[0]).sort(), [shell, 'edit', 'glob', 'grep', 'note', 'read', 'write'].sort()); const got = asked[0].tools.find((row) => row.function.name === 'note').function; assert.equal(got.description, tool.description); assert.deepEqual(got.parameters.properties, tool.parameters.properties); assert.deepEqual(got.parameters.required, tool.parameters.required);
	} },
	{ id: 'call', name: '工具收到的参数、模型收到的结果，都一个字不差，两万字也不截断；几个工具一起调，结果各归各的', play: (_, n) => n === 1 ? { text: 'first', calls: [{ name: 'note', args: { text: '第一条：“a\\b”\n换行 👍' } }, { name: 'note', args: { text: 'two' } }] } : { text: 'end' }, check: async ({ open, asked }) => {
		const got = [], long = '每行都要在。\n'.repeat(2800), result = await open({ tools: [note(({ text }) => { got.push(text); return text === 'two' ? 'second answer' : long; })] });
		assert.deepEqual([...got].sort(), ['two', '第一条：“a\\b”\n换行 👍'].sort()); assert.equal(result.text, 'end', '带回最后一句话'); const rows = asked[1].messages.filter((row) => row.role === 'tool'); assert.equal(rows.length, 2);
		const calls = asked[1].messages.find((row) => row.tool_calls).tool_calls, answer = (at) => textOf(rows.find((row) => row.tool_call_id === calls[at].id)).trim(); assert.equal(answer(0), long.trim()); assert.equal(answer(1), 'second answer');
	} },
	{ id: 'files', name: '自带的工具在任务自己的目录里干活：写文件、读文件、跑命令', play: (request, n) => {
		const path = `${given(request, 'DIR')}/a.txt`, step = [null, ['write', { path, content: '你好\n第二行\n' }], ['read', { path }], [given(request, 'TOOL'), { command: 'node -p "process.cwd()"', description: 'Print the directory' }]][n];
		return step ? { calls: [using(request, ...step)] } : { text: 'end' };
	}, check: async ({ open, asked, dir, shell }) => {
		const result = await open({ brief: `DIR=${dir}\nTOOL=${shell}`, baseTools: [shell, 'read', 'write'] }); assert.equal(result.ended, 'done', result.error); assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), '你好\n第二行\n'); assert.match(results(asked[2])[1], /你好[\s\S]*第二行/); assert.ok(results(asked[3])[2].includes(dir), `命令跑在别的目录：${results(asked[3])[2]}`);
	} },
	{ id: 'guard', name: '自带的工具每次都先问 guard：不许的不执行，理由告诉模型，会话接着走', play: (request, n) => n === 1 ? { calls: [using(request, 'write', { path: `${given(request, 'DIR')}/no.txt`, content: 'x' })] } : { text: 'end' }, check: async ({ open, asked, dir }) => {
		const seen = [], result = await open({ brief: `DIR=${dir}`, baseTools: ['read', 'write'], guard: (name, args) => { seen.push([name, resolve(args.file_path ?? args.path)]); return name === 'write' ? '这个文件不归你改' : undefined; } });
		assert.equal(result.ended, 'done'); assert.deepEqual(seen, [['write', join(dir, 'no.txt')]]); assert.equal(existsSync(join(dir, 'no.txt')), false); assert.match(results(asked[1])[0], /这个文件不归你改/);
	} },
	{ id: 'strange', name: '模型乱来也接得住：没给过的工具不执行，参数不是正确的 JSON 不执行，都告诉它，会话接着走', play: (request, n) => [null, call(given(request, 'TOOL'), { command: 'echo hi > strange.txt' }), call('note', '{"text": "half'), call('no_such_tool'), { text: 'end' }][n], check: async ({ open, asked, dir, shell }) => {
		let ran = 0; const result = await open({ brief: `TOOL=${shell}`, baseTools: ['read'], tools: [note(() => { ran += 1; return 'x'; })] }); assert.equal(result.ended, 'done', result.error); assert.equal(result.text, 'end'); assert.equal(ran, 0); assert.equal(existsSync(join(dir, 'strange.txt')), false); assert.equal(asked.length, 4); assert.ok(results(asked[3]).every((text) => text.trim() !== ''), '每一次都要告诉模型出了什么错');
	} },
	{ id: 'final', name: '交付的工具说结束就结束：不再问模型，带回它给的结果', play: () => call('finish', { text: '做完了' }), check: async ({ open, asked }) => {
		for (const [end, more] of [['done', {}], ['done', { calls: 2 }]]) { asked.length = 0; const result = await open({ tools: [finish(), note(() => 'x')], ...more }); assert.equal(result.ended, end); await sleep(300); assert.equal(asked.length, 1, '已经结束了，不该再问模型'); }
	} },
	{ id: 'news', name: '会话中途的通知：工具一返回就问 news，模型下一步就看得到，只说一遍；还没看到通知就交付，不算', play: (_, n) => [null, call('note', { text: 'a' }), { calls: [{ name: 'note', args: { text: 'b' } }, { name: 'finish', args: { text: 'x' } }] }, call('finish', { text: 'y' })][n], check: async ({ open, asked }) => {
		const queue = { a: '通知甲：金额存整数分', b: '通知乙：日期用横线' }; let next, handed = 0; const news = () => { const text = next; next = undefined; return text && { text }; };
		const result = await open({ news, tools: [note(({ text }) => { next = queue[text]; return `wrote ${text}`; }), finish({ run: () => { const fresh = news(); if (fresh) return `not yet. ${fresh.text}`; handed += 1; return { text: 'Handed in.', end: 'done' }; } })] });
		assert.equal(result.ended, 'done', result.error); const all = (request) => request.messages.map(textOf).join('\n'), times = (text, word) => text.split(word).length - 1; assert.equal(times(all(asked[0]), '通知甲'), 0); assert.equal(times(all(asked[1]), '通知甲'), 1, '下一步就要看到'); assert.equal(asked.length, 3, '同一步里先来了通知，那次交付不能算'); assert.equal(times(all(asked[2]), '通知甲'), 1, '只说一遍'); assert.ok(times(all(asked[2]), '通知乙') >= 1); assert.equal(handed, 1);
	} },
	{ id: 'abort', name: '叫停就停：模型正在想、命令正在跑，都马上放下，跑着的命令也停掉', play: (request, n) => {
		const tool = given(request, 'TOOL');
		if (!tool) return { hold: slow(20_000), text: 'late' };
		return n === 1 ? { calls: [using(request, tool, { command: `node -e "setTimeout(() => require('fs').writeFileSync('late.txt', 'x'), 3000)"`, description: 'Wait' })] } : { text: 'end' };
	}, check: async ({ open, asked, dir, shell }) => {
		for (const more of [{}, { brief: `TOOL=${shell}`, baseTools: [shell] }]) { asked.length = 0; const stop = new AbortController(), at = Date.now(), running = open({ signal: stop.signal, ...more }); while (asked.length === 0) await sleep(20); await sleep(700); stop.abort(); const result = await running; assert.equal(result.ended, 'aborted'); assert.ok(Date.now() - at < 12_000, `叫停以后过了 ${Date.now() - at} 毫秒才停`); }
		await sleep(3500); assert.equal(existsSync(join(dir, 'late.txt')), false, '叫停以后命令还在跑'); assert.equal((await open({ signal: AbortSignal.abort() })).ended, 'aborted'); assert.equal(asked.length, 1, '叫停过的不该再问模型');
	} },
	{ id: 'retry', name: '模型服务抖一下：等一等接着来，前面读过的都还在；到了 patience 还不好才算 down', play: (_, n) => [null, call('note', { text: 'a' }), { status: 503, message: 'Service Unavailable' }, { broken: 'The server had an error while processing your request.' }][n] ?? { text: 'end' }, check: async ({ open, asked }) => {
		const result = await open({ patience: 60_000, tools: [note(() => 'remember this')] }); assert.equal(result.ended, 'done', result.error); assert.equal(result.text, 'end'); assert.ok(results(asked.at(-1)).some((text) => text.includes('remember this')));
	} },
	{ id: 'down', name: '模型服务一直不行、密钥不对：不能当成做完了，带回原因', play: ({ model }) => model.endsWith('key') ? { status: 401, code: 'invalid_api_key', message: 'Incorrect API key provided' } : { status: 503, message: 'Service Unavailable' }, models: ['key'], check: async ({ open }) => {
		for (const [at, want] of [[undefined, /503|unavailable/i], ['key', /401|key/i]]) { const result = await open({ patience: 1000 }, at); assert.equal(result.ended, 'down', `${at ?? 503}：${result.ended}`); assert.match(result.error, want); }
	} },
	{ id: 'limit', name: '回复到了模型的上限：结束成 steps，在同一个会话里再要一份交接笔记，这时不许再用工具', play: ({ messages }, n) => n === 1 ? call('note', { text: 'a' }) : n === 2 ? { text: 'half a rep', finish: 'length' } : n === 3 && /HANDOFF/.test(textOf(messages.at(-1))) ? call('note', { text: 'again' }) : { text: '笔记：规则都查清了' }, check: async ({ open, asked }) => {
		let ran = 0; const result = await open({ handoff: 'HANDOFF: write a note.', tools: [note(() => { ran += 1; return 'fact'; })] }); assert.equal(result.ended, 'steps'); assert.equal(result.handoff, '笔记：规则都查清了'); assert.equal(ran, 1, '写笔记的时候不许再用工具'); assert.ok(asked.at(-1).messages.some((row) => textOf(row).includes('fact')), '要在同一个会话里问，它才记得'); assert.notEqual(result.text, result.handoff);
	} },
	{ id: 'overflow', name: '上下文装不下了：不能当成做完，也不能一直转', play: (_, n) => n === 1 ? call('note', { text: 'a' }) : { status: 400, code: 'context_length_exceeded', message: "This model's maximum context length is 100000 tokens. However, your messages resulted in 120000 tokens." }, check: async ({ open }) => { const result = await open({ handoff: 'HANDOFF: write a note.', tools: [note(() => 'fact')] }); assert.ok(['steps', 'error'].includes(result.ended), result.ended); } },
	{ id: 'usage', name: '用量：input 是模型处理的全部，命中缓存的也算在内；cached 是其中命中缓存的；每一步都加上', play: (_, n) => n < 3 ? call('note', { text: 'a' }) : { text: 'end' }, check: async ({ open }) => { const { steps, input, output, cached } = await open({ tools: [note(() => 'x')] }); assert.deepEqual({ steps, input, output, cached }, { steps: 3, input: 3000, output: 150, cached: 1800 }); } },
	{ id: 'rules', name: '项目自己的规则文件（AGENTS.md）带进会话，并说出认哪些文件名：改了规则，核心才知道要通知谁', play: () => ({ text: 'ok' }), check: async ({ open, asked, dir }) => {
		writeFileSync(join(dir, 'AGENTS.md'), '# Rules\n- 每个命令都要支持 --help\n'); const names = []; await open({ loaded: (rows) => names.push(...rows) }); assert.ok(asked[0].messages.some((row) => textOf(row).includes('每个命令都要支持 --help')), '模型没有看到项目规则'); assert.ok(names.includes('AGENTS.md'), '没有用 loaded 说出文件名');
	} },
	{ id: 'record', name: '会话一开就登记编号；结束以后，按编号查得到从头到尾每一步', play: (_, n) => n === 1 ? { think: '先记一笔', text: '我先记下来', calls: [{ name: 'note', args: { text: '金额存整数分' } }] } : { text: '说完了' }, check: async ({ open, asked, host }) => {
		const refs = [], result = await open({ begun: (ref) => refs.push([ref, asked.length]), tools: [note(() => '记好了')], brief: '开场的话' }); assert.equal(refs.length, 1); assert.equal(refs[0][1], 0, '要在问模型之前登记，做到一半断电才查得到'); assert.equal(typeof refs[0][0], 'string'); assert.equal(result.ended, 'done');
		const steps = await host.library.transcript(refs[0][0]), of = (kind) => steps.filter((row) => row.kind === kind).map((row) => row.text).join('\n'); assert.match(of('opening message'), /开场的话/); assert.match(of('called note'), /金额存整数分/); assert.match(of('result'), /记好了/); assert.match(of('said'), /我先记下来[\s\S]*说完了/); assert.ok(steps.every((row) => typeof row.at === 'number')); assert.ok(steps.filter((row) => row.kind === 'opening message' || row.kind === 'thought').every((row) => row.quiet), '开场消息和思考不算新内容，标上 quiet');
	} },
	{ id: 'choice', name: '一道选择题：没有工具，只问一次模型，带回它的答案；不带项目规则，叫停就停，服务用不了算 down', play: ({ model }) => model.endsWith('late') ? { hold: slow(20_000), text: 'stop' } : model.endsWith('gone') ? { status: 503, message: 'Service Unavailable' } : { think: 'They want a break.', text: 'stop' }, models: ['late', 'gone'], check: async ({ open, asked, dir }) => {
		writeFileSync(join(dir, 'AGENTS.md'), '# Rules\n- 每个命令都要支持 --help\n'); const choice = { state: { message: '先歇着' }, questions: { stopping: { type: 'choice', instructions: 'Is the team to stop?', criteria: { stop: 'Yes.', other: 'No.' } } } }, ask = (model, more = {}) => open({ kind: 'decide', issue: null, title: '', brief: '# Content\n先歇着\n\nReply with one of these only: stop, other', choice, patience: 0, ...more }, model);
		const result = await ask(); assert.equal(result.ended, 'done', result.error); assert.equal(result.text, 'stop'); assert.ok(result.input > 0 && result.output > 0, '用量也要带回来'); assert.equal(asked.length, 1); assert.deepEqual(offered(asked[0]), []); assert.ok(said(asked[0], 'user').some((text) => text.includes('先歇着'))); assert.ok(!asked[0].messages.some((row) => textOf(row).includes('--help')), '项目规则和题目无关，带上只会更慢');
		const stop = new AbortController(), at = Date.now(); setTimeout(() => stop.abort(), 500); assert.equal((await ask('late', { signal: stop.signal })).ended, 'aborted'); assert.ok(Date.now() - at < 5_000); assert.equal((await ask('gone')).ended, 'down');
	} },
	{ id: 'apart', name: '几个会话同时跑，各是各的', play: (request) => { const who = given(request, 'WHO'); return results(request).length > 0 ? { text: `end ${who}` } : call('note', { text: who }); }, check: async ({ open }) => {
		const got = await Promise.all(['a', 'b', 'c', 'd'].map(async (who) => { const heard = [], result = await open({ brief: `WHO=${who}`, tools: [note(({ text }) => { heard.push(text); return `kept ${text}`; })] }); return [result.text, heard]; })); assert.deepEqual(got, ['a', 'b', 'c', 'd'].map((who) => [`end ${who}`, [who]]));
	} },
];

/** test 是测试框架的 test(name, run)。except：{ 编号: 原因 }，宿主确实做不到的写在这里，不能悄悄略过。 */
export function contract(test, make, { except = {} } = {}) {
	for (const one of CHECKS) test(`宿主验收 ${one.id}：${one.name}${except[one.id] ? `（做不到：${except[one.id]}）` : ''}`, async (t) => { if (except[one.id]) { t?.skip?.(except[one.id]); return; } await verify(one, make); });
}
/** 单独验一条。通过就正常返回，不通过就抛错。 */
export async function verify({ id, play, check, models = [] }, make) {
	const names = [`contract-${id}`, ...models.map((name) => `contract-${id}-${name}`)], server = await modelServer(Object.fromEntries(names.map((name) => [name, play]))), dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'ai-team-contract-'))), shell = process.platform === 'win32' ? 'pwsh' : 'bash'; let host;
	writeFileSync(join(dir, 'README.md'), 'contract\n');
	try {
		host = await make({ url: server.url, models: names });
		const open = (spec = {}, model) => host.session({ role: 'agent', member: 'A', kind: 'code', issue: 1, title: `contract ${id}`, cwd: dir, model: host.model(model ? `contract-${id}-${model}` : names[0]), baseTools: [], tools: [], guard: () => undefined, system: SYSTEM, brief: 'Begin.', attachments: [], patience: 10_000, news: () => '', begun: () => {}, loaded: () => {}, ...spec });
		await check({ open, asked: server.asked[names[0]], dir, host, shell });
	} finally { await host?.close?.(); await server.close(); rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); }
}
