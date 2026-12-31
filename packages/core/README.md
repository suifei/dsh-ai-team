# 多 Agent 协同核心

让几个模型像一个开发团队那样干活：一个 PMO 和人类对话、出方案、拆任务，几个工程师各在自己的 git worktree 里写代码，QA 按任务说明审查，程序负责跑测试、合并、重试和断电恢复。

流程由程序控制，模型只负责想和写。一条任务现在是什么状态、能变成什么、谁能动它，都在任务库里，不靠模型自觉。

它不依赖任何 agent 软件。你的软件只要能跑一次模型会话，就能接上来。

## 先看它跑起来

自带一个最小的宿主，在终端里用。只要一个 `chat/completions` 接口：

```bash
AI_TEAM_URL=http://127.0.0.1:8000/v1 AI_TEAM_MODEL=模型名 node examples/terminal/main.js ./我的项目
```

然后像和人说话一样打字。目录还不是 git 仓库时，它会先问要不要创建；PMO 给出方案后，回一句“好”就开工；说“停一下”就停；做完了会告诉你。按 Ctrl-C 退出，下次打开接着做。

PMO 还在忙的时候接着打，说的话排队，一句一句处理。要改它正在处理的那句，在前面加一个 `!`，马上送过去。

## 接到你的软件里

只有一个类，`Project`，一个项目目录建一个。

```js
import { Project } from '@suifei/ai-team-core';

const project = new Project({
	root: '/path/to/project',
	language: 'zh',
	roster: () => ({
		pmo: { name: '墨渊', models: [{ provider: 'p', model: 'm' }] },
		agents: [{ name: '青岚', models: [{ provider: 'p', model: 'm' }] }],
		qas: [{ name: '白砚', models: [{ provider: 'p', model: 'm' }] }],
	}),
	session,                          // 开一次模型会话，见下一节
	tell: (text) => chat.show(text),  // 有话要告诉人类
	offLimits: [appDir, credentials], // 你自己的代码和登录凭据，成员的工具碰不得
	changed: () => ui.redraw(),       // 有变化，用 project.view() 重新画
});

await project.open();                 // 能开工就开工，差什么就告诉人类
chat.on('message', (text) => project.say(text));
// 退出时
await project.close();
```

| 你调它 | 做什么 |
|---|---|
| `open()` | 看一遍能不能开工。没有仓库、认不出主分支、设置写错，它会自己和人类说清楚 |
| `say(text, { files, note, now, ref })` | 人类说的每句话都送进来，不用你判断是闲聊还是命令 |
| `sendNow(id)` `withdraw(id)` | 排着队的一句，“立即发送”或者撤回，见[人类说的话](#人类说的话) |
| `view()` | 目标、任务、留言、约定、提案、排着队的话、谁在忙，文字都已经是人类的语言 |
| `halt()` `proceed()` | “停止”和“继续”按钮 |
| `rest()` `start()` | 放下所有会话但保留记录；接着做 |
| `look()` | 成员变了、又可以开会话了，马上看一遍 |
| `close()` | 关掉。任务都在项目目录里，下次打开接着做 |

所有类型和说明在 [index.d.ts](index.d.ts)。

## 人类说的话

- “停”“继续”、对提案说“好”，程序当场就办，不等模型。
- 说法认不全的（“都歇会儿吧”“整呗”），先问一次模型是不是这几种意思，几秒钟就有答案。是就照办，并告诉人类是怎么理解的；拿不准的交给 PMO。模型用不了的时候，前面那条照样管用。
- 别的话排队：PMO 一次处理一句，答完再处理下一句，后面排着的它看不到。`say` 返回 `queued` 就是前面还有。
- 人类想改正在处理的那句，就从队里挑一句“立即发送”（`sendNow(id)`），或者说的时候就给 `now: true`：下一步就送进正在跑的会话。发布任务、记约定这类收不回来的事，PMO 看完它才能接着做。
- `view().queue` 是还没答完的话和各自的状态，拿它画队列和按钮。回复会一条一条来，`tell` 的 `answers` 写明答的是哪几句，用的是你给的 `ref`。
- 断电、断线、会话出错，排着队的一句都不会丢，先后也不变。

## 你要给它的：session

`session(spec)` 开一次全新的模型会话，跑到结束，返回结果。核心不管你用哪家模型、哪种协议，只要求下面这些做到。照着 [examples/terminal/session.js](examples/terminal/session.js) 写最快，二百来行。

- **提示词**：`spec.system` 是唯一的系统提示词，`spec.brief` 是第一条用户消息，一个字都不改，也不加别的指令。
- **工具**：模型拿到的正好是 `spec.baseTools` 里你有的那些，加上 `spec.tools`。别的一个都不能有。
- **先问 guard**：每次用自带工具之前调 `spec.guard(工具名, 参数)`。返回文字就是不许，把这段文字当作工具结果。参数名用 `command`、`workdir`、`file_path`、`path`，模型写程序来调工具的，程序放 `code`；不一样就先换过来。
- **结束**：`spec.tools` 的 `run` 返回带 `end` 的对象时，会话到此为止，不再问模型。
- **中途的通知**：人类立即发送的话、共识变了，都从这里来。每个工具返回后调一次 `spec.news()`，有内容就作为用户消息放进会话（写法和第一条一样：`text` 后面跟着 `attachments`），模型下一步就要看到。同一步里已经有通知时，标了 `final` 的工具先不执行。
- **叫停**：`spec.signal` 一响，正在等的模型、正在跑的命令都马上放下。
- **服务抖动**：出错先原地等着再试，等到 `spec.patience` 毫秒还不行才返回 `down`。前面读过的东西很贵，不要一出错就丢掉整次会话。
- **选择题**：`spec.choice` 有内容时，这次只要回答一道选择题：没有工具，一问一答，把选中的那一项放进 `text`。人类在等，所以要快：用模型最低的思考档，不带项目规则，也不用显示成一次会话。你那边有专门的决策模型，可以直接把 `choice` 交给它。
- **到头了**：回复或上下文到了模型的上限，返回 `steps`。返回之前在同一个会话里再问一次 `spec.handoff`，把答案放进 `handoff`，下一次会话就不用从头查起。
- **登记**：问模型之前调 `spec.begun(会话编号)`；把项目的规则文件（`AGENTS.md`）带进会话，并用 `spec.loaded(['AGENTS.md'])` 说出来。
- **想多久都等**：不要给模型的回应设几分钟的时限。模型想得久的时候可以一个字都不发。

### 写完怎么知道对不对

```js
import test from 'node:test';
import { contract } from '@suifei/ai-team-core/contract';

contract(test, async ({ url, models }) => ({
	session,                                        // 你写的
	library,                                        // 可以没有 pages、path、standing，但要有 transcript
	model: (name) => ({ provider: 'fake', model: name }),
	close: async () => {},
}));
```

它自己开一个假的模型服务，按剧本回答，看你实际发了什么、做了什么。上面每一点都有对应的一条，没通过会说清楚差在哪。确实做不到的，写进第三个参数 `{ except: { 编号: '原因' } }`，不要悄悄略过。

## 还可以给它的：library

都只读，所有成员共享，用 `read_memory` 一个工具查：

- `transcript(ref)`：一次会话的经过。工程师能看到 PMO 当时怎么和人类说的，QA 能看到工程师试过什么。
- `pages()`：技能和 MCP。
- `path(file)`：人类发来的文件在本机的哪里。
- `standing()`：人类在界面上写的长期指令。

## 它往项目里写什么

全部在 `.ai-team/` 里，这个目录不进 git：

| 文件 | 内容 |
|---|---|
| `hub.db` | 任务库：目标、计划、任务、留言、约定、对话、用量 |
| `TEAM.md` | 团队守则，每次会话都先读。和 `AGENTS.md` 冲突时以它为准。人类可以直接改 |
| `config.yaml` | 设置，可以没有 |
| `wt/` | 每条任务自己的工作目录 |

代码只通过合并进主分支。每次合并前先在一份干净的副本里合好、跑完全部测试，测试少了一条都不合。`AGENTS.md` 是人类的，程序不写它。

## 设置

`<项目>/.ai-team/config.yaml` 覆盖 `~/.ai-team/config.yaml`，再覆盖默认值。写错了会直接告诉人类错在哪一项。

| 名字 | 默认 | 意思 |
|---|---|---|
| `main` | 自动识别 | 主分支 |
| `quota` | 3 | 每个工程师同时在手的任务数 |
| `max_sessions` | 8 | 同时跑几次模型会话 |
| `poll_seconds` | 30 | 空闲时多久看一遍 |
| `lease_minutes` | 5 | 工程师失联多久，任务退回待领取 |
| `command_minutes` | 30 | 项目的一条命令最多跑多久 |
| `retry_minutes` | 10 | 模型服务断了，多久再试 |
| `roles.<pmo\|agent\|qa>.models` | 宿主给的 | 从弱到强。弱的做不出来，换强的接着做 |
| `roles.<pmo\|agent\|qa>.prompt` | 无 | 加在这个角色提示词后面的话 |

没有“最多做几轮、最多用多少 token”这类设置：程序不替模型喊停，要停由人类说。

## 语言

给模型看的一律是英文。说给人类听的用人类的语言，现在有中文和英文，看他说的话自己换；存的是句子的名字和参数，加一种语言只要在 [lib/messages.js](lib/messages.js) 里照着再写一份。人类的“好”“停”“继续”认 20 种语言，词表在 [lib/languages.js](lib/languages.js)。

## 不保证的

- `guard` 防的是走错地方，不是恶意代码。它只看得到命令的文字：去改核心和宿主的代码、停掉宿主的进程、用 git、动任务目录以外的项目文件，写明了就拦得住，绕个弯就拦不住。成员的命令以你的身份在本机运行，要真正隔离，在宿主那一层用系统的沙箱。
- 同一个项目同时只能由一个程序打开。第二个打开时，会请人类先关掉前一个。
- 需要 git 和 Node 22.19 以上。

## 开发

```bash
npm test
```

`test/` 里 git、项目命令、任务库都是真的，只有模型由剧本扮演。改了任务的状态规则，要同时改 `test/states.test.js` 里的那张表。
