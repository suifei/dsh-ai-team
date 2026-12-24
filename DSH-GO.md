# DSH Go 适配记录与验收基线（dsh-ai-team 0.4.213 · il2c 安全隔离快照）

> 日期：2026-12-24
> 状态：**0.4.213 连接方式说明补丁**；运行时代码沿用 0.4.211，DSH Go 与 DSH Desktop 双端验收记录见下文与 `.ptc/rounds/` 证据
> 适用对象：继续迭代 DSH Go 原生界面、成员/任务/协同能力，或复跑 DSH Go 模拟器验收的人

## 结论（先看证据）

- DSH Go 2.3.3 上，输入栏原来通用的 **插件** 胶囊已换成 **「文渊阁」文字 + `team` 图标**；对话顶栏也出现一个独立的 **文渊阁** 图标按钮。两个入口都由真实清单贡献驱动，实测都能打开 `panel:home`（截图 `01-branded-entry`）。
- 原有 **蜂巢** 按钮没有被改造、没有伪造蜂巢成员。它仍是 DSH Go 自带的 Agent Hive；顶栏的 **文渊阁** 是官方 `chat.header.actions` 另一个按钮，与蜂巢并列。详见“入口与蜂巢”。
- 原生面板已升级为 **v2 多标签工作台**：`概览 / 看板 / 任务 17 / 团队 9`。当前任务默认折叠，展开只列前 5 项并指向“任务”页；看板按状态分卡；任务中心按状态折叠分组并可进详情；团队 9 位成员各有卡牌，提供 **直接对话**、**调整参数**；概览有 **刷新 / 继续派发 / 自动调度**。
- **0.4.210 新增任务协同**：任务详情显示真实前置任务，并对可执行状态显示 **改派执行人**（待领取任务，复用 `task.assign`）与 **转移负责人**（进行中/待领取/待验收，复用 `task.reassign`）。真实 il2c 快照上完成 4 次写入—回读—恢复闭环（#539 执行人、负责人各往返一次），全部只改隔离副本。
- **0.4.211 正式发布**：同一份适配代码以正式版本进入 npm、GitHub main / v0.4.211 / Release、官网与插件商店；README/GUIDE/官网首页与手册新增 PC + DSH Go 优先展示和七张脱敏演示截图。原 Web / Desktop 工作台、账本和权限实现不变。
- **0.4.212 首屏与导览更新**：README 的 DSH Go 主图从 1080×2400 竖图换成 1366×900 白底四屏拼图（项目概览、状态看板、任务协同、原生对话），与 PC 总览同宽高。前三屏来自 gallery 虚构演示；第四屏用既有 il2c 实测对话，只把项目标题与整段本地路径像素化打码，其余正文保留。官网导览追加图 38，并标注“虚构演示 + 脱敏实测对话”；运行时、账本和权限实现与 0.4.211 相同，未重开模拟器复测双端，沿用 0.4.211 验收基线。
- **0.4.213 连接方式说明**：用户反馈「已装 0.4.212 并启用 dsh-harness-remote，但 DSH Go 看不到新原生 UI」。核对截图与 DSH Go 2.3.3 源码确认，这是 DSH Remote / Relay 载体的预期边界，不是 0.4.x 清单或安装失败：RemoteTunnelCarrier 不是 DshHttpCarrier，客户端 nativeBridgeProvider 返回 null，原生胶囊、顶栏按钮与面板不会挂载。README、GUIDE 与本节补充 `dsh-go-bridge` / `dsh-harness-remote` 的区别、支持矩阵和异地访问说明；运行时未改，未重开模拟器。
- 这些不是静态样稿：本轮用隔离 DSH_HOME 里的 **il2c 真实账本快照** 在 DSH Go 2.3.3 Android 模拟器实际点开。**不是 Desktop 实时直连**；验证副本被有意冻结为 `runState=stopped, pmoAuto=false`，以免克隆账本触发真实模型工作。详情见“安全隔离与数据边界”。

## 当前版本与验证环境（0.4.213）

| 部件 | 值 | 说明 |
|---|---|---|
| 适配版本 | `@suifei/dsh-ai-team@0.4.213` | 连接方式说明补丁；运行时代码与 0.4.211 相同。0.4.211 是 DSH Go 正式发布基线；0.4.209 是 v2 工作台基线，0.4.208 是 v1 il2c 看板基线 |
| DSH Go App | `2.3.3` / versionCode `12231739` | Android 16 / API 36，x86_64 AVD `DSHGo_API36_x86_64`，模拟器 `emulator-5554` |
| DSH Go Agent Host | `0.1.0` | 本地 `E:/works/dsh-Go/runtime/agent-host`，HTTP `127.0.0.1:44024` |
| dsh-go-bridge | `0.5.0` | 本地源码 link；inventory/contributions/views/invoke 实测可用 |
| 隔离验证 DSH | `0.3.0-rc.4` | `dsh web`，`DSH_HOME=E:/works/dsh-ai-team/.ptc/android-env/dsh-home-isolated`，`DSH_PROFILE=web` |
| 原官方 Desktop | 进程 `19648` 仍运行 | 官方 Desktop/profile/会话未由本验证停或写；Desktop 自己仍在正常活动（验证期间 live ledger 追加 seq29934 `stream/posted` actor agent，与本验证 seq29945–29948 的 human 任务事件不是同一文件）。本轮未把验证 Host 指向真实 `~/.dsh` |
| 唯一 data source | Desktop il2c 的只读复制 | 项目 id `prj_01M742TSJEQ455QZHP241D`，工作区 `E:\works\il2c` |

## 连接通道辨析：dsh-go-bridge ≠ dsh-harness-remote

这一节是 0.4.213 根据真实用户反馈补充的支持边界，避免把远程访问插件当成 DSH Go 原生桥：

| 项目 | `dsh-go-bridge` | `dsh-harness-remote` |
|---|---|---|
| 职责 | DSH Go 原生插件宿主桥：读取 `package.json` 的 `dshGo` 清单，提供 `/dsh-go/v1/{contributions,views,invoke,stream,assets,...}`，供 App 渲染胶囊、顶栏、面板与任务协同等。 | 第三方 DSH 远程访问方案：主机插件提供账号 / 扫码、设备授权和自适应局域网 / P2P / TURN / Relay；DSH Go 的 `HostKind.relay` / DSH Remote 用它连接异地主机。 |
| 怎么拿到 | `dsh-go-bridge@0.5.0` 在 DSH-Go 仓库 `runtime/bridge/dsh-go-bridge/`；官方指南称本机引擎自带；公共 npm 查无此包（404），也不在 DSH 插件市场。本仓库验收时由开发者把该目录 link 到隔离 DSH 的 `web` profile；任意 Desktop 主机不会因此自动获得桥。 | 可从 DSH 插件渠道安装；主机 DSH profile 启用并登录，DSH Go 远程账号 / 扫码连接。 |
| 是否提供网络连通性 | **不提供**。它是主机 DSH 里的本地 HTTP/WS 桥，不做登录、NAT 穿透或账号中继。原生 UI 还需要 App 所走的载体能访问桥。 | 主要价值就是远程连通与账号 / 中继；原生对话端到端加密，另有需要远程插件 0.6.6+ 与 DSH Web 的网页版隧道（由服务端解 HTTPS，不等同原生端到端）。 |
| 原生界面 | 主机装好兼容桥且载体为 `DshHttpCarrier`（本机、直连 HTTP、SSH 隧道等）时可用。官方 FAQ 说明本机引擎自带桥，远程主机一般没有。 | **不会显示**。DSH Go 2.3.3 `dsh_go_api.dart`：`canReachDshGo => carrier is DshHttpCarrier`；`remote/carrier/tunnel_carrier.dart`：`RemoteTunnelCarrier extends DshCarrier`，所以为 false；`plugins/native/native_state.dart`：桥为 null，原生贡献不拉取、不挂载。 |
| 异地 / 外网 | 桥自身不穿透。需走能到桥的网络路径：DSH Go 自己的电脑 AgentHost 网关（含它自己的加密局域网网关、自建盲中继 / WebRTC P2P）或 SSH / VPN 等；本仓库只实机验收隔离本机 AgentHost，未验收公网段。 | 适合不在同一网络且不想配置端口 / VPN 的电脑；DSH Go 可自动尝试局域网 / P2P / TURN 后回落 Relay，连接参数与路径标签由 App 展示。目标主机的工作台可另切网页版查看完整 Web UI。 |
| 常见误判 | 主机只装 ai-team 和 dsh-harness-remote，见 DSH Go 已连上就以为原生 UI 应出现。 | 截图顶部出现 `Relay 中继` 或 `对话同步…`，电脑插件卡为 `dsh-harness-remote v0.6.x`；这时无原生入口是预期边界。 |

处置：需要手机原生文渊阁时，确认 DSH Go 是经它自己的本机 / 电脑 / SSH 载体连接，且主机 DSH 实际加载了兼容 `dsh-go-bridge`（本版实测 0.5.0），重开该会话；只装 `dsh-ai-team` 与 `dsh-harness-remote` 不足，插件市场也搜不到 `dsh-go-bridge`。普通用户目前只有 DSH Go 本机引擎自带桥这条路径可直接使用；其他主机需管理员先从 DSH-Go 源码安装本地桥，或等待上游独立分发。继续用 DSH Remote 时可在 DSH Go 的「切换模式 / 打开网页版」查看 Web 工作台，但那是网页隧道而非手机原生面板。用户截图中反复出现的「本轮已被拦截」不是文渊阁造成：本插件没有注册 `before-send` 或其他拦截 hook，需另查 Remote 会话或模型侧。

## DSH Desktop 双端验收（正式发布前）

- **活动官方 Desktop 基线**：PID `19648` 的 DeepSeek Harness Desktop 真实窗口正在运行并显示侧栏 **文渊阁**；`plugin_manager list_plugins` 回读 `include:ai-team` = `@suifei/dsh-ai-team`，`enabled:true, fiberPhase:active`；`list_bundles` 回读已发布 `0.4.206` enabled。按 AGENTS「桌面端安装与发布分开」没有改/重启用户的真实 Desktop profile 或窗口。
- **候选版本的官方 Desktop-profile 实测**：复制已初始化的 Desktop profile 到独立验收 home、仅在隔离内改名 `desktopqa`，用官方 CLI 安装当前本地 link；用官方 `DeepSeek Harness.exe → dsh-desktop-host/lib/cli.js --profile desktopqa --no-open --port 0` 起宿主，用真实官方 Web 客户端（无头 Edge/Playwright 1600×1000 zh-CN）访问。结果：`/ai-team/api/health` 返回 `version:"0.4.211", ok:true, activeProjectId:"prj_main"`；点击侧栏 **文渊阁** 后出现「收件箱 / 团队管理 / 6 人 / 我的项目 / 设置项目工作目录」与 `Project 的成员会在这个目录里执行 Task` 等原版工作台内容；**pageerror/console error = 0**；截图 `desktop-wenyuan.png`。
- 证据在 `.ptc/rounds/dsh-ai-team-desktop-accept-20261224/desktop-acceptance.json`、`probe-045211.log`、`desktop-wenyuan.png`。隔离候选宿主已停，真实 Desktop profile 仍为 `0.4.206`（发布后由用户按需手动更新；本发布不替他安装/重启桌面端）。
- 全量 `node --test` 在正式候选（含桌面现有测试与 DSH Go 测试）**879/879** 通过；没有新增顶层 dshGo 依赖，无桥时 Desktop/Web 原版路径不受影响。原 Web/Desktop 页面截图/核心交互逻辑未修改，更新的只有 README/GUIDE/官网/CHANGELOG 和 DSH Go 可选适配代码。

## 安全隔离与数据边界（重要）

上一轮把 il2c 快照放进真实 `~/.dsh` 的验证 web profile 时，账本锁是隔离的，但**会话存储仍共享**。本轮首次以 0.4.209 启动后，验证 DSH 日志出现：

```text
[ai-team] startup wake planner failed: ... session "session-team-host-..." is already owned by an active write handle
```

根因：复制来的 ai-team 状态仍带有 Desktop 原始 host/成员 **session id**，独立 DSH 在共享 `~/.dsh/sessions` 下找到了同一批会话文件，尝试恢复官方 Desktop 正在写的会话。DSH 的写入句柄保护拒绝了它，没有取得写入权；但这仍是不应保留的越界尝试。

已做的泛化修复：

1. 立即停掉这次验证 DSH/Agent Host（只停我们自己启动的验证进程）。
2. `.ptc/tools/dshgo-android/env.mjs` 的验证 Host **默认不再使用真实 `~/.dsh`**；`DSH_HOME` 固定为 `.ptc/android-env/dsh-home-isolated`（仅可用 `DSHGO_VALIDATION_HOME` 显式覆盖）。启动日志明确打印 `on isolated DSH_HOME ...`。
3. 隔离 home 里是新初始化并经官方 CLI 安装的 `web` profile；只复制所需凭据与小型配置，不共享真实 sessions、ai-team、profile。
4. `.ptc/rounds/dshgo-ai-team-20261223/setup-isolated-snapshot.mjs` 从 Desktop il2c 只读复制完整行账本/检查点到隔离 home；用同一 `ProjectRuntime` 读取副本后，先写两个现有 Human 命令：
   - `project.pmo.update {pmoAuto:false}`（理由隔离快照）
   - `project.runState {runState:'stopped'}`
   然后再让任何 DSH Host 加载它。启动时 start/review wake 被 `runState=stopped` 门控；`pmoAuto=false` 防止自动调度。
5. 只把 ai-team 状态引用的 **1 个 host session + 9 个成员 session**（共 10 个目录，约 30 MB）复制进隔离 `sessions/--E-works-il2c--/`。真实 session 文件只读，未修改。
6. 之后所有 DSH Go 的读/写都打到隔离 `DSH_HOME`。验证完成后再次检查隔离 DSH 日志无 `already owned` / `wake planner failed` / `PMO tick failed` / `boot.fail`。

**数据读数（复制时）**：原快照 `runState=running, pmoAuto=true`；账本 29,129,005 字节、完整行至 head `29933`；554 任务 = done 536 / pending 16 / in_progress 1 / cancelled 1；9 个非退休 Agent；17 个活跃任务；16 个受阻任务；收件箱 34，未读 0。冻结副本写入 seq 29934（pmo false）与 29935（runState stopped）后到 head `29935`。
**冻结后的隔离副本**：`runState=stopped, pmoAuto=false`；任务数/计数不变；没启动模型回合（验证中 `working=0, in_progress=1` 不变）。

> 因此截图里的“已暂停 / 自动调度关闭”是**隔离验证副本的安全冻结状态**，不是对官方 Desktop il2c 当前状态的断言。要 live 看/控官方项目，需把 DSH Go 接到已经运行的 Desktop 引擎或经授权代理；不能用两个 writer 抢一个账本，也不能共享真实会话写入句柄。

旧 `web` 测试数据备份仍在 `.ptc/rounds/dshgo-ai-team-20261223/backup-web-ai-team-before-il2c-20261223/`。真实 Desktop 的进程/账本/会话没有被本轮写入；原 Desktop 自身可能继续产生新事件，所以不把其 head 冻结为某个数字。

## 入口与蜂巢

### 文渊阁的三个真实入口

| 入口 | 清单/调用方 | 实测 |
|---|---|---|
| 底部输入栏动作 | `dshGo.contributes["composer.actions"]` → `open-home`，`effect:{type:'open',page:'panel:home'}`，icon `team`，label 文渊阁 | App 截图 `01-branded-entry`；点胶囊成功打开 `home` |
| 顶部动作 | `dshGo.contributes["chat.header.actions"]` → `ai-team-header`，`panel:"home"` | contributions 回读 `ready:true,effect:[open panel:home]`；模拟器点击顶栏 crew 图标成功打开 v2 概览 |
| 抽屉快捷 | `dshGo.contributes["drawer.shortcuts"]` → `ai-team-home` | 0.4.208 已验证；0.4.209 清单仍在 |
| 通用“插件”胶囊 | 由原生 `chat.panel` 面板生成 | 为避免重复/通用图标，本轮从 `panels[0].placement` 移除 `chat.panel`、只保留 `features`；`chatPluginsHaveContent` 不再因本插件显示通用胶囊 |

**关于“文渊阁 logo”**：DSH Go 原生清单的 `icon`/`iconName` 仅接受它内置的图标名（schema pattern），不接收本插件 `icon.svg`。当前选用与原生面板一致的 `team` 图标并用文字 **文渊阁**；`chat.header.actions` 的顶栏按钮是图标按钮，label 作为语义/提示。要在两个胶囊里显示真正的文渊阁飞檐 SVG 标志，需要 DSH Go 上游给 manifest 图标增加自定义位图/SVG 能力；本轮没有用未知 icon 名冒充、也没有修改原 App。

### “蜂巢”仍是原版能力

- 蜂巢按钮打开 DSH Go Agent Hive，不是文渊阁的 `dshGo` 插件槽。本环境显示 2 设备、3 个通用 Agent（OpenCode/Gemini CLI/DSH on SF-DEV），没有群。
- `docs/design/agent-hive.md`：蜂巢成员来自可调度的 Agent 会话/后端；DSH 侧通过 hive 插件把被邀请的 DSH 会话注册成成员。`dshGo` 协议没有“插件向蜂巢注册 Agent/成员”的贡献字段；文渊阁成员是项目内部子会话。
- 本轮没有改造蜂巢、没有创建群、没有发送蜂巢消息。**不抢原按钮**，用官方 `chat.header.actions` 并列新增文渊阁按钮。若还要把 9 位成员放进蜂巢，需要上游蜂巢接入点或专门 adapter，另行评估。

## 0.4.210 起具备的任务协同（真实回读，可逆）

### 任务详情与状态感知动作

- 任务详情在状态/执行人/负责人/评审轮次之后，显示来自 `task.blockedBy` 的**真实前置任务**：例如 #539 显示 `#538 三类动态 API 接线（Emit/DynamicMethod/运行期 Load） · 进行中`。详情还保留受阻 callout、结果定义、提交摘要/证据、返回/刷新。
- 当 `task.status === 'pending'`、`awaitingDecomposition !== true` 且有整数 revision：显示 **改派执行人**（`assign-task`，icon `agent`）。只改 executor，不改负责人/结果定义/状态。
- 当 status ∈ `pending / in_progress / pending_acceptance` 且有 revision：显示 **转移负责人**（`transfer-owner`，icon `team`）。只改 accountable owner，不改 executor 或任务内容。
- done/cancelled 不显示新动作；没有把认领/验收/退回/取消/删除/重开放进手机面板。动作按钮都带 `{id,args:{taskId}}`，通过真实 panel handler 分发。

### Prompt、宿主命令与保护

1. 点击动作后，panel handler 从同一份 `service.bootstrap()` 读取任务，保存 `{taskId,expectedRevision}` 到 per-scope 内存 Map，返回 DSH Go 原生 `prompt`。
2. 选择字段是 `select`，选项来自现有 `snapshot.agents`（9 个非退休 Agent，显示名+岗位），默认值是当前 `assigneeId` / `ownerId`。表单提交是显式 `userGesture`，宿主仍二次校验。
3. `assign-task` 提交 → `updateDshGoTaskAssignee` → `runtime.service.dispatch({type:'task.assign',payload:{taskId,assigneeId,expectedRevision},actor:{kind:'human',memberId:HUMAN_ID},projectId})`。
4. `transfer-owner` 提交 → `transferDshGoTaskOwner` → `runtime.service.dispatch({type:'task.reassign',payload:{taskId,ownerId,expectedRevision,reason:'DSH Go native task detail'},actor:{kind:'human',...},projectId})`。
5. 提交前还检查：任务存在、状态仍可执行、目标成员存在、revision 未变；选择当前同一人只 toast“没有变化”，不写账本。`E_REVISION` 映射为“任务已更新，请重新打开详情”；其他错误转 bounded toast。**没有新写路径**，所有写都在原 `task.assign`/`task.reassign` service 里授权、校验并 append。
6. 实测排错：bridge 的 `promptEffect` 只允许 `placeholder` 出现在 text/number 字段，select 带 placeholder 会使 prompt 被丢弃。已移除两个 select 的 placeholder，并加单测断言。真实 App 之后正常弹出九人选人面板。

### 在已有 il2c 数据上的真实闭环

任务 **#539 L5 聚合金标准套件（双路径差分）**，id `tsk_01MAHEFE6170PPNFSD8B6Z`，初始 `status=pending, blocked=true, assignee=青岚(mem_maker), owner=墨渊(mem_lead), revision=1`。全过程用 DSH Go 原生 prompt 选人并点保存；随后 `/ai-team/api/bootstrap` 回读，且核对隔离账本事件：

| 步骤 | 手机实际选择 | 回读结果 | 副本账本事件 |
|---|---|---|---|
| 改派执行人 | 青岚 → **白砚** | `assignee=白砚`, `assigneeId=mem_check`, `owner=墨渊`, `status=pending`, `revision=2` | seq29945 `task/assigned` actor human |
| 恢复执行人 | 白砚 → **青岚** | `assignee=青岚`, `owner=墨渊`, `status=pending`, `revision=3` | seq29946 `task/assigned` |
| 转移负责人 | 墨渊 → **墨渊2** | `owner=墨渊2`, `ownerId=mem_01M7VZ2PGFWFBHXHKE0WQ7`, `assignee=青岚`, `status=pending`, `revision=4` | seq29947 `task/reassigned` from mem_lead → to mem_01M7VZ… |
| 恢复负责人 | 墨渊2 → **墨渊** | `owner=墨渊`, `ownerId=mem_lead`, `assignee=青岚`, `status=pending`, `revision=5` | seq29948 `task/reassigned` to mem_lead |

四步之后：任务回到原名单（执行人青岚、负责人墨渊）；`runState=stopped`, `pmoAuto=false`, `working=0` 不变，任务 `blocked=true`、结果定义等未变；隔离副本 head `29948`。原始 JSON 见 `.ptc/rounds/dshgo-ai-team-20261223/task-actions-evidence.json`。**只有隔离副本**参与这 4 次事件，原 Desktop 无对应写入。

截图（规范目录 `evidence-0.4.210-il2c-task-actions/`）：`01` #539 详情+真实前置；`02` 四动作底部；`03` 九人改派 prompt；`04` 白砚选中态；`05` 改派后界面为白砚；`06` 负责人 prompt；`07` 转移后界面为墨渊2。恢复后的最终值以 bootstrap 回读和账本事件表为准（没有另拍恢复态截图）。

## 0.4.209 起具备的原生工作台（回归基线）

### 概览（截图 02/03/04）

- 项目 `il2c`、目标“未填写目标”；徽标显示 `已暂停`、`自动调度 关闭`（隔离副本冻结值）。
- 4 个状态指标：待领取 **16**、进行中 **1**、待验收 **0**、已验收 **536（97%）**；保留进度条 536/553=97%。
- 团队 9 · 正在执行 0 · 受阻 16；收件箱 34 · 未读 0；工作区行 `E:\works\il2c` 可点“更改”。
- 操作：刷新、继续派发、开启自动调度。均接回原 Human command 回调；实际执行见下文验证。
- **当前任务 · 17** 使用 v2 `collapsible`，`expanded:false` 默认折叠。实点展开显示前 5 个（#538/#539/#544/#545/#551），随后“另有 12 项 · 去‘任务’页看全部”；完整列表在“任务”标签，不丢数据。再点可收起，不触发服务器 refresh。
- 最近动态显示一条压缩摘要；不改变榜单/任务数据。

### 看板（截图 05）

- v2 `grid` 状态看板，4 张状态卡：进行中 1、待验收 0、待领取 16、已验收 536。
- 手机宽度下使用 **单列** 全宽卡片，避免两列时任务标题只剩几个字；每张卡显示该状态前 3 个任务 +“还有 N 项”。任务行仍是可点 `open-task`，真实跳转 #538 详情已验证（截图 14）。

### 任务中心（截图 06/07）

- 任务页 v2 `accordion` 按状态分组：`进行中 · 1`（默认打开）、`待验收 · 0`、`待领取 · 16`、`最近验收 · 3`。
- 实点“待领取”后可见 #539/#544/#545/#551…；共最多 50 条/组，更多以“任务页”提示。
- 每行来自同一 `bootstrap().tasks` 投影，点击仍调用原 `open-task`，显示状态、执行人、负责人、评审轮次、结果定义、提交摘要等 v1 详情；已验收近项也可从 `recentDone` 打开详情。返回概览会清状态回默认标签。

### 团队卡牌、直接对话、调参（截图 08/09/10/11/12）

- 团队页 v2 `accordion` 分块；DSH Go 的 `accordion` 单组最多 8 项，因此 **9 人拆成 8+1 两个 accordion**，真实模拟器 9 人全可见（知微不再被 App 提示“已截断：还有1项没有显示”）。这是本轮 UI 实测发现并修复的缺口，单测用 9 个 agent fixture 防回归。
- 展开任一成员卡牌，显示真实字段：角色、工作/空闲徽标、工作预设、模型、推理档位、最大输出 tokens（null→“模型默认”）、压缩阈值、技能、备注条数、压缩的人格/工作法摘要。模型 `Qwen4-35B-A3B-FP8-Abliterated`、推理 `high`、压缩 `0.8` 等来自 `bootstrap().members[].config`。
- **直接对话** `chat-member`：只读现有 `member.sessionId` 并返回 DSH Go 允许的 `{type:'open',page:'session',params:{sessionId}}`；真实点击后 App 打开了“评审官”的 DSH 会话（带历史、输入框“给 DSH 发消息…”、权限完全权限）。本轮仅打开会话，不发送消息、不触发模型回复；打开的是隔离副本会话。成员无会话时只 toast，不新建。
- **调整参数** `edit-member`：第一次点击若源快照允许 prompt，则弹出 DSH Go 原生 `prompt`，3 字段：
  - `memberPreset` select：standard / ptc / minimal / cordis，默认当前 `config.preset`
  - `maxTokens` number：1..1,000,000，可留空→null（模型默认）
  - `compactionThreshold` number：0.5..0.95，默认当前值（评审官=0.8）
  提交时调用 `updateDshGoMemberConfig` → `runtime.service.dispatch({type:'member.config.update', payload:{memberId,patch,reason,expectedConfigVersion}, actor:{kind:'human',memberId:HUMAN_ID}, projectId})`。不另写账本，不绕过 host policy/版本检查；stale 返回 `E_REVISION` 时 toast 提示重开卡牌。`index.js` 适配层只许 `preset/maxTokens/compactionThreshold` 三个字段。
- **真实读写闭环（已有 il2c 数据结构，不是纯新 fixture）**：在隔离副本把评审官的 `compactionThreshold` 0.8 改成 **0.81** 保存，原生界面刷新仍停留在团队 tab 且卡牌显示 0.81；随后 `bootstrap` 回读 `configVersion 8→9, compactionThreshold:0.81, preset:standard, maxTokens:null, reasoningEffort:high, updatedBy:mem_human, reason:'DSH Go native member card'`。再次在 UI 改为 **0.8** 保存，回读 `configVersion 10, compactionThreshold:0.8`，其余保持。该追溯只发生在隔离副本；原 Desktop 参数/账本未被写。

### 协同管理

- 旧的暂停/继续派发保留并仍经 `project.runState`。隔离冻结状态显示“继续派发”；本轮不点击继续派发，避免已复制会话开始真实模型工作。
- 新增 **自动调度** `toggle-pmo` → `updateDshGoPmo` → `project.pmo.update {pmoAuto: next, reason:'DSH Go native panel'}`。真实点击“开启自动调度”：toast “已开启自动调度”、概览徽标“自动调度 开启”、按钮变“关闭自动调度”、bootstrap 回读 `pmoAuto:true`；仍 `runState=stopped, working=0, in_progress=1`。再次点击关闭：回读 `pmoAuto:false`，恢复安全冻结状态。停止派发时不会触发 PMO 真实工作。
- 工作区预览/修改仍只有 DSH Go `prompt` 可用；本轮未改 il2c 工作区，沿用 0.4.208 的确认/保存/验证路径。
- 没有在手机上做任务认领/验收/退回、成员退役/重试/角色改名、模型 provider/model 切换等更高权限协作动作；留给后续按同样“复用原 command + 宿主校验 + 真回读”方式补。

## 数据/命令映射（全部已有字段/接口）

| 原生呈现 | 来源/出口 | 备注 |
|---|---|---|
| 项目/目标/工作区/runState/pmoAuto | `service.bootstrap().project` | pmoAuto 是本次新增投影，直接取服务端 project.pmoAuto |
| 4 metric、任务列表/详情、看板 | `bootstrap().tasks[]` 的 `status/assignee/owner/blocked/blockedBy/reviewRound/resultDefinition/submission/acceptedBy/completedAt` | 不改 `taskCard`/账本 |
| 成员卡/模型参数 | `bootstrap().members[]` (`kind==='agent' && status!=='retired'`) 的 id/name/role/status/working/duty/config/configVersion/skills/personality/notes/sessionId | `working` 是回合标志；不误用 status |
| 收件箱/最近动态 | `bootstrap().inbox[].state`、`bootstrap().stream` 尾部 | 与既有上下文一致 |
| 调参写入 | `member.config.update` payload `{memberId,patch,reason,expectedConfigVersion}` | 实际 human callback `updateDshGoMemberConfig`，白名单三字段 |
| 自动调度写入 | `project.pmo.update {pmoAuto}` + reason | 实际 human callback `updateDshGoPmo` |
| 派发启停/工作区 | `project.runState` / `project.workspace.update` | 0.4.208 已有，保留 |
| 成员直接对话 | 既有 `member.sessionId` + DSH Go whitelist `open` page `session` | 不新建 session，不自行发送 |
| 入口 | `composer.actions`、`chat.header.actions`、`panels`、`drawer.shortcuts` | manifest 校验通过；桥端 contributions 回读 ready |

### 兼容旧版 DSH Go

- 旧 App 未协商所需 v2 `caps.components` 时，`dshGoPanelView` 回退到上一轮的 v1 文本/列表摘要；因此核心信息仍可读，只有新 App 得到 tabs/grid/accordion。
- 没有 dsh-go 桥时，顶层 `inject` 不含 `dshGo`；`ctx.inject(['dshGo'])` 可选注入不进入，不报错、不影响原 Web/Desktop 工作台。单测含无桥注册。
- `package.json` 的 `engines.dsh` 仍保持 `>=0.2.1-rc.2 <0.3.0-0 || >=0.3.0-alpha.1 <0.4.0-0`；未改客户端 `client.js`、核心 service/账本/权限实现，只增加 DSH Go 适配层和可选回调。

## 验证结果（0.4.211 双端发布基线，0.4.212 / 0.4.213 沿用）

| 验证 | 结果 | 证据 |
|---|---|---|
| 单测 `test/dsh-go-native.test.js` | **15/15 通过** | 新增任务改派/负责人转移：真实成员选项、双语 prompt 字段、合法 revision、同值不写、过期保护、前置任务显示；另覆盖旧版 v1 兼容、v2、9 人分块、成员动作等 |
| 全量 `node --test` | **879/879 通过，0 失败** | `.ptc/rounds/dshgo-ai-team-20261223/node-test-045210-full.log` |
| 真实桥接 + 模拟器 `accept-ai-team.mjs --ui` | **22/22 通过** | `acceptance-report.json`；真实 `/ai-team/api/bootstrap` 对照 + GET 视图 + 屏幕文本 |
| view 预算 | **19,940 bytes / 102 nodes / depth 5** | 限 32768 bytes / 120 nodes / depth 8；issues=[] |
| 插件清单 | `plugin-kit check ...` 退出 0；原生界面“胶囊1·面板1·顶栏按钮1·抽屉快捷1” | DSH Go manifest schema |
| 真实回调 | `project.pmo.update` true→false；`member.config.update` 0.81→0.8；**`task.assign` 青岚→白砚→青岚；`task.reassign` 墨渊→墨渊2→墨渊；#539 revision 1→5** | bootstrap 回读+隔离账本 seq29945–29948；仅隔离副本 |
| 直接对话 | App 真实打开“评审官”会话，出现历史消息与输入框 | 截图 10；仅打开，未发消息 |
| 隔离日志 | 最后一次启动后检查无 `already owned` / `wake planner failed` / `PMO tick failed` / `boot.fail` | agent-host/dsh/web.log；最后一次输出 `isolated DSH_HOME` |

**测试防回归点**：9 个成员不是硬塞给 `accordion`；最后一个（知微）的真实 UI 截断是发现问题的证据。修复后 UI XML 有全部 9 项、0 条“已截断”，单元测试也断言每 accordion ≤8、总计9。测试 fixture 中把首个人类成员误当 agent 造数的回归已改正为取真实 `kind==='agent'` 样本，避免用错误数据“证明”实现。

## 截图索引（0.4.210 新截图 + 0.4.209 基线）

0.4.210 任务协同截图 7 张在 `evidence-0.4.210-il2c-task-actions/`，统一前缀 `dsh-ai-team-0.4.210-il2c-dsh-go-2.3.3-20261223-`：`01-task539-detail-prerequisites`、`02-task539-four-actions`、`03-assign-prompt-nine-agents`、`04-assign-select-baiyan`、`05-assigned-baiyan-readback`、`06-owner-transfer-prompt`、`07-owner-moyuan2-readback`。它们同时复制到 Obsidian `98-附件`。

本机 `.ptc/rounds/dshgo-ai-team-20261223/evidence-0.4.209-il2c-v2/`（同时复制到 Obsidian `98-附件`），统一前缀 `dsh-ai-team-0.4.209-il2c-dsh-go-2.3.3-20261223-`：

| 结尾 | 内容 |
|---|---|
| `01-branded-entry.png` | 聊天入口：底部 `文渊阁` 胶囊 + 顶栏独立文渊阁图标；原蜂巢仍在 |
| `02-overview.png` | v2 概览：4 指标（2×2）、97% 进度、徽标、工作区、操作 |
| `03-tasks-collapsed.png` | 概览下半部：“当前任务·17”折叠状态与最近动态 |
| `04-tasks-expanded-top5.png` | 实点展开：前5项与“另有12项·去任务页看全部” |
| `05-board.png` | 看板：单列状态卡，任务标题可读可点 |
| `06-task-center.png` | 任务中心：进行中展开、其余分组折叠 |
| `07-task-center-expanded.png` | 任务中心：实点展开待领取，显示任务行 |
| `08-team-nine-members.png` | 9 位成员全部可见（评审官…知微），无截断提示 |
| `09-member-card.png` | 评审官卡牌：模型/推理/最大输出/压缩阈值/技能/备注；直接对话/调整参数 |
| `10-member-direct-chat.png` | 真实打开“评审官”的 DSH 会话（历史与输入框） |
| `11-adjust-params-prompt.png` | 原生调参 prompt：preset/maxTokens/压缩阈值与当前值 |
| `12-params-saved.png` | 保存 0.81 后的 toast/界面状态 |
| `13-auto-dispatch-enabled.png` | 自动调度开启 toast、徽标与按钮切换（隔离副本） |
| `14-task-538-detail.png` | 从看板点 #538 进入真实任务详情（返回/刷新） |

原始过程图与 UI XML 在 round 根目录（`94`–`116` 等）；之前 0.4.208/0.4.207/0.4.206 的 `evidence*/` 仅作历史，不冒充本轮。0.4.209 的截图明显是 v2（概览有4指标和标签页），而 0.4.208 是 v1 长页。

## 复跑与环境

```powershell
cd E:\works\dsh-ai-team
node .ptc/tools/dshgo-android/env.mjs start
node .ptc/tools/dshgo-android/accept-ai-team.mjs --ui   # App 必须在 v2 概览顶部
node --test test/dsh-go-native.test.js
node --test *> .ptc\rounds\dshgo-ai-team-20261223\node-test-045209-full.log
```

- `.ptc/tools/dshgo-android/env.mjs`：**验证 Host 默认隔离 home**；不再使用真实 `~/.dsh`。真实凭据只在隔离 home 的私有副本，不输出/不打包。
- `.ptc/rounds/dshgo-ai-team-20261223/setup-isolated-snapshot.mjs`：重建隔离 il2c 副本（从 Desktop 只读复制→冻结→复制 10 个引用会话）。**它会覆盖隔离 home 的 ai-team web 数据，不动真实目录**。
- `accept-ai-team.mjs`：同时支持 v2 递归检查；UI 断言按 v2 的“label/value 分行”实际渲染核对，22 项通过。
- 模拟器冷启动后用 `input touchscreen tap`，不要裸 `input tap`；用户实体手机不碰（总是 `adb -s emulator-5554`）。
- `plugin-kit check --load` 在没有 dshGo 可选服务的静态检查环境会提示 home 未注册（可选注入路径），退出0；“真实桥接已注册”由独立 acceptance 覆盖。

## 未验证 / 下一步

1. **仍不是 Desktop live 直连**。当前仅为隔离副本；下一步优先让 DSH Go 接官方 Desktop 引擎/授权代理。不要绕过锁、不要共享会话目录来伪装实时。
2. 任务操作可变性仍有限：本轮新增**待领取任务改派执行人**、**活跃任务转移负责人**；尚无手机端任务认领（claim）/验收 accept/退回 request_changes/取消 cancel/重开 reopen/新建/删除，也没有成员退役/重试/角色改名、模型/供应商切换；按现有 Human command 逐个接入并做真实回读。
3. 成员卡是只读摘要 + 三字段调参；人格/工作法目前只显示压缩摘要，没有全文/知识库/技能编辑。
4. 看板是状态卡+任务行，不是拖拽式 kanban；任务中心分组有 50 条/组上限、概览只展示前 5 条。
5. DSH Go 自定义 logo/bitmap 仍未支持；目前是 `team` 内置图标+文字。原生设置页仍显示“暂不支持在这里设置”。
6. `0.4.212` / `0.4.213` 沿用 `0.4.211` 的双端验收结果；它们只改 README / GUIDE / 官网 / 截图 / 版本号或说明，不改运行时代码。`0.4.213` 新增的连接方式限制来自 DSH Go 官方指南与 2.3.3 源码，不是文渊阁插件行为变化。0.4.207–0.4.210 是随 0.4.211 交付的本地迭代记录。真实 web profile 仅留作上一轮验证历史，原版 Web/Desktop 完整功能继续由既有代码/全量测试覆盖。

## 原始依据

- DSH Go 插件 schema/文档：`E:/works/dsh-Go/sdk/plugin-kit/schema/manifest.schema.json`、`docs/plugins/slots.md`、`docs/plugins/components.md`、`docs/plugins/inputs.md`、`docs/plugins/styles.md`、`docs/design/native-plugins-views.md`、`docs/design/agent-hive.md`。
- App 2.3.0/源码行为：`composer_capsules.dart`（composer action+通用插件胶囊条件）、`native_header_actions.dart`（header action）、`native_prompt_sheet.dart`、`native_effects.dart`；App 2.3.3 实测一致。
- `lib/host/dsh-go-native.js`（v2 视图、快照扩展、动作）、`index.js`（只加可选 DSH Go Human command 回调）、`test/dsh-go-native.test.js`（15 tests）。
- 真实响应：`acceptance-report.json`（--ui 22 checks、stats、isolated values）、`isolated-snapshot-summary.json`、`task-actions-evidence.json`、`node-test-045210-full.log`。
- 安全事件原始日志：`.ptc/android-env/agent-host/dsh/web.log`（已停并迁到隔离 home 后不再出现原句柄错误；旧片段仅在本地日志，不外传）。
- 本轮截图与 UI XML：`.ptc/rounds/dshgo-ai-team-20261223/evidence-0.4.210-il2c-task-actions/`、`evidence-0.4.209-il2c-v2/` 与 round 的 `window-045210-*.xml`。
