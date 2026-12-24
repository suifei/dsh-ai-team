---
name: wenyuan-overview
description: "Use when the user asks to see, check, summarize, or show the current 文渊阁 / Wenyuan Pavilion project, team, member roster, board, progress, active tasks, or inbox. Read-only overview that works in DSH Go over DSH Remote without any native bridge."
---

# 文渊阁只读概览

用户想看文渊阁当前项目、团队、看板、进度、进行中的任务或收件箱时，调用
`wenyuan_overview` 工具一次，参数为 `{}`。

- 这个工具供人类主会话使用，只读；不要为“看看进展”调用成员工具 `team`，它会拒绝非成员会话。
- 成功后，工具结果会自动随对话记录传给 DSH Go；App 把它画成原生只读工具卡。不要复述原始 JSON、不要自己画卡片或伪称打开了完整工作台。
- 用用户当前使用的语言给一两句摘要：项目名、当前进行中/待领取/待验收数量、最值得注意的阻塞。没有项目或数据为空时如实说明。
- 若返回 `ok:false`（例如还在载入），直接说明暂时读不到并建议稍后重试，不要编造数据。
- 需要建队、开工、改任务或改成员时，本技能不执行写操作。引导用户打开完整文渊阁 Web 工作台，或在会话里使用 `/ai-team` 对应命令；涉及确认/取消的草稿仍由原命令处理。
