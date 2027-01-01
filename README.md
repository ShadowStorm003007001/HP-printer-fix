# HP printer fix — 本地文档阅读、编辑与两趟双面打印（原名：纸序）

> 开源仓库：https://github.com/ShadowStorm003007001/HP-printer-fix · [MIT License](LICENSE)

> **2027-01-01 改名**：应用显示名现为 **HP printer fix**。源码目录仍叫 `zhixu`，ProgID 仍为 `Zhixu.DOCX` / `Zhixu.PDF`；历史验收记录里的“纸序”指同一个软件。简介见 [HP printer fix 简介.md](<HP printer fix 简介.md>)。

Windows 11 中文桌面小应用：打开 `.docx` / `.pdf`，DOCX 可编辑，PDF 只读；内置应用内打印面板与固定“两趟手动双面”流程。纯本地，无账号、无广告、无联网。

> **最终验收状态（2026-12-31 22:56）**：初版双面实物配对失败已定位并修复——第二面按物理堆叠对齐（必要时插入空白对齐页）并旋转 180°；用户实测确认 1/2、3/4、5/空白，方向正立；范围 1-3,5 + 双面 + 2 份也通过。**追加（22:48 改、22:56 实测）**：多份双面的每一趟已合并为 **1 份连续打印作业**（5 页 × 2 份：第一面 6 页 jobId61 → 一次翻纸 → 第二面 6 页 jobId62），用户确认两份均为 1/2、3/4、5/空白、方向正立，**中途没有停**。WPS 对照同为 5 页、内容与断行一致，但非像素级完全一致。文件图标已换成 WPS 同款。完整证据与仍存限制见 [ACCEPTANCE.md](ACCEPTANCE.md)。

## 快速开始

- 在本机直接运行：双击 `start.cmd`，或双击桌面快捷方式 `HP printer fix.lnk`（2027-01-01 已生成，目标为 Electron + 本目录）；或命令行 `start.cmd "D:\路径\文档.docx"`。
- 也可 `npm.cmd start`。本机 Electron 需要 `--no-sandbox` 才能启动；`start.cmd` 还会清除可能继承的 `ELECTRON_RUN_AS_NODE`。
- 首次打开 DOCX 时 `doc-service.js` 会把约 200 MB 的 LibreOffice 引擎复制到 `%LOCALAPPDATA%\ZhixuEngine`。首次打开 DOCX 约 1.5 秒，复杂的 24 页 PDF 约 12 秒。
- 重装依赖：`npm.cmd install`。本机安装时 Electron 的 postinstall 被 npm 的 allowScripts 拦截，已将 Electron 缓存 zip 手工解到 `node_modules/electron/dist` 并写 `node_modules/electron/path.txt`；若 node_modules 缺失需留意。
- 构建打印 helper：`build.cmd`（.NET Framework 4 的 csc，输出 `bin\ZhixuPrint.exe`）。主进程与渲染器是普通 JS，不需要构建步骤。
- 入口参数：`start.cmd <file>`；窗口也接受拖入 `.docx` / `.pdf`。

## 功能入口

- 打开：工具栏“打开”、Ctrl+O、拖放、命令行路径。
- 浏览：滚动；上一页/下一页、输入页码 Enter 跳转；缩放（下拉 50–300%、±、适合宽度）；显示当前页 / 总页数；缺字体黄色提示。
- DOCX 编辑：点击定位、拖动选择、输入/删除；Ctrl+C/X/V；Ctrl+Z / Ctrl+Y。格式栏：系统字体下拉、字号、加粗、斜体、下划线、字体颜色（取色器 + 色块）。有选区作用于选区；无选区选色作用于随后输入的字。PDF 只读。
- 保存：Ctrl+S 原位保存；Ctrl+Shift+S 另存为。首次保存会弹出结构确认（LibreOffice 重写 DOCX、先留 .bak、宏/复杂域等可能无法保留）。保存流程：同目录临时文件 → fsync → 复制原文件到 `.bak` → 原子 rename。
- 打印：工具栏“打印…”或 Ctrl+P，打开**应用内**打印面板（不调用系统打印对话框）。面板：全部已安装打印机（预选系统默认，可临时切换、不修改默认，记住上次选择）、全部/选择页面（如 `1-3,5,8-10`，实时校验）、双面打印开关、份数 1–999、总页数、确认。点“打印”直接提交。
- 双面（1 份）：固定两趟流程：所选页奇数升序 O → 等队列里该作业消失 → 置顶模态“继续打印 · 第 1/1 份” → 用户点“继续” → 第二趟按物理堆叠对齐 → 完成。文案固定为“第一面已打印。请取出纸张，将已打印面朝下、方向不变地放回纸盒，然后点击“继续”。”。按钮只有“继续”“取消”；点“取消”不发第二面。若 E 为空不弹窗；若 O 为空则直接打 E。
- 双面（多份，22:48 后）：每一趟把全部份合并为**同一份连续打印作业**。5 页 × 2 份：先一次提交奇数序列 `[1,3,5,1,3,5]`（6 页、1 个 job）→ 等队列作业消失 → 只弹一次“继续打印 · 全部 2 份 · 仅需翻纸 1 次” → 用户一次翻纸 → 一次提交 `[空白,4,2,空白,4,2]`（6 页、1 个 job）→ 完成；中途不再按份停顿。用户实测确认“两份都正确，而且中途没有停（通过）”。此前 22:31 的“逐份提交”中间版本已被取代（ACCEPTANCE §14）。
- **双面 2026-12-31 晚修正：** 第一面仍奇数升序；翻纸后按实际出纸堆叠配对（5 页全选第二趟为 `[空白,4,2]`，不能配对处插空白对齐页），第二趟页图旋转 180° 让背面文字正立。弹窗/状态会注明补页数。用户实物确认 5 页 1 份与范围 1-3,5 + 2 份（旧版每份一弹窗流程）均正确；多份单次翻面见上一行与 ACCEPTANCE §14。
- 默认程序：“设为默认程序”打开说明框，写 HKCU 的 ProgID / open command / Capabilities / RegisteredApplications，再打开 Windows 设置由用户为 .docx 和 .pdf 选择“纸序”。绝不写 UserChoice、不伪造哈希。
- 文件图标：`assets/docx.ico`、`assets/pdf.ico` 取自本机 WPS Office 的 `wpsofficeicon.dll` 同资源号（DOCX 37 / PDF 13）的 16–256 px 全套帧，经 `registry.js` 的 DefaultIcon 生效。Explorer 复核见 `docs/screenshots/21-icons-after-pdf-restored.png`。

## 实现要点

- Electron 39.8.10；`src/main.js` 主进程/IPC/状态机，`src/preload.js` 窄 contextBridge（IPC 白名单），`src/renderer/*` 纯 HTML/CSS/JS（无前端框架）。
- 高保真排版：`@deepseek-ai/libreoffice-kit` 0.2.5 的原生 Writer 引擎负责 DOCX 排版、编辑和导出；PDF 只读走 PDFium（renderImages；显示 200 dpi，打印 300 dpi）。不是简化 HTML 重排。页眉页脚、表格、图片、字段取决于 LibreOffice 本身的支持。
- 颜色：原生命令白名单里没有颜色；选区使用 HTML 粘贴后快照重开并回放选区；无选区颜色用带色 span 粘贴，下次点击前重开。
- 撤销/重做：每个可编辑操作前后 `exportSnapshot()` 的完整 DOCX 字节作快照栈（最多 40 步，连续输入 700 ms 同组合并）；撤销/重做重开快照。
- 打印：`src/print/ZhixuPrint.cs` 用 .NET PrintDocument + GDI+ 把 300 dpi 页图绘制到纸张。开始前强制 `PrinterSettings.Duplex = Duplex.Simplex`；任何分支都不赋 DMDUP_VERTICAL/HORIZONTAL。每趟 Copies=1，DocumentName 唯一。watcher 先用 Get-PrintJob 按 DocumentName 看到作业与 JobId，再轮询到它从队列消失才算一趟完成；Get-PrintJob 访问被拒时用 Win32_PrintJob 的 CIM 查询兜底。
- 虚拟打印机：Microsoft Print to PDF 的默认 controller 需要可见窗口，所以 `execFile` 的 `windowsHide` 对它必须为 false；会由驱动弹出“将打印输出另存为”窗口（不是系统打印对话框，需每趟选保存路径）。已实测成功；WPS 的“导出为 WPS PDF”虚拟打印机曾返回 3003，按原样报错。
- 默认程序：`src/lib/registry.js` 注册 `Zhixu.DOCX` / `Zhixu.PDF`、`Software\Zhixu\Capabilities`、`RegisteredApplications\纸序`、`OpenWithProgids`。本机 DSH 宿主以低完整性运行 Electron，应用内注册按钮报 Access Denied；本次用同一个 registry.js 在正常权限的 Node 中预注册，并由用户在 Windows 设置中确认。正常桌面启动时的按钮理应可用，但当前宿主没法在正常完整性下复测。
- 目录：
  - `src/` 主进程、preload、renderer 与 lib（doc-service、print-service、registry、duplex-plan）
  - `assets/` WPS 同款文件类型 .ico，以及新应用图标 app-icon.png / app-icon.ico（应用图标与 docx/pdf 文件图标分开）；`build.cmd` 生成 `bin/ZhixuPrint.exe`
  - `src/print/ZhixuPrint.cs` 打印 helper 源码；`bin\ZhixuPrint.exe` 已编译 helper
  - `test-files/` 5 页中文验收样张 .docx、WPS 导出的 5 页 PDF、制样脚本和流程图原图
  - `docs/screenshots/` 截图；`docs/logs/` 打印事件日志与最终系统状态；`docs/ICONS.md` 图标来源与复现
  - `start.cmd`、`build.cmd`、`package.json`、`ACCEPTANCE.md`
  - `.tmp-test/`（包括 legacy-tests 下的探针脚本）是开发探针/临时证据，不属于运行依赖
- 隐私：应用没有 fetch/XHR/遥测/更新器；CSP 限制图片为 self/data、脚本为 self。界面偏好存在 localStorage；主进程 userData 设为 `%TEMP%\Zhixu\userdata`（并因 DSH 宿主修复改为自己的 `.runtime-temp`）。
- 安全：contextIsolation true、nodeIntegration false、sandbox true，preload 仅暴露白名单 IPC。全局 `--no-sandbox` 是本机宿主需要，普通 Windows 不必如此。

## 实测、已知限制

完整表格、数字和证据在 [ACCEPTANCE.md](ACCEPTANCE.md)。重点：初版双面实物失败已修复并由用户复核通过（第二趟有空白对齐与 180° 旋转；原“偶数降序”变成按堆叠的计划）；WPS 对照非像素级一致；`E` 为空与 `O` 为空已在修复后实测（事件层，无弹窗）；未保存关闭确认（标签/窗口）本轮已实测；Ctrl+Shift+S 等其它快捷键仍只做代码实现、未逐项实测。

## 最新界面调整（2027-01-01 00:07）

按用户 2026-12-31 23:59 的请求：删除顶栏“本地文档 · 两趟双面”小标，并把打印弹窗里“合并为 1 份连续作业”“仅需翻纸 1 次”等冗长文案去掉（功能不变）；字体警告条右侧新增 ×，可关闭，每次新开文档重新显示；整条页码/文档名/缩放工具栏从页面上方移到底部（WPS 式），状态栏在其下。截图与验收步骤见 [ACCEPTANCE.md](ACCEPTANCE.md) §15。该轮仅改 UI，未重跑真机打印。



## 最新界面调整 2（2027-01-01 00:25–00:34）

删除文档旁的“DOCX 可编辑 / PDF 只读”小徽标；文件名（连同未保存标记）移动到顶栏水平正中，底部浏览条不再显示文件名。无文档欢迎页不显示顶部文件名占位。验证与截图见 [ACCEPTANCE.md](ACCEPTANCE.md) §16。


> **2027-01-01 应用图标**：用户提供的 HP printer fix 图片已去掉右下角即梦水印（裁去水印带 + 300px 圆角透明遮罩，不生成式补画），产物 `assets/app-icon.png` / `assets/app-icon.ico`，已用于窗口与桌面快捷方式；`.docx/.pdf` 的文件图标仍是 WPS 同款（未变）；软件内顶栏的应用图标已于 §21 按用户要求移除。详见 ACCEPTANCE §19。


## 多标签（2027-01-01 02:10）

打开多个 .docx / .pdf 后，顶部出现 WPS 风格标签栏（在顶栏下方、格式栏上方）：每 tab 显示文件名、DOCX/PDF 小标、未保存橙点、× 关闭按钮与 ＋ 打开按钮；点击标签、Ctrl+Tab（反向 Ctrl+Shift+Tab）、Ctrl+W 可切换/关闭。每标签独立保存缩放、当前页和滚动位置，关闭未保存标签会先问“取消 / 不保存并关闭 / 保存并关闭”，窗口关闭逐个处理 dirty 标签；打印过程中禁止切换。实测见 ACCEPTANCE §20 和截图 42–48。限制：未实现标签拖拽排序/右键菜单，系统文件选择框的真实多选与多文件拖放未逐项点击验证。


## 最新配色（2027-01-01 02:20）

顶栏改为亮白底黑字，已移除软件内顶栏应用图标；欢迎页“HP printer fix”印章改为黑色、正放不倾斜；下方标签/文档区/底部栏改为 WPS 风格的稍深浅白灰（viewer #eef0f2）。详见 ACCEPTANCE §21 与截图 49、50。


## 打包与开源（2027-01-01）

- 本机完整可运行包：`D:\HP printer fix`（含 node_modules，约 579 MB；双击其中的 `start.cmd` 启动）。
- 公开仓库：https://github.com/ShadowStorm003007001/HP-printer-fix （MIT License；`main` 分支）。
- 仓库文件只含源码、测试样张、验收文档/截图与构建脚本，不含 node_modules / 测试临时文件。详见 ACCEPTANCE §22。


## 单实例行为（2027-01-01 11:45）

应用已经在运行时，再次双击 .docx / .pdf（或通过命令行传入文件）不会新开窗口：第二进程把文件路径交给已运行窗口后退出；新文档会排在顶部标签栏现有文档之后并设为当前标签。由 `src/main.js` 的 `app.requestSingleInstanceLock()` + `second-instance` → `app:open-external` 实现，详见 ACCEPTANCE §23 与截图 52、53。


## 按标签加载与整篇预载（2027-01-01 12:05）

- 打开文件不再全屏遮罩/禁用整个界面：顶部标签栏里临时出现“打开中…”占位标签，其他标签照常翻页；完成后文档追加为新标签。
- 文档打开后后台会一次性把该标签的每一页都渲染出来（不是滚到哪才载哪）；当前标签加载未完成时显示“载入中…”。切标签、缩放或编辑导致页面版本变化时，重新载入全部页并自动取消旧一代加载。
- 实测：5页DOCX 约13.9s、5页PDF 约3s、24页PDF 约10.5s 均全页 loaded、无 placeholder；打开期间旧文档可 goPage(3) 翻页，也可切到其他标签；视图重捕获实测通过。详见 ACCEPTANCE §24 与截图 54–57。
- 备注：全页加载按页串行，打开仍有等待时间；标签内“载入中…”指 doc:open 完成之后的全页渲染阶段，引擎初始化阶段由“打开中…”占位表示。未测打开期间编辑旧文档的并发组合。


## 性能优化：可选 PyMuPDF 加速器（2027-01-01 13:40）

- 新增可选加速器 `src/lib/fitz_sidecar.py`（由 `src/lib/fitz-accel.js` 启动；Python + PyMuPDF 渲染，最多 6 个 worker 子进程）。PDF 显示位图（200dpi，1654×2339）改由 MuPDF 从原 PDF 直接渲染；DOCX 先用原 libreoffice-kit 转换器导出临时 PDF 快照（仅供屏幕显示），屏幕位图由 MuPDF 按请求宽度渲染（默认 1270×1796）。DOCX 的 Writer 编辑器在后台延迟打开（转换不再与 editor.open 争 CPU）：`this.editor` 是延迟代理，编辑/选择/保存等调用自动等它就绪；就绪后会核对页数/revision，不符则丢弃 PDF 快照并回退 editor.render 位图。
- 打印路径未改：PDF 仍用 kit 300dpi PDFium，DOCX 仍用 Writer editor.render 300dpi（editor 位图与屏幕 MuPDF 位图分两个缓存，互不串用）。
- 回退：找不到 python/python3、PyMuPDF 导入失败或 sidecar 出错时自动退回原路径（libreoffice-kit 转换器 + editor.render），功能不受影响。`ZHIXU_DISABLE_FITZ=1` 可强制回退；`ZHIXU_FITZ_PYTHON` 指定解释器；`ZHIXU_FITZ_WORKERS` 指定 worker 数（1–8）。
- 依赖声明：可选，不随仓库或 npm install 安装。需要 Python ≥ 3.11（实测 3.14.10）和 `pip install pymupdf`（实测 2.3 / MuPDF 1.28.7）。许可：AGPL-3.0 或 Artifex 商业许可，见 THIRD_PARTY_NOTICES.md；未安装时应用功能不受影响。
- 实测（tests/perf/bench.mjs，Electron 内 window.openDocument → 全部页 .page-img 加载完成）：docx5 1937ms（原约 13791ms）、pdf24 631ms（原约 11958ms）、pdf5 147ms（原约 2816ms），三文档合计 2715ms vs 28565ms ≈ 10.5x；均为全页 loaded、0 placeholder。正式数字以 perf-audit 复核为准。
