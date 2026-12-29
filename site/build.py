"""Build the Pages artifact from reviewed public assets. Never serve the checkout."""
import json
import re
import shutil
import sys
from html import escape
from html.parser import HTMLParser
from pathlib import Path

from handbook import REPO, articles, benchmark_times

SITE = Path(__file__).resolve().parent
ROOT = SITE.parent
URL = "https://suifei.github.io/dsh-ai-team/"
VERSION = json.loads((ROOT / "package.json").read_bytes())["version"]
SHOTS = json.loads((SITE / "screens.json").read_bytes())
PAGES = articles(ROOT, VERSION)
TITLES = {key: title for key, title, _ in PAGES}
NPM = "https://www.npmjs.com/package/@suifei/dsh-ai-team"
ARROW = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 12h16m-7-7 7 7-7 7"/></svg>'
STAR = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" aria-hidden="true"><path d="m12 2 3 6.4 7 1-5 5 1.2 7L12 18l-6.2 3.4 1.2-7-5-5 7-1Z"/></svg>'
LOGO = (ROOT / "icon.svg").read_text(encoding="utf8").replace('role="img" aria-label="文渊阁"', 'aria-hidden="true"')


def layout(slug, title, content, kind):
    links = [("index", "首页"), ("gallery", "界面导览"), ("start", "使用手册"), ("changes", "更新记录")]
    current = "start" if kind == "docs" and slug != "changes" else slug
    nav = "".join('<a href="{}.html"{}>{}</a>'.format(key, ' aria-current="page"' if key == current else '', text)
                  for key, text in links)
    brand = f'<a class="brand" href="index.html">{LOGO}文渊阁</a>'
    return f'''<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>{escape(title)} · 文渊阁</title>
<meta name="description" content="文渊阁是 DeepSeek Harness 的 AI 团队工作台，支持 DSH 桌面版、浏览器版和经 DSH Remote 连接的 DSH Go 手机端。用一句话交办任务，跟进分工、交付和独立验收。">
<meta name="theme-color" content="#08182b">
<link rel="canonical" href="{URL}{slug+'.html' if slug!='index' else ''}">
<meta property="og:title" content="文渊阁 · {escape(title)}">
<meta property="og:image" content="{URL}pavilion.webp">
<link rel="icon" href="icon.svg">
<link rel="stylesheet" href="style.css">
<script defer src="site.js"></script>
</head>
<body class="{kind}">
<a class="skip" href="#main">跳到正文</a>
<header class="mast"><div class="wrap">
{brand}
<nav id="top" aria-label="主导航">{nav}</nav>
<a class="star" href="{REPO}" title="前往 GitHub 仓库，点击 Star 支持文渊阁">{STAR} GitHub Star</a>
<button class="menu" type="button" aria-expanded="false" aria-controls="top" aria-label="导航菜单"><span></span><span></span></button>
</div></header>
<main id="main">{content}</main>
{'' if kind=='gallery' else f'<footer><div class="wrap">{brand}<span>v{VERSION} &nbsp; · &nbsp; MIT</span><a href="{REPO}">GitHub</a><a href="{NPM}">npm</a><a href="{REPO}/issues">反馈问题</a></div></footer>'}
</body></html>'''


def benchmark():
    times = list(benchmark_times(ROOT))
    longest = max(max(before, after) for _, before, after in times)
    charts = []
    for size, before, after in times:
        bars = "".join(f'<p>{label}<span aria-hidden="true" style="--duration:{seconds / longest:.3%}"></span>'
                       f'<b>{seconds:.3f} 秒</b></p>' for label, seconds in (("优化前", before), ("优化后", after)))
        charts.append(f'<div class="timings"><h3>{size} 台参与端<small>耗时减少 {1 - after / before:.1%}</small></h3>{bars}</div>')
    return f'''<section class="wrap benchmark">
<div class="caption"><h2>天网并发实测</h2><a class="more" href="collaboration.html#skynet-benchmark">方法与资源开销 {ARROW}</a></div>
<p>同一个项目共有 108 个文件。每台参与端各领一单，读两章、改一章，回读后提交 PR。</p>
<div class="comparison">{"".join(charts)}</div>
<p>同机模拟，计时从同步看板到全部 PR 待审，含重试。未计模型推理、编译和验收。Cloudflare 公网协作另用两个 DSH 实例验证。</p>
</section>'''


def home():
    tabs = [(10, "工作台"), (67, "主会话旁聊"), (68, "子会话旁聊"), (69, "检查更新"), (59, "追加任务"), (13, "工作流画布"), (53, "远程工作区"), (63, "编辑文件"), (39, "公网协作"), (55, "Git 验收"), (57, "切换模型"), (58, "内存保护")]
    demo = "".join(f'<button type="button" data-demo="{i}" aria-pressed="{str(i==10).lower()}">{label}</button>'
                   for i, label in tabs)
    intro = [
        ("dispatch", "说清目标", "从一句话开始，补上验收要求。截图和文件可以直接拖进输入框。"),
        ("workflow", "交给团队", "把能同时做的步骤分给不同成员。执行中可以追加要求，模型故障时直接为受影响的成员换模型。"),
        ("reviews", "核对结果", "打开 Git 自动验收，独立复验和合入检查都通过后，改动才进入团队集成分支。"),
    ]
    steps = "".join(f'<a href="{slug}.html"><small>0{i}</small><h3>{title}{ARROW}</h3><p>{body}</p></a>'
                    for i, (slug, title, body) in enumerate(intro, 1))
    return f'''
<section class="hero">
  <img class="painting" src="pavilion.webp" alt="" fetchpriority="high" width="1942" height="809">
  <div class="wrap"><div class="intro">
    <a class="version" href="changes.html"><span>v{VERSION}</span>DeepSeek Harness 插件 {ARROW}</a>
    <h1>一句话，调动<br><em>一支 AI 团队。</em></h1>
    <p>说清目标，团队分工、执行和验收。<br class="wide">在文渊阁、DSH 主会话或子会话里选中文字，随时旁聊追问，不打断团队。</p>
    <div class="ctas"><a class="gold" href="start.html">快速开始 {ARROW}</a><a class="outline" href="gallery.html#5">浏览界面</a></div>
  </div></div>
</section>
<section id="preview" class="wrap preview">
  <div class="caption"><h2>工作区一览</h2><a class="more" href="gallery.html#1">全部 {len(SHOTS)} 张截图 {ARROW}</a></div>
  <div role="group" aria-label="选择预览" class="tabs">{demo}</div>
  <a class="screen" href="gallery.html#10"><img src="screens/overview.png" width="1366" height="900" alt="项目总览"></a>
  <div class="demo-note"><p aria-live="polite">{SHOTS[9][3]}</p><span>脱敏演示数据</span></div>
</section>
<section class="wrap steps"><h2>工作台新功能</h2><div>
<a href="workspace.html"><small>01</small><h3>在 DSH 会话里旁聊{ARROW}</h3><p>点标题栏的旁聊气泡，或选中文字点「旁聊解释」。各会话单独保存追问，回答不会发回原会话。</p></a>
<a href="start.html"><small>02</small><h3>查看插件更新{ARROW}</h3><p>点文渊阁旁的版本号，查看 npm 最新正式版和更新说明。支持直接更新时，团队空闲后由所有者确认安装。</p></a>
<a href="changes.html"><small>03</small><h3>查看 v{VERSION} 更新{ARROW}</h3><p>点「等你决定」直接回答待处理的问题。任务讨论开头可以点名协助者，模型长时间运行也不会触发超时误报。</p></a>
</div></section>
<section class="wrap steps"><h2>从交办到验收</h2><div>{steps}</div></section>
{benchmark()}
<section class="wrap steps"><h2>选择协作方式</h2><div>
<a href="start.html"><small>01</small><h3>DSH 桌面版 · 浏览器版{ARROW}</h3><p>最低 DSH 版本为 0.2.1-rc.2。打开完整工作台，交办任务、查看流程画布、并行验收和回放协作。</p></a>
<a href="mobile.html"><small>02</small><h3>DSH Go · Remote-only{ARROW}</h3><p>通过 DSH Remote 连接主机后，在普通会话里用 /ai-team 概览；问团队进展，wenyuan_overview 返回原生只读卡片。</p></a>
<a href="collaboration.html"><small>03</small><h3>天网远程工作区{ARROW}</h3><p>同事在中枢的独立任务分支上修改文件、提交 PR。跨网时可开启 Cloudflare 临时隧道，换地址后沿用原授权。</p></a>
</div></section>
<section class="closing"><div class="wrap"><div><h2>把第一件事交给文渊阁</h2><p>开源 · MIT 许可 · 适用于 DSH 桌面版、浏览器版和 DSH Go 手机端</p></div>
<div class="ctas"><a class="gold" href="start.html">安装指南 {ARROW}</a><a class="outline" href="{REPO}">{STAR} 去 GitHub 点 Star</a></div></div></section>'''


def gallery():
    items, previous = [], ""
    for n, (group, title, image, caption, doc) in enumerate(SHOTS, 1):
        if group != previous:
            items.append(f'<h2>{group}</h2>')
            previous = group
        items.append(f'<a href="#{n}" data-shot="{n}"><small>{n:02d}</small>{escape(title)}</a>')
    return f'''
<nav class="side" aria-label="截图索引"><div class="index-title">界面导览 <small>{len(SHOTS)}</small></div>{"".join(items)}</nav>
<section class="viewer">
  <div class="tools">
    <h1 aria-live="polite">界面导览</h1><span id="count"></span>
    <button id="zoom" type="button" aria-pressed="false">原图</button>
    <button id="prev" type="button" title="上一张（←）" aria-label="上一张">{ARROW}</button>
    <button id="next" type="button" title="下一张（→）" aria-label="下一张">{ARROW}</button>
  </div>
  <figure tabindex="0" aria-label="点击图片查看原图，左右方向键换图"><img id="picture" alt="界面截图"></figure>
  <div class="description"><div><small id="source"></small><p id="note"></p></div><a class="more" id="manual" href="start.html">相关手册 {ARROW}</a></div>
</section>
<noscript><a href="{REPO}/tree/v{VERSION}/site/screens">在 GitHub 查看所有图片</a></noscript>'''


def handbook(key, title, html):
    index = list(TITLES).index(key)
    links = []
    for slug, label in TITLES.items():
        heading = {"start": "上手与交办", "workspace": "工作台", "teams": "团队与自动化", "trouble": "支持"}.get(slug)
        if heading:
            links.append(f"<h2>{heading}</h2>")
        active = ' aria-current="page"' if key == slug else ''
        links.append(f'<a href="{slug}.html"{active}>{escape(label)}</a>')
    toc = []
    def heading_link(match):
        name = re.sub(r'<[^>]+>', '', match[1])
        anchor = "part-" + str(len(toc)+1)
        toc.append(f'<a href="#{anchor}">{name}</a>')
        return f'<h2 id="{anchor}">{match[1]}</h2>'
    html = re.sub(r'<h2>(.*?)</h2>', heading_link, html)
    following, label, _ = PAGES[(index+1) % len(PAGES)]
    return f'''
<div class="wrap reader">
<button id="sections" aria-controls="contents" aria-expanded="false">章节目录 {ARROW}</button>
<nav id="contents" class="side" aria-label="使用手册">
  <div class="index-title">使用手册 <small>v{VERSION}</small></div>
  <input id="filter" type="search" aria-label="查找章节" placeholder="查找章节" autocomplete="off">
  {"".join(links)}
  <p hidden id="no-result">没有匹配的章节</p>
</nav>
<article><div class="eyebrow">文渊阁 &nbsp; / &nbsp; 使用手册</div>
<h1>{escape(title)}</h1>{html}
<a class="following" href="{following}.html">继续阅读　{label}{ARROW}</a></article>
<nav class="toc" aria-label="本页目录"><b>本页内容</b>{"".join(toc)}</nav>
</div>'''


class References(HTMLParser):
    def __init__(self, out):
        super().__init__()
        self.out = out

    def handle_starttag(self, tag, attrs):
        for name, value in attrs:
            if name in ("src", "href") and not value.startswith(("https://", "#")):
                target = self.out / value.partition("#")[0]
                if not target.is_file() or not target.resolve().is_relative_to(self.out):
                    raise ValueError(f"站内引用无效 {value}")


def build(out):
    out = out.resolve()
    out.mkdir(exist_ok=True, parents=True)
    if any(out.iterdir()):
        raise ValueError("请使用空目录，防止无关文件进入站点")
    (out / "screens").mkdir()
    for src in [SITE / "style.css", SITE / "site.js", SITE / "pavilion.webp", ROOT / "icon.svg"]:
        shutil.copyfile(src, out / src.name)
    for _, _, name, _, doc in SHOTS:
        if not re.fullmatch("[a-z-]+", name) or doc not in TITLES:
            raise ValueError(name)
        image = SITE / "screens" / (name+".png")
        if image.is_symlink():
            raise ValueError(image)
        shutil.copyfile(image, out / "screens" / image.name)
    assets = json.dumps(SHOTS, ensure_ascii=False).replace("<", r"\u003c")
    def page(slug, title, content, kind):
        if kind != "docs":
            content += f'<script type="application/json" id="shots">{assets}</script>'
        text = layout(slug, title, content, kind)
        (out / (slug+".html")).write_text(text, encoding="utf8")
    page("index", "DeepSeek Harness 的 AI 团队工作台", home(), "home")
    page("gallery", "界面导览", gallery(), "gallery")
    for slug, title, html in PAGES:
        page(slug, title, handbook(slug, title, html), "docs")
    for path in out.glob("*.html"):
        parser = References(out)
        parser.feed(path.read_text(encoding="utf8"))
        parser.close()
    print(f"{out} · {len(PAGES)} 章 · {len(SHOTS)} 张截图 · v{VERSION}")


if __name__ == "__main__":
    build(Path(sys.argv[1]))
