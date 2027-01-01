# @suifei/agent-task-hub

几个智能体（或者几个人）一起干活的任务中心。谁做什么、做到哪一步、大家约好了什么、人类说过什么，都在一个 SQLite 文件里。规则由程序强制执行，不靠谁自觉。

```js
import { Hub } from '@suifei/agent-task-hub';

const hub = new Hub(file);

const plan = hub.propose('做一个命令行记事本', [{ id: 'G1', text: '能记、能查' }]);      // PMO 提出目标
hub.confirm(plan);                                                                       // 人类同意了
hub.saveWbs({ goals: ['G1'], confirm: plan, leaves: [                                    // PMO 拆成任务
	{ id: 'T1', goal: 'G1', title: '存到文件', accept: '重新打开以后还在' },
	{ id: 'T2', goal: 'G1', title: '按日期查', accept: '查得到某一天的', deps: ['T1'] },
] });

hub.myWork('青岚');                                  // 工程师报到。有人在线，才把能做的发布出来
const [id] = hub.claim('青岚');                      // 领一条。T2 要等 T1，现在领不到
hub.submit('青岚', id, { mode: 'code', head: commit, note: '用 JSON 存的' });

const since = hub.agreements.live;                   // QA 审查，对照的是这时候的共识
const work = hub.dispatch('白砚');
hub.verdict('白砚', work.id, { head: work.head, pass: true, agreed: since });

if (!hub.held(id)) hub.merged(id, commit);           // 你把代码合进主分支，再告诉它
```

- **目标只有人类能定。** 写进计划的是人类同意过的原文，PMO 改不了一个字。
- **没有审查过就完成不了。** 交上来的、审查的、合并的必须是同一份，中间换过就作废。
- **约好的事变了，谁都绕不过去。** 审查以后共识有变化，合并之前会拦下来，再审一次。
- **几个程序可以一起用。** 八个程序同时抢 120 条任务，没有一条领重。
- **哪一刻断电都接得上。** 说过写好了的都在，写到一半的一点都没有。
- 不调用模型，不碰 git，没有依赖。里面都是同步的数据库操作。

## 任务怎么走

如果以前的任务已经编到了 #7，第一次发布之前调 `hub.numberFrom(8)`，以后就从 #8 往下排。已经发过的编号不会重用。可以和其他导入操作放在同一个 `hub.tx` 里。

计划里的任务，依赖都做完了、有人在线、手上有空位（每人 `quota` 条），就发布出来。发布以后有七种状态：

| `status` | | 接下来 |
|---|---|---|
| `open` | 等人领 | `claim` |
| `claimed` | 有人在做 | `submit` 交付；`block` 做不下去 |
| `in_review` | 等审查，或者正在审 | `verdict` |
| `changes_requested` | 打回了，原来的人接着改 | `submit`、`block` |
| `merging` | 审查通过，等合并 | `merged`；合不进去就 `sendBack` |
| `blocked` | 做不下去，或者没法判断对错 | PMO 用 `resolve`：重新做、再审一次、不做了 |
| `closed` | `result` 是 `done` 或者 `void` | |

任务可以留给指定的人（`who`）：他在线，别人就领不到；他不在了，谁都能领。留给他的够他忙了，多出来的先不发布，不耽误别人。没写的，谁有空谁领。

领了任务要隔一阵报到一次（`myWork`），过了租期（`lease`，默认 5 分钟）没有动静，`sweep` 就把它收回来给别人。

交的东西有三种（`mode`）：`code` 是一个提交；`solved` 是早就解决了它的那个提交；答复类的任务交 `reply`，一段文字。提交是真是假、测试过没过，由你先查清楚再交进来，这里只管规则。

登记了项目命令（`setCommands`），你去试跑，用 `commandsVerified` 写回结果。跑不通的时候，编程任务只发布标了 `setup` 的那几条，修好了再放开。

### 改目标，叫停

人类说停，`pause({ byHuman: true })`：不再发新的活，审到一半的作废，正在写的可以写完；只有 `resume({ byHuman: true })` 能解除。

要改目标，PMO 重新提案，人类同意以后 `pause({ confirm })`，改完计划再 `resume({ changes })`。每条没关闭的任务都要写明是照旧、改写还是不做了，漏一条就不让恢复。

## 不合规则会怎样

抛出 `Refused`，什么都没有改。`message` 是英文，说得出哪里不对、该怎么办，可以直接拿给模型看：

```js
try { hub.submit('玄策', id, { mode: 'code', head: commit, note: '我也做好了' }); } catch (error) {
	if (!(error instanceof Refused)) throw error;
	console.log(error.message);                       // This task now belongs to someone else
}
```

一次写几件事，用 `hub.tx(() => { … })` 包起来：要么全有，要么全无。

## 共识

全队都要照做的事：补充的需求、设计、约定、查明的事实。

```js
const said = hub.chat.hear('日期一律用横线', 'done');                                                                   // 人类说的话，记下是哪一句
const { row } = hub.agreements.record({ kind: 'requirement', text: '日期写成 2026-12-31', why: '人类说的', said });     // 凭这一句，才算人类定的
hub.agreements.active(hub.issue(2));                                                                                    // 做第 2 条任务要遵守哪些
```

- 分量是人类 > PMO > 工程师。分量轻的改不了分量重的；人类定的，只有他后来说的话能改。
- 工程师在任务里提的（`{ by, issue }`），和产物一起审，任务完成才对全队生效；任务不做了，跟着作废。
- 只增不改。旧的被取代或者取消（`kind: 'cancel'`），原文、原因、是谁定的都留着。
- `applies` 写目标或者任务的编号，就只管它们；不写就是整个项目。

正在干活的人怎么知道变了：开场时记下 `agreements.live`，之后用 `agreements.changes(任务, 记下的)` 问有没有和自己有关的变化。

## 和人类的对话

人类说的话排着队，一次给 PMO 一句，答完再给下一句：

```js
hub.chat.hear('加一个导出功能');
const rows = hub.chat.hand(hub.chat.queue().slice(0, 1));      // 交给 PMO。断在半路，recover 会把它放回队里，排在最前面
hub.chat.reply('好，导出成 CSV', rows);
hub.chat.heard(rows);
```

- `sendNow(编号)` 挑一句马上送，不排队；`withdraw(编号)` 撤回还没轮到的。
- 要让人类看到的话都在 `untold()` 里，送到他眼前以后叫 `told(编号)`。没送到的，重新打开还在。
- `conversation()` 是给模型看的，排着队的还不在里面；`screen()` 是人类眼前的，说了就在。

## 自己的句子

程序有时候要自己说话，比如“审查之后共识有变化”。存下来的是句子的名字和参数，看的时候才写成文字，所以同一条留言，给模型看是英文，给人类看是他的语言：

```js
hub.block('青岚', 2, '缺接口文档');
hub.talk(2)[0].body;             // → 'Gave up: 缺接口文档'
hub.talk(2, 'zh')[0].body;       // → '放弃：缺接口文档'
```

自带中文和英文。要别的语言、别的说法，把 `render` 传进来；`language` 告诉它人类用哪种语言。

`hub.history(编号)` 是这条任务走过的每一步：谁、什么时候、做了什么（`step`），留了什么话。`talk` 只有留言。

## 重新打开、几个程序一起用

- 只有一个程序在用时，传 `{ exclusive: true }`，从打开到 `close()`，别的程序再打开会被拒绝；打开以后先叫一次 `recover()`，上次断在半路的都放回去。程序被杀掉、断电，锁自己就没了。
- 几个程序一起用时，不要传它，也不要叫 `recover()`：别人正在做的会被当成断在半路。
- 以前版本建的文件，打开时自动升级，做到一半断电会整步退回。更新的版本建的，不会去动它，抛出 `Refused`。
- 每次写完都等到真正写到盘上才算数。macOS 上一次大约 4 毫秒，比不等慢，换来的是断电丢不了刚说写好的。

## 要知道的

- 角色只有四种：人类、PMO、工程师、QA。名字随便起，一个人可以既是工程师又是 QA，但是审自己的活这里不拦。
- 查记录用 `list(类别, 条件)` 和 `count(类别, 条件)`，条件只有“等于”和“其中之一”。库里能查什么、每个字段是什么意思，都写在 `index.d.ts` 里。
- 什么时候定的都记着：目标是人类点头的那一刻（`at`），任务的要求是写下、改过的那一刻（`written_at`，状态变了不算）。两处说法不一样，看得出哪一处是后来的。
- 想在内容变了的时候做点什么，传 `changed`。一次写几件事只叫一声；什么都没变的不叫。
- 文件放在本机的盘上。网络盘的文件锁靠不住，SQLite 在上面可能会坏。
- 程序正开着它的时候，不要在同一个进程里用普通的读文件方式打开它（读、复制、算校验和都算）。在 macOS 和 Linux 上，读完一关，这个进程在它上面的锁就全没了：别的程序会当成没人在用，把还没并进去的日志删掉。要看就用 SQLite 打开，要备份就用 `VACUUM INTO`。
- 需要 Node 22.19 以上，用的是它自带的 SQLite。Node 22 会打印一行“实验功能”的提示，不影响使用。
