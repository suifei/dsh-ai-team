/**
 * Headless render E2E (client factory → full workbench tree evaluation).
 *
 * Rationale: `node --check` cannot catch shorthand-property references to
 * undefined identifiers (e.g. `{ onOpenProfile, }` where the Workbench scope
 * only has `openProfile`) — such code is syntactically valid but throws
 * ReferenceError at first render, exactly the production failure this test
 * guards against. This test executes every component function body and every
 * element-props expression of the main workbench path with a behavior-faithful
 * React mock, so any undefined identifier in the render path fails here.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const now = Date.now();
const BOOTSTRAP = {
	ok: true,
	revision: 42,
	projects: [{ id: 'prj_t', name: '测试项目', workspacePath: 'E:/works/demo' }, { id: 'prj_other', name: '另一个项目', workspacePath: 'E:/works/other' }, { id: 'archived', name: '归档项目', archived: true }],
	project: { id: 'prj_t', name: '测试项目', workspacePath: 'E:/works/demo' },
	agents: [
		{ id: 'a1', name: '青岚', role: '执行', status: 'running', config: { model: 'glm-x', contextWindow: 128000 }, configVersion: 3 },
		{ id: 'a2', name: '墨渊', role: '复核', status: 'failed', lastFailure: { category: 'billing', message: '余额不足' } },
	],
	humanMemberId: 'h1',
	stream: [
		{ id: 's1', type: 'agent_message', at: now - 60000, author: { name: '青岚', kind: 'agent' }, body: '已认领任务并开始执行。', taskIds: ['t1', 't3', 't4', 't5'] },
		{ id: 's2', type: 'human_message', at: now - 30000, author: { name: '你', kind: 'human' }, body: '请优先处理高风险项。' },
		// #65：带图片与文件的 Human 消息（渲染 MessageAttachments）。
		{ id: 's3', seq: 3, projectId: 'prj_t', type: 'human_message', at: now - 20000, author: { name: '你', kind: 'human' }, body: '@青岚 看下这张图', mentions: ['a1'], attachments: [
			{ type: 'image', attachment: { attachmentId: 'img-1', mediaType: 'image/png', bytes: 10, width: 4, height: 3, name: '报错.png' } },
			{ type: 'file', attachment: { attachmentId: 'f-1', bytes: 2048, name: 'spec.pdf' } },
		] },
	],
	tasks: [
		{ id: 't1', number: 1, title: '实现登录页', status: 'in_progress', ownerId: 'a1', assigneeId: 'a1', assignee: '青岚', revision: 3, blockedBy: [], irreversible: false, createdAt: now - 3600000, updatedAt: now - 60000, replies: 2, summary: '登录页初稿' },
		{ id: 't2', number: 2, title: '数据迁移脚本', status: 'pending_acceptance', ownerId: 'h1', assigneeId: 'a2', revision: 5, blockedBy: [], qaRequired: true, needsHumanQa: true, irreversible: true, createdAt: now - 7200000, updatedAt: now - 120000, replies: 4, summary: '迁移脚本待验收' },
		{ id: 't3', number: 3, title: '评审文档', status: 'done', ownerId: 'a2', assigneeId: 'a2', revision: 8, blockedBy: ['t1'], blocked: false, irreversible: false, createdAt: now - 86400000, updatedAt: now - 3600000, replies: 1 },
		{ id: 't4', number: 4, title: '等待迁移验收', status: 'pending', blockedBy: ['t2'], blocked: true },
		{ id: 't5', number: 5, title: '根据评审交付', status: 'pending', blockedBy: ['t3'], blocked: false },
	],
	inbox: [
		{ id: 'i1', memberId: 'h1', type: 'decision_required', requiresDecision: true, state: 'unread', createdAt: now - 25 * 3600000, ackedAt: null, projectName: '测试项目', ref: { title: '迁移脚本验收', taskId: 't2', category: 'billing', memberName: '墨渊', questions: [{ id: 'q1', text: '是否通过验收？', options: ['通过', '打回'], recommendation: '通过' }] } },
		{ id: 'i2', memberId: 'h1', type: 'decision_required', requiresDecision: true, state: 'done', createdAt: now - 96 * 3600000, ackedAt: now - 90 * 3600000, projectName: '测试项目', ref: { title: '历史决策', taskId: 't3', questions: [] } },
		// 加人建议（il2c 2026-11-20）：停摆的验收人给「查看」，每张卡一个按钮；旧条目没有卡号时按序号写。
		{ id: 'i3', memberId: 'h1', type: 'decision_required', requiresDecision: true, state: 'read', createdAt: now - 3600000, ackedAt: now - 1800000, projectName: '测试项目', ref: { kind: 'staffing_advice', action: 'recover', memberIds: ['a2'], taskIds: ['t2', 't9'], taskNumbers: { t2: 2 }, taskId: 't2', title: '建议恢复停摆的验收：2 张卡待验收已等 555 分钟', memberName: 'PMO' } },
	],
	quadrants: {
		rev: 42, generatedAt: now,
		q1: { count: 1, items: [{ kind: 'task', category: 'review', taskId: 't2', taskNumber: 2, title: '数据迁移脚本' }] },
		q2: { count: 1, items: [{ kind: 'task', category: 'work', taskId: 't1', taskNumber: 1, title: '实现登录页' }] },
		q3: { count: 0, items: [] },
		q4: { count: 1, items: [{ kind: 'task', category: 'done', taskId: 't3', taskNumber: 3, title: '评审文档' }] },
	},
	threads: {
		t1: { taskId: 't1', headSeq: 2, entries: [
			{ seq: 1, author: '青岚', authorId: 'a1', body: '认领了', at: now - 60000 },
			{ seq: 2, author: '你', authorId: 'h1', body: '加油', at: now - 30000 },
		] },
	},
	follows: {},
	notes: {},
	modelCatalog: { providers: [{ id: 'prov', name: 'Prov', models: [{ id: 'm1', name: 'Model One' }], modelCount: 1 }] },
};
const MODELS = { ok: true, providers: BOOTSTRAP.modelCatalog.providers };
const PENDING = { ok: true, rows: [
	{ taskId: 't2', taskNumber: 2, title: '数据迁移脚本', category: 'irreversible', projectId: 'prj_t', projectName: '测试项目' },
]};
const RISKS = { ok: true, risks: { rev: 42, generatedAt: now, blocked: [], failures: [], staleDecisions: [{ itemId: 'i1', title: '迁移脚本验收', taskId: 't2', waitingHours: 25 }], counts: { blocked: 0, failures: 0, staleDecisions: 1 } } };
const PEOPLE = { ok: true, people: [
	{ name: '青岚', role: '执行', projects: [{ projectId: 'prj_t', projectName: '测试项目', status: 'running', memberIds: ['a1'], activeTaskIds: ['t1'], sessionId: 'x', talentPool: false, attempts: 0, lastFailure: null, activeTasks: 2, inProgress: 2, pendingAcceptance: 0, pending: 0, blocked: 0 }], failures: 0, activeTasks: 2 },
]};

function makeReact() {
	// hooks slots persist per component function across render passes,
	// mirroring React's state persistence between renders. A per-component
	// cursor emulates the hook call-order contract: render N reads the same
	// slot indexes that render N-1 wrote, never a fresh initial value.
	const slotsByComponent = new Map();
	const effectSlots = new WeakMap();
	let currentSlots = null;
	let currentComponentType = null;
	const createElement = (type, props = null, ...children) => {
		// 所有工作台界面都共享控件外观，保留原生元素供浏览器和宿主操作。
		if (type === 'input' || type === 'textarea' || type === 'select') {
			if (props?.type === 'file') assert.equal(props.hidden, true);
			else assert.equal(props?.['data-at-control'], ['checkbox','radio'].includes(props?.type) ? 'toggle' : type,
				'未接入统一控件 ' + (props?.id ?? props?.className ?? props?.['aria-label'] ?? type));
		}
		// 真的 Markdown 组件只认文字，给别的会让整个工作台打不开。
		if (type === 'dsh-markdown') assert.equal(typeof props.text, 'string', 'Markdown 的内容不是文字');
		// HTML forbids nested <button>; a misplaced closer silently reparents
		// sibling buttons as children (user-visible as one giant button box).
		const containsButton = (node) => {
			if (node === null || node === undefined) return false;
			if (Array.isArray(node)) return node.some(containsButton);
			if (typeof node !== 'object') return false;
			if (node.type === 'button') return true;
			if (Array.isArray(node.children)) return node.children.some(containsButton);
			if (node.children !== undefined) return containsButton(node.children);
			return false;
		};
		if (type === 'button' && children.some(containsButton)) {
			throw new Error('E2E nested-button guard: a <button> rendered with another <button> inside — check the element closers');
		}
		if (type !== null && typeof type === 'function') {
			const prev = currentSlots;
			const prevType = currentComponentType;
			let slots = slotsByComponent.get(type);
			if (!slots) { slots = { items: [], cursor: 0 }; slotsByComponent.set(type, slots); }
			slots.cursor = 0;
			slots.effectCursor = 0;
			currentSlots = slots;
			currentComponentType = type;
			if (process.env.RENDER_DEBUG && type.name === 'Workbench') {
				console.error('[dbg] Workbench render entry, slot0 =', JSON.stringify(slots.items[0] && slots.items[0].value));
			}
			let output;
			try {
				const fullProps = { ...(props ?? {}), children: children.length <= 1 ? children[0] : children };
				if (type.prototype && type.prototype instanceof React.Component) {
					const instance = new type(fullProps);
					output = instance.render();
				} else {
					output = type(fullProps);
				}
			} finally {
				currentSlots = prev;
				currentComponentType = prevType;
				// React #310 guard: hooks count must be constant across renders
				// of the same component (a hook added after an early-return
				// branch crashes real React on the data-arrive re-render).
				if (slots.prevHookCount !== undefined && slots.cursor > slots.prevHookCount) {
					throw new Error(`E2E #310 guard: ${type.name || 'component'} rendered ${slots.cursor} hooks after ${slots.prevHookCount} on the previous pass — hooks must not appear after early returns`);
				}
				slots.prevHookCount = Math.max(slots.prevHookCount ?? 0, slots.cursor);
			}
			return { type: type.name || 'Anonymous', props, children: [output] };
		}
		return { type: typeof type === 'string' ? type : 'host', props, children };
	};
	const React = {
		createElement,
		__debugSlots: (componentName) => {
			for (const [fn, slots] of slotsByComponent) {
				if (fn.name === componentName) return slots.items.map((entry, i) => {
					const raw = entry === null || entry === undefined ? null : ('value' in entry ? entry.value : entry.current);
					return `[${i}]=${JSON.stringify(raw === undefined ? null : raw).substring(0, 50)}`;
				});
			}
			return null;
		},
		Component: class Component { constructor(props) { if (props) this.props = props; } },
		useState(initial) {
			const slot = currentSlots.cursor++;
			// 与 React 一致：函数形式的初值（惰性初始化）只在首次调用并取其返回值。
			if (slot >= currentSlots.items.length) currentSlots.items.push({ value: typeof initial === 'function' ? initial() : initial });
			const entry = currentSlots.items[slot];
			const set = (next) => {
				entry.value = typeof next === 'function' ? next(entry.value) : next;
				if (process.env.RENDER_DEBUG) console.error('[dbg] set slot', slot, '=', String(entry.value).substring(0, 60));
			};
			return [entry.value, set];
		},
		useRef(initial) {
			const slot = currentSlots.cursor++;
			if (slot >= currentSlots.items.length) currentSlots.items.push({ current: initial });
			return currentSlots.items[slot];
		},
		useEffect(fn, deps) {
			const key = currentComponentType;
			const index = currentSlots.effectCursor++;
			let list = effectSlots.get(key);
			if (!list) { list = []; effectSlots.set(key, list); }
			const prev = list[index];
			if (deps && prev?.deps?.length === deps.length && deps.every((dep, i) => Object.is(dep, prev.deps[i]))) return;
			prev?.cleanup?.();
			list[index] = { deps, cleanup: fn() };
		},
		useMemo(fn) { return fn(); },
		useCallback(fn) { return fn(); },
		useLayoutEffect(fn) { fn(); return () => {}; },
	};
	return React;
}

test('opening an active session offers an editable first suggestion and protects the draft from late refinement',async()=>{
	const source=await readFile(new URL('../client.js',import.meta.url),'utf8');
	for (const draft of ['', '已有草稿']) {
		const React=makeReact(), requests=[], inserts=[];
		React.useCallback=fn=>fn;
		let definition,overlay,css,revision=1;
		vm.runInNewContext(source,{
			window:{__ModuleLoader__:{load:v=>{definition=v;}}},
			document:{createElement:()=>({dataset:{}}),head:{append(tag){css=tag.textContent;}}},AbortController,clearTimeout,
			fetch:(url,{signal})=>new Promise(resolve=>requests.push({url,signal,reply:v=>resolve({ok:true,json:async()=>v})})),
		});
		definition.factory(()=>React).apply({
			effect(fn){fn();},locale:{register(){},bind:()=>key=>key},get:()=>undefined,
			slots:{inject(name,fn){fn();},register(opts,fn){if(opts.id==='ai-team-next-input')overlay=fn;}},
		});
		assert.match(css,/\.at-session-tools \{[^}]*inset-inline:0;[^}]*margin-inline:auto;[^}]*opacity:\.5;/);
		assert.match(css,/\.at-session-tools:is\(:hover,:focus-within\)[^{]*\{ opacity:1;/);
		const inputActions={captureInsertion:()=>({start:0,end:draft.length,draftRev:revision}),
			insertText:(value,span)=>{inserts.push({value,start:span.start,end:span.end});return true;}};
		const render=()=>overlay({sessionId:'s',inputActions,
			useSession:s=>s({openState:'open',blank:false,running:true,pendingSubmissions:[]}),
			useInput:s=>s({draft:revision===1?draft:'正在打字',draftRev:revision,phase:'plain',attachmentIds:[],occurrences:[]})}).children[0];
		const initial=render();
		if(draft)assert.equal(initial,null);
		else {
			const tools=initial.children[1];
			assert.equal(tools.props.className,'at-session-tools');
			assert.equal(tools.props['data-idle'],'1');
			// Idle state collapses to the single manual-refresh button; no dead spark/file icons.
			assert.equal(tools.children.length,1);
			assert.equal(tools.children[0].props['aria-label'],'refreshNextInput');
		}
		assert.match(requests[0].url,/trigger=open&phase=first$/);
		if (!draft) assert.equal(render()?.props.role,'status');
		requests[0].reply({seq:3,text:'核对表头',refining:true});
		await new Promise(resolve=>setImmediate(resolve));
		const ghost=render();
		assert.equal(ghost.children[0]?.children[0]??null,draft?null:'核对表头');
		assert.match(ghost.children[1].children[0].props.title,/核对表头/);
		assert.equal(ghost.children[1].children[0].props.className,'at-session-accept');
		assert.equal(ghost.children[1].children[1].props.title,'engineeringPending');
		assert.equal(ghost.children[1].children[1].props['aria-busy'],true);
		if(draft) {
			ghost.children[1].children[0].props.onClick();
			assert.deepEqual(inserts,[{value:'核对表头',start:draft.length,end:draft.length}]);
		}
		revision++;
		assert.equal(render(),null);
		assert.equal(requests.length,2);
		assert.match(requests[1].url,/trigger=open$/);
		assert.equal(requests[0].signal.aborted,true);
		requests[1].reply({seq:3,text:'细化后的提议'});
		await new Promise(resolve=>setImmediate(resolve));
		assert.equal(render(),null);
	}
});
test('manual suggestion mode collapses the idle pill to a refresh button and closes the watch stream',async()=>{
	const source=await readFile(new URL('../client.js',import.meta.url),'utf8');
	const React=makeReact(),requests=[],streams=[];
	React.useCallback=fn=>fn;
	let definition,overlay,revision=1;
	vm.runInNewContext(source,{
		window:{__ModuleLoader__:{load:v=>{definition=v;}}},
		document:{createElement:()=>({dataset:{}}),head:{append(){}}},AbortController,clearTimeout,
		EventSource:class {constructor(url){streams.push(this);} close(){this.closed=true;}},
		fetch:(url,{signal})=>new Promise(resolve=>requests.push({
			url,signal,reply:data=>resolve({ok:true,headers:{get:name=>name==='x-ai-team-suggestion-mode'?'manual':null},json:async()=>data}),
		})),
	});
	definition.factory(()=>React).apply({
		effect(fn){fn();},locale:{register(){},bind:()=>key=>key},get:()=>undefined,
		slots:{inject(name,fn){fn();},register(opts,fn){if(opts.id==='ai-team-next-input')overlay=fn;}},
	});
	const inputActions={captureInsertion:()=>({draftRev:revision}),insertText(){return true;}};
	const render=()=>overlay({sessionId:'s',inputActions,
		useSession:s=>s({openState:'open',blank:false,running:false,pendingSubmissions:[]}),
		useInput:s=>s({draft:'',draftRev:revision,phase:'plain',attachmentIds:[],occurrences:[]})}).children[0];
	const idle=render();
	assert.equal(idle.children[1].props['data-idle'],'1');
	assert.equal(idle.children[1].children.length,1);
	assert.equal(idle.children[1].children[0].props['aria-label'],'refreshNextInput');
	// Manual mode ignores automatic triggers; only an explicit refresh asks for suggestions.
	requests[0].reply({text:null});
	await new Promise(resolve=>setImmediate(resolve));
	assert.equal(requests.length,1);
	revision++;
	assert.equal(render().children[1].props['data-idle'],'1');
	assert.equal(requests.length,1);
	assert.equal(streams.length,1);
	assert.equal(streams[0].closed,true);
	idle.children[1].children[0].props.onClick();render();
	assert.match(requests[1].url,/trigger=open&phase=first&sync=1&history=full$/);
	requests[1].reply({seq:5,text:'核对表头',followups:['抽查三行']});
	await new Promise(resolve=>setImmediate(resolve));
	const active=render();
	assert.equal(active.children[1].props['data-idle'],undefined);
	assert.equal(active.children[1].children[0].props.className,'at-session-accept');
});

test('native suggestions follow the host placeholder election, including queue steering and blocked input',async()=>{
	const source=await readFile(new URL('../client.js',import.meta.url),'utf8');
	const React=makeReact(), inserts=[], requests=[], listeners=new Set();
	React.useCallback=fn=>fn;
	React.useLayoutEffect=React.useEffect;
	const slot='conversation.input.placeholder';
	let definition,overlay,entry;
	vm.runInNewContext(source,{
		window:{__ModuleLoader__:{load:v=>{definition=v;}}},
		document:{hidden:false,createElement:()=>({dataset:{}}),head:{append(){}}},AbortController,clearTimeout,
		fetch:async url=>{
			requests.push(url);
			return {ok:true,json:async()=>({seq:7,text:'核对表头',followups:['抽查三行']})};
		},
	});
	definition.factory(()=>React).apply({
		effect(fn){fn();},locale:{register(){},bind:()=>key=>key},
		slots:{
			spec:name=>name===slot?{kind:'chain'}:undefined,
			inject(name,fn){fn();},
			register(opts,fn){
				if(opts.id==='ai-team-next-input')overlay=fn;
				if(opts.name!==slot)return;
				assert.equal(entry,undefined);
				entry={select:opts.select,fn};
				return ()=>{entry=undefined;};
			},
		},
	});
	const card={
		addEventListener(name,fn,capture){assert.equal(name,'keydown');assert.equal(capture,true);listeners.add(fn);},
		removeEventListener(name,fn){listeners.delete(fn);},
	};
	const input={phase:'plain',draft:'',draftRev:3,attachmentIds:[],occurrences:[],queue:[{}]};
	const inputActions={captureInsertion:()=>({draftRev:3}),insertText(text,span){inserts.push([text,span.draftRev]);return true;}};
	const render=()=>overlay({sessionId:'s',inputActions,
		useSession:s=>s({openState:'open',blank:false,running:true,pendingSubmissions:[]}),useInput:s=>s(input)}).children[0];
	function mount() {
		const matched=entry.select({sessionId:'s'});
		const span=entry.fn({matched});
		assert.equal(span.type,'span');
		assert.deepEqual(span.children,['核对表头']);
		const node={textContent:matched,isConnected:true,closest:q=>q==='[data-composer-card]'?card:null};
		span.props.ref(node);
		return ()=>{node.isConnected=false;span.props.ref(null);};
	}
	const tab=(mods={})=>{
		let taken=false;
		for (const key of listeners) key({key:'Tab',target:{closest:()=>card},preventDefault(){taken=true;},stopPropagation(){},...mods});
		return taken;
	};
	render();
	await new Promise(resolve=>setImmediate(resolve));
	// DSH omits the chain entirely while the queue can be steered.
	assert.equal(render(),null);
	assert.equal(entry.select({sessionId:'other'}),null);
	assert.equal(tab(),false);
	input.queue=[];
	const block=mount();
	const ghost=render();
	assert.equal(ghost.children[0],null,'native text is never duplicated in the overlay');
	const tools=ghost.children[1].children;
	assert.equal(tools[0].props.className,'at-session-accept');
	assert.equal(tools[1].props.disabled,false);
	assert.equal(listeners.size,1);
	assert.equal(tab({shiftKey:true}),false);
	assert.equal(tab({isComposing:true}),false);
	// Unavailable input unmounts the chain. Even a stale handler must not accept.
	block();
	tools[0].props.onClick();
	assert.equal(tab(),false);
	assert.equal(render(),null);
	assert.equal(listeners.size,0);
	assert.deepEqual(inserts,[]);
	mount();
	render();
	assert.equal(tab(),true);
	assert.deepEqual(inserts,[['核对表头',3]]);
	render();
	assert.equal(entry,undefined);
	assert.equal(listeners.size,0);
	assert.equal(requests.length,1);
});

test('a mounted composer reads the flushed turn, including a late report, and leaves edits alone',async()=>{
	const source=await readFile(new URL('../client.js',import.meta.url),'utf8');
	const React=makeReact(),requests=[];
	React.useCallback=fn=>fn;
	let definition,overlay,stream,busy=false,draft='',revision=1,visibility;
	const document={hidden:true,createElement:()=>({dataset:{}}),head:{append(){}},
		addEventListener(type,fn){if(type==='visibilitychange')visibility=fn;}};
	vm.runInNewContext(source,{
		window:{__ModuleLoader__:{load:v=>{definition=v;}}},
		document,AbortController,clearTimeout,
		EventSource:class {constructor(url){assert.match(url,/session=s&watch=1/);stream=this;} close(){}},
		fetch:(url,{signal})=>new Promise(resolve=>requests.push({url,signal,reply:data=>resolve({ok:true,json:async()=>data})})),
	});
	definition.factory(()=>React).apply({
		effect(fn){fn();},locale:{register(){},bind:()=>key=>key},get:()=>undefined,
		slots:{inject(name,fn){fn();},register(opts,fn){if(opts.id==='ai-team-next-input')overlay=fn;}},
	});
	const inserted=[];
	const inputActions={captureInsertion:()=>({draftRev:revision}),insertText:text=>{inserted.push(text);return true;}};
	const render=()=>overlay({sessionId:'s',inputActions,
		useSession:sel=>sel({openState:'open',blank:false,running:busy,pendingSubmissions:[]}),
		useInput:sel=>sel({draft,draftRev:revision,phase:'plain',attachmentIds:[],occurrences:[]})}).children[0];
	render();
	assert.equal(requests.length,0);
	assert.equal(stream,undefined);
	document.hidden=false;visibility();render();
	busy=true;render();
	assert.ok(requests[0].signal.aborted);
	busy=false;render();
	assert.match(requests[1].url,/trigger=open&phase=first&sync=1$/);
	stream.onmessage({data:'7'});render();
	assert.ok(requests[1].signal.aborted);
	requests[1].reply({seq:3,text:'旧汇报'});
	requests[2].reply({seq:6,text:'给我两行开馆时间。'});
	await new Promise(resolve=>setImmediate(resolve));
	assert.equal(render().children[0].children[0],'给我两行开馆时间。');
	draft='我正在写';revision++;render();stream.onmessage({data:'9'});render();
	assert.equal(requests.length,3);
	draft='';revision++;render();
	requests[3].reply({text:null});
	await new Promise(resolve=>setImmediate(resolve));
	const refresh=render().children[1].children[0];
	assert.equal(refresh.props['aria-label'],'refreshNextInput');
	refresh.props.onClick();render();
	assert.match(requests[4].url,/trigger=open&phase=first&sync=1&history=full$/);
	const pending=render().children[1].children[0];
	assert.equal(pending.props['aria-busy'],true);
	pending.props.onClick();render();
	assert.ok(requests[4].signal.aborted);
	requests[5].reply({seq:11,text:'刷新后的建议',followups:['对比两列','核对原始记录'],reasons:['确认差异','排除录入错误'],review:{phases:[{start:1,end:2,goal:'核对'}]}});
	requests[4].reply({seq:10,text:'过期结果'});
	await new Promise(resolve=>setImmediate(resolve));
	assert.equal(render().children[0].children[0],'刷新后的建议');
	const tools=render().children[1].children;
	assert.equal(tools[1].props['aria-label'],'followupAction · 2');
	assert.equal(tools[2].props['aria-label'],'humanIntentReview');
	assert.equal(tools[3].props['aria-busy'],false);
	assert.equal(render().children[3].props.role,'dialog');
	const panel=render().children.find(c=>c?.props?.role==='dialog');
	assert.equal(panel.props.popover,'auto');
	assert.equal(panel.children[2].children[0].children[0],'preferredAction');
	assert.equal(panel.children[3].children[2].children[0],'排除录入错误');
	assert.deepEqual(inserted,[]);
	panel.children[3].props.onClick();
	assert.deepEqual(inserted,['核对原始记录']);
});

test('session header keeps the board shortcut scoped to the current session', async () => {
	const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
	const React = makeReact();
	const lookups = [];
	const panels = [];
	let definition, renderHeader;
	vm.runInNewContext(source, {
		window: { __ModuleLoader__: { load(value) { definition = value; } } },
		document: { createElement: () => ({ dataset: {}, remove() {} }), head: { append() {} } },
		AbortController,
		fetch: (url, options) => new Promise((resolve) => lookups.push({
			sessionId: new URL(url, 'http://local').searchParams.get('session'),
			signal: options.signal,
			resolve: (project) => resolve({ ok: true, json: async () => project }),
		})),
		console,
	});
	definition.factory(() => React).apply({
		effect(fn) { fn(); },
		locale: { register() {}, bind: () => (key) => key },
		get: (service) => service === 'layout' ? { selectPanel: (id) => panels.push(id) } : undefined,
		slots: {
			inject(name, register) { register(); },
			register(options, render) {
				if (options.id === 'ai-team-board') renderHeader = render;
			},
		},
	});
	const render = (sessionId, running = false) => renderHeader({ sessionId, useSession: (select) => select({ running }) }).children[0];
	const flush = () => new Promise((resolve) => setImmediate(resolve));

	assert.equal(render('old-session'), null);
	assert.equal(render('ordinary-session'), null);
	assert.equal(lookups[0].signal.aborted, true);
	lookups[0].resolve({ projectId: 'prj_old', projectName: '旧项目' });
	lookups[1].resolve({ projectId: null });
	await flush();
	assert.equal(render('ordinary-session'), null);
	assert.equal(render('old-session'), null, 'an aborted lookup must not supply a shortcut when a session is revisited');

	assert.equal(render('member/session', true), null);
	assert.equal(lookups.at(-1).sessionId, 'member/session');
	lookups.at(-1).resolve({ projectId: 'prj_other', projectName: '另一个项目' });
	await flush();
	const button = render('member/session', true);
	assert.equal(button.type, 'button');
	assert.equal(button.props['aria-label'], 'sessionProjectBoard');
	assert.equal(button.props['data-running'], true);
	button.props.onClick();
	assert.deepEqual(panels, ['ai-team']);
	assert.equal(render('ordinary-session'), null, 'changing sessions hides the previous shortcut immediately');
});

async function sessionChatHarness() {
	const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
	const React = makeReact(), slots = new Map(), requests = [];
	let definition;
	const doc = {createElement:()=>({dataset:{},remove(){}}),head:{append(){}},
		getSelection:()=>{throw new Error('不能读取全局文档的选区');}};
	vm.runInNewContext(source, {
		window:{__ModuleLoader__:{load(value){definition=value;}}},document:doc,AbortController,console,
		fetch:async(url,options)=>{
			requests.push({url,method:options.method,body:JSON.parse(options.body)});
			return {ok:true,json:async()=>({answer:'回答 '+requests.length})};
		},
	});
	const portals=[];
	definition.factory(name=>name==='react-dom'?{
		createPortal(child,root) { portals.push(root); return child; },
	}:React).apply({
		effect(fn){fn();},locale:{register(){},bind:()=>key=>key},
		slots:{inject(name,register){register();},register(options,render){slots.set(options.id,render);}},
	});
	const ownerDocument={getSelection:()=>null};
	const trigger={ownerDocument,isConnected:true,focus(options){assert.equal(options.preventScroll,true);}};
	const inputActions = {insertQuote:()=>assert.fail('不能写入主输入框')};
	const Portal=({children})=>children;
	const render=sessionId=>{
		const tree=slots.get('ai-team-side-chat')({sessionId,useDocumentPortal:()=>Portal,inputActions});
		const button=byClass(tree,'at-session-chat-toggle')[0];
		if(button) button.props.ref.current=trigger;
		return tree;
	};
	const explain=(sessionId,props)=>byType(slots.get('ai-team-side-explain')({sessionId,inputActions,...props}),'button')[0];
	const embedded=(sessionId,root)=>{
		const paint=()=>slots.get('ai-team-embedded-side-chat')({sessionId,useDocumentPortal:()=>Portal,inputActions});
		const anchor=byClass(paint(),'at-session-side-anchor')[0];
		anchor.props.ref.current={closest:selector=>selector==='[data-conversation-content]'?root:null};
		paint();
		const tree=paint();
		const button=byClass(tree,'at-session-chat-toggle')[0];
		if(button) button.props.ref.current=trigger;
		return tree;
	};
	return {requests,trigger,render,explain,embedded,portals};
}

test('DSH 右栏内嵌子会话不挂标题栏，旁聊在隐藏的输入框外可用，只读和可继续均能引用',async()=>{
	for(const readOnly of [true,false]) {
		const {requests,trigger,embedded,explain,portals}=await sessionChatHarness();
		const id='child-1';
		const root={dataset:{conversationVariant:'embedded',conversationSession:id}};
		const paint=()=>embedded(id,root);
		const control=name=>byClass(paint(),name)[0]?.props;
		assert.equal(byClass(embedded(id,{dataset:{conversationVariant:'main',conversationSession:id}}),'at-session-chat-toggle').length,0);
		assert.equal(byClass(embedded(id,{dataset:{conversationVariant:'embedded',conversationSession:'other'}}),'at-session-chat-toggle').length,0);
		assert.ok(control('at-session-chat-toggle'));
		assert.equal(portals.at(-1),root);
		const msg={dataset:{chatFlowKind:'assistant-step'},closest:()=>root};
		const node={parentElement:{closest:selector=>selector==='[data-chat-node-key]'?msg:root}};
		trigger.ownerDocument.getSelection=()=>({rangeCount:1,anchorNode:node,focusNode:node,toString:()=>'子会话选文'});
		if (readOnly) {
			control('at-session-chat-toggle').onClick({currentTarget:trigger});
		} else {
			explain(id,{readText:()=>'子会话选文',dismiss(){},clearSelection(){}}).props.onClick({currentTarget:trigger});
		}
		assert.ok(control('at-side-context'));
		await control('at-side-send').onClick();
		assert.deepEqual(requests,[{url:'/ai-team/api/sessions/child-1/side-chat',method:'POST',
			body:{question:'sideQuestion',quote:'子会话选文',history:[]}}]);
	}
});

test('DSH 原生旁聊从选文菜单读取当前会话，主会话与子代理的提问和追问互相隔离',async()=>{
	const {requests,trigger,render,explain}=await sessionChatHarness();
	let sessionId='main';
	const control=name=>byClass(render(sessionId),name)[0]?.props;
	const toggle=()=>control('at-session-chat-toggle').onClick({currentTarget:trigger});
	assert.equal(control('at-side-chat'),undefined);
	let cleared=0,dismissed=0;
	const select=(id,text,button=trigger)=>explain(id,{readText:()=>text,clearSelection:()=>cleared++,dismiss:()=>dismissed++})
		.props.onClick({currentTarget:button});
	select('main',null);
	select('other','不能跨会话引用');
	select('main','另一窗口的选文',{ownerDocument:{}});
	assert.equal(control('at-side-chat'),undefined);
	select('main','  解释这句  ');
	assert.equal(cleared,1);
	assert.ok(dismissed);
	assert.equal(byType(render(sessionId),'Portal').length,1);
	assert.equal(requests.length,0);
	const question=control('at-side-input').value;
	assert.equal(question,'sideQuestion');
	await control('at-side-send').onClick();
	assert.deepEqual(requests,[{url:'/ai-team/api/sessions/main/side-chat',method:'POST',body:{question,quote:'解释这句',history:[]}}]);
	control('at-side-close').onClick();
	sessionId='child/1?x';
	assert.equal(control('at-side-chat'),undefined);
	toggle();
	assert.doesNotMatch(JSON.stringify(render(sessionId)),/解释这句|回答 1/);
	control('at-side-input').onChange({target:{value:'独立问题'}});
	await control('at-side-send').onClick();
	assert.deepEqual(requests[1],{url:'/ai-team/api/sessions/child%2F1%3Fx/side-chat',method:'POST',body:{question:'独立问题',history:[]}});
	control('at-side-close').onClick();
	sessionId='main';
	toggle();
	control('at-side-input').onChange({target:{value:'追问'}});
	await control('at-side-send').onClick();
	assert.deepEqual(requests[2].body,{question:'追问',history:[{question,quote:'解释这句',answer:'回答 1'}]});
});

test('DSH 只读子代理没有选文菜单时，标题入口只接收同一会话同一条消息内的选区',async()=>{
	const {requests,trigger,render}=await sessionChatHarness();
	const control=name=>byClass(render('child'),name)[0]?.props;
	const source=(sessionId,kind='assistant-step')=>{
		const session={dataset:{conversationSession:sessionId}};
		const node={dataset:{chatFlowKind:kind},closest:selector=>selector==='[data-conversation-session]'?session:null};
		return {parentElement:{closest:selector=>selector==='[data-chat-node-key]'?node:null}};
	};
	const child=source('child'),foreign=source('main'),tool=source('child','tool');
	for(const [anchorNode,focusNode,valid] of [[foreign,foreign,false],[child,source('child'),false],
		[tool,tool,false],[{},child,false],[child,child,true]]) {
		trigger.ownerDocument.getSelection=()=>({rangeCount:1,anchorNode,focusNode,toString:()=>'选中段落'});
		control('at-session-chat-toggle').onClick({currentTarget:trigger});
		assert.equal(!!control('at-side-context'),valid);
		if(valid) assert.match(JSON.stringify(control('at-side-input').value),/sideQuestion/);
		control('at-side-close').onClick();
	}
	assert.equal(requests.length,0);
});

test('DSH 整段选文可以含同一会话的空白尾行，拒绝附带其他正文或跨会话的选区',async()=>{
	for (const [reverse,tail,foreign,valid] of [[false,'\n\n',false,true],[true,'\n',false,true],
		[false,'\n其他正文',false,false],[false,'\n',true,false]]) {
		const {trigger,render}=await sessionChatHarness();
		const frame={dataset:{conversationSession:'child'}};
		const node={dataset:{chatFlowKind:'assistant-step'},closest:()=>frame,innerText:'说明'};
		const text={parentElement:{closest:()=>node}};
		const spacer={parentElement:{closest:sel=>sel==='[data-conversation-session]'?(foreign?{}:frame):null}};
		trigger.ownerDocument.getSelection=()=>({
			rangeCount:1,anchorNode:reverse?spacer:text,focusNode:reverse?text:spacer,toString:()=>'说明'+tail,
			getRangeAt:()=>({toString:()=>'说明用量 0 tok14:25'}),
		});
		byClass(render('child'),'at-session-chat-toggle')[0].props.onClick({currentTarget:trigger});
		const quote=byType(render('child'),'blockquote')[0];
		assert.equal(!!quote,valid);
		if (valid) assert.equal(quote.children.at(-1),'说明');
	}
});

function byClass(tree, className) {
	const found = [];
	const visit = (node) => {
		if (Array.isArray(node)) { node.forEach(visit); return; }
		if (node === null || typeof node !== 'object') return;
		if (String(node.props?.className ?? '').split(' ').includes(className)) found.push(node);
		visit(node.children);
	};
	visit(tree);
	return found;
}

function byType(tree, type) {
	const found = [];
	const visit = (node) => {
		if (Array.isArray(node)) { node.forEach(visit); return; }
		if (node === null || typeof node !== 'object') return;
		if (node.type === type) found.push(node);
		visit(node.children);
	};
	visit(tree);
	return found;
}

async function dispatchHarness({upload,post,setup,browser,onFrame,get,bootstrap,teams,onRiskRequest,onKey,history,sideChat,pluginUpdate,collaboration,onActivate,events,markdown=true}={}) {
	const source=await readFile(new URL('../client.js',import.meta.url),'utf8');
	const data=structuredClone(BOOTSTRAP),React=makeReact(),commands=[],uploads=[];
	data.projects[0].owner='a1';
	setup?.(data);
	const { MAX_ATTACHMENTS }=await import('../lib/domain/rich-message.js');
	const { MAX_FILE_BYTES }=await import('../lib/host/attachment-routes.js');
	const tick=()=>new Promise(resolve=>setImmediate(resolve));
	let definition,render,locale;
	const idle=()=>{};
	vm.runInNewContext(source,{
		window:{__ModuleLoader__:{load:d=>{definition=d;}},addEventListener:(type,fn)=>{if (type==='keydown') onKey?.(fn);},removeEventListener:idle},
		document:{createElement:()=>({dataset:{}}),head:{append:idle},addEventListener:idle,removeEventListener:idle,querySelector:()=>null},
		URL,URLSearchParams,AbortController,setTimeout:idle,clearTimeout:idle,requestAnimationFrame:idle,
		EventSource:class { addEventListener(){} close(){} },
		...browser,
		fetch:async(url,options)=>{
			const ok=body=>({ok:true,json:async()=>body});
			if (url.startsWith('/ai-team/api/bootstrap')) return bootstrap ? bootstrap(url,data) : ok(data);
			if (url==='/ai-team/api/models') return ok(MODELS);
			if (url==='/ai-team/api/people') return ok(PEOPLE);
			if (url==='/ai-team/api/collaboration' && collaboration) return ok(await collaboration(JSON.parse(options.body)));
			if (history && url.includes('/members/') && url.includes('/history')) return history(url,options);
			if (sideChat && url.endsWith('/side-chat')) return sideChat(url,options);
			if (events && url.endsWith('/events')) return ok(events(url));
			if (pluginUpdate && url.startsWith('/ai-team/api/plugin-update')) return pluginUpdate(url,options);
			if (url.startsWith('/ai-team/api/risks') && onRiskRequest) { onRiskRequest(url); return ok(RISKS); }
			if (url==='/ai-team/api/teams' && teams) return ok({teams:await teams});
			if (url==='/ai-team/api/session-frame') { onFrame(JSON.parse(options.body).id); return ok({}); }
			if (url.startsWith('/ai-team/api/attachments?')) {
				uploads.push(options.body.name);
				if (upload) return upload(options.body);
				return ok({block:{type:'file',attachment:{attachmentId:options.body.name}}});
			}
			if (url.endsWith('/commands')) {
				const command=JSON.parse(options.body);
				if (command.type==='project.activate') {
					onActivate?.(command.payload.projectId);
					data.project=data.projects.find(p=>p.id===command.payload.projectId);
					return ok({});
				}
				commands.push({url,...command});
				if (post) return post(command);
				if (commands.length===1) return {ok:false,json:async()=>({error:{message:'请稍后重试'}})};
				data.stream.push({id:'request',kind:'human_message',seq:101,body:command.payload.body,author:{kind:'human'}});
				data.tasks.push({id:'card',number:9,title:'比较报表',status:'pending',originRefs:['request']});
				return ok({event:{id:'request',seq:101}});
			}
			return {ok:false,status:404,json:async()=>({})};
		},
	});
	definition.factory(name=>name==='react'?React:{Button:'button',Modal:'dsh-modal',Tag:'tag',StateDot:'dot',MarkdownText:markdown?'dsh-markdown':undefined,useModalLayer:idle}).apply({
		get,
		effect(fn){fn();},locale:{register(ns,values){locale=values;},bind:()=>key=>locale.zh[key]??key},
		slots:{inject(name,fn){fn();},register(opts,fn){if(opts.name==='main')render=fn;return idle;}},
	});
	const find=(node,key)=>{
		if(!node || typeof node!=='object')return;
		if (node.type===key || node.props?.id===key || node.props?.className?.split(' ').includes(key)) return node;
		for(const child of Array.isArray(node)?node:[node.children]){
			const found=find(child,key);
			if(found)return found;
		}
	};
	const panel=()=>find(render(),'at-quick-dialog');
	const editor=()=>find(panel(),'textarea').props;
	const update=(control,value)=>control.onChange({target:{value}});
	const send=()=>find(panel(),'at-send').props;
	const open=()=>find(render(),'at-quick-trigger').props.onClick();
	render();await tick();render();await tick();
	const select=async project=>{
		await find(render(),'ProjectRow').props.onSelect(project);
		render();await tick();
	};
	return {data,commands,uploads,render,find,panel,editor,update,send,open,select,tick,idle,MAX_ATTACHMENTS,MAX_FILE_BYTES};
}

test('旁聊只引用指定消息，追问沿用旁聊历史，不派工也不改主对话草稿',async()=>{
	const requests=[];
	const {data,commands,render,find,update,tick,idle}=await dispatchHarness({
		sideChat(url,options){
			requests.push({url,method:options.method,body:JSON.parse(options.body)});
			return {ok:true,json:async()=>({answer:'只在旁聊显示的回答'})};
		},
	});
	const control=name=>find(render(),'at-side-'+name)?.props;
	const click=name=>control(name).onClick({preventDefault:idle});
	const composer=()=>find(render(),'Composer').props;
	composer().onDraft('主对话未发出的草稿');
	click('explain');
	const opened=render();
	assert.notEqual(find(opened,'SideChat').props.key,find(opened,'Composer').props.key,
		'旁聊和主输入框是同级组件，键重复时 React 会在每次输入后留下一份旧侧窗');
	const question=control('input').value;
	assert.ok(question.trim());
	assert.equal(requests.length,0,'引用后可以先编辑问题');
	click('send');
	await tick();
	const quote=data.stream[0].body;
	assert.deepEqual(requests,[{url:'/ai-team/api/projects/prj_t/side-chat',method:'POST',body:{question,quote,history:[]}}]);
	click('close');
	assert.equal(control('chat'),undefined);
	click('toggle');
	assert.match(JSON.stringify(find(render(),'at-side-chat')),/只在旁聊显示的回答/);
	click('explain');
	click('unquote');
	update(control('input'),'还有哪些注意事项？');
	click('send');
	await tick();
	assert.equal(requests[1].body.question,'还有哪些注意事项？');
	assert.ok(!requests[1].body.quote);
	assert.deepEqual(requests[1].body.history,[{question,quote,answer:'只在旁聊显示的回答'}]);
	click('clear');
	assert.doesNotMatch(JSON.stringify(find(render(),'at-side-chat')),/只在旁聊显示的回答/);
	assert.equal(composer().draft,'主对话未发出的草稿');
	assert.doesNotMatch(JSON.stringify(find(render(),'at-panel-main')),/只在旁聊显示的回答/);
	assert.deepEqual(commands,[]);
});

test('旁聊只引用本条消息内的选区，清空会丢弃迟到的回答',async()=>{
	const anchor={},focus={},requests=[];
	let finish;
	const {render,find,tick}=await dispatchHarness({
		sideChat(url,options){
			requests.push(JSON.parse(options.body));
			return new Promise(resolve=>{finish=resolve;});
		},
	});
	const side=name=>find(render(),'at-side-'+name).props;
	const body={contains:node=>node===anchor || node===focus};
	const ownerDocument={getSelection:()=>({anchorNode:anchor,focusNode:focus,toString:()=>'  仅选中这句  '})};
	const button={ownerDocument,closest:()=>({querySelector:()=>body})};
	side('explain').onClick({currentTarget:button});
	const send=side('send').onClick;
	send();
	send();
	assert.equal(requests.length,1);
	assert.equal(requests[0].quote,'仅选中这句');
	side('clear').onClick();
	finish({ok:true,json:async()=>({answer:'已清空的回答'})});
	await tick();
	assert.doesNotMatch(JSON.stringify(find(render(),'at-side-chat')),/已清空的回答|仅选中这句/);
});

test('旁聊失败可重试，切换项目后迟到的回答只回到原项目',async()=>{
	let finish;
	const requests=[];
	const {data,render,find,update,select,tick,idle}=await dispatchHarness({
		sideChat(url,options){
			requests.push(JSON.parse(options.body));
			if(requests.length===1)return {ok:false,status:504,json:async()=>({error:{code:'E_SIDE_CHAT_TIMEOUT'}})};
			return new Promise(resolve=>{finish=resolve;});
		},
	});
	const panel=()=>find(render(),'at-side-chat');
	const input=()=>find(panel(),'at-side-input').props;
	const click=name=>find(render(),'at-side-'+name).props.onClick({preventDefault:idle});
	click('toggle');
	update(input(),'A 项目问题');
	click('send');
	await tick();
	assert.match(JSON.stringify(panel()),/回答超时/);
	assert.equal(input().value,'A 项目问题');
	assert.ok(!find(panel(),'at-side-send').props.disabled);
	click('send');
	assert.deepEqual(requests[1],requests[0]);
	await select(data.projects[1]);
	if(!panel())click('toggle');
	assert.equal(input().value,'');
	update(input(),'B 项目问题');
	finish({ok:true,json:async()=>({answer:'A 项目回答'})});
	await tick();
	assert.equal(input().value,'B 项目问题');
	assert.doesNotMatch(JSON.stringify(panel()),/A 项目/);
	await select(data.projects[0]);
	if(!panel())click('toggle');
	assert.match(JSON.stringify(panel()),/A 项目回答/);
});

test('主对话和任务讨论把现有消息正文交给同一个宿主 Markdown 组件', async () => {
	const frames = {};
	let reads = 0;
	const {data,render,find,tick} = await dispatchHarness({
		browser:{EventSource:class {addEventListener(key,fn){frames[key]=fn;} close(){}}},
		bootstrap(url,current) {
			reads++;
			return {ok:true,json:async()=>structuredClone(current)};
		},
	});
	const main = () => find(render(),'at-panel-main');
	const thread = () => find(render(),'at-tmsgs');
	const bodies = (tree, cls) => byClass(tree,cls).filter(row=>row.type==='div').map(row=>{
		assert.ok(row.props.className.split(' ').includes('at-message-body'));
		assert.equal(find(row,'at-message-body-plain'),undefined);
		const message = find(row,'dsh-markdown');
		assert.equal(message?.props.variant,'compact');
		assert.equal(message?.props.labels.code.copyLabel,'复制');
		assert.equal(message?.props.labels.footnotes,'脚注');
		return message.props.text;
	});
	const oldStream = data.stream.map(entry=>entry.body);
	const oldThread = data.threads.t1.entries.map(entry=>entry.body);
	assert.deepEqual(bodies(main(),'at-msgt'),oldStream);
	find(main(),'at-card').props.onClick({});
	assert.deepEqual(bodies(thread(),'at-tmt'),oldThread);

	const update = '**验收通过**\n\n- 复核 `recognizeStream`';
	data.stream.push({...data.stream[0],id:'s4',seq:4,body:update,taskIds:[]});
	data.threads.t1.entries.push({...data.threads.t1.entries[0],seq:3,body:update});
	data.threads.t1.headSeq = 3;
	data.revision++;
	const previousReads = reads;
	frames.change({data:'{}'});
	await tick();
	assert.equal(reads,previousReads+1);
	assert.deepEqual(bodies(main(),'at-msgt'),[...oldStream,update]);
	assert.deepEqual(bodies(thread(),'at-tmt'),[...oldThread,update]);
});

test('宿主没有 Markdown 组件时仍可读取已有正文', async () => {
	const {data,render,find} = await dispatchHarness({markdown:false});
	const panel = find(render(),'at-panel-main');
	const body = find(panel,'at-message-body-plain');
	assert.equal(body?.children[0],data.stream[0].body);
	assert.equal(find(panel,'dsh-markdown'),undefined);
});

test('成员对话只读打开、向前翻页，按当前成员的回合事件刷新并保留早期记录',async()=>{
	const frames={},reads=[];
	let latest=[{seq:48,role:'user',text:'我提交的原文'},{seq:50,role:'assistant',text:'**当前答复**'}];
	const {render,find,commands,tick}=await dispatchHarness({
		browser:{EventSource:class {addEventListener(key,fn){frames[key]=fn;} close(){}}},
		setup(data){data.agents[0].sessionId='session-a1';},
		history(url){
			reads.push(url);
			const older=url.includes('?before=');
			return {ok:true,json:async()=>({projectId:'prj_t',memberId:'a1',sessionId:'session-a1',
				messages:older?[{seq:8,role:'assistant',text:'上一次的交付'}]:latest,nextBefore:older?null:'session-a1:46'})};
		},
	});
	const chat=()=>find(render(),'at-memberchat');
	const messages=()=>byClass(chat(),'at-msgt').filter(row=>row.type==='div').map(row=>find(row,'dsh-markdown')?.props.text);
	find(render(),'at-agentmain').props.onClick({});
	chat();await tick();
	assert.deepEqual(reads,['/ai-team/api/projects/prj_t/members/a1/history']);
	assert.deepEqual(messages(),['我提交的原文','**当前答复**']);
	assert.equal(find(chat(),'at-attachbtn'),undefined);
	find(chat(),'at-chatolder').props.onClick();await tick();
	assert.ok(reads[1].endsWith('?before=session-a1%3A46'));
	assert.deepEqual(messages(),['上一次的交付','我提交的原文','**当前答复**']);
	frames['member-history']({data:JSON.stringify({memberId:'a2'})});await tick();
	assert.equal(reads.length,2);
	latest=[...latest,{seq:53,role:'assistant',text:'下一条答复'}];
	frames['member-history']({data:JSON.stringify({memberId:'a1'})});await tick();
	assert.deepEqual(messages(),['上一次的交付','我提交的原文','**当前答复**','下一条答复']);
	assert.deepEqual(commands,[]);
});

test('新成员对话只发给所选成员，失败保留正文，同一条重试复用标识，双击只投一次',async()=>{
	let accepted=false;
	const {render,find,commands,tick,update}=await dispatchHarness({
		history:()=>({ok:true,json:async()=>({projectId:'prj_t',memberId:'a1',sessionId:null,messages:[]})}),
		post:async()=>accepted ? {ok:true,json:async()=>({event:{seq:3}})} : {ok:false,json:async()=>({error:{message:'离线'}})},
	});
	find(render(),'at-agentmain').props.onClick({});
	const control=k=>find(find(render(),'at-memberchat'),k).props;
	const body='请先回答我。'+'细节'.repeat(900);
	control('textarea');await tick();
	update(control('textarea'),'长'.repeat(16001));
	assert.equal(control('at-send').disabled,true);
	update(control('textarea'),body);
	const send=control('at-send').onClick;
	send();send();await tick();
	assert.equal(commands.length,1);
	assert.equal(commands[0].type,'member.message');
	assert.deepEqual(commands[0].payload,{memberId:'a1',sessionId:null,body,direct:true});
	assert.equal(control('textarea').value,body);
	assert.match(commands[0].correlationId,/^direct-/);
	accepted=true;
	control('at-send').onClick();await tick();
	assert.equal(commands[1].correlationId,commands[0].correlationId);
	assert.equal(control('textarea').value,'');
	update(control('textarea'),body);
	control('at-send').onClick();await tick();
	assert.notEqual(commands[2].correlationId,commands[1].correlationId);
});

test('项目切换时同编号成员不能打开旧资料或对话，旧回调和迟到的备忘不能影响新成员',async()=>{
	let resume, finishNote;
	const {render,find,commands,tick,update,data}=await dispatchHarness({
		bootstrap(url,state) {
			const next=structuredClone(state);
			const switching=next.project.id==='prj_other';
			if(switching)next.agents[0].name='云帆';
			const response={ok:true,json:async()=>next};
			if(switching && !resume)return new Promise(resolve=>{resume=()=>resolve(response);});
			return response;
		},
		post:cmd=>cmd.type==='member.note' ? new Promise(resolve=>{
			finishNote=()=>resolve({ok:true,json:async()=>({member:{id:'a1',name:'青岚',notes:['旧项目备忘']}})});
		}) : {ok:true,json:async()=>({})},
	});
	const current=key=>find(render(),key);
	const profile=()=>current('at-profile-editor');
	const click=key=>current(key).props.onClick({});
	click('at-agentmain');
	update(find(current('at-memberchat'),'textarea').props,'旧项目草稿');
	const send=find(current('at-memberchat'),'at-send').props.onClick;
	click('at-memberback');
	click('at-agentmore');
	update(find(profile(),'input').props,'青岚归档');
	const save=profile().props.onSubmit;
	update(find(find(profile(),'at-inlineadd'),'input').props,'旧项目备忘');
	find(find(profile(),'at-inlineadd'),'button').props.onClick();
	find(find(profile(),'at-modalactions'),'button').props.onClick();
	const switching=current('ProjectRow').props.onSelect(data.projects[1]);
	await tick();
	assert.equal(typeof resume,'function');
	click('at-agentmore');
	assert.equal(profile(),undefined);
	click('at-agentmain');
	assert.equal(current('at-memberview'),undefined);
	send();
	save({preventDefault(){}});
	resume();
	await switching;
	await tick();
	click('at-agentmore');
	assert.equal(find(profile(),'input').props.value,'云帆');
	finishNote();
	await tick();
	assert.match(find(profile(),'at-modaltitle').children.flat().join(''),/云帆/);
	assert.equal(find(profile(),'at-notesbox'),undefined);
	send();
	save({preventDefault(){}});
	await tick();
	assert.deepEqual(commands.map(c=>c.type),['member.note']);
	update(find(profile(),'input').props,'云帆一号');
	profile().props.onSubmit({preventDefault(){}});
	await tick();
	assert.equal(commands[1].url,'/ai-team/api/projects/prj_other/commands');
	assert.deepEqual(commands[1].payload,{memberId:'a1',name:'云帆一号',reason:'workbench profile'});
});

test('新建项目选团队后仍能直接交办，重试分别复用创建和交办凭据，刷新失败只重新读取',async()=>{
	const next={id:'prj_next',name:'登录验收',workspacePath:'E:/demo'},events=[];
	const ok=body=>({ok:true,json:async()=>body});
	let created=0,posted=0,reads=0,staleReads=0;
	const {render,find,commands,update,tick,idle,open,editor,send,panel}=await dispatchHarness({
		setup(data){data.defaultWorkspace=next.workspacePath;},
		teams:[{id:'default',name:'默认团队',members:[]},{id:'test',name:'验收团队',members:[]}],
		browser:{EventSource:class {
			constructor(){events.push(this);}
			addEventListener(type,fn){this[type]=fn;}
			close(){}
		}},
		post(command){
			if(command.type==='project.create') return ++created===1 ? ok(null) : ok({project:next});
			assert.equal(command.type,'stream.post');
			if(++posted===1) throw new Error('receipt lost');
			return ok({event:{id:'received',seq:8}});
		},
		bootstrap(url,data){
			if(!url.endsWith('project=prj_next')){
				if(reads) staleReads++;
				return ok(data);
			}
			if(++reads===1) return {ok:false,status:503};
			events[0].change({data:'{}'});
			return ok({...data,projects:[...data.projects,next],project:next,stream:[]});
		},
	});
	const form=()=>find(render(),'at-new-project');
	const submit=()=>form().props.onSubmit({preventDefault:idle});
	find(render(),'ProjectList').props.onNewProject();
	await tick();
	update(find(form(),'textarea').props,'登录验收。覆盖历史账号。');
	find(form(),'at-project-summary').children[1].props.onClick();
	update(find(form(),'select').props,'test');
	assert.match(JSON.stringify(form()),/返回交办/);
	assert.match(JSON.stringify(form()),/创建并交办/);
	await Promise.all([submit(),submit()]);
	assert.equal(commands.length,1);
	assert.match(JSON.stringify(form()),/未能确认项目是否已创建/);
	await submit();
	assert.equal(commands.length,3);
	assert.ok(commands[0].correlationId);
	assert.equal(commands[0].correlationId,commands[1].correlationId);
	assert.deepEqual(commands[0].payload,{name:next.name,goal:'登录验收。覆盖历史账号。',workspacePath:next.workspacePath,team:'test'});
	assert.match(commands[2].url,/prj_next\/commands$/);
	assert.match(JSON.stringify(form()),/重新读取项目/);
	assert.equal(find(form(),'textarea'),undefined);
	await submit();
	assert.equal(form(),undefined);
	assert.equal(commands.length,3,'a failed bootstrap must not replay either write');
	assert.equal(staleReads,0,'previous project SSE must not take over the new load');
	assert.equal(find(render(),'ProjectHeader').props.project.id,next.id);
	open();
	assert.equal(editor().value,'登录验收。覆盖历史账号。');
	send().onClick();await tick();
	assert.equal(commands[3].correlationId,commands[2].correlationId);
	assert.deepEqual(commands[3].payload,commands[2].payload);
	assert.ok(find(panel(),'at-quick-receipt'));
});

test('默认团队迟到时仍以原请求补取创建回执，成功交办的来源可从派任务查看',async()=>{
	let resolveTeams,attempt=0;
	const teams=new Promise(resolve=>{resolveTeams=resolve;});
	const next={id:'prj_a',name:'整理材料',workspacePath:'E:/demo'};
	const {render,find,commands,update,tick,idle,open,panel}=await dispatchHarness({
		teams,
		setup(data){data.defaultWorkspace=next.workspacePath;},
		post(command){
			if(!attempt++)throw new Error('connection reset');
			return {ok:true,json:async()=>command.type==='project.create'?{project:next}:{event:{id:'start',seq:1}}};
		},
		bootstrap(url,data){
			const selected=url.endsWith('project=prj_a');
			return {ok:true,json:async()=>selected?{...data,project:next,projects:[...data.projects,next],stream:[{id:'start',seq:1,body:next.name}]}:data};
		},
	});
	find(render(),'ProjectList').props.onNewProject();
	const form=()=>find(render(),'at-new-project');
	update(find(form(),'textarea').props,next.name);
	await form().props.onSubmit({preventDefault:idle});
	resolveTeams([{id:'default',name:'默认团队',members:[]}]);await tick();
	await form().props.onSubmit({preventDefault:idle});
	assert.equal(commands[0].correlationId,commands[1].correlationId);
	assert.equal(commands[2].type,'stream.post');
	open();
	assert.match(JSON.stringify(find(panel(),'at-quick-receipt')),/整理材料/);
});

test('仅创建项目不发送任务，切换后跨项目历史只高亮目标项目的反馈',async()=>{
	const next={id:'prj_only',name:'单独建项',workspacePath:'E:/demo'};
	const {render,find,commands,update,tick}=await dispatchHarness({
		setup(data){data.defaultWorkspace=next.workspacePath;data.inbox=[{...data.inbox[1],projectId:'prj_other'}];},
		post:()=>({ok:true,json:async()=>({project:next})}),
		bootstrap(url,data){
			const project=url.endsWith('project=prj_only') ? next : data.project;
			const stream=[{...data.stream[0],id:'reply-'+project.id,body:'反馈来自 '+project.id}];
			return {ok:true,json:async()=>({...data,project,stream,projects:[...data.projects,next]})};
		}
	});
	find(render(),'ProjectList').props.onNewProject();
	const form=()=>find(render(),'at-new-project');
	update(find(form(),'textarea').props,next.name);
	await find(form(),'at-project-start').children.flat()[0].props.onClick();
	await tick();
	assert.deepEqual(commands.map(cmd=>cmd.type),['project.create']);
	assert.equal(find(render(),'ProjectHeader').props.project.id,next.id);
	byClass(render(),'at-navrow').find(node=>node.props['data-nav']==='inbox').props.onClick();
	find(find(render(),'at-inboxnav'),'at-slices').children.flat().find(node=>node.props['data-inbox']==='history').props.onClick();
	byClass(render(),'at-btn').find(node=>node.children.includes('看项目进展')).props.onClick();
	await tick();
	assert.equal(find(render(),'ProjectHeader').props.project.id,'prj_other');
	assert.match(JSON.stringify(find(render(),'at-msg-highlight')),/反馈来自 prj_other/);
});

test('切换项目后 G I 快捷键从当前项目读取收件箱风险',async()=>{
	const requests=[];
	let keydown;
	const {select, data, render, idle} = await dispatchHarness({
		onKey:fn=>{keydown=fn;}, onRiskRequest:url=>requests.push(url),
	});
	await select(data.projects[1]);
	render();
	for (const key of ['g','i']) keydown({key,preventDefault:idle});
	assert.equal(requests.at(-1),'/ai-team/api/risks?project=prj_other');
});

test('快速查找只读已加载内容，筛选项目、键盘导航、输入法和回车均不误发任务',async()=>{
	const {data,render,find,commands,update,tick,idle,panel,editor}=await dispatchHarness({
		setup(data){
			data.quadrants.q3.count=2;
			data.tasks.unshift({...data.tasks[0],id:'t20',number:20,title:'登录验证码'});
			data.tasks.push({...data.tasks[0],id:'hidden',number:99,tombstone:true});
			data.agents.push({id:'old',name:'离任人员',status:'retired'});
		},
	});
	const dialog=()=>find(render(),'at-find-dialog');
	const input=()=>find(dialog(),'at-find-input').props;
	const rows=()=>find(dialog(),'at-find-results').children.flat().filter(n=>n?.props?.role==='option');
	const ids=()=>Array.from(rows(),n=>n.props['data-find-id']);
	const scope=key=>find(dialog(),'at-mode').children.flat().find(n=>n.props['data-find-kind']===key).props.onClick();
	const type=text=>update(input(),text);
	const key=(key,options={})=>input().onKeyDown({key,preventDefault:idle,stopPropagation:idle,...options});
	const open=()=>{
		find(render(),'at-find-open').props.onClick();
		// 测试模拟器按函数保留所有 hook，显式恢复真实面板每次挂载的默认查询。
		scope('all');
		type('');
	};
	open();
	assert.ok(['action:dispatch','tab:main','tab:board','tab:center','tab:situation','tab:inbox','action:members','team:people','team:presets','team:prompts',
		'project:prj_t','member:a1','task:t2'].every(id=>ids().includes(id)));
	assert.equal(ids().some(id=>['member:old','task:hidden','project:archived'].includes(id)),false);
	scope('project');
	type('  另一个 ');
	assert.deepEqual(ids(),['project:prj_other']);
	key('Escape');
	assert.equal(dialog(),undefined);
	assert.equal(data.project.id,'prj_t');
	open();
	type('不存在的关键词');
	key('Enter');
	assert.ok(dialog());
	type('登录');
	assert.equal(rows().length,2);
	key('ArrowDown');
	assert.equal(input()['aria-activedescendant'],rows()[1].props.id);
	key('ArrowUp');
	assert.equal(rows()[0].props['aria-selected'],true);
	type('#2');
	assert.deepEqual(ids(),['task:t2','task:t20'],'exact task number takes precedence');
	key('Enter',{nativeEvent:{isComposing:true}});
	key('Enter',{ctrlKey:true});
	assert.ok(dialog());
	key('Enter');
	assert.equal(dialog(),undefined);
	assert.equal(find(render(),'TaskDetail').props.task.id,'t2');
	await tick();
	open();
	type('青岚');
	key('Enter');
	assert.equal(find(render(),'MemberView').props.agent.id,'a1');
	open();
	type('总览');
	key('Enter');
	assert.ok(find(render(),'Situation'));
	assert.equal(find(render(),'at-qmeta').children[0].children[0],'待你处理 1 件 · 2 项等待前置任务');
	open();
	type('派任务');
	key('Enter');
	assert.ok(panel());
	assert.equal(editor().value,'');
	assert.equal(commands.length,0);
});

test('快速查找沿用团队、收件箱与项目导航，切换项目时隔离尚未更新的任务和成员',async()=>{
	const {data,render,find,commands,tick}=await dispatchHarness();
	const trigger=()=>find(render(),'at-find-open').props.onClick();
	const rows=()=>find(render(),'at-find-results').children.flat();
	const pick=id=>rows().find(n=>n?.props?.['data-find-id']===id).props.onClick();
	trigger();
	assert.equal(rows().some(row=>row?.props?.['data-find-id']==='team:members'),false);
	pick('action:members');
	assert.ok(find(render(),'ProjectMembersPage'));
	assert.equal(find(render(),'at-team-tabs'),undefined);
	trigger();
	pick('team:prompts');
	const promptDialog=find(find(render(),'PromptEditor'),'dsh-modal');
	assert.ok(byType(promptDialog.props.footer,'button').some(node=>node.children.includes('保存到所有项目')));
	find(render(),'PromptEditor').props.onClose();
	trigger();
	pick('tab:inbox');
	assert.ok(find(render(),'at-inboxlist'));
	trigger();
	const props=find(render(),'QuickFind').props;
	const original=props.data.project;
	props.data.project={id:'mismatch'};
	assert.equal(rows().some(n=>/^(member|task|action):/.test(n?.props?.['data-find-id'])),false);
	props.data.project=original;
	pick('project:prj_other');
	await tick();
	assert.equal(data.project.id,'prj_other');
	assert.equal(find(render(),'at-find-dialog'),undefined);
	assert.equal(commands.length,0);
});

test('hiding the workbench acknowledges pending render frames once and ignores stale project callbacks',async()=>{
	const frames=[],idle=[],acks=[];
	const document=Object.assign(new EventTarget(),{hidden:false,createElement:()=>({dataset:{}}),head:{append(){}},querySelector:()=>null});
	let emit;
	const {render,select,data}=await dispatchHarness({onFrame:id=>acks.push(id),browser:{
		document,requestAnimationFrame:fn=>frames.push(fn),requestIdleCallback:fn=>idle.push(fn),
		EventSource:class {
			addEventListener(type,fn) { if (type==='session-frame') emit=id=>fn({data:id}); }
			close() {}
		},
	}});
	render();
	const paint=()=>{while(frames.length)frames.shift()();};
	emit('waiting-for-idle');
	paint();
	emit('waiting-for-paint');
	assert.deepEqual(acks,[]);
	document.hidden=true;
	document.dispatchEvent(new Event('visibilitychange'));
	emit('already-hidden');
	assert.deepEqual(acks,['waiting-for-idle','waiting-for-paint','already-hidden']);
	document.hidden=false;
	emit('switching-project');
	await select(data.projects[1]);
	emit('visible');
	paint();
	while(idle.length)idle.shift()();
	assert.deepEqual(acks,['waiting-for-idle','waiting-for-paint','already-hidden','visible']);
});

test('concurrency writes a validated value back through DSH with the revision from editing',async()=>{
	const writes=[];
	let revision=13;
	const native={
		getSnapshot:()=>({value:{maxConcurrentAgents:0},writable:true,revision}),
		mutate:async (changes,base)=>{writes.push([changes[0].path[0],changes[0].value,base]);return false;},
	};
	const {render,find,update}=await dispatchHarness({
		setup(data){data.concurrency={running:0,limit:8,available:8,hostLimit:8,queue:[]};},
		get:key=>key==='configForms'?{get:ns=>ns==='ai-team'?native:null}:undefined,
	});
	find(render(),'at-concurrency').props.onClick();
	const form=()=>find(render(),'at-limitform');
	byClass(form(),'at-mode')[0].children[1].props.onClick();
	const {type,required,min,step}=find(form(),'input').props;
	assert.deepEqual([type,required,min,step],['number',true,1,1]);
	const submit=()=>form().props.onSubmit({preventDefault(){}});
	for(const value of ['','0','-1','2.5']) {
		update(find(form(),'input').props,value);
		await submit();
	}
	assert.equal(writes.length,0);
	update(find(form(),'input').props,'4');
	revision++;
	await submit();
	assert.deepEqual(writes,[['maxConcurrentAgents',4,13]]);
	assert.match(JSON.stringify(form().children),/未保存/);
});

test('内存暂缓横幅直达并发设置，三档策略和并发数仅保存变更，共用编辑时的版本',async()=>{
	const writes=[];
	const state={value:{maxConcurrentAgents:0},writable:true,revision:15};
	const native={
		getSnapshot:()=>state,
		mutate:async (changes,base)=>{
			writes.push([Array.from(changes,c=>[c.path[0],c.value]),base]);
			for(const change of changes) state.value[change.path[0]]=change.value;
			state.revision++;
			return true;
		},
	};
	const {render,find,update}=await dispatchHarness({
		setup(data){data.heapPressure=true;data.heapUsage={used:3354,limit:4192,percent:80,recovery:70};data.concurrency={running:0,limit:8,available:8,hostLimit:8,queue:[]};},
		get:key=>key==='configForms'?{get:()=>native}:undefined,
	});
	const form=()=>find(render(),'at-limitform');
	const choose=id=>byType(find(form(),'at-memory-setting'),'button').find(button=>button.props['data-strategy']===id).props;
	const submit=()=>form().props.onSubmit({preventDefault(){}});
	const adjust=find(find(render(),'at-memory-pause'),'button');
	assert.match(JSON.stringify(find(render(),'at-memory-pause')),/V8 堆.*3354 \/ 4192 MiB.*80%.*70%/);
	assert.match(JSON.stringify(adjust),/调整策略/);
	adjust.props.onClick();
	assert.equal(byClass(render(),'at-concurrency-dialog').length,1);
	assert.equal(choose('auto')['aria-pressed'],true);
	assert.match(JSON.stringify(form()),/同一 DSH 下的所有项目/);
	await submit();
	assert.equal(writes.length,0);
	choose('emergency').onClick();
	assert.match(JSON.stringify(form()),/85%.*70%/);
	await submit();
	assert.deepEqual(writes,[[[['memoryStrategy','emergency']],15]]);
	find(render(),'at-concurrency-dialog').props.onClose();
	assert.equal(form(),undefined);
	find(render(),'at-concurrency').props.onClick();
	assert.equal(choose('emergency')['aria-pressed'],true);
	choose('off').onClick();
	assert.match(JSON.stringify(form()),/可能崩溃/);
	byClass(form(),'at-mode')[0].children[1].props.onClick();
	update(find(form(),'input').props,'3');
	await submit();
	assert.deepEqual(writes[1],[[['maxConcurrentAgents',3],['memoryStrategy','off']],16]);
	choose('auto').onClick();
	await submit();
	assert.deepEqual(writes[2],[[['memoryStrategy','auto']],17]);
	assert.equal(state.value.maxConcurrentAgents,3);
});

test('没有并发快照时也能从内存提示调整策略，不显示虚构的并发数',async()=>{
	const {render,find}=await dispatchHarness({
		setup(data){data.heapPressure=true;},
		get:key=>key==='configForms'?{get:()=>({getSnapshot:()=>({value:{maxConcurrentAgents:0},writable:true}),mutate:async()=>true})}:undefined,
	});
	find(render(),'at-members-all').props.onClick();
	find(find(render(),'at-memory-pause'),'button').props.onClick();
	assert.ok(find(render(),'at-memory-setting'));
	assert.equal(find(render(),'at-concurrency-grid'),undefined);
	assert.doesNotMatch(JSON.stringify(find(render(),'at-concurrency-dialog')),/暂无排队成员/);
});

test('同卡返工重提立即失效旧版验收勾选，同版推送保留确认与回复草稿',async()=>{
	let refresh;
	const {data,render,find,commands,tick}=await dispatchHarness({
		setup:data=>Object.assign(data.tasks[1],{qaChecklist:['核对行数'],submission:{summary:'初版'}}),
		bootstrap:(url,data)=>({ok:true,json:async()=>structuredClone(data)}),
		browser:{EventSource:class {
			addEventListener(type,fn){ if(type==='change') refresh=()=>fn({data:'{}'}); }
			close(){}
		}},
	});
	const card=data.tasks[1];
	const push=async patch=>{Object.assign(card,patch);refresh();await tick();return render();};
	find(render(),'TeamPulse').props.onOpen(card);
	render();
	const thread=()=>find(render(),'ThreadPanel').props;
	const mark=()=>{
		const review=find(render(),'AcceptancePanel').props;
		review.onChecked(true);
		review.onCheck(0,true);
	};
	const verify=(tree,marked)=>{
		const review=find(tree,'AcceptancePanel');
		assert.equal(review.props.checked,marked);
		assert.equal(review.props.checks[0].passed,marked);
		assert.equal(find(review,'at-btn-primary').props.disabled,!marked);
		assert.equal(find(tree,'ThreadPanel').props.reply,'保留我的备注');
	};
	thread().onReplyChange('保留我的备注');
	mark();
	verify(await push({replies:5}),true);
	assert.equal(find(await push({revision:6,status:'in_progress',submission:null}),'AcceptancePanel'),undefined);
	verify(await push({revision:7,status:'pending_acceptance',submission:{summary:'修订版'}}),false);
	mark();
	// 多次更新可能被合为一帧，工作台看不到中间的返工状态。
	verify(await push({revision:9,submission:{summary:'再次修订'}}),false);
	mark();
	await thread().onAccept();
	assert.deepEqual(commands.map(c=>[c.type,c.payload.expectedRevision,c.payload.confirmed,c.payload.checks]),
		[['task.accept',9,true,[{item:'核对行数',passed:true}]]]);
});

test('项目操作一键切换本地 Git 自动验收，不覆盖自定义检查，根据当前项目回读开关',async()=>{
	const {data,render,find,tick,commands,select}=await dispatchHarness({
		setup(data){
			Object.assign(data.project,{autoReview:false,integrationCheck:'npm test'});
			Object.assign(data.projects[0],{integrationCheck:'npm test'});
		},
		post:async({payload})=>{
			Object.assign(data.project,payload);
			return {ok:true,json:async()=>({ok:true,project:data.project})};
		},
	});
	const open=()=>{
		find(render(),'at-project-controls').props.onClick();
		return byClass(find(render(),'at-project-dialog'),'at-project-action').find(b=>b.props['aria-description'].includes('天网 PR'));
	};
	const enable=open();
	assert.equal(enable.props['aria-pressed'],false);
	assert.match(enable.props['aria-description'],/独立验收.*合入检查.*本地.*不推送.*空白/);
	enable.props.onClick();
	enable.props.onClick();
	await tick();
	const disable=open();
	assert.equal(disable.props['aria-pressed'],true);
	disable.props.onClick();
	await tick();
	assert.deepEqual(commands.map(c=>[c.url,c.type,c.payload]),[
		['/ai-team/api/projects/prj_t/commands','project.git.update',{autoReview:true}],
		['/ai-team/api/projects/prj_t/commands','project.git.update',{autoReview:false}],
	]);
	assert.equal(data.project.integrationCheck,'npm test');
	await select(data.projects[1]);
	enable.props.onClick();
	await tick();
	assert.equal(commands.length,2,'切换项目后旧按钮失效');
	for (const fixture of [{collaboration:true},{blueprint:{stage:'working',taskId:'t2',manualMinutes:null}}]) {
		const scoped=await dispatchHarness({setup:source=>Object.assign(source,fixture)});
		scoped.find(scoped.render(),'at-project-controls').props.onClick();
		assert.doesNotMatch(JSON.stringify(scoped.find(scoped.render(),'at-project-dialog')),/Git 自动验收/,'天网与试点项目不显示本机开关');
	}
});

test('验收记录已完成但合入失败时，任务详情显示失败原因',async()=>{
	const {render,data,find}=await dispatchHarness({setup(data){
		Object.assign(data.tasks[1],{status:'done', gitIntegration:{state:'integration_failed',error:'a.txt:1: trailing whitespace.'}});
	}});
	find(render(),'TeamPulse').props.onOpen(data.tasks[1]);
	assert.match(JSON.stringify(render()),/a\.txt:1: trailing whitespace\./);
});

test('按工作树创建时的人工验收策略展示处理方式，不提供补 QA 或先放行',async()=>{
	const {render,data,find}=await dispatchHarness({setup(data){
		data.project.autoReview=true;
		data.concurrency={running:1,limit:2,available:1,queue:[]};
		Object.assign(data.tasks[1],{irreversible:false,manualReview:true,needsHumanQa:true,submission:{summary:'待验收'}});
	}});
	find(render(),'at-concurrency').props.onClick();
	assert.equal(find(render(),'at-add-qa'),undefined);
	find(render(),'TeamPulse').props.onOpen(data.tasks[1]);
	const panel=find(render(),'AcceptancePanel');
	assert.equal(find(panel,'at-gaterelease'),undefined);
	assert.match(JSON.stringify(panel),/人工验收.*合入检查/);
	assert.doesNotMatch(JSON.stringify(panel),/补一位验收员|补充符合要求的成员/);
	assert.equal(byType(find(panel,'at-acceptactions'),'button').length,2);
});

test('待验收任务可从真实验收面板填写理由放行后续，不提交验收请求',async()=>{
	const {data,render,find,commands,tick}=await dispatchHarness({
		setup:data=>Object.assign(data.tasks[1],{irreversible:false,needsHumanQa:true,qaChecklist:[],submission:{summary:'待验收'}}),
		bootstrap:(url,data)=>({ok:true,json:async()=>structuredClone(data)}),
		post:async()=>({ok:true,json:async()=>({task:{id:'t2',revision:6}})}),
	});
	find(render(),'TeamPulse').props.onOpen(data.tasks[1]);
	render();
	assert.equal(byClass(render(),'at-gaterelease').length,1);
	byClass(render(),'at-gaterelease')[0].children[0].props.onClick();
	render();
	const form=()=>find(render(),'at-gatereleaseform');
	assert.ok(form(), 'reason form is expanded by the real button');
	find(form(),'textarea').props.onChange({target:{value:'验收环境不可用，先让下游核对接口'}});
	render();
	const confirm=byClass(form(),'at-btn').at(-1);
	assert.equal(confirm.props.disabled,false);
	await confirm.props.onClick();
	await tick();
	assert.deepEqual(commands.map(command=>[command.type,command.payload.taskId,command.payload.expectedRevision,command.payload.reason]),
		[['task.release_gate','t2',5,'验收环境不可用，先让下游核对接口']]);
	assert.equal(commands.some(command=>command.type==='task.accept'),false);
});

test('当前验收人、排队和复验历史各自钻取，验收人进入项目参与者和在手统计',async()=>{
	const {render,find,data}=await dispatchHarness({setup(data){
		data.concurrency={running:2,limit:2,available:0,queue:[]};
		data.agents.push({id:'qa',name:'初雪',status:'idle',qa:true,avatar:{gender:'female'}});
		Object.assign(data.tasks[1],{needsHumanQa:false,reviewTargetId:'qa',reviewTargetName:'初雪',reviewRound:1,reviewerId:'a1'});
		data.tasks.push({id:'t6',number:6,status:'pending_acceptance',title:'导出',reviewQueued:true,qaRequired:true,reviewerId:'a1'});
	}});
	const current=key=>find(render(),key);
	assert.match(JSON.stringify(current('at-member-shortcuts')),/初雪/);
	current('at-tab-center').props.onClick();
	const reviewer=current('at-review-member');
	assert.equal(find(reviewer,'Avatar').props.avatar.gender,'female');
	assert.equal(current('at-review-wait').children[0],'等待验收人');
	assert.equal(current('at-concurrency-wait').children[0],'等待验收人 1');
	assert.equal(current('at-concurrency-queue').children[0],'排队 0');
	reviewer.props.onClick({});
	assert.equal(current('MemberView').props.agent.id,'qa');
	assert.equal(current('at-membertaskmeta').children[0],'验收人');
	current('at-memberviewhead').children[0].props.onClick();
	current('at-members-all').props.onClick();
	const qa=byClass(current('at-roster'),'at-agent').find(row=>find(row,'at-agentname').children[0]==='初雪');
	assert.match(JSON.stringify(find(qa,'at-agent-work')),/在手 1 项/);
	current('at-workspace-back').props.onClick();
	current('at-concurrency').props.onClick();
	const summary=current('at-review-load').props;
	assert.deepEqual([summary['data-reviewers'],summary['data-assigned'],summary['data-waiting']],[1,1,1]);
	byClass(current('at-review-load'),'at-tasklink').find(n=>n.props['data-review']==='reviewAssigned').props.onClick();
	assert.equal(current('at-concurrency-dialog'),undefined);
	assert.equal(current('at-rowtitle').children[0],'#2 数据迁移脚本');
	assert.equal(current('at-review-history').children[0],'返工后待复验');
	assert.equal(current('at-review-wait'),undefined);
	Object.assign(data.tasks.at(-1),{reviewQueued:false,reviewTargetId:'qa',reviewTargetName:'初雪'});
	assert.equal(byClass(render(),'at-review-member').filter(node=>node.type==='button').length,2,'排队的卡分配后自动进入当前筛选');
	current('at-review-history').props.onClick({});
	assert.ok(current('TaskDetail'));
});

test('蓝图按当前分流展示验收人，排队时不会指向第一位 QA',async()=>{
	const {render,find,data}=await dispatchHarness({setup(data){
		data.blueprint={stage:'working',taskId:'t2',manualMinutes:null};
		data.agents[1].qa=true;
		data.agents.push({id:'qa',name:'初雪',status:'idle',qa:true});
		Object.assign(data.tasks[1],{needsHumanQa:false,blueprintRun:true,reviewTargetId:'qa',reviewTargetName:'初雪'});
	}});
	const next=()=>find(render(),'at-blueprint-process-next').children[0];
	assert.match(next(),/初雪/);
	Object.assign(data.tasks[1],{reviewTargetId:null,reviewQueued:true});
	assert.equal(next(),'等待验收人');
});

test('任务详情区分独立工作树提交、共享交单和固定复验版本',async()=>{
	for(const [status,gitIntegration,expected] of [
		['in_progress',{state:'active'},/交单时自动保存为本地提交/],
		['in_progress',null,/完成后可直接交单验收/],
		['pending_acceptance',{state:'submitted',commit:'1234567890abcdef'},/交付版本 1234567890 · 复验/],
	]) {
		const {render,find,data}=await dispatchHarness({setup(data){
			Object.assign(data.tasks[1],{status,gitIntegration,writeScopes:['src']});
		}});
		find(render(),'TeamPulse').props.onOpen(data.tasks[1]);
		assert.match(JSON.stringify(find(render(),'at-taskdetail')),expected);
	}
});

test('已有交单由评审员补位时，任务详情展示实际复验人',async()=>{
	const {render,find,data}=await dispatchHarness({setup(data){
		Object.assign(data.tasks[1],{needsHumanQa:false,irreversible:false,reviewDelegated:true,reviewTargetId:'a1',reviewTargetName:'评审员',submission:{summary:'原交单证据'}});
	}});
	find(render(),'TeamPulse').props.onOpen(data.tasks[1]);
	const panel=find(render(),'AcceptancePanel');
	assert.match(find(panel,'at-elig').children[0],/评审员.*自动接手复验.*原清单/);
});

test('为缺少独立 QA 的卡手动补位，重复点击、回执丢失与切换项目都不会多建或串单',async()=>{
	let complete;
	const {render,find,data,commands,select}=await dispatchHarness({
		setup(data){
			data.concurrency={running:1,limit:1,available:0,queue:[]};
			data.agents.push({id:'mem_extra_qa_1',name:'曾用名',status:'retired'},
				{id:'qa',name:'qa-2',status:'running',qa:true,config:{secret:'不能复制'},sessionId:'other'});
			data.tasks[1].reviewQueued=true;
		},
		post:()=>new Promise(resolve=>{complete=resolve;}),
	});
	const current=key=>find(render(),key);
	const task=data.tasks[1];
	current('at-concurrency').props.onClick();
	assert.equal(current('at-add-qa'),undefined,'不可逆项目操作只走人工确认');
	Object.assign(task,{irreversible:false,blueprintRun:true});
	assert.equal(current('at-add-qa'),undefined,'试点卡不扩编');
	Object.assign(task,{blueprintRun:false,qaRequired:false});
	assert.equal(current('at-add-qa'),undefined,'普通验收不扩编');
	Object.assign(task,{qaRequired:true,reviewQueued:false});
	const hint=current('at-review-hint').children[0];
	assert.match(hint,/QA-3.*永久.*默认模型.*独立会话.*并发上限/);
	assert.equal(commands.length,0);
	const click=current('at-add-qa').props.onClick;
	const pending=click();
	await click();
	assert.equal(current('at-add-qa').props.disabled,true);
	assert.equal(commands.length,1);
	assert.deepEqual(commands[0].payload,{id:'mem_extra_qa_3',name:'QA-3',kind:'agent',role:'独立验收',duty:'qa'});
	assert.equal(commands[0].type,'member.add');
	complete({ok:true,json:async()=>null});
	await pending;
	assert.match(JSON.stringify(current('at-review-load')),/请核对后重试/);
	const retry=current('at-add-qa').props.onClick;
	const result=retry();
	assert.deepEqual(commands[1],commands[0]);
	complete({ok:true,json:async()=>({member:commands[1].payload})});
	await result;
	assert.equal(current('at-add-qa'),undefined);
	assert.match(JSON.stringify(current('at-review-load')),/QA-3 已加入/);
	await select(data.projects[1]);
	await retry();
	assert.equal(commands.length,2,'切项目后不得继续操作旧项目');
});

test('补 QA 回执丢失但最新名册已包含目标成员时，不在同一次操作里追加第二名',async()=>{
	const {render,find,data,commands}=await dispatchHarness({
		setup(data){
			data.concurrency={running:1,limit:1,available:0,queue:[]};
			Object.assign(data.tasks[1],{needsHumanQa:false,reviewQueued:true,irreversible:false});
		},
		post:async command=>{
			data.agents.push({...command.payload,status:'idle',qa:true});
			throw new Error('connection closed');
		},
	});
	const current=key=>find(render(),key);
	current('at-concurrency').props.onClick();
	await current('at-add-qa').props.onClick();
	assert.equal(current('at-add-qa'),undefined);
	assert.match(JSON.stringify(current('at-review-load')),/QA-1 已加入/);
	assert.equal(commands.length,1);
});

test('concurrency preserves zero, distinguishes unknown host limits and ignores late project frames',async()=>{
	const streams=[];
	const initial={running:0,limit:0,hostLimit:0,configuredLimit:null,available:0,queue:[],paused:true,source:'host-live'};
	const {render,find,select,tick,data}=await dispatchHarness({
		setup(data){data.concurrency=initial;},
		browser:{EventSource:class {
			constructor() { streams.push(this); }
			addEventListener(type,fn) { this[type]=payload=>fn({data:JSON.stringify(payload)}); }
			close() {}
		}},
	});
	const button=()=>find(render(),'at-concurrency')?.props;
	assert.match(button().title,/并发 0\/0 · 可用 0 · 排队 0 · 宿主上限 0 · 插件设置 跟随宿主 · 生效上限 0 · 按当前项目的子智能体统计，包含主理人和验收人 · 已暂停/);
	button().onClick();
	const dialog=()=>find(render(),'at-concurrency-dialog');
	assert.match(JSON.stringify(dialog().children),/暂无排队成员/);
	const first=streams.at(-1);
	first.change({});
	first.concurrency({...initial,limit:3,running:3,configuredLimit:3,hostLimit:7,paused:false,queue:[
		{memberId:'a1',reason:'starting',taskId:'t1'},{memberId:'a1',reason:'capacity',taskId:'t1'},
		{memberId:'a2',reason:'stale-tree'},{memberId:'a2',reason:'inbox',taskId:'t2'},
	]});
	await tick();
	assert.deepEqual(['running','limit','available','queued'].map(key=>button()['data-'+key]),[3,3,0,2],
		'an earlier bootstrap response cannot undo a newer live frame');
	assert.match(button().title,/宿主上限 7 · 插件设置 3 · 生效上限 3/);
	const rows=byClass(dialog(),'at-concurrency-row');
	assert.deepEqual(rows.map(row=>row.props['data-member']),['a1','a2']);
	assert.equal(byClass(rows,'at-avatar').length,2);
	assert.equal(byClass(rows,'at-concurrency-task').length,2);
	assert.match(JSON.stringify(rows[1]),/等待旧会话释放 · 等待投递/);
	assert.match(JSON.stringify(rows[1]),/墨渊/);
	find(rows[1],'at-concurrency-member').props.onClick();
	assert.ok(find(render(),'at-memberview'));
	assert.equal(dialog(),undefined);
	find(render(),'at-memberviewhead').children[0].props.onClick();
	button().onClick();
	find(dialog(),'at-concurrency-task').props.onClick();
	assert.equal(find(render(),'ThreadPanel').props.task.id,'t1');
	assert.equal(dialog(),undefined);
	button().onClick();
	data.concurrency={...initial,limit:null,available:null,hostLimit:null,source:'default',paused:false};
	await select(data.projects[1]);
	first.concurrency(initial);
	assert.equal(dialog(),undefined);
	assert.match(button().title,/并发 0\/未知 · 可用 未知 · 排队 0 · 宿主上限 未知/);
	assert.equal(button()['data-available'],'unknown');
	assert.equal(button()['data-limit'],'unknown');
	streams.at(-1).concurrency({running:0});
	assert.equal(button()['data-limit'],'unknown','malformed updates leave the last valid state visible');
	delete data.concurrency;
	await select(data.projects[0]);
	assert.equal(button(),undefined,'legacy host without metrics must not report idle capacity');
});

test('live activity stays visible above backlogs and counts only unfinished member work',async()=>{
	const {render,find}=await dispatchHarness({setup(data){
		for (let n=6;n<=12;n++) data.tasks.push({id:'t'+n,number:n,title:'排队'+n,status:'pending',blockedBy:[],updatedAt:n});
		data.tasks.push({...data.tasks[2],id:'other',status:'cancelled'});
	}});
	const rows=byClass(render(),'at-teampulseno').map(no=>no.children[0]);
	assert.deepEqual(rows,['#1','#2','#12','#11','#10']);
	find(render(),'at-members-all').props.onClick();
	const jobs=byClass(render(),'at-agent-work');
	assert.equal(jobs.length,2);
	for(const job of jobs) assert.match(job.props['aria-label'],/在手 1 项/);
	const history=await dispatchHarness({setup(data){
		data.agents[0].status='running';
		data.tasks=data.tasks.filter(task=>task.status==='done');
	}});
	assert.ok(history.find(history.render(),'at-teampulsehint'));
});

test('当前协作可切换全部或仅工作中，按实时回合更新徽标和排序',async()=>{
	const frames={};
	const {data,render,find,tick}=await dispatchHarness({
		browser:{EventSource:class {addEventListener(key,fn){frames[key]=fn;} close(){}}},
		setup(data){
			data.agents=[
				{id:'a1',name:'青岚',role:'执行',status:'running',working:false,sessionId:'s1'},
				{id:'a2',name:'墨渊',role:'复核',status:'running',working:true,sessionId:'s2'},
				{id:'a3',name:'白砚',role:'验收',status:'failed',working:false,sessionId:'s3'},
				{id:'a4',name:'知微',role:'文档',status:'running',working:false,sessionId:'s4'},
				{id:'a5',name:'旧成员',role:'归档',status:'retired',working:false},
			];
			data.tasks=[
				{id:'t1',number:1,title:'实现',status:'in_progress',ownerId:'a1',assigneeId:'a1',blockedBy:[]},
				{id:'t2',number:2,title:'复核',status:'in_progress',ownerId:'a2',assigneeId:'a2',blockedBy:[]},
				{id:'t3',number:3,title:'复验',status:'in_progress',ownerId:'a3',assigneeId:'a3',blockedBy:[]},
				{id:'t4',number:4,title:'文档',status:'done',ownerId:'a4',assigneeId:'a4',blockedBy:[]},
			];
			data.threads={};
		},
	});
	const rows=()=>byClass(find(render(),'at-member-shortcuts'),'at-agent').filter(row=>row.type==='div');
	const filter=()=>find(render(),'at-memberfilter');
	const filterButton=mode=>byType(filter(),'button').find(button=>button.props['data-member-filter']===mode);
	const choose=mode=>filterButton(mode).props.onClick();
	assert.equal(find(render(),'at-members-head').type,'div');
	const summary=()=>rows().map(row=>{
		const badge=find(row,'at-agentstatus');
		return {
			name:find(row,'at-agentname').children[0],
			key:row.props['data-agent-status'],
			label:byClass(badge,'at-agentstatuslabel')[0]?.children[0],
			badge:badge?.props['data-agent-status'],
			emoji:byClass(badge,'at-agentstatusemoji')[0]?.children[0] ?? '',
			spinner:byClass(badge,'at-agentstatusspin').length,
			dot:byClass(row,'at-dot')[0]?.props.className,
		};
	});
	assert.deepEqual(summary(),[
		{name:'墨渊',key:'running',label:'运行中',badge:'running',emoji:'⚡',spinner:1,dot:'at-dot at-dot-running'},
		{name:'青岚',key:'idle',label:'空闲',badge:'idle',emoji:'',spinner:0,dot:'at-dot at-dot-idle'},
		{name:'白砚',key:'failed',label:'失败',badge:'failed',emoji:'',spinner:0,dot:'at-dot at-dot-failed'},
		{name:'知微',key:'idle',label:'空闲',badge:'idle',emoji:'',spinner:0,dot:'at-dot at-dot-idle'},
	]);
	assert.equal(filterButton('all').props['aria-pressed'],true);
	assert.equal(filterButton('working').props['aria-pressed'],false);
	assert.equal(rows().some(row=>find(row,'at-agentname').children[0]==='旧成员'),false,'全部不包含已退役成员');
	assert.equal(find(rows()[0],'at-agentstatus').type,'button','状态徽标是独立按钮，不嵌套在主按钮里');
	assert.equal(find(find(rows()[0],'at-agentmain'),'at-agentstatus'),undefined);
	assert.match(find(rows()[0],'at-agentmain').props['aria-label'],/运行中/);
	assert.equal(byClass(find(rows()[0],'at-agentconfig'),'at-agentfail').length,0,'实时徽标不重复显示旧的失败文案');

	choose('working');
	assert.equal(filterButton('working').props['aria-pressed'],true);
	assert.equal(filterButton('all').props['aria-pressed'],false);
	assert.deepEqual(summary().map(row=>row.name),['墨渊'],'仅工作中只显示有实时回合的成员');

	data.agents[0].working=true;
	data.agents[1].working=false;
	data.agents[3].working=true;
	frames.change({data:'{}'});
	await tick();
	assert.deepEqual(summary().map(row=>[row.name,row.key,row.label]),[
		['青岚','running','运行中'],['知微','running','运行中'],
	],'开启或结束回合后，仅工作列表无需刷新即可更新');
	assert.equal(summary().filter(row=>row.spinner===1).length,2);

	choose('all');
	assert.deepEqual(summary().map(row=>[row.name,row.key]),[
		['青岚','running'],['知微','running'],['墨渊','idle'],['白砚','failed'],
	],'全部显示所有在职成员，仍把工作中的成员排在前面');
	filterButton('all').props.onClick();
	assert.equal(summary().length,4,'筛选按钮保留状态，重复点击当前视图不丢失成员');

	data.agents[0].working=false;
	data.agents[3].working=false;
	frames.change({data:'{}'});
	await tick();
	assert.deepEqual(summary().map(row=>row.name),['青岚','墨渊','白砚','知微'],'无人在工作时，全部列表仍按原顺序显示空闲与失败成员');

	choose('working');
	assert.deepEqual(summary(),[]);
	assert.match(JSON.stringify(find(render(),'at-memberempty')),/暂无正在工作的成员/);
	choose('all');
	assert.equal(summary().length,4,'从空的工作列表切回全部即可恢复展示');
	const legacy=await dispatchHarness();
	assert.equal(find(legacy.render(),'at-agentstatus').props['data-agent-status'],'running','旧宿主没有 working 字段时沿用原有状态');
});

test('失败徽标直达成员模型设置，可切换模型并重试任务',async()=>{
	const {data,render,find,tick,commands}=await dispatchHarness({
		setup(data){
			Object.assign(data.agents[0],{
				status:'failed',working:false,config:{provider:'old',model:'stopped'},
				lastFailure:{category:'billing',attempt:2,message:'quota exhausted'},
			});
			data.agents[1].working=false;
		},
		async post(command){
			const member=data.agents[0];
			if(command.type==='member.config.update') Object.assign(member,{config:{...member.config,...command.payload.patch}});
			if(command.type==='member.retry') member.status='provisioning';
			if(command.type==='member.activate') { member.status='running'; member.working=true; }
			return {ok:true,json:async()=>({member})};
		},
	});
	const row=byClass(find(render(),'at-member-shortcuts'),'at-agent').find(node=>node.type==='div'&&find(node,'at-agentname').children[0]==='青岚');
	const recover=find(row,'at-agentstatus-action');
	assert.equal(recover.type,'button');
	assert.equal(recover.props['data-agent-status'],'failed');
	assert.match(recover.props['aria-label'],/切换模型或重试任务/);
	assert.equal(find(find(row,'at-agentmain'),'at-agentstatus-action'),undefined,'徽标在主会话按钮之外，点击不会被主按钮接管');
	recover.props.onClick({stopPropagation(){}});
	const profile=()=>find(render(),'at-profile-editor');
	assert.ok(profile(),'失败徽标打开成员资料');
	assert.ok(find(profile(),'at-modelfields'),'直接进入模型设置页');
	assert.match(JSON.stringify(profile()),/账户余额或配额不足/);
	assert.ok(find(profile(),'at-recoverynote'),'失败原因和恢复提示在模型页可见');
	const retry=()=>byClass(profile(),'at-btn-warn').find(node=>node.type==='button');
	assert.match(JSON.stringify(retry()),/重试任务/);

	const selectControl=find(find(profile(),'at-modelfields'),'select');
	assert.equal(selectControl.props.value,'old');
	selectControl.props.onChange({target:{value:'prov'}});
	render();
	assert.equal(find(find(profile(),'at-modelfields'),'select').props.value,'prov');
	profile().props.onSubmit({preventDefault(){}});
	for(let i=0;i<4;i++) await tick();
	assert.equal(profile(),undefined);
	assert.deepEqual(commands.find(command=>command.type==='member.config.update').payload,{
		memberId:'a1',expectedConfigVersion:3,patch:{provider:'prov',model:'m1'},reason:'workbench config',
	});
	assert.equal(data.agents[0].config.model,'m1');

	byClass(find(render(),'at-member-shortcuts'),'at-agentstatus-action')[0].props.onClick({});
	assert.ok(find(profile(),'at-modelfields'),'再次点击失败徽标仍直达模型设置');
	assert.deepEqual(byType(find(profile(),'at-modelfields'),'select').slice(0,2).map(select=>select.props.value),['prov','m1'],'重新读取成员资料时保留刚保存的模型');
	retry().props.onClick();
	for(let i=0;i<4;i++) await tick();
	assert.deepEqual(commands.slice(-2).map(command=>command.type),['member.retry','member.activate']);
	assert.equal(commands.at(-1).payload.memberId,'a1');
	assert.match(commands.at(-1).payload.prompt,/继续未完成的工作/);
});

async function failedModelPanel(post) {
	const harness=await dispatchHarness({
		setup(data){
			Object.assign(data.agents[0],{status:'failed',working:false,config:{provider:'old',model:'stopped',reasoningEffort:'high'}});
			data.agents[1].working=false;
		},
		async post(command){
			const member=harness.data.agents.find(a=>a.id===command.payload.memberId);
			const response=await post?.(command,member);
			if(response) return response;
			if(command.type==='member.config.update') {
				member.config={...member.config,...command.payload.patch};
				member.configVersion++;
			}
			if(command.type==='member.retry') member.status='provisioning';
			if(command.type==='member.activate') member.status='running';
			return {ok:true,json:async()=>({member:structuredClone(member)})};
		},
	});
	const {render,find}=harness;
	const openAgent=i=>byClass(find(render(),'at-member-shortcuts'),'at-agentstatus-action')[i].props.onClick({});
	openAgent(0);
	const profile=()=>find(render(),'at-profile-editor');
	const fields=()=>byType(find(profile(),'at-modelfields'),'select').map(node=>node.props);
	const retry=()=>byClass(profile(),'at-btn-warn').find(node=>node.type==='button');
	return {...harness,profile,fields,retry,openAgent};
}

test('换模型后直接重试只保存一次，清除旧推理档位，依次重试并唤醒原成员', async()=>{
	const {profile,fields,retry,commands,update}=await failedModelPanel();
	update(fields()[0],'prov');
	assert.deepEqual(fields().map(field=>field.value),['prov','m1','']);
	assert.match(JSON.stringify(profile()),/old.*stopped.*prov.*m1/);
	const button=retry();
	assert.match(JSON.stringify(button),/保存.*重试任务/);
	await Promise.all([button.props.onClick(),button.props.onClick()]);
	assert.deepEqual(commands.map(c=>c.type),['member.config.update','member.retry','member.activate']);
	assert.deepEqual(commands[0].payload.patch,{provider:'prov',model:'m1',reasoningEffort:null});
	assert.equal(commands[0].payload.manualRetry,true);
	assert.ok(commands.every(c=>c.payload.memberId==='a1'&&c.url.endsWith('/prj_t/commands')));
	assert.equal(retry(),undefined);
});

test('选回系统默认清除原提供商、模型和旧档位，保存失败不重试，保留草稿',async()=>{
	const {fields,profile,commands,update,retry}=await failedModelPanel(async()=>({ok:false,status:409,json:async()=>({error:{message:'配置已变更'}})}));
	update(fields()[1],'');
	assert.deepEqual(fields().map(field=>field.value),['','','']);
	await retry().props.onClick();
	assert.deepEqual(commands.map(c=>c.type),['member.config.update']);
	assert.deepEqual(commands[0].payload.patch,{provider:'',model:'',reasoningEffort:null});
	assert.match(JSON.stringify(profile()),/配置已变更/);
	assert.deepEqual(fields().map(field=>field.value),['','','']);
	assert.equal(retry().props.disabled,false);
});

test('打开成员后另一处已恢复或换过设置，旧的重试按钮不会覆盖或唤醒',async()=>{
	for(const change of [{status:'running',working:true},{configVersion:4}]) {
		const {data,commands,retry,fields,profile,update}=await failedModelPanel();
		update(fields()[0],'prov');
		const click=retry().props.onClick;
		data.agents[0]={...data.agents[0],...change};
		await click();
		assert.deepEqual(commands,[]);
		assert.match(JSON.stringify(profile()),/重新打开成员资料/);
	}
});

test('等待换模型回执时切换成员或项目，不跟发重试，不修改新资料',async()=>{
	for(const switchProject of [false,true]){
		let resume;
		const wait=new Promise(resolve=>{resume=resolve;});
		const {data,fields,retry,commands,update,select,profile,openAgent}=await failedModelPanel(()=>wait);
		update(fields()[0],'prov');
		const done=retry().props.onClick();
		if(switchProject) await select(data.projects[1]);
		else { openAgent(1); assert.match(JSON.stringify(profile()),/墨渊/); }
		resume();
		await done;
		assert.deepEqual(commands.map(c=>c.type),['member.config.update']);
		if(switchProject) assert.equal(profile(),undefined);
		else {
			assert.match(JSON.stringify(profile()),/墨渊/);
			assert.deepEqual(fields().map(field=>field.value),['','','']);
		}
	}
});

test('旧项目只有模型名时仍可选回系统默认，不误改成员资料',async()=>{
	const {render,find,commands,tick,update}=await dispatchHarness({
		setup(data){data.agents[0].status='failed';},
		post:async()=>({ok:true,json:async()=>({member:{id:'a1',config:{model:''}}})}),
	});
	find(render(),'at-agentstatus-action').props.onClick({});
	const profile=()=>find(render(),'at-profile-editor');
	const model=byType(find(profile(),'at-modelfields'),'select')[1].props;
	assert.equal(model.value,'glm-x');
	assert.equal(model.disabled,false);
	update(model,'');
	profile().props.onSubmit({preventDefault(){}});
	await tick();
	assert.deepEqual(commands.map(c=>[c.type,c.payload.memberId,c.payload.patch]),[['member.config.update','a1',{model:''}]]);
});

test('模型异常仅凭宿主提示展示，关闭同一事件后不打扰，新一轮可再提示，恢复后自动消失',async()=>{
	const {render,find,data,commands}=await dispatchHarness();
	const banner=()=>find(render(),'at-model-alert');
	assert.equal(banner(),undefined,'旧失败记录本身不触发');
	const agent=data.agents[0];
	for (const [kind,label] of [['quota',/配额/],['network',/网络/],['timeout',/模型请求超时/],['auth',/权限/],['unavailable',/不可用/]]) {
		agent.modelAlert={kind,at:100};
		assert.match(JSON.stringify(banner()),label);
		find(banner(),'at-noteclose').props.onClick();
		assert.equal(banner(),undefined);
	}
	agent.modelAlert={kind:'unavailable',at:200};
	assert.ok(banner());
	delete agent.modelAlert;
	assert.equal(banner(),undefined);
	assert.deepEqual(commands,[]);
});

test('异常提示直达原批量配置窗口，只勾本项目报错成员，仅对同一次故障发送切换标志',async()=>{
	const {data,render,find,tick,commands,update}=await dispatchHarness({
		setup(data) {
			data.agents[0].modelAlert={kind:'timeout',at:101};
			data.agents[1].modelAlert={kind:'quota',at:102};
			data.agents.push({id:'a3',name:'青岚',role:'执行',status:'running'},
				{id:'a4',name:'已退役成员',status:'retired',modelAlert:{kind:'auth',at:104}},
				{id:'a5',name:'小五',status:'running',modelAlert:{kind:'timeout',at:105}});
		},
		post:async()=>({ok:true,json:async()=>({ok:true})}),
	});
	find(find(render(),'at-model-alert'),'at-btn-accent').props.onClick();
	const dialog=()=>find(render(),'at-model-picker');
	assert.match(JSON.stringify(dialog()),/下次唤醒时生效.*当前回合和正在执行的工具会继续运行/);
	assert.doesNotMatch(JSON.stringify(dialog()),/已退役成员/);
	const checks=byType(find(dialog(),'at-peoplecheck'),'input');
	assert.deepEqual(checks.map(box=>box.props.checked),[true,true,false,true]);
	checks[2].props.onChange();
	data.agents.at(-1).modelAlert={kind:'timeout',at:205};
	update(find(find(dialog(),'at-modelfields'),'select').props,'prov');
	find(dialog(),'at-btn-primary').props.onClick();
	await tick();
	assert.deepEqual(commands.map(c=>[c.payload.memberId,c.payload.switchNow,c.payload.switchAt]),[
		['a1',true,101],['a2',true,102],['a3',undefined,undefined],
	]);
	assert.ok(commands.every(c=>c.type==='member.config.update'&&c.url.endsWith('/prj_t/commands')));
	assert.equal(commands[0].payload.expectedConfigVersion,3);
});

test('人员池批量切换模型明确清除旧的推理档位，仅写入所选人的项目身份',async()=>{
	const {render,find,tick,commands,update}=await dispatchHarness({post:async()=>({ok:true,json:async()=>({})})});
	find(render(),'at-team-nav').props.onClick();
	await tick();
	find(find(render(),'at-peoplehead'),'at-btn-accent').props.onClick();
	const dialog=()=>find(render(),'at-model-picker');
	update(find(find(dialog(),'at-modelfields'),'select').props,'prov');
	const apply=find(dialog(),'at-btn-primary').props.onClick;
	apply();
	apply();
	await tick();
	assert.equal(commands[0].payload.switchNow,undefined,'普通批量配置不打断运行中的请求');
	assert.deepEqual(commands.map(c=>[c.url,c.type,c.payload.memberId,c.payload.patch]),[
		['/ai-team/api/projects/prj_t/commands','member.config.update','a1',{provider:'prov',model:'m1',reasoningEffort:null}],
	]);
});

test('工作台共用工具栏按页提供主操作，搜索与状态筛选可组合', async()=>{
	const {render,find,update,tick}=await dispatchHarness({browser:{setInterval:()=>1,clearInterval(){}}});
	const open=async(key,cls)=>{
		byClass(render(),'at-tab').find(node=>node.props['data-tab']===key).props.onClick();
		await tick();
		const bars=byClass(render(),'at-workbar');
		assert.equal(bars.length,1,key);
		assert.ok(find(bars[0],cls),cls);
		assert.ok(bars[0].props['aria-label']);
	};
	await open('main','at-message-find');
	const lookup=()=>find(find(render(),'at-workbar-query'),'input');
	update(lookup().props,'高风险');
	assert.equal(byClass(render(),'at-workbar-icon').length,3);
	lookup().props.onKeyDown({key:'Enter',preventDefault(){}});
	assert.ok(JSON.stringify(find(render(),'at-message-find')).includes('1/1'));
	await open('board','at-board-tools');
	update(lookup().props,'#4');
	const board=()=>JSON.stringify(byClass(find(render(),'at-boardwrap'),'at-card'));
	assert.match(board(),/等待迁移验收/);
	assert.doesNotMatch(board(),/根据评审交付/);
	update(find(find(render(),'at-board-tools'),'select').props,'done');
	assert.doesNotMatch(board(),/等待迁移验收/);
	await open('center','at-task-tools');
	await open('situation','at-overview-toolbar');
	await open('sky','at-collab-tools');
});

test('天网临时公网只在点击确认后下载，工具就绪仍需单独开启',async()=>{
	const calls=[];
	const {render,tick}=await dispatchHarness({
		setup(data){data.collaboration=true;},
		browser:{setInterval:()=>1,clearInterval(){}},
		collaboration(input){
			if(input.action==='info')return {hosted:true,addresses:['127.0.0.1'],issues:[],center:{projectId:'prj_t',devices:[]}};
			if(input.action==='peer.connection')return {connected:false};
			calls.push(input);
			if(input.action==='public.tool')return {source:'missing',version:'1.2.3',bytes:1048576};
			if(input.action==='public.install')return {source:'private',version:'1.2.3'};
			return {};
		},
	});
	const settle=async()=>{for(let i=0;i<4;i++){render();await tick();}};
	const button=label=>byType(render(),'button').find(el=>el.props['aria-label']===label);
	byClass(render(),'at-navrow').find(el=>el.props['data-nav']==='collaboration').props.onClick();
	await settle();
	assert.deepEqual(calls,[]);
	button('临时公网 · 已关闭').props.onClick();await settle();
	assert.deepEqual(calls.map(i=>i.action),['public.tool']);
	assert.equal(button('开启临时公网'),undefined);
	button('确认下载 cloudflared 1.2.3 · 1 MiB').props.onClick();await settle();
	assert.deepEqual(calls[1],{projectId:'prj_t',action:'public.install',version:'1.2.3',confirmed:true,provisionProxy:''});
	assert.equal(calls.length,2);
	assert.equal(button('开启临时公网').props.disabled,false);
	button('开启临时公网').props.onClick();await settle();
	assert.equal(calls[2].action,'public.start');
});

test('同一个天网切换枢纽与参与者，分别保留草稿，向指定枢纽发布不自动领取',async()=>{
	let centerId='prj_west';
	const sent=[];
	const {render,find,tick,update,commands}=await dispatchHarness({
		setup(data){data.collaboration=true;},
		browser:{setInterval:()=>1,clearInterval(){}},
		collaboration(input){
			const {action}=input;
			if(action==='info')return {hosted:true,addresses:['127.0.0.1'],issues:[],center:{devices:[]}};
			const target={connected:true,centerId,address:'http://127.0.0.1:1234'};
			if(action==='peer.connection')return target;
			if(action==='peer.status')return {...target,approved:true,name:'对方项目',role:'contributor',issues:[]};
			sent.push(input);
			return {number:2};
		},
	});
	const settle=async()=>{ for(let i=0;i<4;i++){render();await tick();} };
	const current=cls=>find(render(),cls);
	const side=async id=>{byType(render(),'button').find(node=>node.props['data-side']===id).props.onClick();await settle();};
	const draft=()=>find(current('at-collab-compose'),'textarea').props;
	byClass(render(),'at-navrow').find(el=>el.props['data-nav']==='collaboration').props.onClick();
	await settle();
	update(draft(),'只在本机发布');
	await side('peer');
	assert.equal(draft().value,'');
	assert.match(JSON.stringify(current('at-send-target')),/对方项目/);
	assert.doesNotMatch(JSON.stringify(current('at-workbar')),/邀请同事|设备授权|开启临时公网/);
	update(draft(),'补充配送范围');
	await side('hub');
	assert.equal(draft().value,'只在本机发布');
	await side('peer');
	assert.equal(draft().value,'补充配送范围');
	current('at-collab-compose').props.onSubmit({preventDefault(){}});
	await settle();
	assert.deepEqual(sent,[{action:'peer.issue',projectId:'prj_t',centerId,description:'补充配送范围',assist:true,scope:[]}]);
	assert.equal(commands.length,0);
	assert.equal(draft().value,'');
	update(draft(),'不要发送到新枢纽');
	centerId='prj_another';
	byType(current('at-workbar'),'button').find(b=>b.props['aria-label']==='刷新').props.onClick();
	await settle();
	assert.equal(draft().value,'');
	await side('hub');
	assert.equal(draft().value,'只在本机发布');
});

async function collaborationView(collaboration,browser={},options={}) {
	const {render,tick,find,commands,data,select,update}=await dispatchHarness({
		...options,browser:{setInterval:()=>1,clearInterval(){},...browser},collaboration,
	});
	const settle=async()=>{for(let i=0;i<4;i++){render();await tick();}};
	const pane=()=>find(render(),'at-collab');
	const button=label=>byType(pane(),'button').find(node=>node.props['aria-label']===label);
	const click=async label=>{
		const el=button(label);
		assert.ok(el,label);
		assert.ok(!el.props.disabled,label);
		el.props.onClick();await settle();
	};
	byClass(render(),'at-navrow').find(node=>node.props['data-nav']==='collaboration').props.onClick();
	await settle();
	const baseline=async(answer='确定')=>{
		const dialog=find(render(),'WorkbenchDialog');
		assert.match(JSON.stringify(dialog),/旧版中枢.*全部文件/);
		byType(dialog,'button').find(node=>node.children.includes(answer)).props.onClick();
		await settle();
	};
	return {pane,settle,button,click,commands,data,render,find,select,update,baseline};
}

test('天网无会话也能申请加入，旧项目和全局授权须显式转到独立工作区，切回参与项目仍直达天网',async()=>{
	for(const origin of ['join','migrate','saved']){
		const calls=[],activated=[];
		const sky={id:'prj_sky_12',name:'配送参与区',workspacePath:''};
		const access={centerId:'hub',id:'dev',approved:true,address:'http://127.0.0.1:1234',name:'配送'};
		const {pane,click,button,settle,render,data,find,select,update,commands}=await collaborationView(input=>{
			calls.push(input);
			if(input.action==='info') return {addresses:[],issues:[]};
			if(input.action==='peer.connection') {
				if(input.projectId===sky.id)return {...access,connected:true};
				return {connected:false,...(origin==='migrate'?{...access,migrate:true}:origin==='saved'?{saved:{centerId:access.centerId,address:access.address}}:{})};
			}
			if(input.action==='peer.status')return {...access,connected:true,issues:[]};
			if(input.action==='peer.join'||input.action==='peer.isolate')return {projectId:sky.id};
		},{},{
			setup(data){data.agents=[];data.stream=[];data.tasks=[];data.projects.push(sky);},
			onActivate:id=>activated.push(id),
			bootstrap(url,data){
				const id=new URL(url,'http://localhost').searchParams.get('project');
				if(id)data.project=data.projects.find(p=>p.id===id);
				return {ok:true,json:async()=>({...data,participant:data.project.id===sky.id})};
			},
		});
		assert.deepEqual(calls.map(c=>c.action),['info','peer.connection']);
		assert.equal(find(pane(),'at-collab-compose'),undefined);
		if(origin==='join'){
			const form=()=>byType(pane(),'form')[0];
			update(byType(form(),'input')[0].props,access.address);
			update(byType(form(),'input')[1].props,'012345abcdef');
			form().props.onSubmit({preventDefault(){}});
			await settle();
			assert.deepEqual(calls[2],{projectId:'prj_t',action:'peer.join',address:access.address,code:'012345abcdef'});
		}else{
			assert.ok(button('退出协作'));
			await click('转到独立工作区');
			assert.deepEqual(calls[2],{projectId:'prj_t',action:'peer.isolate',centerId:access.centerId});
		}
		assert.equal(data.project.id,sky.id);
		assert.deepEqual(activated,[],'加入和迁移已在宿主激活目标，原项目无需收到命令');
		assert.ok(find(pane(),'at-collab-compose'));
		assert.equal(button('在本机发起协作'),undefined);
		assert.deepEqual(byClass(render(),'at-tab').map(b=>b.props['data-tab']),['sky']);
		assert.equal(find(render(),'at-quick-trigger'),undefined);
		find(render(),'at-project-controls').props.onClick();
		assert.match(JSON.stringify(find(render(),'at-project-dialog')),/归档项目/);
		find(render(),'at-project-dialog').props.onClose();
		await select(data.projects[0]);
		assert.ok(find(render(),'at-quick-trigger'));
		await select(sky);await settle();
		assert.deepEqual(activated,['prj_t',sky.id]);
		assert.ok(find(pane(),'at-collab-compose'));
		assert.ok(calls.slice(3).every(c=>c.projectId===sky.id));
		assert.equal(commands.length,0);
	}
});

test('天网重开参与工作区只读取当前绑定，未批准时不要求工作目录或创建会话',async()=>{
	const calls=[];
	const {render,find,tick,commands}=await dispatchHarness({
		setup(data){
			const sky={id:'prj_sky_12',active:true,name:'配送参与区',workspacePath:''};
			data.projects.push(sky);
			Object.assign(data,{project:sky,participant:true,setupRequired:true,agents:[],stream:[],tasks:[]});
		},
		browser:{setInterval:()=>1,clearInterval(){}},
		collaboration(input){
			calls.push(input);
			if(input.action==='info')return {addresses:[]};
			return {centerId:'hub',address:'http://127.0.0.1:1234',connected:true,id:'dev',approved:false};
		},
	});
	for(let i=0;i<3;i++){render();await tick();}
	assert.deepEqual(calls.map(c=>[c.projectId,c.action]),['info','peer.connection','peer.status'].map(action=>['prj_sky_12',action]));
	assert.match(JSON.stringify(find(render(),'at-collab')),/等待发起人批准/);
	assert.equal(find(render(),'at-modal'),undefined);
	assert.equal(find(render(),'at-quick-trigger'),undefined);
	assert.equal(commands.length,0);
});

test('天网中枢仍可直接作为参与者加入另一枢纽，保留双身份',async()=>{
	const calls=[];
	const {render,pane,update,settle,button,data}=await collaborationView(input=>{
		if(input.action==='info')return {addresses:[],center:{devices:[]},issues:[]};
		if(input.action==='peer.connection')return {connected:false};
		calls.push(input);
		return {centerId:'hub',address:input.address,name:'配送',connected:true,id:'dev',approved:false};
	},{},{setup(data){data.collaboration=true;}});
	byType(render(),'button').find(b=>b.props['data-side']==='peer').props.onClick();await settle();
	const form=()=>byType(pane(),'form')[0];
	update(byType(form(),'input')[0].props,'http://127.0.0.1:1234');
	update(byType(form(),'input')[1].props,'012345abcdef');
	form().props.onSubmit({preventDefault(){}});await settle();
	assert.deepEqual(calls.map(c=>c.action),['peer.join']);
	assert.ok(button('配送'));
	assert.ok(byType(render(),'button').find(b=>b.props['data-side']==='hub'));
	assert.equal(data.project.id,'prj_t');
});

test('天网退出或撤回须确认，离线保留退出入口，通知地址变更时只重试原枢纽',async()=>{
	for(const state of ['approved','pending','offline','legacy']){
		const calls=[];
		const connection={connected:true,centerId:'hub',id:'dev',approved:state!=='pending',address:'http://127.0.0.1:1234',name:'配送'};
		const {pane,click,button,render,find,settle,update}=await collaborationView(input=>{
			if(input.action==='info')return {addresses:[],issues:[]};
			if(input.action==='peer.connection')return state==='legacy'?{...connection,connected:false,migrate:true}:connection;
			if(input.action==='peer.status'){
				if(state==='offline')throw new Error('offline');
				return {...connection,issues:[]};
			}
			calls.push(input);
			return {connected:false,centerId:connection.centerId,reason:'left',pendingLeave:state==='offline' && !input.address};
		});
		const action=state==='pending'?'撤回申请':'退出协作';
		if(state==='offline'){
			assert.match(JSON.stringify(pane()),/同步失败/);
			assert.equal(find(pane(),'at-collab-compose'),undefined);
		}else if(state!=='legacy')await click('配送');
		const answer=async label=>{
			const dialog=find(render(),'WorkbenchDialog');
			assert.match(JSON.stringify(dialog),/本机代码.*PR.*历史记录.*未交单.*待领.*恢复连接/);
			byType(dialog,'button').find(b=>b.children.includes(label)).props.onClick();
			await settle();
		};
		await click(action);
		await answer('取消');
		assert.equal(calls.length,0);
		await click(action);
		await answer('确定');
		assert.deepEqual(calls,[{action:'peer.leave',projectId:'prj_t',centerId:'hub',deviceId:'dev'}]);
		assert.match(JSON.stringify(pane()),/已退出协作.*重新加入/);
		assert.doesNotMatch(JSON.stringify(pane()),/同步失败|发给枢纽|配送/);
		if(state==='offline'){
			assert.equal(button('更新地址并通知').props.disabled,true);
			const address='http://127.0.0.1:1235';
			update(byType(pane(),'input').find(i=>i.props['aria-label']==='任务中心地址').props,address);
			await click('更新地址并通知');
			assert.deepEqual(calls[1],{action:'peer.leave',projectId:'prj_t',centerId:'hub',address});
			assert.equal(button('更新地址并通知'),undefined);
		}
	}
});

test('天网退出通知待送时只看本机状态，送达后停止检查',async()=>{
	const calls=[],timers=new Set();
	const {pane,settle}=await collaborationView(input=>{
		calls.push(input.action);
		if(input.action==='info')return {addresses:[]};
		if(input.action==='peer.connection')return {connected:false,centerId:'hub',reason:'left',pendingLeave:calls.length===2};
	},{setInterval(fn){timers.add(fn);return fn;},clearInterval(fn){timers.delete(fn);}});
	assert.match(JSON.stringify(pane()),/恢复连接后通知枢纽/);
	assert.equal(timers.size,1);
	await [...timers][0]();await settle();
	assert.deepEqual(calls,['info','peer.connection','peer.connection']);
	assert.equal(timers.size,0);
	assert.match(JSON.stringify(pane()),/已退出协作/);
	assert.doesNotMatch(JSON.stringify(pane()),/更新地址并通知/);
});

test('天网移除和过期立即清掉看板与草稿，停止轮询，迟到的旧状态不能覆盖退出',async()=>{
	for(const reason of ['revoked','expired','left']){
		const timers=new Map();
		const connection={connected:true,centerId:'hub',address:'http://127.0.0.1:1234'};
		const participant={...connection,approved:true,issues:[],id:'dev',name:'配送'};
		const ended={connected:false,centerId:'hub',reason};
		let reads=0,finish;
		const {pane,click,render,find,settle,update}=await collaborationView(input=>{
			if(input.action==='info')return {addresses:[]};
			if(input.action==='peer.connection')return reads?ended:connection;
			if(input.action==='peer.leave')return ended;
			if(input.action==='peer.status'){
				if(++reads===1) return participant;
				if(reason==='left')return new Promise(resolve=>{finish=resolve;});
				return ended;
			}
		},{setInterval(fn,ms){timers.set(ms,fn);return ms;},clearInterval(id){timers.delete(id);}});
		update(find(pane(),'textarea').props,'旧问题不应保留');
		const poll=timers.get(30000);
		if(reason==='left'){
			await click('配送');
			const previous=poll();
			await click('退出协作');
			find(find(render(),'WorkbenchDialog'),'at-btn-primary').props.onClick();
			await new Promise(resolve=>setImmediate(resolve));
			finish(participant);
			await previous;
		}else await poll();
		await settle();
		assert.match(JSON.stringify(pane()),{revoked:/枢纽已移除本机/,expired:/授权已过期/,left:/已退出协作/}[reason]);
		assert.doesNotMatch(JSON.stringify(pane()),/同步失败|旧问题不应保留|配送|发给枢纽/);
		assert.equal(timers.size,0);
		await poll();
		await click('刷新');
		assert.equal(reads,2);
		assert.match(JSON.stringify(pane()),/重新加入/);
	}
});

test('天网 HTTP 401 回读本机授权，代理拦截保留退出入口，确认过期才结束连接',async()=>{
	const connection={connected:true,centerId:'hub',id:'dev',approved:true,address:'http://127.0.0.1:1234',name:'配送'};
	let reachable=false,expired=false;
	const actions=[];
	const {pane,button,click,baseline}=await collaborationView(input=>{
		actions.push(input.action);
		if(input.action==='info')return {addresses:[]};
		if(input.action==='peer.connection')return expired?{connected:false,reason:'expired',centerId:'hub'}:connection;
		if(input.action==='peer.status'){
			if(!reachable)throw Object.assign(new Error('HTTP 401'),{status:401});
			return {...connection,issues:[],head:'1'.repeat(40)};
		}
		if(input.action==='peer.initialize'){
			expired=true;
			throw Object.assign(new Error('HTTP 401'),{status:401,action:input.action});
		}
	});
	assert.deepEqual(actions,['info','peer.connection','peer.status','peer.connection']);
	assert.match(JSON.stringify(pane()),/同步失败/);
	assert.ok(button('退出协作'));
	reachable=true;
	await click('刷新');
	await click('提前初始化');
	await baseline();
	assert.deepEqual(actions.slice(-2),['peer.initialize','peer.connection']);
	assert.match(JSON.stringify(pane()),/授权已过期/);
	assert.equal(button('退出协作'),undefined);
	assert.doesNotMatch(JSON.stringify(pane()),/同步失败|已移除/);
});

test('天网从进行中的项目预览共享版本，选择之前不写仓库、不暂停、不占单',async()=>{
	const local={head:'1'.repeat(40),team:'2'.repeat(40),changes:4,date:'2026-12-28',origin:{repo:'team/demo'}};
	const accepted={...local,selected:['verified.txt'],tree:'3'.repeat(40)};
	const remote={...local,remote:{branch:'main',base:local.head,upstream:local.origin}};
	const sent=[];
	const {pane,button,click,commands,data}=await collaborationView(input=>{
		if(input.action==='info') return {hosted:false,workspace:'demo',addresses:['127.0.0.1']};
		if(input.action==='peer.connection') return {connected:false};
		sent.push(input);
		if(input.action==='preview') return {local,accepted,remote}[input.mode];
		if(input.action==='create-center') return {projectId:'prj_other'};
		throw new Error(input.action);
	});
	assert.equal(sent.length,0);
	await click('创建协作项目');
	assert.ok(button('使用上次提交 · 1111111111'));
	assert.ok(button('团队集成版 · 2222222222'));
	assert.match(JSON.stringify(pane()),/4 项变更，默认留在本机/);
	await click('准备已验收成果');
	assert.match(JSON.stringify(pane()),/verified\.txt/);
	assert.ok(button('确认共享并开启'));
	await click('核对上游 · team/demo');
	assert.ok(button('确认通过原仓库交付 · main @ 1111111111'));
	assert.equal(button('确认共享并开启'),undefined);
	await click('取消');
	assert.equal(button('使用上次提交 · 1111111111'),undefined);
	assert.deepEqual(sent.map(c=>c.mode),['local','accepted','remote']);
	await click('创建协作项目');
	await click('团队集成版 · 2222222222');
	assert.deepEqual(sent.at(-1),{action:'create-center',projectId:'prj_t',host:'127.0.0.1',
		selection:{head:local.head,team:local.team,useTeam:true}});
	assert.equal(commands.length,0);
	assert.equal(data.tasks[0].status,'in_progress');
});

test('天网绑定中断后仅支持重新核对及确认，不出现本地访问或发布问题入口',async()=>{
	const sent=[];
	const remote={pending:true,repo:'team/demo',branch:'main',base:'a'.repeat(40)};
	const {render,tick,find}=await dispatchHarness({
		setup(data){data.collaboration=true;},
		browser:{setInterval:()=>1,clearInterval(){}},
		collaboration(input){
			if(input.action==='info')return {hosted:true,remote,addresses:['127.0.0.1'],issues:[],center:{devices:[]}};
			if(input.action==='peer.connection')return {connected:false};
			sent.push(input);
			if(input.action==='preview')return {existing:'prj_t',retry:true,head:remote.base,remote:{...remote,upstream:remote}};
			return {projectId:'prj_t'};
		},
	});
	const settle=async()=>{for(let i=0;i<4;i++){render();await tick();}};
	const pane=()=>find(render(),'at-collab');
	byClass(render(),'at-navrow').find(node=>node.props['data-nav']==='collaboration').props.onClick();
	await settle();
	assert.doesNotMatch(JSON.stringify(pane()),/邀请同事|局域网 ·|临时公网 ·|发布问题/);
	assert.match(JSON.stringify(pane()),/访问入口已关闭/);
	const button=name=>byType(pane(),'button').find(node=>node.props['aria-label']===name);
	button('重新核对上游').props.onClick();await settle();
	assert.deepEqual(sent.map(c=>c.action),['preview']);
	assert.doesNotMatch(JSON.stringify(pane()),/继续使用已有中枢/);
	button('确认上游并开启 · team/demo / main @ aaaaaaaaaa').props.onClick();await settle();
	assert.equal(sent[1].selection.retry,true);
});

test('天网参与者可提前初始化、停止准备、重置与撤销，已经开工的任务始终不变',async()=>{
	const sent=[],timers=new Map();
	const connection={connected:true,centerId:'hub',address:'http://127.0.0.1:12000'};
	const issue={id:'tsk_local',number:9,status:'in_progress',assigneeId:'owner',attemptId:'att_local',title:'完成订单'};
	const participant={...connection,approved:true,issues:[issue],memberId:'owner',head:'1'.repeat(40),
		jobs:[{taskId:issue.id,attemptId:issue.attemptId,projectId:'demo',ready:true}]};
	let block=true,finish;
	const {pane,button,click,commands,settle,baseline}=await collaborationView(async input=>{
		const {action}=input;
		if(action==='info') return {hosted:false,issues:[],addresses:[]};
		if(action==='peer.connection') return connection;
		if(action==='peer.status') return structuredClone(participant);
		sent.push(input);
		if(action==='peer.initialize' && block) return new Promise(resolve=>{finish=resolve;});
		if(action==='peer.progress') return {phase:'downloading',received:1048576,total:2097152,cancellable:true};
		if(action==='peer.cancel') {block=false;finish({});}
		if(action==='peer.reset') participant.previous=participant.workspace.head;
		if(action==='peer.initialize'||action==='peer.reset') participant.workspace={head:participant.head};
		if(action==='peer.undo') {participant.workspace=participant.previous?{head:participant.previous}:null;participant.previous=null;}
		return {};
	},{setTimeout(fn,ms){timers.set(ms,fn);return ms;},clearTimeout(id){timers.delete(id);}});
	assert.ok(button('继续团队任务'));
	assert.equal(sent.length,0);
	await click('提前初始化');
	await baseline('取消');
	assert.equal(sent.length,0);
	await click('提前初始化');
	await baseline();
	await timers.get(350)();
	await settle();
	const stop=byType(pane(),'button').find(node=>node.children.includes('停止准备'));
	assert.ok(stop && !stop.props.disabled);
	const bar=byType(pane(),'progress')[0];
	assert.equal(bar.props.value/bar.props.max,0.5);
	stop.props.onClick();await settle();
	assert.ok(button('提前初始化'));
	await click('提前初始化');
	await baseline();
	assert.match(JSON.stringify(pane()),/1111111111 · 已就绪/);
	participant.head='2'.repeat(40);
	await click('刷新');
	assert.ok(button('准备新版'));
	await click('重置基线');
	await baseline();
	assert.match(JSON.stringify(pane()),/2222222222 · 已就绪/);
	await click('撤销重置');
	assert.match(JSON.stringify(pane()),/1111111111 · 上游已更新/);
	await click('撤销初始化');
	assert.ok(button('提前初始化'));
	assert.ok(button('继续团队任务'));
	assert.equal(commands.length,0);
	assert.deepEqual(sent.map(s=>s.action),['peer.initialize','peer.progress','peer.cancel','peer.initialize','peer.reset','peer.undo','peer.undo']);
	assert.ok(sent.every(s=>s.centerId===connection.centerId && s.projectId==='prj_t'));
});

test('天网远程任务从领取到交付只访问任务分支，未读完不能覆盖，保存重试复用操作号',async()=>{
	const actions=[],head='a'.repeat(40),updated='b'.repeat(40),next='c'.repeat(40);
	const connection={centerId:'center',address:'https://hub.invalid',connected:true,approved:true,id:'device'};
	const issue={id:'wiki',number:4,title:'补充术语表',status:'pending',workspaceMode:'remote'};
	const job={projectId:'prj_peer_wiki',taskId:issue.id,attemptId:'attempt',workspaceMode:'remote',ready:true};
	let current=head,saved=false;
	const {pane,button,click,settle,update,commands}=await collaborationView(input=>{
		const {action,input:request}=input;
		if(action==='info') return {hosted:false,issues:[],addresses:[]};
		if(action==='peer.connection') return connection;
		if(action==='peer.status')return structuredClone({...connection,memberId:'me',issues:[issue],head,workspaceMode:'remote',jobs:issue.attemptId?[job]:[]});
		actions.push(input);
		if(action==='peer.claim'){
			Object.assign(issue,{assigneeId:'me',attemptId:job.attemptId,status:'in_progress'});
			return {projectId:job.projectId,issue};
		}
		if(action==='peer.read'){
			if(request.op==='list')return {head:current,entries:request.path===''?[{type:'directory',name:'docs',path:'docs'}]:
				[{type:'file',name:'words.md',path:'docs/words.md'}]};
			if(request.op==='read')return {head,version:'v1',content:request.offset?'语表':'术',nextOffset:request.offset?null:3};
			if(request.op==='diff')return {head:current,files:['docs/words.md','docs/links.md'],diff:'+ 补充说明'};
		}
		if(action==='peer.write'){
			if(!saved){saved=true;throw new Error('连接中断，保留编辑');}
			current=request.version===null?next:updated;
			return {head:current,version:'v2'};
		}
		if(action==='peer.submit'){issue.status='pending_acceptance';return {issue};}
		throw new Error('意外操作 '+action);
	});
	const dialog=()=>byClass(pane(),'at-remote-files')[0];
	const select=async name=>{
		const node=byType(dialog(),'button').find(b=>b.props.title===name);
		assert.ok(node,name);node.props.onClick();await settle();
	};
	const field=(name,type='textarea')=>byType(dialog(),type).find(el=>el.props['aria-label']===name).props;
	assert.match(JSON.stringify(pane()),/无需下载仓库/);
	assert.equal(button('提前初始化'),undefined);
	assert.equal(actions.length,0);
	await click('领取并打开文件');
	assert.ok(dialog());
	await select('docs');
	await select('docs/words.md');
	assert.ok(field('文件内容').readOnly);
	assert.ok(button('保存').props.disabled);
	await click('继续读取');
	assert.equal(field('文件内容').value,'术语表');
	assert.ok(!field('文件内容').readOnly);
	assert.equal(actions.at(-1).input.offset,3);
	assert.equal(actions.at(-1).input.head,head);
	update(field('文件内容'),'术语表\n补充说明');
	assert.ok(button('查看变更并交付').props.disabled);
	await click('保存');
	assert.match(JSON.stringify(dialog()),/连接中断，保留编辑/);
	assert.equal(field('文件内容').value,'术语表\n补充说明');
	await click('保存');
	const [first,retry]=actions.filter(row=>row.action==='peer.write');
	assert.ok(first.input.operationId);
	assert.deepEqual(retry.input,{op:'write',path:'docs/words.md',version:'v1',head,content:'术语表\n补充说明',operationId:first.input.operationId});
	await click('新建文件');
	assert.equal(field('文件路径','input').value,'docs/');
	update(field('文件路径','input'),'docs/links.md');
	update(field('文件内容'),'链接');
	await click('保存');
	const create=actions.filter(row=>row.action==='peer.write').at(-1).input;
	assert.equal(create.head,updated);
	assert.equal(create.version,null);
	assert.notEqual(create.operationId,first.input.operationId);
	await click('查看变更并交付');
	assert.match(JSON.stringify(dialog()),/补充说明/);
	assert.ok(button('提交 PR').props.disabled);
	update(field('交付说明','input'),'补充术语和链接');
	update(field('验证记录'),'逐项核对两个文件');
	await click('提交 PR');
	assert.equal(actions.at(-1).action,'peer.submit');
	assert.equal(actions.at(-1).head,next);
	assert.equal(actions.at(-1).summary,'补充术语和链接');
	assert.equal(actions.at(-1).verification,'逐项核对两个文件');
	assert.equal(dialog(),undefined);
	assert.equal(button('打开任务文件'),undefined);
	assert.ok(actions.every(action=>action.centerId===connection.centerId && action.taskId===issue.id &&
		(action.action==='peer.claim'||action.localProjectId===job.projectId)));
	assert.equal(commands.length,0);
});

test('天网上游冲突须读过新版并确认每个文件版本，不能夹带旧版本确认',async()=>{
	const connection={centerId:'hub',connected:true,approved:true,id:'device',address:'https://hub.invalid'};
	const issue={id:'task',attemptId:'a1',number:5,status:'in_progress',assigneeId:'me',title:'确定版本',workspaceMode:'remote'};
	const job={taskId:issue.id,attemptId:issue.attemptId,projectId:'local',workspaceMode:'remote',ready:true};
	const head='1'.repeat(40),upstream='2'.repeat(40),sent=[];
	const {pane,click,button,update}=await collaborationView(input=>{
		if(input.action==='info')return {hosted:false,issues:[],addresses:[]};
		if(input.action==='peer.connection')return connection;
		if(input.action==='peer.status')return structuredClone({...connection,issues:[issue],memberId:'me',jobs:[job],workspaceMode:'remote'});
		sent.push(input);
		if(input.action==='peer.read'){
			const {op,path,source}=input.input;
			if(op==='list')return {head,entries:[]};
			if(op==='diff')return {head,files:['a.md','b.md'],diff:'+ 决定'};
			if(op==='read')return {head:source?upstream:head,content:source?'新版':'本次',version:(source?'v2':'v1')+path,nextOffset:null};
		}
		if(input.action==='peer.submit'){
			if(!input.resolveBase){
				Object.assign(job,{conflicts:['a.md','b.md'],conflictBase:upstream});
				throw Object.assign(new Error('上游有冲突'),{status:409});
			}
			issue.status='pending_acceptance';
			return {issue};
		}
		throw new Error('意外操作 '+input.action);
	});
	await click('打开任务文件');
	await click('查看变更并交付');
	for(const [kind,name] of [['input','交付说明'],['textarea','验证记录']]){
		update(byType(pane(),kind).find(node=>node.props['aria-label']===name).props,name);
	}
	await click('提交 PR');
	assert.match(JSON.stringify(pane()),/上游有冲突/);
	for(const path of ['a.md','b.md']){
		await click(path);
		assert.equal(button('已核对，采用当前文件'),undefined);
		await click('对照上游');
		assert.equal(sent.at(-1).input.head,upstream);
		assert.equal(sent.at(-1).input.source,'upstream');
		assert.equal(sent.at(-1).input.path,path);
		await click('已核对，采用当前文件');
		if(path==='a.md'){
			await click('查看变更并交付');
			assert.ok(button('提交 PR').props.disabled);
			await click('返回编辑');
		}
	}
	await click('查看变更并交付');
	await click('提交 PR');
	assert.equal(sent.at(-1).resolveBase,upstream);
	assert.deepEqual(sent.at(-1).resolutions,[{path:'a.md',version:'v1a.md'},{path:'b.md',version:'v1b.md'}]);
});

test('天网远程大目录和搜索按版本翻页，含中文的大文件通过分块保存',async()=>{
	const {createHash}=await import('node:crypto');
	const hash=bytes=>createHash('sha256').update(bytes).digest();
	const text='雨'.repeat(400_000);
	const connection={centerId:'hub',connected:true,approved:true,id:'device',address:'https://hub.invalid'};
	const issue={id:'task',attemptId:'a1',number:5,status:'in_progress',assigneeId:'me',title:'补充附件',workspaceMode:'remote'};
	const job={taskId:issue.id,attemptId:issue.attemptId,projectId:'local',workspaceMode:'remote',ready:true};
	const head='1'.repeat(40),calls=[],blocks=[];
	const {pane,click,button,update}=await collaborationView(input=>{
		if(input.action==='info')return {hosted:false,issues:[],addresses:[]};
		if(input.action==='peer.connection')return connection;
		if(input.action==='peer.status')return {...connection,issues:[issue],memberId:'me',jobs:[job],workspaceMode:'remote'};
		const value=input.input;
		calls.push(value);
		if(value.op==='list')return {head,entries:[{name:'a.md',path:'a.md',type:'file'}],nextOffset:value.offset?null:1};
		if(value.op==='search')return {head,matches:[{path:'a.md',line:value.offset?2:1}],nextOffset:value.offset?null:1};
		if(value.op==='write'){
			const part=Buffer.from(value.content,'base64');
			blocks.push(part);
			const nextOffset=value.offset+part.length;
			return nextOffset<value.size?{pending:true,nextOffset}:{version:'new',head:'2'.repeat(40)};
		}
		throw new Error('不支持的操作');
	},{TextEncoder,btoa,crypto:{subtle:{digest:async(algorithm,bytes)=>hash(bytes)}}});
	await click('打开任务文件');
	await click('继续查看');
	assert.deepEqual(calls.at(-1),{path:'',offset:1,head,op:'list'});
	assert.equal(button('继续查看'),undefined);
	const field=(kind,name)=>byType(pane(),kind).find(node=>node.props['aria-label']===name).props;
	update(field('input','搜索文件内容'),'示例');
	await click('搜索');
	await click('继续查看');
	assert.deepEqual(calls.at(-1),{path:'',offset:1,head,op:'search',query:'示例'});
	await click('新建文件');
	update(field('input','文件路径'),'b.md');
	update(field('textarea','文件内容'),text);
	await click('保存');
	assert.equal(blocks.length,2);
	assert.equal(Buffer.concat(blocks).toString(),text);
	const writes=calls.filter(row=>row.op==='write');
	assert.equal(writes.at(-1).sha256,hash(text).toString('hex'));
	assert.equal(writes.at(-1).operationId,writes.at(-2).operationId);
	assert.ok(writes.every(row=>JSON.stringify(row).length<2*1024*1024));
	assert.ok(button('保存').props.disabled);
});

test('天网远程工作区仅在人主动选择后调用受限团队，授权撤回时清空文件编辑器',async()=>{
	const connection={centerId:'hub',connected:true,approved:true,id:'device',address:'https://hub.invalid'};
	const issue={id:'task',attemptId:'a1',number:5,status:'in_progress',assigneeId:'me',title:'写说明',workspaceMode:'remote'};
	const job={taskId:issue.id,attemptId:issue.attemptId,projectId:'local',workspaceMode:'remote',ready:true};
	const calls=[];
	let revoked=false,poll;
	const {pane,button,click,update,settle,commands}=await collaborationView(input=>{
		if(input.action==='info')return {hosted:false,issues:[],addresses:[]};
		if(input.action==='peer.connection')return connection;
		if(input.action==='peer.status')return revoked?{connected:false,reason:'revoked'}:
			{...connection,issues:[issue],memberId:'me',jobs:[job],workspaceMode:'remote'};
		calls.push(input);
		if(input.action==='peer.team')throw Object.assign(new Error('无法启动受限团队，请直接打开远程文件'),{status:409});
		if(input.action==='peer.read')return {head:'h1',entries:[]};
		throw new Error('不应调用 '+input.action);
	},{setInterval(fn,delay){if(delay===30000)poll=fn;return 1;}});
	assert.equal(calls.length,0);
	await click('交给本机团队');
	assert.deepEqual(calls.map(row=>[row.action,row.centerId,row.localProjectId,row.taskId]),[['peer.team','hub','local','task']]);
	assert.match(JSON.stringify(pane()),/无法启动受限团队/);
	assert.equal(commands.length,0);
	await click('打开任务文件');
	await click('新建文件');
	update(byType(pane(),'textarea').find(el=>el.props['aria-label']==='文件内容').props,'临时说明');
	assert.match(JSON.stringify(pane()),/临时说明/);
	revoked=true;await poll();await settle();
	assert.doesNotMatch(JSON.stringify(pane()),/临时说明|写说明/);
	assert.equal(button('保存'),undefined);
	assert.match(JSON.stringify(pane()),/枢纽已移除本机/);
});

test('天网撤销只针对本次保存，草稿、上游、交单或认领变化后不再可用',async()=>{
	const connection={centerId:'hub',connected:true,approved:true,id:'device',address:'https://hub.invalid'};
	const issue={id:'task',attemptId:'a1',revision:1,number:5,status:'in_progress',assigneeId:'me',title:'写说明',workspaceMode:'remote',upstream:'1'.repeat(40)};
	const job={taskId:issue.id,attemptId:issue.attemptId,projectId:'local',workspaceMode:'remote',ready:true};
	const sent=[];
	let head=issue.upstream,poll;
	const {pane,click,button,update,settle}=await collaborationView(({action,input,...target})=>{
		if(action==='info')return {hosted:false,issues:[],addresses:[]};
		if(action==='peer.connection')return connection;
		if(action==='peer.status')return structuredClone({...connection,issues:[issue],memberId:'me',jobs:[job],workspaceMode:'remote'});
		if(action==='peer.read')return {head,entries:[]};
		if(action==='peer.write'){
			sent.push({...target,...input});
			head=String(sent.length+1).repeat(40);
			return {head,version:'file-v1',operationId:input.operationId};
		}
		throw new Error('不应调用 '+action);
	},{setInterval(fn,delay){if(delay===30000)poll=fn;return 1;}});
	const save=async()=>{
		await click('新建文件');
		update(byType(pane(),'input').find(e=>e.props['aria-label']==='文件路径').props,'note.md');
		update(byType(pane(),'textarea').find(e=>e.props['aria-label']==='文件内容').props,'保存说明');
		await click('保存');
		assert.ok(!button('撤销本次保存').props.disabled);
	};
	await click('打开任务文件');
	await save();
	const expected=head;
	await click('撤销本次保存');
	assert.equal(sent[1].op,'undo');
	assert.equal(sent[1].head,expected);
	assert.equal(sent[1].upstream,issue.upstream);
	assert.equal(sent[1].revision,issue.revision);
	assert.equal(sent[1].undoOperationId,sent[0].operationId);
	assert.notEqual(sent[1].operationId,sent[0].operationId);
	assert.equal(sent[1].localProjectId,job.projectId);
	assert.equal(sent[1].taskId,issue.id);
	assert.equal(button('撤销本次保存'),undefined);
	await save();
	issue.upstream='9'.repeat(40);await poll();await settle();
	assert.ok(button('撤销本次保存').props.disabled);
	issue.status='pending_acceptance';issue.revision++;await poll();await settle();
	assert.equal(button('撤销本次保存'),undefined);
	issue.attemptId=job.attemptId='a2';issue.status='in_progress';await poll();await settle();
	await click('打开任务文件');
	assert.equal(button('撤销本次保存'),undefined);
	assert.equal(sent.length,3);
});

test('本地天网仅在旧中枢关闭两种入口并处理在途任务后可确认升级，原生仓库不显示升级动作',async()=>{
	const center={projectId:'prj_t',devices:[],url:'http://127.0.0.1:1234'};
	const status={hosted:true,addresses:['127.0.0.1'],issues:[],center};
	const calls=[];
	const {button,click,find,render,settle,pane}=await collaborationView(input=>{
		if(input.action==='info')return structuredClone(status);
		if(input.action==='peer.connection')return {connected:false};
		calls.push(input);
		if(input.action==='upgrade-workspace')center.workspaceMode='remote';
		return {};
	},{},{setup(data){data.collaboration=true;}});
	const label='切换至远程工作区';
	assert.equal(button(label),undefined);
	center.url='';center.publicUrl='https://gateway.invalid';await click('刷新');
	assert.equal(button(label),undefined);
	center.publicUrl='';
	for(const provider of ['gitlab','github']){
		status.remote={provider};await click('刷新');assert.equal(button(label),undefined);
	}
	status.remote=null;
	for(const stage of ['in_progress','pending_acceptance']){
		status.issues=[{id:'i',title:'文档',number:7,status:stage}];
		await click('刷新');
		assert.ok(button(label).props.disabled);
	}
	status.issues=[];await click('刷新');
	for(const answer of ['取消','确定']){
		await click(label);
		const dialog=find(render(),'WorkbenchDialog');
		assert.match(JSON.stringify(dialog),/已授权设备.*旧客户端.*更新插件/);
		assert.equal(calls.length,0);
		byType(dialog,'button').find(node=>node.children.includes(answer)).props.onClick();
		await settle();
	}
	assert.deepEqual(calls,[{action:'upgrade-workspace',projectId:'prj_t',confirmed:true}]);
	assert.equal(button(label),undefined);
	assert.match(JSON.stringify(pane()),/参与者按需读取本机仓库/);
});

test('连接旧天网首次领取整版基线需要确认，取消不发起下载和派发',async()=>{
	const calls=[];
	const connection={centerId:'hub',connected:true,approved:true,id:'device',address:'https://hub.invalid'};
	const issue={id:'task',number:5,status:'pending',title:'补充附件'};
	const {click,baseline,commands}=await collaborationView(input=>{
		if(input.action==='info')return {hosted:false,issues:[],addresses:[]};
		if(input.action==='peer.connection')return connection;
		if(input.action==='peer.status')return {...connection,issues:[issue],memberId:'me',head:'old'};
		calls.push(input.action);
		throw new Error('操作未执行');
	});
	await click('领取并交给本机团队');
	await baseline('取消');
	assert.equal(calls.length,0);
	assert.equal(commands.length,0);
	await click('领取并交给本机团队');
	await baseline();
	assert.deepEqual(calls,['peer.claim']);
});

test('天网原生变更指向真实仓库，外发前让参与者确认，上游变动只提供同步',async()=>{
	const remote={provider:'gitlab',repo:'team/app',branch:'main',repoId:1,base:'1'.repeat(40)};
	const issue={id:'tsk_remote',number:8,status:'pending_acceptance',title:'核对订单',remote,attemptId:'att_test',
		assigneeId:'owner',native:{number:12,url:'https://malicious.invalid',state:'open'}};
	const actions=[];
	const connection={connected:true,centerId:'hub',address:'http://127.0.0.1:12000'};
	const preview={...remote,mode:'fork',source:'me/app',sourceId:2,commit:'3'.repeat(40),localBase:remote.base};
	const {render,tick,find}=await dispatchHarness({
		browser:{setInterval:()=>1,clearInterval(){}},
		collaboration(input){
			const {action}=input;
			if(action==='info')return {hosted:false,issues:[],addresses:[]};
			if(action==='peer.connection')return connection;
			if(action==='peer.status')return {...connection,approved:true,issues:[issue],remote,memberId:'owner',
				jobs:[{taskId:issue.id,attemptId:issue.attemptId,ready:true}]};
			actions.push(input);
			if(action==='peer.nativeInspect')return preview;
			return {};
		},
	});
	const settle=async()=>{for(let i=0;i<4;i++){render();await tick();}};
	byClass(render(),'at-navrow').find(el=>el.props['data-nav']==='collaboration').props.onClick();
	await settle();
	const card=()=>find(render(),'at-collab-issue');
	const button=name=>byType(card(),'button').find(el=>el.props['aria-label']===name);
	assert.equal(byType(card(),'a')[0].props.href,'https://gitlab.com/team/app/-/merge_requests/12');
	assert.equal(button('查看 PR'),undefined);
	assert.equal(actions.length,0);
	button('更新 MR').props.onClick();await settle();
	assert.match(JSON.stringify(card()),/Fork · me\/app → team\/app/);
	assert.deepEqual(actions.map(entry=>entry.action),['peer.nativeInspect']);
	button('确认推送').props.onClick();await settle();
	assert.equal(actions[1].action,'peer.nativeSubmit');
	assert.equal(actions[1].confirmed,true);
	assert.equal(actions[1].commit,preview.commit);
	preview.base='2'.repeat(40);
	button('更新 MR').props.onClick();await settle();
	assert.equal(button('确认推送'),undefined);
	button('确认同步').props.onClick();await settle();
	assert.equal(actions.at(-1).action,'peer.nativeSync');
});

test('天网同步前不接受过期 PR，合入固定参与方提交和评审版本，排队中不显示已完成',async()=>{
	const sent=[];
	const task={id:'sample',number:2,revision:6,attemptId:'attempt2',title:'提交运费示例',body:'核对运费规则',
		status:'pending_acceptance',summary:'配送示例已更新',checklist:[],needsUpdate:true,
		base:'1'.repeat(40),upstream:'2'.repeat(40),pr:{commit:'3'.repeat(40),base:'1'.repeat(40),state:'submitted',
			checks:[{kind:'check_passed',note:'git diff --check 通过'},{kind:'participant',note:'本地已验收'}]}};
	const {render,tick,find}=await dispatchHarness({
		setup(data){data.collaboration=true;},browser:{setInterval:()=>1,clearInterval(){}},
		collaboration(input){
			if(input.action==='info')return {hosted:true,addresses:['127.0.0.1'],issues:[task],center:{devices:[]}};
			if(input.action==='peer.connection')return {connected:false};
			if(input.action==='compare')return {files:[],patch:''};
			sent.push(input);
			if(input.action==='review')task.pr.checks.push({kind:'approved'});
			if(input.action==='merge')task.pr.state='queued';
			return task;
		},
	});
	const settle=async()=>{for(let i=0;i<4;i++){render();await tick();}};
	const button=name=>byType(render(),'button').find(node=>node.props['aria-label']===name);
	byClass(render(),'at-navrow').find(row=>row.props['data-nav']==='collaboration').props.onClick();
	await settle();
	assert.match(JSON.stringify(find(render(),'at-collab-issue')),/需同步上游/);
	button('查看 PR').props.onClick();
	await settle();
	assert.equal(button('批准此提交'),undefined);
	find(render(),'at-pr-dialog').props.onClose();
	task.needsUpdate=false; task.base=task.pr.base=task.upstream; task.pr.commit='4'.repeat(40); task.revision++;
	byType(find(render(),'at-workbar'),'button').find(b=>b.props['aria-label']==='刷新').props.onClick();
	await settle();
	button('查看 PR').props.onClick();
	await settle();
	button('批准此提交').props.onClick();
	await settle();
	button('合入此提交').props.onClick();
	await settle();
	assert.deepEqual(sent.map(x=>[x.action,x.attemptId,x.revision,x.commit]),[
		['review',task.attemptId,7,task.pr.commit],['merge',task.attemptId,7,task.pr.commit]]);
	assert.match(JSON.stringify(find(render(),'at-collab-issue')),/合入检查中/);
});

test('天网纯调研分开验收报告和代码，独立勾选清单并固定本次交付',async()=>{
	const sent=[];
	const task={id:'sample',number:1,revision:4,attemptId:'report_1',title:'对照实验',body:'比较两组结果',type:'report',
		status:'pending_acceptance',summary:'两组均通过',report:{body:'两组均通过',evidence:['测量记录第 7 页'],checks:[]},checklist:['核对来源']};
	const {render,tick,find,update}=await dispatchHarness({
		setup(data){data.collaboration=true;},browser:{setInterval:()=>1,clearInterval(){}},
		collaboration(input){
			if(input.action==='info')return {hosted:true,addresses:['127.0.0.1'],issues:[task],center:{devices:[]}};
			if(input.action==='peer.connection')return {connected:false};
			sent.push(input);
			if(input.action==='review')return {...task,status:'done',report:{...task.report,checks:[{kind:'approved'}]}};
			return {number:2};
		},
	});
	const settle=async()=>{for(let i=0;i<4;i++){render();await tick();}};
	const button=name=>byType(render(),'button').find(node=>node.props['aria-label']===name);
	byClass(render(),'at-navrow').find(row=>row.props['data-nav']==='collaboration').props.onClick();
	await settle();
	button('代码任务').props.onClick();
	update(find(find(render(),'at-collab-compose'),'textarea').props,'调研出错原因');
	find(render(),'at-collab-compose').props.onSubmit({preventDefault(){}});
	await settle();
	assert.equal(sent[0].type,'report');
	button('查看报告').props.onClick();
	await settle();
	assert.match(JSON.stringify(find(render(),'at-pr-info')),/测量记录第 7 页/);
	assert.equal(button('验收报告'),undefined);
	find(find(render(),'at-pr-criteria'),'input').props.onChange({target:{checked:true}});
	button('验收报告').props.onClick();
	await settle();
	assert.equal(sent[1].action,'review');
	assert.equal(sent[1].attemptId,task.attemptId);
	assert.equal(sent[1].revision,task.revision);
	assert.deepEqual(sent[1].checks,[{item:'核对来源',passed:true}]);
	assert.equal(button('合入此提交'),undefined);
	assert.equal(sent.length,2);
});

test('天网区分本机枢纽与参与者，查询只高亮字面命中，不发起模型或公网请求',async()=>{
	for(const hub of [true,false]){
		const calls=[];
		const issues=[{id:'demo',number:4,status:'pending',title:'补充运费示例',body:'核对 80 元',scope:['orders.csv']}];
		const people=[{id:'team',name:'配送开发组',issues:['demo'],points:10,delivered:1,reviewed:0,relays:0,active:0,pending:0}];
		const {render,find,tick,update}=await dispatchHarness({
			setup(data){data.collaboration=hub;},
			browser:{setInterval:()=>1,clearInterval(){}},
			collaboration({action}){
				calls.push(action);
				if(action==='info')return {hosted:hub,addresses:['127.0.0.1'],issues,people,center:hub?{url:'http://127.0.0.1:1234',devices:[]}:null};
				if(action==='peer.connection')return {connected:true,address:'http://127.0.0.1:1234'};
				if(action==='peer.status')return {connected:true,approved:true,role:'contributor',issues,people,address:'http://127.0.0.1:1234'};
				throw new Error(action);
			},
		});
		byClass(render(),'at-navrow').find(el=>el.props['data-nav']==='collaboration').props.onClick();
		for(let i=0;i<4;i++){render();await tick();}
		const current=cls=>find(render(),cls);
		assert.match(JSON.stringify(current('at-sky-id')),hub?/中心枢纽/:/参与者/);
		assert.equal(current('at-collab-tools').props['data-state'],'active');
		const query=value=>update(find(current('at-collab-search'),'input').props,value);
		query('[.*');
		assert.equal(current('at-collab-issue'),undefined);
		query('Orders.csv');
		assert.equal(current('at-found').children[0],'orders.csv');
		const switchView=i=>byType(current('at-sky-views'),'button')[i].props.onClick();
		switchView(1);
		assert.equal(find(current('at-sky-list'),'at-found').children[0],'orders.csv');
		switchView(2);
		assert.equal(byType(current('at-sky-ranks'),'meter')[0].props.value,10);
		find(current('at-sky-ranks'),'at-tasklink').props.onClick();
		assert.match(JSON.stringify(current('at-sky-list')),/配送开发组 · 1 个相关问题/);
		switchView(0);
		assert.ok(current('at-collab-board'));
		assert.ok(calls.every(action=>['info','peer.connection','peer.status'].includes(action)));
	}
});

test('workspace keeps one full member roster, team tabs and a project return path',async()=>{
	const {render,find,tick,update}=await dispatchHarness({setup(data){
		for (let n=3;n<=8;n++) data.agents.push({id:'a'+n,name:'协作者'+n,role:'设计',status:n===8?'retired':'running'});
	}});
	const current=cls=>find(render(),cls);
	const navRows = byClass(render(),'at-navrow');
	assert.deepEqual(navRows.map(node=>node.props['data-nav']),['inbox','team','collaboration','website']);
	const collaboration = navRows.find(node=>node.props['data-nav']==='collaboration');
	assert.equal(collaboration.type,'button');
	assert.match(JSON.stringify(collaboration), /天网/);
	const website = navRows.find(node=>node.props['data-nav']==='website');
	assert.equal(website.type,'a');
	assert.equal(website.props.href,'https://suifei.github.io/dsh-ai-team/index.html');
	assert.equal(website.props.target,'_blank');
	assert.equal(website.props.rel,'noopener noreferrer');
	assert.equal(current('at-pending').children[0],'未读 · 1');
	assert.equal(byClass(current('at-member-shortcuts'),'at-agent').length,7,'默认全部显示所有在职成员');
	const memberFilter=mode=>byType(current('at-memberfilter'),'button').find(button=>button.props['data-member-filter']===mode);
	memberFilter('working').props.onClick();
	assert.equal(byClass(current('at-member-shortcuts'),'at-agent').length,6,'只显示当前运行中的成员');
	memberFilter('all').props.onClick();
	assert.equal(byClass(current('at-member-shortcuts'),'at-agent').length,7);
	assert.equal(current('at-roster'),undefined);
	assert.equal(current('at-talented'),undefined);
	assert.equal(current('at-mobilepop'),undefined);
	const menu=current('at-mobile').props, node={open:true};
	menu.onToggle({currentTarget:node,target:node});
	assert.equal(find(current('at-mobilepop'),'at-members-all').props.title,'管理成员 · 测试项目');
	assert.equal(find(find(current('at-mobilepop'),'at-team-nav'),'at-count').children[0],'全局');
	assert.equal(byClass(current('at-mobilepop'),'at-navrow').find(row=>row.props['data-nav']==='website').props.href,
		website.props.href);
	node.open=false;
	menu.onToggle({currentTarget:node,target:node});
	current('at-teampulseowner').props.onClick({});
	assert.equal(byClass(render(),'at-membertask').length,1,'the same card appears once across roles, no recent duplicate');
	assert.equal(current('at-agentbubbles'),undefined);
	current('at-memberviewhead').children[0].props.onClick();
	current('at-tab-board').props.onClick();
	current('at-members-all').props.onClick();
	assert.equal(current('at-member-shortcuts'),undefined);
	assert.equal(byClass(render(),'at-roster').length,1);
	assert.equal(byClass(current('at-roster'),'at-agent').length,7);
	assert.equal(current('at-team-tabs'),undefined);
	assert.equal(current('at-team-prompts'),undefined);
	assert.equal(current('at-team-nav').props['aria-current'],undefined);
	update(current('at-roster-search').props,'协作者6');
	assert.equal(byClass(current('at-roster'),'at-agent').length,1);
	assert.equal(find(current('at-roster'),'at-agentname').children[0],'协作者6');
	current('at-team-nav').props.onClick();
	await tick();
	assert.deepEqual(byClass(current('at-team-tabs'),'at-tab').map(node=>node.props['data-section']),['people','presets']);
	assert.equal(current('at-tab-people').props['aria-selected'],true);
	assert.equal(current('at-team-nav').props['aria-current'],'page');
	current('at-team-tabs').props.onKeyDown({key:'ArrowRight',preventDefault(){},currentTarget:{querySelectorAll:()=>[]}});
	await tick();
	assert.ok(current('at-panel-presets'));
	assert.equal(current('at-roster'),undefined);
	current('at-workspace-back').props.onClick();
	assert.equal(current('at-tab-board').props['aria-selected'],true);
	current('at-members-all').props.onClick();
	assert.equal(current('at-roster-search').props.value,'协作者6','离开项目查看预设后保留成员搜索');
	current('at-workspace-back').props.onClick();
	assert.ok(current('at-member-shortcuts'));
	byClass(render(),'at-navrow').find(node=>node.props['data-nav']==='inbox').props.onClick();
	assert.equal(current('at-member-shortcuts'),undefined);
	current('at-workspace-back').props.onClick();
	assert.equal(current('at-tab-board').props['aria-selected'],true);
	assert.equal(current('at-prow').props['aria-selected'],true);
});

test('项目成员随项目切换，全局团队管理只含跨项目人员、新项目预设和提示词',async()=>{
	const {data,render,find,tick,select}=await dispatchHarness({teams:[]});
	const current=key=>find(render(),key);
	const rosterScope=()=>find(current('at-team-members'),'at-team-scope')?.children[0];
	assert.equal(find(current('at-nav'),'at-members-all'),undefined);
	assert.equal(find(current('at-team-nav'),'at-count').children[0],'全局');
	find(current('at-members-head'),'at-members-all').props.onClick();
	assert.equal(rosterScope(),'测试项目');
	assert.equal(current('at-team-prompts'),undefined);
	assert.equal(current('at-title').children[0],'项目成员');
	current('at-roster-search').props.onChange({target:{value:'青岚'}});
	const change=select(data.projects[1]);
	assert.equal(rosterScope(),undefined,'切换时不显示旧项目名');
	assert.equal(current('at-roster'),undefined);
	await change;
	assert.equal(rosterScope(),'另一个项目');
	assert.equal(current('at-roster-search').props.value,'','新项目不沿用前一个项目的搜索');
	current('at-team-nav').props.onClick();
	await tick();
	assert.equal(current('at-title').children[0],'团队管理 · 全局');
	assert.equal(current('ProjectMembersPage'),undefined);
	assert.equal(find(current('at-peoplehead'),'small').children[0],'所有未归档项目');
	assert.match(current('at-team-prompts').props.title,/当前 DSH 配置下的所有项目.*下一轮生效/);
	current('at-tab-presets').props.onClick();
	await tick();
	assert.ok(current('at-team-prompts'));
	assert.match(JSON.stringify(current('at-roster-presets')),/不会影响已有项目/);
});

test('项目无在职成员仍能从当前协作添加或重新招募，归档后移除管理入口',async()=>{
	const {data,render,find,select}=await dispatchHarness({setup(data){
		data.agents.forEach(agent=>{agent.status='retired';});
	}});
	find(render(),'at-members-all').props.onClick();
	assert.match(JSON.stringify(find(render(),'at-roster-tools')),/添加成员/);
	assert.ok(find(render(),'at-talented'));
	await select(data.projects.find(project=>project.archived));
	assert.equal(find(render(),'at-members-all'),undefined);
	assert.ok(find(render(),'at-team-nav'));
});

test('board keeps column headers outside scrolling cards and switches one lane at a time on narrow screens',async()=>{
	const {render,find}=await dispatchHarness({setup(data){
		data.tasks=data.tasks.filter(card=>card.status!=='pending_acceptance');
	}});
	find(render(),'at-tab-board').props.onClick();
	const choose=status=>find(render(),'at-board-switch').children.flat().find(el=>el.props['data-lane']===status).props.onClick();
	const focused=()=>byClass(render(),'at-col').filter(col=>col.props['data-visible']);
	assert.equal(focused().length,1);
	assert.equal(focused()[0].props.id,'at-lane-pending');
	choose('in_progress');
	assert.equal(focused()[0].props.id,'at-lane-in_progress');
	const cards=find(focused()[0],'at-colcards');
	assert.ok(find(focused()[0],'at-colhead'));
	assert.equal(find(cards,'at-colhead'),undefined);
	assert.equal(byClass(cards,'at-memberlink').length,1,'the same owner and assignee share one member action');
	choose('pending_acceptance');
	assert.ok(find(focused()[0],'at-colempty'));
	choose('done');
	assert.ok(find(focused()[0],'at-card-board'),'choosing Done reveals its cards');
	assert.equal(byClass(render(),'at-col').length,4,'each column stays mounted across lane changes');
});

test('the workflow preview assigns independent steps, clears stale links and rejoins all branches',async()=>{
	const {render,commands,find,data,update}=await dispatchHarness({
		setup(data){
			data.goalProgress={focus:null,goals:[],completed:0};
			data.planOptions={limits:{title:200,steps:16,result:200,bytes:4096},assignees:['a1','a2','a3']};
			data.agents[1].status='idle';
			data.agents[1].duty='qa';
			data.agents.push({id:'a3',name:'玄策',duty:'executor',status:'idle'});
		},
		post:()=>({ok:true,json:async()=>({ok:true})}),
	});
	find(render(),'at-flow-trigger').props.onClick();
	const flow=()=>find(render(),'at-flow-editor');
	const next=()=>find(flow(),'at-flow-footer').children.at(-1).props;
	const tools=i=>byClass(flow(),'at-flow-tools')[i].children;
	const join=i=>byClass(flow(),'at-flow-toggle')[i].props;
	const split=()=>find(flow(),'at-flow-split').props;
	const text='交付周报\n整理地区数据\n收集用户反馈\n汇总周报\n复验周报';
	update(find(flow(),'textarea').props,text);
	next().onClick();
	assert.equal(byClass(flow(),'at-flow-stage').length,4);
	join(0).onClick();
	assert.equal(byClass(flow(),'at-flow-stage').length,3);
	assert.equal(tools(0)[1].props.value,'a1');
	assert.equal(tools(1)[1].props.value,'a3','a free executor takes priority over QA');
	assert.match(JSON.stringify(flow()),/汇合 · 等第 1–2 步全部验收/);
	data.planOptions.assignees=['a1','a3'];
	assert.equal(join(0).disabled,true,'two members cannot run three concurrent tasks');
	split().onClick();
	assert.equal(byClass(flow(),'at-flow-fork').length,0);
	join(0).onClick();
	tools(1)[2].props.onClick();
	assert.equal(byClass(flow(),'at-flow-fork').length,0,'reordering cannot accidentally approve a new dependency');
	tools(1)[2].props.onClick();
	join(0).onClick();
	data.planOptions.assignees=['a1'];
	assert.equal(next().disabled,true);
	data.planOptions.assignees.push('a3');
	assert.equal(commands.length,0);
	await next().onClick();
	assert.equal(commands.length,1);
	assert.equal(commands[0].type,'project.plan');
	assert.deepEqual(commands[0].payload.goals[0].steps.map(s=>[s.assigneeId,s.after]),[
		['a1',[]],['a3',[]],['a1',[1,2]],['a1',[3]],
	]);
});

test('任务中心可手动把未开工的独立任务编辑成流程，确认后调用原子拆解命令',async()=>{
	let updated;
	const {render,find,commands,data,update,tick}=await dispatchHarness({
		setup(data){
			data.planOptions={active:true,limits:{title:200,steps:16,result:400,bytes:4096},assignees:['a1','a2']};
			data.tasks.push({id:'ind',number:6,title:'数据导出',resultDefinition:'输出异常记录和复验结果',status:'pending',blockedBy:[],revision:1,ownerId:'a1',assigneeId:'a1'});
		},
		async post(command){
			if(command.type!=='task.decompose') throw new Error('unexpected '+command.type);
			assert.equal(command.payload.taskId,'ind');
			assert.equal(command.payload.expectedRevision,1);
			assert.deepEqual(command.payload.goals[0].steps.map(step=>step.resultDefinition),['实现导出','复验导出']);
			data.tasks=data.tasks.filter(task=>task.id!=='ind');
			data.tasks.push(
				{id:'f1',number:6,title:'实现导出',resultDefinition:'可复核的导出',status:'pending',blockedBy:[],goalPath:{title:'数据导出',firstNumber:6},revision:1},
				{id:'f2',number:7,title:'复验导出',resultDefinition:'独立复验',status:'pending',blockedBy:['f1'],goalPath:{title:'数据导出',firstNumber:6},revision:1},
			);
			updated=command.payload;
			return {ok:true,json:async()=>({tasks:data.tasks.slice(-2),replacedTaskId:'ind'})};
		},
	});
	find(render(),'at-tab-center').props.onClick();
	const center=()=>find(render(),'at-taskcenter');
	const link=byClass(center(),'at-decompose-link').find(node=>node.type==='button');
	assert.ok(link,'独立待办提供拆解入口');
	assert.equal(link.props['aria-label'],'拆解为流程 #6');
	byClass(center(),'at-mode')[0].children[1].props.onClick();
	const mapNode=id=>byClass(find(render(),'at-mapgrid'),'at-mapnode').find(node=>node.props['data-task-id']===id);
	assert.equal(byClass(mapNode('ind'),'at-decompose-link').length,1,'依赖图里的独立节点也提供手动拆解入口');
	assert.equal(byClass(mapNode('t3'),'at-decompose-link').length,0,'已完成任务不提供拆解入口');
	byClass(center(),'at-mode')[0].children[0].props.onClick();
	link.props.onClick();
	const flow=()=>find(render(),'at-flow-editor');
	assert.match(JSON.stringify(flow()),/#6/);
	const input=()=>find(flow(),'textarea').props;
	assert.equal(input().value,'数据导出\n输出异常记录和复验结果');
	const next=()=>find(flow(),'at-flow-footer').children.at(-1).props;
	update(input(),'数据导出\n只写一步');
	next().onClick();
	assert.match(JSON.stringify(flow()),/下面至少写两步/);
	assert.equal(commands.length,0);
	update(input(),'数据导出\n实现导出\n复验导出');
	next().onClick();
	await next().onClick();
	for(let i=0;i<3;i++) await tick();
	assert.ok(updated, JSON.stringify(flow()));
	assert.equal(updated.goals.length,1);
	assert.equal(updated.goals[0].title,'数据导出');
	assert.deepEqual(updated.goals[0].steps.map(step=>step.assigneeId),['a1','a1']);
	assert.equal(find(render(),'at-flow-editor'),undefined);
	assert.match(JSON.stringify(center()),/#6 实现导出/);
	assert.match(JSON.stringify(center()),/#7 复验导出/);
});

test('the goal list surfaces concurrent tasks and opens the selected branch',async()=>{
	const {render,find,data}=await dispatchHarness({setup(data){
		data.goalProgress={focus:'t1',completed:0,updatedAt:now,goals:[{title:'周报',taskIds:['t1','t2','t4'],currentId:'t1',done:0}]};
		data.tasks[1].status='in_progress';
		data.tasks[3].blockedBy=['t1','t2'];
	}});
	find(render(),'at-goalbutton').props.onClick();
	const panel=()=>find(render(),'at-goal-dialog');
	assert.equal(byClass(panel(),'at-goalstep').filter(node=>node.props['data-running']).length,2);
	assert.equal(byClass(panel(),'at-goalstep').filter(node=>node.props['aria-current']==='step').length,1);
	data.tasks[1].status='pending_acceptance';
	assert.equal(find(panel(),'at-goal-running'),undefined);
	data.tasks[1].status='in_progress';
	byClass(find(panel(),'at-goal-running'),'at-tasklink')[1].props.onClick();
	assert.equal(find(render(),'ThreadPanel').props.task.id,'t2');
});

function goalDecisionFixture(data) {
	const [item,,staffing]=data.inbox;
	item.ref={taskId:'t1',title:'确认排查分工',questions:[{id:'q1',text:'是否授权只读排查？',options:['是','否']}]};
	const other={...item,projectId:'prj_other',ref:{...item.ref,title:'另一项目的同编号决策'}};
	staffing.ref.taskId='t1';
	const failure={...item,id:'failure',ref:{taskId:'t1',category:'member_failure',title:'成员会话中断'}};
	data.inbox=[other,staffing,failure,item];
	data.quadrants.q1.inboxIds=[staffing.id,failure.id,item.id];
	data.goalProgress={focus:'t1',completed:0,updatedAt:now,goals:[{
		title:'仿真',taskIds:['t1'],currentId:'t1',done:0,
		blocker:{kind:'decision',itemId:item.id,detail:item.ref.title},
	}]};
	return item;
}

for (const entry of ['目标栏','目标清单弹窗','关联卡的项目级问题']) {
	test(entry+'直达本项目待答问题，提交后刷新并撤销提示',async()=>{
		let target;
		const {render,find,data,commands,update,select}=await dispatchHarness({
			setup(data){
				target=goalDecisionFixture(data);
				if(entry==='关联卡的项目级问题') {
					target.ref.relatedTaskId=target.ref.taskId;
					target.ref.taskId=null;
					target.ref.humanOnly=true;
				}
				if(entry==='目标栏') target.state='read';
				else target.projectId=data.project.id;
			},
			bootstrap:(_url,data)=>({ok:true,json:async()=>structuredClone(data)}),
			post(){
				target.state='resolved';
				delete data.goalProgress.goals[0].blocker;
				data.quadrants.q1.inboxIds=['i3','failure'];
				return {ok:true,json:async()=>({})};
			},
		});
		if(entry!=='目标清单弹窗'){
			const top=find(render(),'at-goal-decision');
			assert.equal(top?.type,'button');
			top.props.onClick();
		} else {
			find(render(),'at-goalbutton').props.onClick();
			const actions=byType(find(render(),'at-goalblock'),'button');
			assert.equal(actions.length,1);
			actions[0].props.onClick();
		}
		assert.deepEqual(byClass(render(),'at-inboxtitle').map(node=>node.children[0]),[target.ref.title]);
		assert.equal(find(render(),'at-goal-dialog'),undefined);
		assert.equal(commands.length,0);
		update(find(render(),'at-decisionselect').props,'是');
		await byType(find(render(),'InboxDecision'),'button').find(node=>node.children.includes('提交决策')).props.onClick();
		assert.deepEqual(commands,[{url:'/ai-team/api/projects/prj_t/commands',type:'decision.answer',
			payload:{itemId:'i1',answers:[{id:'q1',value:'是'}]}}]);
		assert.equal(find(render(),'InboxDecision'),undefined);
		await select(data.project);
		assert.ok(find(render(),'at-goalstrip'));
		assert.equal(find(render(),'at-goal-decision'),undefined);
	});
}

test('裁决只允许更正未封存项，校验 JSON 后按题提交，改选暂缓会清除旧更正',async()=>{
	const confirm='确认登记预期并复用',defer='暂不确认',correct='更正并复用';
	const {render,find,commands,update}=await dispatchHarness({
		setup(data){
			const {ref}=goalDecisionFixture(data);
			ref.qaRuling={editable:['case2','case3']};
			ref.questions=['case1','case2','case3'].map(id=>({id,text:id,options:[confirm,defer]}));
		},
		post:()=>({ok:true,json:async()=>({})}),
	});
	find(render(),'at-goal-decision').props.onClick();
	const form=()=>find(render(),'InboxDecision');
	const select=i=>byClass(form(),'at-decisionselect')[i];
	const choices=i=>byType(select(i),'option').map(node=>node.props.value);
	const fields=()=>byClass(form(),'at-decisioncorrection');
	const submit=()=>byType(form(),'button').find(node=>node.children.includes('提交决策')).props;
	assert.deepEqual(choices(0),['',confirm,defer]);
	assert.deepEqual(choices(1),['',confirm,defer,correct]);
	assert.equal(fields().length,0);
	update(select(0).props,confirm);
	update(select(1).props,defer);
	update(select(2).props,confirm);
	assert.equal(submit().disabled,false);
	update(select(1).props,correct);
	assert.equal(submit().disabled,true);
	for(const invalid of ['   ','[','1e999','{"x":[-0]}']){
		update(fields()[0].props,invalid);
		assert.equal(fields()[0].props['aria-invalid'],true);
		assert.equal(submit().disabled,true);
		await submit().onClick();
		assert.equal(commands.length,0);
	}
	const json=JSON.stringify(['a\\b',' "c" ']);
	update(fields()[0].props,'  '+json+'  ');
	assert.equal(fields()[0].props['aria-invalid'],false);
	assert.equal(submit().disabled,false);
	update(select(2).props,correct);
	update(fields()[1].props,'null');
	assert.equal(submit().disabled,false);
	update(select(2).props,defer);
	assert.equal(fields().length,1);
	update(select(2).props,correct);
	assert.equal(fields()[1].props.value,'');
	assert.equal(submit().disabled,true);
	update(select(2).props,defer);
	await submit().onClick();
	assert.deepEqual(commands,[{url:'/ai-team/api/projects/prj_t/commands',type:'decision.answer',
		payload:{itemId:'i1',answers:[{id:'case1',value:confirm},{id:'case2',value:correct+' '+json},{id:'case3',value:defer}]}}]);
});

test('普通决策不增加裁决选项，文本答案保持原样',async()=>{
	const {render,find,commands,update}=await dispatchHarness({
		setup(data){
			goalDecisionFixture(data).ref.questions.push({id:'case2',text:'意见'});
		},
		post:()=>({ok:true,json:async()=>({})}),
	});
	find(render(),'at-goal-decision').props.onClick();
	const form=()=>find(render(),'InboxDecision');
	const select=find(form(),'at-decisionselect');
	assert.deepEqual(byType(select,'option').map(node=>node.props.value),['','是','否']);
	update(select.props,'是');
	update(find(form(),'at-decisioninput').props,' 待核实 ');
	assert.equal(find(form(),'at-decisioncorrection'),undefined);
	await byType(form(),'button').find(node=>node.children.includes('提交决策')).props.onClick();
	assert.deepEqual(commands[0].payload.answers,[{id:'q1',value:'是'},{id:'case2',value:'待核实'}]);
});

test('目标栏不把已答决策、跨项目同编号项和无问题的成员提醒显示成等你决定',async()=>{
	const {render,find,data}=await dispatchHarness({setup(data){
		goalDecisionFixture(data).state='resolved';
	}});
	for(const itemId of ['i1','i3','failure',undefined]){
		data.goalProgress.goals[0].blocker.itemId=itemId;
		const strip=find(render(),'at-goalstrip');
		assert.ok(strip);
		assert.equal(find(strip,'at-goal-decision'),undefined,itemId);
		assert.doesNotMatch(JSON.stringify(strip),/等你决定/);
	}
});

test('manual handoff, QA fields and asynchronous attachment uploads only affect their original project',async()=>{
	let complete;
	const {data,render,find,panel,editor,update,open,select,tick}=await dispatchHarness({
		upload:()=>new Promise(resolve=>{complete=resolve;}),
	});
	const main=()=>find(render(),'Composer').props;
	open();
	update(editor(),'A 的交办');
	find(panel(),'at-quick-manual').props.onClick();
	main().onDefinition('A 的验收标准');
	main().onQaRequired(true);
	main().onQaChecklist('A 的 QA 清单');
	await select(data.projects[1]);
	assert.equal(main().mode,'discuss');
	assert.equal(main().draft,'');
	assert.equal(main().definition,'');
	assert.equal(main().qaRequired,false);
	assert.equal(main().qaChecklist,'');
	main().onDraft('B 的主对话');
	main().onAttach([{name:'B.txt',size:100,type:'text/plain'}]);
	assert.equal(main().attachments[0].status,'uploading');
	await select(data.projects[0]);
	complete({ok:true,json:async()=>({block:{type:'file',attachment:{attachmentId:'B'}}})});
	await tick();
	assert.equal(main().attachments.length,0);
	assert.equal(main().mode,'task');
	assert.equal(main().draft,'A 的交办');
	assert.equal(main().definition,'A 的验收标准');
	assert.equal(main().qaRequired,true);
	assert.equal(main().qaChecklist,'A 的 QA 清单');
	await select(data.projects[1]);
	assert.equal(main().draft,'B 的主对话');
	assert.equal(main().attachments[0].block.attachment.attachmentId,'B');
});

test('主对话迟到的回执只清理本次文字与附件，失败可重试，提交后刷新失败不提示重发',async()=>{
	let finish, unavailable=false;
	const {render,find,commands,tick}=await dispatchHarness({
		post:()=>new Promise(resolve=>{finish=resolve;}),
		bootstrap:(url,data)=>unavailable ? {ok:false,status:503} : {ok:true,json:async()=>data},
	});
	const main=()=>find(render(),'Composer').props;
	const attach=async name=>{main().onAttach([{name,size:100,type:'text/plain'}]);await tick();};
	main().onDraft('第一条');
	await attach('first.txt');
	const sent=main().onSend();
	main().onDraft('第二条');
	await attach('second.txt');
	await main().onSend();
	assert.equal(commands.length,1);
	assert.equal(commands[0].payload.body,'第一条');
	assert.equal(commands[0].payload.attachments[0].attachment.attachmentId,'first.txt');
	finish({ok:true,json:async()=>({})});
	await sent;
	assert.equal(main().draft,'第二条');
	assert.equal(main().attachments.length,1);
	assert.equal(main().attachments[0].name,'second.txt');
	const failed=main().onSend();
	finish({ok:false,json:async()=>({error:{message:'暂不可用'}})});
	await failed;
	assert.equal(main().draft,'第二条');
	assert.equal(main().attachments[0].name,'second.txt');
	unavailable=true;
	const retry=main().onSend();
	finish({ok:true,json:async()=>({})});
	await retry;await tick();
	assert.deepEqual(commands[1].payload,commands[2].payload);
	assert.equal(main().draft,'');
	assert.equal(main().attachments.length,0);
	assert.match(JSON.stringify(find(render(),'at-notetext')),/消息已保存/);
	assert.match(JSON.stringify(find(render(),'ToastStack')),/无需重复发送/);
});

test('手填任务只清理已提交的字段，重输同名标题和跨项目的后续输入都保留',async()=>{
	let finish;
	const {render,find,select,data,commands}=await dispatchHarness({post:()=>new Promise(resolve=>{finish=resolve;})});
	const main=()=>find(render(),'Composer').props;
	main().onMode('task');
	main().onDraft('检查报表');
	main().onDefinition('首份报告');
	main().onQaRequired(true);
	main().onQaChecklist('核对列数');
	const sent=main().onSend();
	assert.equal(commands[0].type,'task.create');
	main().onDraft('');
	main().onDraft('检查报表');
	main().onQaChecklist('核对汇总');
	await select(data.projects[1]);
	main().onDraft('另一项目内容');
	finish({ok:true,json:async()=>({})});
	await sent;
	assert.equal(main().draft,'另一项目内容');
	await select(data.projects[0]);
	assert.equal(main().draft,'检查报表');
	assert.equal(main().definition,'');
	assert.equal(main().qaChecklist,'核对汇总');
});

test('回复和返工回执按项目与任务隔离，只推进原卡的草稿基线，失败可重试',async()=>{
	let finish;
	const {render,find,data,select,commands}=await dispatchHarness({post:()=>new Promise(resolve=>{finish=resolve;})});
	const open=index=>{find(render(),'TeamPulse').props.onOpen(data.tasks[index]);render();};
	const thread=()=>find(render(),'ThreadPanel').props;
	open(0);
	thread().onReplyChange('首条回复');
	const sent=thread().onReplySend();
	assert.equal(commands[0].payload.baseSeq,2);
	thread().onReplyChange('同卡下一条');
	await select(data.projects[1]);
	open(0);
	assert.equal(thread().reply,'');
	thread().onReplyChange('另一项目同编号');
	finish({ok:true,json:async()=>({entry:{seq:3}})});
	await sent;
	assert.equal(thread().reply,'另一项目同编号');
	assert.equal(thread().replyBase,2);
	assert.equal(thread().note,'');
	await select(data.projects[0]);
	open(0);
	assert.equal(thread().reply,'同卡下一条');
	assert.equal(thread().replyBase,3);
	const failed=thread().onReplySend();
	finish({ok:false,json:async()=>({error:{message:'请重试'}})});
	await failed;
	assert.equal(thread().reply,'同卡下一条');
	const retry=thread().onReplySend();
	thread().onClose();
	assert.equal(find(render(),'ThreadPanel'),undefined);
	finish({ok:true,json:async()=>({entry:{seq:4}})});
	await retry;
	open(0);
	assert.equal(thread().reply,'');
	assert.equal(thread().replyBase,4);
	open(1);
	thread().onReplyChange('退回理由');
	const changes=thread().onChanges();
	thread().onReplyChange('还未发出的说明');
	await thread().onChanges();
	assert.equal(commands.length,4);
	assert.equal(commands[3].payload.note,'退回理由');
	finish({ok:true,json:async()=>({})});
	await changes;
	assert.equal(thread().reply,'还未发出的说明');
});

test('a running plan accepts instructions for the lead and preserves the draft until sent',async()=>{
	const {data,commands,open,update,editor,send,panel,find,tick}=await dispatchHarness({
		setup(data){ data.planOptions={active:true}; },
	});
	open();
	update(editor(),'核验订单');
	assert.equal(send().disabled,false);
	assert.match(JSON.stringify(panel()),/发给主理人/);
	assert.match(JSON.stringify(panel()),/目标清单执行中/);
	assert.match(JSON.stringify(panel()),/手动建卡/);
	panel().props.onClose();
	open();
	assert.equal(editor().value,'核验订单');
	assert.equal(commands.length,0);
	assert.equal(find(panel(),'at-quick-receipt'),undefined);
	send().onClick();
	await tick();
	assert.equal(commands[0].payload.body,'新任务：核验订单');
});

test('加入待办通过同一个派单入口明确传达延后意图',async()=>{
	const {commands,open,update,editor,panel,find,tick}=await dispatchHarness({setup(data){data.planOptions={active:true};}});
	open();
	update(editor(),'复核数据');
	const later=find(panel(),'at-quick-after');
	assert.equal(later.props.disabled,false);
	later.props.onClick();
	await tick();
	assert.equal(commands.length,1);
	assert.equal(commands[0].payload.afterPlan,true);
});

test('a lost quick receipt retains the retry key until the draft or attachment changes',async()=>{
	const {data,open,update,editor,send,panel,find,commands,tick,idle}=await dispatchHarness({
		setup(data){ data.planOptions={active:false}; },
		post:()=>({ok:true,json:async()=>null}),
	});
	open();
	update(editor(),'比较两组数据');
	const submit=async()=>{send().onClick();await tick();};
	await submit();
	assert.match(JSON.stringify(panel()),/未收到交办回执/);
	data.planOptions.active=true;
	panel().props.onClose();
	open();
	assert.equal(send().disabled,false);
	await submit();
	assert.match(commands[0].correlationId,/^quick-.+/);
	assert.deepEqual(commands[0],commands[1]);
	update(editor(),'比较三组数据');
	assert.equal(send().disabled,false);
	data.planOptions.active=false;
	await submit();
	assert.notEqual(commands[1].correlationId,commands[2].correlationId);
	editor().onPaste({clipboardData:{files:[{name:'数据.txt',size:10,type:'text/plain'}]},preventDefault:idle});
	await tick();
	await submit();
	assert.notEqual(commands[2].correlationId,commands[3].correlationId);
	find(panel(),'at-attachx').props.onClick();
	await submit();
	assert.notEqual(commands[3].correlationId,commands[4].correlationId);
});

test('a failed upload cannot be silently dropped, and the receipt follows exact reply links',async()=>{
	const {data,open,update,editor,send,panel,find,commands,tick,idle}=await dispatchHarness({
		upload:()=>({ok:false,status:500,json:async()=>({error:{message:'存储失败'}})}),
		post:()=>({ok:true,json:async()=>({event:{id:'request',seq:101}})}),
	});
	open();
	update(editor(),'比较数据');
	editor().onPaste({clipboardData:{files:[{name:'数据.txt',size:10,type:'text/plain'}]},preventDefault:idle});
	await tick();
	assert.equal(find(panel(),'at-attach-error').props.title,'存储失败');
	assert.equal(send().disabled,true);
	find(panel(),'at-attachx').props.onClick();
	send().onClick();
	await tick();
	assert.equal(commands.length,1);
	data.tasks.push({id:'explicit',number:10,title:'比对数据',status:'pending'},{id:'other',number:11,title:'其他任务',status:'pending'});
	data.stream.push({id:'reply',parentEventId:'request',taskIds:['explicit'],kind:'milestone',seq:102},
		{id:'later',parentEventId:'other-request',taskIds:['other'],kind:'milestone',seq:103});
	const receipt=find(panel(),'at-quick-receipt');
	assert.match(JSON.stringify(receipt),/#10 比对数据/);
	assert.doesNotMatch(JSON.stringify(receipt),/#11 其他任务/);
});

test('quick dispatch hands the lead one request with attachments, isolates drafts and follows the receipt',async()=>{
	const {data,commands,uploads,render,find,panel,editor,update,send,open,select,tick,idle,MAX_ATTACHMENTS,MAX_FILE_BYTES}=await dispatchHarness();
	for(const tab of ['board','center','situation','main']){
		find(render(),'at-tab-'+tab).props.onClick();
		assert.equal(find(render(),'at-quick-trigger').props['aria-haspopup'],'dialog');
	}
	update(find(render(),'textarea').props,'主对话草稿');
	open();
	assert.equal(editor().value,'');
	assert.equal(editor()['data-modal-autofocus'],true);
	assert.match(JSON.stringify(find(panel(),'at-quick-owner')),/青岚/);
	update(editor(),'比较报表，验收时附上差异清单');
	assert.ok(editor().ref && 'current' in editor().ref);
	assert.ok(find(panel(),editor()['aria-describedby']));
	for (const composition of [{nativeEvent:{isComposing:true}},{keyCode:229}]) {
		editor().onKeyDown({key:'Enter',ctrlKey:true,...composition,preventDefault:()=>assert.fail('输入法应保留确认键')});
	}
	assert.equal(commands.length,0,'输入法确认文字不能派单');
	data.projects[0].runState='stopped';
	assert.equal(send().disabled,true,'a paused project preserves the draft but cannot dispatch');
	data.projects[0].runState='running';
	data.agents[0].status='failed';
	assert.equal(send().disabled,true,'a failed lead needs explicit recovery');
	data.agents[0].status='idle';
	panel().props.onClose();
	assert.equal(find(render(),'textarea').props.value,'主对话草稿');
	assert.equal(find(render(),'at-quick-trigger').props['data-draft'],true);
	const switchTo=async project=>{
		await select(project);
		open();
	};
	await switchTo(data.projects[1]);
	assert.equal(editor().value,'','a separate project never inherits the pending request');
	panel().props.onClose();
	await switchTo(data.projects[0]);
	assert.match(editor().value,/差异清单/);
	const file=name=>({name,size:100,type:'text/plain'});
	const paste=files=>editor().onPaste({clipboardData:{files},preventDefault:idle});
	paste(Array(MAX_ATTACHMENTS+1).fill(file('too many')));
	paste([{...file('too big'),size:MAX_FILE_BYTES+1}]);
	assert.equal(uploads.length,0);
	assert.match(find(panel(),'at-quick-content').children.find(n=>n?.props?.role==='alert').children[0],new RegExp('最多 '+MAX_ATTACHMENTS+' 个附件'));
	update(editor(),'比较报表，验收时附上差异清单');
	panel().props.onClose();
	open();
	assert.equal(send().disabled,true);
	editor().onKeyDown({key:'Enter',ctrlKey:true,preventDefault:idle});
	assert.equal(commands.length,0,'rejected files cannot be silently omitted from a request');
	find(panel(),'at-attachx').props.onClick();
	assert.equal(send().disabled,false);
	paste([file('in.txt')]);
	find(panel(),'at-box').props.onDrop({dataTransfer:{files:[file('out.txt')]},preventDefault:idle});
	assert.equal(send().disabled,true);
	await tick();
	assert.deepEqual(uploads,['in.txt','out.txt']);
	assert.equal(send().disabled,false);
	editor().onKeyDown({key:'Enter',preventDefault:idle});
	assert.equal(commands.length,0,'plain Enter makes a new line');
	editor().onKeyDown({key:'Enter',ctrlKey:true,preventDefault:idle});
	await tick();
	assert.match(editor().value,/差异清单/);
	assert.match(JSON.stringify(panel()),/请稍后重试/);
	const submit=send().onClick;
	submit();submit();
	await tick();
	assert.equal(commands.length,2,'one failed request and one successful retry');
	assert.deepEqual(commands[0],commands[1]);
	assert.equal(commands[1].url,'/ai-team/api/projects/prj_t/commands');
	assert.equal(commands[1].type,'stream.post');
	assert.equal(commands[1].payload.body,'新任务：比较报表，验收时附上差异清单');
	assert.deepEqual(commands[1].payload.attachments.map(item=>item.attachment.attachmentId),uploads);
	assert.equal(editor().value,'');
	const receipt=find(panel(),'at-quick-receipt');
	assert.match(JSON.stringify(receipt),/#9 比较报表/);
	find(receipt,'at-tasklink').props.onClick();
	assert.equal(panel(),undefined);
	assert.equal(find(render(),'ThreadPanel').props.task.id,'card');
});

test('headless render: workbench main path evaluates every component without reference errors', async () => {
	const source = await readFile(new URL('../client.js', import.meta.url), 'utf8');
	const bootstrap = structuredClone(BOOTSTRAP);
	bootstrap.heapPressure = true;
	bootstrap.board = { counts: { todo: 2, in_progress: 1, pending_acceptance: 1, done: 1 } };
	bootstrap.overview = {
		accepted: 1, sampleSize: 0, medianMinutes: null, cycleSamples: 0, metricTasks: { accepted: ['t3'] }, evidenceTaskIds: ['t3', 'removed'],
		dayEnds: [now - 86400000, now],
		collaboration: [{ memberId: 'a2', active: 1, deliveries: 1, reviews: 0, daily: [0, 1] }],
		memberTasks: { a2: { active: ['t2'], daily: [[], ['t3']], reviews: [] } },
	};
	bootstrap.quadrants.q1.inboxIds = ['i1'];
	bootstrap.quadrants.q1.count++;
	bootstrap.quadrants.q1.items.push({ kind: 'inbox', id: 'i1', taskId: 't2', category: 'decision', title: '迁移脚本验收' });
	bootstrap.planOptions = {limits:{title:200, steps:3, result:20, bytes:4096},assignees:['a1','a2']};
	bootstrap.stream.find(entry => entry.id === 's2').delivery = 'workspace';
	bootstrap.stream.find(entry => entry.id === 's3').delivery = 'delivered';
	bootstrap.agents[0].sessionId = 'session-a1';
	bootstrap.goalProgress = { focus: 't1', updatedAt: now, completed: 0, goals: [
		{ title: '核验登录', taskIds: ['t1'], currentId: 't1', done: 0, advice: { text: '核对请求', why: '确认来源' } },
		{ title: '迁移验收', taskIds: ['t4'], currentId: 't4', done: 0, blocker: { kind: 'dependency', detail: 2 } },
	] };
	const promptWrites = [];
	const plans = [];
	const verdicts = [];
	const openedSessions = [];
	const qualityRequests = [];
	const activations = [];
	const React = makeReact();
	const sandboxBox = { captured: null };
	const sandbox = {
		window: {
			__ModuleLoader__: { load(definition) { sandboxBox.captured = definition; } },
			addEventListener() {}, removeEventListener() {},
			location: { href: 'http://127.0.0.1:28862/', pathname: '/', search: '' },
			setTimeout: () => 0, clearTimeout() {},
		},
		document: {
			createElement() { return { dataset: {}, textContent: '', style: {}, remove() {}, appendChild() {} }; },
			head: { append() {} }, addEventListener() {}, removeEventListener() {},
			activeElement: null, querySelector: () => null,
		},
		EventSource: class { addEventListener() {} close() {} },
		location: { href: 'http://127.0.0.1:28862/', pathname: '/', search: '' },
		URL, URLSearchParams, AbortController,
		requestAnimationFrame: callback => setTimeout(callback, 0),
		setTimeout: () => 0, clearTimeout() {},
		console: { log() {}, error() {}, warn() {} },
		fetch: async (url, options) => {
			const path = String(url).split('?')[0];
			const ok = (body) => ({ ok: true, status: 200, json: async () => body });
			if (path === '/ai-team/api/bootstrap') {
				if (String(url).endsWith('prj_other')) return ok({ ...BOOTSTRAP, project: BOOTSTRAP.projects[1], agents: [{ id: 'a3', name: '新成员', status: 'idle' }] });
				return ok(bootstrap);
			}
			if (path === '/ai-team/api/projects/prj_t/tasks/t1/events') return ok({events:[
				{id:'batch',seq:1,type:'task/created',taskId:'t3',text:'另一张卡'},
				{id:'batch',seq:1,type:'task/created',taskId:'t1',text:'原始需求'},
				{id:'post',seq:2,type:'thread/posted',taskId:'t1',text:'讨论'},
				{id:'sub',seq:3,type:'task/submitted',activity:'submitted',taskId:'t1',text:'首次提交'},
				{id:'qa',seq:4,type:'review/changes-requested',activity:'returned',taskId:'t1',text:'补充证据'},
				{id:'other',seq:5,type:'task/accepted',activity:'accepted',taskId:'t3',text:'验收的是另一张卡'},
			]});
			if (path === '/ai-team/api/prompts') {
				if (options?.body) promptWrites.push(JSON.parse(options.body));
				return ok({revision:'r1',maxLength:4000,defaults:{report:'报告',lead:'主理人',advice:'核查依据'},values:{report:'现有报告',lead:'主理人',advice:'核查依据'}});
			}
			if (path === '/ai-team/api/projects/prj_t/commands') {
				const command = JSON.parse(options.body);
				if (['task.accept','task.request_changes'].includes(command.type)) {
					verdicts.push([command.type,command.payload.taskId]);
					return ok({});
				}
				if (command.type === 'project.plan') {
					plans.push(command.payload.goals);
					return ok({});
				}
				if (command.type === 'member.activate') {
					activations.push(command.payload.memberId);
					return ok({ sessionId: 'session-a2' });
				}
				assert.deepEqual(command, { type: 'project.activate', payload: { projectId: 'prj_other' } });
				return ok({});
			}
			if (path === '/ai-team/api/models') return ok(MODELS);
			if (path === '/ai-team/api/pending-acceptance') return ok(PENDING);
			if (path === '/ai-team/api/risks') return ok(RISKS);
			if (path === '/ai-team/api/people') return ok(PEOPLE);
			if (path === '/ai-team/api/projects/prj_t/delivery-quality') {
				qualityRequests.push(options?.method ?? 'GET');
				return ok({
					sessions: { available: true },
					directUsage: {
						groups:['manual','pmo'].map(source=>({source,calls:1,tokens:3,missing:0})),
						recent:[
							{id:2,source:'manual',stage:'prediction',at:now,project:'prj_other',task:'t3',session:'origin',total:3},
							{id:1,source:'pmo',stage:'pmo',at:now,project:'prj_t',task:'t3',total:3},
						],
					},
					previous: { end: now - 7 * 86400000, usage: null, rows: [] },
					lifetime: { end: now, usage: { project: { steps: 2, total: 24 }, unassigned: {}, reasons: {} }, rows: [] },
					week: {
						usage:{project:{steps:1,input:9,output:3,total:12},unassigned:{steps:0,output:0,total:0},reasons:{},bySession:{project:[{sessionId:'delivered',steps:1,total:12}]}},
						end: now, accepted: 1, covered: 1, metricTasks: { usage: ['t3'], wait: ['removed'] },
						rows: [{ id: 't3', number: 3, title: '评审文档' }],
						notices: { total: 1, recent: [{ seq: 5, lastTaskId: 'removed', taskId: 't2', unblockedBy: 't3', unblockedNumber: 3 }] },
					},
				});
			}
			if (path === '/ai-team/api/teams') return ok({ defaultTeam: 'default', teams: [
				{ id: 'default', name: '内置预设', source: 'builtin', members: [] },
				{ id: 'custom', name: '自建预设', source: 'user', members: [] },
			] });
			return { ok: false, status: 404, json: async () => ({ error: { code: 'NOT_FOUND', message: path } }) };
		},
	};
	vm.runInNewContext(source, sandbox, { filename: 'client.js' });
	const definition = sandboxBox.captured;
	assert.equal(definition.id, '@suifei/dsh-ai-team');

	const mod = definition.factory(name => {
		if (name === 'react') return React;
		assert.equal(name, '@deepseek-ai/dsh-client-ui-primitives/client');
		return { Button: 'button', Modal: 'dsh-modal', StateDot: 'dsh-state-dot', Tag: 'dsh-tag', MarkdownText: 'dsh-markdown', useModalLayer() {} };
	});
	let mainRender = null;
	const ctx = {
		effect(fn) { fn(); },
		uiWorkspace: { openSession: (id) => openedSessions.push(id) },
		locale: { register() {}, bind: (ns) => (key) => key === 'groupBlocked' ? 'blocked={n}' : ns + '.' + key },
		slots: {
			inject(name, install) { install(); },
			register(options, render) {
				if (options.name === 'main') mainRender = render;
				return () => {};
			},
		},
	};
	mod.apply(ctx);
	assert.equal(typeof mainRender, 'function', 'main slot renderer must be registered');

	// Pass 1: synchronous tree evaluation (loading phase) — every component
	// function body and props expression runs here.
	const tree1 = mainRender();
	assert.ok(tree1, 'render must return an element tree');
	assert.equal(byClass(tree1, 'at-window').length, 1, 'loading respects the window controls');

	// Let the async bootstrap fetch resolve, then re-render with data.
	await new Promise((resolve) => setTimeout(resolve, 20));
	console.log('WORKBENCH SLOTS before pass2:', JSON.stringify(React.__debugSlots('Workbench')));

	// Pass 2/3: data-backed renders — StreamMessage, TeamPulse, board cards,
	// inbox rows, pending queue, event history all evaluate now.
	const tree2 = mainRender();
	assert.ok(tree2, 're-render must return an element tree');
	assert.equal(byClass(byClass(tree2, 'at-window')[0], 'at-root').length, 1, 'panels stay inside the safe area after bootstrap');
	const dump2 = [];
	const collect2 = (node) => {
		if (typeof node === 'string') dump2.push(node);
		else if (node && typeof node === 'object') {
			if (Array.isArray(node.children)) node.children.forEach(collect2);
			else if (node.children !== undefined) collect2(node.children);
		}
	};
	collect2(tree2);
	console.log('TREE2 STRINGS:', JSON.stringify(dump2.slice(0, 20)));
	const tree3 = mainRender();
	assert.ok(tree3, 'third render must return an element tree');

	const allStrings = [];
	const collect = (node) => {
		if (typeof node === 'string') allStrings.push(node);
		else if (node && typeof node === 'object') {
			if (Array.isArray(node.children)) node.children.forEach(collect);
			else if (node.children !== undefined) collect(node.children);
		}
	};
	collect(tree3);
	console.log('TREE STRINGS:', JSON.stringify(allStrings.slice(0, 40)));
	const flattened = JSON.stringify(tree3, (key, value) => {
		if (key === 'props') return undefined;
		if (typeof value === 'function') return undefined;
		return value;
	});
	assert.ok(flattened.includes('Task #'), 'task cards must render');
	assert.ok(flattened.includes('heapPressure'), 'show the reason dispatch is on hold');
	assert.ok(flattened.includes('delivery_workspace') && flattened.includes('delivery_delivered'), 'show per-message delivery receipts');

	const memberProfile = () => byClass(mainRender(), 'at-modal').find((node) => node.props['aria-label'] === 'agentTeam.memberProfileTitle');
	const closeMemberProfile = (profile) => {
		const cancel = byClass(profile, 'at-btn').find((node) => node.children.flat().some((child) => child?.children?.includes('agentTeam.cancel')));
		assert.ok(cancel);
		cancel.props.onClick();
	};
	const pinned=byClass(tree3,'at-project-action');
	assert.deepEqual(pinned.map(node=>node.props.title),['agentTeam.pmoHint','agentTeam.runStateHint']);
	assert.ok(pinned.every(node=>node.props['aria-description']===node.props.title));
	byClass(tree3, 'at-project-controls')[0].props.onClick();
	const guide = byClass(mainRender(), 'at-project-dialog')[0];
	const actions = byClass(guide, 'at-project-action');
	assert.equal(actions.length, 10);
	assert.deepEqual(actions.map(b=>b.props['aria-pressed']), [undefined,undefined,true,false,undefined,false,undefined,true,undefined,undefined]);
	for (const action of actions) {
		assert.equal(action.type, 'button');
		assert.equal(action.children.flat()[0].type, 'Ico');
		assert.ok(action.props['aria-description']);
	}
	assert.deepEqual(actions.map(b=>b.props['aria-description']), ['collaborationHint','workspaceChangeHint','pmoHint','compactEnable','gitCheckHint','gitAutoReviewHint','backgroundWorkHint',
		'runStateHint','handoffHint','archiveHint'].map(k=>'agentTeam.'+k));
	assert.deepEqual(byClass(guide, 'at-action-hint').map(n=>n.children[0]), actions.map(b=>b.props['aria-description']));
	guide.props.onClose();
	byClass(tree3, 'at-goalbutton')[0].props.onClick();
	const goals = byClass(mainRender(), 'at-goal-dialog')[0];
	assert.equal(goals.type, 'dsh-modal');
	assert.equal(goals.props.open, true);
	assert.equal(goals.props.closeLabel, 'agentTeam.close');
	assert.deepEqual(byClass(goals, 'at-goalcard').map(card => card.props['data-focus']), [true, false]);
	assert.equal(byClass(goals, 'at-goalstep')[0].props['aria-current'], 'step');
	assert.equal(byClass(goals, 'at-goalstep')[0].children[0].type, 'dsh-state-dot');
	assert.equal(byClass(goals, 'at-goalstep')[0].children.at(-1).type, 'dsh-tag');
	assert.equal(byClass(goals, 'at-goaladvice')[0].children[2].children[0], '确认来源');
	assert.match(byClass(goals, 'at-goalblock')[0].children.join(''), /goal_dependency.*2/);
	const originalGroups = bootstrap.goalProgress.goals;
	const originalCount = bootstrap.tasks.length;
	const earlier = Array.from({length:534}, (_,i)=>({id:'older-'+i,number:i+10,title:'历史任务',status:'done'}));
	bootstrap.tasks.push(...earlier);
	bootstrap.goalProgress.goals = [{title:'历史',taskIds:earlier.map(t=>t.id),done:earlier.length}, ...originalGroups];
	const pageOfGoals = () => byClass(mainRender(), 'at-goal-dialog')[0];
	const goalPageControls = () => byClass(pageOfGoals(), 'at-goal-pages')[0].children;
	assert.equal(byClass(pageOfGoals(), 'at-goalstep').length,3);
	assert.equal(byClass(pageOfGoals(), 'at-goalstep')[1].props['aria-current'],'step');
	goalPageControls()[1].props.onClick();
	assert.equal(byClass(pageOfGoals(), 'at-goalstep').length,24);
	goalPageControls()[2].props.onClick();
	assert.equal(byClass(pageOfGoals(), 'at-goalstep')[1].props['aria-current'],'step');
	bootstrap.tasks.length = originalCount;
	bootstrap.goalProgress.goals = originalGroups;
	goals.props.onClose();
	byClass(mainRender(), 'at-flow-trigger')[0].props.onClick();
	const flow = () => byClass(mainRender(), 'at-flow-editor')[0];
	const next = () => byClass(flow(), 'at-flow-footer')[0].children.at(-1);
	const tools = i => byClass(flow(), 'at-flow-tools')[i].children;
	for (const [value, hint] of [['仅有标题','flowCheck'],['目标\n重复\n重复','flowDuplicate'],['目标\n1\n2\n3\n4','flowLimit']]) {
		flow().children[1].props.onChange({target:{value}});
		next().props.onClick();
		assert.equal(flow().children.find(node=>node?.props?.role==='alert').children[0], 'agentTeam.'+hint);
		assert.equal(byClass(flow(), 'at-flow-node').length, 0);
	}
	flow().children[1].props.onChange({target:{value:'注册\n定位原因\n验证注册\n修复问题'}});
	next().props.onClick();
	for (const [i,id] of ['a1','a2','a1'].entries()) tools(i)[1].props.onChange({target:{value:id}});
	tools(2)[2].props.onClick();
	assert.equal(next().props.disabled, true);
	await next().props.onClick();
	assert.equal(plans.length, 0, 'preview and active work cannot trigger dispatch');
	bootstrap.goalProgress.focus = null;
	bootstrap.planOptions.assignees = ['a1'];
	assert.equal(next().props.disabled, true, 'a member became unavailable during preview');
	bootstrap.planOptions.assignees.push('a2');
	assert.equal(next().props.disabled, false);
	const start = next().props.onClick;
	await Promise.all([start(), start()]);
	assert.equal(plans.length, 1, 'double click creates one atomic plan');
	assert.deepEqual(plans[0], [{title:'注册',steps:[
		{title:'定位原因',resultDefinition:'定位原因',assigneeId:'a1'},
		{title:'修复问题',resultDefinition:'修复问题',assigneeId:'a1'},
		{title:'验证注册',resultDefinition:'验证注册',assigneeId:'a2'},
	]}]);
	bootstrap.goalProgress.focus = 't1';
	const memberRow = byClass(tree3, 'at-agent')[0];
	assert.equal(memberRow.props.role, 'listitem');
	assert.equal(byClass(memberRow, 'at-agentchat').length, 0, 'the member row has no separate chat icon');
	const [sessionButton, moreButton] = memberRow.children.filter((node) => node.type === 'button');
	assert.equal(sessionButton.props.type, 'button');
	assert.equal(byClass(sessionButton, 'at-agentname')[0].children[0], '青岚');
	assert.equal(byClass(sessionButton, 'at-agentconfig').length, 1);
	assert.equal(byClass(sessionButton, 'at-avatar').length, 1);
	sessionButton.props.onClick();
	assert.deepEqual(openedSessions, []);
	assert.equal(byClass(mainRender(),'at-memberchat').length,1);
	byClass(mainRender(),'at-memberoriginal')[0].props.onClick();
	assert.deepEqual(openedSessions,['session-a1'],'only the explicit external action opens DSH');
	assert.equal(byClass(mainRender(), 'at-modal').length, 0);
	assert.equal(moreButton.props['aria-label'], 'agentTeam.memberProfileTitleName');
	moreButton.props.onClick();
	assert.deepEqual(openedSessions, ['session-a1'], 'more actions must not open the session');
	const profile = memberProfile();
	assert.ok(profile, 'more actions opens the member profile');
	closeMemberProfile(profile);
	assert.equal(byClass(mainRender(), 'at-modal').length, 0);
	const newSessionButton = byClass(byClass(tree3, 'at-agent')[1], 'at-agentmain')[0];
	await newSessionButton.props.onClick();
	assert.deepEqual(openedSessions, ['session-a1']);
	assert.deepEqual(activations, [], 'browsing a member must not wake it or send an introduction');
	assert.equal(byClass(mainRender(),'at-memberoriginal').length,0);
	byClass(mainRender(),'at-memberviewhead')[0].children[0].props.onClick();

	assert.match(byClass(tree3, 'at-groupsummary')[0].children.join(''), /blocked=1\b/);
	byClass(tree3, 'at-groupmore')[0].props.onClick();
	const group = byClass(mainRender(), 'at-group')[0];
	const groupCards = byClass(group, 'at-card');
	for (const [number, blocked, dependency] of [[3, false, 1], [4, true, 2], [5, false, 3]]) {
		const entry = groupCards.find((card) => card.props['aria-label'].startsWith(`Task #${number}，`));
		assert.ok(entry);
		assert.equal(/\.blocked\b/.test(entry.props['aria-label']), blocked);
		assert.equal(byClass(entry, 'at-blocked').length, blocked ? 1 : 0);
		assert.ok(byClass(entry, 'at-dep')[0].children.join('').includes(`#${dependency}`));
		assert.ok(entry.props['aria-label'].includes(`#${dependency}`));
	}
	const waiting = bootstrap.tasks.find(({ id }) => id === 't4');
	waiting.blocked = false;
	const releasedGroup = byClass(mainRender(), 'at-group')[0];
	assert.doesNotMatch(byClass(releasedGroup, 'at-groupsummary')[0].children.join(''), /blocked=/);
	assert.equal(byClass(releasedGroup, 'at-blocked').length, 0);
	assert.equal(byClass(releasedGroup, 'at-dep').length, 3);
	waiting.blocked = true;

	// 来源页保持挂载，返回后继续之前的搜索，键盘换页与点击使用同一条路径。
	const tabButton = key => byClass(mainRender(),'at-tab').find(node=>node.props['data-tab']===key);
	tabButton('center').props.onClick();
	const search = () => byClass(mainRender(),'at-centerinput')[0].children[0];
	const sliceButton = key => byClass(mainRender(),'at-slices')[0].children.flat().find(n=>n.props['data-slice']===key);
	sliceButton('blocked').props.onClick();
	const taskTitles=()=>byClass(byClass(mainRender(),'at-centertable')[0],'at-rowtitle').map(n=>n.children[0]);
	assert.deepEqual(taskTitles(),['#4 等待迁移验收']);
	waiting.blocked=false;
	assert.deepEqual(taskTitles(),[],'an empty drill result never silently expands to all tasks');
	waiting.blocked=true;
	sliceButton('all').props.onClick();
	assert.equal(taskTitles().length,5);
	const picker=()=>byClass(mainRender(),'at-slicepicker')[0];
	picker().props.onChange({target:{value:'blocked'}});
	assert.deepEqual(taskTitles(),['#4 等待迁移验收']);
	assert.equal(sliceButton('blocked').props['aria-pressed'],true);
	sliceButton('all').props.onClick();
	assert.equal(picker().props.value,'all');
	const initialOrder=bootstrap.tasks.map(row=>row.id);
	const [four,five]=['t4','t5'].map(id=>bootstrap.tasks.find(row=>row.id===id));
	four.createdAt=now-500;
	five.createdAt=now-200;
	assert.deepEqual(taskTitles().slice(0,2),['#5 根据评审交付','#4 等待迁移验收']);
	four.lastReplyAt=now;
	assert.deepEqual(taskTitles().slice(0,2),['#4 等待迁移验收','#5 根据评审交付']);
	sliceButton('pending').props.onClick();
	search().props.onChange({target:{value:'#'}});
	assert.deepEqual(taskTitles(),['#4 等待迁移验收','#5 根据评审交付']);
	five.updatedAt=now+1;
	assert.deepEqual(taskTitles(),['#5 根据评审交付','#4 等待迁移验收']);
	assert.deepEqual(bootstrap.tasks.map(row=>row.id),initialOrder);
	delete four.createdAt;delete four.lastReplyAt;delete five.createdAt;delete five.updatedAt;
	sliceButton('all').props.onClick();
	search().props.onChange({target:{value:'登录'}});
	const taskTable = byClass(mainRender(),'at-centertable')[0];
	const assignee = byClass(taskTable,'at-tasklink').find(link=>byClass(link,'at-avatar').length);
	let restored = 0;
	assignee.props.onClick({currentTarget:{isConnected:true,focus(){restored++;}}});
	assert.equal(byClass(mainRender(),'at-memberview').length,1);
	assert.equal(search().props.value,'登录');
	byClass(mainRender(),'at-memberviewhead')[0].children[0].props.onClick();
	assert.equal(byClass(mainRender(),'at-memberview').length,0);
	assert.equal(search().props.value,'登录');
	await new Promise(resolve => setTimeout(resolve, 0));
	assert.equal(restored,1);
	assert.equal(tabButton('center').props['aria-selected'],true);
	const changeView = index=>byClass(byClass(mainRender(),'at-taskcenter')[0],'at-mode')[0].children[index].props.onClick();
	changeView(1);
	const mapGrid = ()=>byClass(mainRender(),'at-mapgrid')[0];
	const lanes = ()=>byClass(mapGrid(),'at-maplane');
	const nodes = ()=>byClass(mapGrid(),'at-mapnode');
	const nodeButton = (i,idx)=>byClass(nodes()[i],'at-nodefoot')[0].children[idx].props.onClick();
	assert.equal(nodes().length,1);
	search().props.onChange({target:{value:'#5'}});
	assert.equal(lanes()[0].props['data-layer'],3,'search keeps the full dependency depth');
	search().props.onChange({target:{value:''}});
	assert.deepEqual(lanes().map(l=>byClass(l,'at-num').map(n=>n.children[0])),[['#1','#2'],['#3','#4'],['#5']]);
	assert.deepEqual(nodes().map(n=>n.props['data-wait']),[false,false,false,true,false]);
	// 坐标来自完整图，缩放/拖动不必量 DOM，也不会切断分支或跨层汇合。
	const lastCard=bootstrap.tasks.find(row=>row.id==='t5');
	lastCard.blockedBy.push('t1','t4');
	lastCard.blocked=true;
	const wirePaths=()=>byClass(mapGrid(),'at-mapwires')[0].children[0].children.flat();
	const edges=()=>wirePaths().filter(path=>!path.props['data-preview']);
	const tool=action=>byClass(mainRender(),'at-maptools')[0].children.find(el=>el.props?.['data-action']===action).props.onClick();
	const key=key=>mapGrid().props.onKeyDown({key,preventDefault(){},stopPropagation(){}});
	const transform=()=>byClass(mapGrid(),'at-mapscene')[0].props.style.transform;
	assert.equal(mapGrid().props['data-edges'],5);
	assert.equal(edges().find(path=>path.props['data-wait']).props['data-count'],3);
	assert.match(edges().find(path=>path.props['data-wait']).props.d,/H\d+V\d+H\d+V\d+/,'cross-layer link uses a gutter');
	const initialTransform=transform();
	tool('in');
	assert.ok(mapGrid().props['data-zoom']>1);
	tool('reset');
	assert.equal(mapGrid().props['data-zoom'],1);
	key('ArrowRight');
	assert.notEqual(transform(),initialTransform);
	const beforeDrag=transform();
	const target={closest:()=>null,setPointerCapture(){},focus(){}};
	const pointer={button:0,pointerId:2,clientX:200,clientY:100,currentTarget:target,target};
	mapGrid().props.onPointerDown(pointer);
	mapGrid().props.onPointerMove({...pointer,clientX:300,clientY:220});
	mapGrid().props.onPointerUp(pointer);
	assert.notEqual(transform(),beforeDrag);
	let blockedClick=false;
	mapGrid().props.onClickCapture({detail:1,preventDefault(){blockedClick=true;},stopPropagation(){}});
	assert.ok(blockedClick,'dragging does not accidentally open a task');
	key('0');
	assert.equal(transform(),initialTransform);
	assert.equal(mapGrid().props['data-edges'],5);
	lastCard.blockedBy.splice(1);
	lastCard.blocked=false;
	nodeButton(0,1);
	nodeButton(1,1);
	assert.equal(byClass(byClass(mainRender(),'at-comparison')[0],'at-mapnode').length,2);
	byClass(mainRender(),'at-workbench-dialog')[0].props.onClose();
	nodeButton(0,1);
	bootstrap.tasks.push({id:'loop',number:6,status:'pending',blockedBy:['loop']},{id:'lost',number:7,status:'pending',blockedBy:['missing']});
	assert.equal(byClass(lanes().at(-1),'at-mapnode').length,2,'cycles and missing references stay out of the starting layer');
	bootstrap.tasks.push(...earlier);
	assert.equal(mapGrid().props['data-nodes'],bootstrap.tasks.length);
	assert.ok(nodes().length<60,'only cards intersecting the viewport need DOM');
	tool('fit');
	assert.equal(nodes().length,0,'zoomed-out overview uses vector thumbnails');
	assert.equal(wirePaths().filter(path=>path.props['data-preview']).reduce((sum,path)=>sum+path.props['data-count'],0),bootstrap.tasks.length);
	assert.equal(mapGrid().props['data-edges'],4,'self-cycle still connected, missing predecessor never fabricated');
	tool('locate');
	assert.ok(nodes().some(node=>node.props['data-task-id']==='t1'));
	assert.equal(mapGrid().props['data-zoom'],1);
	bootstrap.tasks.length=originalCount;
	nodeButton(0,2);
	mainRender();
	await new Promise(resolve=>setTimeout(resolve,0));
	const replay = ()=>byClass(mainRender(),'at-replay')[0];
	assert.match(JSON.stringify(replay()),/补充证据/);
	const renderedBody = tree => byClass(tree,'at-message-body').find(row=>row.type==='div')?.children[0];
	assert.equal(renderedBody(replay())?.type,'dsh-markdown');
	assert.equal(renderedBody(replay())?.props.text,'补充证据');
	assert.doesNotMatch(JSON.stringify(replay()),/另一张卡|讨论/);
	assert.equal(byClass(replay(),'at-replaysteps')[0].children.flat().length,3);
	byClass(replay(),'at-btn')[0].props.onClick();
	assert.match(JSON.stringify(replay()),/首次提交/);
	const recordTab=key=>byClass(mainRender(),'at-recordnav')[0].children.flat().find(n=>n.props['data-records']===key);
	recordTab('discussions').props.onClick();
	const discussions = byClass(mainRender(),'at-historyitem');
	assert.deepEqual(discussions.map(n=>n.props['data-event-id']),['post']);
	assert.equal(renderedBody(discussions[0])?.type,'dsh-markdown');
	assert.equal(renderedBody(discussions[0])?.props.text,'讨论');
	recordTab('reviews').props.onClick();
	assert.deepEqual(byClass(mainRender(),'at-historyitem').map(n=>n.props['data-event-id']),['sub','qa']);
	recordTab('replay').props.onClick();
	const replyBox = ()=>byClass(mainRender(),'at-rbox')[0].children[0];
	const [original,related]=['t1','t3'].map(id=>bootstrap.tasks.find(row=>row.id===id));
	const beforeReview=[original.status,related.status];
	original.status=related.status='pending_acceptance';
	const sendCenter=()=>byClass(mainRender(),'at-centerinput')[0].props.onSubmit({preventDefault(){}});
	search().props.onChange({target:{value:'退回修改，补测空输入'}});
	replyBox().props.onChange({target:{value:'登录草稿'}});
	byClass(mainRender(),'at-relations')[0].children[1].children[0].children.flat().at(-1).props.onClick({});
	mainRender();
	assert.equal(replyBox().props.value,'');
	assert.match(JSON.stringify(byClass(mainRender(),'at-filternote')[0]),/#3/);
	await sendCenter();
	await sendCenter();
	assert.deepEqual(verdicts,[],'a context switch cannot redirect a review, even on repeated Enter');
	assert.match(JSON.stringify(byClass(mainRender(),'at-taskcenter')[0]),/centerDraftMoved/);
	assert.equal(search().props.value,'退回修改，补测空输入');
	byClass(mainRender(),'at-relations')[0].children[0].children[0].children.flat().at(-1).props.onClick({});
	mainRender();
	assert.equal(replyBox().props.value,'登录草稿');
	await sendCenter();
	assert.deepEqual(verdicts,[['task.request_changes','t1']],'the original task can still receive its draft');
	[original.status,related.status]=beforeReview;
	replyBox().props.onChange({target:{value:''}});
	changeView(0);
	byClass(mainRender(),'at-tabs')[0].props.onKeyDown({key:'Home',preventDefault(){},currentTarget:{querySelectorAll:()=>[]}});
	assert.equal(tabButton('main').props['aria-selected'],true);

	// R-04 防刷屏回归：管理视图的 UI children 不得携带超长技术原文
	// （失败 message 等调试串只允许出现在 hover title 属性里）。
	const oversize = [];
	const stringified = [];
	const walkStrings = (node) => {
		if (typeof node === 'string') {
			if (node.length > 200) oversize.push(node.slice(0, 60));
			if (node.includes('[object Object]')) stringified.push(node.slice(0, 80));
			return;
		}
		if (node && typeof node === 'object') {
			if (Array.isArray(node.children)) node.children.forEach(walkStrings);
			else if (node.children !== undefined) walkStrings(node.children);
		}
	};
	walkStrings(tree3);
	assert.deepEqual(oversize, [], 'no UI string may exceed 200 chars — long diagnostics belong in title attributes');
	assert.deepEqual(stringified, [], 'no object may be stringified into UI text ([object Object]) — read .id/.name from catalog rows');

	// #33 打开一条任务：Thread 面板（含 useFollowLatest）必须能渲染，滚动容器带上跟随接线。
	let onOpen = null;
	const findOpen = (node) => {
		if (onOpen !== null || node === null || typeof node !== 'object') return;
		if (Array.isArray(node)) { node.forEach(findOpen); return; }
		if (typeof node.props?.onOpen === 'function') { onOpen = node.props.onOpen; return; }
		if (Array.isArray(node.children)) node.children.forEach(findOpen);
		else if (node.children !== undefined) findOpen(node.children);
	};
	findOpen(tree3);
	assert.equal(typeof onOpen, 'function', 'a task card exposes onOpen');
	onOpen(bootstrap.tasks.find(task => task.id === 't2'));
	mainRender();
	const qaPanel = JSON.stringify(mainRender(), (key, value) => key === 'props' ? undefined : value);
	assert.match(qaPanel, /\.irreversibleHint/);
	assert.doesNotMatch(qaPanel, /\.humanQaHint/);
	assert.match(qaPanel, /\.stHumanQa/);
	onOpen({ id: 't1' });
	mainRender();
	const tree4 = mainRender();
	let rbody = null;
	const findBody = (node) => {
		if (rbody !== null || node === null || typeof node !== 'object') return;
		if (Array.isArray(node)) { node.forEach(findBody); return; }
		if (node.props?.className === 'at-rbody') { rbody = node; return; }
		if (Array.isArray(node.children)) node.children.forEach(findBody);
		else if (node.children !== undefined) findBody(node.children);
	};
	findBody(tree4);
	assert.ok(rbody, 'the thread panel renders after opening a task');
	assert.equal(typeof rbody.props.onScroll, 'function', 'the thread body tracks the reader position');
	assert.ok(rbody.props.ref && 'current' in rbody.props.ref, 'the thread body is measured through the follow hook');

	// 收件箱：状态写中文（不是 read / done 原文）；加人建议给每张卡和停摆成员各一个按钮，不是一个笼统的「打开 Task」。
	let inboxNav = null;
	const findNav = (node) => {
		if (inboxNav !== null || node === null || typeof node !== 'object') return;
		if (Array.isArray(node)) { node.forEach(findNav); return; }
		if (String(node.props?.className ?? '').startsWith('at-navrow') && 'aria-current' in (node.props ?? {})) { inboxNav = node; return; }
		if (Array.isArray(node.children)) node.children.forEach(findNav);
		else if (node.children !== undefined) findNav(node.children);
	};
	findNav(tree4);
	assert.ok(inboxNav, 'the inbox nav row renders');
	inboxNav.props.onClick();
	const inboxTab=section=>byType(byClass(mainRender(),'at-inboxnav')[0],'button').find(node=>node.props['data-inbox']===section);
	assert.equal(inboxTab('unread').props['aria-pressed'],true);
	assert.equal(byClass(mainRender(),'at-inboxstale').length,1);
	assert.equal(byClass(mainRender(),'at-inboxdone').length,0);
	for (const section of ['reviews','risks','history']) {
		inboxTab(section).props.onClick();
		assert.equal(inboxTab(section).props['aria-pressed'],true);
		assert.equal(byClass(mainRender(),'at-inboxpanel')[0].props.hidden,true,'decision draft remains mounted while reviewing other sections');
	}
	assert.equal(byClass(mainRender(),'at-inboxdone').length,2);
	assert.equal(byClass(mainRender(),'at-inboxstale2').length,0,'handled decisions are never flagged as overdue');
	const inboxStrings = [];
	const gather = (node) => {
		if (typeof node === 'string') inboxStrings.push(node);
		else if (Array.isArray(node)) node.forEach(gather);
		else if (node && typeof node === 'object') {
			if (Array.isArray(node.children)) node.children.forEach(gather);
			else if (node.children !== undefined) gather(node.children);
		}
	};
	gather(mainRender());
	// 本测试的 t() 返回键名：i2（done）、i3（read）显示状态文案；i3 有「恢复 成员」、有卡号的卡和按序号的卡各一个按钮。
	for (const key of ['inboxStateResolved', 'inboxStateRead', 'inboxRecoverMember', 'inboxOpenCard', 'inboxOpenCardN']) {
		assert.ok(inboxStrings.includes(`agentTeam.${key}`), `inbox shows ${key}`);
	}
	assert.ok(!inboxStrings.includes('read') && !inboxStrings.includes('done'), 'raw inbox states are not shown');
	assert.equal(inboxStrings.filter((text) => text === 'agentTeam.inboxOpenTask').length, 2, '只有 i1、i2 用「打开 Task」，加人建议不用');
	for (const [key, zh] of [['inboxStateRead', '已读'], ['inboxStateResolved', '已处理'], ['inboxOpenCard', '打开 #{number}'], ['inboxRecoverMember', '恢复 {name}']]) {
		assert.ok(source.includes(`${key}: '${zh}'`), `${key} 中文为「${zh}」`);
	}

	// 「恢复 墨渊」直接打开成员资料窗的模型页，「重试任务」就在窗里。
	let recover = null;
	const findRecover = (node) => {
		if (recover !== null || node === null || typeof node !== 'object') return;
		if (Array.isArray(node)) { node.forEach(findRecover); return; }
		if ([].concat(node.children).includes('agentTeam.inboxRecoverMember') && typeof node.props?.onClick === 'function') { recover = node; return; }
		if (Array.isArray(node.children)) node.children.forEach(findRecover);
		else if (node.children !== undefined) findRecover(node.children);
	};
	findRecover(mainRender());
	assert.ok(recover, 'the recover button renders');
	assert.match(recover.props.className, /at-btn-warn/);
	recover.props.onClick();
	mainRender();
	const profileStrings = [];
	const gatherProfile = (node) => {
		if (typeof node === 'string') profileStrings.push(node);
		else if (Array.isArray(node)) node.forEach(gatherProfile);
		else if (node && typeof node === 'object') {
			if (Array.isArray(node.children)) node.children.forEach(gatherProfile);
			else if (node.children !== undefined) gatherProfile(node.children);
		}
	};
	gatherProfile(mainRender());
	assert.ok(profileStrings.includes('agentTeam.memberProfileTitleName'), 'the member profile dialog opens');
	assert.ok(profileStrings.includes('agentTeam.retryTask'), 'the failed member profile shows 重试任务');
	assert.ok(byClass(mainRender(),'at-modelfields').length > 0, '恢复失败成员时直接进入模型设置');

	// #103: actually enter the dedicated page, rather than checking only source strings.
	const find = (node, pred) => {
		if (node === null || typeof node !== 'object') return null;
		if (!Array.isArray(node) && pred(node)) return node;
		for (const child of (Array.isArray(node) ? node : [].concat(node.children ?? []))) {
			const hit = find(child, pred);
			if (hit !== null) return hit;
		}
		return null;
	};
	const button = (tree, key) => find(tree, (node) => node.type === 'button' && find(node.children, (child) =>
		[].concat(child.children ?? []).includes('agentTeam.' + key)));
	{
		closeMemberProfile(memberProfile());
		byClass(mainRender(),'at-workspace-back')[0].props.onClick();
		tabButton('board').props.onClick();
		const overview = (view='progress') => {
			tabButton('situation').props.onClick();
			find(mainRender(), n=>n.props?.['data-overview-view']===view).props.onClick();
			assert.equal(find(mainRender(), n=>n.props?.['data-overview-view']===view).props['aria-pressed'],true);
		};
		const center = () => find(mainRender(), node => node.type === 'TaskCenter').props;
		overview();
		assert.equal(byClass(mainRender(),'at-quad').length,4);
		assert.equal(byClass(mainRender(),'at-overview-flow').length,4);
		assert.equal(byClass(mainRender(),'at-overview-memberstats').length,0);
		assert.ok(!find(mainRender(), n=>n.type==='DeliveryQuality'), 'cost report loads only on request');
		find(mainRender(),n=>n.props?.['data-overview-metric']==='accepted').props.onClick();
		assert.deepEqual(Array.from(center().initialIds), ['t3']);
		overview('evidence');
		assert.equal(byClass(mainRender(),'at-overview-tile').length,1,'only existing evidence cards are listed');
		assert.equal(byClass(mainRender(),'at-quad').length,0);
		overview('collaboration');
		const stats = byClass(mainRender(), 'at-overview-memberstats')[0].children.flat();
		assert.deepEqual(Array.from(stats, node => node.type), ['button', 'button', 'span']);
		stats[0].props.onClick();
		assert.deepEqual(Array.from(center().initialIds), ['t2']);
		assert.match(center().initialLabel, /墨渊/);
		bootstrap.overview.memberTasks.a2.active = [];
		assert.deepEqual(Array.from(center().initialIds), [], 'an empty live slice does not broaden to all tasks');
		bootstrap.overview.memberTasks.a2.active = ['t2'];
		overview('quality');
		await new Promise(resolve => setTimeout(resolve, 0));
		// #173: React 按同级 key 回收旧节点，键冲突会让每次刷新都留下一张旧表。
		const report = () => find(mainRender(), node => node.type === 'DeliveryQuality');
		const checkReport = () => {
			const panel = report();
			const usage = find(panel, node => node.type === 'ProjectUsage');
			const details = find(panel, node => node.type === 'details' && node.props?.key != null);
			assert.equal(byClass(panel, 'at-project-usage').length, 1);
			assert.notEqual(usage.props.key, details.props.key, '用量表与逐卡明细须有独立的标识');
			return panel;
		};
		let quality = checkReport();
		assert.deepEqual(qualityRequests, ['GET']);
		for (let refresh = 1; refresh <= 3; refresh++) {
			byClass(quality, 'at-qmore')[0].props.onClick();
			mainRender();
			await new Promise(resolve => setTimeout(resolve, 0));
			quality = checkReport();
			assert.equal(qualityRequests.length, refresh + 1, '每次刷新只查询一次');
		}
		const switchPeriod = value => find(report(), node => node.props?.['aria-label'] === 'agentTeam.qualityPeriod')
			.props.onChange({ target: { value } });
		switchPeriod('previous');
		assert.equal(byClass(report(), 'at-project-usage').length, 0, '上期无用量，不保留近 7 天的表格');
		switchPeriod('lifetime');
		checkReport();
		switchPeriod('week');
		quality = checkReport();
		assert.deepEqual(qualityRequests, ['GET', 'GET', 'GET', 'GET'], '切换周期使用已加载的数据');
		const tiles = byClass(quality, 'at-overview-tile');
		const usageTable = JSON.stringify(byClass(quality,'at-project-usage')[0]);
		assert.doesNotMatch(usageTable,/NaN%/, 'unreported input cannot define an unassigned share');
		assert.match(usageTable,/0\.0%/, 'a measured zero is a valid unassigned share');
		assert.equal(tiles[2].props.disabled, true, 'a sample containing only deleted cards cannot be opened');
		assert.equal(byClass(byClass(quality, 'at-quality-details')[1], 'at-tasklink').length, 2, 'only target and prerequisite still exist');
		find(quality,n=>n.props?.['data-usage']==='project').props.onClick();
		byClass(byClass(mainRender(),'at-usage-session')[0],'at-tasklink')[0].props.onClick();
		assert.equal(openedSessions.pop(),'delivered');
		const direct=()=>byClass(mainRender(),'at-direct-details')[0];
		assert.equal(byClass(direct(),'at-tasklink').length,2,'only one same-project task and one recorded session');
		byClass(direct(),'at-slices')[0].children.flat()[0].props.onClick();
		assert.equal(byClass(direct(),'at-tasklink').length,1);
		byClass(direct(),'at-tasklink')[0].props.onClick();
		assert.equal(openedSessions.pop(),'origin');
		tiles[0].props.onClick();
		assert.deepEqual(Array.from(center().initialIds), ['t3']);
		overview('collaboration');
		const spark = byClass(mainRender(), 'at-overview-spark')[0];
		assert.equal(byClass(spark, 'at-tasklink').length, 1, 'days without deliveries are not links');
		byClass(spark, 'at-tasklink')[0].props.onClick();
		assert.deepEqual(Array.from(center().initialIds), ['t3']);
		overview();
		byClass(mainRender(), 'at-qcount')[0].props.onClick();
		const columns = byClass(mainRender(), 'at-colcount');
		assert.deepEqual(columns.map(item => item.children[0]), [0, 0, 1, 0]);
		columns[2].props.onClick();
		assert.deepEqual(Array.from(center().initialIds), ['t2'], 'board counts preserve the quadrant filter');
		overview();
		bootstrap.inbox.push({ ...bootstrap.inbox[0], projectId: 'prj_other', ref: { title: '同编号的另一项目决策' } });
		byClass(mainRender(), 'at-quad-q1').flatMap(q => byClass(q, 'at-qitem'))[1].props.onClick({});
		assert.deepEqual(byClass(mainRender(), 'at-inboxtitle').map(item => item.children[0]), ['迁移脚本验收']);
		byClass(mainRender(), 'at-boardbar')[0].children[1].props.onClick();
		assert.equal(byClass(mainRender(), 'at-inboxtitle').length, 2,'clearing the decision scope shows all unread items, including other projects');
		bootstrap.inbox.pop();
		button(mainRender(),'teamManagement').props.onClick();
		mainRender();
		await new Promise(resolve => setTimeout(resolve, 0));
		const active = byClass(mainRender(), 'at-peopletasks')[0];
		await byClass(active, 'at-tasklink')[0].props.onClick();
		assert.deepEqual(Array.from(center().initialIds), ['t1'], 'people view resolves a member to active cards once per task');
	}
	const teamNav = button(mainRender(), 'teamManagement');
	assert.ok(teamNav, 'teams are discoverable in workbench navigation');
	teamNav.props.onClick();
	await new Promise((resolve) => setTimeout(resolve, 20));
	const teamTree = mainRender();
	assert.ok(find(teamTree,node=>node.type==='PeoplePage'),'team management opens across projects');
	assert.equal(find(teamTree,node=>node.type==='ProjectMembersPage'),null);
	const promptButton = (tree,key) => find(tree,node=>node.type==='button' && node.children?.includes('agentTeam.'+key));
	promptButton(teamTree,'teamPrompts').props.onClick();
	const editor = () => find(mainRender(),node=>node.type==='dsh-modal' && node.props.title==='agentTeam.teamPrompts');
	assert.equal(editor().props.description,'agentTeam.promptScope');
	await new Promise(resolve=>setTimeout(resolve,10));
	const promptText=()=>find(editor(),node=>node.type==='textarea').props;
	assert.equal(promptText().value,'现有报告');
	promptButton(editor(),'promptReset').props.onClick();
	assert.equal(promptText().value,'报告');
	find(editor(),node=>node.type==='select').props.onChange({target:{value:'advice'}});
	assert.equal(promptText().value,'核查依据');
	promptText().onChange({target:{value:'核查凭证。'}});
	promptButton(editor(),'prompt_lead').props.onClick();
	promptText().onChange({target:{value:' '}});
	assert.equal(promptButton(editor().props.footer,'promptSaveAll').props.disabled,true);
	promptText().onChange({target:{value:'先核对证据。'}});
	promptButton(editor(),'prompt_report').props.onClick();
	assert.equal(promptText().value,'报告');
	await promptButton(editor().props.footer,'promptSaveAll').props.onClick();
	assert.deepEqual(promptWrites,[{revision:'r1',changes:{report:null,lead:'先核对证据。',advice:'核查凭证。'}}]);
	assert.equal(editor(),null);
	const openRoster=()=>{
		byClass(mainRender(),'at-workspace-back')[0].props.onClick();
		byClass(mainRender(),'at-members-all')[0].props.onClick();
		return find(mainRender(),node=>node.type==='ProjectMembersPage');
	};
	const teamPage = openRoster();
	assert.equal(promptButton(teamPage,'teamPrompts'),null,'global prompts are not offered inside a project roster');
	assert.equal(teamPage.props.project.id, 'prj_t');
	assert.equal(find(teamPage,node=>node.type==='select'),null,'project switching uses the shared sidebar or mobile menu');
	assert.equal(byClass(teamPage,'at-agentfail').length,1,'each failed agent has a single visible failure label');
	const teamMemberRow = byClass(teamPage, 'at-agent')[0];
	byClass(teamMemberRow, 'at-agent-work')[0].props.onClick({});
	assert.equal(byClass(mainRender(), 'at-membertask').length, 1, 'one card for owner and assignee together');
	byClass(mainRender(), 'at-memberviewhead')[0].children[0].props.onClick();
	assert.ok(find(mainRender(), node => node.type === 'ProjectMembersPage'), 'member back returns to the project roster');
	await byClass(teamMemberRow, 'at-agentmain')[0].props.onClick();
	assert.deepEqual(openedSessions, ['session-a1'], 'the team page stays inside the plugin too');
	assert.ok(byClass(mainRender(),'at-memberchat').length);
	byClass(mainRender(),'at-memberviewhead')[0].children[0].props.onClick();
	byClass(teamMemberRow, 'at-agentmore')[0].props.onClick();
	const teamProfile = memberProfile();
	assert.ok(teamProfile, 'existing profile entry is available from the team page');
	closeMemberProfile(teamProfile);
	assert.equal(button(teamPage,'teamCompose'),null,'preset controls are scoped to their tab');
	button(mainRender(),'teamManagement').props.onClick();
	const teamTab = section=>byClass(mainRender(),'at-tab').find(node=>node.props['data-section']===section);
	teamTab('presets').props.onClick();
	await new Promise(resolve=>setImmediate(resolve));
	const presets = find(mainRender(),node=>node.type==='TeamPresetsPage');
	assert.equal(presets.props.selectedTeam.id, 'default');
	assert.equal(byClass(presets,'at-roster').length,0);
	assert.equal(button(presets, 'teamDelete'), null, 'built-in presets cannot be deleted');
	presets.props.onSelectTeam('custom');
	assert.ok(button(find(mainRender(), (node) => node.type === 'TeamPresetsPage'), 'teamDelete'));
	const composer = button(find(mainRender(), (node) => node.type === 'TeamPresetsPage'), 'teamCompose');
	assert.ok(composer, 'team preset creation is reachable without opening New Project');
	composer.props.onClick();
	const renderedComposer = find(mainRender(), (node) => node.type === 'TeamComposer');
	assert.ok(renderedComposer, 'existing team composer is reused');
	renderedComposer.props.onCancel();
	openRoster();
	const selector = find(mainRender(), node=>node.type==='ProjectRow' && node.props.project.id==='prj_other');
	byClass(selector,'at-prow')[0].props.onClick();
	const switching = find(mainRender(), (node) => node.type === 'ProjectMembersPage');
	assert.ok(switching.props.switching);
	assert.equal(button(switching, 'addAgent'), null, 'no stale member editing is offered while switching');
	await new Promise((resolve) => setTimeout(resolve, 20));
	const other = find(mainRender(), (node) => node.type === 'ProjectMembersPage');
	assert.equal(other.props.project.id, 'prj_other', 'project switch stays on project members');
	assert.deepEqual(Array.from(other.props.agents, (member) => member.id), ['a3'], 'new project gets only its own roster');
});

test('成员资料技能页确认后移除技能，取消/失败不改动并可在成功后刷新列表',async()=>{
	let failNext=false;
	const {data,render,find,tick,commands}=await dispatchHarness({
		setup(data){
			Object.assign(data.agents[0],{skills:['archify','nuwa-skill'],status:'idle',working:false});
		},
		async post(command){
			if(command.type==='member.skill.remove'){
				if(failNext){
					failNext=false;
					return {ok:false,status:409,json:async()=>({error:{code:'E_TEST_WRITE',message:'账本暂时拒绝这次写入'}})};
				}
				const member=data.agents.find((candidate)=>candidate.id===command.payload.memberId);
				member.skills=(member.skills??[]).filter((name)=>name!==command.payload.name);
				return {ok:true,json:async()=>({member,removed:true})};
			}
			return {ok:true,json:async()=>({})};
		},
	});
	const profile=()=>find(render(),'at-profile-editor');
	const removeButton=(skill='archify')=>byType(profile(),'button').find((node)=>node.props['aria-label']===`从成员移除技能 ${skill}`);
	const row=byClass(find(render(),'at-member-shortcuts'),'at-agent').find((node)=>find(node,'at-agentname').children[0]==='青岚');
	find(row,'at-agentmain').props.onClick({});
	await tick();
	byClass(render(),'at-memberprofile')[0].props.onClick();
	assert.ok(profile(),'点击成员资料打开弹层');
	const skillsTab=byType(profile(),'button').find((node)=>node.props.role==='tab' && JSON.stringify(node.children).includes('技能'));
	assert.ok(skillsTab,'成员资料存在技能页签');
	skillsTab.props.onClick();
	assert.equal(removeButton().type,'button');
	assert.equal(removeButton().props.disabled,false);
	assert.match(removeButton().props.title,/不删除 DSH 技能文件，也不影响其他成员/);
	assert.deepEqual(byClass(profile(),'at-tcskill').map((node)=>node.children[0]),['archify','nuwa-skill']);

	removeButton().props.onClick();
	await tick();
	const dialog=()=>byType(render(),'div').find((node)=>node.props?.role==='dialog' && node.props['aria-label']==='移除成员技能？');
	assert.ok(dialog(),'点击移除只打开确认框，不直接写入');
	const dialogButton=(label)=>byType(dialog(),'button').find((node)=>node.children.includes(label));
	assert.match(JSON.stringify(dialog()),/不删除已安装的 DSH 技能文件，也不影响其他成员/);
	assert.equal(commands.filter(({type})=>type==='member.skill.remove').length,0);
	dialogButton('取消').props.onClick();
	for(let i=0;i<3;i++)await tick();
	assert.equal(dialog(),undefined,'取消关闭确认框');
	assert.equal(commands.filter(({type})=>type==='member.skill.remove').length,0,'取消不发送命令');
	assert.deepEqual(data.agents[0].skills,['archify','nuwa-skill']);
	assert.ok(removeButton(),'取消后技能保留且仍可再次移除');

	failNext=true;
	removeButton().props.onClick();
	await tick();
	dialogButton('确定').props.onClick();
	for(let i=0;i<6;i++)await tick();
	const attempts=commands.filter(({type})=>type==='member.skill.remove');
	assert.equal(attempts.length,1,'失败请求只发送一次，不自动重发');
	assert.deepEqual(attempts[0].payload,{memberId:'a1',name:'archify'});
	assert.equal(find(profile(),'at-modalerror').children[0],'账本暂时拒绝这次写入');
	assert.ok(removeButton(),'失败后技能仍在，可再次发起移除');
	assert.deepEqual(data.agents[0].skills,['archify','nuwa-skill']);

	failNext=false;
	removeButton().props.onClick();
	await tick();
	assert.ok(dialog());
	dialogButton('确定').props.onClick();
	for(let i=0;i<8;i++)await tick();
	assert.equal(commands.filter(({type})=>type==='member.skill.remove').length,2);
	assert.deepEqual(data.agents[0].skills,['nuwa-skill'],'确认移除后投影刷新');
	assert.equal(removeButton(),undefined,'移除的技能胶囊消失');
	assert.ok(removeButton('nuwa-skill'),'其他技能不受影响');
	assert.deepEqual(byClass(profile(),'at-tcskill').map((node)=>node.children[0]),['nuwa-skill']);
	assert.ok(byClass(profile(),'at-modalmeta').find((node)=>JSON.stringify(node.children).includes('已从「青岚」移除技能「archify」')),'成功后显示移除回执');
	assert.equal(find(profile(),'at-modalerror'),undefined,'重试成功后旧错误已清除');
});

const updateInfo = {ok:true,current:'0.6.6',latest:'0.6.7',available:true,profile:'desktop',canInstall:true,checkedAt:1234567890};
const updateResponse = body => ({ok:body.ok,json:async()=>body});

test('插件更新检查由两个品牌栏共用，隐藏期间暂停，恢复时按六小时间隔检查',async()=>{
	const document=Object.assign(new EventTarget(),{hidden:true,createElement:()=>({dataset:{}}),head:{append(){}},querySelector:()=>null});
	const period=6*60*60*1000, requests=[],timers=new Map();
	let now=10000;
	const {render,find,tick,select,data}=await dispatchHarness({
		browser:{document,Date:class extends Date{static now(){return now;}},
			setTimeout(fn,ms){timers.set(ms,fn);return ms;},clearTimeout(ms){timers.delete(ms);}},
		pluginUpdate(url){requests.push(url);return updateResponse({...updateInfo,available:false,latest:updateInfo.current});},
	});
	const hide=value=>{document.hidden=value;document.dispatchEvent(new Event('visibilitychange'));};
	assert.equal(requests.length,0);
	hide(false);await tick();
	assert.equal(byClass(render(),'at-version').length,2);
	assert.equal(find(render(),'at-version').children[0],'v0.6.6');
	await select(data.projects[1]);
	assert.deepEqual(requests,['/ai-team/api/plugin-update']);
	now+=period;
	timers.get(period)();await tick();
	assert.equal(requests.length,2);
	hide(true);
	assert.ok(!timers.has(period));
	now+=period-1;
	hide(false);await tick();
	assert.equal(requests.length,2);
	hide(true);now+=2;hide(false);await tick();
	assert.equal(requests.length,3);
	find(render(),'at-version').props.onClick();
	assert.match(JSON.stringify(find(render(),'at-update')),/暂无可用更新/);
	await find(render(),'at-update-check').props.onClick();
	assert.equal(requests.at(-1),'/ai-team/api/plugin-update?refresh=1');
});

test('插件更新只在查看时加载纯文本说明，确认后单次安装，区分重启与热更新',async()=>{
	for(const restartRequired of [true,false]){
		const requests=[],notes='<img src=x onerror=alert(1)>\n改进团队管理';
		const {render,find,tick,commands}=await dispatchHarness({pluginUpdate(url,options){
			requests.push({url,options});
			if(options.method==='POST')return updateResponse({ok:true,version:'0.6.7',restartRequired});
			if(url.includes('/notes?'))return updateResponse({ok:true,version:'0.6.7',notes,url:'javascript:unsafe()'});
			return updateResponse(updateInfo);
		}});
		assert.equal(requests.length,1);
		const buttons=byClass(render(),'at-version-new');
		assert.equal(buttons.length,2);
		assert.match(buttons[1].children[0],/0\.6\.7/);
		buttons[1].props.onClick();render();await tick();
		assert.equal(requests[1].url,'/ai-team/api/plugin-update/notes?version=0.6.7');
		const panel=()=>find(render(),'at-update');
		assert.equal(find(panel(),'at-update-notes').children[0],notes);
		assert.equal(byType(panel(),'img').length,0);
		assert.equal(byType(panel(),'a')[0].props.href,'https://github.com/suifei/dsh-ai-team/releases/tag/v0.6.7');
		const confirm=()=>find(render(),'WorkbenchDialog');
		find(panel(),'at-update-install').props.onClick();
		assert.match(JSON.stringify(confirm()),/desktop/);
		byType(confirm(),'button')[0].props.onClick();await tick();
		assert.equal(requests.length,2);
		const install=find(panel(),'at-update-install').props.onClick;
		install();install();
		assert.equal(requests.length,2);
		byType(confirm(),'button')[1].props.onClick();await tick();
		assert.equal(requests.length,3);
		assert.equal(requests[2].url,'/ai-team/api/plugin-update');
		assert.equal(requests[2].options.headers['X-AI-Team-Update'],'confirm');
		assert.deepEqual(JSON.parse(requests[2].options.body),{version:'0.6.7',confirm:true});
		assert.match(JSON.stringify(panel()),restartRequired?/重启 DSH/:/刷新工作台/);
		assert.ok(!find(panel(),'at-update-install'));
		assert.equal(commands.length,0);
	}
});

test('插件更新后台失败保持安静，手动检查和重新打开时重新核对可安装状态，安装失败不重发',async()=>{
	const checks=[],command='dsh plugin --profile desktop add @suifei/dsh-ai-team@0.6.7';
	let posts=0;
	const {render,find,tick}=await dispatchHarness({pluginUpdate(url,options){
		if(options.method==='POST'){posts++;return updateResponse({ok:false,error:{message:'安装前检测到会话正在运行'}});}
		if(url.includes('/notes?'))throw new Error('offline');
		checks.push(url);
		if(checks.length===1)throw new Error('offline');
		if(checks.length===2)return updateResponse({...updateInfo,canInstall:false,reason:'其他项目正在工作',command});
		if(checks.length===3)return updateResponse(updateInfo);
		return updateResponse({...updateInfo,canInstall:false,restartRequired:true,reason:'已装好，等待重启'});
	}});
	const click=name=>find(render(),'at-'+name).props.onClick();
	const panel=()=>find(render(),'at-update');
	assert.ok(!panel());
	assert.doesNotMatch(JSON.stringify(render()),/offline/);
	click('version');await tick();render();await tick();
	assert.equal(checks[1],'/ai-team/api/plugin-update?refresh=1');
	assert.ok(!find(panel(),'at-update-install'));
	assert.match(JSON.stringify(panel()),/其他项目正在工作/);
	assert.equal(byType(panel(),'code')[0].children[0],command);
	assert.match(JSON.stringify(panel()),/暂时无法获取更新内容/);
	assert.match(byType(panel(),'a')[0].props.href,/releases\/tag\/v0\.6\.7$/);
	click('update-close');click('version');await tick();
	assert.equal(checks[2],'/ai-team/api/plugin-update');
	click('update-install');
	byType(find(render(),'WorkbenchDialog'),'button')[1].props.onClick();await tick();
	assert.match(JSON.stringify(panel()),/安装前检测到会话正在运行/);
	assert.ok(!find(panel(),'at-update-install'));
	await click('update-check');
	assert.match(JSON.stringify(panel()),/已装好，等待重启/);
	assert.ok(!find(panel(),'at-update-install'));
	assert.equal(posts,1);
});

test('插件更新安装回执中断时先核对版本，关闭重开不重复安装',async()=>{
	let posts=0;
	const {render,find,tick}=await dispatchHarness({pluginUpdate(url,options){
		if(options.method==='POST'){posts++;throw new TypeError('Failed to fetch');}
		return updateResponse(url.includes('/notes?')?{ok:true,version:'0.6.7',notes:'改进讨论'}:updateInfo);
	}});
	const click=name=>find(render(),'at-'+name).props.onClick();
	click('version');
	click('update-install');
	byType(find(render(),'WorkbenchDialog'),'button')[1].props.onClick();await tick();
	click('update-close');click('version');await tick();
	assert.equal(posts,1);
	assert.match(JSON.stringify(find(render(),'at-update')),/DSH 插件管理中核对版本/);
	assert.ok(!find(render(),'at-update-install'));
});

test('品牌栏提供GitHub Star与QQ群入口，QQ弹层显示群号二维码、可关闭且不写项目',async()=>{
	const {data,render,find,tick,commands}=await dispatchHarness();
	const before={revision:data.revision,commands:commands.length};
	const stars=byType(render(),'a').filter((node)=>node.props?.['data-community']==='github');
	const qqButtons=byType(render(),'button').filter((node)=>node.props?.['data-community']==='qq');
	assert.equal(stars.length,2,'桌面侧栏与窄屏顶栏各有一份入口');
	assert.equal(qqButtons.length,2);
	for(const star of stars){
		assert.equal(star.props.className,'at-communitylink at-communitystar');
		assert.equal(star.props.href,'https://github.com/suifei/dsh-ai-team');
		assert.equal(star.props.target,'_blank');
		assert.match(star.props.rel,/noopener/);
		assert.match(star.props.rel,/noreferrer/);
		assert.equal(star.props['aria-label'],'给文渊阁仓库点 Star');
		assert.equal(byType(star,'svg').length,1,'星形图标是内联SVG，不需网络资源');
	}
	for(const button of qqButtons){
		assert.equal(button.props.className,'at-communitylink at-communityqq');
		assert.equal(button.props['aria-haspopup'],'dialog');
		assert.equal(button.props['aria-expanded'],'false');
		assert.match(button.props.title,/515567968/);
		assert.match(button.props['aria-label'],/点击查看二维码/);
		assert.equal(byType(button,'svg').length,1);
	}
	assert.equal(find(render(),'at-community'),undefined);
	qqButtons[1].props.onClick();
	await tick();
	render();
	const dialog=find(render(),'at-community');
	assert.ok(dialog,'点击QQ图标显示群号与二维码');
	assert.equal(dialog.props.role,'dialog');
	assert.equal(dialog.props['aria-modal'],'true');
	assert.equal(dialog.props['aria-label'],'问题反馈 QQ 群');
	assert.match(JSON.stringify(dialog),/问题反馈 QQ 群 515567968 二维码/);
	assert.match(JSON.stringify(dialog),/遇到安装、使用或插件兼容性问题/);
	assert.match(JSON.stringify(dialog),/手机 QQ 扫码加入/);
	const image=byType(dialog,'img')[0];
	assert.equal(image.props.src,'/ai-team/api/community/qq-group.jpg');
	assert.equal(image.props.alt,'问题反馈 QQ 群 515567968 二维码');
	assert.equal(image.props.width,256);
	assert.equal(byClass(dialog,'at-communitynumber')[0].children[0],'515567968');
	assert.ok(byClass(render(),'at-communitylink').every((node)=>node.props['data-community']!=='qq'||node.props['aria-expanded']==='true'));
	assert.deepEqual({revision:data.revision,commands:commands.length},before,'打开QQ群弹层不读模型、不发送命令、不写账本');
	byClass(dialog,'at-communityclose')[0].props.onClick();
	await tick();
	render();
	assert.equal(find(render(),'at-community'),undefined,'关闭按钮收起弹层');
	assert.ok(byType(render(),'button').filter((node)=>node.props?.['data-community']==='qq').every((button)=>button.props['aria-expanded']==='false'));
});

test('排着队的消息列在输入框上面：插话发送、收回来改、不要了；刚好轮到了就说一声',async()=>{
	const file={type:'file',attachment:{attachmentId:'f',bytes:10,name:'规格.pdf'}}, row=(id,body,attachments=[])=>({id,messageId:'m'+id,body,attachments,at:now});
	let late=false;
	const {data,commands,render,find,tick}=await dispatchHarness({
		setup(data){ data.stream.push({id:'on',kind:'human_message',seq:50,at:now,body:'做个导出',author:{kind:'human',name:'你'},turn:'working'}); data.talking=true; data.queue=[row(7,'再加个筛选'),row(8,'照这个做',[file]),row(9,'不要了的')]; },
		post(command){ if(late) return {ok:false,json:async()=>({error:{code:'E_CONFLICT',message:'x'}})}; data.queue=data.queue.filter((one)=>one.id!==command.payload.id); return {ok:true,json:async()=>({ok:true})}; },
	});
	const composer=()=>find(render(),'Composer'), rows=()=>byType(byClass(composer(),'at-queue'),'li'), words=(node)=>node.children.flat().map((child)=>child?.props?.className==='at-queueactions'?null:child?.children?.[0]).filter(Boolean);
	const buttons=(node)=>Object.fromEntries(byType(node,'button').map((one)=>[one.children[0],one.props])), press=async(at,name)=>{ buttons(rows()[at])[name].onClick(); for(let i=0;i<6;i+=1){await tick();render();} };
	const said=()=>commands.map(({type,payload})=>({type,...payload}));

	assert.deepEqual(rows().map(words),[['再加个筛选'],['照这个做','规格.pdf'],['不要了的']]);
	assert.equal(byClass(composer(),'at-queuehead')[0].children[0],'3 条排队消息'); assert.equal(byClass(render(),'at-turn')[0].children[0],'正在处理');
	assert.equal(find(composer(),'at-send').children[0],'排队发送','前面还有没处理完的，说清楚是排队');
	assert.deepEqual(Object.entries(buttons(rows()[1])).map(([name,{disabled}])=>[name,disabled]),[['插话发送',false],['编辑',true],['删除',false]]); assert.match(buttons(rows()[1])['编辑'].title,/带了附件，不能编辑/);
	assert.equal(buttons(rows()[0])['插话发送']['aria-label'],'插话发送：再加个筛选','读屏的人分得清是哪一条');

	composer().props.onDraft('写了一半'); await press(0,'编辑'); assert.equal(composer().props.draft,'写了一半\n再加个筛选','收回来接在写了一半的后面，不盖掉');
	await press(1,'删除'); await press(0,'插话发送');
	assert.deepEqual(said(),[{type:'message.withdraw',id:7},{type:'message.withdraw',id:9},{type:'message.send_now',id:8}]);
	assert.equal(byClass(composer(),'at-queue').length,0,'没有排队的，就什么都不显示');

	data.queue=[row(10,'刚好轮到')]; await composer().props.onSend(); for(let i=0;i<4;i+=1){await tick();render();} late=true; data.queue=[row(10,'刚好轮到')]; const draft=composer().props.draft;
	await press(0,'编辑'); assert.equal(find(render(),'at-notetext').children[0],'这条已经轮到了，正在处理。'); assert.equal(composer().props.draft,draft,'没收回来，就不放进输入框');
	data.talking=false; await press(0,'删除'); assert.equal(find(composer(),'at-send').children[0],'排队发送','没人在处理，可是前面还有排着的');
	late=false; data.queue=[]; composer().props.onDraft('再说一句'); await composer().props.onSend(); for(let i=0;i<4;i+=1){await tick();render();} assert.equal(find(composer(),'at-send').children[0],'发送');
});

test('在成员对话、任务讨论、快速交办里说的话，都进负责人那里的同一个队列，页面说清楚交给了谁、排在第几',async()=>{
	const passed=[]; let next=0;
	const {data,render,find,panel,editor,update,send,open,tick,commands}=await dispatchHarness({
		setup(data){ data.queue=[]; data.tasks[0].number='T1'; },
		history:()=>({ok:true,json:async()=>({projectId:'prj_t',memberId:'a1',sessionId:null,messages:[]})}),
		post(command){
			passed.push(command.type); const id='m'+(next+=1); data.queue.push({id:next,messageId:id,body:command.payload.body,attachments:[],at:now});
			return {ok:true,json:async()=>({ok:true,...(command.type==='stream.post'?{event:{id,seq:100+next}}:{forwarded:'pmo'})})};
		},
	});
	const settle=async()=>{for(let i=0;i<6;i+=1){await tick();render();}}, notice=()=>find(find(render(),'at-memberchat'),'at-chatnotice').children[0];
	data.projects[0].owner='a2'; data.projects[0].runState='stopped'; data.agents[1].status='idle';

	find(render(),'at-agentmain').props.onClick({}); find(render(),'at-memberchat'); await settle();
	assert.equal(notice(),'会交给负责人 墨渊，由他安排。回复写在主对话里','项目停着，说的话照样有人回，不说“只会唤醒这位成员”');
	update(find(find(render(),'at-memberchat'),'textarea').props,'先别动数据库'); find(find(render(),'at-memberchat'),'at-send').props.onClick(); await settle();
	assert.equal(notice(),'已交给负责人，按顺序处理。回复写在主对话里。'); assert.equal(find(find(render(),'at-memberchat'),'textarea').props.value,'');
	update(find(find(render(),'at-memberchat'),'textarea').props,'再说一句'); assert.equal(notice(),'会交给负责人 墨渊，由他安排。回复写在主对话里'); update(find(find(render(),'at-memberchat'),'textarea').props,'');

	find(render(),'MemberView').props.onBack(); await settle(); find(render(),'TeamPulse').props.onOpen(data.tasks[0]); await settle();
	const thread=()=>find(render(),'ThreadPanel'), box=()=>find(byClass(thread(),'at-rbox')[0],'textarea').props;
	assert.match(JSON.stringify(byClass(thread(),'at-rhmeta')[0]),/#T1/,'还在计划里的任务，叫法和团队说的一样');
	assert.equal(box()['aria-label'],'这项任务要改什么、问什么，告诉负责人…'); thread().props.onReplyChange('标题改短一点'); await settle(); await thread().props.onReplySend(); await settle();
	assert.equal(thread().props.note,'已交给负责人，按顺序处理。回复写在主对话里。'); assert.equal(thread().props.reply,'');

	data.projects[0].runState='running'; data.stream.push({id:'on',kind:'human_message',seq:50,at:now,body:'做个导出',author:{kind:'human'},turn:'working'}); data.talking=true;
	open(); update(editor(),'做个报表'); send().onClick(); await settle();
	assert.deepEqual(passed,['member.message','thread.post','stream.post']); assert.equal(commands[1].payload.body,'标题改短一点');
	const receipt=()=>JSON.stringify(find(panel(),'at-quick-receipt')); assert.match(receipt(),/排队中，前面还有 3 条/);
	data.stream.push({id:'m3',kind:'human_message',seq:103,at:now,body:'做个报表',author:{kind:'human'},turn:'working'}); data.queue.length=0; assert.match(receipt(),/等待负责人回复或建卡/);
	data.stream.push({id:'r',kind:'milestone',seq:104,at:now,body:'好',author:{kind:'agent'},answers:['m3']}); assert.doesNotMatch(receipt(),/等待负责人|排队中/,'负责人答了这句，就不再等'); assert.match(receipt(),/查看交办记录/);
});

/** 一块界面上看得见的字。 */
const textOf=(node)=>node===null||node===undefined||typeof node==='boolean'?'':typeof node!=='object'?String(node):Array.isArray(node)?node.map(textOf).join(''):node.type==='dsh-markdown'?node.props.text:textOf(node.children);

/** 新核心带的项目：一条卡住的、一条审过合并的、一条还在计划里的；负责人问了一句，又提了一版方案。 */
function coreProject(data) {
	const work=(state,more={})=>({state,kind:'code',tries:0,returns:0,best:null,stuck:null,detail:'写 src/a.mjs',accept:'测试全过',checks:['npm test'],...more}), task=(id,number,title,status,more)=>({id,number,title,status,ownerId:'a2',owner:'墨渊',revision:1,blockedBy:[],resultDefinition:'写 src/a.mjs\n\n验收标准：测试全过',createdAt:now,updatedAt:now,...more});
	Object.assign(data,{core:{running:1,limit:3,max:8},queue:[],talking:false,gitMode:null,planOptions:null,follows:{},concurrency:{running:1,limit:3,hostLimit:8,configuredLimit:3,available:2,source:'project',queue:[],paused:false},
		tasks:[task('core_T1',1,'加导出','in_progress',{assigneeId:'a1',assignee:'青岚',work:work('blocked',{tries:3,returns:1,best:'通过 7，失败 2',stuck:'接口文档和测试对不上，不知道听谁的'})}),
			task('core_T2',2,'加筛选','done',{assigneeId:'a1',assignee:'青岚',work:work('done'),gitIntegration:{state:'integrated',commit:'0123456789abcdef'},completedAt:now}),
			task('core_T3',3,'加合计','pending_acceptance',{assigneeId:'a1',assignee:'青岚',reviewTargetId:'a2',reviewTargetName:'墨渊',work:work('in_review')}), task('core_T4','T4','写手册','pending',{blocked:true,blockedBy:['core_T1'],work:work('planned')})],
		goalProgress:{goals:[{id:'G2',title:'能导出 CSV',taskIds:['core_T1','core_T2','core_T3','core_T4'],done:1,cancelled:0,currentId:'core_T1'}],focus:'core_T1',updatedAt:now,completed:0},
		stream:[{id:'s1',seq:1,kind:'milestone',at:now,author:{name:'墨渊',kind:'agent'},body:'表头用中文还是英文？',ask:{id:'core_4',kind:'question'}},{id:'s2',seq:2,kind:'milestone',at:now,author:{name:'墨渊',kind:'agent'},body:'方案（提案 #2）\n1. 能导出 CSV',ask:{id:'core_5',kind:'proposal',proposal:2}},{id:'s3',seq:3,kind:'milestone',at:now,author:{name:'墨渊',kind:'agent'},body:'老早的一句'}],
		inbox:[{id:'core_4',memberId:'h1',type:'decision_required',requiresDecision:true,state:'unread',createdAt:now,ref:{core:'question',humanOnly:true,title:'表头用中文还是英文？',questions:[{id:'reply',text:'表头用中文还是英文？'}]}},
			{id:'core_5',memberId:'h1',type:'decision_required',requiresDecision:true,state:'unread',createdAt:now,ref:{core:'proposal',humanOnly:true,title:'方案等你确认（提案 #2）',proposal:2,questions:[{id:'reply',text:'方案（提案 #2）\n1. 能导出 CSV',options:['确认']}]}}]});
	data.quadrants.q1={count:2,items:[],taskIds:[],inboxIds:['core_4','core_5']}; data.projects[0].owner='a2'; data.agents[1].status='idle'; delete data.agents[1].lastFailure;
}

test('新核心的项目：等着人类的提案和提问，在对话里、收件箱里点一下就能回答；换过一版的，说清楚为什么没办成',async()=>{
	let late=false; const {data,commands,render,find,tick}=await dispatchHarness({ setup:coreProject, post:()=>late?{ok:false,json:async()=>({error:{message:'这件事已经不用回答了'}})}:{ok:true,json:async()=>({ok:true})} });
	const settle=async()=>{for(let i=0;i<6;i+=1){await tick();render();}}, said=()=>commands.map(({type,payload})=>({type,...payload})), named=(node,name)=>byType(node,'button').find((one)=>textOf(one).includes(name));
	const asks=()=>byClass(render(),'at-ask'); assert.deepEqual(asks().map((one)=>one.props['data-ask']),['question','proposal'],'只有等着人类的两句有'); assert.match(textOf(asks()[0]),/等你回答.*直接在下面回答就行/); assert.equal(byType(asks()[0],'button').length,0);
	assert.match(textOf(asks()[1]),/等你确认.*要改的地方直接写在下面/); assert.match(textOf(find(render(),'at-askjump')),/2 件事等你回答/);
	named(asks()[1],'确认提案 #2').props.onClick(); await settle(); assert.deepEqual(said(),[{type:'decision.answer',itemId:'core_5',answers:[{id:'reply',value:'确认'}]}]);
	late=true; named(asks()[1],'确认提案 #2').props.onClick(); await settle(); assert.equal(find(render(),'at-notetext').children[0],'这件事已经不用回答了'); late=false; commands.length=0;

	find(render(),'at-pending').props.onClick(); await settle(); const items=()=>byClass(render(),'at-inboxitem'); assert.deepEqual(items().map((one)=>textOf(find(one,'at-inboxtitle'))),['等你回答','等你确认 · 提案 #2']);
	const box=(at)=>find(items()[at],'textarea').props, answer=(at)=>named(items()[at],'回答').props; assert.equal(answer(0).disabled,true,'没写就不能交'); assert.ok(find(items()[1],'MessageBody'),'内容和对话里的一样');
	box(0).onChange({target:{value:' 用中文 '}}); await settle(); answer(0).onClick(); await settle(); assert.deepEqual(said(),[{type:'decision.answer',itemId:'core_4',answers:[{id:'reply',value:'用中文'}]}]);
	named(items()[1],'确认提案 #2').props.onClick(); await settle(); assert.deepEqual(said()[1],{type:'decision.answer',itemId:'core_5',answers:[{id:'reply',value:'确认'}]});
	named(items()[1],'去对话里看').props.onClick(); await settle(); assert.match(textOf(find(render(),'at-msg-highlight')),/方案（提案 #2）/);
	find(render(),'at-askjump').props.onClick(); await settle(); assert.match(textOf(find(render(),'at-msg-highlight')),/表头用中文还是英文/,'先问的先答'); data.stream.splice(0,1); find(render(),'at-askjump').props.onClick(); await settle(); assert.deepEqual(items().map((one)=>textOf(find(one,'at-inboxtitle'))),['等你回答'],'那一句太早，对话里翻不到，就在收件箱里答');
	data.inbox=[]; data.quadrants.q1={count:0,items:[],taskIds:[],inboxIds:[]}; find(render(),'at-workspace-back').props.onClick(); await settle(); assert.equal(find(render(),'at-askjump'),undefined,'都答过了就不再提');
});

test('新核心的项目：卡住、返工看得出来，任务里写着卡在哪和每次尝试；手动改任务、派单、关注这些办不到的，一个都不给',async()=>{
	const {data,render,find,tick,commands,open,panel}=await dispatchHarness({ setup:coreProject, post:()=>({ok:true,json:async()=>({ok:true,event:{id:'e',seq:9}})}), events:()=>({events:[
		{id:'core_T1_e1',seq:1,type:'task/created',taskId:'core_T1',at:now,text:'加导出',evidence:[]},{id:'core_T1_e2',seq:2,type:'task/attempted',taskId:'core_T1',at:now,text:'',evidence:[],attempt:{n:3,model:'m1',approach:'换个写法',before:'通过 5，失败 4',after:'通过 7，失败 2',output:'not ok 1',verdict:'better',notes:['少了表头'],current:true}},
		{id:'core_T1_e3',seq:3,type:'task/blocked',taskId:'core_T1',at:now,text:'接口文档和测试对不上',author:'青岚',evidence:[]}],sessions:[{ref:'s-1',member:'青岚',role:'agent',kind:'code',at:now,ms:90_000,steps:12,input:3000,output:400,cached:0,outcome:'error'}],runs:[],actions:[],incompleteSessions:false}) });
	const settle=async()=>{for(let i=0;i<6;i+=1){await tick();render();}}, labels=(node)=>byType(node,'button').map(textOf);
	assert.equal(byClass(render(),'at-follow').length,0); assert.equal(find(render(),'Composer').props.onMode,null); assert.equal(find(render(),'Composer').props.mentions,true,'@ 成员照样能用');
	find(render(),'at-project-controls').props.onClick(); assert.deepEqual(byClass(find(render(),'at-project-dialog'),'at-project-action').map((one)=>textOf(one).replace(/[开关]$/,'')),['天网','更换目录','常驻任务','项目运行','生成交接文档','归档项目']); find(render(),'at-project-dialog').props.onClose();
	open(); assert.equal(find(panel(),'at-quick-manual'),undefined,'任务由团队自己发布'); panel().props.onClose();

	byType(render(),'button').find((one)=>one.props['data-tab']==='board').props.onClick(); await settle(); const cards=()=>byClass(render(),'at-card'), card=(title)=>cards().find((one)=>textOf(one).includes(title));
	assert.match(textOf(card('加导出')),/卡住了.*接口文档和测试对不上，不知道听谁的 · 已试 3 次 · 退回过 1 次 · 最好的一次：通过 7，失败 2/); assert.match(textOf(card('写手册')),/Task #T4计划中/); assert.doesNotMatch(textOf(card('加合计')),/已试|退回/); assert.equal(byClass(render(),'at-follow').length,0);
	find(card('加导出'),'at-ct').props.onClick({}); await settle(); const thread=()=>find(render(),'ThreadPanel'), detail=()=>textOf(find(thread(),'TaskDetail'));
	assert.match(detail(),/卡在哪.*接口文档和测试对不上.*要做什么.*写 src\/a\.mjs.*验收标准.*测试全过.*验收命令.*npm test/); assert.ok(!labels(thread()).some((name)=>/转为任务|取消任务|改派|重新打开|关注/.test(name)),labels(thread()).join('|'));
	thread().props.onLoadEvents('core_T1'); await settle(); const records=()=>textOf(find(thread(),'TaskRecords')); assert.match(records(),/开过的会话 1 次.*青岚.*开发.*出错.*12 步.*1\.5.*3,400 Token/); assert.match(records(),/第 3 次尝试.*换个写法.*通过 5，失败 4 → 通过 7，失败 2.*有进步.*m1.*少了表头.*not ok 1.*卡住/s);
	thread().props.onOpen(data.tasks[2]); await settle(); assert.equal(find(thread(),'AcceptancePanel'),undefined,'QA 在审，不用人类点通过'); thread().props.onOpen(data.tasks[1]); await settle(); assert.match(detail(),/已合进主分支，提交 0123456789/);

	byType(render(),'button').find((one)=>one.props['data-tab']==='center').props.onClick(); await settle(); const center=()=>find(render(),'TaskCenter'); await center().props.onSend('验收通过',[data.tasks[2]],null,null); assert.deepEqual([commands.at(-1).type,commands.at(-1).payload.taskIds],['stream.post',['core_T3']],'说给负责人听，不去动任务');
	const slice=byType(center(),'button').find((one)=>one.props['data-slice']==='blocked'); assert.match(textOf(slice),/2$/,'等前置的和做不下去的都算');
	const {default:nothing,...slots}=find(render(),'Concurrency').props; assert.equal(slots.projectId,'prj_t'); assert.match(textOf(find(render(),'at-concurrency')),/1\/3/); assert.equal(find(render(),'at-concurrency-queue'),undefined); find(render(),'at-concurrency').props.onClick(); assert.match(textOf(find(render(),'at-concurrency-dialog')),/项目设置8.*max_sessions/s);
	byType(render(),'button').find((one)=>one.props['data-tab']==='main').props.onClick(); await settle(); find(render(),'at-goalbutton').props.onClick({}); assert.match(textOf(find(render(),'at-goal-dialog')),/G2 能导出 CSV/); assert.equal(find(render(),'at-flow-trigger'),undefined);
});

test('接管项目：主对话与收件箱都有这一次的选项，点哪一项只发哪一项', async () => {
	const options = ['提交', '直接开工'], id = 'core_-5432';
	const { commands, render, find, tick } = await dispatchHarness({ setup(data) {
		coreProject(data); data.stream[0].ask = { id, kind: 'setup', options }; data.stream[0].body = '旧项目有本地修改';
		const item = data.inbox[0]; item.id = id; item.ref.core = 'setup'; item.ref.questions[0] = { id: 'reply', text: data.stream[0].body, options }; data.quadrants.q1.inboxIds[0] = id;
	}, post: () => ({ ok: true, json: async () => ({ ok: true }) }) });
	const click = async (box, label) => { const button = byType(box, 'button').find(one=>textOf(one) === label); assert.ok(button, label); button.props.onClick(); for (let n=0; n<6; n++) { await tick(); render(); } };
	await click(byClass(render(),'at-ask')[0], '直接开工'); find(render(),'at-pending').props.onClick(); await tick(); await click(byClass(render(),'at-inboxitem')[0], '提交');
	assert.deepEqual(commands.map(({ type, payload }) => [type, payload.itemId, payload.answers[0].value]), [['decision.answer',id,'直接开工'],['decision.answer',id,'提交']]);
});

test('本机项目：成员招回不再激活旧会话，新增成员录入个性，规则页指明本机配置', async () => {
	const { render, commands, find, tick, update } = await dispatchHarness({ setup: coreProject, post: () => ({ ok:true, json:async()=>({ok:true,member:{id:'m-new'}}) }) });
	const pick = id => { find(render(),'at-find-open').props.onClick(); find(render(),'at-find-results').children.flat().find(row=>row?.props?.['data-find-id']===id).props.onClick(); };
	assert.match(find(render(), 'Composer').props.t('coreComposer'), /负责人/);
	pick('action:members'); const members = () => find(render(),'ProjectMembersPage').props; await members().onRecruit({id:'old'});
	assert.deepEqual(commands.map(row=>row.type), ['member.rejoin']); members().onAdd();
	const form = () => byType(render(), 'form').find(one=>one.props?.['aria-label'] && byClass(one,'at-addtabs').length);
	byType(find(form(),'at-addtabs'),'button')[1].props.onClick(); update(byType(find(form(),'at-fieldrow'),'input')[0].props,'小图');
	update(byType(form(),'textarea')[0].props,'先画草图'); form().props.onSubmit({preventDefault(){}}); for(let n=0;n<6;n++){await tick();render();}
	assert.equal(commands.find(row=>row.type==='member.add')?.payload.personality, '先画草图'); assert.ok(!commands.some(row=>row.type==='member.activate'));
	pick('team:prompts'); assert.match(textOf(render()), /\.ai-team\/config.yaml/); assert.match(textOf(render()), /\.ai-team\/TEAM.md/);
});

test('看板数字只算四列里的任务：已取消和没有接着做的旧任务只留在任务中心', async () => {
	const {render,find,tick,update}=await dispatchHarness({setup(data){coreProject(data);data.tasks.push({...data.tasks[0],number:9,id:'old',title:'升级前的旧任务',work:{state:'earlier'},status:'cancelled'});}});
	const tab = name => byType(render(),'button').find(one=>one.props['data-tab']===name).props.onClick();
	tab('board');await tick(); const board=()=>find(render(),'at-board-tools'); assert.match(textOf(board()),/4 项/);
	update(find(board(),'input').props,'升级前的旧任务');assert.match(textOf(board()),/0 项/);assert.equal(byClass(render(),'at-card').length,0);
	tab('center');await tick();assert.match(textOf(render()),/升级前的旧任务/);
});
