# -*- coding: utf-8 -*-
import os
from docx import Document
from docx.shared import Pt, Cm, RGBColor, Emu
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement
from PIL import Image, ImageDraw, ImageFont

BASE = os.path.dirname(os.path.abspath(__file__))
DIAGRAM = os.path.join(BASE, 'sample-diagram.png')

def shade(cell, fill):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement('w:shd')
    shd.set(qn('w:val'), 'clear'); shd.set(qn('w:color'), 'auto'); shd.set(qn('w:fill'), fill)
    tcPr.append(shd)

def set_cell_margins(cell, top=100, start=120, bottom=100, end=120):
    tc = cell._tc; tcPr = tc.get_or_add_tcPr()
    tcMar = OxmlElement('w:tcMar')
    for m, v in [('top', top), ('start', start), ('bottom', bottom), ('end', end)]:
        el = OxmlElement('w:' + m); el.set(qn('w:w'), str(v)); el.set(qn('w:type'), 'dxa'); tcMar.append(el)
    tcPr.append(tcMar)

def set_cell_text(cell, text, bold=False, size=10.5, color=None, align=None):
    cell.text = ''
    p = cell.paragraphs[0]
    if align is not None: p.alignment = align
    r = p.add_run(text); r.bold = bold; r.font.size = Pt(size)
    r.font.name = '微软雅黑'
    r._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), '微软雅黑')
    if color: r.font.color.rgb = RGBColor.from_string(color)
    set_cell_margins(cell)
    return p

def add_field(paragraph, instr, size=9):
    run = paragraph.add_run()
    fc = OxmlElement('w:fldChar'); fc.set(qn('w:fldCharType'), 'begin'); run._r.append(fc)
    run2 = paragraph.add_run()
    it = OxmlElement('w:instrText'); it.set(qn('xml:space'), 'preserve'); it.text = ' ' + instr + ' '; run2._r.append(it)
    run3 = paragraph.add_run()
    fc2 = OxmlElement('w:fldChar'); fc2.set(qn('w:fldCharType'), 'separate'); run3._r.append(fc2)
    run4 = paragraph.add_run('1'); run4.font.size = Pt(size)
    run5 = paragraph.add_run()
    fc3 = OxmlElement('w:fldChar'); fc3.set(qn('w:fldCharType'), 'end'); run5._r.append(fc3)
    for rr in [run, run2, run3, run4, run5]:
        rr.font.name = '宋体'; rr._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), '宋体')

def add_para(doc, text='', size=10.5, bold=False, italic=False, underline=False, color=None, font='宋体', before=0, after=4, line=1.35, align=None):
    p = doc.add_paragraph()
    pf = p.paragraph_format
    pf.space_before = Pt(before); pf.space_after = Pt(after); pf.line_spacing = line
    if align is not None: p.alignment = align
    r = p.add_run(text); r.font.size = Pt(size); r.bold = bold; r.italic = italic; r.underline = underline; r.font.name = font
    r._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), font)
    if color: r.font.color.rgb = RGBColor.from_string(color)
    return p

def add_heading(doc, num, title, after=10):
    p = doc.add_paragraph(); p.paragraph_format.space_before = Pt(0); p.paragraph_format.space_after = Pt(after)
    r = p.add_run(num + '  '); r.font.size = Pt(18); r.bold = True; r.font.color.rgb = RGBColor.from_string('2E6F8E'); r.font.name = '微软雅黑'
    r._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), '微软雅黑')
    r2 = p.add_run(title); r2.font.size = Pt(18); r2.bold = True; r2.font.name = '微软雅黑'; r2._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), '微软雅黑')
    # bottom border as a rule
    pPr = p._p.get_or_add_pPr(); pbdr = OxmlElement('w:pBdr'); b = OxmlElement('w:bottom')
    b.set(qn('w:val'), 'single'); b.set(qn('w:sz'), '12'); b.set(qn('w:space'), '5'); b.set(qn('w:color'), '2E6F8E'); pbdr.append(b); pPr.append(pbdr)
    return p

# --- diagram ---
W, H = 1600, 650
im = Image.new('RGB', (W, H), '#F3F7FA')
d = ImageDraw.Draw(im)
font_c = r'C:\Windows\Fonts\msyh.ttc'
font_b = r'C:\Windows\Fonts\msyhbd.ttc'
try: f1 = ImageFont.truetype(font_b, 46)
except: f1 = ImageFont.load_default()
try: f2 = ImageFont.truetype(font_c, 32)
except: f2 = ImageFont.load_default()
boxes = [('① 第一面', '奇数页升序', '1 → 3 → 5'), ('② 取出翻纸', '面朝下 · 方向不变', '放回原纸盒'), ('③ 第二面', '偶数页降序', '4 → 2')]
x = 60
for i, (t1, t2, t3) in enumerate(boxes):
    fill = ['#DCEAF5', '#FDF1D9', '#DCEAF5'][i]
    d.rounded_rectangle((x, 110, x + 430, 480), radius=36, fill=fill, outline='#325C77', width=5)
    d.centered if False else None
    d.text((x + 215, 180), t1, font=f1, fill='#1D3B50', anchor='mm')
    d.text((x + 215, 285), t2, font=f2, fill='#235064', anchor='mm')
    d.text((x + 215, 380), t3, font=f1, fill='#1D3B50', anchor='mm')
    if i < 2:
        d.line((x + 440, 300, x + 505, 300), fill='#B34733', width=10)
        d.polygon([(x + 505, 300), (x + 473, 275), (x + 473, 325)], fill='#B34733')
    x += 515
d.text((W/2, 550), '第一面作业完成后弹出本应用“继续打印”窗口  →  点“继续”才提交第二面', font=f2, fill='#3E5665', anchor='mm')
d.rectangle((0, 0, W-1, H-1), outline='#9AB2C1', width=3)
im.save(DIAGRAM)

doc = Document()
sec = doc.sections[0]
sec.page_width = Cm(21.0); sec.page_height = Cm(29.7)
sec.top_margin = Cm(2.0); sec.bottom_margin = Cm(1.9); sec.left_margin = Cm(2.2); sec.right_margin = Cm(2.2)
sec.header_distance = Cm(1.0); sec.footer_distance = Cm(0.9)

normal = doc.styles['Normal']
normal.font.name = '宋体'; normal.font.size = Pt(10.5)
normal.element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), '宋体')

# header/footer; no header on cover via different first page
sec.different_first_page_header_footer = True
hp = sec.header.paragraphs[0]; hp.alignment = WD_ALIGN_PARAGRAPH.CENTER
hr = hp.add_run('纸序 · 双面打印验收样张  /  ZHIXU ACCEPTANCE SPECIMEN')
hr.font.size = Pt(8.5); hr.font.color.rgb = RGBColor.from_string('597A8C'); hr.font.name = '宋体'; hr._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), '宋体')
fp = sec.footer.paragraphs[0]; fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = fp.add_run('纸序本地文档工具  ·  第 '); r.font.size = Pt(9)
add_field(fp, 'PAGE', 9)
r = fp.add_run(' 页 / 共 '); r.font.size = Pt(9)
add_field(fp, 'NUMPAGES', 9)
r = fp.add_run(' 页'); r.font.size = Pt(9)
first_fp = sec.first_page_footer.paragraphs[0]; first_fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = first_fp.add_run('纸序  ·  实机验收文件  ·  2026-12-31'); r.font.size = Pt(9); r.font.color.rgb = RGBColor.from_string('597A8C')

# ===== PAGE 1: cover =====
for _ in range(4):
    doc.add_paragraph()
add_para(doc, '纸  序', size=16, bold=True, color='2E6F8E', align=WD_ALIGN_PARAGRAPH.CENTER, after=10, font='微软雅黑')
add_para(doc, '本地文档阅读与双面打印', size=16, color='3B5C6B', align=WD_ALIGN_PARAGRAPH.CENTER, after=42, font='微软雅黑')
add_para(doc, '双面打印验收样张', size=34, bold=True, color='1F3A4D', align=WD_ALIGN_PARAGRAPH.CENTER, after=6, font='微软雅黑')
add_para(doc, 'DOCX / PDF  ·  5 页中文排版样本', size=14, color='597A8C', align=WD_ALIGN_PARAGRAPH.CENTER, after=75, font='微软雅黑')
add_para(doc, '用于验证：分页、页眉页脚、字体字号、表格、图片，以及两趟式手动双面打印。', size=10.5, align=WD_ALIGN_PARAGRAPH.CENTER, after=4)
add_para(doc, '本机实测  ·  2026 年 12 月 31 日  ·  Windows 11', size=10.5, color='597A8C', align=WD_ALIGN_PARAGRAPH.CENTER, after=0)
doc.add_page_break()

# ===== PAGE 2: type specimen =====
add_heading(doc, '01', '字体与段落样张')
add_para(doc, '这一页用来检查中英文混排、字号、颜色和强调样式能否与原文档一致。The quick brown fox jumps over the lazy dog. 0123456789 — 中文引号“所见即所印”。', size=10.5, after=8)
p = doc.add_paragraph(); p.paragraph_format.space_after = Pt(8); p.paragraph_format.line_spacing = 1.4
runs = [('常用字号：', 10.5, False, False, False, None), ('五号 10.5pt ', 10.5, False, False, False, None), ('小四 12pt ', 12, False, False, False, None), ('四号 14pt ', 14, False, False, False, None), ('小二 18pt', 18, True, False, False, '1F3A4D')]
for t, s, b, i, u, c in runs:
    rr = p.add_run(t); rr.font.size = Pt(s); rr.bold = b; rr.italic = i; rr.underline = u; rr.font.name = '宋体'; rr._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), '宋体')
    if c: rr.font.color.rgb = RGBColor.from_string(c)
p = doc.add_paragraph(); p.paragraph_format.space_after = Pt(8)
for t, b, i, u, c in [('粗体 bold ', True, False, False, None), ('斜体 italic ', False, True, False, None), ('下划线 underline ', False, False, True, None), ('蓝色文字 ', False, False, False, '1565C0'), ('红色加粗 ', True, False, False, 'C0392B')]:
    rr = p.add_run(t); rr.font.size = Pt(12); rr.bold = b; rr.italic = i; rr.underline = u; rr.font.name = '宋体'; rr._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), '宋体')
    if c: rr.font.color.rgb = RGBColor.from_string(c)
add_para(doc, '一、中文段落与行距', size=14, bold=True, before=10, after=4, font='微软雅黑', color='1F3A4D')
add_para(doc, '排版不是把文字堆在页面上，而是让标题、正文、留白和图片彼此呼应。本段采用 1.5 倍行距，首行缩进 2 字符，用来核对断行位置和段间距是否与原稿一致。', size=10.5, after=5, line=1.5)
p = doc.add_paragraph(); p.paragraph_format.line_spacing = 1.5; p.paragraph_format.space_after = Pt(5); p.paragraph_format.first_line_indent = Pt(21)
rr = p.add_run('段内缩进示例：宋体正文 10.5pt，左边距 2.2 cm、右边距 2.2 cm。中文字符的全角和半角应各就各位，英文词之间应保持空格。')
rr.font.size = Pt(10.5); rr.font.name = '宋体'; rr._element.get_or_add_rPr().rFonts.set(qn('w:eastAsia'), '宋体')
add_para(doc, '二、英文段落', size=14, bold=True, before=10, after=4, font='微软雅黑', color='1F3A4D')
add_para(doc, 'Typography is the craft of arranging type so that written language becomes readable and beautiful. Good spacing guides the eye from one line to the next without calling attention to itself.', size=11, font='Times New Roman', after=6, line=1.4)
for t in ['• 左对齐、居中、右对齐三种对齐方式在本页都有示范。', '• 项目符号段与普通正文的间距不同。', '• 最后一行的宽度应恰好结束，不产生多余空白页。']:
    add_para(doc, t, size=10.5, after=2)
add_para(doc, '居中对齐 · Centered line', size=11, align=WD_ALIGN_PARAGRAPH.CENTER, after=2)
add_para(doc, '右对齐 · Right-aligned line', size=11, align=WD_ALIGN_PARAGRAPH.RIGHT, after=2)
doc.add_page_break()

# ===== PAGE 3: table =====
add_heading(doc, '02', '表格边框与对齐')
add_para(doc, '下表用于确认边框、浅色底纹、单元格内边距和表头粗体没有丢失。请逐列检查：表格四边与内部网格是否完整、文字是否被裁切。', size=10.5, after=12)
rows = [('验收项目', '期望结果', '第 1 列', '第 2 列'),
        ('页数', '5 页', '第 1 页', '第 2 页'),
        ('单面打印', '全部页按升序', '第 3 页', '第 4 页'),
        ('双面打印', '奇数升序，偶数降序', '第 5 页', '—'),
        ('页范围', '1-3,5 共 4 页', '奇数：1、3、5', '偶数：4、2'),
        ('取消', '不发第二面', '保留纸面', '不丢页')]
tbl = doc.add_table(rows=len(rows), cols=4)
tbl.style = 'Table Grid'; tbl.alignment = WD_TABLE_ALIGNMENT.CENTER
widths = [Cm(3.2), Cm(5.2), Cm(3.2), Cm(3.2)]
for i, row in enumerate(rows):
    for j, txt in enumerate(row):
        cell = tbl.cell(i, j); cell.width = widths[j]
        set_cell_text(cell, txt, bold=(i == 0), size=10.5, color='FFFFFF' if i == 0 else None, align=WD_ALIGN_PARAGRAPH.CENTER)
        if i == 0: shade(cell, '2E6F8E')
        elif i % 2 == 0: shade(cell, 'F0F6FA')
add_para(doc, '表 1  打印设置验收记录（示例）', size=9, color='597A8C', align=WD_ALIGN_PARAGRAPH.CENTER, before=4, after=18)
add_para(doc, '表格下方的说明文字', size=12, bold=True, after=4, color='1F3A4D', font='微软雅黑')
add_para(doc, '如果表格和图片位置保持正确，说明本应用的中文排版引擎能按原稿的页面结构工作。此处的每一行都是故意拆分的短句，用来检查行内换行与表格列宽。', size=10.5, after=8)
add_para(doc, '三、层次化字号：', size=16, bold=True, after=3, color='2E6F8E', font='微软雅黑')
add_para(doc, '正文 10.5pt。标题 16pt。说明文字 9pt。三段文字之间的层次应在屏幕与纸上同样清楚。', size=10.5, after=3)
add_para(doc, '说明文字：灰色的小字应保持浅淡但可读。', size=9, color='597A8C', after=20)
doc.add_page_break()

# ===== PAGE 4: image =====
add_heading(doc, '03', '图片与页面元素')
add_para(doc, '下面是一张嵌入的彩色流程图。它应当居中、保持宽高比，并与这段文字保持原定的间距。', size=10.5, after=10)
p = doc.add_paragraph(); p.alignment = WD_ALIGN_PARAGRAPH.CENTER; p.paragraph_format.space_after = Pt(3)
p.add_run().add_picture(DIAGRAM, width=Cm(15.2))
add_para(doc, '图 1  双面打印两趟流程示意（图片应居中，颜色与位置保持不变）', size=9, color='597A8C', align=WD_ALIGN_PARAGRAPH.CENTER, after=18)
add_para(doc, '页眉与页脚检查', size=14, bold=True, after=4, font='微软雅黑', color='1F3A4D')
add_para(doc, '本页顶部应出现页眉“纸序 · 双面打印验收样张 / ZHIXU ACCEPTANCE SPECIMEN”，底部应出现“第 4 页 / 共 5 页”的自动页码。封面不显示页眉，页脚显示编制信息。', size=10.5, after=6)
add_para(doc, '请在打印后拿起纸张，核对以上内容是否同样出现在纸面上。', size=10.5, after=12)
p = doc.add_paragraph(); p.paragraph_format.space_after = Pt(12)
r = p.add_run('提示：'); r.bold = True; r.font.size = Pt(11); r.font.color.rgb = RGBColor.from_string('B34733')
r = p.add_run('双面打印由本应用分成两次单面作业完成，不调用打印机驱动的双面功能。'); r.font.size = Pt(11)
add_para(doc, '在“继续打印”弹窗中，请取出纸张，将已打印面朝下、方向不变地放回纸盒，再点击“继续”。', size=10.5, italic=True, after=2, color='3E5665')
doc.add_page_break()

# ===== PAGE 5: acceptance record =====
add_heading(doc, '04', '验收记录与结论')
add_para(doc, '本页是人为填写用的记录模版。完成实机检查后，请在相应的结果栏内勾选。', size=10.5, after=12)
rec = [('检查项', '结果', '备注'), ('页数与预览一致', '□ 是   □ 否', ''), ('单面：奇数页升序', '□ 是   □ 否', ''), ('双面：第 1 张正面=1，背面=2', '□ 是   □ 否', ''), ('份数 = 2 时各自独立成册', '□ 是   □ 否', ''), ('页范围 + 双面', '□ 是   □ 否', ''), ('取消后没有第二面', '□ 是   □ 否', '')]
tbl2 = doc.add_table(rows=len(rec), cols=3); tbl2.style = 'Table Grid'; tbl2.alignment = WD_TABLE_ALIGNMENT.CENTER
for i, row in enumerate(rec):
    for j, txt in enumerate(row):
        c = tbl2.cell(i, j); c.width = Cm(6.2 if j == 0 else (2.8 if j == 1 else 3.6))
        set_cell_text(c, txt, bold=(i == 0), size=10.5, color='FFFFFF' if i == 0 else None, align=WD_ALIGN_PARAGRAPH.LEFT if j == 0 else WD_ALIGN_PARAGRAPH.CENTER)
        if i == 0: shade(c, '2E6F8E')
add_para(doc, '', size=8, after=14)
add_para(doc, '结论', size=18, bold=True, color='2E6F8E', after=4, font='微软雅黑')
add_para(doc, '如果以上项目全部通过，说明本样张在本机环境下完成了从屏幕预览到纸面输出的完整链路。请保存本记录，并在应用内确认打印机作业队列已清空。', size=12, after=18)
add_para(doc, '—— 样张结束 ——', size=12, color='597A8C', align=WD_ALIGN_PARAGRAPH.CENTER, after=4)
add_para(doc, 'ZHIXU · local only · 无账号 · 无联网', size=9, color='597A8C', align=WD_ALIGN_PARAGRAPH.CENTER)

out = os.path.join(BASE, '纸序双面打印验收样张.docx')
doc.save(out)
print('SAVED', out, os.path.getsize(out))
print('paragraphs', len(doc.paragraphs), 'tables', len(doc.tables))
