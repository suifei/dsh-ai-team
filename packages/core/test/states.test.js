/**
 * 状态穷举。任务可能停在的每一种情况 × 能对它做的每一件事，都写明结果：变成什么，或者拒绝。
 * 表是照着设计手写的，不是从程序里抄的。然后用同一张表当模型，随机做几万步，每一步都和程序对一次。
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULTS } from '../lib/config.js';
import { Refused } from '../lib/hub.js';
import { center, GOAL, HEAD, LEAF } from './center.js';

/** 任务可能停在的情况。P 只在计划里，O 待领取，C 做着，R 等审查，Q 正在审，X 被打回，M 等合并，B 做不下去，U 没审出结论，D 完成，V 终止。 */
const REACH = {
	P: () => {}, O: ({ hub }) => { hub.myWork('A'); }, C: ({ hub }) => { hub.myWork('A'); hub.claim('A'); },
	R: (c) => { REACH.C(c); c.hub.submit('A', 1, { mode: 'code', head: HEAD, note: '好了' }); }, Q: (c) => { REACH.R(c); c.hub.dispatch('Q'); },
	X: (c) => { REACH.Q(c); c.hub.verdict('Q', 1, { head: HEAD, pass: false, problems: '不对' }); }, M: (c) => { REACH.Q(c); c.hub.verdict('Q', 1, { head: HEAD, pass: true, agreed: 0 }); },
	B: (c) => { REACH.C(c); c.hub.block('A', 1, '缺接口'); }, U: (c) => { REACH.Q(c); c.hub.verdict('Q', 1, { head: HEAD, conflict: '两条规则对不上' }); },
	D: (c) => { REACH.M(c); c.hub.merged(1, HEAD); }, V: (c) => { REACH.B(c); c.hub.resolve(1, { action: 'void', note: '不做了' }); },
};
/** 现在是哪一种情况。认不出来就是错了。 */
function where(hub, id = 1, leaf = 'T1') {
	const row = hub.issue(id), plan = hub.leaf(leaf);
	if (!plan) return '没有了'; if (!row) return plan.state === 'planned' ? 'P' : `？计划 ${plan.state} 但没有任务`;
	const at = { open: 'O', claimed: 'C', in_review: row.reviewer ? 'Q' : 'R', changes_requested: 'X', merging: 'M', blocked: row.unjudged ? 'U' : 'B', closed: { done: 'D', void: 'V' }[row.result] }[row.status];
	const wrong = [[at === undefined, '状态认不出'], [plan.state !== ({ D: 'done', V: 'void' }[at] ?? 'published'), `计划写着 ${plan.state}`], [(row.owner === null) !== (at === 'O' || (at === 'V' && row.owner === null)), `负责人是 ${row.owner}`], [row.reviewer !== null && row.status !== 'in_review', `不在审查，却有审查人 ${row.reviewer}`], [(row.closed_at !== null) !== (row.status === 'closed'), '关闭时间对不上'], [(row.result !== null) !== (row.status === 'closed'), '结果对不上'], [at === 'M' && row.head === null, '要合并却没有产物']].filter(([bad]) => bad).map(([, text]) => text);
	return wrong.length > 0 ? `？${at} ${wrong.join('，')}` : at;
}
const revise = (hub, change) => { const id = hub.propose('改目标', [GOAL]); hub.confirm(id); hub.pause({ confirm: id }); hub.resume({ changes: hub.all("select id from issues where status<>'closed'").map((row) => ({ issue: row.id, ...change })) }); };
/** 能做的事。 */
const ACTS = {
	'A 领取': ({ hub }) => hub.claim('A', 1), 'A 交付': ({ hub }, id) => hub.submit('A', id, { mode: 'code', head: HEAD, note: '好了' }), 'B 交付': ({ hub }, id) => hub.submit('B', id, { mode: 'code', head: HEAD, note: '好了' }),
	'A 说做不下去': ({ hub }, id) => hub.block('A', id, '缺接口'), 'A 声明例外': ({ hub }, id) => hub.declare('A', id, { what: 'path', target: 'docs', reason: '要写文档' }),
	'给 Q 审': ({ hub }) => hub.dispatch('Q'), 'Q 没审完': ({ hub }, id) => hub.undispatch('Q', id), 'Q 通过': ({ hub }, id) => hub.verdict('Q', id, { head: HEAD, pass: true, agreed: 0 }), 'Q2 通过': ({ hub }, id) => hub.verdict('Q2', id, { head: HEAD, pass: true, agreed: 0 }),
	'Q 审的是旧产物': ({ hub }, id) => hub.verdict('Q', id, { head: 'b'.repeat(40), pass: true, agreed: 0 }), 'Q 打回': ({ hub }, id) => hub.verdict('Q', id, { head: HEAD, pass: false, problems: '不对' }), 'Q 说规则矛盾': ({ hub }, id) => hub.verdict('Q', id, { head: HEAD, conflict: '对不上' }),
	'审查一直出错': ({ hub }, id) => hub.unreviewed(id, '出错'), 'PMO 重开': ({ hub }, id) => hub.resolve(id, { action: 'reopen', note: '再来' }), 'PMO 叫重审': ({ hub }, id) => hub.resolve(id, { action: 'recheck', note: '按新的审' }), 'PMO 终止': ({ hub }, id) => hub.resolve(id, { action: 'void', note: '不做了' }),
	'改目标，照旧': ({ hub }) => revise(hub, { action: 'keep' }), '改目标，改写': ({ hub }) => revise(hub, { action: 'rewrite', note: '按新的', set: { title: '新标题' } }), '改目标，终止': ({ hub }) => revise(hub, { action: 'void', note: '不要了' }),
	'A 失联': (c) => { c.later(DEFAULTS.lease_minutes * 60_000 + 1); c.hub.sweep(); }, 'A 离开团队': ({ hub }) => hub.offline('A'), '断电重启': ({ hub }) => hub.recover(), '人类叫停又恢复': ({ hub }) => { hub.pause({ byHuman: true }); hub.resume({ byHuman: true }); },
	'PMO 改计划': ({ hub }, id, leaf) => hub.saveWbs({ change: { [leaf]: { title: '换个标题' } } }), 'PMO 从计划里删掉': ({ hub }, id, leaf) => hub.saveWbs({ drop: [leaf] }),
};
/** 结果。字母是变成哪一种，= 没变，✗ 拒绝，· 还没有任务编号、做不了。改计划和改目标时 P 会接着发布，所以这里没有工程师在线。 */
const TABLE = `
                   P  O  C  R  Q  X  M  B  U  D  V
A 领取             =  C  =  =  =  =  =  =  =  =  =
A 交付             ·  ✗  R  ✗  ✗  R  ✗  ✗  ✗  ✗  ✗
B 交付             ·  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗
A 说做不下去       ·  ✗  B  ✗  ✗  B  ✗  ✗  ✗  ✗  ✗
A 声明例外         ·  ✗  =  ✗  ✗  =  ✗  ✗  ✗  ✗  ✗
给 Q 审            =  =  =  Q  =  =  =  =  =  =  =
Q 没审完           ·  =  =  =  R  =  =  =  =  =  =
Q 通过             ·  ✗  ✗  ✗  M  ✗  ✗  ✗  ✗  ✗  ✗
Q2 通过            ·  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗
Q 审的是旧产物     ·  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗
Q 打回             ·  ✗  ✗  ✗  X  ✗  ✗  ✗  ✗  ✗  ✗
Q 说规则矛盾       ·  ✗  ✗  ✗  U  ✗  ✗  ✗  ✗  ✗  ✗
审查一直出错       ·  =  =  U  U  =  =  =  =  =  =
PMO 重开           ·  ✗  ✗  ✗  ✗  ✗  ✗  O  O  ✗  ✗
PMO 叫重审         ·  ✗  ✗  ✗  ✗  ✗  ✗  ✗  R  ✗  ✗
PMO 终止           ·  ✗  ✗  ✗  ✗  ✗  ✗  V  V  ✗  ✗
改目标，照旧       =  =  =  =  R  =  =  =  =  =  =
改目标，改写       =  =  =  O  O  =  O  O  O  =  =
改目标，终止       =  V  V  V  V  V  V  V  V  =  =
A 失联             =  =  O  =  =  O  =  =  =  =  =
A 离开团队         =  =  =  =  =  =  =  =  =  =  =
断电重启           =  =  =  =  R  =  =  =  =  =  =
人类叫停又恢复     =  =  =  =  R  =  =  =  =  =  =
PMO 改计划         =  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗
PMO 从计划里删掉   没有了  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗  ✗`.split('\n').slice(1);
const STATES = TABLE[0].trim().split(/\s+/), WANT = new Map(TABLE.slice(1).map((line) => { const [, name, rest] = /^(.*?)\s{2,}(.*)$/.exec(line); return [name, rest.trim().split(/\s+/)]; }));
const attempt = (work) => { try { work(); return null; } catch (error) { if (error instanceof Refused) return error.message; throw error; } };

test('每一种情况 × 每一件事：该变成什么就变成什么，该拒绝的拒绝，并且说得出原因；拒绝了就什么都没动', () => {
	assert.deepEqual([...WANT.keys()], Object.keys(ACTS), '表和要做的事一一对应'); const wrong = []; let n = 0;
	for (const [act, row] of WANT) for (const [at, state] of STATES.entries()) {
		if (row[at] === '·') continue; n += 1;
		const c = center(); REACH[state](c); if (state === 'P') c.hub.offline('A'); assert.equal(where(c.hub), state);
		const before = JSON.stringify([c.hub.all('select * from issues'), c.hub.all('select * from wbs'), c.hub.all('select * from comments'), c.hub.all('select * from events')]);
		if (act !== 'A 领取' && act !== 'A 失联') c.hub.offline('A');                         // 免得计划里的任务顺手被发布
		const no = attempt(() => ACTS[act](c, 1, 'T1')), now = where(c.hub), want = row[at] === '=' || row[at] === '✗' ? state : row[at];
		if ((no !== null) !== (row[at] === '✗')) wrong.push(`${state} ${act}：${no === null ? `变成 ${now}，应该拒绝` : `被拒绝（${no}），应该是 ${want}`}`); else if (now !== want) wrong.push(`${state} ${act}：变成 ${now}，应该是 ${want}`);
		if (no !== null) { const after = JSON.stringify([c.hub.all('select * from issues'), c.hub.all('select * from wbs'), c.hub.all('select * from comments'), c.hub.all('select * from events')]); if (after !== before) wrong.push(`${state} ${act}：拒绝了，却改了东西`); if (!/[a-z]/i.test(no)) wrong.push(`${state} ${act}：拒绝没说原因`); }
		c.hub.close();
	}
	assert.deepEqual(wrong, []); assert.ok(n > 230, `只试了 ${n} 格`);
});

test('随机做几万步，每一步都和上面那张表对一次：结果只看当时的情况，不看是怎么走到那里的；走到哪一步都还有路可走', () => {
	for (let seed = 1; seed <= 12; seed += 1) {
		let r = seed * 7919; const random = (most) => { r = (r * 1103515245 + 12345) & 0x7fffffff; return r % most; }, ids = ['T1', 'T2', 'T3', 'T4'], c = center({ leaves: ids.map((id) => LEAF(id)), quota: 9 }), { hub } = c, acts = [...WANT.keys()].filter((act) => !act.startsWith('PMO 改') && !act.startsWith('PMO 从')), trail = [];
		hub.myWork('A'); const at = (id) => where(hub, id, hub.issue(id).leaf);
		for (let step = 0; step < 1500; step += 1) {
			hub.myWork('A'); const live = hub.all("select id, leaf from issues where status<>'closed' or id>(select max(id)-3 from issues) order by id"), id = live[random(live.length)].id, act = acts[random(acts.length)], all = /改目标|失联|重启|叫停/.test(act), before = new Map(live.map((row) => [row.id, at(row.id)])), first = (state) => live.find((row) => before.get(row.id) === state)?.id, picked = act === 'A 领取' ? first('O') : act === '给 Q 审' ? first('R') : id;
			const no = attempt(() => ACTS[act](c, id)); trail.push(`#${id} ${act}`);
			for (const row of live) {
				const was = before.get(row.id), cell = WANT.get(act)[STATES.indexOf(was)], hit = all || row.id === picked, want = hit && cell !== '=' && cell !== '✗' ? cell : was, now = at(row.id);
				assert.equal(now, want, `第 ${seed} 组第 ${step} 步，#${row.id} 从 ${was}：${trail.slice(-6).join(' → ')}`);
				if (hit && !all) assert.equal(no !== null, cell === '✗', `第 ${seed} 组第 ${step} 步，#${row.id} 从 ${was}，${act}：${no}`);
			}
			// 全关闭了就再加几条，接着走
			if (hub.count("select count(*) n from issues where status<>'closed'") === 0) hub.saveWbs({ leaves: [LEAF(`N${step}a`), LEAF(`N${step}b`)] });
		}
		// 不管停在哪，按正常的分工做下去，都能全部关闭
		for (let round = 0; round < 40 && hub.count("select count(*) n from issues where status<>'closed'") > 0; round += 1) {
			hub.myWork('A'); hub.claim('A');
			for (const { id } of hub.all("select id from issues where status<>'closed'")) { const now = at(id); if (now === 'C' || now === 'X') ACTS['A 交付'](c, id); else if (now === 'B' || now === 'U') ACTS['PMO 重开'](c, id); else if (now === 'M') hub.merged(id, HEAD); else if (now === 'Q') ACTS['Q 通过'](c, id); }
			for (let next = hub.dispatch('Q'); next; next = hub.dispatch('Q')) ACTS['Q 通过'](c, next.id);
		}
		assert.equal(hub.count("select count(*) n from issues where status<>'closed'"), 0, `第 ${seed} 组：有任务走不到头`); hub.close();
	}
});

test('人类叫停的时候，每一种情况能动的只剩把手上的做完：不发新活，不审查，不下结论', () => {
	const wrong = [];
	for (const [state, act, want] of [['O', 'A 领取', 'O'], ['R', '给 Q 审', 'R'], ['Q', 'Q 通过', 'R'], ['Q', 'Q 打回', 'R'], ['Q', 'Q 说规则矛盾', 'R'], ['C', 'A 交付', 'R'], ['X', 'A 交付', 'R'], ['C', 'A 说做不下去', 'B'], ['B', 'PMO 重开', 'O'], ['U', 'PMO 叫重审', 'R'], ['B', 'PMO 终止', 'V'], ['C', 'A 失联', 'O']]) {
		const c = center(); REACH[state](c); c.hub.pause({ byHuman: true }); attempt(() => ACTS[act](c, 1, 'T1')); const now = where(c.hub); if (now !== want) wrong.push(`${state} ${act}：变成 ${now}，应该是 ${want}`); c.hub.close();
	}
	const c = center({ leaves: [LEAF('T1'), LEAF('T2')] }); c.hub.pause({ byHuman: true }); c.hub.myWork('A'); assert.equal(c.hub.count('select count(*) n from issues'), 0, '叫停时不发布'); c.hub.close(); assert.deepEqual(wrong, []);
});

test('共识：谁定的 × 谁来改，都写明能不能；草稿、已被取代、已作废的都不能再改', () => {
	const said = (hub, text) => hub.hear(text, 'done'), wrong = [];
	/** 先有一条谁定的共识，再由谁来换掉或者取消。 */
	const made = { human: ({ hub }) => hub.agree({ kind: 'requirement', text: '原来的', why: '人类说的', said: said(hub, '原来的') }).row.id, pmo: ({ hub }) => hub.agree({ kind: 'design', text: '原来的', why: '先这样' }).row.id,
		agent: (c) => { REACH.C(c); const { id } = c.hub.agree({ kind: 'fact', text: '原来的', why: '查过了' }, { by: 'A', issue: 1 }).row; c.hub.submit('A', 1, { mode: 'code', head: HEAD, note: '好了' }); c.hub.dispatch('Q'); c.hub.verdict('Q', 1, { head: HEAD, pass: true, agreed: 0 }); c.hub.merged(1, HEAD); return id; } };
	const change = { human: (c, row) => c.hub.agree({ ...row, said: said(c.hub, '改成新的') }), pmo: (c, row) => c.hub.agree(row), agent: (c, row) => { c.hub.myWork('A'); c.hub.claim('A'); return c.hub.agree(row, { by: 'A', issue: c.hub.myWork('A')[0].id }); } };
	const CAN = { human: { human: true, pmo: false, agent: false }, pmo: { human: true, pmo: true, agent: false }, agent: { human: true, pmo: true, agent: true } };
	for (const [owner, row] of Object.entries(CAN)) for (const [who, can] of Object.entries(row)) for (const kind of ['convention', 'cancel']) {
		const c = center({ leaves: [LEAF('T1'), LEAF('T2')] }), id = made[owner](c); assert.equal(c.hub.agreed(id).state, 'active');
		const no = attempt(() => change[who](c, { kind, text: '新的', why: '情况变了', replaces: id })), old = c.hub.agreed(id).state, want = !can ? 'active' : who === 'agent' ? 'active' : 'replaced';       // 工程师提的要等审查通过才生效
		if ((no === null) !== can || old !== want) wrong.push(`${owner} 定的，${who} 来${kind === 'cancel' ? '取消' : '换掉'}：${no ?? '接受'}，原来那条 ${old}`); c.hub.close();
	}
	assert.deepEqual(wrong, []);
	const c = center({ leaves: [LEAF('T1'), LEAF('T2')] }), { hub } = c, id = made.pmo(c), next = change.pmo(c, { kind: 'design', text: '新的', why: '变了', replaces: id }).row.id; REACH.C(c); const draft = hub.agree({ kind: 'fact', text: '草稿', why: '查的' }, { by: 'A', issue: 1 }).row.id;
	assert.match(attempt(() => change.pmo(c, { kind: 'design', text: '再改', why: '变了', replaces: id })), new RegExp(`no longer applies: the current one is agreement ${next}`)); assert.match(attempt(() => change.pmo(c, { kind: 'design', text: '再改', why: '变了', replaces: draft })), /still under review in task #1/);
	hub.block('A', 1, '不做了'); hub.resolve(1, { action: 'void', note: '不做了' }); assert.equal(hub.agreed(draft).state, 'void', '任务终止，里面提的也作废'); hub.close();
});
