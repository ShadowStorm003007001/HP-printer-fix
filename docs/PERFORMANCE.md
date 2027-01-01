# 独立性能审查报告 — 文档打开 → 全页就绪 ≥10x

- 审查者：perf-auditor（独立审查；未修改仓库源码，只写 `perf-audit/`）。
- 基线：`7701f784c7247bc39006ef166bbb4d71656f8aac`（独立 worktree `perf-baseline`）。
- **最终被测：`5e7265f1640a8078466bff5a50c9806d391900f3`，git status 为空。**
- 时间：2027-01-01，Asia/Shanghai。

## 0. 最终裁决

**按 lead 指定的 aggregate 主判据：PASS。逐项：docx5 7.00×（未达 10×）；pdf24 16.94×；pdf5 17.27×。** 通过是边缘的：aggregate 只比门槛低 18.4 ms（0.64%）。在本次审查覆盖范围内没有剩余阻断回归；没有任何场景达到 100×。

对外只能说“三场景等权聚合加速 10.06×，其中 PDF24/PDF5 单项超过 10×，DOCX5 单项 7.00× 未达 10×”，**不能说“每个场景都 ≥10×”或“稳定有把握 ≥10×”**。三种合成输入、3 次/场景、本机结果，不是统计保证。

前两版候选曾被判 BLOCKED（706321a：字体提示丢失、redo 延迟回归、deferred-open 无实际 fallback；a3ef4a5：fallback 后 5 页永久占位）。这些阻断都已修复并由我独立复验，详见 §2。

## 1. 最终官方数字

| 文档 | 页 | baseline 三次 (ms) | baseline 中位 | 最终三次 (ms) | 最终中位 | 加速 | 降幅 | 单项 ≥10× |
|---|---:|---|---:|---|---:|---:|---:|---|
| docx5 | 5 | 13861.6, 13678.2, 13791.1 | 13791.1 | 1969.1, 1984.4, 1911.4 | 1969.1 | **7.00×** | 85.72% | **FAIL**（门槛 1379.11 ms） |
| pdf24 | 24 | 13104.8, 11957.7, 11680.4 | 11957.7 | 733.2, 690.2, 705.9 | 705.9 | **16.94×** | 94.10% | PASS（门槛 1195.77 ms） |
| pdf5 | 5 | 3225.6, 2816.3, 2810.3 | 2816.3 | 163.1, 154.1, 172.4 | 163.1 | **17.27×** | 94.21% | PASS（门槛 281.63 ms） |
| **aggregate（等权场景中位数之和）** | — | — | **28565.1** | — | **2838.1** | **10.06×** | — | **PASS**（≤2856.51 ms），余量 18.41 ms / 0.64% |

- 来源：`results/baseline.json`、`results/optimized-final.json`、`results/compare-optimized-final.json`。后者的 `allPass10x=false` 如实保留（因为 docx5 单项不达），`qualityGatesOk=true`、`aggregate.pass10x=true`、`perDocumentAllPass10x=false`；compare 的 exit 1 是单文档门未全过，不是脚本或测量失败。
- 定义（严格、只看 DOM）：`t0` 是 renderer `performance.now()`，紧接同步 `window.openDocument(absPath)`；终点是下列条件第一次同时成立：`#docName` 等于预期文件名，`#pages .page` 与 `.page-img` 数均等于页数，每张 img `complete && naturalWidth>0`，无可见 `.page-placeholder`，`.doc-tab-opening`/`.doc-tab-progress` 数为 0，`#loading.hidden=true`。MutationObserver 驱动，50 ms timer fallback；**不以 `openDocument` Promise 或内部 counter 作为判据**。官方脚本对每轮使用 fresh Electron 进程和 fresh `ZHIXU_USER_DATA` profile；每个进程只开一个文档；每轮顺序 docx5→pdf24→pdf5；reps=3。
- 9/9 次最终 run `status=ok`，`pageCountsOk`/`naturalOk` 全 true，console errors/exceptions/logErrors 全为 0。逐轮自然尺寸一致：docx5 1270×1796，pdf24/pdf5 1654×2339；最终态 `placeholdersShown=0`、`loadingHidden=true`、opening/progress=0。
- 环境：i5-10210U（4C/8T）、8.3 GB、Windows 10.0.26300、Node v26.15.1、Electron 39.8.10。最终 bench start/finish：06:22:59Z → 06:23:32Z。
- 规模/口径：这是 3 个合成文档（`inputs/docx5.docx`、`pdf24.pdf`、`pdf5.pdf`）上的固定任务；不按页数加权，每个场景等权。100× 没有任何场景达到。

### 1.1 时间构成（各字段三次的中位，baseline → final）

- `firstImageMs`：docx5 3904.6→1951.5；pdf24 11742.9→454.8；pdf5 2787.7→124.1。
- `allLoadedMs`：docx5 13790.7→1968.4；pdf24 11957.3→705.5；pdf5 2816.1→162.8。
- `elapsedMs` 见上表主数字；`busyClearedMs` 与它基本一致（1969.1 / 705.9 / 163.1），`settledMs` 为 1970.2 / 707.4 / 164.0。
- 含外围开销的 `totalMs`（启动、ready、CDP 连接等，**不是门槛**）：docx5 15751→4673（3.37×）；pdf24 13767→3358（4.10×）；pdf5 4909→2765（1.78×）。其中 `readyMs` 中位约 1141→1615、1090→1569、1104→1641，`connectMs` 540→669、505→624、532→730。因此“10×”只适用于规定的 t0→全页就绪窗口，不适用于整个应用启动。

### 1.2 方差与稳健性边界（不能省略的限制）

- 最终每场景三次极差/中位：docx5 3.7%、pdf24 6.1%、pdf5 11.2%。仅 3 次/场景，没有补测挑选。
- 对抗性配对：baseline 各场景最快之和 28168.9 ms / 最终各场景最慢之和 2890.0 ms = **9.75×**；baseline 中位之和 / final max 之和 = 9.88×；baseline 最快和 / final 中位和 = 9.93×。**按本次中位数的 aggregate PASS 余量只有 0.64%，稳健配对不到 10×。**
- 旧的 `results/baseline-v1-timer-poll.json`（10 ms timer 轮询）只作历史保留，不用于门槛：当时发现窗口计时器被节流造成 elapsed/settled 不一致，因此改用 MutationObserver 观察器，并用同一修订脚本重测 baseline 与最终候选。最终门槛使用修订后的 `results/baseline.json`。

## 2. 复审过的阻断项（全部关闭）

### 2.1 missingFonts 提示（706321a 阻断 → 最终已修）

- 706321a 时：打开完成 `metaMissingFonts=[]`、`warningHidden=true`；等 deferred editor ready 并再等 1.5 s 也不显示，只有再做一次触发 state reply 的操作才出现。baseline 当时打开即显示 “字体提示：本机未找到 Courier…”。这是用户可见保真回归。
- 最终 `results/deferred-final-warning.json`：`afterOpen` 仍 `metaMissingFonts=[]`、`warningHidden=true`（全页就绪时 deferred editor 尚未 ready），随后 `doc:selection` 证明 editor ready，**801.3 ms 后** `afterReadiness` 自动变为 `metaMissingFonts=["Courier"]`、`warningHidden=false`，提示全文与 baseline 一致；`afterWait`、`afterSelectAllAction` 仍可见。没有用户操作依赖。
- **残余（非阻断）**：提示不在全页加载完成瞬间出现，而是在 deferred editor 就绪后约 0.8 s 自动出现。需由 lead 接受此延迟；我判定不再阻断，因为最终自动可见、内容正确。
- 证据：`results/deferred-final-warning.json`，`screenshots/deferred-final-warning-warning-after-editor-ready.png`、`...-after-select-all.png`。

### 2.2 undo 后 redo 延迟（706321a 阻断 → 最终已修）

- 706321a 的 redoMs（从调用 redo 到 `opChain` 返回）`[13702.4, 13740.1, 13641.2]`，中位 13702.4 ms；baseline `[3788.3, 3776.8, 3961.9]`，中位 3788.3 ms（3.62× 慢）。原因是旧 epoch 的 5 个 render 请求仍逐页阻塞。
- 最终 n=3（`results/deferred-final-imm1.json`、`-imm2.json`、`-imm3.json`）：openMs `[1949.7, 2299.6, 2352.6]` 中位 2299.6；selectMs `[1203.6, 1326.9, 1336.8]` 中位 1326.9；boldMs `[328.2, 343.9, 373.6]` 中位 343.9；undoMs `[1422.0, 1420.6, 1906.0]` 中位 1422.0；**redoMs `[1380.9, 2195.0, 1532.9]` 中位 1532.9 ms，比 baseline 3.79 s 快 2.47×**（一次 2195 ms 的 outlier，仍快于 baseline）。
- 正确性标志三次一致：atOpen loaded5（warning 随后自动出现），select 后 selLen=1855、missingFonts Courier；加粗后 dirty/canUndo/v2；undo 后 canRedo/v3；redo 后 dirty/canUndo/v4；console 全 0。undo/redo 清空 selection、undo 后 missingFonts 多出 `ＭＳ 明朝` 是 baseline 已有行为。
- **重要口径**：redoMs 只到 `await opChain` 返回，**不是总空闲时间**。1.2 s 后 `afterSettled` 仍 `busyTabId=tab-1`、loaded5、version4，两边都一样；随后轮询至 busy 清零/全页完整，最终耗时 `afterLoadWaitMs` 为 10787–11144 ms，baseline 为 10818–10918 ms。也就是说 redo 之后仍有约 10.9 s 的页面重载忙碌尾巴，baseline 同样存在，不计入 redoMs 的“2.47× 快”。未发现此项上最终候选相对 baseline 的新回归。

### 2.3 deferred editor 失败后的 fallback（706321a、a3ef4a5 阻断 → 5e7265f 已修）

这是**故障注入**，不是自然发生成功的用例：`perf-audit/fault-5e7265f` 是从最终 HEAD 的 git archive 重建的独立副本（20 个 tracked 文件逐字节与 HEAD 等；只加 3 个 env-gated 审计 hook，绝未改仓库），`results/fallback-rereview-fixed.json`。

- 注入 `ZHIXU_AUDIT_FAULT=deferred-open`（deferred editor 打开 reject）：openMs 15214 ms，openValue=true；**atOpen 即 loaded5、pages5、imgs5、visible5、placeholdersShown0、hasImageFlag5、version1、editable=true、warning 可见且 metaMissingFonts=["Courier"]**；2 s、20 s 后同样。console 全 0，主进程日志无 “Cannot read properties of null (reading 'revision')” / 无 TypeError，只有预期的注入错误栈。截图 `screenshots/deferred-rereview-fallback-fixed-fallback-deferred-open-wait.png` 目视是正常第 1 页，不再空白。
- 同一场景后续：state ok/version1/pageCount5；selectAll 66.6 ms、selectionLen1855；directIpc selection/select-all/Bold/save 全 ok；close 54.2 ms 后 docs 清空；再开 pdf5 138.4 ms、loaded5。说明 fallback 不仅显示页面，编辑/保存/IPC 也都活了。
- 对照 `convert-fail` 既有 fallback 正常：openMs 13860，loaded5，warning 可见；selectAll 66.4 ms/len1855；Bold 375.1 ms，dirty=true/canUndo=true/v2/htmlHasBold=true；console0。
- 历史：706321a 的 deferred-open 注入后显示 editable 但全选/Bold 全失败；a3ef4a5 改成回退到标准 editor 后仍因并发 render-page 在 editor=null 上读 revision 报 5 次 TypeError，5 页永久空占位。最终 `5e7265f` 新增 `waitForEditor()`，`renderPagePng` 在 `!this.editor` 时等待，后由本结果确认已关闭。

## 3. 功能回归、保真与范围

### 3.1 独立功能 harness（真实 Electron + CDP，非 optimizer 自报）

`results/functional-final.json`（`functional.js --label=final --root=../zhixu`）：**56 pass / 2 fail / 58，fatalError=null，consoleCounts total/errors/exceptions/logErrors 全 0**。baseline `results/functional-functional-baseline.json` 同为 56/2/58、console 全 0。

- 通过项覆盖：启动空文档/字体就绪；pdf24 同步占位与全页加载；docx 在旧 pdf24 上打开不冻结且旧文档仍能跳页；1270×1796 / 1654×2339 自然尺寸；三个标签打开/切换/loaded；全选→加粗→undo→redo 状态（dirty、canUndo、canRedo）；保存确认对话框/.bak=原字节/原输入未变/保存 sha 改变/ZIP 可读/bold 标记 27→303/正文 1696；第三标签 pdf5；打印对话框设置（5 页/all/duplex false/copies1/printers>0）、parsePageRange 有效/无效、range 输入校验、点取消**没有打印**；最终无 busy、全页 loaded；console 零错误。
- 仅 2 个失败是**严格 HTML 字符串相等**断言：`edit/undo-restores-html`（htmlLen 46389 vs 43356）和 `edit/redo-restores-bold-html`（41583 vs 38679）。baseline 同名、同 htmlLen 也失败；最终候选同时 `textMatches=true`，正文 1855 字符一致。差异来自 LibreOffice 重排后的 CSS/属性顺序 / serializer 分歧，按 baseline 对照判为 **non-blocking divergent serializer**，不冒称这两项通过，也不当作优化引入的回归。
- 初版 harness 的 “undo 后选区仍在” 假设在 baseline 与优化后同样超时；已按 baseline 实际行为（撤销清空选区）改测试，并在两边重跑。初版失败 JSON 仍保留（`*initial-harness-failure.json`），未隐藏。

### 3.2 截图保真（仅首屏 1899×953，不是全页 OCR）

- baseline 三轮截图各自 hash 相同；最终三轮也各自 hash 相同。官方 bench 的终止点早于 deferred editor ready，所以 `optimized-final-r1-docx5.png` 此刻仍无黄色字体提示条（和 706 的该张图同 sha），不能拿它判提示丢失；提示出现的时点由 §2.1 的专门截图证明。`deferred-final-warning-warning-after-editor-ready.png` 中黄条与提示文本已恢复，和 baseline 的 y<650 顶部区域 0 个差异像素（下方差异在正文文字栅格和 transient “已打开” toast 区域）。
- pdf24：与 baseline 首屏 10641/1809747 像素不同（0.588%，bbox 484,468–974,845）；pdf5：7622 个（0.421%，bbox 761,589–1112,716），都只在文字块，页尺寸/文字排版一致。目视是不同渲染器的字形栅格差别，不是缺字/错位，记 non-blocking。最终页尺寸、页数、自然宽度和 `pageCountsOk` 均通过。
- 未做：所有页逐像素对照、OCR、PDF 文本层/链接/注释保真、打印输出保真。这里只能说首屏没有发现内容缺失，不能声称全页像素/语义完全一致。

### 3.3 已检查/未检查（未测即未通过）

- 最后 HEAD `5e7265f` 的 5 个 JS 源（main.js、preload.js、renderer/app.js、lib/doc-service.js、lib/fitz-accel.js）`node --check` 全 exit 0；`fitz_sidecar.py` Python ast.parse 通过；多个最终 CLI 退出 0（functional 的 exit1 是上述 2 个 baseline-parity 断言）。所有最终 run console exceptions/logErrors=0。
- 未测/不能声称通过：真实物理打印（只检查打印设置/页范围后取消，没点确认）、真实打印机驱动/扫描仪；任意/大体积 DOCX/PDF、复杂元素（表格/图/批注/链接/表单等）全保真；高 DPI、缩放极端值、内存/性能压力；缺少 PyMuPDF 的真实安装环境（只做了 converter 失败注入）；跨平台/跨版本；所有页 OCR 或全页逐像素对比。
- 范围外但真实：`totalMs` 包含启动的外围开销只有 1.8–4.1×；aggregate 通过余量仅 0.64%；docx5 单项未达 10×；100× 无场景达到。

## 4. 复现（cwd = perf-audit/）

```powershell
node bench.js --label=baseline --root=../perf-baseline --reps=3 --docs=docx5,pdf24,pdf5 --out=results/baseline.json
node bench.js --label=optimized-final --root=../zhixu --reps=3 --docs=docx5,pdf24,pdf5 --out=results/optimized-final.json
node compare.js --before=results/baseline.json --after=results/optimized-final.json --out=results/compare-optimized-final.json
node functional.js --label=final --root=../zhixu --out=results/functional-final.json
node deferred-tests.js --label=final-warning --root=../zhixu --which=warning --out=results/deferred-final-warning.json
node deferred-tests.js --label=final-imm1 --root=../zhixu --which=immediate --out=results/deferred-final-imm1.json
node deferred-tests.js --label=final-imm2 --root=../zhixu --which=immediate --out=results/deferred-final-imm2.json
node deferred-tests.js --label=final-imm3 --root=../zhixu --which=immediate --out=results/deferred-final-imm3.json
node fallback-tests.js --label=rereview-fallback-fixed --root=./fault-5e7265f --out=results/fallback-rereview-fixed.json --waitAfterFaultMs=20000
```

- `bench.js` 只用 Node 内置模块启动 Electron 并经 CDP 驱动真正 renderer；不用 optimizer 自报的性能数字。`compare.js` 的 exit 1 表示 per-doc 门未全过（docx5），aggregate 字段单独为 pass。
- `fault-5e7265f` 是最终 HEAD 的审计副本，含 node_modules junction；**不要递归删除它**（会穿 junction 到 zhixu/node_modules）。node_modules 以 junction 指向 zhixu/node_modules（Electron 39.8.10 / dsoffice.exe 均可运行）。
- 关键证据：`results/optimized-final.json`、`results/compare-optimized-final.json`、`results/functional-final.json`、`results/deferred-final-warning.json`、`results/deferred-final-imm{1,2,3}.json`、`results/fallback-rereview-fixed.json`；历史候选与故障记录在 `results/deferred-optimized.json`、`deferred-rereview-*.json`、`fallback-rereview*.json`。
