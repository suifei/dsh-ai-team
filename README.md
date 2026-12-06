<p align="center">
  <img src="./icon.svg" width="88" height="88" alt="文渊阁" />
</p>

<h1 align="center">文渊阁</h1>

<p align="center">
  <strong>把工作交给一支 AI 团队：它们把事做到底，你定方向、把关键的关。</strong>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/@suifei/dsh-ai-team"><img alt="npm" src="https://img.shields.io/npm/v/@suifei/dsh-ai-team?color=2f6feb&label=npm"></a>
  <a href="https://github.com/suifei/dsh-ai-team/releases"><img alt="release" src="https://img.shields.io/github/v/release/suifei/dsh-ai-team?color=2f6feb"></a>
  <a href="./LICENSE"><img alt="license" src="https://img.shields.io/badge/license-MIT-2f6feb"></a>
  <img alt="tests" src="https://img.shields.io/badge/tests-439%20passing-2ea043">
  <img alt="dsh" src="https://img.shields.io/badge/DeepSeek%20Harness-plugin-6f42c1">
  <a href="https://github.com/suifei/dsh-ai-team/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/suifei/dsh-ai-team?style=social"></a>
</p>

<p align="center">觉得有用？点右上角 ⭐ <a href="https://github.com/suifei/dsh-ai-team">Star</a> 支持一下，也欢迎 <a href="https://github.com/suifei/dsh-ai-team/issues">提 issue</a> 和 <a href="https://github.com/suifei/dsh-ai-team/pulls">发 PR</a>。</p>

> [!IMPORTANT]
> **🤝 社区共创：文渊阁下一步怎么走，由社区决定。**
>
> 任何想法都欢迎[提到 Issue 里](https://github.com/suifei/dsh-ai-team/issues/new/choose)。你可以描述一个实际卡点，也可以提出新方向、参与试跑或补充证据。
>
> 维护者会公开说明判断依据和下一步，发布结果也会回到对应的 Issue。跨版本推进的目标和验收证据见[社区共创路线图](https://github.com/suifei/dsh-ai-team/issues/118)。

> 文渊阁，藏修、校勘、纂辑之地。  
> 在这里，Human 不在环里逐条调度，而是在环上定方向、守信任、做最后那一步。

`@suifei/dsh-ai-team` 是 DeepSeek Harness 的按需启用插件。装进正在使用的 `desktop` 或 `web` profile 后，DSH 里出现一个三栏工作台，左侧是 Project 与成员，中间是主对话 / 看板 / 总览，右侧是 Thread。Agent 自己认领 Task、互相交接，由做的人以外的成员验收。Human 只处理方向、信任和不可撤回的决定。

新 Project 自带一组可改的默认成员：**墨渊（主理人）**、**青岚（执行）**、**白砚（验收）**、**玄策（编程）**、**知微（UX 设计）**、**观澜（业务）**。名字、职责、个性、模型都可以改；模型提供商和模型名称直接读取 DSH 的 `llm` 目录，不需要手填 id。

主理人只调度交付：产出只交给对应角色，主理人不看、不核对成果内容，只问负责人做全没有——没做全催继续，做全了交给下一位；内容对不对由验收人把关，主理人不能验收或退回别人的产出。

## 致谢

<p>
  <a href="https://github.com/idontlikefruit"><img src="https://avatar.onrpc.com/v1/idontlikefruit.svg?size=48&amp;fp=0&amp;anim=0" width="24" height="24" alt="" align="absmiddle" />&nbsp;@idontlikefruit</a>、
  <a href="https://github.com/buger-gif"><img src="https://avatar.onrpc.com/v1/buger-gif.svg?size=48&amp;fp=0&amp;anim=0" width="24" height="24" alt="" align="absmiddle" />&nbsp;@buger-gif</a>、
  <a href="https://github.com/Estelle00"><img src="https://avatar.onrpc.com/v1/Estelle00.svg?size=48&amp;fp=0&amp;anim=0" width="24" height="24" alt="" align="absmiddle" />&nbsp;@Estelle00</a>、
  <a href="https://github.com/phm101299-ui"><img src="https://avatar.onrpc.com/v1/phm101299-ui.svg?size=48&amp;fp=0&amp;anim=0" width="24" height="24" alt="" align="absmiddle" />&nbsp;@phm101299-ui</a>、
  <a href="https://github.com/godfay-g"><img src="https://avatar.onrpc.com/v1/godfay-g.svg?size=48&amp;fp=0&amp;anim=0" width="24" height="24" alt="" align="absmiddle" />&nbsp;@godfay-g</a>、
  <a href="https://github.com/qq958691165"><img src="https://avatar.onrpc.com/v1/qq958691165.svg?size=48&amp;fp=0&amp;anim=0" width="24" height="24" alt="" align="absmiddle" />&nbsp;@qq958691165</a>、
  <a href="https://github.com/Arnoldnuo"><img src="https://avatar.onrpc.com/v1/Arnoldnuo.svg?size=48&amp;fp=0&amp;anim=0" width="24" height="24" alt="" align="absmiddle" />&nbsp;@Arnoldnuo</a>、
  <a href="https://github.com/Lamooner"><img src="https://avatar.onrpc.com/v1/Lamooner.svg?size=48&amp;fp=0&amp;anim=0" width="24" height="24" alt="" align="absmiddle" />&nbsp;@Lamooner</a>、
  <a href="https://github.com/ljyzww"><img src="https://avatar.onrpc.com/v1/ljyzww.svg?size=48&amp;fp=0&amp;anim=0" width="24" height="24" alt="" align="absmiddle" />&nbsp;@ljyzww</a>、
  <a href="https://github.com/xiuchuan666"><img src="https://avatar.onrpc.com/v1/xiuchuan666.svg?size=48&amp;fp=0&amp;anim=0" width="24" height="24" alt="" align="absmiddle" />&nbsp;@xiuchuan666</a>、
  <a href="https://github.com/TardisBooo"><img src="https://avatar.onrpc.com/v1/TardisBooo.svg?size=48&amp;fp=0&amp;anim=0" width="24" height="24" alt="" align="absmiddle" />&nbsp;@TardisBooo</a>、
  <a href="https://github.com/yuwanbushiwanzi"><img src="https://avatar.onrpc.com/v1/yuwanbushiwanzi.svg?size=48&amp;fp=0&amp;anim=0" width="24" height="24" alt="" align="absmiddle" />&nbsp;@yuwanbushiwanzi</a>
</p>

## 最近更新

- **持续跟进与交单核对**（0.4.171）。文渊阁会保存待派消息、定时跟进、周期任务、长期记忆和待发通知。暂停派发时，当前回合可继续收尾交单。项目总览新增每张通过卡的 token、验收等待与返工数据；验收时可对照实际文件、Git HEAD、门禁结果和退出码。
- **脚本开工**（0.4.170）。用 JSON 预览团队、编制与首发任务，确认后直接读取项目和任务 ID。
- **新建工作目录**（0.4.169）。在浏览式目录选择器中创建子目录后，路径直接回填当前项目表单。
- **项目讨论发送**（0.4.168）。`Enter` 发送，`Shift+Enter` 换行。发送按钮移到输入框左侧的工具栏，避开右下角悬浮层。
- **点击成员行打开会话**（0.4.167）。项目侧栏和团队管理页都可直接点击成员行，右侧「⋯」打开成员资料。
- **待验收按本轮提交计时**（0.4.166）。更换负责人后，编制巡检仍按本轮提交时间计算等待时长，并据此判断是否需要补位。
- **巡检连续窗口精确对账**（0.4.165）。连续采样按两次账本水位之间的新增记录统计提交、验收和退回。巡检在首次启动及采样中断后标出新的起点。
- **手动调度项目也能巡检编制**（0.4.164）。打开巡检设置后，即使关闭 PMO 自动，也可按窗口观察待验收任务、验收流量和代理树槽位。采样建议留在诊断日志。
- **一句目标开工**（0.4.163）。在 DSH 会话输入 `/ai-team 开工 目标`，可一起核对预设、编制、首发样稿、执行人和验收条件。确认后创建项目并派发首发任务。
- **会话里建卡和分派**（0.4.162）。可核对整批任务的执行人、交付标准和独立验收项，再一次确认到文渊阁。待领取的原卡也能在会话里分派。
- **会话一次确认多项编制调整**（0.4.161）。增员、改岗位和原任务交接可进入同一份草稿，核对整组后一次写入。
- **巡检验收流量**（0.4.161）。巡检在同一条记录里报告本窗口提交、通过与退回的次数，另列人工自验，方便和待验收积压、槽位余量对照。
- **会话建队按目标补位**（0.4.160）。当目标明确需要的岗位能补齐预设空缺时，同一草稿会列出新增岗位和匹配依据。确认时重新核对整份编制。
- **会话建队人数核对**（0.4.159）。目标可用「配 6 个人」指定人数，草稿列出目标人数和预设编制，人数不一致时先提示调整预设。
- **实时代理树槽位**（0.4.158）。支持 `capacityOf` 的宿主会在编制巡检中报告已占用和剩余槽位，建议新增成员时可看出同时启动是否需要排队。
- **DSH 0.2.3 Alpha 看板兼容**（0.4.158）。工作台沿用宿主 Web 路由的会话认证，修复已登录时看板仍加载失败的问题。
- **会话建队建议与一句话调整编制**（0.4.157）。根据目标匹配团队预设并显示依据。可用一句话准备增员、改岗位或离队交接的草稿。
- **从会话调整编制**（0.4.156）。可查看同一工作区的团队，从人才库增员、修改岗位或把原任务交给接手人后离队。变更经草稿确认。
- **从会话建队与分树容量**（0.4.155）。在 DSH 会话输入目标即可预览目录和岗位，确认后由现有流程创建项目。编制巡检和排队补投按项目代理树处理并发。
- **目录浏览和验收补位**（0.4.154）。新建或编辑项目时可使用宿主的原生对话框或浏览式选择器。桌面安装说明补齐首次初始化和退出步骤。编制巡检标明缺少合格验收人的任务、观察到的成员回合和容量来源。
- **看板受阻、离队交接和只读巡检**（0.4.153）。看板按当前状态显示受阻，历史依赖仍可查。离队与认领按同一顺序处理，待交接的原卡能交给继任者。普通项目可以开启只读编制巡检。
- **派发预检和 DSH 0.2.3 兼容**（0.4.153）。PMO 在唤醒前核对依赖、在手任务和写入范围。工作台兼容新版宿主的会话鉴权。
- **PMO 重启后续跑**（0.4.152）。恢复原会话时即提供模型路由，避免首轮因缺少模型而失败。保留原 PMO 会话、成员关系和任务。
- **文渊阁直接导入技能包**（0.4.151）。「导入技能」可选 Markdown、技能文件夹、ZIP 和 `.skill`。只需安装文渊阁，即可安装完整包并在 DSH 确认可加载后加入技能列表。
- **给成员装技能包**（0.4.150）。成员资料和新建人才增加已安装技能选择和完整技能包导入。
- **会话标题栏看板入口**（0.4.149）。文渊阁管理的 PMO 和成员会话会显示文渊阁图标，点击直达所属项目的看板。运行时的轻微脉冲遵循系统的减少动态效果设置。
- **安装指引与 503 提示**（0.4.148）。快速开始按入口使用内置 `desktop` 或 `web`。连接服务不可用时，工作台提示核对插件安装的 profile 和启动入口。
- **蓝图试跑与项目总览**（0.4.147）。新建项目可按星门项目的团队架构实践，先用两个岗位、一份真实样本跑通交付。开启 PMO 自动后，插件按实测证据派发、确认草稿和扩编复跑。工作台显示当前阶段和下一步，项目总览可查看验收、AI 协作与原始证据。
- **归档项目与团队管理**（0.4.146）。人员池只汇总未归档项目的成员与任务，归档任务和会话仍可查阅。侧栏新增「团队管理」，集中管理项目成员和团队预设。
- **桌面端 503 排查**（0.4.146）。工作台按启动错误提供对应的排查提示。安装和启动方式见下方[快速开始](#快速开始)。
- **PMO 决策排序**（0.4.145）：不再把「不推荐」当作加分，也不按选项字母编号偏向某个方案；结构化建议可以匹配带括注的编号。
- **工作目录选择兜底**（0.4.145）：新建和编辑项目时，如果宿主没有提供此表单可用的目录选择器，可直接粘贴或输入完整路径。不改宿主配置，也不会在提交项目前注册 Workspace。
- **输入框与 @成员**（0.4.120–0.4.123）：输入框随内容长高、可拖大；能贴图、拖文件、选附件；@ 能点名具体成员，被 @ 的成员可以直接在主对话回你；成员可一键复制。文渊阁对话框和 DSH 标准会话（「文渊阁·PMO」）是同一套实现。
- **人才市场**（0.4.124–0.4.129）：9 个内置团队、44 位内置人才，各自带看家技能。可以招聘、复制为可编辑、自建人才并装技能，也能把项目成员「存为人才」；新建项目时选团队，或从人才里挑人组新团队。
- **主理人只调度交付**（0.4.128）：主理人不看产出，只问负责人做全没有；内容由验收人把关。
- **在线人才库**（0.4.130–0.4.131）：「同步在线库」从 [`@suifei/dsh-ai-team-catalog`](https://www.npmjs.com/package/@suifei/dsh-ai-team-catalog) 拉取最新的人才与团队。国内走 npmmirror 整包下载，约 1 秒同步完；逐个文件核对 sha256，失败不影响旧版本，可一键退回内置。
- **头像**（0.4.135–0.4.136）：人才市场、团队、成员卡片都有头像，由 [`@suifei/hash-avatar`](https://www.npmjs.com/package/@suifei/hash-avatar) 在本机按名字生成。这个库**不随插件打包**：插件运行时从 npm 取最新版并缓存在本机，库更新了插件不用重发，新增的种族、画风直接出现在挑选界面里。内置人才预置了参数（默认亚洲人），自定义成员和人才可以选性别、年龄、种族（人类 / 奇幻 / 动物 / 科幻共 88 种）和画风（扁平、像素、水墨等 10 种）。
- **PMO 会话里的收工汇报**（0.4.137）：成员收工后，「【项目】文渊阁·PMO」会话里直接显示它的收工汇报全文，开头带成员头像和名字，不经过模型。
- **热重载后的唤醒**（0.4.138）：插件关再开（含升级）时正在跑回合的成员，暂时收不到唤醒；插件把这些唤醒暂存起来，等那个回合结束后自动补投，不再记成失败。
- **Grok 4.7 可用**（0.4.139）：插件注册的工具参数都是标准的对象 JSON Schema，Grok 4.7 等严格校验工具定义的模型不再在第一条回复前报 HTTP 400。
- **团队扩编**（0.4.140–0.4.143）：多加不同的 AI 员工来提速，不把一个成员克隆成几份。成员超过 DSH 同时运行的上限（默认 8）时，多出的人排队，不再被判失败；开发与验收 1:1 配对，只有一位验收人时大家排队等他验；空闲的开发由 PMO 马上派活，新加的人下一分钟就有活；卡可以写写入范围，与别人正在改的文件重叠就不让认领；推进慢时，收件箱里会有加开发或加验收的建议，由你决定加不加；如果是有人停摆（比如模型报错），建议会改成先恢复他，不必加人；建议里每张卡都有自己的按钮，停摆的成员有「恢复」按钮，直接打开资料窗点「重试」。
- **弹窗与人员池**（0.4.132–0.4.133）：
  - 弹窗占主页面的 90%，功能按钮固定在右上角。
  - 成员资料按「资料 / 模型 / 技能 / 协作」分页签。
  - 新建项目时展示团队成员卡片；组队是三栏：人才列表 → 简介 → 已选成员。
  - 人员池是成员卡片，可以一次给多位成员批量配置模型。

<p align="center">
  <img src="https://github.com/suifei/dsh-ai-team/releases/download/v0.4.135/talent-market-avatars.png" width="860" alt="人才市场：每位人才都有头像，同步在线库后按分类挑人" /><br/>
  <sub>人才市场：每位人才都有自己的头像，同步在线库后按分类挑人</sub>
</p>

<p align="center">
  <img src="https://github.com/suifei/dsh-ai-team/releases/download/v0.4.135/project-members-avatars.png" width="860" alt="项目主对话：左栏成员与消息都带头像" /><br/>
  <sub>项目里：左栏成员和对话消息都带头像</sub>
</p>

<p align="center">
  <img src="https://github.com/suifei/dsh-ai-team/releases/download/v0.4.135/member-profile-avatar.png" width="860" alt="成员资料：挑选头像的性别、年龄、人种" /><br/>
  <sub>成员资料：头像可选性别、年龄、人种，左侧实时预览</sub>
</p>

<p align="center">
  <img src="https://github.com/suifei/dsh-ai-team/releases/download/v0.4.133/new-project-team-cards.png" width="860" alt="新建项目：选团队后展示成员卡片" /><br/>
  <sub>新建项目：选团队后右侧展示每位成员的卡片</sub>
</p>

完整记录见 [CHANGELOG](./CHANGELOG.md)。

### 顺带做了个头像库：hash-avatar

为了让人才市场里的每位人才都有一张自己的脸，我们另做了一个开源库 **[`@suifei/hash-avatar`](https://www.npmjs.com/package/@suifei/hash-avatar)**（[GitHub](https://github.com/suifei/hash-avatar)）<a href="https://github.com/suifei/hash-avatar/stargazers"><img alt="hash-avatar stars" src="https://img.shields.io/github/stars/suifei/hash-avatar?style=social" align="absmiddle"></a>，同样欢迎 Star。文渊阁的头像就是它在本机生成的。

<p align="center">
  <img src="https://avatar.onrpc.com/v1/%E5%A2%A8%E6%B8%8A.svg?gender=male&age=middle&race=asian&size=96" width="72" alt="墨渊" />
  <img src="https://avatar.onrpc.com/v1/%E9%9D%92%E5%B2%9A.svg?gender=female&age=youth&race=asian&size=96" width="72" alt="青岚" />
  <img src="https://avatar.onrpc.com/v1/%E7%99%BD%E7%A0%9A.svg?gender=female&age=youth&race=asian&size=96" width="72" alt="白砚" />
  <img src="https://avatar.onrpc.com/v1/%E7%8E%84%E7%AD%96.svg?gender=male&age=youth&race=asian&size=96" width="72" alt="玄策" />
  <img src="https://avatar.onrpc.com/v1/%E7%9F%A5%E5%BE%AE.svg?gender=female&age=youth&race=asian&size=96" width="72" alt="知微" />
  <img src="https://avatar.onrpc.com/v1/%E8%A7%82%E6%BE%9C.svg?gender=female&age=youth&race=asian&size=96" width="72" alt="观澜" />
</p>

- **由名字或 email 确定**：输入经 SHA-256 决定五官、发型和配色；同一个名字永远是同一张脸。外圈 128 个刻度画出哈希的前 128 位，两个不同输入撞上同一张图的概率低于 UUIDv4 撞车。
- **性别、年龄、种族、画风只是渲染参数**，不进哈希，所以换参数后还是认得出同一个人：`gender=male|female|neutral`、`age=baby|teen|youth|middle|old`；`race` 有人类、奇幻与神话、动物、科幻与奇物四组共 88 种（如 `asian`、`elf`、`fox`、`robot`）；`art` 有 `flat`、`pixel`、`ink`、`comic`、`watercolor` 等 10 种画风。
- **零依赖、同步、浏览器和 Node 都能用**，一张约 0.1 ms、约 6 KB 的 SVG；Apache-2.0。
- **不写代码也能用**：`https://avatar.onrpc.com/<名字>.svg?gender=female&age=youth&race=asian` 直接当图片地址。

```sh
npm i @suifei/hash-avatar
```

```js
const HashAvatar = require('@suifei/hash-avatar');
const svg = HashAvatar.svg('墨渊', { gender: 'male', age: 'middle', race: 'asian', size: 128 });
```

**人才市场**：成员来自可复用的「人才」，团队从人才里挑人组队。

- 人才 `talents/<人才>/talent.yml`：名字、岗位、`duty`（职责：`lead` 主理人 / `qa` 验收 / `executor` 执行，决定拿哪份岗位规程）、头像参数 `avatar: { gender, age, race }`、性格、分类与标签、推荐模型，以及自带技能（`talents/<人才>/skills/<技能>/SKILL.md`）。内置 10 位：默认团队的 6 位，外加架构、评审、技术文档、安全审计。
- 团队 `teams/<团队>/team.yml`：只引用人才（可覆盖名字、岗位、性格，追加技能），`skills/` 放这个团队的三份岗位规程（`ai-team-core` / `ai-team-qa` / `ai-team-executor`），`procedures` 可换成自己的规程。内置默认团队见 [`teams/default/`](teams/default/)。还预置了**逆向工程队** [`teams/reverse/`](teams/reverse/)：静态分析、动态调试、OLLVM 去混淆、移动端逆向、算法复刻与行为对账（`teamPreset: reverse` 启用）。此外预置了文档（`docs`）、视频（`video`）、游戏（`game`）、自媒体写作（`content`）、深度研究（`research`）、科学研究（`science`）、中小学教育软件（`education`）等团队,共 44 位人才可在人才市场挑选、组合或自建。
- 「人员 → 添加成员」先打开人才市场：按分类、关键词挑一位，点「招聘」预填表单，改名、换模型后创建；也可以切到「自定义」从零填写。
- 自建：人才放 `~/.dsh/ai-team/catalog/user/talents/<人才>/`，团队放 `~/.dsh/ai-team/catalog/user/teams/<团队>/`，同名覆盖内置；插件设置 `teamPreset` 选新项目用哪个团队。
- 在「添加成员 → 新建人才」填写名号、岗位、职责、性格。点「导入技能」可选择 DSH 已安装的技能，或选择文件导入 `.md`、ZIP、`.skill`，也可以选择整个技能文件夹。人才还能从现有角色复制技能或自写一份。自带的 Markdown 保存在人才目录，DSH 技能以名称引用。
- 文渊阁直接安装并校验完整包。新建人才的完整包写入 DSH 个人技能目录。成员资料里的「添加 DSH 技能」写入成员实际工作区的 `.dsh/skills/`，由文渊阁自动分配。DSH 保留包内的 `references/` 等相对资源。同名技能可以直接从已安装列表选用。
- 成员资料的「存为人才」可保存成员当前的岗位、职责、性格、模型和技能。DSH 技能保留引用，使用时由目标工作区解析。自带的 Markdown 技能随人才保存。新建或存为人才时，重名自动加序号。
- **组队、建项目选团队**：「新建项目」里选团队（内置或自建），按它种成员、负责人当主理人；「组一个新团队」从人才里挑人（同一人才可招多位）、指定负责人即可保存。插件设置 `teamPreset` 只是不选时的默认值。
- **改内置人才、进化技能**：内置人才点「复制为可编辑」得到同 id 的副本（随时「恢复内置」）；成员资料里技能旁的「进化」会让该成员用 SkillOpt 优化那份技能——内置的先自动复制，插件里的原文件不动。
- **在线人才库同步**：人才市场顶部「同步在线库」从官方在线人才库 [`@suifei/dsh-ai-team-catalog`](https://www.npmjs.com/package/@suifei/dsh-ai-team-catalog)（npmmirror → jsDelivr → npmjs；registry 下整包核对 integrity）取最新的人才与团队，按 `index.json` 逐文件核对 sha256 后整体替换，落到 `~/.dsh/ai-team/catalog/official/<版本>/`；失败不动现有的。优先级：自建 > 在线 > 内置（插件升级后内置版本更高的人才用内置）。「退回内置」删掉本机在线库。内网可设环境变量 `DSH_AI_TEAM_CATALOG_MIRROR` 指向 npmmirror 同形的私有源。在线人才同样只读，可「复制为可编辑」。
- 成员在账本里记下来源人才与版本、职责；人才文件之后再改，不会悄悄改动已招成员的性格与职责。已有项目不受新团队影响。文件写坏时跳过它并在诊断日志记 `catalog.load.fail` / `catalog.team.fail`。

### 从 DSH 会话建队

在已有工作目录的 DSH 会话中输入以下命令。

```text
/ai-team 建队 --team docs 整理接口文档
```

可用 `/ai-team 建队 --recommend 整理接口文档` 根据目标匹配文档、内容、教育、视频或游戏预设。唯一候选会随匹配依据进入草稿。有多个候选或线索不足时，用 `--team` 指定预设。省略这两个选项时使用设置中的团队。

若有明确人数，可用 `/ai-team 建队 --recommend 编写培训教材，配 6 个人`。也可以在目标中说明缺少的分工，例如 `/ai-team 建队 --recommend 整理接口文档，做交互体验评审，配六人`。这个例子在文档预设基础上补入 UX 设计，草稿会标出「体验、交互」作为依据。候选人数或分工有歧义时，先明确目标中的分工，或用 `--team` 指定人数匹配的预设。

会话会显示工作目录、目标、团队预设、人数与岗位。输入草稿末尾的 `/ai-team 确认 草稿ID` 创建项目，或用对应的取消命令丢弃草稿。草稿跟随当前会话，宿主重启后可以重新生成。

新项目会出现在文渊阁，PMO 自动初始关闭。团队准备好后，可以在项目页开启 PMO 自动。

运行中的项目会保存待投递的成员私信、主对话消息、@ 提醒和蓝图决策答复。每条消息按来源事件编号排队，同一成员的队列串行投递。遇到宿主槽位已满或旧代理树尚未释放，插件会保存补投计划与到期时间。重启后重新检查项目状态和成员资格。账本已有投递回执的计划会从恢复队列清除。若宿主恰在接收消息后、插件写入回执前退出，恢复时可能再次投递。

需要一次确认就派发首份样稿时，用 `/ai-team 开工 整理接口文档`。草稿会同时显示推荐团队、执行人、样稿范围和独立验收条件。可在目标末尾写明人数，或用 `/ai-team 开工 --team docs 整理接口文档` 指定预设。确认后可以从看板查看首发任务与派发进展。后续任务也可继续在同一会话起草。

脚本可通过 DSH 已认证的 `commands/execute` 调用同一命令。例如，以目标工作目录创建会话后，在该会话发送：

```text
/ai-team 开工 --json {"goal":"整理接口文档","team":"docs","members":5}
```

仅 `goal` 必填。`team` 指定预设，`members` 核对人数，`workingDir` 可传入当前会话的绝对目录。命令成功时解析 `result.text` 中的 JSON，检查预览里的 `members` 与 `firstTask`。随后在同一会话发送 `/ai-team 确认 <draftId>`，成功回执包含 `projectId` 和 `taskId`。同一宿主运行期间重试确认会返回同一回执。

### 从 DSH 会话调整编制

`/ai-team 编制` 显示当前工作区的项目与成员编号。同一工作区有多个项目时，先选项目，使用 `/ai-team 编制 项目ID` 查看成员。用 `/ai-team 人才 [关键词]` 查看人才编号。

可以用 `/ai-team 调整` 在一句话里说明同一个项目的几项调整。同一工作区有多个项目时，在句子前加项目编号。同名成员或人才会列出编号供选择。

```text
/ai-team 调整 给团队加一位文案
/ai-team 调整 把校书的岗位改为文档协调
/ai-team 调整 让墨痕把任务交给校书后离队
/ai-team 调整 给团队加一位文案，并把校书的岗位改为文档协调，再让墨痕把任务交给校书后离队
```

```text
/ai-team 增员 项目ID 人才ID
/ai-team 改岗位 项目ID 成员ID 新岗位
/ai-team 离队 项目ID 成员ID [接手人ID]
```

变更命令先显示草稿，用同一会话里的确认命令写入。有未收口任务时须指定项目内会留队的接手人。多项调整共用一条账本记录，确认时重新核对成员、人才与原任务。有冲突或草稿过期时，先重新预览再确认。

### 从 DSH 会话建卡和分派

用 `/ai-team 任务` 提交首批任务草稿。每行一张卡，用竖线依次分隔标题、执行人和交付标准。第四列可填写独立验收项，多项用分号隔开。执行人用在队成员的名字或编号。

```text
/ai-team 任务
整理接口示例 | 墨痕 | 提供两组请求和响应 | 字段有出处；示例可复核
统一术语 | 校书 | 列出术语和原文出处
```

同一工作区有多个项目时，在 `任务` 或 `分派` 后写明项目编号。用 `/ai-team 分派 #2 校书` 为看板上待领取的原卡更换执行人。两种命令都在当前会话里显示草稿，确认后由项目现有规则派发。首发试跑项目继续在「首发试跑」推进。

### 按蓝图试跑

在「新建项目 → 按蓝图试跑」填写业务、月目标、你保留的工作、每周可投入时间和手工耗时。插件比较候选的已知手工负担，把首发收窄到一个真实样本和一份待审草稿。预览里可以查看岗位提示词、验收清单和七天上线步骤。

确认蓝图后，项目先建团队负责人和首发执行两个岗位。「试跑流程」显示当前阶段、负责人、证据和下一步。提交真实样本和手工基线后，PMO 按项目开关派发。负责人逐项验收，最多自动退回两轮。

开启 PMO 自动后，插件依据验收清单和提交证据确认草稿可用。登记含准备与审核的实际人工耗时后，确认省时才加入蓝图里的独立验收岗位，并用原样本复跑。关闭 PMO 自动后，可逐步手动确认。有具体选项的可逆执行决策也可由 PMO 代答。缺失事实、超出返工上限以及发布、发送、删除、付费和永久变更继续由你确认。

项目「总览」从账本统计近七天验收、一次通过率和认领至验收的中位耗时。交付流程可跳转到对应看板状态，AI 协作卡可查看成员资料，验收证据可打开原始任务卡。

### 只读编制巡检试跑

在当前 DSH profile 的 `ai-team` 配置中设 `staffingReviewMinutes: 180` 和 `diagLevel: full` 后，运行中的普通项目会随现有巡检周期采样，每个时间窗口记录一次。关闭 PMO 自动时，采样建议只写入诊断日志。暂停项目会暂停巡检，`staffingReviewMinutes: 0`（默认）关闭采样。诊断日志中的 `pmo.staffing.review` 记录采样时的 `pmoAuto`、岗位已分配队列、可认领与待验收队列、最长及平均等待，以及采样窗口内每位成员的提交、验收和退回。返工率按退回的本窗口提交除以本窗口提交数计算，零样本为空。

待验收队列的等待时间从本轮提交开始计算。更换负责人或交接原卡后沿用原起点，返工后再次提交会开启新一轮等待。

连续窗口按 `afterSeq` 到 `headSeq` 之间新入账的记录统计提交、验收和退回。`afterSeq` 是上一条采样的账本水位。首次采样、重启或窗口中断时，`afterSeq` 为 `null`，按 `(since, now]` 的时间范围开启一段新记录。项目级 `acceptanceActivity` 包含已离队成员和人工处理的结果。通过次数包含人工自验，日志另外列出自验次数。

巡检还会记录没有合格验收人的任务 ID 和在队成员运行回合数。宿主提供 `capacityOf` 时，`host-live` 表示当前代理树的实时槽位快照，`occupiedSlots` 和 `remainingSlots` 分别记录占用和余量。`host` 表示这棵树的容量回执，`default` 表示默认估计。这两种来源的占用和余量字段为空。宿主释放槽位后，插件优先补投本树排队最久的成员。加人建议会提示采样时的槽位不足，长期无人可验收的任务也会进入现有补位建议。

巡检复用现有派员建议和冷却规则，记录被暂缓的建议。人员动作仍由已有授权流程处理。试跑样本和调整建议可回到 [#116](https://github.com/suifei/dsh-ai-team/issues/116)。

---

## 为什么是「文渊阁」

- **成员是持久的。** 每个 Agent 有名字、角色、personality、notes、skills 和 session；DSH 重启、上下文压缩、换代之后，它还是它。
- **每个结果都有 owner。** Project 有具名 owner；Task 有唯一 accountable owner，由它推到验收。
- **做的人不验收。** Agent 只能验收已进入待验收、且自己从未认领过的 Task；QA Task 只有 QA 成员能验收。
- **房间是为 Agent 设计的。** 成员从自己的 inbox 拉取消息，而不是被每条消息推着走；对着已经变化的 Thread 写的回复会被退回，并附上变化摘要。
- **一切有记录。** Main stream、Thread、Task、收件箱都是同一本 append-only 账本的视图。
- **按事件唤醒。** 消息、交接、验收请求和到期跟进都可以唤醒成员。项目停止时保留跟进和待发通知，恢复后继续。

---

## 快速开始

安装和启动使用同一个内置 profile。DSH 桌面应用使用 `desktop`，从终端启动浏览器界面使用 `web`。

> 在可信机器和可信 Workspace 中使用。安装插件的 profile 会启用 `danger-full-access` 沙箱模式和默认权限预设，并将审批策略设为 `never`。

### DSH 桌面应用

首次使用时先打开一次 DSH 桌面应用，初始化 `desktop`。完全退出应用后，使用桌面版自带的 `dsh` 安装。

```powershell
dsh plugin --profile desktop add "@suifei/dsh-ai-team"
```

安装后重新打开 DSH 桌面应用，点侧栏 **文渊阁**。

### 浏览器

```powershell
dsh plugin --profile web add "@suifei/dsh-ai-team"
dsh --profile web --no-open --port 33271
```

打开终端输出的完整 URL，点侧栏 **文渊阁**。

从本地源码安装时，把对应安装命令末尾的包名换成本地 checkout 路径，例如 `"E:/works/dsh-ai-team"`。

第一次进入 Project 先设置 **工作目录**：工作目录编辑器会自动弹出，并预填宿主给出的建议值——配置项 `defaultWorkspace` → 当前进程目录 → **`~/works`**（Windows 为 `%USERPROFILE%\works`，Linux/macOS 为 `~/works`；不存在时自动创建）。点「选择目录」或用输入框改成任意已存在的目录即可；**新建项目必须填工作目录**（服务端强制，空目录会被 400 拒绝）。每个 Project 独立一个目录，成员只在这个目录里执行 Task。

「选择目录」会使用宿主的原生对话框或在文渊阁内浏览宿主目录。浏览式选择器支持在当前目录下「新建目录」。选中或创建目录后，路径先回填表单，保存或创建项目时生效。

### 打开文渊阁后提示 503

先确认插件安装在当前入口使用的 profile。桌面应用可用 `dsh plugin --profile desktop list "@suifei/dsh-ai-team" --depth 0` 回读版本。浏览器入口把命令里的 `desktop` 换成 `web`，并打开当前 Web 进程输出的完整 URL。

如果仍报 503，确认同一入口的普通工作区或设置能否打开。在 Issue 里注明操作系统、DSH 与文渊阁版本、安装命令及启动方式，并附去掉查询参数的请求路径与 `error.code`，或一行脱敏启动日志。提交前请删去令牌、Cookie 和个人路径。

---

## 界面

```text
┌ 文渊阁 ───────────────────────────────────────────────────────────┐
│ Projects        │  Main stream / Board / Situation   │  Thread     │
│  # 我的项目      │  主对话：一句话开工                 │  回复        │
│  # UI 项目       │  看板：待处理 / 进行中 / 待验收 / 完成│  验收 / 退回  │
│                 │  态势：需要你 / 团队在做 / 等待受阻 / 最近完成 │ 任务动作     │
│ Agents          │                                    │             │
│  墨渊 (Lead)     │                                    │             │
│  白砚 (QA)       │                                    │             │
└─────────────────┴────────────────────────────────────┴─────────────┘
```

- **主对话**：Human 的一句话进入 Main stream，Project owner 拆 Task；顶部「团队动态」直接显示正在推进的 Task 和运行中的成员，点击 Task 可打开 Thread。
- **PMO 全自动**：Project header 的「PMO 自动」默认开启；每 60s 按最高价值建议自动处理 Human 决策，无 active Task 时自动唤醒 owner 续派下一批 Task；关闭后决策回到收件箱。PMO 只能由插件算法执行，不接受外部人工/脚本指挥。
- **看板**：四列；进行中的卡片显示 accountable owner 与执行者；数量只统计 active Task。
- **态势**：四象限——需要你、团队在做、等待受阻、最近完成。点击条目打开对应 Task 的 Thread。
- **收件箱**：跨 Project 聚合；顶部「待你处理 · N」一键进入；只放真正需要 Human 的决策/失败，Agent 的进度汇报留在 Thread/动态，不制造“打开 Task 后无事可做”。
- **直接对话**：在项目侧栏或团队管理页点击成员行，即可打开该成员的 DSH 原生会话。已有会话时直接打开，首次对话时先激活该成员。打开失败时显示成员资料，其中也有「直接对话」按钮。
- **成员任务**：成员资料里点「他的任务」，查看他 owner/assignee 的 Task。
- **成员资料**：点「⋯」打开，按「资料 / 模型 / 技能 / 协作」分页签：改名、职责、个性、备忘；运行配方、提供商 / 模型 / 推理等级；技能与「进化」；交接人与私信。右上角是他的任务、直接对话、复制成员、存为人才、重置会话、重新蒸馏、离开团队。
- **人员池**：按人汇总进行中项目里的成员卡片（负载、所在项目、跳转）；「批量配置模型」只改所选成员在未归档项目中的配置。归档不删除任务记录或成员的 DSH 会话。
- **团队管理**：从侧栏进入，切换未归档的项目，添加成员、打开成员资料或会话，也可查看、创建和删除自建团队预设。预设用于新建项目，不会改动现有团队。

---

## 能力地图

| 能力 | 说明 |
|---|---|
| Project | 具名 owner；独立工作目录；并发 runtime；每 Project 独立账本、Waker、SSE |
| Task | 唯一 accountable owner；pending / in_progress / pending_acceptance / done / cancelled |
| Thread | append-only；回复带 `baseSeq`，旧基线会被拒并说明变化 |
| 验收 | maker 不能验收；QA 硬门禁；`qaChecklist` 逐项通过 |
| 收件箱 | Human/Agent 各自拉取；跨 Project 聚合；顶部待办入口；`askHuman` 结构化问题与选项直接展开并提交 |
| 关注 | 关注 Task；完成后收到 `followed_task_update` |
| 默认成员 | 新 Project 按团队（`teams/<团队>/`，从人才市场 `talents/` 挑人，设置项 `teamPreset`）初始化成员，默认墨渊 / 青岚 / 白砚 / 玄策 / 知微 / 观澜；可改名、改职责、改个性、改模型 |
| 成员 | 持久 session；点击名字直接对话；「⋯」资料里有任务视图与直接对话 |
| 模型 | Provider / Model 下拉读取 DSH `llm` 目录；可跟随系统默认 |
| 进化 | `team.evolve` 只改自己的 personality；验收后 reflection wake |
| 人才库 | leave/rejoin；遗留 Task 可被接管（taken-over） |
| 运行配方 | `standard` / `ptc` / `minimal` / `cordis` |
| 技能 | DSH `skill` 工具真实加载；SkillOpt 7 工具内置 |
| 重启恢复 | `team/startup` 恢复未完成 Task，到期跟进与待发通知从项目账本恢复 |
| 安全 | 每次成员工具调用前守卫 `danger-full-access` |

---

## 架构

```mermaid
flowchart TB
  H[Human] --> UI[文渊阁 Workbench]
  UI --> HOST[Host /ai-team/api]
  HOST --> R1[ProjectRuntime prj_main]
  HOST --> R2[ProjectRuntime prj_ui]
  R1 --> L1[(append-only ledger)]
  R2 --> L2[(append-only ledger)]
  R1 --> S1[TeamService]
  R2 --> S2[TeamService]
  S1 --> M1[Member sessions]
  S2 --> M2[Member sessions]
  L1 -. Waker / SSE .-> M1
  L2 -. Waker / SSE .-> M2
```

- **Host**：路由、命令、SSE、Waker、成员 runtime、权限守卫。
- **ProjectRuntime**：一个 Project 一个 ledger + TeamService；启动时全部打开。
- **Ledger**：JSONL + SHA-256 hash chain + checkpoint + 纯函数 fold。
- **MemberRuntime**：真实 DSH Agent session，直接 `agents.create` / `followup`，没有模拟执行。
- **Waker** 从团队事件和已到期的跟进生成投递计划。同一成员的消息和定时跟进共用持久队列。

### 常驻任务

在项目标题下点击 **常驻任务**。例如，每周一 10:00 让验收员跟进测试报告，可以选择该成员，填写首次跟进的本地时间，间隔填 `10080` 分钟。留空间隔就是单次跟进。周期使用固定分钟数，跨夏令时仍按实际经过的时间计算。

| 工作台 | 谁来使用 | 插件如何处理 |
| --- | --- | --- |
| 定时跟进 | 用户可给成员设单次或周期跟进。成员通过 `team followup` 给自己设单次跟进 | 启动时和约每分钟检查到期项。停机错过的多个周期合并成一次，下一次沿原时间表计算。「已唤醒」表示宿主已接收，实际任务结果仍由 Task 与验收记录确认。 |
| 长期记忆 | 用户维护指令和偏好，成员通过 `remember` 保存项目进展和资料指针 | 每次插件激活或唤醒成员都会带上用户常驻指令，以及最近 12 条普通记忆的名称。成员通过 `recall` 查正文。编辑按版本校验；移除后，成员下次读取时就看不到这条记忆，历史事件仍保留在账本。 |
| 通知发件箱 | 用户和负责人可排入需要告知团队的结果。负责人使用 `notify`，需要用户决策时继续使用 `askHuman` | 项目每轮最多向主对话投递 3 条。用相同记录名称重试能取得原回执，尚未投递时可取消。负责人离任后，其待发通知会在投递前撤销。 |

每个项目分别保存计划、记忆和通知。关闭 **PMO 自动** 后，用户已排定的工作仍按时触发。**停止项目** 会暂停投递，恢复运行时立即检查待送答复、已到期的跟进和发件箱。DSH 退出期间，到期工作留到下次启动处理。

普通项目里，成员通过 `askHuman` 提问后，用户或 PMO 的结构化答复会回到原提问成员。已有任务讨论负责通知的成员沿用讨论入口，无关联任务的提问会收到答案原文。同一成员重试同一组待答问题时沿用原收件项。提问人、问题、选项或建议变化时，即使标题相同也会分别收答。

#### 减少重复唤醒和上下文开销

- **查任务。** 成员收到带 `taskId` 的唤醒后，可以用 `team` 的 `tasks` 动作直接读取该卡的验收条件、依赖和证据。超过 20 张卡的项目默认按页返回活动卡摘要；查历史用 `scope: "all"` 和 `query`，继续翻页用 `nextOffset`。工作台看板仍显示完整数据。
- **催办。** 同一卡、同一成员、同一任务版本的停滞巡检和升级，只有成功投递才计入退避。首次提醒及第一次重试沿用原间隔，此后间隔逐次加倍，最长 4 小时。任务状态推进后重新计时；同一成员刚收到升级时会略过一分钟内的普通巡检。成员间交接、独立验收和用户消息继续按事件投递。
- **写成员资料。** 保存笔记、技能或工作方式时，模型收到成员标识和版本回执；用 `member` 或 `recall` 可读回资料。排队中的讨论提醒在投递前会检查卡片是否仍然开放。
- **补读讨论。** `team thread` 默认显示最近 20 条。需要前文时按返回的 `nextPage` 继续，或用 `query` 在这张卡的发言中查关键词。用首次读取的 `headSeq` 作为 `baseSeq` 可以在同一时点检索和回复，期间的新发言会按已有并发回复规则返回。

#### 对比优化前后的交付

代码任务用 `team submit` 交单时，可随证据填写 `verification`。例如 `{"base":"完整的起点提交号","files":["src/index.js"],"gates":[{"name":"BUILD","result":"PASS"}],"exitCode":0}`。文件和门禁可以分别核对。文件名相对于项目仓库根目录，插件检查已提交、暂存、工作树及未忽略的新文件，相对基准有变动的文件会在交单时留存指纹，验收时再查一次。

在项目根目录用 DSH 的 `pwsh` 或 `bash` 跑门禁，让同一次运行逐行输出如 `BUILD=PASS`、`TEST=FAIL` 的结果，并把最终退出码传回外层进程。插件从执行人的本轮会话读取工具输出与进程结束记录。验收面板会列出不一致的声明，验收人可据此退回。已知残红可以照实交单，由独立验收人按卡面判断。纯文本历史交单沿用原验收流程。

在项目总览的「交付成本与验收质量」切换近 7 天、前 7 天或全部历史，可展开查看每张通过任务的明细。未缓存输入和输出 token 按验收通过时归集，只统计可明确关联到单卡的已结束回合，均值仅使用有用量记录的任务。缺失会话、多卡协作与无归属步骤会影响覆盖率。比较前后两期时，请同时查看通过任务数、用量覆盖和未归属步骤。

「本期项目用量」按步骤发生时间合计已结束回合中的未缓存输入和输出，包含尚未通过验收的任务。未归属部分按回合中未识别到任务编号、涉及多张任务、或编号未匹配本项目分别列出。百分比分别以本期已记录输入、输出为分母。缺少用量的步骤单独计数。

首次验收等待从一张卡第一次提交算到第一次通过或退回，按首次提交所在期间取中位数。返工率按该期间提交的轮次计算，截至期末已退回的轮数除以全部提交轮数，待评轮数单列。一次提交跨过期末才收到结论时，该期仍按待评统计。

展开「任务提醒与后续操作」可以查看讨论回复、验收请求、退回和派工到来时，成员刚才操作了哪张卡、哪张卡解除依赖，以及成员何时首次对目标卡调用工具。每个期间列出最近 20 条送达记录。多条提醒可能对应同一次调用，旧回执和缺失会话会显示观测缺口。

验收人退回任务时，执行人会在唤醒消息里收到本轮意见。长意见显示前 320 个字符，可用 `team` 的 `tasks` 动作按 `taskId` 读取 `lastReview.note` 全文。重新提交、换执行人或进入下一轮返工后，补投前会重新核对这条提醒。

交单摘要中可写 `摄时 HEAD=提交号`，插件会与交单工作区当时的 Git HEAD 比对。要核对报告正文，在证据中单列 `REPORT=相对路径`，或传入 `verification.reports`。建卡时也可在 QA 清单中单列 `REPORT=相对路径`，让每轮交单都须提供该文件。支持 Git 忽略的报告，最多 8 份，每份不超过 4 MiB，使用 UTF-8。

正文中明确写下的门禁结果（如 `CLOCK=PASS`）及退出码会与同一次 DSH 运行核对。引用旧结果时可放在「历史结果」标题下，再以同级标题「本轮实测」记录新结果。核对失败会指出来源、行号和实测值。退回后只补报告仍会保留上一轮的文件和门禁核对，执行人须重新运行门禁。验收时还会复核报告指纹。

交单证据也支持简写。把 `BASE=完整提交号`、`CHANGED=文件名` 分行写入，或把 `BUILD=PASS` 和 `EXIT=0` 分行写入，插件会自动核对。核对退出码时须有至少一个命名门禁，用来定位同一次运行。建卡时，如果某项必须达到指定结果，可在 QA 清单中单列 `GATE BUILD=PASS` 或 `GATE EXIT=0`。即使已勾选，实际结果不符也无法通过。

#### 为什么把到期、唤醒和通知分开保存

Anthropic 将一次运行描述为接收事件、载入记忆、在权限范围内工作、保存结果的循环。文渊阁沿用项目账本与成员队列，把接力点放在可重放的状态变化上。[Building always-on agents](https://claude.com/resources/articles/building-always-on-agents)

1. **到期时保存两件事。** 同一条账本记录写入本次跟进的标识和下次到期时间。即使进程在排入成员队列前退出，重启也能找到同一项待投递工作。已取消的跟进在投递前再次检查。
2. **区分宿主接收与成员完成。** 每个到期标识对应一条唤醒回执。宿主已接收而插件还未写回执时崩溃，恢复后可能再次唤醒。成员拿到同一标识，可以先查已有结果再继续。
3. **控制上下文和权限。** 用户最多保存 8 条常驻指令，每条 500 字。资料、工作进展按需读取；成员可以更新自己写的进展，用户负责修改常驻指令。跟进复用当前项目和成员的权限。
4. **让发件箱回执和消息同时生效。** 带通知标识的主对话事件同时生成消息和送达回执。写入失败就保留待发项，重放该事件只呈现一次。成员可用 `recall` 查询已告知事项；没有新结果时无需发通知。

### API 速览

```text
GET  /ai-team/api/health
GET  /ai-team/api/bootstrap?project=<id>
GET  /ai-team/api/projects/<id>/board
GET  /ai-team/api/projects/<id>/quadrants
GET  /ai-team/api/projects/<id>/events      # SSE
POST /ai-team/api/projects/<id>/commands
```

命令覆盖 `task.create/claim/submit/accept/request_changes/cancel/reopen/delete/reassign`、`member.add/activate/config.update/profile.update/message/leave/rejoin/takeover`、`project.create/activate`、`inbox.ack` 等。

---

## 技能与 SkillOpt

一个智能体 = 岗位 + 职责 + 性格 + 装上的若干技能（`skills` 数组）。内置人才里每个干活角色（执行 / 验收）都带一份看家技能；负责人只靠岗位规程 + 性格。

- 成员资料可追加 notes / skills，activation / wake prompt 会注入有界技能目录；
- 完整技能正文由成员自己的 `skill` 工具加载；
- **技能从四个根按优先级读，低序号覆盖高序号**，所以"安装一份技能"= 把 `SKILL.md` 落到可写根，再在成员 `skills` 里写上它的名字：
  - `<cwd>/.dsh/skills`（项目，100，最高）
  - `<cwd>/.agents/skills`（项目，200）
  - `<DSH_HOME>/skills`（用户，400）
  - 插件内置（600，**只读**）
- **自定义智能体**：在 `~/.dsh/ai-team/catalog/user/talents/<人才>/` 写一份 `talent.yml`（职责 + 性格 + `skills: [...]`），技能来源可以是自己写的、从别处装的、或从现成人才拆出来的；同名覆盖内置，即可加进团队。
- **自我进化两条链**：性格靠成员 `evolve` / `distill` 自长自压（写账本，开箱即用）；技能靠内置 SkillOpt 过门禁优化 `SKILL.md`。注意内置技能在包内**只读**，要就地进化需先把它复制（fork）到可写根再改。
- **Microsoft SkillOpt 已内置**：7 个 `skillopt_*` 工具、Python engine bootstrap、`skillopt-sleep` 技能随插件分发，不需要单独安装 `dsh-skillopt`。

---

## 验证

- `node --test`：**269 通过 / 1 跳过**（跳过项是目录 junction 用例，本机沙箱不允许创建）
- 真实账本副本干跑（`.ptc/rounds/dryrun-real-ledger.mjs`，可重复运行、不写生产数据）：
  用**已安装的 npm 产物**启动真实项目账本，核对 `health` / `bootstrap` / `/people` /
  `project.repair`（`acceptedRange` + `seqGaps`）/ 新建项目空目录被 400 拒绝
- 重启后验证清单：`.ptc/rounds` 与 `docs/重启后验证清单-*.md`（6 步，含命令与预期）
- npm 产物一致性：远端 tarball 与本地安装副本逐文件 SHA256 比对
- 真实 E2E 覆盖：
  - 两 Agent claim → Thread → 独立验收；
  - 一句话 → Lead 开卡 → QA 自动验收 → owner 自进化；
  - 强停重启 → `startup_resume` → 继续 Task（一个成员一个会话：续接走 `subagents.sendMessage` 冷恢复；会话确实无法续接时不新建子智能体，成员转 failed 并给 Human 决策项，见 `member.session.unresumable.fail`）；
  - 真实浏览器私信成员；
  - 四运行配方分别执行 `run_code` / `pwsh`；
  - 并发 Project + 跨 Project 收件箱；
  - DeepSeek + Zhipu 双订阅 SSE 分桶；
  - V-10 turn 中途权限降级后工具前修复；
  - billing 402 / ECONNRESET 三次重试与恢复；
  - 从 npm 安装后在隔离环境使用内置 `web` profile 启动，`/ai-team/api/health` 返回 200；
  - 归档 host 自动解归档（`host.repair.ok`，带解归档数量）；
  - 诊断日志分级：发布默认 `errors` 只保留失败与关键成功行（`host.repair.ok` / `member.session.reused` / `workspace.detach`），且诊断目录跟随 `DSH_HOME`。

证据目录（本机 `.ptc/rounds/`，不随 npm 发布）：

```text
round-02  两 Agent 独立验收
round-06  验收后 self-evolve
round-09  重启 startup_resume
round-10  资料抽屉私信
round-11  多 Project 新建/切换
round-12  成员工具链 + skill 加载
round-13  四种运行配方
round-14  安装/卸载 smoke
round-15  并发/收件箱/V-10/billing
round-16  四技能安装
round-17  SkillOpt 内置 + 冷恢复
round-18  跨 Project 打开 Task + SSE 分桶
round-19  DeepSeek + Zhipu 双 provider
```

---

## 文档（仅本地）

需求、架构、UI 研究、验收报告保存在本机 `docs/`，**不随 GitHub 仓库或 npm 包发布**。  
仓库只保留 README、CHANGELOG 与运行所需的源码 / 技能。

---

## 当前边界

- 单机、单 Human；不支持多 Human 共享 Team；
- billing/网络注入是测试 adapter，不是物理断网；
- SSE 分桶用两个真实 provider 的独立订阅端验证，不是两个浏览器窗口；
- distilly / darwin 不内置，有则用、无则不用；`huashu-nuwa` 已被 Team 技能目录排除。
- 插件的沙箱与审批配置作用于安装它的 profile，详见[快速开始](#快速开始)。

## 参与贡献

欢迎 ⭐ [Star](https://github.com/suifei/dsh-ai-team)，这是对我们最直接的鼓励。

- **用着有问题、有想法**：到 [Issues](https://github.com/suifei/dsh-ai-team/issues) 说一声，附上截图或诊断日志最好。
- **想动手改**：Fork 后开分支提 [PR](https://github.com/suifei/dsh-ai-team/pulls)，改行为的代码请配测试，`node --test` 全绿再提交。
- **贡献人才和团队**：新的人才（`talents/<人才>/talent.yml`）和团队（`teams/<团队>/team.yml`）都欢迎，合并后会随在线人才库发给所有用户。
- **头像库**：[hash-avatar](https://github.com/suifei/hash-avatar) 同样欢迎 Star 和贡献新的种族、画风。

### 共创约定

提议可以从你在哪一步卡住、希望得到什么结果开始。已有版本、复现步骤、脱敏日志或样本，也欢迎一起附上。维护者会在原 Issue 给出归类、依据、下一步和进入实现的验收条件。任何人都可以补充证据或提出不同判断。

证据和验收条件齐备、可以采纳的议题，维护者可以直接开工，并在原 Issue 链接实现与验证。社区贡献者随时可以加入实现或复测。

| 议题类型 | 下一步 |
|---|---|
| 缺陷 | 核对复现和预期行为。修复时用回归测试覆盖原场景。 |
| 改进 | 说明现有流程的卡点和希望改善的结果，用真实用例验收。 |
| 方向提案 | 在社区讨论收益和代价，约定一轮最小试跑。涉及授权或任务状态变化时，一并说明谁授权、如何停用、未完成任务如何交接。 |
| 使用或环境问题 | 给出可执行的排查步骤，依据结果更新归类。 |

一条反馈可以拆成多个可验证的议题并互相链接。需要跨版本推进的能力，在[公开路线图](https://github.com/suifei/dsh-ai-team/issues/118)记录期望结果、阶段、验收证据和关联 Issue。暂缓时写清原因与重新讨论的条件。

---

## License

MIT。  
Bundled SkillOpt integration derives from [Microsoft SkillOpt](https://github.com/microsoft/SkillOpt) `plugins/dsh` (MIT); its license lives at `lib/vendor/skillopt/LICENSE`.
