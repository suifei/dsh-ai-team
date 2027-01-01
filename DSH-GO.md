# DSH Go：查看本机项目与远程协作

本机项目请先在运行 DSH 的主机上安装或更新插件。在连接该主机的会话中输入 `/ai-team 概览`，可查看待处理、执行、待审、完成和受阻情况。计划编号如 `#T4`，发布后使用任务编号如 `#10`。无需开启旧版 PMO 自动开关。`/ai-team 任务` 与 `/ai-team 分派` 确认后把要求交给负责人，不会直接修改看板。

要核对升级前的改动、选择主分支、确认提案或查看任务完整历史，请在主机工作台操作。本轮用自动化测试核对了文本和工具卡，未在手机实机验证。远程协作的交付流程未变。

## 历史适配记录：0.4.214

> 状态：0.4.214 候选实现与真实链路复验记录；尚未发布。
>
> 适用范围：DSH Go 经 `ds-harness-remote` / DSH Remote 连接运行 DSH 的主机。旧的 DSH Go 原生桥接模式、对应代码/清单/截图/文案已从本仓库移除，不再作为安装或开发路径。

## 1. Remote-only 提供什么

文渊阁只使用 DSH 对全部主机开放的原生能力：

- **斜杠命令**：`/ai-team` 仍是完整帮助与已有建队/开工/编制/任务/分派入口；新增只读 `/ai-team 概览`（ASCII 别名 `/ai-team overview`），直接返回当前项目、目标、运行与自动调度状态、任务状态计数、团队人数/执行人数、受阻任务、收件箱未读数和前 5 项未完成任务。无需模型、无需工作区参数、不写账本。
- **只读工具 `wenyuan_overview`**：人类主会话可调用，参数 `{}`。它只投影既有 `service.bootstrap()` 状态，不调用 `team` 的成员写入动作，不返回工作区绝对路径。DSH Go 在工具结果成功时，把 `output.presentationMeta["dsh-go/view"]` 画为原生只读卡片：项目名/目标、进行中/待验收/待领取/已完成四项指标、团队/执行人数、收件箱、受阻数、自动调度、前 5 项未完成任务及剩余提示。卡片没有写入按钮；写入仍走原 `/ai-team` 命令或 Web 工作台。
- **技能 `wenyuan-overview`**：在用户想看文渊阁进展时，引导模型调用一次 `wenyuan_overview` 并做简短摘要；成员专用 `team` 工具继续拒绝非成员会话，不用它冒充人类概览。
- **兼容降级**：工具卡只用旧版 App 也认识的 v1 组件（`stack/text/row/metric/keyValue/list/callout`），预算 8 KiB / 40 节点。视图构建抛错、无效 JSON 或超限返回 `{}`，只退回普通工具行，不让模型工具调用失败；读取未就绪或失败返回 `ok:false`，不出卡。返回的视图/摘要是无损 JSON，不含 NaN、undefined、Date 或路径。
- **分发不变**：仍是同一个 npm 包 `@suifei/dsh-ai-team`，同一份 DSH Host bundle + Web 客户端。DSH Go 已在普通工具行/宿主命令中支持这些能力，不另发 Remote 专用 App 或插件。经 DSH Remote 时安装/更新仍须在 Host 终端执行，App 只管理已装插件开关。

## 2. 对应的实现入口

| 行为 | 唯一实现/接入点 |
|---|---|
| 状态快照、文本摘要、v1 视图、防失败工具卡边界、工具定义 | `lib/host/wenyuan-overview.js` |
| 注册人类可用只读工具、读取宿主当前 boot 状态 | `index.js` 的 `createWenyuanOverviewTool` 注册；项目数据只读自既有 `service.bootstrap()` |
| `/ai-team 概览` / `overview` | `lib/host/session-team-command.js` 的只读命令分支；`index.js` 提供同一快照的文本投影 |
| DSH rc5 工具枚举 | `index.js` `toolDefinitions()`：优先 `tools.getAll()`，兼容旧 `tools.definitions()`；health 的 `teamTool` / `skilloptTools` 与权限诊断共用 |
| 技能 | `skills/wenyuan-overview/SKILL.md`（随 npm 包 `skills/**/*` 分发） |
| 旧的 App 原生插槽 | 已全部移除：`package.json` 无 `dshGo`，无 `lib/host/dsh-go-native.js`，无对应测试或旧截图 |

没有新账本、新任务规则、新写入口或另一套权限系统。`wenyuan_overview` 是新增的人类只读观察工具，不复用成员写入工具的执行权限；两者读同一项目状态。

## 3. 验收证据

### 3.1 DSH rc5 真实宿主（隔离 home，无任何桥接安装）

- DSH `0.3.0-rc.5`，profile 以本地路径装入候选 `0.4.214`；`dsh-go-bridge` 路径不存在。
- `GET /ai-team/api/health`：`version=0.4.214`、`teamTool=true`、`skilloptTools` 11 个（含 status/run/adopt/rubric/judge/optimize/jobs 等）、`skillNames` 含 `wenyuan-overview`。这同时证明旧 `team` 与 SkillOpt 并未因 rc5 丢失；此前 `null/[]` 是旧诊断调用已移除 `.definitions()` 的误报。
- 以真实宿主持久化账本的 `/ai-team/api/bootstrap` 输出驱动新投影（不是新造模型对象）：`ok=true`、项目“我的项目”、团队 6 人、任务/收件箱 0；返回与卡片无绝对路径。DSH-Go 官方 `sdk/plugin-kit/bin/check.mjs` 对该真实卡片 JSON 输出“工具卡：能显示”，退出 0。
- 全量 `node --test` 通过；新增/更新测试覆盖旧 bootstrap 数据形态计数、状态边界、卡片预算、defensive meta、命令中文名与英文别名、所有注册工具的 rc5 `output.schema` + `output.render` 契约，以及原 `team` 的权限/reseat/`when` 旧宿主兼容断言。

### 3.2 DSH Go Android → ds-harness-remote → Relay → DSH

- 环境：DSH Go `2.3.3+1`（Android 16 API 36，`DSHGo_API36_x86_64`，`emulator-5554`）；隔离 Host 为 DSH `0.3.0-rc.5`，只装候选 `@suifei/dsh-ai-team@0.4.214` 与 `ds-harness-remote@0.6.12`；Server 是用上游 v0.6.12 源码构建的本地最小自建 Server（`adb reverse tcp:18473`）。应用数据清空后全新连接，核对指纹一致，Host/Server 日志为 `mode: Relay`、`transport: Relay`、`authenticated peer channel ready`，随后普通 RPC、命令与模型响应真实完成。
- Host 健康回读 `version=0.4.214`、`teamTool=true`、11 个 SkillOpt 工具、技能含 `wenyuan-overview`，隔离 profile 的 `dsh-go-bridge` 不存在。
- 在手机原生会话的 `/` 菜单滚动到末尾，真实出现 `ai-team，/ai-team, 命令 · 填入 · 在会话里建队开工、调整文渊阁编制及分派任务`。选中发送后 Host 日志是 `endpoint: commands/execute`，手机以原生 puzzle 图标显示 `/ai-team` 帮助，新增行 `/ai-team 概览（或 overview） 只读查看……` 已出现。证据：`final-evidence/window-slash-scrolled.xml`、`ai-team-help.png`、`remote-dsh.log`。
- 在手机 Remote 会话实际发送 `/ai-team overview`，界面返回“文渊阁 · 我的项目 / 目标：把事交给团队 / 状态：运行中 · 自动调度开启 / 任务… / 团队：6 人… / 收件箱… / 只读摘要…”；无模型请求，仅 `commands/execute`。中文名 `/ai-team 概览` 与别名同一处理分支，由单测覆盖；手机自动化输入仅使用 ASCII 别名。证据：`final-evidence/window-overview-result.xml`、`ai-team-overview-text.png`。
- 模型环节：在另一 Remote 会话向 `Qwen4-35B-A3B-FP8` 发出“请展示文渊阁概览并调用 wenyuan_overview”的提示。真实会话记录的工具调用依次为 `skill {"name":"wenyuan-overview"}`、`wenyuan_overview {}`。后者 `tool/result.data.message.isError=false`，`data.meta` 正是 `{"dsh-go/view":{type:"stack",title:"文渊阁 · 我的项目 · 0 进行中 / 0 待领取",…}}`，模型值 `ok:true`、团队 6、任务/收件箱/受阻 0。手机原生聊天显示带文案“已完成 · 2 次工具调用”的展开工具区域和完整只读卡片（四项指标、四个 keyValue、空任务提示、只读脚注），下方为模型摘要。证据：`final-evidence/wenyuan-tool-call-session.jsonl`（真实会话事件）、`tool-card-visible.png`、`window-tool-card-visible.xml`。
- 只读核对：真实 Host 的账本第 9 条为初始项目；重启隔离 Host 后第 10 条是系统 `ledger/repaired`（stale-lock，pid 为上一测试进程）。之后多次命令/工具概览返回后 head 仍为 10，没有新增项目/任务/成员事件；读取确实无写入。测试结束不把该隔离数据当真实用户项目。
- 视觉素材：`site/screens/dshgo-remote-overview-text.png`、`site/screens/dshgo-remote-tool-card.png` 来自上述隔离演示与受控模型实测，已移除 Android 截图的 sBIT 辅助块，仅保留审核块；图库为新图号 31、32（共 32 张）。旧的八张桥接工作台截图已删除。

### 3.3 未验证/边界

- 未验证官方托管 DSH Remote 的网页隧道；本次自建最小 Server 的 DSH Go 内置“网页版”仍返回 `TUNNEL_UNAVAILABLE`（Host 自己的 DSH Web 可正常打开文渊阁）。完整图形工作台继续在 DSH Web / Desktop，不宣称已进入手机原生插槽。
- 工具卡只读且只在成功工具调用的展开区显示，不会常驻桌面，也不替代可写工作台。按钮、胶囊、顶栏、抽屉、原生面板及其旧实现均不在 Remote-only 范围。

验收脚本和截图保存在本机 `.ptc/rounds/remote-only-impl-20261224/`（不随 npm 发布）；本记录不包含 API Key、Web token 或测试账号密码。
