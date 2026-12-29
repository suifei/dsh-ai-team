<h1 align="center"><img src="./icon.svg" width="38" height="38" align="absmiddle" alt="" /> 文渊阁</h1>

<p align="center"><strong>DeepSeek Harness 的 AI 团队工作台</strong><br />一句话派任务，多地 AI 团队协作交付。</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@suifei/dsh-ai-team"><img alt="npm" src="https://img.shields.io/npm/v/@suifei/dsh-ai-team?color=2f6feb&label=npm"></a>
  <a href="https://github.com/suifei/dsh-ai-team/releases"><img alt="release" src="https://img.shields.io/github/v/release/suifei/dsh-ai-team?color=2f6feb"></a>
  <a href="./LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-2f6feb"></a>
  <a href="https://github.com/suifei/dsh-ai-team/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/suifei/dsh-ai-team?style=social"></a>
</p>

<p align="center">
  <a href="#快速开始"><strong>安装</strong></a> ·
  <a href="https://suifei.github.io/dsh-ai-team/"><strong>官网</strong></a> ·
  <a href="https://suifei.github.io/dsh-ai-team/start.html">手册</a> ·
  <a href="https://suifei.github.io/dsh-ai-team/gallery.html#1">导览</a> ·
  <a href="https://suifei.github.io/dsh-ai-team/changes.html">更新</a>
</p>

<p align="center">
  <a href="https://raw.githubusercontent.com/suifei/dsh-ai-team/main/media/posters/wenyuan-0.6.1.png"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/main/media/posters/wenyuan-0.6.1.png" width="352" alt="文渊阁 0.6.1 发布海报，从个人工作台到多团队协作" /></a>
  <a href="https://raw.githubusercontent.com/suifei/dsh-ai-team/main/media/posters/skynet-architecture.png"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/main/media/posters/skynet-architecture.png" width="352" alt="天网架构图，一个中心枢纽连接 N 个参与者，每位参与者都有自己的 AI 团队" /></a>
</p>

<p align="center">
  <a href="https://raw.githubusercontent.com/suifei/dsh-ai-team/main/media/posters/wenyuan-0.6.1.png">版本海报</a> ·
  <a href="https://raw.githubusercontent.com/suifei/dsh-ai-team/main/media/posters/skynet-architecture.png">天网架构图</a> ·
  <a href="#问题反馈与交流">QQ 群 515567968</a>
</p>

## 快速开始

在可信工作区使用。插件会将安装所在 profile 的沙箱设为 `danger-full-access`，审批策略设为 `never`。

文渊阁要求 DSH `0.2.1-rc.2` 或更新版本。正式版和预览版使用同一条最低版本规则。在原安装配置中直接更新文渊阁，即可继续使用已有项目和会话。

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

点 **文渊阁** 旁的版本号可[检查更新](./GUIDE.md#检查文渊阁更新)、查看新版说明。在支持直接更新的 DSH 里，由所有者[确认安装范围](https://suifei.github.io/dsh-ai-team/gallery.html#71)后安装。

<a id="打开文渊阁后提示-503"></a>
<a id="只读编制巡检试跑"></a>

[手机端 DSH Go](https://suifei.github.io/dsh-ai-team/mobile.html) · [编制巡检试跑](./GUIDE.md#只读编制巡检试跑) · [503 排查](./GUIDE.md#打开文渊阁后提示-503)

## 从一句话到一张任务卡

> 把包邮门槛改成 80 元。用两笔订单验证，79 元收 8 元运费，80 元免运费。

点 **＋ 派任务** 发出这句话。主理人分工，执行人提交改动，验收人核对两笔订单。点总览里的数字，就能回到任务卡查看文件、讨论和验收记录。

只想问问「为什么要测 79 元和 80 元？」可以在主对话里选中这句话，点 **旁聊解释**。回答只出现在[旁聊](https://suifei.github.io/dsh-ai-team/workspace.html)里，不会打断团队或新建任务。

在 [DSH 主会话](https://suifei.github.io/dsh-ai-team/gallery.html#67)和子代理会话里，点标题栏的 **旁聊** 气泡即可提问。[右侧内嵌的子会话](https://suifei.github.io/dsh-ai-team/gallery.html#68)在顶部点 **旁聊**。只读子会话也能先选中文字再提问。每个会话的旁聊独立，刷新页面后清空。

调整本项目的人员，点 **当前协作 → 管理成员**。查看跨项目人员、准备新项目预设或更改全局提示词，打开侧栏的 **[团队管理](https://suifei.github.io/dsh-ai-team/teams.html)**。

[![新版工作区总览，查看最近交付、待你处理的事项和任务依赖](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/overview.png)](https://suifei.github.io/dsh-ai-team/gallery.html#10)

[快速派任务](https://suifei.github.io/dsh-ai-team/dispatch.html) · [工作流画布](https://suifei.github.io/dsh-ai-team/workflow.html) · [并行验收](https://suifei.github.io/dsh-ai-team/reviews.html) · [成员对话](https://suifei.github.io/dsh-ai-team/teams.html) · [下一步建议](https://suifei.github.io/dsh-ai-team/next-step.html) · [用量与耗时](https://suifei.github.io/dsh-ai-team/cost.html)

**自动补位复验。** QA 自己交单且没有另一位合格 QA 时，文渊阁会派给未参与执行的评审员，沿用原证据和验收清单。任务详情会显示实际接手的人。

<details>
<summary>查看自动补位复验的任务详情</summary>

[![任务详情显示后备评审自动接手，原交单和验收清单仍在同一张卡上](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/qa-standby.png)](https://suifei.github.io/dsh-ai-team/gallery.html#52)

<sub>隔离的 DSH 0.4.0-rc.1 实测，使用演示数据和受控模型。</sub>

</details>

## 执行中也能调整分工

点 **派任务**，把新的要求发给主理人，或加入待办。主理人可以把尚未开工、写入范围互不重叠的步骤改成并行，保留原来的依赖和验收要求。

| [执行中追加要求](https://suifei.github.io/dsh-ai-team/dispatch.html) | [项目操作 → Git 自动验收](https://suifei.github.io/dsh-ai-team/reviews.html) |
| --- | --- |
| [![清单执行中追加任务](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/dispatch-active.png)](https://suifei.github.io/dsh-ai-team/gallery.html#59) | [![Git 自动验收](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/git-auto-review.png)](https://suifei.github.io/dsh-ai-team/gallery.html#55) |

**Git 自动验收** 适用于本机普通项目的新工作树任务。独立成员复验、合入检查都通过，才合入本地团队集成分支。默认补上的 `git diff --cached --check` 只检查空白错误，请按项目设置测试或构建命令。

## 天网 · 和异地同事一起交付

**仓库留在中枢，同事领到任务就能改文件。** 新建本机中枢时，选择上次提交或团队集成版，未提交的改动留在原处。也可以核对后只追加已验收的成果。无需停下本机任务、推送到 GitHub 或接入 DSH Remote。

同事点 **领取并打开文件**，按需查找和编辑，或点 **交给本机团队**。每次认领都有独立的中枢草稿。限定修改路径只约束写入，请先核对共享版本里有哪些可读资料。

| 中心枢纽 · 管理主仓库，邀请同事 | 参与者 · 发布问题，领取任务 |
| --- | --- |
| [![本机枢纽的邀请、网络和问题发布入口](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/collaboration-hub.png)](https://suifei.github.io/dsh-ai-team/gallery.html#49) | [![切到参与者，给订单配送提出需求](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/collaboration-participant.png)](https://suifei.github.io/dsh-ai-team/gallery.html#50) |

| 领取后直接访问中枢分支 | 查找、编辑文件并核对变更 |
| --- | --- |
| [![天网远程工作区，领取后无需下载仓库](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/collaboration-workspace.png)](https://suifei.github.io/dsh-ai-team/gallery.html#53) | [![在中枢的任务分支核对修改并提交 PR](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/collaboration-files.png)](https://suifei.github.io/dsh-ai-team/gallery.html#63) |

**保存和合入分两步。** 保存只更新本次草稿。核对变更、填写验证记录并提交 PR 后，由其他人评审。上游变化时先核对冲突，新交付需要重新批准。发起人合入团队集成分支，原工作分支不变。

| 远程提交示例 · 99 元包邮 | 独立评审示例 · 80 元包邮 |
| --- | --- |
| [![对照任务分支的文件差异，填写交付说明和验证记录](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/collaboration-submit.png)](https://suifei.github.io/dsh-ai-team/gallery.html#66) | [![核对 79 元和 80 元订单，批准或退回修改](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/collaboration-review.png)](https://suifei.github.io/dsh-ai-team/gallery.html#44) |

| 评审期间上游有新版本 | 逐个核对冲突文件 |
| --- | --- |
| [![核对当前上游与原交付版本](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/collaboration-upstream.png)](https://suifei.github.io/dsh-ai-team/gallery.html#54) | [![对照上游版本，确认采用当前文件](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/collaboration-conflict.png)](https://suifei.github.io/dsh-ai-team/gallery.html#64) |

**已有中枢** 继续使用原模式。双方更新插件、完成在途交付后，发起人关闭局域网和公网入口，点 **切换至远程工作区**，确认后再打开所需入口。原授权和协作记录保留。绑定 GitHub 或 GitLab 的项目仍在原平台提交和合入 PR 或 MR。

**加入同事的项目**　从普通项目加入，左侧会出现独立的「天网 · 项目名」。原项目的任务、会话和代码留在原处。

[![在独立工作区查看同事发布的问题](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/collaboration-isolated.png)](https://suifei.github.io/dsh-ai-team/gallery.html#60)

**退出与重新加入**　点顶部枢纽名称，选择 **退出协作**。即使中枢离线，也能先在本机退出。中枢收到通知后自动归还未交单任务。本地代码、已提交的 PR 和讨论记录保留。想再参与，填入地址和新邀请码，等发起人批准。

| 主动退出 · 保留本地改动 | 重新加入 · 申请新的设备授权 |
| --- | --- |
| [![点枢纽名称，展开退出协作入口](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/collaboration-leave.png)](https://suifei.github.io/dsh-ai-team/gallery.html#61) | [![在原天网工作区重新加入](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/collaboration-rejoin.png)](https://suifei.github.io/dsh-ai-team/gallery.html#62) |

### 用 Cloudflare 临时连接异地同事

优先使用可信局域网。跨网时，发起人展开 **临时公网**，按提示安装或复用 `cloudflared`，再点 **开启临时公网**。回连通过后，将地址和邀请码分开发送。临时入口默认关闭，用完可单独关闭。

| 确认工具和开启入口 | 验证通过后复制公网地址 |
| --- | --- |
| [![在中枢开启 Cloudflare 临时公网](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/collaboration-access.png)](https://suifei.github.io/dsh-ai-team/gallery.html#38) | [![公网验证通过，复制临时地址](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/collaboration-public.png)](https://suifei.github.io/dsh-ai-team/gallery.html#39) |

**地址变了，只换地址。** 参与者点枢纽名称，填入新地址，点 **使用新地址继续**。核对为同一中枢且授权有效，就能接着编辑原草稿。

**公网实测**　在同一台电脑上启动两个独立的 DSH Web 实例，通过真实 Cloudflare 公网地址完成两笔 PR 的交付、独立验收和合入。重建隧道后保留了原授权与未交草稿。首次开通和重新开通分别等待约 56 秒和 20 秒。实测使用受控模型和虚构项目，界面图为脱敏演示。

[跟图操作 · 局域网与公网](https://suifei.github.io/dsh-ai-team/collaboration.html) · [看板](https://suifei.github.io/dsh-ai-team/gallery.html#43) · [贡献榜](https://suifei.github.io/dsh-ai-team/gallery.html#48) · [性能对照](https://suifei.github.io/dsh-ai-team/collaboration.html#skynet-benchmark)

### 天网并发实测

**100 台模拟参与端交齐 100 份待审 PR，耗时缩短 60.2%。** 中枢将突发请求按先后顺序排队，合并重复的 Git 读取，缩短交付检查时其他人等待的时间。700 次请求全部首次成功。

使用同一份项目，分别在 0.6.5 开发期间的优化前后各跑一轮。每个参与端独立授权，同步看板、领一单、读两章、改一章、回读并交 PR。下表按优化前 → 优化后排列。

| 中枢实测 | 10 台参与端 | 100 台参与端 |
| --- | ---: | ---: |
| 总耗时 | 9.653 → 3.954 秒 | 78.903 → 31.385 秒 |
| 收到 429 后补送 | 28 → 0 次 | 654 → 0 次 |
| 单请求耗时 P95 | 4.159 → 1.145 秒 | 25.894 → 7.543 秒 |
| 累计 CPU 用时 | 23.08 → 10.47 核秒 | 254.14 → 112.55 核秒 |
| 平均 CPU 占用 | 10.87% → 12.04% | 14.64% → 16.30% |
| 峰值工作集总和 | 475.34 → 481.11 MiB | 610.35 → 516.25 MiB |
| 工作阶段磁盘净增 | 0.797 → 0.797 MiB | 2.496 → 2.497 MiB |
| 双向 HTTP 流量 | 1.63 → 1.47 MB | 23.61 → 19.86 MB |

测试使用 22 个逻辑处理器、108 个文件共 67.125 MiB，客户端通过本机回环连接 DSH 中枢。CPU 与内存含中枢子进程，工作集可能重复统计共享页。磁盘净增按文件逻辑大小计算，排除一次性集成工作树和初始化。流量包含加密正文、HTTP 头及补送。

计时从同步看板到交付待审，不含邀请建单、模型推理、编译和评审合入。百台负载未经过 Cloudflare，结果仅供同机对照。

## 遇到故障，从提示直接处理

宿主或模型服务明确报错时，点 **换模型** 可以查看受影响的成员。长时间推理、流式输出和工具执行不会因耗时触发超时提醒。DSH 的 V8 堆占用较高时，工作台显示采样值和恢复线。点 **并发 → 内存保护** 可选择自动、仅紧急时或关闭。[查看处理方法](https://suifei.github.io/dsh-ai-team/trouble.html)

[![模型故障提醒](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/model-alert.png)](https://suifei.github.io/dsh-ai-team/gallery.html#56)

| 确认成员和备用模型 | 调整同一 DSH 下的保护策略 |
| --- | --- |
| [![给受影响的成员换模型](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/model-switch.png)](https://suifei.github.io/dsh-ai-team/gallery.html#57) | [![选择内存保护策略](https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.7/site/screens/memory-strategy.png)](https://suifei.github.io/dsh-ai-team/gallery.html#58) |

<sub>截图取自隔离的 DSH Web 工作台，使用虚构项目和演示数据。原有双端协作实测图使用受控模型，地址与邀请码已脱敏。点图可看大图和操作说明。</sub>

<a id="single-task-benchmark"></a>

<details>
<summary><strong>实测效果</strong> · 同一项修复，比较耗时、Token 和验收结果</summary>

| 运行方式 | 交办到外验通过 | 模型请求 | 全程 Token | 外验轮数 | 交付测试检出的缺陷 |
| --- | ---: | ---: | ---: | ---: | ---: |
| 关闭插件，普通会话 | 53.125 秒 | 13 | 205,187 | 2 | 9/11 |
| 0.4.196 团队模式 | 81.234 秒 | 33 | 757,121 | 2 | 5/11 |
| **0.4.197 团队模式** | **66.641 秒** | **13** | **192,382** | **1** | **11/11** |

各组只跑一次，表中仅列完成验收的样本。结果只代表这项历史任务。[查看测试条件、失败样本与优化细节](./GUIDE.md#历史实测)

</details>

<details>
<summary><strong>设计依据</strong> · 为什么围绕任务协作，下一步建议从何而来</summary>

suifei 把 GitHub 的问题、提交和评审放进同一张任务卡，也提出了「下一步建议」。插件参考用户原话、项目规则和最新交付，在输入框里给出建议。按 **Tab** 填入，编辑后再发送。[设计与验证范围](./GUIDE.md#设计依据)

</details>

## 问题反馈与交流

[提交问题](https://github.com/suifei/dsh-ai-team/issues/new/choose) · [社区路线图](https://github.com/suifei/dsh-ai-team/issues/118) · [QQ 群 515567968](https://raw.githubusercontent.com/suifei/dsh-ai-team/main/media/feedback/qq-group-515567968.jpg)

<details>
<summary>扫码加入 QQ 群</summary>

<p>
  <img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/main/media/feedback/qq-group-515567968.jpg" width="176" alt="问题反馈 QQ 群 515567968 二维码" />
</p>

</details>

## 致谢

<!-- readme: contributors -start -->
<a href="https://github.com/TardisBooo"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/TardisBooo.svg" width="28" height="28" alt="" /> TardisBooo</a>
<a href="https://github.com/Arnoldnuo"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/Arnoldnuo.svg" width="28" height="28" alt="" /> Arnoldnuo</a>
<a href="https://github.com/buger-gif"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/buger-gif.svg" width="28" height="28" alt="" /> buger-gif</a>
<a href="https://github.com/ckskys"><img src="media/contributors/ckskys.svg" width="28" height="28" alt="" /> ckskys</a>
<a href="https://github.com/Estelle00"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/Estelle00.svg" width="28" height="28" alt="" /> Estelle00</a>
<a href="https://github.com/godfay-g"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/godfay-g.svg" width="28" height="28" alt="" /> godfay-g</a>
<a href="https://github.com/idontlikefruit"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/idontlikefruit.svg" width="28" height="28" alt="" /> idontlikefruit</a>
<a href="https://github.com/Lamooner"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/Lamooner.svg" width="28" height="28" alt="" /> Lamooner</a>
<a href="https://github.com/ljyzww"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/ljyzww.svg" width="28" height="28" alt="" /> ljyzww</a>
<a href="https://github.com/phm101299-ui"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/phm101299-ui.svg" width="28" height="28" alt="" /> phm101299-ui</a>
<a href="https://github.com/qq958691165"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/qq958691165.svg" width="28" height="28" alt="" /> qq958691165</a>
<a href="https://github.com/xiuchuan666"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/xiuchuan666.svg" width="28" height="28" alt="" /> xiuchuan666</a>
<a href="https://github.com/yuwanbushiwanzi"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.4.173/media/contributors/yuwanbushiwanzi.svg" width="28" height="28" alt="" /> yuwanbushiwanzi</a>
<a href="https://github.com/reY2ox"><img src="https://cdn.jsdelivr.net/npm/@suifei/dsh-ai-team@0.4.195/media/contributors/reY2ox.svg" width="28" height="28" alt="" /> reY2ox</a>
<a href="https://github.com/SongheGitHub"><img src="https://cdn.jsdelivr.net/npm/@suifei/dsh-ai-team@0.4.198/media/contributors/SongheGitHub.svg" width="28" height="28" alt="" /> SongheGitHub</a>
<a href="https://github.com/fanyijiyi"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.0/media/contributors/fanyijiyi.svg" width="28" height="28" alt="" /> fanyijiyi</a>
<a href="https://github.com/Jerryyyyy1"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.3/media/contributors/Jerryyyyy1.svg" width="28" height="28" alt="" /> Jerryyyyy1</a>
<a href="https://github.com/Oxalicc"><img src="https://raw.githubusercontent.com/suifei/dsh-ai-team/v0.6.3/media/contributors/Oxalicc.svg" width="28" height="28" alt="" /> Oxalicc</a>
<!-- readme: contributors -end -->

## 最近更新

**0.6.7**　DSH 主会话和子代理会话都能单独旁聊。点文渊阁旁的版本号看更新说明，确认后安装。修正了待决问题、成员点名和模型超时提醒。

**0.6.6**　新增独立旁聊，可引用消息追问。项目成员与全局设置分开管理。修复主理人给自己派单、成员重复唤醒和刷新后用量表重复显示的问题。

**0.6.5**　天网远程工作区按需读写中枢文件，参与端无需克隆仓库。重建 Cloudflare 隧道后可换址续接。同机百台模拟从同步看板到全部交 PR 的耗时缩短 60.2%。

**0.6.4**　从普通项目加入天网会打开独立工作区。参与者可主动退出，离线也能退。未交单任务自动归还，本地代码和已提交的 PR 保留。

**0.6.3**　天网支持按版本同步工作区，交付时只传差量。任务执行中可追加需求、调整并行步骤。工作台支持 Git 自动验收、故障换模和内存保护设置。

**0.6.2**　QA 自己交单时可由已有评审员自动补位复验。沿用原交单、证据和清单，验收通过后解锁依赖任务。

**0.6.1**　新版工作台把常用操作放进蓝色工具栏。同一项目可同时主持天网枢纽、加入同事的枢纽，切换身份就能向任一方发布问题。

[完整更新记录](./CHANGELOG.md) · [历史版本](https://github.com/suifei/dsh-ai-team/releases)

## 许可证

[MIT](./LICENSE)。内置的 Microsoft SkillOpt 集成遵循其 [MIT 许可证](./lib/vendor/skillopt/LICENSE)。
