/** 人类说一句话，程序当场做什么。真人的回答多半只有一两个字，同一个字在不同的时候意思不一样：答的是提案，还是别的问题，还是只是应一声。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { leaf, project } from './kit.js';

const GOAL = [{ id: 'G9', text: '新目标' }], MINUTE = 60_000;
/** 说话之前是什么情况。at 是把时间往前拨。 */
const SCENES = {
	'什么都没有': () => {},
	'提案发出来一分钟了': (p) => { p.ask(); p.later(MINUTE); },
	'提案刚弹出来一秒': (p) => { p.ask(); p.later(1000); },
	'提案之后 PMO 又问了别的': (p) => { p.ask(); p.later(MINUTE); p.hub.reply('按钮用什么颜色？'); p.later(MINUTE); },
	'提案之后 PMO 只是说明了几句': (p) => { p.ask(); p.later(MINUTE); p.hub.reply('方案 A 要两天。'); p.later(MINUTE); },
	'正在开发': (p) => { p.work(); },
	'正在开发，PMO 问了一个问题': (p) => { p.work(); p.hub.notice('question', '导出用逗号还是制表符？'); p.later(MINUTE); },
	'人类叫停了': (p) => { p.work(); p.engine.halt(); p.later(MINUTE); },
	'人类叫停了，还有一份提案': (p) => { p.work(); p.ask(); p.engine.halt(); p.later(MINUTE); },
	'目标正在修订': (p) => { p.work(); const id = p.ask(); p.hub.confirm(id); p.hub.pause({ confirm: id }); p.later(MINUTE); },
};
/** 说了什么 → 程序做了什么；最后一项是这句话要不要再交给 PMO。 */
const WANT = {
	'什么都没有': [['好', 'heard', true], ['确认', 'heard', true], ['停', 'paused', false], ['等一下', 'heard', true], ['继续', 'heard', true], ['做个待办工具', 'heard', true]],
	'提案发出来一分钟了': [...['好', '行', '可以', 'ok', 'OK', '嗯', '👍', '继续', 'go ahead', '确认', '同意 开始工作', '就这么办', 'yes please', 'はい', 'sí, adelante', '确认 #1', '确认提案 1'].map((text) => [text, 'confirmed', false]),
		...['好的，做好了叫我', '确认，选 A', '确认 #2', '不行', 'no', '好吗？', '等一下', '再改改', 'B 要多久？', '可以，但是不要改数据库'].map((text) => [text, 'heard', true]), ['停', 'paused', false], ['停，先别做导出', 'paused', true]],
	'提案刚弹出来一秒': [['好', 'heard', true], ['继续', 'heard', true], ['确认', 'confirmed', false], ['确认 #1', 'confirmed', false]],
	'提案之后 PMO 又问了别的': [['好', 'heard', true], ['ok', 'heard', true], ['同意这个提案', 'confirmed', false], ['确认', 'confirmed', false]],
	'提案之后 PMO 只是说明了几句': [['好', 'confirmed', false], ['那就 A', 'heard', true]],
	'正在开发': [['停', 'paused', false], ['stop', 'paused', false], ['等一下', 'paused', false], ['不对，停', 'paused', true], ['先停一下，我看看', 'paused', true], ['不要停', 'heard', true], ['停车场的功能什么时候做？', 'heard', true], ['继续', 'heard', true], ['wait, why did you change that?', 'heard', true]],
	'正在开发，PMO 问了一个问题': [['等一下', 'heard', true], ['停', 'paused', false], ['好', 'heard', true]],
	'人类叫停了': [['继续', 'resumed', false], ['go on', 'resumed', false], ['接着做吧', 'resumed', false], ['继续，先做导出', 'resumed', true], ['重启好了，继续', 'resumed', true], ['好', 'heard', true], ['做完登录再继续', 'heard', true], ['停', 'paused', false]],
	'人类叫停了，还有一份提案': [['确认', 'confirmed', false], ['确认，继续', 'confirmed', false], ['继续', 'heard', false]],
	'目标正在修订': [['继续', 'heard', true], ['停', 'paused', false]],
};

test('一句话在什么时候说，程序当场做什么，要不要再交给 PMO', async (t) => {
	let now = Date.now(); const p = await project({ goals: [], autostart: false, clock: { now: () => now } }), { hub, engine } = p, wrong = []; t.after(p.close);
	Object.assign(p, { later: (ms) => { now += ms; }, ask: () => hub.propose('示例方案', GOAL), work: () => { const ok = hub.propose('示例', [{ id: 'G1', text: '示例目标' }]); hub.confirm(ok); hub.saveWbs({ goals: [{ id: 'G1' }], leaves: [leaf('a')], confirm: ok }); } });
	for (const [scene, rows] of Object.entries(WANT)) for (const [text, want, more] of rows) {
		for (const table of ['chat', 'proposals', 'notices', 'issues', 'wbs', 'goals']) hub.all(`delete from ${table}`); for (const key of ['halted', 'revising', 'confirmed']) hub.set(key, null);
		SCENES[scene](p); const asked = hub.pendingProposal()?.id, stopped = hub.paused, said = asked ? text.replace(/(#|提案 )1$/, `$1${asked}`).replace('#2', `#${asked + 1}`) : text, notes = hub.count('select count(*) n from notices');
		const got = engine.say(said), told = hub.unheard().some((row) => row.text === said), row = (value) => wrong.push(`${scene}：“${text}” ${value}`);
		// 停着的时候还有提案，只说“继续”：说的是接着做，不是同意提案
		if (scene === '人类叫停了，还有一份提案' && text === '继续') { if (got !== 'confirmed' && got !== 'resumed') row(`→ ${got}`); if (got === 'resumed' && !hub.pendingProposal()) row('提案不该被当成同意'); continue; }
		if (got !== want) row(`→ ${got}，应该是 ${want}`); if (told !== more) row(told ? '不用再交给 PMO' : '还说了别的，要交给 PMO');
		if ((got === 'confirmed') !== (asked !== undefined && !hub.pendingProposal() && hub.get('confirmed') === asked)) row('提案的状态对不上');
		if (got === 'paused' && hub.paused !== 'human') row('没有停'); if (got === 'resumed' && hub.paused === 'human') row('没有恢复'); if (got === 'heard' && hub.paused !== stopped) row('不该改停和不停');
		if (scene === '人类叫停了，还有一份提案' && text === '确认') { if (hub.paused !== 'human') row('只说了确认，不该恢复'); if (hub.count('select count(*) n from notices') !== notes + 1) row('要告诉他现在还停着'); }
		if (text === '确认，继续' && hub.paused) row('说了继续，要恢复');
	}
	assert.deepEqual(wrong, []);
});

test('确认的话里带着图片或文件：可能是在说附件里的事，交给 PMO 读；停和继续照样当场生效', async (t) => {
	const p = await project({ goals: [], autostart: false }), image = [{ type: 'image', attachment: { attachmentId: `sha256:${'a'.repeat(64)}`, bytes: 1 } }], { hub, engine } = p; t.after(p.close); hub.propose('示例方案', GOAL);
	assert.equal(engine.say('确认', image), 'heard'); assert.ok(hub.pendingProposal()); assert.equal(engine.say('停', image), 'paused'); assert.equal(engine.say('继续', image), 'resumed'); assert.equal(hub.unheard().length, 3, '带着附件的都要让 PMO 看到');
	assert.equal(engine.say('确认', [], '@青岚'), 'confirmed', '宿主附带的说明不影响判断'); assert.match(hub.one('select text from chat order by id desc limit 1').text, /^确认\n@青岚$/);
});
