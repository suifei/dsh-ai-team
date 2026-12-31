#!/usr/bin/env node
/**
 * 在终端里带一个团队。打一行字就是对 PMO 说一句话；@文件路径 把文件一起发过去；Ctrl-C 退出，下次打开接着做。
 * 说的话排着队，一句一句处理。! 开头的不排队，马上送给正在忙的 PMO，用来改它手上的那句；单独一个 ! 把排在最前面的一句马上送过去。
 *
 *   AI_TEAM_URL=http://127.0.0.1:8000/v1 AI_TEAM_MODEL=模型名 node main.js <项目目录>
 *
 * 需要密钥时放在环境变量 AI_TEAM_KEY 里。各个角色用不同的模型，写在项目的 .ai-team/config.yaml 里。
 * 问模型的地址和密钥只有宿主知道：核心拿不到，成员跑的命令也继承不到。
 */
import { existsSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { Project } from '../../index.js';
import { createHost } from './session.js';

const { AI_TEAM_URL: url, AI_TEAM_KEY: key, AI_TEAM_MODEL: model, AI_TEAM_LANGUAGE: language = Intl.DateTimeFormat().resolvedOptions().locale } = process.env, [root = '.'] = process.argv.slice(2);
delete process.env.AI_TEAM_KEY;                                                                    // 成员跑的命令会继承环境变量
if (!url || !model) { console.error('Set AI_TEAM_URL (up to /v1) and AI_TEAM_MODEL.'); process.exit(2); }

const at = resolve(root), { session, library } = createHost({ url, key, dir: join(at, '.ai-team', 'sessions') }), member = (name) => ({ name, models: [{ model }] });
const team = { pmo: member('Ada'), agents: [member('Ben'), member('Cleo')], qas: [member('Dora')] };
const files = (line) => [...line.matchAll(/(?:^|\s)@(\S+)/g)].map(([, path]) => resolve(at, path)).filter(existsSync).map((path) => ({ type: /^\.(?:png|jpe?g|gif|webp)$/i.test(extname(path)) ? 'image' : 'file', name: basename(path), path }));

/** 只说有变化的任务，一条一行。 */
const seen = new Map();
function progress() {
	for (const { id, number, title, status, owner, reviewer, round } of project.view().tasks) {
		const now = [status, status === 'in_review' ? reviewer : owner, round > 0 && `round ${round}`].filter(Boolean).join(', ');
		if (seen.get(id) !== now) { seen.set(id, now); if (status !== 'planned') console.log(`  · ${number ? `#${number}` : id} ${title}: ${now}`); }
	}
}
const project = new Project({ root: at, language, session, library, roster: () => team, tell: (text, { answers = [] }) => console.log(`\n${answers.map((line) => `> ${line}\n`).join('')}${text}\n`), changed: progress });

const input = createInterface({ input: process.stdin });
input.on('line', async (line) => {
	const now = line.startsWith('!'), text = line.slice(now ? 1 : 0).trim(), next = now && !text ? project.view().queue.find((row) => row.state === 'waiting') : null;
	if (next) await project.sendNow(next.id);
	else if (text && await project.say(text, { files: files(text), ref: text, now }) === 'queued') console.log(`  · ${project.view().queue.filter((row) => row.state === 'waiting').length} waiting`);
});
let leaving = false;
const leave = async () => { if (leaving) return; leaving = true; input.close(); await project.close(); process.exit(0); };
process.on('SIGINT', leave).on('SIGTERM', leave);
await project.open();
