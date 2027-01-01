# 纸序 · ACCEPTANCE — 本机实测记录

日期：2026-12-31（Asia/Shanghai） · 机器：Windows 11 Pro 10.0.26300 · 用户：Shadow

> **2027-01-01 改名**：应用显示名为 **HP printer fix**（旧名：纸序），ProgID / 目录名未改。变更与复核见 §17。

## 结论先行（最终，2026-12-31 22:56 更新）

- 已实现并运行：DOCX/PDF 打开与浏览、缩放/跳页、DOCX 文字与字体编辑、原子保存与 .bak、应用内打印面板、真实 HP P1106 单面提交、修正后的两趟双面流程（含 1 份 / 2 份 / 范围+双面）、取消、虚拟打印机切换、默认程序注册与 ShellExecute 打开。
- **双面实物配对：初版 FAIL → 已定位并修正 → 用户实物复核 PASS。** 初版“奇数升序 → 偶数降序”在 HP P1106 上得到 1/空白，2 与 3 同张、4 与 5 同张，且背面文字倒置（用户原话“1/空白，2/倒着的3,4/倒着的5”）。原因是翻纸后出纸堆叠自顶向下为 5,3,1，而第二趟直接按 4,2 送纸。现在改为按物理堆叠对齐（不能配对时插空白对齐页），并把背面页图旋转 180°：5 页全选改发 [空白,4,2]。用户确认“顺序完全正确：第一面1/2,第二面3/4,第三面5/空白”，并确认背面文字“正立，方向和正面一致（通过）”。范围 1-3,5 + 双面 + 2 份也经用户确认两份都正确（第二趟 [空白,空白,2]）。详见 §10。
- **保真度（同前）：** 与 WPS 同为 5 页，逐页内容/结构/换行一致；渲染非像素级相同，灰度差（mean / 像素>40）2.2–6.0%。使用完整 LibreOffice Writer 排版引擎，不是简化排版；如实记为 PARTIAL。
- **文件图标：** 已用本机 WPS Office 的同一图标资源做成 `assets/docx.ico` / `assets/pdf.ico`，并设为 Zhixu.DOCX / Zhixu.PDF 的 DefaultIcon。用户在 Windows 设置把 .pdf 默认改回纸序后，Explorer 中 .docx 显示蓝色 W、.pdf 显示红色 P，类型列均显示“纸序 … 文档”（`docs/screenshots/20-wps-icon-*.png`、`21-icons-after-pdf-restored.png`）。见 §11。
- **在 DSH 宿主里 Electron 低完整性导致应用内“设为默认程序”写注册表失败**；用同一 `registry.js` 在正常权限 Node 预注册、再由用户 Windows 设置确认后两种关联生效。详见 §6。最终 UserChoice：.docx=Zhixu.DOCX，.pdf=Zhixu.PDF。

- **多份双面：只翻 1 次纸，且每一趟合并为 1 份连续作业（22:48 新修正，22:56 实测 PASS）：** 全选 5 页 × 2 份：一次提交奇数作业 jobId61 = [1,3,5,1,3,5]（6 页）→ 唯一弹窗 → 用户翻纸 → 一次提交偶数作业 jobId62 = [0,4,2,0,4,2]（6 页）→ batch-done。用户确认“两份都正确，而且中途没有停（通过）”。详见 §14、docs/logs/print-events-13-duplex-merged-job-copies2.json。§13 的“每份各一个作业”中间版已被 §14 取代。

## 测试样张

- `test-files/纸序双面打印验收样张.docx`（5 页 A4，96,136 B）：封面 + 分页；中英文多字号、粗体/斜体/下划线/蓝红字；有边框表格；彩色流程图 PNG；页眉、页脚 PAGE/NUMPAGES 字段。生成脚本 `test-files/make-sample.py`、`test-files/sample-diagram.png`。
- `test-files/纸序双面打印验收样张.pdf`（5 页，322,847 B）：由 WPS Office 12.1.0.30323 COM 把同一 DOCX 导出，作为 WPS 参考排版与 PDF 样张。
- 另外使用 `.tmp-kit/probe.docx`（2 页简单编辑探针）与 `排版样本册/文档排版样本册.pdf`（24 页）做补充。

## 判定汇总

| 要求 | 判定 | 依据 |
|---|---|---|
| 打开 DOCX、页数/浏览/缩放/跳页 | PASS | 5 页样张打开约 1.5 s；页 1–5 全渲染；50/100/125% 与跳页实测；24 页 PDF 也成功打开。 |
| DOCX 与 WPS 排版保真 | PARTIAL | 同为 5 页；块结构、断行、表、图、页眉页脚一致；非 pixel-identical。 |
| PDF 只读浏览与阅读器对照 | PASS（修复后） | 修了 PDF 页映射 bug 后与 MuPDF 逐页比较：0.34–1.35% 像素差；只读 UI 确认。 |
| 点击/选择/输入/删除、撤销重做 | PASS（小样） | probe 文档上实测；完整 5 页样张的编辑保存未单独跑。 |
| 字体下拉/字号/粗斜下划线/颜色 | PASS（小样） | 详见编辑一节；颜色通过 HTML 粘贴和快照重开。 |
| Ctrl+S 原子保存 + .bak | PASS（小样） | 另存副本成功、原 probe 未动、.bak 生成；重开后修改与页数保留。 |
| 应用内打印面板 / 范围校验 / 份数 / 切换 / 记住上次 | PASS | 3 台打印机出现；错误提示；记忆上次；未改系统默认。 |
| 单面：全部 + 1-3,5 | PASS（提交层） | HP 作业 pass[1..5] 与 pass[1,2,3,5] 都队列清空并 toast 成功。 |
| 双面事件流程（奇升 → 弹窗 → 第二趟） | PASS（修复后） | `print-events-8`、`9`：等 job-done→ask-continue→用户点继续后才发第二趟。 |
| 双面实物页面配对 + 方向 | PASS（修复后，用户复核） | 5 页 1 份：1/2、3/4、5/空白，方向正立。见 §10。 |
| 双面份数=2 页序 | PASS（修复后，用户复核） | 与范围 1-3,5 组合：两份均 odd[1,3,5]→even[0,0,2]，用户确认两份都正确。 |
| 页范围 1-3,5 + 双面 | PASS（修复后，用户复核） | 同上 `print-events-9`；修改前只确认软件事件，修改后实物两份通过。 |
| 取消后不打第二面 | PASS | 点取消后 printActive=false、toast 取消、4 秒无 even 事件。`print-events-4-cancel.json`（修复前逻辑未变）。 |
| 切换 Microsoft Print to PDF，默认不改 | PASS（最终代码） | 生成 1 页正确 PDF；默认仍是 HP，DuplexingMode OneSided。 |
| 设为默认程序、两扩展由纸序打开 | PASS（经用户确认） | 用户改完：UserChoice Zhixu.DOCX / Zhixu.PDF；ShellExecute 两个窗口标题正确。 |
| 打印后 DuplexingMode = OneSided | PASS | 每轮后及最终均验证 HP OneSided；其他机默认 false。 |
| WPS 同款 DOCX/PDF 文件图标 | PASS（用户改回 .pdf 后复核） | Explorer 中两种情况均已显示新图标；`docs/screenshots/21-icons-after-pdf-restored.png`。 |
| E 为空不弹窗；O 为空直接打 E | PASS（事件层） | 修复后真机：只选 1 → odd 单趟 [1] → 无询问 → 完成；只选 2 → even-only [2] → 无询问 → 完成。日志 10、11。 |
| **多份双面：只翻纸 1 次，每趟合并为 1 份连续作业（22:48 新修正）** | PASS（用户复核） | 5 页 × 2 份：一次 odd 作业 [1,3,5,1,3,5]（jobId61）→ 唯一弹窗 → 一次 even 作业 [0,4,2,0,4,2]（jobId62）→ 完成；用户确认两份正确、中途没有停。§14，log 13。 |

## 1. 打开、浏览与保真

### DOCX 与 WPS 对照
- 打开：pageCount=5，页面 CSS 大小 793.73×1122.53（A4）；滚动、≥5 张页面都显示；`docs/screenshots/10-sample-contact-sheet.png` 是 5 页缩略总览。
- WPS 参考：WPS Office 12.1.0.30323 COM 打开同一 DOCX → ExportAsFixedFormat(17) → `WPS-reference.pdf`；5 页；用 PyMuPDF 渲染为 1270×1797 的 `wps-ref-N.png`。
- 本应用输出：页面由 LO Writer 直接渲染，1270×1796；`sample-preview-1..5.png`。
- 像素差（统一尺寸后灰度绝对差 mean / 差异>40 的像素占比）：1=3.32 / 2.22%；2=8.34 / 5.59%；3=8.68 / 5.97%；4=6.05 / 4.72%；5=8.01 / 5.45%。
- 目视对照（`docs/screenshots/11-compare-wps-page2.png`、`12-compare-wps-page4.png`）：页数一致，断行、标题顺序、表结构、图片位置、页眉页脚一致；差异主要是字体栅格与段落纵向间距（LO 的第2页部分行略低/疏）。因此“完整排版引擎”成立，但不能声称与 WPS 像素完全一致。
- 本机未用 Word 做参考；只有 WPS Office。

### PDF 只读与独立渲染对照
- 5 页 PDF 打开 pageCount=5、editable=false，字体/编辑按钮 disabled。
- **修复的 bug：** `doc-service.js` 的 `pdfImageFor` 原来 `.find(im => im.page === n || im.index === n - 1)`。renderImages manifest 的 `index` 从 1 开始且同时有 `page`，导致 page=2 的 OR 分支命中 index=1（第1页），PDF 第 N 页取到第 N-1 页。已改为按 page 字段优先、再 index===page、再 list[page-1]。
- 修复后 docs: 5 页 UI 中 page2 确实显示“01 字体与段落样张”（`docs/screenshots/19-pdf-page2-after-mapping-fix.png`）。用 PyMuPDF 独立渲染 1654×2339 对照：每页尺寸一致；像素差 mean / >40 分别为 0.39/0.34%、1.39/1.35%、1.46/1.30%、1.13/0.89%、1.15/1.08%；并排图 `docs/screenshots/11-1..5-compare-pdf-mupdf.png`。
- 此前 24 页 PDF 的“第10页”截图是在这个 bug 期间截的，已删除并不再作为证据；24 页大样本在修复后没有重新逐页比对。5 页 PDF 已重新验证。
- 本应用 PDF 只读，不提供改字。

## 2. DOCX 编辑、字体、撤销、保存（probe 文档）

- 打开 probe.docx，拖选第一行“Hello w”：selectionStatus 显示“已选择 7 字：Hello w”，字体栏算得 Microsoft YaHei / 20 pt。`docs/screenshots/03-docx-select.png`。
- 点击“加粗”→ selection HTML 的 b 生效；用 CDP Input.insertText 输入“甲乙”替换选区 → 文本“甲乙orld 第一行测试文本。”；旧内容被替换且变粗（截图/文本查询）。
- 撤销/重做：undo 到基线后 dirty=false、canUndo=false；redo 回“甲乙…”。最多 40 步、700 ms 输入合并，是完整 DOCX snapshot 栈。
- 字号 24（FontHeight.Height），字体宋体（CharFontName.FamilyName），下划线、斜体都通过按钮成功，并显示在预览（`ui-size24.png`、`ui-underline-italic.png`）。
- 颜色：有选区时用选区 HTML 清洗字体名后包 color span 粘贴，exportSnapshot→重开→按选区坐标重放。设 #1565c0 后 HTML 出现 font color="#1565c0"，画面变蓝。无选区：选绿色后打“ 绿字测试”→ #2e7d32 生效（前导空格被 HTML 规则折叠：已记录的小限制）。
- 颜色/字号改变后重放选区可能少一个字（本次从5字重放成4字“甲乙or”），这是坐标式重放的已知局限。
- 保存：Ctrl+S → dirty=false，toast“已保存…（已备份原文件 .bak）”。首次保存确认有说明 LibreOffice 重写、先备份、宏/域等可能不受支持。原 `.tmp-kit/probe.docx` SHA 前缀 63ff621570269000 未变；保存后的“编辑验收.docx” 2 页重开仍有“甲乙”与粗体。第二次保存出现 .bak（等于上一次文件）。
- 保存重写观察：原 probe ZIP 17 项 → 保存后 15 项，少了 word/stylesWithEffects.xml、docProps/thumbnail.jpeg，多了 docProps/custom.xml；正文/粗体/颜色/字号有效。说明 LibreOffice 会重写 DOCX 的书目性/兼容性部件，高级对象未保证。
- 未逐项实测：Ctrl+C/X/V 剪贴板、Ctrl+Shift+S 另存为对话框、Ctrl+Y 键盘路径、未保存关闭提醒、拖放。它们有实现但不要当作已实测。

## 3. 应用内打印面板

- 点击“打印…”或 Ctrl+P 打开 #printDialog；不是系统打印对话框。5 页时显示“共 5 页 · 可全部打印或指定页码”。
- 打印机下拉实测列 3 台：HP LaserJet Professional P1106、Microsoft Print to PDF、导出为WPS PDF；默认系统 HP 被预选；标注“系统默认（仅用于本次作业，不会修改系统）”。换 MS PDF 时提示“仅本次使用…系统默认 HP”。
- 范围校验：输入 1-3,5,8-10（5 页文档）→“页码超出范围：本文档共 5 页。”；5-3 →“范围“5-3”的起始页大于结束页。”；0 →“从 1 开始”；非法字符提示；1-3,5 → [1,2,3,5] 通过。
- 份数 1–999 数字输入与 +/−；双面开关。打开打印框时总页数正确。
- 关闭后再次 Ctrl+P，上次选择的 MS PDF 被记住。
- `docs/screenshots/07-print-dialog-range.png` 为面板截图。

## 4. 真实 HP 单面与双面流程

> 注：本节是修复前的历史记录，双面最终结论与修复复测见 §10。


所有作业的每次提交都使用 `PrinterSettings.Duplex = Duplex.Simplex`（helper 强制）；未设 DMDUP_VERTICAL/HORIZONTAL。

### 单面
- 选 HP + “选择页面 1-3,5” + 双面关 → 成功 toast：“单面打印已完成：4 页 × 1 份 · HP LaserJet Professional P1106”。事件 pass pages[1,2,3,5] → job-done。
- 选 HP + “全部” → pass pages[1,2,3,4,5] → job-done，成功 toast 5 页 ×1 份。
- PDF 修复后 HP 单面第2页 → pass[2] → job-done，成功。日志见 `docs/logs/print-events-1.json`（前两笔）、`print-events-6-pdf-page2.json`。
- 真实的出纸纸张用户未逐页报告；这里确认的是送入作业、队列清空与成功提示。

### 双面（1 份，全部，初版）——事件通过，实物配对失败（已修；见 §10）
- 事件（`print-events-1.json` 后半）：pass c1/1 odd [1,3,5]（升序）→ job-done → waiting-flip → ask-continue →（用户点“继续”）→ pass c1/1 even [4,2]（降序）→ job-done。
- 弹窗实测：标题“继续打印”，副标题“第 1/1 份”，正文逐字正确：“第一面已打印。请取出纸张，将已打印面朝下、方向不变地放回纸盒，然后点击“继续”。”，状态“已打印奇数页 3 页。点击“继续”后将自动打印偶数页 2 页（倒序）。”；只有继续/取消两个按钮，置顶、主窗 inert。见 `docs/screenshots/08-duplex-continue.png`。
- 用户按提示操作并点击继续。队列完成后用户核对纸张后说：第一次选“1/空白，3/2，5/4”，随后更正为 **“是1/空白，2/倒着的3,4/倒着的5”**。即页面没有按 1→2 配对，且背面文字倒置。
- 用户补充：在 WPS 里同样“已打印面朝下、方向不变”曾得到 1↔2 正确。本应用完全没有改排序或提示（均按用户给定的规则）。原因未查明。
- 因此不能声称双面验收通过；需要后续调查纸张翻转/走纸次序（但不得更改用户规定的文案或长/短边选项）。

### 双面 份数=2（初版）
- 事件 `print-events-2-copies2.json`：c1/2 odd[1,3,5]→ask→even[4,2]→c2/2 odd[1,3,5]→ask→even[4,2]，两次弹窗分别为第1/2、2/2份。用户点了继续。事件顺序与份数正确。
- 实物同样报告配对错（1/空白等）。初版软件 PASS，实物 FAIL；修复后的正式复测见 §10（通过）。

### 页范围 1-3,5 + 双面（初版）
- `print-events-3-range-duplex.json`：odd[1,3,5]→job-done→ask→even[2]→job-done（E 只有选中的偶数 2）。用户回“已打完”。这轮没有新的逐张配对确认。

### 取消
- 双面全部 1 份，第 1 面 [1,3,5] 完成后弹窗出现；脚本点击 #continueCancel → 立即 printActive=false、弹窗关闭、toast “已取消：第二面没有发送，未继续打印。”。等 4 秒无 even 事件；`print-events-4-cancel.json` 以 ask-continue 结束。
- `E` 空 / `O` 空分支未实机测（实现：E 空不打弹窗直接完成；O 空直接打 E 倒序）。

## 5. 切换打印机：Microsoft Print to PDF

- 默认打印机经设置确认仍为 HP。用打印面板选 Microsoft Print to PDF（不改系统默认），范围 1，成功生成输出并用记事：`docs/screenshots/13-switch-ms-pdf-page1.png`；早先的“拒绝访问”错误截图在 `14-ms-pdf-before-fix-error.png`（已修复）。
- 根因：StandardPrintController 在 Microsoft Print to PDF 下 native 5；且 execFile`windowsHide:true` 也会让驱动无法弹“将打印输出另存为”。现在虚拟打印机用默认 controller 且 windowsHide=false。
- 重要复测：修 PDF 页映射并重启后，对 5 页 PDF 的第 2 页选 Microsoft Print to PDF → 出现驱动级“将打印输出另存为”窗口（不是应用的系统打印对话框）→ 输入 `.tmp-test/switch-msprint-pdf-page2-final.pdf` → toast“单面打印已完成：1 页 × 1 份 · Microsoft Print to PDF”。输出 551,542 B，1 页，595.32×841.92pt；GDI 为整页位图（textlen=0）；110dpi 渲染目视为正确第 2 页。事件 `print-events-7-ms-pdf-page2.json`。
- 此过程只对本次作业生效。打印后 `Win32_Printer`：HP Default=true、另两台 false；`Get-PrintConfiguration HP` DuplexingMode OneSided。
- “导出为WPS PDF”虚拟打印机 GDI 曾报 3003，不能作为可靠切换目标；未把其错误当成功。
- 说明：虚拟打印机每趟都会弹驱动自己的另存窗口（每份双面=两次），未对其双面做验收。

## 6. 默认程序

- 起始 UserChoice：docx=WPS.Docx.6，pdf=KWPS.PDF.9（isOurs=false）。
- 正规路径注册：HKCU\Software\Classes\Zhixu.DOCX、Zhixu.PDF（默认名、shell\open\command）；.docx/.pdf 的 OpenWithProgids；HKCU\Software\Zhixu\Capabilities（ApplicationName=纸序、FileAssociations .docx→Zhixu.DOCX, .pdf→Zhixu.PDF）；HKCU\Software\RegisteredApplications 值名“纸序”=Software\Zhixu\Capabilities。开始缺少 RegisteredApplications 时设置搜不到；补上并重启设置后，搜索“纸序”出现并进入应用专属设定页（`docs/screenshots/18-settings-zhixu-page.png`）。
- **重要限制/经过：** 在 DSH 宿主下 Electron 进程是 Low Mandatory Level；应用内注册按钮调用 reg import / PowerShell CreateSubKey 均报 Access Denied。最终用同一 `src/lib/registry.js` 在普通权限 Node 执行注册成功；再请用户在 Windows 设置里把 .docx 和 .pdf 的默认应用改为纸序。用户确认后 `association:status` 两种 isOurs=true（UserChoice 写入由 Windows 自己完成，程序从未伪造它）。
- 再用 ShellExecute（等价双击）打开 `test-files\纸序双面打印验收样张.docx` 与 `.pdf`，出现“纸序双面打印验收样张.docx — 纸序”和“纸序双面打印验收样张.pdf — 纸序”窗口并显示 5 页文档（`docs/screenshots/16-shellopen-docx.png`、`17-shellopen-pdf.png`）。
- 注册的 open 命令（本机）：`"...\node_modules\electron\dist\electron.exe" --no-sandbox "...\zhixu" "%1"`。

## 7. 系统状态披露

- **默认打印机事件：** 测试期间 Windows 的自动管理曾把系统默认从 HP 切到 Microsoft Print to PDF（疑似多次使用虚拟打印机触发）。发现后我们用 SetDefaultPrinter 恢复 HP；并将 HKCU\Software\Microsoft\Windows NT\CurrentVersion\Windows 的 LegacyDefaultPrinterMode 从 0 设为 1，关闭 Win11“让 Windows 管理我的默认打印机”。必须披露：这是测试期间的机器状态更改；最终 HP Default=true。
- 最终（`docs/logs/final-printer-assoc-state.txt`，2026-12-31 21:31:01）：DUPLEX OneSided；三台打印机仅 HP Default=true；LEGACYMODE=1；UserChoice docx Zhixu.DOCX、pdf Zhixu.PDF。
- 从未修改打印机队列、端口、驱动、USB；未修改各打印机默认双面（HP 始终 OneSided）。
- 测试中写入的临时内容：`%LOCALAPPDATA%\ZhixuEngine`（LO engine副本）、zhixu\.runtime-temp、docs/logs/screens、test-files；可选清理。

## 8. 已知限制与未验证项（请与 PASS 一起阅读）

1. **双面初版失败已定位修复并复测通过**：旧版 1/空白、背面倒置；现按物理堆叠对齐并旋转 180°，见 §10。
2. **与 WPS 非像素级一致**：完整 Writer 引擎，但行距/字体度量有差；本机没有 Word。没有证据表明“每页内容与 Word 完全一致”。
3. **应用内默认程序注册在 DSH 低完整性宿主失败**：已经通过正常权限同模块注册 + 用户 Settings 确认走通；但不能说 app 按钮在此宿主直接成功。正常桌面启动（非 low IL）未复测。
4. **保存是 LibreOffice 重写**：确认过丢失少量 docx 部件（stylesWithEffects、thumbnail）；宏、复杂域、ActiveX、修订等更高级对象可能无法完整保留。首次保存前有确认；高级对象未做逐一测试。
5. **编辑/保存只在 2 页 probe 上验证**；5 页富样张（表格/图片/页眉页脚）没有编辑并保存后再比对。
6. 以下功能有实现但未逐项实测：拖放、Ctrl+Shift+S 另存为对话框、剪贴板复制/剪切/粘贴的端到端、未保存关闭提示、Ctrl+Y 键盘路径。
7. 双面 `E` 为空/O 为空边界已在修复后实测通过（事件层，见 §10.3）；离线/错误打印机的拒绝仅在代码里做了检查（但已实际看到 MS PDF Access Denied 错误确实会弹 toast，不假装成功）。
8. 选区颜色/字号变化后的选区重放按坐标，可能少一两个字；无选区颜色输入的前导空格被 HTML 折叠。
9. PDF 只读浏览 5 页样张已逐页 verified；24 页大样本的旧页图错位是已修复的映射 bug，修复后未重新逐页核对该 24 页文件。
10. .docx 的 missingFonts 提示可能来自模板中未实际使用的 Courier（python-docx 默认样式），这是假阳性；有真缺字体时会警示。
11. 虚拟打印机“导出为WPS PDF”报 3003（不支持 GDI）；Microsoft Print to PDF 会对每趟显示驱动另存窗口，文件名与退出需用户。
12. 本机 Electron 必须带 --no-sandbox（不带时 exit -2147483645），本机注册命令与 start.cmd 带此参数；普通 Windows 环境不应依赖该参数。

## 10. 双面修复记录（22:00–22:25；最终 PASS）

### 10.1 初版现象（保留历史）
5 页全选、duplex=true、copies=1：第一趟奇数升序 [1,3,5] 正常；等队列消失→弹窗→用户点继续后，第二趟偶数降序 [4,2]。用户第一次选“1/空白，3/2，5/4”，随后更正为“是1/空白，2/倒着的3,4/倒着的5”，等价于纸张：1 的背面空白，2 与 3 同一张，4 与 5 同一张，3、5 的文字倒置；用户补充 WPS 同样的固定翻纸曾 1↔2 正确。该轮判 FAIL，不能算通过。

### 10.2 根因与修复
- 翻纸后，出纸堆最上面的第 5 页先被送纸（奇数第一面升序打印后出纸堆自顶向下为 5,3,1）。第二趟若直接按 [4,2] 发，就配成 5←4、3←2、1←空白，并且背面内容上下倒置，完全符合用户报告。
- `src/lib/duplex-plan.js` 导出 `buildDuplexBackPlan(oddAsc, evenDesc)`：逆序遍历已选奇数（堆叠从上到下）；若 o+1 在待打的 even 集合中就放 o+1，否则放 0 作为空白对齐页；剩余偶数按降序补尾。实测：5 页全选→[0,4,2]；6 页→[6,4,2]；范围 1-3,5→[0,0,2]；仅 1,3→[4,2]；仅 1,5→[0,2,4]；仅偶数→[4,2]。单元测试 `.tmp-test/test-duplex-plan.js`。
- `src/main.js`：用 pngjs 生成全白 RGBA PNG 当作 0 页（与该作业首个 prepared 页面同尺寸），`doPass(..., rotate180=true)` 只在偶数第二趟设置 rotate180；`ask-continue` 带 `blankCount`；`src/lib/print-service.js` 将该标志写入 spec；`src/print/ZhixuPrint.cs` 的 PageSpec 加 `rotate180`，并在 `Image.FromFile` 后执行 `img.RotateFlip(RotateFlipType.Rotate180FlipNone)`。`build.cmd` 重新编译 `bin\ZhixuPrint.exe`（10240 B，22:12）。
- 弹窗主文案仍逐字不变，状态行加“并自动补 N 张空白对齐页，使每张纸正面与背面的页码连续。”；打印面板双面提示也改述了“按物理出纸堆叠对齐”。截图 `docs/screenshots/22-duplex-fixed-continue.png`、`23-duplex-fixed-range-copies2-continue1.png`。
- **对原“偶数降序 E”的偏离：** 5 页时第二趟实际发送 [空白,4,2] 而不是 [4,2]。第一面仍奇数升序，仍等第一趟 queue 消失再弹窗；修正是为了物理配对，已获用户实物确认。

### 10.3 修复后实测（用户人工翻纸）
- 全部页 · 双面 · 1 份：`docs/logs/print-events-8-duplex-fixed-all1.json`：pass odd [1,3,5] → job-done → ask（blankCount=1）→ pass even [0,4,2] → job-done。用户原话“已打完，顺序完全正确，顺序为第一面1/2,第二面3/4,第三面5/空白”；随后确认 2、4 背面文字“正立，方向和正面一致（通过）”。→ PASS。
- 范围 1-3,5 · 双面 · 份数 2：`docs/logs/print-events-9-duplex-fixed-range-copies2.json`：c1 odd [1,3,5] → ask（blankCount=2）→ even [0,0,2] → done；c2 odd [1,3,5] → ask → even [0,0,2] → done。用户确认“是的，两份都正确（通过）”。→ PASS。
- 修复后仍检查：`Get-PrintConfiguration HP` → DuplexingMode OneSided；HP 仍为默认，其余两台 false（见 §7 最终状态）。
- **边界专项（修复后，22:27）**：双面=True 只选第1页 → pass `[1]`（side odd）→ job-done，全程 `continueDialog.open` 未出现，toast 完成；`docs/logs/print-events-10-duplex-odd-only.json`。双面=True 只选第2页 → pass `[2]`（side even-only）→ job-done，全程无弹窗，toast 完成；`docs/logs/print-events-11-duplex-even-only.json`。→ E 为空不弹窗、O 为空直接打 E 均通过（事件层；未逐张请用户目视）。

## 11. WPS 同款文件图标（22:00 后）
- 图标来源：本机 WPS Office 12.1.0.30323 的 `office6\wpsofficeicon.dll` 的原生资源，WPS.Docx.6 的图标索引 37，KWPS.PDF.9 的索引 13；用 user32!PrivateExtractIcons 提取 16/32/48/64/128/256 帧到 `.tmp-test\wps-docx-*.png` / `wps-pdf-*.png`。目视为蓝色 W 文档图标与红色 P 的 PDF 图标（`docs/screenshots/20-wps-icon-docx.png` / `20-wps-icon-pdf.png`）。
- 打包为 `assets\docx.ico`（9589 B，sha256 943faec04e54f906562425369023b91a…）与 `assets\pdf.ico`（9052 B，sha256 84f50485a27a49915ddf5854b51da817…），由 `.tmp-test\make-wps-icons.py` 把各尺寸 PNG 帧装进 ICO。
- `src/lib/registry.js` 将 Zhixu.DOCX / Zhixu.PDF 的 `DefaultIcon` 分别指向这两个文件（ApplicationIcon 仍为 electron 图标，未改）；用正常权限 Node 重跑同一 registry 模块并调用 SHChangeNotify(SHCNE_ASSOCCHANGED)、ie4uinit.exe -show。
- 当时 .pdf 的 UserChoice 是 KWPS.PDF.9（WPS），所以 Explorer 里 PDF 仍显示 WPS 原图标；请用户在 Windows 设置把 .pdf 改回纸序后，再查 association:status：docx=Zhixu.DOCX，pdf=Zhixu.PDF，均 isOurs=true。Explorer 截图 `docs/screenshots/21-icons-after-pdf-restored.png` 中 .docx=蓝 W、.pdf=红 P，类型列“纸序 DOCX 文档”“纸序 PDF 文档”。→ 两种扩展的图标与关联均生效。
- 从 Windows 设置重新选择 .pdf 时 UserChoice 由系统写入，应用不写哈希。当前最终 UserChoice 两种均为纸序。

## 12. 证据文件索引

- 事件日志 `docs/logs/`：print-events-1 至 4、6、7、8（修复后全选双面 1 份）、9（修复后范围+双面+2份）、10（仅奇数边界）、11（仅偶数边界）、12（多份双面单次翻面，旧中间版）、13（多份双面每趟合并为1个连续作业）；final-printer-assoc-state.txt、final-state-after-fix.txt。
- 截图 `docs/screenshots/`：01–19 原始功能/对照，20 两枚 WPS同款图标源图，21 Explorer 中恢复 PDF 关联后的两枚图标，22–23 修复版继续弹窗，24 多份单次翻面继续弹窗（旧中间版），25 合并连续作业继续弹窗。
- 原始 app 的打印/对照数据在 `.tmp-test/`（sample-preview-1..5.png, wps-ref-1..5.png, mupdf-ref-1..5.png, switch-msprint-pdf-page2-final.pdf, 等）；非关键临时文件。

## 13. 后续修改：多份双面只翻纸 1 次（2026-12-31 22:31–22:40）

- 用户要求（m02124）：“现在进行下一个修改：让软件在打印多份时连续打印，即user只进行一次手动翻面”。
- 实现：src/main.js 在 duplex、O 和 E 都非空时，先把 1..N 份的所有 O 连续打完，再只发一次 waiting-flip / ask-continue（batch:true，copies，oddCount，evenCount，blankCount 总，blankPerCopy）。用户点“继续”后依次对 c=1..N 发 doPass(evenPlan,c,'even',true)，最后发 progress phase batch-done；renderer 改为在 batch-done 才关模态（之前 job-done 就关）。多份弹窗徽标“全部 N 份 · 仅需翻纸 1 次”，状态写明每份奇数页、每份偶数页、每份补空白数；index.html 的提示文字同步。仅奇/仅偶/单面分支未改。
- 实测：HP LaserJet Professional P1106，5 页样张，全部页，双面，copies=2。事件 docs/logs/print-events-12-duplex-batch2-single-flip.json：
  - pass odd c1 [1,3,5] → job-done → pass odd c2 [1,3,5] → job-done → waiting-flip → ask-continue（只此一次；batch=true，blankCount=2，blankPerCopy=1）
  - 用户按提示一次性取 6 张翻回并点“继续”
  - pass even c1 [0,4,2] → job-done → pass even c2 [0,4,2] → job-done → batch-done → printActive=false，continueDialog 关闭，无第二次弹窗。
- 用户先回复“6张打印完毕顺序正确”，随后对两份实物选择“两份都正确（通过）”（每份 1/2、3/4、5/空白，背面方向正立）。
- 截图 docs/screenshots/24-duplex-batch2-single-flip-continue.png；打印后 Get-PrintConfiguration HP 仍 OneSided，HP 仍系统默认，.docx/.pdf UserChoice 仍 Zhixu.DOCX/Zhixu.PDF（isOurs true）。
- 未在修改后重跑 1 份路径、取消和仅偶/仅奇边界；这些路径的先前结果见 §10.3。1 份、单面、仅奇/仅偶分支代码与本次共用的 doPass 相同，但本次“只翻一次”的实物确认对象仅是 5 页×2份。旧的 §10.3 “范围1-3,5+2份”是每份一弹窗版本；新的单次翻面替代其流程，两份页序结论由本节新实测取代。

## 14. 再改：多份双面每一趟合并为 1 份连续作业（2026-12-31 22:48–22:56）

- 用户要求：“你这还是把他拆成了两个任务分步执行，请你把他弄成在后台变成一整份，让他打的时候不要停”。上一版虽只翻一次纸，但每一份仍是独立的 PrintDocument/队列作业（5 页 × 2 份为 4 个 job），同一趟内还按份断开。
- 实现（src/main.js 的 doPass + repeatSeq）：duplex 且 odd/even 都有时，oddRun = odd 重复 copies 次，evenRun = evenPlan 重复 copies 次，各自只 await doPass 一次 ⇒ 每趟只有一次 PrintDocument / 一个队列作业（不是每份一个）。copies=1 序列不变；只奇/只偶时多份也各自合并为一份作业；单面多份同理。doPass 增加 merged 参数；进度/事件带 merged、pageCount、jobId、elapsedMs；documentName 带 ALL<n>。弹窗徽标仍“全部 N 份 · 仅需翻纸 1 次”，正文明确每趟是 1 份连续作业；index.html 提示和完成 toast 同步。
- 实测：HP LaserJet Professional P1106，5 页样张，全部页，双面，copies=2。事件 docs/logs/print-events-13-duplex-merged-job-copies2.json：
  - pass odd merged=true pageCount=6，pages [1,3,5,1,3,5] → job-done jobId=61 elapsedMs=25726 → waiting-flip → ask-continue token 759047d9168dcc4a（仅 1 次）。相比之下 §13 中间版此阶段有两个 pass / 两个 job-done。
  - 用户翻纸并点击继续 → pass even merged=true pageCount=6，pages [0,4,2,0,4,2] → job-done jobId=62 elapsedMs=25087 → batch-done → printActive=false。
  - 用户对实物确认：“两份都正确，而且中途没有停（通过）”——每份仍 1/2、3/4、5/空白，背面方向正立。
- 证据：docs/logs/print-events-13-duplex-merged-job-copies2.json；docs/screenshots/25-duplex-merged-job-continue.png。打印后 Get-PrintConfiguration HP=OneSided，HP Default=true，UserChoice .docx=Zhixu.DOCX / .pdf=Zhixu.PDF。
- 限制：本次只真机复测“全部页 × 2 份双面”；新改的多份单面合并、仅奇/仅偶多份合并没有重新实物测试；copies=1 双面仍沿用原序列未变。

## 15. 界面文字清理、字体警告可关闭、页面工具栏移到底部（用户 2026-12-31 23:59 请求，2027-01-01 00:07 实测）

- 用户原话：“把前三个的文字删掉，把第四个尾部加上一个叉使其可以被关掉并在每次新开一个文档时再显示出来，把第五个放到软件下方类似WPS，不要放在上方”。对应截图：①顶栏“本地文档 · 两趟双面”，②“全部 2 份合并为 1 份连续作业，”，③“仅需翻纸 1 次”，④字体警告条，⑤整条页码/文档名/缩放工具栏。
- 文案：删除 index.html 的 .brand-sub“本地文档 · 两趟双面”（含 CSS 规则）；空文档标题改为“纸序 · 本地文档阅读与打印”，欢迎语去掉“固定两趟”。简化 main.js 打印进度“正在打印第一面（奇数页）（共 6 页）…”、“打印完成。”、“第一面已打印，等待放入纸张…”、“第二面已打印完成。”；app.js 的批处理弹窗徽标只显示“全部 2 份”，状态为“已打印全部 2 份第一面（每份奇数页 3 页）。点击“继续”后将自动打印第二面（每份偶数页 2 页，倒序），并自动补 2 张空白对齐页（每份 1 张），使每张纸正面与背面的页码连续。”；去掉弹窗/提示里的“合并为 1 份连续作业”“仅需翻纸 1 次”等句子（打印的页序、批处理及单面强制逻辑没有改）。
- 字体警告：warningBar 内改为 span#warningText + button#warningClose（×，aria-label=关闭字体提示）。app.js 增加 warningDismissed；applyState 仅在 mf.length && !warningDismissed 时显示；点击 × 立即隐藏；openDocument 的 doc:open 成功后把 warningDismissed 复位 false，所以每次新开文档再次显示。实测：打开 5 页样张 warning hidden=false 且 X 可见；点击后 hidden=true / warningDismissed=true；同一文档再次 applyState 仍隐藏；重新 openDocument 同一文件后 hidden=false / warningDismissed=false（文案仍正确）。
- 工具栏：把整个 .viewerbar（上一页/页码输入/总页数、docName/kindBadge/dirtyBadge、缩小/缩放下拉/放大/适合宽度）从 #viewer 上方移到最后，顺序为 viewer → viewerbar → statusbar。实测 #viewerWrap 子元素顺序 ["viewer","viewerbar","statusbar"]，viewer 顶部 138.67 / 高 426，viewerbar 564.67 高 42.67，statusbar 607.33 高 28（innerHeight 635）。截图显示页码/文档名/缩放全在底部，编辑格式栏仍在上方。
- 验证方法：node --check src/main.js、src/renderer/app.js 通过；重启生产 main.js；openDocument(5 页样张) 正常，5 页就绪；打开打印设置确认新文案中无“合并”/“连续作业”/“翻纸 1 次”；用假 batch 事件调用 showContinueDialog 校对弹窗文本后关闭未发送打印。
- 截图：docs/screenshots/26-ui-after-text-toolbar-change.png（新 layout+带 X 警告）、27-ui-warning-closed.png（关闭后）、28-ui-continue-wording-after-cleanup.png（简化后弹窗）、29-ui-print-dialog-wording-after-cleanup.png（打印面板）。本轮是纯 UI 文案/DOM/状态修改，未再跑真机打印；既有打印验收见 §10–§14，代码路径没改。



## 16. 顶栏文件名居中、删除 DOCX/PDF 类型徽标（2027-01-01 00:25 请求，00:29 实测）

- 用户截图：第一张是底部文件名旁的“DOCX 可编辑”小徽标（原 #kindBadge），第二张是顶栏；原话：“删掉第一个，并把文件名放到第二个的中间”。
- 改动（仅 src/renderer/index.html、style.css、app.js）：
  - index.html 删除 #kindBadge 节点（DOCX 的“可编辑”和 PDF 的“只读”小徽标均不再显示）；把原 viewerbar 中 .doc-meta 里的 #docName、#dirtyBadge 移到 .topbar 里新建的 #docTitle.top-doc-title。
  - style.css：.topbar 加 position:relative；.top-doc-title 绝对水平垂直居中（left:50%; top:50%; translate(-50%,-50%)，浅色 15px 字体，max-width:36vw，pointer-events:none），dirtyBadge 改浅金色；删除 .doc-meta 与 .kind-badge 样式及 @media .doc-meta 规则；≤960px 时 .top-doc-title .doc-name 最大宽 170px。底部 viewerbar 只剩 page-nav 和靠右的 zoom-box。
  - app.js：ui 绑定去掉 kindBadge、新增 docTitle；无文档状态 ui.docTitle.hidden=true（不显示“—/未保存”占位），有文档时 hidden=false；删除原 kind 变量及 kindBadge 赋值。docName/dirtyBadge 原有事件绑定不受影响。
- 验证：node --check src/renderer/app.js 通过；Page.reload 等 renderer ready 后先在无文档界面确认 docTitle.hidden=true；再 openDocument(5 页样张) → docTitle.hidden=false，docName.textContent=“纸序双面打印验收样张.docx”，#kindBadge 不存在，docName.closest('#docTitle') 为真，viewerbar 不再包含它，document.body.innerText 不带“DOCX 可编辑”。window.innerWidth=1266，docName rect x=537.68..728.32、中心 633.00 与窗口中心 633 完全一致，高 22.5，top=16.75；与所有可见顶栏按钮的矩形无相交。无文档时欢迎页不出现顶部文件名占位。
- 截图：docs/screenshots/30-topbar-filename-centered-no-badge.png、31-welcome-topbar-title-hidden.png。本轮只改 DOM/CSS/绑定，无打印或编辑逻辑改动，未重跑真机打印。


## 17. 改名 HP printer fix、桌面快捷方式、简介（2027-01-01 00:44–00:51）

- 用户原话：“改名“HP printer fix”，帮软件改了，在桌面生成一个快捷方式，然后再生成一个简介”。
- 改名（只改显示名，不改内部标识）：对 src 的 6 个文件做 46 处“纸序”→“HP printer fix”替换，涵盖窗口标题、`document.title`、顶栏与欢迎页、默认程序文案、注册表显示名、日志前缀。`brand-mark` 从“纸”改为“HP”；`.brand-name` 改用 Segoe UI 21px，`.welcome-seal` 的字体也换为 Segoe UI（29px，字距 2px），并补齐中英文之间的空格。`package.json` 加 `productName: "HP printer fix"` 并更新 description。源码目录仍为 zhixu；ProgID 仍为 Zhixu.DOCX / Zhixu.PDF（保持现有 UserChoice 可用）。
- 注册表显示名（由普通权限 Node 调同一个 src/lib/registry.js）：FriendlyTypeName 改为“HP printer fix DOCX 文档”/“HP printer fix PDF 文档”；Capabilities 的 ApplicationName / ApplicationDescription 更新；RegisteredApplications 写入“HP printer fix”→“Software\Zhixu\Capabilities”，删除旧的“纸序”值（reg query 验证只剩新值）。不改 UserChoice；重启后 association:status 仍为 docx=Zhixu.DOCX、pdf=Zhixu.PDF 且 isOurs=true。
- 界面验证（Page.reload 后 + 重开 5 页样张）：document.title=“HP printer fix · 本地文档阅读与打印”，brand-name 文本=“HP printer fix”，brand-mark=“HP”；顶栏文件名保持居中（window=1266，中心 633.00），与顶栏按钮无相交；主窗口标题在重启后为“HP printer fix · 本地文档阅读与打印”。截图 32-hp-printer-fix-welcome.png、33-hp-printer-fix-doc-open.png。
- 桌面快捷方式：`C:\Users\Shadow\Desktop\HP printer fix.lnk`（2764 B；2027-01-01 00:48:50）。WScript.Shell 创建并回读：Target=...\zhixu\node_modules\electron\dist\electron.exe；Arguments=`--no-sandbox "C:\Users\Shadow\Documents\deepseek-harness\default-workspace\zhixu"`；WorkingDirectory=zhixu；Icon=electron.exe,0。清掉 ELECTRON_RUN_AS_NODE 后通过快捷方式实际启动，出现新窗口 pid 2964，标题“HP printer fix · 本地文档阅读与打印”；测试后关闭该窗口。桌面 Explorer 截图 35-desktop-shortcut.png；窗口截图 34-hp-printer-fix-shortcut-window.png；属性日志 docs/logs/rename-2027-01-01.txt。
- 新简介文件：`HP printer fix 简介.md`（一句话简介 + 为什么做它 + 实际效果）。README 首行与顶部加改名说明和快捷方式入口，历史验收正文仍保留旧名作为历史记录。
- 本轮不改打印/编辑逻辑，没有重跑真机打印。

## 18. 删除欢迎页标语（2027-01-01 00:54）

- 用户指出欢迎页“双击打开，按序打印。”并要求“删掉这个”。
- 已从 `src/renderer/index.html` 删除该 `<h1>`（含句号），并从 `style.css` 删除无用的 `.welcome h1` 规则。Page.reload 后 `#welcome h1` 数量为 0；`grep` 确认 src 内“双击打开/按序打印”为 0 处。
- 截图：docs/screenshots/36-welcome-heading-removed.png（HP printer fix 印章、简介一行、按钮与下注仍在，原标语已不见）。


## 19. 用户提供的应用图标（2027-01-01 01:24–01:45）

- 用户给来 1536×1536 图片（含右下角“即梦AI”水印）。为去水印，采用**裁去水印所在的底部带状区域并重新定圆心/加圆角透明遮罩**的确定性办法：取 (137,137)–(1397,1397) 的 1260×1260 方形，再以半径 300 的圆角遮罩保留透明角；没有用生成式补画。主体文案“HP printer fix”、打印机、文件、对勾均完整保留，预览中已无即梦水印。
- 产物：`assets/app-icon.png`（1024×1024 RGBA，sha256 前 16 位 91DF5134BDBF71F9）、`assets/app-icon-256.png`、`src/renderer/app-icon.png`（64，顶栏）、`assets/app-icon.ico`（43,006 B，sha256 前16位 1D926E3D8EC3CD9C）。
- 实际可被 Windows 快捷方式加载的最终 ico 是 **7 个 DIB 帧（16/20/24/32/40/48/64，32 bpp）**，结构与本机能显示的 `C:\Windows\System32\OneDrive.ico` 相同。中间失败的 PNG 压缩帧版本（WPF 可解码、但 Explorer 快捷方式显示空白页）已淘汰；最终 `assets/app-icon.ico` 已替换为可用的 DIB 版。
- 接入：`index.html` 顶栏 `.brand-mark` 改为 64px 新图标 `img`；`main.js` BrowserWindow `icon` 用 `assets/app-icon.ico`；`registry.js` 的 ApplicationIcon 用 app-icon.ico；**没有动** `.docx/.pdf` 文件类型图标（仍是 WPS 同款的 docx.ico / pdf.ico）。
- 桌面快捷方式 `HP printer fix.lnk`：直接引用深层长路径的 ico 时 Explorer 显出空白页（多次重开/重启 Explorer 后仍如此）；同一字节复制到短路径 `C:\Users\Shadow\HPprinterfix.ico` 并把 IconLocation 指到它后，图标正常显示。现在快捷方式的 IconLocation = `C:\Users\Shadow\HPprinterfix.ico,0`；临时测试快捷方式已删除。
- 验证截图：`docs/screenshots/37-app-icon-clean-preview.png`（去水印预览）、`38-app-icon-welcome-topbar.png`（欢迎页+新顶栏图标）、`39-app-icon-doc-open-topbar.png`（5页样张打开后顶栏）、`40-app-icon-desktop-shortcut.png`（桌面快捷方式显示新图标）。
- 若换机后快捷方式仍为 generic，请把 `assets/app-icon.ico` 复制到短路径（如 `C:\Users\<你>\HPprinterfix.ico`）再把快捷方式的 IconLocation 指到该短路径。


## 20. WPS 风格多文档标签栏（2027-01-01 01:55–02:10，用户新需求）

- 用户原话（m02901）：“做一个和WPS一样的打开多个文件之后在应用上方有一个任务栏可以直接选择当前查看哪一个文件”。
- 实现（未动原有打印/编辑逻辑）：
  - 主进程改为多文档 docs[] + activeTabId（每标签独立 DocSession、snap/undo、needsReset）；stateObject() 返回 tabs[]（id/name/path/kind/dirty）与 activeTabId；doc:open 对已打开路径复用标签；新增 doc:switch-tab、doc:close-tab；dialog:open 用 multiSelections 返回 path+paths；app:force-close 关全部 session。
  - 渲染器新增 #docTabs 横向标签栏（位于顶栏与格式栏之间、文件名保持顶栏正中）：标签名、DOCX/PDF 小标、未保存橙点、×、＋；每标签独立记住 zoom/currentPage/scrollTop、warning dismissed 与保存确认状态（tabViews）。
  - 支持点击标签、Ctrl+Tab / Ctrl+Shift+Tab 循环、Ctrl+W 关闭当前标签、多选对话框/拖入多个文件；关闭有未保存修改的标签会先切到该标签并询问 取消/不保存并关闭/保存并关闭；关闭窗口会逐个处理 dirty 标签（本轮测到 dirty 提示的取消）。打印中（printActive）禁止切换。
- 实测（生产 main 重启，CDP 9222；5 页中英文 docx + 5 页 pdf）：
  - 空→打开 docx：1 个标签；再打开 pdf：标签栏出现两项、active 为 PDF、顶栏文件名同步为 PDF。截图 42/43。
  - 切到 tab1 → setZoom(75) → goPage(3)；切到 tab2（此前 zoom125/page2）→ 再切回；分别恢复 75/3/scrollTop1752 与 125/2/scrollTop1444、pageInput 5 页与 5 页一致。截图 44。注：主进程 IPC 队列串行，刚切完标签后立即操作可能排在前一标签的页面渲染后面，需短暂等待（实测 polling 214/217ms）；这不是切换失败。
  - 未保存：用 IPC doc:type-text 插入 X 并 applyState；标签出现橙点、顶栏“• 未保存”。点该标签 × 弹出“当前文档有未保存的修改”三按钮；取消后标签仍在，dirty=true；再点 × 选“不保存并关闭”→ 标签删除、回到另一标签（原文件未保存、未损坏）。点不活动且有未保存修改的标签 × 会先切到该标签再询问；取消/丢弃路径均实测。截图 45。
  - 关闭最后一个标签 → 回到欢迎页、标签栏隐藏、顶栏文件名隐藏（截图46）。多路径 requestOpenPaths([docx,pdf]) 一次开两标签；Ctrl+Tab 从 pdf 切到 docx，Ctrl+W 关闭当前 docx；打开当前相同 pdf 时复用原标签并提示“已在当前标签页中打开”（未新增重复标签）。
  - printActive=true 时点击另一标签被拒绝并提示“正在打印，暂不能切换标签页。”；设回 false 后切换成功。dirty 标签切走再切回 dirty/canUndo 保留，正文仍以 X 开头。窗口关闭：调用 handleRequestClose() 弹出 dirty 提示（截图47，closingPromptOpen=true），点取消后窗口留、closingPromptOpen 复位。
  - 测试后已选中“不保存并关闭”丢弃测试编辑，原 test-files docx 未写入；当前只留一个 clean PDF 标签。
- 未逐项实测/限制：系统文件选择对话框中的多选（代码设 multiSelections，未用真实点击）；多文件拖放（代码支持）；多个 dirty 标签连续保存的完整流程；未实现标签拖拽排序/右键菜单。以上仅在 ACCEPTANCE 记“代码/事件覆盖”，不称已实测。


## 21. 白底黑字配色调整（2027-01-01 02:12 用户要求）

- 用户要求：删去软件内应用图标；中间字由红改黑且不倾斜；上方背景改亮白、字黑色；下方背景改 WPS 类稍深白色。
- 已改 src/renderer/index.html：删除顶栏 <span class="brand-mark"><img ...></span>（仅软件内顶栏；系统窗口图标与桌面快捷方式图标未动，.docx/.pdf 的文件图标也未动）。
- 已改 style.css：.topbar 由深蓝渐变改为 #ffffff、文字 #111111、底边浅灰线；顶栏按钮文字 #111、hover/分隔线配色同步；顶栏文件名/未保存标记黑色；formatbar 白底、标签/提示文字改黑；welcome 背景改 #f0f2f4（去掉蓝灰装饰纹），.welcome-seal 黑字黑边、去掉 rotate(-3deg) 与红色内描边、正放；viewer 背景 #eef0f2，标签栏/底部 viewerbar/statusbar 改中性浅灰（WPS 风格略深白）；--bg 改 #f0f2f4。
- 实测（重启生产 main 后 CDP）：document 无 .brand-mark；.welcome-seal computed color rgb(17,17,17)、transform none；.topbar background rgb(255,255,255)、color rgb(17,17,17)；body background rgb(240,242,244)。欢迎页与打开 5 页样张均截图复核；打开后 viewer bg rgb(238,240,242)、顶栏文件名颜色 rgb(17,17,17)、文件名仍严格居中（center 633 / 1266，与品牌/按钮无重叠）。截图 docs/screenshots/49-restyle-white-top-welcome.png、50-restyle-white-top-doc-open.png。
- 本轮只改配色、欢迎页印章字样式与移除顶栏图标，没有改功能；未重跑打印。旧 §19 所述“顶栏图标”已被本节要求的移除替代。


## 22. D 盘打包与 GitHub 开源（2027-01-01 02:27–02:42）

- **D 盘可运行包**：`D:\HP printer fix`，共 578,775,525 字节；包含 `src/`、`docs/`、`assets/`、`bin/`、`test-files/`、`node_modules/`（含 Electron 与 LibreOffice kit 引擎，可离线运行）、`start.cmd` 等。复制时排除了 `.tmp-test`、`.runtime-temp` 和渲染缓存目录。用该包的 `start.cmd` 带 `--remote-debugging-port=9224` 打开 `D:\HP printer fix\test-files\纸序双面打印验收样张.docx`：窗口 title 正确，CDP 显示 location 为 `file:///D:/HP%20printer%20fix/src/renderer/index.html`，appState.meta.pageCount=5，页图 naturalHeight=1796（真实五页渲染成功）。
- **GitHub 仓库**：https://github.com/ShadowStorm003007001/HP-printer-fix ，Public，默认分支 `main`，描述为“Windows 11 本地 DOCX/PDF 阅读、编辑与应用内两趟双面打印；HP LaserJet P1106 手动双面修复。”。首次提交 `8d20060`（104 files, 6666 insertions）：源码、测试样张、验收文档与截图、图标、MIT LICENSE、THIRD_PARTY_NOTICES.md、.gitignore。未上传 node_modules 和 `.tmp-test`。GitHub API 200 检查 `private=false`、`default_branch=main`，root contents 列出 README/ACCEPTANCE/LICENSE/src/assets/docs 等，raw README 可读。浏览器改从仓库 README URL 硬导航后截图 51 确认文件列表存在。
- **认证**：使用 Git Credential Manager（系统 credential.helper=manager）的浏览器 OAuth，Edge 中已登录 GitHub 账号 ShadowStorm003007001。授权页经用户保存的 GitHub 密码自动填充并确认（未读取或输出密码明文），GCM 显示 Authentication Succeeded。首次 push 在 OAuth 后卡住已取消重试；第二次 OAuth（浏览器已记住授权）后 push 完成：`main -> origin/main`、`branch main set up to track origin/main`。
- **开源文件**：新增 MIT LICENSE（Copyright 2027 ShadowStorm003007001）、THIRD_PARTY_NOTICES.md、.gitignore；README 顶部加仓库与许可证链接，package.json 加 repository/homepage 字段。D 盘文件夹同时也是 git 工作区，已设置 local user.name=ShadowStorm003007001 / user.email=874590351@qq.com。
- **证据**：`docs/screenshots/51-github-public-repo-after-push.png`（GitHub 仓库首页：分支 main、1 Branch、1 Commit、文件与目录、Public、MIT license、README）。


## 23. 单实例：外部打开新文档 → 追加为现有窗口的新标签（2027-01-01 11:45）

- 用户要求：打开新文档时，自动跟在应用内上方任务栏的前一个文档后，不再新开一个应用。
- 实现：`src/main.js` 在 `app.setPath(userData)` 之后调用 `app.requestSingleInstanceLock()`。未拿到锁的进程直接 `app.quit()`（不运行 whenReady/createWindow）；首实例监听 `second-instance`，用 `findFileArg(argv, workingDirectory)` 解析相对/绝对 .docx/.pdf 路径，恢复并聚焦现有窗口，再向渲染器发送 `app:open-external`。渲染器原有监听调用 `requestOpenPaths → openDocument` 的既有新标签路径：`docs.push(...)`，所以新文档排在当前所有标签之后并设为活动标签（不是复用旧窗口单文档，也不是新开窗口）。
- 实测（生产 `src/main.js`，`--no-sandbox --remote-debugging-port=9222`，主进程 pid 2944）：先在已有窗口打开 5 页 DOCX → tab1；用第二个 Electron 进程带 5 页 PDF 路径启动 → 次进程 `WaitForExit=True, exitcode=0`，只有一个主窗口（pid 2944 且变前台），`appState.tabs=[纸序双面打印验收样张.docx, 纸序双面打印验收样张.pdf]`、active=tab-2、pageCount=5。再用第二进程带 `.tmp-test\新文档.docx` → tabs 依次为 `[纸序双面打印验收样张.docx, 纸序双面打印验收样张.pdf, 新文档.docx]`、active=tab-3、pageCount=5，仍只有一个窗口/同一组 Electron 进程。
- 证据：`docs/screenshots/52-single-instance-new-document-new-tab.png`（2 标签）、`53-single-instance-three-tabs-appended.png`（3 标签）。
- 说明：旧版本曾因本机 `app.getPath(userData)` 崩溃而临时移除单实例锁；把 userData 设到自定义目录后，`requestSingleInstanceLock()` 在本机正常，本轮已恢复并实测。未重跑打印/编辑（未改这些代码）。


## 24. 打开文档不再全屏遮罩、标签内载入、全部页面一次载完（2027-01-01 11:45–12:05，用户 m03462）

- 用户原话：“打开新文件时的提示弹窗不要占据整个应用，类似WPS，只在那一个任务框里加载，不影响其他文档的阅读，并且一次性把所有页面加载出来，不要翻到下面下面还没加载出来”。
- 实现：
  - `src/main.js`：`openPath` 在 `await candidate.init()` 之后、加入 docs 之前检查 `printInProgress`（若正在打印则关闭 candidate 并报“正在打印，完成或取消当前打印后再打开别的文档。”）；IPC `doc:open` 改为 `wrap(..., false)`，不进入全局串行 jobs 队列，后台初始化不再阻塞旧文档的翻页、切换等队列操作。其余 doc IPC 仍由原队列串行。
  - `src/renderer/app.js`：新增 `openingTabs`、`openingSeq`、`pageLoadToken`、`pageLoadBusyTabId`、`openChain`；重写 `renderTabs`，在所有 tabs 后面渲染 `.doc-tab.doc-tab-opening` 占位（名字、DOCX/PDF、`打开中…`、aria-busy，无关闭按钮），并在活动标签上显示 `doc-tab-progress` 的“载入中…”。`openDocument` 不再 showLoading/hideLoading，不再设 app.inert；开头 addOpeningTab，成功后 removeOpeningTab→若打开的这段时间里用户仍停留在旧 tab 则再次 captureActiveTabView（保留用户刚翻到的页面）→adoptTabState→toast→await startAllPagesLoad→updateCurrentPage；失败时移除占位并 showOpError。
  - `requestOpenPaths` 改用独立 `openChain` 串行（每项前等 opChain）；startup-file 改走 requestOpenPaths。`ensurePage` 改为可 await 的 async 单飞函数（`pendingPromise` 去重，load 事件后才算完成）；`rebuildPages` 的 po 增加 pendingPromise 并在 rAF 后 scheduleRefresh(0)；`scheduleRefresh` 现在调用 refreshVisiblePages()+startAllPagesLoad()；新增 `startAllPagesLoad`：以 token/version/tabId 保护、按从第1页到最后一页顺序 await ensurePage 全部页，期间当前标签显示“载入中…”，完成（或 token 过期）后清 busy。切标签、缩放、编辑/保存重开等令版本或 pageEls 变时，旧代次自动停止，新代次重新载全部页。
  - `src/renderer/style.css` 追加 `.doc-tab-opening`（虚线边、浅底、默认光标）、`.doc-tab-progress`（小号棕字）。
- 实测（生产 main 重启后 CDP 9222，5 页中文 DOCX / 5 页 PDF / 24 页《文档排版样本册》PDF）：
  - 欢迎页：loading.hidden=true；app.inert=false。
  - await openDocument(DOCX)：全程无全屏 loading；完成后 pageEls 5 页 hasImage 全 true、5 张 .page img naturalHeight 全 1796、无可见 placeholder；耗时约 13.9 秒（全页预载计入打开等待）。
  - 再从 tab1 打开 5 页 PDF：调用后 6ms 即观测到 `.doc-tab-opening` 文本“纸序双面打印验收样张.pdf / PDF / 打开中…”，loading.hidden=true、app.inert=false、active 仍为 tab1；此时 goPage(3) 立即生效，旧 DOCX 正常显示第3页（截图54、55）；打开完成后 tabs=2、active=tab2、5 页 img naturalHeight 全 2339、无占位。
  - 再打开 24 页《文档排版样本册》PDF：约 10.5 秒完成全页预载；pageCount=24、pageEls 24 页 hasImage 全 true、24 张 img naturalHeight 全 2339、不可见 placeholder 0；此前未滚动到第2页以下（截图56）。切到 tab1 后其5页也全 loaded；切回24页标签并 setZoom(50)→全24页再次 loaded，setZoom(100)→全24页 loaded。
  - 打开期间仍可切换其他已打开标签：打开新文档占位出现后点击 tab2，active 立即变 tab2（opening 占位仍保持、loading.hidden=true）；该次打开完成后新标签（tab-5）按原逻辑成为 active，4 tabs，busy=null，全页 loaded。
  - 视图重捕获：从24页标签 page1开始打开新文档，占位出现后在旧标签 goPage(5)；打开完成后切回该旧标签，currentPage=5、pageInput=5、zoom50，24页仍全部 loaded（修复了“打开期间旧文档翻页被丢弃”的边角）。
- 剩余限制/未测：全页 raster 解码按页串行，打开/缩放/切换后的“载入中…”阶段仍需数秒（5页 docx 约13.9s、24页 PDF 约10.5s；因机器/字体/缓存而异），期间旧文档仍可读；未单独测“打开期间编辑并保存旧文档”的并发组合。标签内“载入中…”出现在 doc:open 返回之后的全页渲染阶段，引擎初始化阶段由“打开中…”占位标签表示。
- 证据：docs/screenshots/54-per-tab-opening-placeholder.png、55-old-doc-navigation-during-open.png、56-all-24-pages-loaded.png、57-five-page-pdf-all-loaded.png。

## 25. 性能专项：文档打开 → 全页就绪（2027-01-01，subagent 独立审计）

- 用户 m03630 要求：开子智能体做功能不变的性能优化（目标 100×，至少 10×），另一独立子智能体审计，有问题回传改动者循环，使用 git 防改崩。随后用户 m04010 表示可以优化到 8 倍就差不多；本条保留原始 10× 门槛结果与按 8× 放宽口径的如实说明。
- 分支过程：基线 main 7701f78 → perf/speed-10x 支线提交 bcc7730（perf harness）、b56d905（可选 PyMuPDF 加速器）、53a052d（fallback hang / print cache 隔离）、dee6ca2（deferred editor + 并行全页加载）、706321a（文档/依赖声明）、8bcf320（missingFonts 推送 + 编辑优先队列/stale 防护）、a3ef4a5（deferred editor 失败回退标准 editor）、5e7265f（waitForEditor）、merge commit e87c5aa。auditor 只读，从不修改仓库；基线为独立 worktree perf-baseline（7701f78）。
- 实现摘要：可选 src/lib/fitz_sidecar.py + src/lib/fitz-accel.js 使用系统 Python + PyMuPDF（最多6 worker）渲染 PDF 200dpi / DOCX 临时 PDF 快照显示位图（尺寸与 baseline 一致：docx 1270×1796、pdf 1654×2339）；DOCX 的 Writer editor 延迟后台打开、自动等待即可编辑；add `doc:meta-updated` 到 missingFonts 显示；doc:render-page 带 stateVersion stale 检查、编辑类 IPC 优先；页面 Promise.all 并行请求；deferred editor 失败或页数不符时降级 initDocxStandard；屏幕 pageRenderCache 与 editorPageCache（打印）隔离；打印未改（kit 300dpi）。可选依赖不在 npm 中，未装则走原路；ZHIXU_DISABLE_FITZ=1 / ZHIXU_FITZ_PYTHON / ZHIXU_FITZ_WORKERS 可调。
- 最终官方基准（auditor，n=3，fresh Electron/fresh ZHIXU_USER_DATA，t0=renderer performance.now 后同步 openDocument；终点 DOM 全部 .page-img loaded、无可见 placeholder、无 opening/progress、loading.hidden=true；9/9 run ok、console errors 0）：docx5 13791.1→1969.1ms（7.00×，单项<10×）；pdf24 11957.7→705.9ms（16.94×）；pdf5 2816.3→163.1ms（17.27×）；等权聚合 28565.1→2838.1ms = 10.06×（门槛 2856.51ms，余量 18.41ms，仅 0.64%）。最坏配对（baseline 最快和/final 最慢和）9.75×，所以只能称“三场景等权聚合边缘 10.06×”，不能称每个场景都≥10×、稳定≥10×，更未达 100×。按 m04010 放宽的 8× 口径，聚合已超过 8×，但 DOCX5 单项 7.00× 仍低于 8×。
- 启动/外围代价：readyMs 中位约 1141→1615（docx 场景）、1090→1569、1104→1641，即 +0.5s；含启动/连接 totalMs 15751→4673（3.37×）、13767→3358（4.10×）、4909→2765（1.78×）——10× 仅指指定 t0→全页就绪窗口，不是总启动时间。
- 审计发现并修复的 3 个 blocker（均独立复验关闭）：(1) 延迟 editor 就绪后 missingFonts 提示丢失 → doc:meta-updated 自动 push，readiness 后约 0.8s 黄条出现（比全页就绪稍晚，非阻断残余）；(2) immediate select→Bold→undo→redo 中旧 epoch 5 个 render 请求阻塞队列，redoMs 13702.4→1532.9（baseline 3788.3，快2.47×；undo/redo 后仍有约10.9s 的 busy 重载尾巴，baseline 同样存在）→ priority queue + stateVersion stale 拦截；(3) fault-injected deferred editor open 失败时 originally 无真实 fallback；a3ef4a5 回退标准 editor 后页面空白（this.editor.revision null）→ 5e7265f waitForEditor 后 15.2s 打开、5页 loaded、editable、warning、selectAll、Bold、save 全 OK、console 0。正常快路径与 convert-fail 回退对照也通过。
- 功能回归：auditor 的 functional-final 56/58，fatalError=null，console 0；剩余2项为 undo/redo 后严格HTML字符串不等，baseline 同样 fail（text 相同、bold tag 已恢复），判为既有 Writer 序列化差异非新回归；其余含多标签/编辑/撤销/保存/备份/打印设置均通过。全页 fidelity 未全跑：仅 PDF5 第1页 PDFium vs MuPDF 做过对照（meanAbs 0.2835/255，SSIM 0.9837，>64 差异0.128%，仅文字边缘AA）；>24页DOCX未实测；未做真实打印（打印代码未改）。
- 证据：docs/PERFORMANCE.md（auditor REPORT.md 全文）、docs/perf-evidence/{baseline,optimized-final,compare-optimized-final,functional-final,deferred-final-warning,deferred-final-imm1..3,fallback-rereview-fixed}.json；仓库外 perf-audit/REPORT.md 与 perf-audit/results 原件。测试：tests/perf/bench.mjs、tests/perf/profile.mjs、tests/perf/results。


## 26. 横向 / 竖向独立无限缩放 + 页面内文档自动适配（2027-01-01 14:38–14:46）

- 用户要求：“应用的页面无法一直横向压缩或竖向压缩，把他改成可以无限制横向和竖向放大或缩小”，并补充“同时页面内的文档自动适配”。
- 实现：
  - src/renderer/index.html：缩放区新增“横向”输入框 #zoomX 与“竖向”输入框 #zoomY（type=number step=any，无数值 min/max）。
  - src/renderer/app.js：新增第二轴向 zoomY（原有的 zoom 作为横向轴）。setZoomAxes(zx,zy) 只拒绝空值、NaN、0、负数；不再像旧 setZoom 一样 clamp 30–300。横向/竖向分别独立参与 rebuildPages 的 width/height：width=page.width×zoom/100，height=page.height×zoomY/100。缩放选择框在两轴相等时正常显示百分比，两轴不等时显示“自定义”；状态栏显示“横向 60% · 竖向 140%”。Ctrl+加/减、按钮 +/- 与“适合宽度”继续可用：两轴相等时按原预设/按宽；两轴不等时 +/- 同倍率作用于两轴；Ctrl+0 两轴归 100%。输入 0/空/负/非数字显示 toast 并回滚到当前值。tabViews 与 localStorage 同时保存 zoom 与 zoomY，切换标签保持各标签独立的横竖向比例。
  - src/renderer/style.css：新增缩放输入框布局，并把 .page-img 的 object-fit 从 contain 改为 fill：当横竖比例被手动拉伸/压扁时，该页的文档图像会随页面宽高自动铺满（不再因等比 contain 留白）；页面命中/选区仍用相对坐标，选区 overlay 的线宽按 zoomY 换算，文本格式读取正常。
- 本机实测（Electron CDP，5 页验收 DOCX，100% 时页面 793.73×1122.53px）：
  - 输入横向 50 / 竖向 200 → 页面 396.87×2245.07px，状态栏“横向 50% · 竖向 200%”，object-fit 计算为 fill，5 张页图全部 hasImage。
  - 输入 400/400 → 3174.93×4490.13px（越过旧的 300% 上限）；输入 8/8 → 63.5×89.8px（越过旧的 30% 下限）；均无报错。
  - 输入 0 → toast“横向、竖向缩放百分比必须为大于 0 的数字。”，字段与比例回滚（随后其它轴输入仍可单独生效）。
  - 50×200 时点放大按钮 → 62.5×250；再点缩小 → 50×200（等比倍率作用于两轴）。300% 后再放大 → 375%。Ctrl+0 → 100/100。适合宽度 → 148/148（viewer.clientWidth=1251）。
  - 多标签：DOCX 设 50×200，打开 PDF 后设 80×120；点击来回切换标签分别恢复 50×200 与 80×120，状态栏与输入框一致。
  - 非等比下页面内文档随页面自动拉伸：设 60×140 并跳第2页后截图可见整页文字随页面压窄/拉高（非等比留白不存在）；在拉伸页上拖选得到“已选择 14 字：一页用来检查中英文混排、字号”，字号 10、宋体，1 个 selection-overlay 正常跟随（截图58、59）。
- 限制：只要求输入为有限且 >0 的数值；超大百分比会令页面尺寸/内存急剧增大，极端值可能卡顿（未设人为上限）。屏幕位图按 max(zoom,zoomY) 取清晰度，pw 仍封顶 2400px、主进程上限 4096px；超过后是 CSS 放大，可能变糊。打印位图与打印页序完全未改。
- 证据：docs/screenshots/58-independent-zoom-60x140.png、59-independent-zoom-selection-60x140.png。

## 27. 应用窗口本身可自由横 / 纵向缩放（2027-01-01 15:00–15:06，用户 m04138 澄清）
- 用户 m04138：“你理解错我意思了，我指的是应用的窗口的横向和纵向，但是上面这个改动挺好的，不用删，如果还不理解意思，可以问我”。理解为：上一轮 m04046 的“无限横向/竖向”是指应用窗口可以任意拖窄、拖矮（以及放大），而不是文档页面缩放；§26 的页面独立缩放保留不动。此前的 minWidth:900, minHeight:600 确实会把窗口夹在最少 900×600 外框（实测 window.resizeTo(500,400) 后 innerWidth=886、innerHeight=564；外层最小 900×600）。
- 修改：
  - src/main.js createWindow 的 BrowserWindow 参数 minWidth:900,minHeight:600 → minWidth:1,minHeight:1；没有设置宽高比锁定/最大尺寸。默认窗口 1280×820，用户可自由拖拽窗口边缘。
  - src/renderer/style.css 追加窄窗（max-width:880px）响应规则：顶栏允许换行、顶部操作按钮可换行；隐藏居中文件标题（标签栏仍有文件名）；隐藏竖直分隔线/弹性占位；格式栏与底部查看器栏换行并缩紧；状态栏换行；页面内边距缩小；欢迎页随宽度收紧。在 500–880 宽的窗口下按钮不再被横向裁掉。
- 实测（CDP 读 window.innerWidth/innerHeight，窗口尺寸由 window.resizeTo 驱动）：
  - 改前：1266×635 的窗口 request 500×400 → 仍被夹为 886×564（900×600 外框）。
  - 改后重启：1266×635 → 500×400 ⇒ 486×363；300×200 ⇒ 286×163；160×120 ⇒ 146×83；100×100 ⇒ 120×63（此时已到 Windows 自身的最小窗口轨道限制，应用的 min 已是1）。
  - 窄窗 CSS 后（窗口500×400=inner 486×363）：topbar.scrollWidth=486=innerWidth，body scrollWidth=486；btnDefault x238.7–336.0、btnPrint x338–406.3 均在窗口内；顶栏换行高度约67.4px。打开 5页 DOCX 后 viewerbar/statusbar 的 scrollWidth 均=486，无横向溢出，页面区域 clientWidth=471（截图60、61）。
  - 300×200（inner 286×163）：topbar/formatbar 自动换行，topbar.scrollWidth=286=innerW、body scrollWidth=286，无横向溢出（截图62）。这种极小窗口的固定栏会占满高度、viewer.clientHeight=0；窗口不会报错崩溃，但需要把窗口拉大才能阅读正文（见限制）。
  - 放大：600×1000 ⇒ 586×635，2000×1000 ⇒ 1266×635（Windows 把窗口封顶到本屏工作区大小/物理屏幕，这是系统限制）；在这之前 300×200→600×1000 可正常恢复宽度并到屏幕最大高度；无应用自定义上限/长宽比锁定。
  - 旧 900×600 的限制已去除；应用现在能拖到 Windows 自身允许的最小外框约237×39（inner约120×63）。
- 说明/限制：应用不再设置人为最小窗口尺寸；绝对“任意”仍受 Windows 的最小窗口尺寸和当前显示器工作区限制。缩到300×200这样极小时，多行顶栏/格式栏把文档区域挤为0高；只是能继续缩放，不是仍然可读。顶部居中文件名只在width>880时显示，窄窗下由标签栏显示文件名及未保存点。文档页面缩放(§26)保持不变。
- 证据：docs/screenshots/60-window-500x400-welcome.png、61-window-500x400-document.png、62-window-300x200.png。


## 28. 打印准备（生成 300dpi 打印位图）提速 ≥3×（2027-01-01）

- **用户要求（m04222/m04227）**：再优化“生成打印任务”的速度至少 3 倍，并明确要求用子智能体。**m04311 约束**：只测“建立打印任务”，绝不能真的向打印机提交测试页。本轮所有程序化场景止于 DocSession.preparePrintImages 的 Promise 返回；未调 printStart/printPass/ZhixuPrint 或任何打印机 API，也没向 HP 队列提交作业。
- **流程**：在分支 perf/print-speed-3x（tag print-speed-baseline-e1c1709）上由 perf-optimizer 实现，perf-auditor 独立审计后 PASS；已 ff 合并到 main。候选 commit 27cc1c8；审计 REPORT 全文见 [docs/PRINT-PERFORMANCE.md](PRINT-PERFORMANCE.md)，原始结果在 docs/perf-print-evidence/。
- **改动面**：仅 src/lib/doc-service.js（+128）和 tests/perf/print-bench.mjs（新增）。preparePrintImages 在 fitz 加速器可用时走新快路径：PDF 直接用 PyMuPDF 300dpi 批量渲染；DOCX 用当前版本的有效 docxPdf（未编辑）或 editor.exportSnapshot→converter.convert→fitz 300dpi；旧 preparePrintImagesLegacy 仍在任何异常时自动回退；新增 printPageCache（key 含 revision，上限 24 项/96MB，reopenDocxBytes 清空）。main.js、duplex-plan.js、print-service.js 未改。
- **冷启动计时（新 Node 子进程+新 DocSession，n=3 中位，ms；只到 preparePrintImages 返回）**：

| 场景 | 初跑冻结基线 | 候选 27cc1c8 | 对初跑倍率 | 恢复重跑基线→候选 |
|---|---:|---:|---:|---:|
| docx5-all | 46349.081 | 157.207 | 294.83× | 46119.795→157.207 = 293.37× |
| docx5-range (1-3,5) | 36564.174 | 89.873 | 406.84× | 36690.322→89.873 = 408.25× |
| pdf5-all | 4984.754 | 115.181 | 43.28× | 4726.791→115.181 = 41.04× |
| pdf5-range (1-3,5) | 5385.316 | 85.197 | 63.21× | 3946.441→85.197 = 46.32× |
| pdf24-all | 22645.004 | 633.647 | 35.74× | 20691.326→633.647 = 32.65× |

  **5/5 场景通过 ≥3×**；等权中位和 115928.329→1081.105ms = 107.23×（恢复基线 103.76×）。连“最小 baseline rep ÷ 最大 candidate rep”的保守比也都 30× 以上。allValid=true，30/30 次调用、252 张 300dpi PNG、3 reps×cold/warm 哈希一致。
- **warm 不能算提速**：同 session 第二次调用时，DOCX warm 是 17.179→21.747ms（0.79×）、16.166→19.182ms（0.84×）——基线 editorPageCache 已命中，候选反而略慢；PDF warm 仍 36–61×。本轮 PASS 只按约定 cold 主判据，不把 warm DOCX 写成加速。
- **保真（审计独立复算）**：300dpi 尺寸不变：DOCX 实际 2480×3507（返回声明 2480×3508，原基线已有此差）、PDF 2481×3508；页数/页序/252 张 PNG 都正确。旧 300dpi vs 新：DOCX SSIM 平均 .97893/最差 .97053，PDF 平均 .99322/最差 .98506；DOCX 五页均整体左移 1px（平移对齐后 SSIM .9846–.9980），差异集中在字缘抗锯齿/字重微小变化；无缺行、未降 DPI。新打印图与当前 MuPDF 屏幕预览更像：docx5-all old→screen .98056 → new→screen .99222；pdf24-all .98073→.98400。审计判“可接受”，但明确不是逐像素相同，也未做 OCR。比较图：docs/perf-print-evidence/fidelity-docx-page2-old-vs-new-crop.png、fidelity-docx-page4-old-vs-new-crop.png 及 ×4 diff。
- **回退/编辑/回归**：ZHIXU_DISABLE_FITZ=1（5 场景）、fitz 模块为 null（2 场景）、运行期注入 fitz.render 失败（2 场景）均成功回退旧路径，allValid 且页 SHA 与基线一致（1 rep smoke）。SelectAll+Bold 后打印 modified 全≠原、undo 全==原、redo==modified，三类缓存正确失效。页序/duplex 规划与基线一致（252/252 page 匹配，含 backPlan [0,4,2] 等）。真 Electron UI 回归候选与 e1c 基线均 60 PASS/2 FAIL/62，失败同名同因（基线早已有的 undo/redo 严格 HTML 字符串差异，textMatches=true），console errors 0。未重新真的打印（遵用户 m04311）。
- **审计侧事故披露**：16:21 审计的 print-bench.js 无 --help 分支，误用 --help 跑了默认 baseline，覆盖了初跑 baseline.json/print-images/logs。初跑中位数已保存在 BASELINE.md §5；没有伪造旧 JSON；随后从 git archive e1c1709 的冷源重跑恢复 baseline.json（与初跑值略有差异，单独列出为“恢复重跑基线”），两套基线结论一致。详见 docs/PRINT-PERFORMANCE.md §6 与 docs/perf-print-evidence/BASELINE.md §9。
- **限制**：仅测给定 5 页/24 页样张与 5 场景；未覆盖其他字体/版式/异常磁盘和内存条件；保真为全页统计+最差两页目视，未 OCR；未进行实机打印复测（用户要求不真打）；warm DOCX 不快。

## 29. 全应用复查与安全修复（2027-01-01 17:30）

- 用户 m04496："再次检查整个软件，看看有没有可以优化的地方，开子智能体。" 已用三个只读复查子智能体：app-correctness-review（task-5，完成；报告见 docs/reviews/APP-CORRECTNESS-REVIEW.md）、app-ux-review（task-7，完成；docs/reviews/APP-UX-REVIEW.md）、app-perf-review（task-6，完成；docs/reviews/APP-PERF-REVIEW.md）。子智能体均未改仓库。
- Lead 在 main 上（基准 a7288ea）据发现修复 5 个文件：src/main.js、src/lib/print-service.js、src/renderer/app.js、src/renderer/index.html、src/renderer/style.css。node --check 全过，重启后用隔离 userData（ZHIXU_USER_DATA=.tmp-test-profile/userdata，避免与 perf 子智能体的测试实例冲突）实测。

### 已修并本轮实测
- **跨标签隐藏选区**：切换标签时 Writer 原生选区还在，旧 UI 已清空。captureActiveTabView 现在保存 selection.text/html 与 selectionAnchor；adoptTabState 的 applyState 后恢复选区并重绘 overlay/格式栏。实测：DOCX selectAll 1855 字（5 个整页 overlay）→ 开 5 页 PDF → 切回 tab1，selectionStatus 仍"已选择 1855 字…"、overlay=5、anchor=all、主进程 doc:selection 仍返回 1855 字。
- **窗口关闭未保存确认**：旧代码循环 askUnsaved 后未关闭已确认的 dirty tab（最多 100 次后退出）；现在点"不保存并退出"会 doc:close-tab(force:true)、清 tabViews、adopt 下一标签，然后继续/forceClose。实测：把 5 页 DOCX 替换成"X"（1 页，dirty）＋另开 PDF，调用 handleRequestClose，弹窗文案为"要保留这些修改吗？如果选择不保存，退出后修改会丢失。"、按钮 取消 / 不保存并退出 / 保存并退出；点击不保存并退出后约 1.5s 连接关闭，Electron 进程为 0（不再循环）。截图 65。修复后该确认单独走 askUnsaved('close')，标签关闭文案仍为关闭该标签页。
- **undo/redo 原子性**：先 await reopenFromSnapshot 成功，才 pop/push 栈；失败时尝试重回 before。实测：DOCX selectAll → type-text X → dirty=true、1 页 → doc:undo → dirty=false、5 页 → doc:redo → dirty=true、1 页、文本 "X" → 再 undo → dirty=false、5 页。原文件未写盘。
- **saveDoc 目标冲突**：另存到另一个已打开标签的路径现在拒绝并给出中文错误。实测打开原 DOCX + 一份 copy 标签（active 均为各自路径）后，从 copy 标签 doc:save 到原路径 → ok:false，error="目标文件已经在另一个标签页中打开：“纸序双面打印验收样张.docx”。请先关闭该标签页，或另存为其他文件名。"。
- **300px 窄窗缩放控件被裁**（UX #3）：在 @media(max-width:880) 加 .zoom-box flex-wrap/justify-content:flex-end/min-width:0/max-width:100%、.page-nav flex-wrap。实测 300×600 窗口：innerWidth 286，document scrollWidth 286（无横向溢出），zoomX rect x=93.6..155.6、zoomY x=203.3..265.3（宽62，均在窗口内），zoom-box 宽270 高60，viewer 高157；修前 UX 审查 zoomX/zoomY 在 278–449、被裁。注意 300×200 时顶栏+格式栏+提示栏仍会占满高度（viewer 高 0），需要拉大窗口才能阅读，这是小窗口物理空间限制，不宣称 300×200 可看。
- **其他已修（代码审阅+静态/单点检查，未逐一做完整 UI 复现）**：
  · src/main.js openPath：doc:open 不入 queue 但把 existing 激活、candidate init 后最终 commit 放回 enqueue 内并重查重复/printInProgress，失败 candidate.close，防排队编辑写入别的 tab 的 snap（高危）。
  · handleKey 用 keyCode=key&0x0fff 判断修改键（修 Shift+Enter 漏 dirty/undo）；print:decide 先验证 action 再清 pendingDecision；printPass 在 state.seen 但没有 state.gone 时抛"5分钟内未从队列消失…"（不再假成功）；ensurePage 等 img load 成功才 po.key=key（可重试）；openPrintDialog 不抢焦点；renderTabs 优先把最后一个 .doc-tab-opening 滚进视野；welcome chip/ docState 单面措辞改"每趟强制单面"/"每趟单面提交"，无文档 hint 改"请先打开 DOCX 或 PDF 文档。"
- **未修/仍存**：blankPageForPrint 混页尺寸共用 prepared[0] 空白 (correctness #11)；失败 toast 原样英文技术文本（"Input does not contain a PDF header." 等，UX #6）；Tab 键盘箭头/aria-invalid/assoc-yes CSS/openDocument 忽略 startAllPagesLoad 返回值等低危项；未重跑真实 HP 打印（用户 m04311 明确说只测生成打印任务速度，不要真的打印测试页）；跨标签排队并发修复仅按代码审阅，未做并发压力复现；打印 5 分钟超时新分支未用真实打印机等超时验证。
- **review 子智能体还报告的主要未改项**：print guard silent、拖放/多选不测、标签 roving keyboard 未实现等；详见两份报告。

- **app-perf-review 结论（仅报告，尚未实施这些性能改动）**：在 a7288ea 上指示性测得：编辑/撤销/重做后 5 页全量重新走 editor.render+PNG.sync.write 串行要 12.3–12.45s；主进程 jobQueue 非抢占使连续输入第 2/3 字 ack 2.54–2.56s；默认 6-worker fitz 池 idle private 2143MB，ZHIXU_FITZ_WORKERS=2 为 1027MB（−52%），但冷启动首次开 DOCX 的 warm 0.59–1.07s 与 convert 1.93–2.35s 串行（tSettled 4.01s）。建议 P0：编辑后走 snapshot→convert→fitz，并让整页预渲染可取消/延后；P1：worker 默认 2–3，warm 与 convert 并行。本轮已做的是上述正确性/UX修复，这些性能建议留待用户确认后再做。详见报告原文、results 和 logs。


## 30. 第二轮性能优化：编辑快照重建 / 连续输入让路 / fitz 内存与并行预热（2027-01-01 20:56–21:20）

- 用户 m04797 要求“你认为可以提升性能的都检查一遍，你认为可以实施的都做一遍，用子代理和Git”；m04811 明确“能不实际打印的就不要实际打印”。本轮全程未调用 printStart/printPass/ZhixuPrint/系统打印 API（仅 DocSession.preparePrintImages 内存/临时文件级验证）。
- 分支 perf/review-round2，基线 tag perf-review-baseline-e185b99 = e185b99；候选 ba2fd6f4c31bdff7c094aaa705f68eaba51d9511。提交：60a1e2e（fitz 默认 worker 6→2，getFitzAccelerator() 的 await 后移到 convert 之后以便与转换并行）、61c550b（编辑/撤销/重做后 editor.revision 失配时，exportSnapshot→convert→fitz 重建 docxPdf 并预取，失败按 revision 回退 editor.render）、f54ca1d（编辑意图后 invalidatePageImages 延迟 600ms，等输入空闲才重渲染；applyState version 变化才生效）、ba2fd6f（round2 基准脚本）。已 merge --no-ff 到 main，merge commit 22971e0。
- 独立审计（perf-auditor，n=3 fresh Electron/profile；结果 docs/perf-round2-evidence/results/baseline.json 与 candidate.json；报告 docs/PERF-ROUND2.md 与原 perf-round2-audit/REPORT.md）：
  · P0a 编辑后全页 settle-after-ack：12220.1–12329.4 → 2563.2–2726.2 ms（4.48–4.78×）；含 ack 的 total：type-1 12593.6→3094.2（4.07×）、type-2 12361.9→2776.3（4.45×）、undo-1 13779.4→4024.5（3.42×）、redo-1 13694.1→4021.2（3.41×）、undo-2 13638.1→4055.6（3.36×）、redo-2 13699.8→3999.1（3.43×）。ack 本身基本不变（type1 373.5→366.8，undo/redo 约 1450ms 两侧同量级），不是把工作藏到 ack 前。
  · P0b rapidtype：bAck 2535.1→219.1 ms（11.57×），cAck 2464.3→201 ms（12.26×），totalToSettled 17827.3→3757.6 ms（4.74×）；aAck 339→362.5（无改善、区间重叠）。
  · P1 内存：idle private 2142.5→1026.9MB（−52.1%），WS 751.6→532.3MB（−29.2%），进程 12→8；reopen/reclose 3 次稳定无增长。附带：open docx resolve 3576.8→1973.4（1.81×）、startup doc tReady 1078→685、tSettled 5170→2815（1.84×）、close 1466.3→1159.8；pdf24 open 948.5→986.5（+4.0%，小幅同量级回退）。
  · 全部 30 个正式 run consoleErrors 为空；严格 settle 校验（每页 naturalWidth、current version key、busy清空、无 placeholder）均满足。
- 回归：functional candidate/baseline 都 60 PASS/2 FAIL/62，两失败同名（undo/redo 严格 HTML 字符串差异，textMatches=true，基线已有）；before 5 页 candidate 与 baseline 像素相同；candidate undo 逐页 SHA 精确回 before，redo 精确回 bold（baseline 旧路径 undo 图 SSIM .9609 ≠ before 的旧问题已消失）。candidate bold vs baseline bold SSIM 均值 .9512（内容/分页/加粗正确，非逐像素同，未 OCR）；candidate bold vs before .9824；“MuPDF 屏幕路径 vs editor.render”本就有像素差异。fitz disabled（0）、module-null、runtime render 注入三路径均回退 loaded 全页、console0；print-order/duplex planner 6个与基线全等，preparePrintImages([1,2,3,5]) 顺序 [1,2,3,5] 一致；未真实打印。
- 残余限制：600ms 停顿后恰进入 rebuild 时再打字，bAck=2381.8ms（baseline 2640.7，同量级）—debounce 只覆盖连续敲击；runtime fallback 第1页 31px 偏移为基线已有；pdf24 +4%；未做真实打印/OCR/其它文档。
- 证据复制：docs/PERF-ROUND2.md（原 perf-round2-audit/REPORT.md），docs/perf-round2-evidence/results（基线/候选/像素/fallback/print-order/targeted/manifest）与 scripts（独立审计脚本）。外部完整目录 C:\Users\Shadow\Documents\deepseek-harness\default-workspace\perf-round2-audit 保留。


## 31. 第三轮流式预览优化：未加载完成也可预览（2027-01-01 21:57–23:15）

- **目标（m04995）**：打开文档一部分时就先显示可读页面，不再等全部页面渲染；解释 PDF 大文档为何打开快，并评估/优化 DOCX 的打开速度。本轮所有程序化测试只到 `DocSession.preparePrintImages`/planner 检查，**未调用 printStart/printPass/ZhixuPrint/真实打印 API**（遵 m04811 约束）。
- **分支**：`perf/preview-streaming-round3`，基线 472b885（tag preview-baseline-472b885）。提交：54c885c（流式逐页预览 + main/preload/renderer 配合）、ca203b0（PDF prefetch 失败回退标准转换；`doc:page-ready` 唤醒等待器）、5582e16（chunked prefetch，恢复 PDF chunk 4/2、DOCX 1,2,2）。总 diff：src/lib/doc-service.js、src/main.js、src/preload.js、src/renderer/app.js（+288/−38）。
- **机制**：页图像按页/小块的 `page-ready` 首屏先到先显示；文档只需首批页就可预览；PDF（PyMuPDF）单页/小块分别转换，远快于 DOCX（LibreOffice）整篇转换后才可出页；DOCX 的转换路径决定首图收益有限。任何 PDF 预取单页失败会回退到标准 converter 重新走完整路径（24/24 最终可载入）；退避 80→400ms；`wait:false` pending 不阻塞交互。
- **独立审计（perf-auditor，task-12）**：**PASS（已测范围无阻断缺陷；不宣称每个指标都加速）**。报告 `docs/PERF-ROUND3.md`（原 perf-preview-audit/REPORT.md）；证据 `docs/perf-round3-evidence/{results,screenshots}`（18/18 run console0；n=3 正式交错 A/B：base,cand,cand,base,base,cand，DOCX 另补 2 对到 n=5）。
- **R5 = 5582e16 vs 472b885 中位（ms，baseline→candidate）**：
  · DOCX5：open 1898.7→1771.3（1.07×）；firstVisible 1882.1→1877.1（1.00×）；allLoaded 1898.4→2007.1（0.95×，+5.7%）。n=5：open 1923.9→1749.8（1.10×）；firstVisible 1907.3→1870.2（1.02×）；allLoaded 1923.5→2003.6（0.96×，+4.2%，约+80ms）。
  · PDF24：open 1024.9→85.9（11.93×）；firstVisible 737.4→101.3（7.28×）；allLoaded 1024.2→1050.5（0.97×，+2.6%）。
  · PDF5：open 208.7→65.4（3.19×）；firstVisible 159.5→73.8（2.16×）；allLoaded 208.0→202.1（1.03×，−2.8%）。
- **正确性/回归**：fitz 部分失败注入（page0成功，page≥1抛）→最终24/24严格 loaded、consoleErrors[]；ZHIXU_DISABLE_FITZ=1 与 fitz 模块 null 都 24/24（DOCX 5/5）；pending-close：closeMs 114.3、标签清空、busy 3s 后 null、重开 pdf5 174.2ms/5页，无死锁。functional 60 PASS/2 FAIL/62（与 baseline 同名同因：既有 undo/redo HTML serializer 差，textMatches=true）；fidelity 与 baseline 逐页 PNG sha256 完全相同（DOCX5/PDF24/PDF5）；print-order/duplex 规划与 baseline 完全相同（未真实打印）。
- **非阻断残余（诚实披露）**：DOCX 首图没有收益（约持平）、allLoaded +4.2–5.7%；打开后未加载完就立即输入时 ack 中位 1626.3ms 且会整轮重渲染、首图推迟到约5.98s（最终5页/脏状态正确）；goPage 后 nextRaf 仍有 2/8 次 282.8–349ms 慢帧（baseline 13 样本 3 次，同量级；中位 3.6ms），未完全消失。结论：PDF 大文档的流式首屏收益明确，DOCX 打开速度仍未接近 PDF；没有为了加速降低分页/字体/最终全页保真。
- 证据复制之前 C:\Users\Shadow\Documents\deepseek-harness\default-workspace\perf-preview-audit 保留（完整原始脚本/日志）。