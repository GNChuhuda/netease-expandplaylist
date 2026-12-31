"""Build the illustrated PDF from USER_GUIDE.md. Requires ReportLab and YaHei."""
import os
import re
import sys
from html import escape
from pathlib import Path

from reportlab import rl_config
from reportlab.lib.colors import HexColor
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.utils import ImageReader
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen import canvas
from reportlab.platypus import Paragraph


ROOT = Path(__file__).resolve().parents[1]
SITE = "https://gnchuhuda.github.io/netease-expandplaylist/"
W, H = A4
LEFT = 40
SPAN = W - 2 * LEFT
INK, BODY, MUTED = "#23232D", "#363844", "#5A606E"
RED, CORAL, PALE = "#C4322C", "#F2483F", "#FFF1EB"
LINE, GRAY, WHITE = "#DEE1E6", "#F4F6F8", "#FFFFFF"
TITLES = [
    "快速上手", "扫码登录与全部扩展", "额外扩展哪些专辑", "自选歌曲", "专辑视图与伴奏过滤",
    "智能推荐", "七种推荐模式", "均衡发现", "换批与补选", "过滤听过的歌和歌手", "推荐来源与效果评估",
    "歌单融合", "歌单分析", "选歌草稿", "创建与备份", "追加与续写", "离线练习与隐私", "常见问题",
]
LINKS = {"扫码登录": 2, "全部扩展": 2, "自选歌曲": 4, "智能推荐": 6, "歌单融合": 12,
         "歌单分析": 13, "选歌草稿": 14, "创建与备份": 15, "追加与续写": 16,
         "离线练习": 17, "隐私与退出": 17, "常见问题": 18}


def sections():
    parts = {}
    text = (ROOT / "USER_GUIDE.md").read_text(encoding="utf-8")
    for section in re.split(r"^#{1,3} ", text, flags=re.M):
        if section.strip():
            title, *blocks = re.split(r"\n\n+", section.strip())
            parts[title] = blocks
    return parts


def rich(text):
    """Only the emphasis and links used by the checked-in manual."""
    def link(match):
        label, url = match.groups()
        if url.startswith("#"):
            target = "#page" + str(LINKS[url[1:]])
        elif url in (SITE, SITE + "offline/"):
            target = url
        else:
            raise ValueError(url)
        return f'<link href="{target}" color="{RED}"><b>{label}</b></link>'

    text = escape(text.removeprefix("> "))
    text = text.replace("`", "").replace("–", "-")
    text = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", text)
    return re.sub(r"\[([^]]+)\]\(([^)]+)\)", link, text)


def wrapped(text, style, width):
    """Avoid orphan closing punctuation and very short last lines in Chinese."""
    p = Paragraph(rich(text), style)
    best = None
    for delta in range(0, 42, 3):
        w = width - delta
        p.wrap(w, H)
        lines = ["".join(row[1] if p.blPara.kind == 0 else [frag.text for frag in row.words]).strip()
                 for row in p.blPara.lines]
        penalty = 100 * sum(line.startswith(tuple("，。？！、；：）》」%")) or line.endswith(("「", "《", "（"))
                            for line in lines)
        if len(lines) > 1 and len(lines[-1]) < 4:
            penalty += 5
        score = (penalty + len(lines) * 3, delta)
        if best is None or score < best[0]:
            best = (score, w)
        if not penalty:
            break
    _, h = p.wrap(best[1], H)
    return p, h


class Manual:
    def __init__(self, out):
        self.c = canvas.Canvas(str(out), pagesize=A4, pageCompression=1, invariant=1)
        self.c.setTitle("拾音网页版使用手册")
        self.c.setAuthor("拾音")
        self.c.setSubject("网易云歌单扩展、智能推荐、歌单融合与分析、选歌草稿和追加续写图文指南")
        self.page = 0

    def rect(self, x, top, w, h, fill, radius=0):
        self.c.setFillColor(HexColor(fill))
        self.c.roundRect(x, H - top - h, w, h, radius, stroke=0, fill=1)

    def label(self, text, x, top, size=11, color=INK, bold=False, align="left", to=None):
        c = self.c
        font = "Bold" if bold else "Regular"
        width = pdfmetrics.stringWidth(text, font, size)
        x -= width * {"left": 0, "right": 1, "center": .5}[align]
        c.setFont(font, size)
        c.setFillColor(HexColor(color))
        c.drawString(x, H - top - size * .9, text)
        if to:
            box = (x - 3, H - top - size - 5, x + width + 3, H - top + 4)
            if isinstance(to, int):
                c.linkRect("", "page" + str(to), box, thickness=0)
            else:
                c.linkURL(to, box, thickness=0)

    def start(self, title=None):
        c = self.c
        if self.page:
            self.finish()
        self.page += 1
        name = TITLES[self.page - 1]
        key = "page" + str(self.page)
        c.bookmarkPage(key)
        c.addOutlineEntry(name, key)
        self.rect(LEFT, 25, 23, 23, CORAL, 7)
        c.saveState()
        c.translate(LEFT + 11.5, H - 36.5)
        c.rotate(-12)
        c.setLineCap(1)
        c.setLineWidth(1.85)
        c.setStrokeColor(HexColor(WHITE))
        for i, height in enumerate([3, 8, 14, 8, 3]):
            c.line(3.15 * (i - 2), -height / 2, 3.15 * (i - 2), height / 2)
        c.restoreState()
        self.label("拾音", LEFT + 30, 28, 14, bold=True)
        self.label("网页版使用手册", LEFT + 74, 31, 10, MUTED)
        self.label("打开扫码版", W - LEFT - 72, 31, 10, RED, True, "right", SITE)
        self.rect(W - LEFT - 61, 31, .7, 11, LINE)
        self.label("打开离线版", W - LEFT, 31, 10, RED, True, "right", SITE + "offline/")
        self.rect(LEFT, 61, SPAN, .6, LINE)
        self.label(title or name, LEFT, 78, 26, INK, True)
        self.y = 120

    def finish(self):
        print(f"{self.page:02} {TITLES[self.page - 1]}  bottom {self.y:.0f}")
        if self.y > 788:
            raise ValueError(f"内容超出第 {self.page} 页，需调整排版。")
        self.rect(LEFT, 795, SPAN, .7, LINE)
        if self.page > 1:
            self.label("回到目录", LEFT, 807, 9.5, RED, True, to=1)
            self.label("上一页", LEFT + 68, 807, 9.5, MUTED, to=self.page - 1)
        else:
            self.label("点击目录或页码跳转", LEFT, 807, 9.5, MUTED)
        if self.page < len(TITLES):
            self.label("下一页", LEFT + 122, 807, 9.5, MUTED, to=self.page + 1)
        self.label(f"{self.page:02}    /    {len(TITLES):02}", W - LEFT, 806,
                   10.5, INK, True, "right")
        self.c.showPage()

    def heading(self, text):
        self.y += 6
        self.rect(LEFT, self.y + 2, 3.3, 15, CORAL, 1.5)
        self.label(text, LEFT + 12, self.y, 15, bold=True)
        self.y += 30

    def para(self, text, size=11, gap=11, leading=None, inset=0, note=False):
        pad = 13 if note else 0
        style = ParagraphStyle("body", fontName="Regular", fontSize=size,
                               leading=leading or size * 1.63, wordWrap="CJK",
                               textColor=HexColor(BODY))
        p, h = wrapped(text, style, SPAN - inset - pad * 2)
        if note:
            self.rect(LEFT, self.y, SPAN, h + 20, PALE, 7)
            self.y += 10
        p.drawOn(self.c, LEFT + inset + pad, H - self.y - h)
        self.y += h + gap + (10 if note else 0)

    def steps(self, block, size=11, gap=8):
        for line in block.splitlines():
            prefix, text = line.split(" ", 1)
            if prefix == "-":
                self.rect(LEFT + 3, self.y + 6, 5, 5, CORAL, 2.5)
                indent = 17
            else:
                assert prefix.endswith(".") and prefix[:-1].isdigit()
                self.rect(LEFT, self.y, 18, 18, PALE, 9)
                self.label(prefix[:-1], LEFT + 9, self.y + 3.5, 10, RED, True, "center")
                indent = 26
            self.para(text, size, gap, inset=indent)

    def image(self, block, width, gap=14):
        match = re.fullmatch(r'!\[.*\]\(guide/readme/(choose|extra|pick|discover|preview)\.png "(.+)"\)', block)
        name, caption = match.groups()
        img = ImageReader(str(ROOT / "guide/readme" / (name + ".png")))
        iw, ih = img.getSize()
        h = width * ih / iw
        x = (W - width) / 2
        self.rect(x - 1, self.y - 1, width + 2, h + 2, LINE)
        self.c.drawImage(img, x, H - self.y - h, width, h)
        self.y += h + 7
        self.label(caption, W / 2, self.y, 9.5, MUTED, False, "center")
        self.y += 11 + gap

    def table(self, block, widths, size=10.5, pad=7):
        rows = [line.strip("|").split("|") for line in block.splitlines()]
        n = len(widths)
        assert all(len(row) == n for row in rows)
        for k, row in enumerate(rows):
            if k == 1:
                continue
            cells, height = [], 0
            for j, text in enumerate(row):
                style = ParagraphStyle("cell", fontName="Bold" if not k or not j else "Regular",
                                       fontSize=size, leading=1.5 * size, wordWrap="CJK",
                                       textColor=HexColor(INK if not j else BODY))
                cell, h = wrapped(text.strip(), style, SPAN * widths[j] - 20)
                cells.append((cell, h))
                height = max(height, h)
            if not k:
                self.rect(LEFT, self.y, SPAN, height + 2 * pad, GRAY, 4)
            x = LEFT
            for (cell, h), fraction in zip(cells, widths):
                cell.drawOn(self.c, x + 10, H - self.y - pad - h)
                x += SPAN * fraction
            self.y += height + 2 * pad
            if k:
                self.rect(LEFT, self.y, SPAN, .55, LINE)
        self.y += 15

    def ratios(self):
        self.rect(LEFT, self.y, SPAN, 148, GRAY, 9)
        self.label("每批 30 首的目标分配", LEFT + 18, self.y + 14, 13, bold=True)
        self.label("两行统计的是同一批歌", W - LEFT - 18, self.y + 17, 10, MUTED, align="right")
        for i, (a, b, split) in enumerate([
            ("老歌   9 首  /  30%", "新歌   21 首  /  70%", 9),
            ("热门   12 首  /  40%", "低热度   18 首  /  60%", 12),
        ]):
            top = self.y + 42 + i * 49
            self.label(a, LEFT + 18, top, 11, INK, True)
            self.label(b, W - LEFT - 18, top, 11, RED, True, "right")
            unit = (SPAN - 34) / 30
            for j in range(30):
                self.rect(LEFT + 18 + j * unit, top + 21, unit - 2, 12,
                          "#4A566B" if j < split else CORAL, 2)
        self.y += 162

    def index(self):
        self.heading("手册目录")
        for entries in [
            [(2, "登录与扩展"), (3, "专辑类型"), (4, "自选歌曲"), (5, "专辑与伴奏"), (6, "智能推荐")],
            [(7, "推荐模式"), (8, "均衡发现"), (9, "换批补选"), (10, "账号过滤"), (11, "推荐评估")],
            [(12, "歌单融合"), (13, "歌单分析"), (14, "选歌草稿"), (15, "创建备份"), (16, "追加续写")],
            [(17, "离线练习"), (17, "隐私与退出"), (18, "常见问题")],
        ]:
            for col, (page, label) in enumerate(entries):
                x = LEFT + col * (SPAN + 14) / 5
                self.label(f"{page:02}", x, self.y, 10.5, RED, True, to=page)
                self.label(label, x + 21, self.y, 10.5, INK, to=page)
            self.y += 22

    def render(self):
        src = sections()
        intro = src.pop("拾音网页版使用手册")
        self.start("拾音网页版使用手册")
        self.para(intro[1], 11.2, 13)
        self.image(intro[2], 354)
        self.table(intro[4], [.40, .60], size=10.4, pad=5)
        self.index()

        login, caution = src.pop("扫码登录")
        expand, preview_tip = src.pop("全部扩展")
        self.start()
        self.heading("用手机确认登录")
        self.steps(login, 11.5, 11)
        self.para(caution, 10.7, 16, note=True)
        self.heading("从单曲补全整张专辑")
        self.steps(expand, 11.5, 11)
        self.para(preview_tip, 10.7, note=True)

        intro, pic, options, priority, steps, notes = src.pop("额外扩展哪些专辑")
        self.start()
        self.para(intro)
        self.image(pic, SPAN)
        self.table(options, [.23, .77], 10.7, 7)
        self.para(priority, 10.8, note=True)
        self.heading("预览和调整")
        self.steps(steps, 10.7)
        self.para(notes, 10.4)

        before, pic, after, options = src.pop("自选歌曲")
        example, = src.pop("怎样保留原曲并只加两首新歌")
        self.start()
        self.steps(before, 10.6, 6)
        self.y += 5
        self.image(pic, 427, 9)
        self.steps(after, 10.6, 6)
        self.para(example, 10.2, 9, leading=15.6, note=True)
        self.table(options, [.25, .75], 10, 4)

        steps, example, filtered = src.pop("怎样按专辑选歌")
        backing, markers, originals = src.pop("哪些伴奏会被跳过")
        self.start()
        self.heading("整张勾选，还是只选匹配的几首？")
        self.steps(steps, 11.5, 10)
        self.para(example, 11.2, note=True)
        self.para(filtered, 11.2)
        self.heading("哪些伴奏会被跳过")
        self.para(backing, 11.2)
        self.table(markers, [.46, .54], 10.8, 8)
        self.para(originals, 11.2)

        about, before, pic, after = src.pop("智能推荐")
        self.start()
        self.para(about)
        self.steps(before, 10.8, 7)
        self.y += 4
        self.image(pic, 340)
        self.steps(after, 10.8, 7)

        about, modes, example, balance, caveat = src.pop("怎样选择推荐模式")
        self.start()
        self.para(about, 11.5)
        self.table(modes, [.23, .77], 11, 9)
        self.para(example, 11.3, note=True)
        self.heading("配合均衡发现和账号过滤")
        self.para(balance, 11.3)
        self.para(caveat, 11.3)

        about, sliders, auto, example, bands, fallback = src.pop("怎样兼顾新老歌和小众作品")
        self.start()
        self.para(about)
        self.steps(sliders)
        self.para(auto)
        self.ratios()
        self.para(example)
        self.heading("怎样看发行年份和热度")
        self.steps(bands)
        self.para(fallback, note=True)

        jump, numbers, history, reset, change, scope, next_batch, controls, expiry, seeds, limits = src.pop("怎样连续换批")
        self.start()
        self.heading("从第 10 批回到第 3 批")
        self.para(jump, gap=8)
        self.para(numbers, gap=8)
        self.para(history, gap=8)
        self.para(reset, gap=8)
        self.heading("调整设置后，哪一批会变？")
        self.para(change, gap=8)
        self.para(scope, gap=8)
        self.heading("后台准备下一批时")
        self.para(next_batch, gap=8)
        self.steps(controls, gap=6)
        self.para(expiry, 10.5, note=True)

        manual, account, choices, records, memory, limits_account = src.pop("怎样减少听过的歌")
        self.start()
        self.heading("只排除眼前的歌或歌手")
        self.para(manual, 11.3)
        self.heading("按我的账号排除")
        self.para(account, 11.3)
        self.table(choices, [.23, .77], 10.7, 7)
        self.heading("记录何时读取和清除")
        self.para(records)
        self.para(memory)
        self.para(limits_account, 10.3, note=True)

        method, metrics, feedback = src.pop("怎样评估推荐效果")
        self.start()
        self.heading("换批时，拾音怎样找歌？")
        self.para(seeds, 11.3)
        self.para(limits, 11.3)
        self.heading("用原歌单检验推荐")
        self.para(method, 11.3)
        self.table(metrics, [.30, .70], 10.8, 8)
        self.heading("怎样衡量自己喜不喜欢？")
        self.para(feedback, 11.2, note=True)

        about, = src.pop("歌单融合")
        example, operations, steps = src.pop("怎样合并或比较已有歌曲")
        recommend, weights = src.pop("怎样让多张歌单一起推荐")
        self.start()
        self.para(about, 11.4)
        self.heading("合并去重、取交集和取差集")
        self.para(example, 11.3)
        self.table(operations, [.20, .48, .32], 10.8, 8)
        self.steps(steps, 11.3)
        self.heading("用多张歌单一起推荐")
        self.steps(recommend, 11.3)
        self.para(weights, 11.0, note=True)

        about, items = src.pop("歌单分析")
        requests, share = src.pop("怎样查看曲风和专辑完整度")
        self.start()
        self.para(about, 11.6)
        self.heading("怎样读懂报告")
        self.table(items, [.26, .74], 11.1, 10)
        self.heading("查询曲风和专辑完整度")
        self.steps(requests, 11.4, 11)
        self.para(share, 11.1, note=True)

        about, steps = src.pop("选歌草稿")
        modes, details = src.pop("能恢复哪些内容")
        lifetime, backup, caution = src.pop("换设备或另存一份")
        self.start()
        self.para(about, 11.3)
        self.heading("在「我的草稿」中找回不同歌单")
        self.steps(steps, 10.8, 6)
        self.heading("能恢复哪些内容")
        self.table(modes, [.24, .76], 10.6, 6)
        self.para(details, 10.8, gap=8)
        self.heading("换设备或另存一份")
        self.para(lifetime, 10.9)
        self.para(backup, 10.9)
        self.para(caution, 10.7, note=True)

        verify, pic, after = src.pop("创建与备份")
        formats, = src.pop("几种文件有什么区别")
        self.start()
        self.steps(verify, 10.9)
        self.y += 4
        self.image(pic, 247, 11)
        self.steps(after, 10.6, 6)
        self.heading("几种文件有什么区别")
        self.table(formats, [.27, .41, .32], 10.2, 6)

        about, steps = src.pop("追加与续写")
        resume, example, caution, files = src.pop("中断后怎样核对续写")
        self.start()
        self.para(about, 11.3, note=True)
        self.heading("追加到已有歌单")
        self.steps(steps, 11.3, 9)
        self.heading("中断后怎样核对续写")
        self.steps(resume, 11.3, 9)
        self.para(example, 11.1)
        self.para(caution, 11.1, note=True)
        self.para(files, 11.1)

        about, practice = src.pop("离线练习")
        routing, privacy, storage, logout, _ = src.pop("隐私与退出")
        self.start()
        self.heading("用示例文件练习，不用登录")
        self.para(about, 11.5)
        self.steps(practice, 11.3, 10)
        self.para("**导入前请确认文件类型。** 扫码版的 JSON 备份缺少专辑信息。请选择带有专辑信息的完整曲库，文件不超过 10 MB。", note=True)
        self.heading("扫码版的隐私与退出")
        self.para(routing, 11.1)
        self.para(privacy, 11.1)
        self.para(storage, 11.1)
        self.para("连续 15 分钟没有有效前台请求，或登录满 2 小时，会话就会过期。后台预查不会延长登录时间。", 11.1)
        self.para(logout, 11, note=True)

        faq, = src.pop("常见问题")
        self.start()
        self.table(faq, [.30, .70], 10.7, 7)
        if src or self.page != len(TITLES):
            raise ValueError("手册章节已更改，请核对目录。")
        self.finish()
        self.c.save()


if __name__ == "__main__":
    # Binary streams avoid ASCII85 expansion and accidental line-ending changes.
    rl_config.useA85 = False
    fonts = Path(os.environ.get("WINDIR", "C:/Windows")) / "Fonts"
    for face, file in (("Regular", "msyh.ttc"), ("Bold", "msyhbd.ttc")):
        pdfmetrics.registerFont(TTFont(face, str(fonts / file)))
    pdfmetrics.registerFontFamily("Regular", normal="Regular", bold="Bold")
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "output/pdf/shiyin-guide.pdf"
    path.parent.mkdir(parents=True, exist_ok=True)
    Manual(path).render()
