<p align="center">
  <img src="./icon.svg" width="88" height="88" alt="文渊阁" />
</p>

<h1 align="center">文渊阁</h1>

<p align="center">
  <strong>DeepSeek Harness 的 AI 团队工作台</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@suifei/dsh-ai-team"><img alt="npm" src="https://img.shields.io/npm/v/@suifei/dsh-ai-team?color=2f6feb&label=npm"></a>
  <a href="https://github.com/suifei/dsh-ai-team/releases"><img alt="release" src="https://img.shields.io/github/v/release/suifei/dsh-ai-team?color=2f6feb"></a>
  <a href="./LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-2f6feb"></a>
  <img alt="dsh" src="https://img.shields.io/badge/DeepSeek%20Harness-plugin-6f42c1">
  <a href="https://github.com/suifei/dsh-ai-team/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/suifei/dsh-ai-team?style=social"></a>
</p>

把一句话交给团队，在同一张任务卡里看谁在做、交了什么、凭什么通过。主理人拆任务，执行人提交实物，验收人按约定复核。

## 从一句话到一张任务卡

打开 **文渊阁 → 任务中心**。输入任务名、成员名或进度就能筛选；输入一条新的交办要求，团队可以沿着这条指令建卡。清单把执行进度和审查结果分开显示，待审、退回和复验通过一眼可见。

![演示任务清单，显示执行者、进度、审查和证据数量](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/task-center-20261207/task-list.png)

**点证据数，就能回看当轮提交。** 宽窗口在清单右侧展开详情，窄窗口从下方展开。按 Esc 回到原行，保留搜索词和阅读位置。在某条记录下提问时，回复会带上引用。主对话出现下一步建议时，按 Tab 填入草稿，修改后发送。

![任务详情展开在清单旁，可按轮次查看提交的证据](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/task-center-20261207/task-detail.png)

两张图均在 DSH 中实拍，使用虚构的编辑部任务和演示数据。

## 文渊阁能做什么

| 你想做的事 | 在文渊阁里怎么做 |
| --- | --- |
| 用一个真实样本试跑团队 | 在 DSH 会话输入 `/ai-team 开工` 并描述目标，核对成员和第一张卡。PMO 自动开启时，可按蓝图和试跑证据推进内部确认；需要你决定的事项进收件箱。 |
| 让成员交出可复核的结果 | 每张卡写清负责人、依赖和验收项。交单前自动核对声明的文件、Git HEAD、门禁输出和进程退出码；缺证时执行人可原卡补交，通过后再由验收人独立复核。 |
| 跨会话跟进一件事 | 一次性跟进、周期任务、长期记忆和待发通知都保存在项目账本。暂停派发后，当前回合仍能自然收尾。 |
| 看优化是否值得 | 项目总览按通过卡统计 token，同时展示首次验收等待和返工率。缺少缓存明细时会标出覆盖情况。 |
| 复用团队的经验 | 给成员绑定模型和技能，导入技能目录、ZIP 或 `.skill`；团队预设可用于下一个项目。 |

## 实测效果

il2c 的 7 张依赖卡、9 份原始交单在隔离环境中复测。把门禁核对提前到送审前，两份缺证交单直接回到执行人，QA 退回由 2 次降到 0 次，仍需补证 2 次。复核与补证反馈环节的模型输入从 17,107 降到 12,236 token，**少 4,871（28.5%）**；输出从 204 增至 232。两组最终均通过 7 张。[测量口径与 #521 上下文实验](./CHANGELOG.md#il2c-preflight)

在同一批 7 张 il2c 依赖卡上，固定已有产物，比较完整会话与「前卡结论＋按需补读」。两组都通过的 5 张，**从交接到交单平均每张少 527,930 个输入 token（92.6%）**，输出平均少约 8 个。全部 7 张的交接清单首轮通过从 5/7 到 7/7，发生退回的卡从 1/7 到 0/7。完整组另有 1 张耗尽补读额度未交单。[逐卡用量、验收结果与 #521 的历史分析](./CHANGELOG.md#il2c-session-handoff)

## 设计依据

### suifei 提出的两项架构设计

**让任务成为团队协作和查证的入口。** suifei 提出，把 GitHub 的 Issue → PR → Review 协作方式带进插件。用户用一句话交办，执行人围绕任务提交实物，验收人针对当轮版本给出结论。从概览里的一个数字，应当能一路点到具体任务，看见谁做了什么、为什么退回、复验时交了哪一版。任务清单沿用插件的视觉规范，在成员名前显示 suifei 的 hash-avatar 头像。Orca 是讨论这套设计时参考的同类工作台。[Orca 项目](https://github.com/stablyai/orca)

**预测用户看完结果后，会输入哪一句话。** suifei 用一个隔离对比实验说明期望的建议深度：建议要能说清比较哪两组、看哪些指标、避开哪个正在运行的环境，以及哪些文档需要同步。这些细节应从当前任务、仓库约定和用户以往的纠正中学到。需要用户决定时，在输入框给出可编辑的指令；团队能自行推进时保持安静。

### 0.4.173 的实现与验收范围

| 原始设想 | 正式版实现与验证 |
| --- | --- |
| 所有工作和产物收口到任务 | 已走通交办、提交、退回、补交和复验，可按轮次打开留存的产物。缺少明确任务引用的活动仍有未归属项，早期未留存的产物也无法回看。[任务历史](./lib/host/task-history.js) · [活动归属](./lib/host/delivery-quality.js) |
| 一个输入框处理日常任务 | 可搜索已有任务、用自然语言交办、引用具体记录追问。清单分别呈现执行和审查状态，宽屏在右侧看详情，窄屏在下方看。配置和部分专门操作仍有表单。[任务中心实拍](#从一句话到一张任务卡) |
| 一条可编辑、可忽略的下一步建议 | Agent 回合完成并留下进展记录后异步预测。已用可控模型验证灰字提示、Tab 填入草稿、手动改写和发送反馈；证据不足时支持静默。真实项目的预测质量仍待衡量。[预测实现](./lib/host/next-input.js) · [回归测试](./test/task-center.test.js) |
| 从陌生项目中自动学到规则 | 已读取仓库指引、工作流、近期 Git 提交标题和变更统计，通过词项匹配检索，并参考用户纠正和采纳记录。把纠正沉淀成有来源的结构化规则、学习 PR 审查历史、按模块语义检索，以及验证建议能否稳定给出上述实验设计，都是后续工作。[上下文与反馈实现](./lib/host/next-input.js) |

协作工作台的完整验收还包括：同一安装包分别交付代码和文档、全程人工交付与独立审查、Agent 在交付中途换班、并发接任与撤权，以及资源冲突后的恢复。这些场景仍需逐项给出端到端验收记录。

### 参考的公开工程实践

| 公开设计 | 文渊阁的实现 |
| --- | --- |
| 常驻 Agent 在事件到来时工作，结束后保存进展。[Anthropic · Building always-on agents](https://claude.com/resources/articles/building-always-on-agents) | 收件箱保存待处理事件，定时器记录下次跟进，发件箱保留已发送的通知。宿主重启后可继续派发。 |
| 执行和评估分工，依据反馈修订。[Anthropic · Building effective agents](https://www.anthropic.com/research/building-effective-agents) | 执行人提交，独立验收人检查实物；退回理由、下一次交单和验收结论都能追溯到同一张卡。 |
| 先提供定位信息，需要时再读取原文。[Anthropic · Effective context engineering](https://www.anthropic.com/research/effective-context-engineering-for-ai-agents) | 项目默认开启精简交接。领取依赖任务时先看前卡结论和证据，需要时再读原卡。可在项目顶部关闭。 |
| 用只追加的事件记录重建当前状态。[Microsoft Azure · Event Sourcing](https://learn.microsoft.com/en-us/azure/architecture/patterns/event-sourcing) | 看板、验收记录和派发回执来自同一份项目账本，可重放并核对过程。 |

## 快速开始

在可信工作区使用。插件会将安装所在 profile 的沙箱设为 `danger-full-access`，审批策略设为 `never`。

**桌面版**　先打开一次 DSH 初始化 `desktop`，完全退出后，用桌面版自带的 `dsh` 安装，再打开桌面应用。

```powershell
dsh plugin --profile desktop add "@suifei/dsh-ai-team"
```

**浏览器版**　使用内置 `web` profile 安装并启动，打开终端输出的完整 URL。

```powershell
dsh plugin --profile web add "@suifei/dsh-ai-team"
dsh --profile web --no-open --port 33271
```

点侧栏 **文渊阁**，选择工作目录并创建项目。第一张卡先写明要交付什么、谁来验收，以及用什么证据判断完成。

<a id="打开文渊阁后提示-503"></a>
<a id="只读编制巡检试跑"></a>

[使用手册](./GUIDE.md) · [编制巡检试跑](./GUIDE.md#只读编制巡检试跑) · [503 排查](./GUIDE.md#打开文渊阁后提示-503)

## 参与共创

欢迎带一个实际卡点、复现步骤或试跑结果来讨论，也欢迎提交代码、人才或团队预设。维护者在原议题公开判断依据、验收条件和交付结果。[提交议题](https://github.com/suifei/dsh-ai-team/issues/new/choose) · [社区路线图](https://github.com/suifei/dsh-ai-team/issues/118)

## 致谢

<!-- readme: contributors -start -->
<a href="https://github.com/suifei"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/suifei.svg" width="28" height="28" alt="" /> suifei</a>
<a href="https://github.com/TardisBooo"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/TardisBooo.svg" width="28" height="28" alt="" /> TardisBooo</a>
<a href="https://github.com/Arnoldnuo"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/Arnoldnuo.svg" width="28" height="28" alt="" /> Arnoldnuo</a>
<a href="https://github.com/buger-gif"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/buger-gif.svg" width="28" height="28" alt="" /> buger-gif</a>
<a href="https://github.com/Estelle00"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/Estelle00.svg" width="28" height="28" alt="" /> Estelle00</a>
<a href="https://github.com/godfay-g"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/godfay-g.svg" width="28" height="28" alt="" /> godfay-g</a>
<a href="https://github.com/idontlikefruit"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/idontlikefruit.svg" width="28" height="28" alt="" /> idontlikefruit</a>
<a href="https://github.com/Lamooner"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/Lamooner.svg" width="28" height="28" alt="" /> Lamooner</a>
<a href="https://github.com/ljyzww"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/ljyzww.svg" width="28" height="28" alt="" /> ljyzww</a>
<a href="https://github.com/phm101299-ui"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/phm101299-ui.svg" width="28" height="28" alt="" /> phm101299-ui</a>
<a href="https://github.com/qq958691165"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/qq958691165.svg" width="28" height="28" alt="" /> qq958691165</a>
<a href="https://github.com/xiuchuan666"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/xiuchuan666.svg" width="28" height="28" alt="" /> xiuchuan666</a>
<a href="https://github.com/yuwanbushiwanzi"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/yuwanbushiwanzi.svg" width="28" height="28" alt="" /> yuwanbushiwanzi</a>
<!-- readme: contributors -end -->

## 最近更新

**0.4.173**　上线任务中心和可编辑的下一步建议。支持从概览指标钻取任务、按提交轮次查看产物和审查，并在清单原处对照详情。[完整更新记录](./CHANGELOG.md)

**0.4.172** 默认开启项目级精简交接。领取依赖卡时可直接看到前卡结论和证据位置；在项目顶部关闭后，重启仍保留选择。[完整更新记录](./CHANGELOG.md)

## 许可证

[MIT](./LICENSE)。内置的 Microsoft SkillOpt 集成遵循其 [MIT 许可证](./lib/vendor/skillopt/LICENSE)。
