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


## 性能优化与独立审计（2027-01-01，最终）

- 实测环境：Windows 11 本机，Electron 39.8.10，3 次 fresh Electron/profile；口径 window.openDocument() 起至全部页 .page-img 加载完成（无 placeholder/opening/busy），不含启动。
- 官方结果（n=3 中位数，完整数据见 docs/PERFORMANCE.md）：
  - docx5：13791.1 → 1969.1 ms，7.00×（单项未达 10×）
  - pdf24：11957.7 → 705.9 ms，16.94×
  - pdf5：2816.3 → 163.1 ms，17.27×
  - 等权聚合：28565.1 → 2838.1 ms，10.06×（门槛 ≤2856.5 ms，余量仅 18.4 ms）。9/9 run ok，console 0。
- 用户随后表示可以优化到 8 倍就差不多（m04010）。按此放宽口径，聚合 10.06× 已超过 8×，但 DOCX5 单项 7.00× 未到 8×，也未逐项达 10×，离 100× 更远。不宣称“所有场景 ≥10×”。
- 实现：可选 src/lib/fitz_sidecar.py（Python + PyMuPDF，6 worker）渲染屏幕位图；DOCX 先用原 libreoffice-kit 转临时 PDF 快照给屏幕，Writer editor 延迟后台打开（立即编辑/选区/保存会自动等），编辑后回落 editor.render；doc:render-page 带 stateVersion stale 防护与编辑优先队列；missingFonts 就绪后通过 doc:meta-updated 自动推送；deferred editor 失败回退 initDocxStandard；页面并行加载。打印路径未改（仍 kit 300dpi），屏幕缓存与编辑打印位图分开。
- 回退/依赖：未装 Python/PyMuPDF 自动退回原路径；ZHIXU_DISABLE_FITZ=1 可强制回退；依赖与 AGPL-3.0/商业许可见 THIRD_PARTY_NOTICES.md。
- 代价与限制：启动 readyMs 中位约 +0.5 s（1141→1615 等），totalMs 只 1.78–4.10×；最坏配对仅 9.75×（边缘通过，不稳健）；仅 3 个合成输入、3 次；全页像素/OCR 保真未逐页全跑（PDF5 第1页 PDFium vs MuPDF SSIM 0.9837）；>24 页 DOCX 未测；编辑/撤销/重做后回 editor.render 较慢（baseline 同样有约 10.9 s 尾耗时）；字体提示会比全页就绪晚约 0.8 s。详见 ACCEPTANCE §25。
- 独立审计报告：docs/PERFORMANCE.md（原 perf-audit/REPORT.md）；原始数据在仓库外 perf-audit/results/optimized-final.json 等。


## 横向 / 竖向独立无级缩放（2027-01-01 最新）

- 底部缩放区新增“横向 %”“竖向 %”两个数字输入框：两轴各自可输入任意大于 0 的数值，不再受旧的 30%–300% 上下限；只拒绝空值、非数字、0、负数。
- 两轴相等时显示单一百分比；不等时显示“自定义”和“横向 60% · 竖向 140%”。点预设/适合宽度/Ctrl+0 会同时设置两轴；已非等比时 +/- 按同一倍率作用于两轴。每标签与 localStorage 记住各自两个轴的比例。
- 页面宽高分别乘以两轴比例，文档页图改为 object-fit: fill 自动铺满新页面（会按用户要求拉伸/压扁，不再保持等比留白）；选区、命中仍用相对坐标，缩放后拖选正常。
- 实测详见 ACCEPTANCE §26 与 docs/screenshots/58、59：50%×200% 的页面为 396.87×2245.07px；400%、8% 均可用；非法 0 有提示并回滚；切标签保持独立比例。

## 窗口本身可自由横向 / 纵向缩放（2027-01-01 修正）
- 去掉 BrowserWindow 的 minWidth:900 / minHeight:600（现为1×1），应用窗口不再有最小宽高限制；没有锁定宽高比。系统自身的最小窗口轨道和显示器工作区仍是硬边界。
- 窄窗（≤880px）顶栏/工具栏/状态栏自动换行，分隔线隐藏，居中文件名隐藏（标签上仍有文件名），按钮不再被裁切。500×400、300×200 窗口均实测无横向溢出；300×200 时固定栏会占满高度，需要拉大窗口才能阅读。
- 之前的页面横竖独立缩放（上一节）保留不变。实测与截图见 ACCEPTANCE §27、docs/screenshots/60–62。

## 打印准备提速（2027-01-01）

- 用 fitz（PyMuPDF）300dpi 快路径替换旧 Writer canvas 打印位图：PDF 直接多线程渲染；DOCX 走当前版本 PDF 快照（编辑后 exportSnapshot→convert）；任何异常自动回退旧 preparePrintImagesLegacy。
- 审计独立 n=3 冷启动中位：5/5 场景均 ≥3×（35.74×–406.84×；等权合计 107.23×）；300dpi 尺寸/页数/页序正确；未降 DPI，新打印图反而更贴近当前 MuPDF 屏幕预览。注意 warm DOCX 0.79–0.84×（不快）；差异非逐像素相同（字缘 AA、DOCX 左移 1px）。
- 审计报告 docs/PRINT-PERFORMANCE.md，证据 docs/perf-print-evidence/；详细与限制见 ACCEPTANCE §28。

## 全应用复查与修复（2027-01-01 17:30）

- 三个只读复查子智能体（correctness/UX/perf）后，按发现修复了：跨标签选区恢复（以前 UI 看不见但原生选区仍会作用）、窗口关闭未保存点“不保存并退出”会循环的 bug、undo/redo 非原子、另存到另一个已打开标签的路径、printPass 超时假成功、Shift+Enter 漏记 dirty/undo、ensurePage 失败不再重试、300px 窄窗缩放输入被裁、opening 标签不在视口里、打印对话框异步抢焦点，以及单面措辞陈旧等。
- 实测：选区切回恢复 1855 字、关闭 dirty 窗口正常退出、undo/redo、另存冲突中文拒绝、300×600 两轴字段在窗内。细节与未修项见 ACCEPTANCE §29，报告 docs/reviews/。
- 更正上一节：300×200 极小窗的固定栏会占满高度，需要拉大才能阅读；300×600 已修复横向溢出。


## 第二轮性能优化：编辑后重渲染、连续输入与内存（2027-01-01）

- 分支 perf/review-round2：60a1e2e（fitz worker 默认 6→2，warm 与 DOCX 转换并行）、61c550b（编辑/撤销/重做后改走 snapshot→convert→fitz 重建 DOCX 显示快照，失败回退 editor.render）、f54ca1d（编辑后页面重渲染延后 600ms 等输入空闲）、ba2fd6f（round2 基准脚本）；已 merge 到 main（22971e0）。
- 独立审计 n=3（fresh Electron/profile）：编辑/undo/redo 六步总时长 12361.9–13799.4 → 2776.3–4055.6 ms（3.36–4.45×，全部 ≥3×）；连续输入 b/c ack 2.54s/2.46s → 219/201ms（11.57×/12.26×），三字后 settle 17.83s→3.76s（4.74×）；idle private 2142.5→1026.9MB（−52.1%），WS 751.6→532.3MB；首次开 DOCX 1.81×，启动到全页稳定 1.84×。
- 回归：功能 parity 60 PASS/2 FAIL（两个失败基线已有，textMatches=true）；undo/redo 逐页像素精确；fitz disabled/null/runtime 注入回退正常；print order/duplex 规划不变；本轮未真实打印。
- 限制：600ms 停顿后进入重建时再输入，ack 仍 ~2.38s（基线 2.64s，同量级）；pdf24 open 948.5→986.5ms（+4%，同量级）；候选加粗后字缘与旧路径非逐像素同（SSIM 均值 .951），未 OCR。
- 独立审计报告 docs/PERF-ROUND2.md，证据 docs/perf-round2-evidence/（results/ 与 scripts/），详细见 ACCEPTANCE §30。


## 第三轮流式预览优化（2027-01-01 23:15）

- 分支 `perf/preview-streaming-round3`：54c885c（首批页先显示/逐页 page-ready）、ca203b0（PDF 预取失败回退 + page-ready 唤醒）、5582e16（chunked prefetch 消除全载回归）。独立 perf-auditor task-12 R5 **PASS**（已测范围无阻断）。
- R5 中位：PDF24 open 1024.9→85.9ms（11.93×）、firstVisible 737.4→101.3ms（7.28×）、allLoaded +2.6%；PDF5 open 3.19×、firstVisible 2.16×；DOCX5首图约1.0×、allLoaded +4.2–5.7%（首屏无收益）；PDF由PyMuPDF小块直出，DOCX需LibreOffice整篇转换是根本差异。
- 未真实打印；逐页 PNG 哈希与基线一致；部分 fitz 失败回退/禁用 fitz/禁用模块均最终全载入；详见 ACCEPTANCE §31、docs/PERF-ROUND3.md、docs/perf-round3-evidence/。
