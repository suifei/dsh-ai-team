/** 记录的叫法：用哪种语言写，都查得到同一条。 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { LANGUAGES } from '../../intent/lib/languages.js';
import { NAMES, reference } from '../lib/names.js';
import { languageOf, plain, tokens } from '../lib/text.js';

test('记录的编号，用哪种语言写都认得', () => {
	const at = (text) => { const row = reference(text); return row && `${row.kind}:${row.rest}`; };
	for (const text of ['agreement 2', 'Agreement #2', '共识 2', '共识2', '共识＃２', '共識 2', '合意 2', '합의 2', 'consenso 2', 'Vereinbarung 2', 'соглашение 2', 'thỏa thuận 2', 'ustalenie 2', 'afspraak 2', 'ข้อตกลง 2']) assert.equal(at(text), 'agreement:2', text);
	assert.equal(at('session 12'), 'session:12'); assert.equal(at('会话 12'), 'session:12'); assert.equal(at('chat 37'), 'chat:37'); assert.equal(at('对话'), 'chat:'); assert.equal(at('会話 3'), 'chat:3'); assert.equal(at('proposal 1'), 'proposal:1');
	assert.equal(at('任务 T3'), 'task:t3'); assert.equal(at('task T3'), 'task:t3'); assert.equal(at('issue 5'), 'task:5'); assert.equal(at('目标 G1'), 'goal:g1'); assert.equal(at('skill review'), 'skill:review'); assert.equal(at('技能 审查'), 'skill:审查');
	for (const text of ['this session', '本次会话', 'このセッション', 'cette session']) assert.equal(at(text), 'current:', text);
	for (const [text, want] of Object.entries({ 'agreement#2': 'agreement:2', 'task5': 'task:5', 'session:12': 'session:12', '技能审查': 'skill:审查', 'project commands': 'project:', '项目命令': 'project:', '项目': 'project:', 'docs': 'document:', '文档': 'document:', 'memory': 'memory:', 'long-term memory 2': 'memory:2', 'team rules': 'rules:', '守则': 'rules:', 'index': 'index:', '目录': 'index:' })) assert.equal(at(text), want, text);
	for (const text of ['docs/设计.md', 'taskbar.md', 'sessions.md', 'T3', '#5', 'G1', 'README.md', '']) assert.equal(at(text), null, text);
});

test('每种语言的每一个叫法都指到它那一类；意图库里加了语言，这里也要加', () => {
	assert.deepEqual(Object.keys(NAMES), Object.keys(LANGUAGES));
	for (const [language, row] of Object.entries(NAMES)) for (const [kind, list] of Object.entries(row)) for (const word of list.split('|')) { assert.notEqual(word, '', `${language}.${kind}`); assert.equal(reference(word)?.kind, kind, `${language}.${kind} ${word}`); }
});

test('认得出人类用中文；看不出来的不猜。分词按文字的写法来，比较名字不看大小写和重音', () => {
	assert.equal(languageOf(['ok', '帮我做一个记账工具']), 'zh'); assert.equal(languageOf(['家計簿アプリを作って']), 'ja'); assert.equal(languageOf(['build me a todo app', 'Haz una app']), null); assert.equal(languageOf([]), null); assert.equal(languageOf(['@墨渊 @青岚 build it']), null, '名字不算'); assert.equal(languageOf(['@墨渊 build it', '好的']), 'zh');
	assert.deepEqual(tokens('日期用 formatDate(date) 输出'), ['日', '期', '用', 'formatdate', 'date', '输', '出']); assert.deepEqual(tokens('データを保存'), ['デ', 'ー', 'タ', 'を', '保', '存']); assert.deepEqual(tokens('Größe der Datei_1'), ['größe', 'der', 'datei_1']); assert.deepEqual(tokens('！？ …'), []); assert.deepEqual(tokens(null), ['null']);
	assert.equal(plain('  Ｃｒéｅｒ  LE dépôt!! '), 'creer le depot'); assert.equal(plain('「共识 2」'), '共识 2'); assert.equal(plain(null), '');
});
