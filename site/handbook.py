"""按主题编排当前版本的公开说明。仅在静态站点构建时使用。"""

import json
import re
from html import escape
from pathlib import Path
from urllib.parse import unquote, urlsplit

from markdown_it import MarkdownIt


REPO = "https://github.com/suifei/dsh-ai-team"
MD = MarkdownIt("commonmark", {"html": False}).enable("table")


def _sections(path, level=None):
    """用 Markdown 的标题边界取原文，避免把代码示例中的 # 误当成章节。"""
    source = path.read_text(encoding="utf-8-sig")
    lines = source.splitlines()
    tokens = MD.parse(source)
    headings = [(t.map, tokens[i + 1].content) for i, t in enumerate(tokens)
                if t.type == "heading_open" and (level is None or t.tag == level)]
    for i, ((_, start), title) in enumerate(headings):
        end = headings[i + 1][0][0] if i + 1 < len(headings) else len(lines)
        yield title, "\n".join(lines[start:end]).strip()


def _part(text, start, before=None):
    """按段落首句选择连续正文。文档结构变化时指出需要人工复查的位置。"""
    paragraphs = text.split("\n\n")

    def locate(prefix):
        for index, p in enumerate(paragraphs):
            if p.startswith(prefix):
                return index
        raise ValueError(f"手册未找到段落 {prefix!r}")

    first = locate(start)
    end = locate(before) if before else first + 1
    if first >= end:
        raise ValueError(f"手册段落顺序已变化 {start!r} → {before!r}")
    return "\n\n".join(paragraphs[first:end])

def _section_with_children(path, title):
    """取一个二级标题直到下一个二级标题的全文（包含它的三级子标题）。"""
    lines = path.read_text(encoding="utf-8-sig").splitlines()
    marker = "## " + title
    start = next(i for i, line in enumerate(lines) if line.strip() == marker)
    end = next((i for i in range(start + 1, len(lines)) if lines[i].startswith("## ")), len(lines))
    return "\n".join(lines[start + 1:end]).strip()


def _render(text, root, version):
    # 站点不复制仓库目录，也不加载 Markdown 里的外部图片。仅允许站内页和本仓库。
    tokens = MD.parse(text)
    for token in tokens:
        for node in token.children or []:
            if node.type == "image":
                raise ValueError("手册截图应链接到已脱敏的图库")
            if node.type != "link_open":
                continue
            href = node.attrGet("href")
            if href.startswith("./"):
                link = urlsplit(href)
                relative = unquote(link.path[2:])
                path = (root / relative).resolve()
                if (link.query or not path.is_relative_to(root) or not path.is_file()
                        or not re.fullmatch(r"README\.md|GUIDE\.md|CHANGELOG\.md|client\.js|lib/[\w/-]+\.js", relative)):
                    raise ValueError(f"手册源文件链接无效 {href}")
                node.attrSet("href", f"{REPO}/blob/v{version}/{href[2:]}")
            elif not (re.fullmatch(r"[a-z][a-z-]*\.html(?:#\d+)?", href)
                      or href.startswith(REPO + "/")):
                raise ValueError(f"请复查手册外链 {href}")
    html = MD.renderer.render(tokens, MD.options, {})
    return (html.replace("<table>", '<div class="table-scroll" tabindex="0"><table>')
            .replace("</table>", "</table></div>"))


def _illustrated(text, root, version, slug):
    """与 GUIDE 共用步骤和图号。只接受本章已入库截图与单行顺序流程。"""
    screens = json.loads((root / 'site/screens.json').read_bytes())
    gallery = {name: i for i, (_, _, name, _, doc) in enumerate(screens, 1) if doc == slug}
    parts = []
    for block in text.split('\n\n'):
        block = block.strip()
        image = re.fullmatch(r'!\[([^\]]+)\]\(\./site/screens/([a-z-]+)\.png\)', block)
        if image:
            alt, name = image.groups()
            parts.append(f'<a class="guide-shot" href="gallery.html#{gallery[name]}">'
                         f'<img loading="lazy" src="screens/{name}.png" alt="{escape(alt)}"></a>')
        elif block.startswith('```mermaid'):
            steps = []
            for node in block.removeprefix('```mermaid\nflowchart LR\n').removesuffix('\n```').strip().split(' --> '):
                hit = re.fullmatch(r'[A-Z]\["([^"]+) · ([^"]+)"\]', node)
                if not hit:
                    raise ValueError(f"教学流程节点格式错误 {node}")
                steps.append(f'<li><small>{escape(hit[1])}</small>{escape(hit[2])}</li>')
            parts.append('<ol class="guide-flow">' + ''.join(steps) + '</ol>')
        else:
            parts.append(_render(re.sub(r'^### ', '## ', block), root, version))
    return '\n'.join(parts)


def benchmark_times(root):
    """首页用 README 实测表的原始秒数，口径或列顺序变化时要求复核。"""
    text = dict(_sections(root / "README.md"))["天网并发实测"]
    cells = [line.strip("| ").split("|") for line in text.splitlines() if line.startswith("|")]
    if not cells or [s.strip() for s in cells[0][1:]] != ["10 台参与端", "100 台参与端"]:
        raise ValueError("请复核天网并发实测表的列顺序")
    row = next(c for c in cells if c[0].strip() == "总耗时")
    for size, cell in zip((10, 100), row[1:], strict=True):
        pair = re.fullmatch(r"(\d+\.\d+)\s*→\s*(\d+\.\d+)\s*秒", cell.strip())
        if not pair:
            raise ValueError(f"请复核天网并发实测耗时 {cell}")
        yield size, float(pair[1]), float(pair[2])


def articles(root: Path, version: str) -> list[tuple[str, str, str]]:
    """返回按阅读顺序排列的 (slug, 页面标题, HTML 正文)。页面模板负责 h1。"""
    root = root.resolve()
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("请使用正式版号")
    readme = dict(_sections(root / "README.md"))
    guide = dict(_sections(root / "GUIDE.md"))
    pages = []

    def add(slug, title, *parts):
        intro = ""
        if slug == "workspace":
            intro = _illustrated(parts[0], root, version, slug)
            parts = parts[1:]
        pages.append((slug, title, intro + _render("\n\n".join(parts), root, version)))

    install = readme["快速开始"]
    task = guide["从一句话到一张任务卡"]
    main_chat = guide["按窗口宽度阅读主对话"]
    parallel = guide["怎么看哪些 Agent 正在同时执行？"]
    suggestions = guide["DSH 会话里的下一步建议"]
    delivery = guide["对比优化前后的交付"]
    setup = guide["从 DSH 会话建队"]

    add("start", "快速开始",
        "> **安装前请确认权限**\n>\n> " + _part(install, "在可信工作区使用"),
        "## 安装文渊阁",
        _part(install, "文渊阁要求 DSH `0.2.1-rc.2`", "点侧栏"),
        "## 检查文渊阁更新", guide["检查文渊阁更新"],
        "[查看版本入口](gallery.html#69) · [阅读更新说明](gallery.html#70) · [核对安装范围](gallery.html#71)",
        "## 用一句话创建项目",
        _part(task, "第一次打开文渊阁"),
        "第一次试用，点左侧 **新建项目**，用一句话说明目标和核对方法。创建后从蓝色工具栏搜索工作记录。",
        "```text\n整理订单导出说明，分别用一笔中文订单和一笔英文订单验证，附上导出样例和检查结果。\n```",
        "[查看新建项目](gallery.html#6) · [给已有项目派任务](dispatch.html) · [邀请另一台电脑](collaboration.html) · [安装排查](trouble.html)")

    add("dispatch", "交办与分派",
        _part(task, "选择工作目录时"),
        _part(task, "在项目的主对话"),
        _part(task, "**目标清单执行中"),
        "[查看执行中追加任务](gallery.html#59)",
        main_chat,
        "## 发出后怎么跟进",
        _part(guide["团队怎样按目标推进"], "**什么时候需要你决定"),
        "在主对话顶部的蓝色工具栏输入发言人或关键词，按 **Enter** 找到下一条，按 **Shift + Enter** 查找上一条。",
        _part(task, "**跟进时"),
        "## 从 DSH 会话批量建卡",
        guide["从 DSH 会话建卡和分派"],
        "[查看主对话](gallery.html#5) · [查看看板](gallery.html#8) · [与成员直接对话](teams.html) · [编排并行任务](workflow.html) · [查看 Star 与 QQ 入口](gallery.html#35) · [查看 QQ 群弹层](gallery.html#36)")

    add("workflow", "工作流画布与并发",
        "打开普通项目的 **任务中心**，在蓝色工具栏点 **依赖图**。拖动画布平移，滚动滚轮或用双指捏合缩放。点「适应画布」查看全局，点「定位当前任务」回到正在推进的步骤。沿橙色箭头找出还在等待的前置任务，点卡号查看详情。",
        "[打开工作流画布](gallery.html#13) · [查看大图](gallery.html#14) · [缩小看全局](gallery.html#15)",
        "## 安排并行步骤",
        _part(guide["哪些步骤能一起做？"], "用 **＋ 派任务**").split("下图")[0],
        _part(guide["哪些步骤能一起做？"], "新建的独立任务").split("\n\n![")[0],
        _part(guide["哪些步骤能一起做？"], "本地 Git 仓库").split("\n\n")[0],
        _part(guide["哪些步骤能一起做？"], "成员共用"),
        "## 清单进行到一半还能调整吗？",
        _part(task, "**目标清单执行中"),
        "[查看调整并行的入口](gallery.html#59) · [选择内存保护策略](gallery.html#58)",
        "## 为什么有的任务要等",
        "七张独立任务卡共用六个名额时，第一位成员释放名额，队首就能补上。如果第七张卡要汇总前六份结果，就需要等六项都通过验收。即使有空闲成员，依赖关系也依然生效。",
        "## 调整并发上限",
        _part(parallel, "**能超过六人吗"),
        _part(parallel, "在并发面板").split("下图")[0],
        _part(parallel, "**为什么成员"),
        "[查看独立任务](gallery.html#16) · [验收怎么分工](reviews.html)")

    add("reviews", "并行验收与复验",
        guide["验收怎么分工"],
        "[一位 QA 时的队列](gallery.html#1) · [增加第二位 QA](gallery.html#2) · [多成员并行验收](gallery.html#4) · [评审员自动接手复验](gallery.html#52)",
        "## 核对证据，退回或通过",
        _part(task, "**退回和复验"),
        _part(delivery, "验收人退回任务"),
        "## 查看两次交付的区别",
        "打开任务详情中的提交和验收记录，核对退回意见与补交的证据。点「协作回放」可以逐步查看发生过的操作。任务讨论和回放的正文支持 Markdown，可直接阅读列表和代码块。要比较两项任务，在任务中心的蓝色工具栏切到依赖图，依次点两张卡的「对照」。",
        "[查看任务对照](gallery.html#17) · [查看收件箱](gallery.html#12)",
        "## Git 自动验收",
        _part(guide["哪些步骤能一起做？"], "在本机普通项目中打开"),
        _part(guide["哪些步骤能一起做？"], "这是主理人的求助标记"),
        "[查看项目操作中的开关](gallery.html#55)",
        "## 核对代码和测试结果",
        _part(delivery, "代码任务用", "在「总览"),
        _part(delivery, "交单证据也支持"))

    add("workspace", "工作区与任务详情",
        _part(guide["工作台数据与钻取清单"], "工作台围绕", "从一次交办"),
        "[侧栏展开](gallery.html#27) · [手动收起](gallery.html#28)（DSH Web 模拟 macOS 布局）",
        "## 按窗口宽度阅读主对话", main_chat,
        "[侧栏展开时的主对话](gallery.html#29) · [窄窗主对话](gallery.html#30)",
        "## 在旁聊中提问", guide["在旁聊中提问"],
        "[在 DSH 主会话中追问](gallery.html#67) · [引用右侧子会话](gallery.html#68)",
        "[快速查找](gallery.html#7) · [任务清单](gallery.html#9) · [总览](gallery.html#10) · [查看关联流程图](./GUIDE.md#工作台数据与钻取清单)",
        "## 从交办到任务", guide["从交办到任务"],
        "## 从任务查明细", guide["从任务查明细"],
        "## 从汇总查来源", guide["从汇总查来源"],
        "## 记录如何关联", guide["关联依据和边界"])

    collaboration = "天网 · 异地协作"
    pages.append(("collaboration", collaboration,
                  _render("[远程工作区](gallery.html#53) · [编辑文件](gallery.html#63) · [提交 PR](gallery.html#66) · [Cloudflare 公网协作](gallery.html#39) · [切换旧中枢](gallery.html#65)", root, version)
                  + _illustrated(_section_with_children(root / "GUIDE.md", collaboration), root, version, "collaboration")
                  + '<section id="skynet-benchmark"><h2>天网并发实测</h2>'
                  + _render(readme["天网并发实测"], root, version) + '</section>'))

    add("next-step", "下一步建议",
        _part(suggestions, "打开已有会话", "需要模型分析"),
        "## 选择建议模式",
        _part(suggestions, "需要模型分析", "到工作台"),
        "## 从一句草稿到工程建议",
        _part(suggestions, "例如，排期表"),
        _part(suggestions, "点输入框上方"),
        _part(suggestions, "工具栏的").split("以上两图")[0],
        "[查看建议的额外用量](cost.html) · [调整团队提示词](teams.html)")

    add("cost", "用量、耗时与质量",
        _part(delivery, "在「总览", "首次验收等待"),
        "## 验收等待和返工率",
        _part(delivery, "首次验收等待", "验收人退回任务"),
        "## 插件额外模型用量",
        _part(suggestions, "到工作台", "例如，排期表"),
        "## 精简交接", guide["精简交接"],
        "## 减少重复唤醒和上下文开销", guide["减少重复唤醒和上下文开销"],
        "[查看历史版本的单任务实测与统计边界](./README.md#single-task-benchmark)")

    add("teams", "建队与团队管理",
        "## 与成员直接对话", guide["与成员直接对话"],
        "在 **当前协作 → 管理成员** 查看所选项目的成员，搜索姓名或职责，点头像继续聊。成员对话顶部可以切到 **成员任务**，再点 **对话** 返回。",
        "侧栏的 **团队管理** 是全局入口。**跨项目人员** 汇总所有未归档项目，**新项目预设** 供建队时选用。要单独提问，可以使用[旁聊](workspace.html)。",
        "[查看成员对话](gallery.html#25) · [查看新版成员资料](gallery.html#26) · [查看团队管理](gallery.html#11)",
        "## 从 DSH 会话建队",
        _part(setup, "在已有工作目录", "运行中的项目"),
        _part(setup, "需要一次确认"),
        "## 调整成员与岗位", guide["从 DSH 会话调整编制"],
        "## 调整团队提示词", _part(guide["调整团队提示词"], "打开 **团队管理", "!["),
        "## 用一个样本试跑团队", guide["按蓝图试跑"])

    add("routine", "常驻任务与长期记忆",
        guide["常驻任务"],
        "## 停机后如何继续", _part(setup, "运行中的项目"),
        "[查看收件箱](gallery.html#12) · [查看完整使用手册](./GUIDE.md#常驻任务)")

    add("skills", "技能与 SkillOpt",
        guide["技能与 SkillOpt"],
        "## 按岗位配置技能",
        "在当前项目的「管理成员」中打开成员资料 → 技能，核对职责和已装技能。每份技能都可单独「进化」或「移除 ×」。确认移除只解除该成员的技能引用，不删除已安装的 DSH 技能文件，也不影响其他成员，之后仍可重新添加。先用一张有明确验收条件的任务卡验证效果，保留可复跑的交付样本。",
        "[查看成员技能](gallery.html#33) · [查看移除确认](gallery.html#34) · [查看团队管理](gallery.html#11) · [查看验收方法](reviews.html)")

    add("trouble", "安装与运行排查",
        "## 升级 DSH 后提示插件不兼容", guide["升级 DSH 后提示插件不兼容"],
        "## 打开文渊阁时出现 503", guide["打开文渊阁后提示 503"],
        "## 交办后没有新任务",
        "先看交办回执，再检查项目是否已经指定工作目录、项目运行开关是否打开。已送达表示消息进入了负责人会话。进入「并发」可以区分正在等待运行名额的成员和正在等待验收人的任务。",
        "## 模型报错时如何处理",
        _part(guide["与成员直接对话"], "成员遇到额度"),
        _part(guide["与成员直接对话"], "在 **成员资料** 中正常修改"),
        "[故障提示](gallery.html#56) · [直接切换模型](gallery.html#57)",
        "## 长时间运行时的内存保护", guide["长时间运行时的内存保护"],
        "[查看并发和内存保护设置](gallery.html#58)",
        f"[提交问题]({REPO}/issues/new/choose) · [查看最近更新](changes.html)")

    add("mobile", "DSH Go 手机端",
        _section_with_children(root / "GUIDE.md", "在 DSH Go 手机端经 DSH Remote 使用文渊阁"),
        "经 DSH Remote 使用 `/ai-team 概览`、`wenyuan-overview` 技能和原生只读工具卡；完整工作台仍在 DSH Web / Desktop。 [命令概览](gallery.html#31) · [只读工具卡](gallery.html#32)")

    changes = list(_sections(root / "CHANGELOG.md", "h2"))[:4]
    add("changes", "最近更新",
        *(f"## {tag}\n\n{body}" for tag, body in changes),
        "[查看完整更新记录](./CHANGELOG.md)")
    return pages
