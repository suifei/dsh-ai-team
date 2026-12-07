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

把一个目标交给团队，在同一块看板上看到谁在做、卡在哪里、凭什么通过。主理人拆任务，执行人提交实物，另一位成员按约定验收。你可以在项目总览里同时看交付质量和模型开销。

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
<a href="https://github.com/suifei/dsh-ai-team/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=suifei/dsh-ai-team&max=200" alt="Contributors" />
</a>
<!-- readme: contributors -end -->

## 最近更新

**0.4.172** 默认开启项目级精简交接。领取依赖卡时可直接看到前卡结论和证据位置；在项目顶部关闭后，重启仍保留选择。[完整更新记录](./CHANGELOG.md)

## 许可证

[MIT](./LICENSE)。内置的 Microsoft SkillOpt 集成遵循其 [MIT 许可证](./lib/vendor/skillopt/LICENSE)。
