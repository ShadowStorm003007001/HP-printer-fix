# 第三轮流式预览优化 — 独立验收报告（R5 终稿）

- 日期：2027-01-01（Asia/Shanghai）
- 审查：perf-auditor（独立审计，不采信 optimizer 自报数字）
- 基线：472b885（tag preview-baseline-472b885），独立只读副本 baseline-src
- **最终候选：5582e16f24a586b77412c25418f1f2017d7ee035**（branch perf/preview-streaming-round3；HEAD 的 src 与 candidate3-src 相同）
- 审计目录：perf-preview-audit/；只读仓库；未修改候选源码。
- **最终裁决：PASS（在 task-12 已测范围内无阻断缺陷，R5 通过）。** 同时清楚记录三项非阻断残余：DOCX5 首图可见时间约持平而 allLoaded 小幅变慢（n=5 +4.2%）、加载完成前立即输入时首图会被整轮重渲染推迟、偶发约 280–350 ms 的 goPage 后慢帧仍在（2/8，与 baseline 的 3/13 同类）。本 PASS 不等于“每个场景每个指标都变快”。

## 1. 审查对象、约束与证据边界

从 472b885 到 5582e16 的完整提交链：
- 54c885c perf(preview): stream pages so partially loaded documents preview immediately — 3 files，+191/−36。
- ca203b0 perf(preview): fall back to standard converter on PDF prefetch failure; wake page loaders on doc:page-ready — 4 files，+116/−24。
- 5582e16 perf(preview): chunk prefetch to overlap page delivery with rendering — 仅 src/lib/doc-service.js，+13/−10（R5 本轮复验对象）。
- 总 diff 472b885..5582e16：src/lib/doc-service.js、src/main.js、src/preload.js、src/renderer/app.js；+288/−38。

隔离与只读：baseline-src（472b885）、candidate-src（54c885c）、candidate2-src（ca203b0）、candidate3-src（5582e16）均由 git archive 生成，node_modules 为指向 zhixu/node_modules 的 junction；不直接以 optimizer 未跟踪测试/临时目录为证据。审计前后 zhixu HEAD=5582e16f24a586b77412c25418f1f2017d7ee035；git status --porcelain 仅有 optimizer 的 scratch：?? .tmp-test-preview/、?? .tmp-test-r4/（tracked 文件干净，未使用其测试结果）。
来源快照 hash 例如：baseline src/lib/doc-service.js sha256=4464A5ED447F0459D013DD808D6B9806F3F79B08DF59C12AA735C949824416D7；candidate3 同文件=6362DF4ADEEFB612910384966131909DE3B43C2B741E7862F78C0E99889C4B5A。

约束遵守：
- **没有调用 main.printStart、printPass、ZhixuPrint 或系统打印 API，没有提交真实打印作业。** 功能回归里只打开打印对话框、检查设置、点取消（打印确认按钮从未点）。打印顺序复核只直接调用 DocSession/preparePrintImages 及纯 planner 并读返回的审计文件，不向打印队列提交。
- 所有脚本、日志、结果、profile、截图/页图、临时文件只写入 perf-preview-audit/。曾有一条 git archive 相对输出路径误落 zhixu 根目录的未跟踪 baseline.zip/candidate.zip，立刻移回审计目录；任何 tracked 源码未改。
- 环境：i5-10210U 4C/8T，8.33 GB，Windows 11，Node 26.15.1，Electron 39.8.10。R5 测试窗口除常驻 node PID 9672（billion-context）外无 optimizer 重型进程。未终止其它用户进程。

## 2. 方法

预览基准 preview-bench.mjs：每个场景每次运行一个全新 Electron 进程 + 全新 ZHIXU_USER_DATA profile，cwd=所选源码快照；waitReady 等 document.readyState complete、window.openDocument 可用、#fontFamily 字体选项完成并再加 200 ms；页面内 performance.now() 计时；5 ms 取样 + MutationObserver。
- openResolvedMs：window.openDocument(...) 的 await 返回时间（仅接口返回，不必然用户可见）；
- firstVisibleDomMs：首次观测到当前 tab 有可见、naturalWidth>0 的页面位图（DOM 可见，不代表合成器已完成 paint）；
- allLoadedMs：首次满足严格全页判据：当前 activeTabId 正确、meta.pageCount==pageEls.length、每页 p.hasImage、img.complete 且 naturalWidth>0、每页 key 以当前 appState.version 开头、pageLoadBusyTabId==null、refreshTimer==0、无可见 placeholder、opening/progress 0、loading.hidden。
- firstVisiblePaintedMs 的 rAF 不稳定（许多 run 为 null），未用于判据/结论。

正式 R5 A/B 采用同窗口交错序列：base-1 → cand-1 → cand-2 → base-2 → base-3 → cand-3（每个 run 测三份文档，18/18 ok、console 0）。因 DOCX 有残余信号，又按 b4 → c4 → b5 → c5 交错补两对，因此 DOCX 每侧 n=5（扩展），其它两种文档 n=3。所有速度取中位数，speedup=baseline/candidate，<1 表示候选慢。原始 results/r5-ab-*.json、r5docx-*.json 与汇总 results/r5-ab-summary.json。

## 3. R5 正式性能结果（最终候选 5582e16 vs 472b885）

主表：n=3，中位数，单位 ms；百分比为候选相对基线的变化。

| 文档 | 指标 | baseline | candidate | speedup | 变化 |
|---|---:|---:|---:|---:|---:|
| DOCX5 | openResolvedMs | 1898.7 | 1771.3 | 1.07× | −6.7% |
| DOCX5 | firstVisibleDomMs | 1882.1 | 1877.1 | 1.00× | −0.3% |
| DOCX5 | allLoadedMs | 1898.4 | 2007.1 | 0.95× | +5.7% |
| PDF24 | openResolvedMs | 1024.9 | 85.9 | **11.93×** | −91.6% |
| PDF24 | firstVisibleDomMs | 737.4 | 101.3 | **7.28×** | −86.3% |
| PDF24 | allLoadedMs | 1024.2 | 1050.5 | 0.97× | +2.6% |
| PDF5 | openResolvedMs | 208.7 | 65.4 | **3.19×** | −68.7% |
| PDF5 | firstVisibleDomMs | 159.5 | 73.8 | **2.16×** | −53.7% |
| PDF5 | allLoadedMs | 208.0 | 202.1 | 1.03× | −2.8% |

DOCX5 追加两对后的 n=5 扩展（results/r5-ab-summary.json 的 extended）：openResolvedMs 1923.9→1749.8（1.10×，−9.0%）；firstVisibleDomMs 1907.3→1870.2（1.02×，−1.9%）；allLoadedMs 1923.5→2003.6（0.96×，+4.2%）。

原始 reps（n=3，顺序均为 base; candidate；ms）：
- DOCX5 open [2929.7, 1898.7, 1880.8] → [1771.3, 1802.2, 1749.8]；first [2909.2, 1882.1, 1865.2] → [1877.1, 1903.6, 1870.2]；all [2929.1, 1898.4, 1880.4] → [2003.6, 2031.5, 2007.1]。n=5 追加：open base [2929.7, 1898.7, 1880.8, 2108.9, 1923.9]/cand [1771.3, 1802.2, 1749.8, 1744, 1702.7]；first [2909.2, 1882.1, 1865.2, 2091, 1907.3]/[1877.1, 1903.6, 1870.2, 1841.7, 1796.1]；all [2929.1, 1898.4, 1880.4, 2108.3, 1923.5]/[2003.6, 2031.5, 2007.1, 1966.7, 1924.4]。
- PDF24 open [1024.9, 1029.4, 955.9] → [90.7, 85.8, 85.9]；first [737.4, 761.4, 697.4] → [109.4, 96.9, 101.3]；all [1024.2, 1028.5, 955.4] → [1061.3, 927.5, 1050.5]。
- PDF5 open [213.8, 208.7, 182.7] → [61, 65.4, 68.3]；first [163.8, 159.5, 153.5] → [72.9, 73.8, 82.4]；all [213.1, 208.0, 181.7] → [183.4, 202.1, 220.7]。

判读：PDF24/PDF5 的流式首屏收益明确：接口返回提前 3.19×/11.93×，**首图实际可见**提前 2.16×/7.28×；全载时间回到 baseline 同一量级（+2.6%/−2.8%）。DOCX5 的 openResolved 只提前约 8–9%，而首图可见实际约持平（−1.9% n=5），allLoaded 一致地小幅变慢（+5.7% n=3；+4.2% n=5，绝对约 +80 ms；扩展后 base 有一个 2929 ms 离群值，但剩余 4 个值与候选区间仍相邻）。因此不能把 openResolved 的减少当作 DOCX 用户已获得同量首屏提速；本报告把它列作已知非阻断小回归，不隐藏。

## 4. 加载期交互与 pending 生命周期（R5，全部 fresh Electron）

结果：results/interactive-candidate3-n3.json（每场景 3 runs，baseline 对照 results/interactive-baseline-n3.json），另有 5-run 补样 interactive-candidate3-scroll5.json 与 baseline-r5-scroll5.json。表中为 3-run 中位数，比较 baseline→candidate。

| 场景/指标 | baseline | candidate | 说明 |
|---|---:|---:|---|
| 加载期切 tab：triggerAt | 1030.2 | 89.6 | 新 PDF24 已有首图、测试触发切换 |
| switchActiveMs | 43.9 | 4.7 | 点击旧 tab 到 activeTabId 切换 |
| oldTabSettledMs | 128.2 | 89.0 | 切走时旧 tab 已稳定 |
| oldListAfterWait | 2/3/3（loaded） | 1/1/1 | 候选切走后原 24 页列表 8 s 不增长；不再占用后台 |
| switchBackActiveMs | 7.9 | 11.3 | 切回旧 tab 的激活延迟 |
| switchBackSettledMs | 304.4 | 304.8 | 切回后 strict 全载，约持平 |
| scroll：firstVisibleAt | 892.9 | 91.5 | 大 PDF 首图 |
| goPageCallMs | 1.2 | 0.6 | 点击到返回 |
| nextRafMs | 19.0 | 1.1 | 异步下一帧 |
| targetLoadedAt | 1203.0 | 737.9 | 目标第 20 页加载 |
| afterStrictAt | 1369.1 | 892.8 | goPage 轮到 strict 全载 |
| input：openResolvedAt | 2584.0 | 1700.5 | baseline 返回时 loaded=5；candidate 返回时 loaded=0 |
| ackMs | 1711.7 | 1626.3 | 立即 sendText("A") 的 version 回执 |
| settledAt | 8136.6 | 6092.9 | 输入后的新版本 strict 全载；3/3 loaded=5、dirty=true、keysAllCurrent=true |
| firstVisibleAt（input 场景） | 2569.8 | 5982.3 | candidate 在未加载清楚前输入，整轮重渲染把首图推迟 |

补充：candidate input 3/3 都在 openResolved 后 loadedAtOpen=0 时立即输入，ack 后 pending=0/busy=null/refreshTimer=true，随后自动重渲染到全页；无丢字/死锁。baseline 的 open 返回时已全载（5/5），所以 baseline 的“加载中输入”实际不可同条件发生（windowTriggered=false）；两者 ack/最终状态作为可用性参照，不把 baseline 输入叫作流式期输入。首次打开全页文档的 input 流程最终 3/3 正确（loaded5、keysAllCurrent true、dirty true），但 UX 残余是：太早输入会放弃已流的首屏，要等新轮重渲染约 6.0 s 到首图。

**scroll 慢帧补样：** candidate3 的 n=3 nextRaf=[0.6, 12.2, 1.1] ms 全低；补 5 次=[1.5,5.7,1.3,349,282.8] ms，其中 2/5 ≥250 ms。合并 8 样本排序后中位 3.6 ms，≥250 ms 为 2/8。baseline 对照合并旧 8（interactive-baseline-n3 的 [19,313.2,13.3] + interactive-baseline-scroll5 的 [18.1,315.5,0.9,1.4,266.5]）与新 5 [10.1,10.6,11.6,10.2,10] 共 13：中位 11.6 ms，≥250 ms 为 3/13。前一轮 candidate2 曾 5/8 且中位约 317.55 ms；R5 已大幅缓解，故不判为候选相对 regression，但也**不能称完全消失**，属非阻断残余，报告如实列。goPage 后 pageInput="20"、最终 allLoaded=24/24 在 n=3 与补 5 均正确。

pending 生命周期：results/pending-close-r5.json。open pdf24 后 triggerAt=109.3 ms，立刻 close：closeMs=114.3，closeErr=null；close 后 tabs=0、pages=0、docName="—"、loadingHidden=true，pageLoadBusyTabId 仍短暂为 tab-1，等待 3 s 后为 null（未泄漏/死锁）；随后重开 pdf5 waitStrictMs=174.2，loaded5、keysAllCurrent true，consoleErrors=[]。

## 5. 失败与回退验证（R5）

通过审计自有的 fail-injection preload（只写审计目录，不改源码；page0 成功，任何 page>=1 的 fitz.render 抛 AUDIT_FAULT_INJECTED_FITZ_PAGE2PLUS）复测结果 results/r5-fitz-partial-fail.json：
- openMs=91.0、open 返回时 loaded=0（流式返回，正常）；最终 24/24 页 loaded、natural=1654x2339、placeholdersShown=0、atEndStrict=true；waitedMs=30226.6 ms，最后 17.1 s DOM 无变化。consoleErrors=0。日志出现预期的回退错误，但用户最终得到完整文档。
- 对照 baseline 同故障：24/24 全载（fitz-partial-fail-baseline.json）。R1 54c885c 同故障曾 1/24 + 23 个错误占位，已在 R4 修复；R5 保持通过。

其余回退（同样 30 s 窗口从 t0 计，避免之前 8 s 窗口的测量错误；旧无效记录仅留档，不作证据）：
| 条件 | 工具/文件 | openMs | 最终 loaded | atEndStrict | consoleErrors |
|---|---|---:|---:|---|---:|
| ZHIXU_DISABLE_FITZ=1，pdf24 | results/r5-disabled-pdf24.json | 14400.6 | 24/24 | true | 0 |
| ZHIXU_DISABLE_FITZ=1，docx5 | results/r5-disabled-docx5.json | 3868.1 | 5/5 | true | 0 |
| fitz-accel 模块加载为 null，pdf24 | results/r5-module-null-pdf24.json | 10794.5 | 24/24 | true | 0 |

这些 fallback 打开时间较慢是已有标准转换器路径（非流式快路径）；本项只看最终正确完整与无错误。R4 的 page-ready/fallback 状态机在 R5 只改预取分块，本轮复验均通过。

## 6. 功能、保真与打印顺序回归（R5）

**功能（无真实打印）**：functional-preview-r5.json，summary passed=60 failed=2 total=62，fatalError=null，consoleCounts.total/errors/exceptions/logErrors 全 0。唯一两条 FAIL 与 baseline 完全相同：edit/undo-restores-html、edit/redo-restores-bold-html（详见 baseline functional-preview-baseline.json；textMatches=true，html 属性顺序/串行化差异是基线既有，不是优化引入）。功能回归覆盖/通过：启动空文档、大 PDF 占位与最终全载、DOCX 打开在旧 pdf24 上旧图可滚、tabs 3 个/切换后 loaded、自然尺寸、粗体修改与 dirty/canUndo、undo/redo 状态、保存确认对话框、.bak、原 input SHA 不变、已写 DOCX ZIP 可读、bold 标记 27→303、pdf5 第三 tab、缩放 125/100/fit-width、打印对话框设置与范围解析（无效输入、越界错误）、取消且 printConfirmClicked=false、最终无 busy 且 loaded。

**逐页保真**：对最终全载后的 pageEls img.src 做 SHA。R5 与 baseline：DOCX 5/5、PDF24 24/24、PDF5 5/5 页图 sha256 逐页完全相同（json: fidelity-preview-r5.json、-pdf24.json、-pdf5.json；对照 fidelity-preview-baseline*.json；图在 page-images/r5-*）。consoleErrors 均 []。样例 DOCX hash：a4d83849…、b2c69704…、b3501258…、291e5b37…、b273ab98…（和 baseline/前轮一致）。这是与 baseline 的严格等值，不是 OCR/语义判断；无可读性差异。

**打印顺序/duplex（只读与内存/临时文件级，未打印）**：results/print-order-preview-r5.json：mainChangedBecauseRound3=true（main 因 doc:page-ready 改过），duplexPlanUnchanged=true，printServiceUnchanged=true，sidecarUnchanged=true，allDuplexPlansMatchBaseline=true，preparedOrderMatchesSelected=true，preparedFilesExist=true。直接 preparePrintImages([1,2,3,5]) 返回 count4、pageOrder [1,2,3,5]、names docx-page-1.png/docx-page-2.png/docx-page-3.png/docx-page-5.png；纯 planner 的 5-all、5-range-1-3-5、24-all、odd-only、even-only、single3 各结果都与 baseline 相同。无打印作业提交。

**语法与启动**：node --check 对 candidate3-src 的 src/lib/doc-service.js、src/main.js、src/renderer/app.js、src/preload.js、src/lib/fitz-accel.js、src/lib/duplex-plan.js 均 exit0；python ast.parse(src/lib/fitz_sidecar.py) 通过；全部 R5 preview-bench 18/18 + 追加4/4 个场景 ok，consoleErrorCount=0；所有 interactive/fidelity/pending/fallback 测试 consoleErrors 为 []。

## 7. 前序阻断与回归的关闭轨迹

- **R1 54c885c**：流式预览初版在 PDF page>=1 fitz 失败注入下只 1/24、23 个空白占位/错误；baseline 24/24。属阻断，报 lead/optimizer。另首轮 allLoaded 比 baseline 慢 11.5–13.4%。
- **R4 ca203b0**：修复了部分失败回退，R4 同注入到 24/24（fitz-partial-fail-candidate2.json），并引入 page-ready 唤醒；但 PREFETCH_BATCH=64 导致交错的 allLoaded 明显回归：PDF24 1222.9→1709.2（+39.8%）、PDF5 216.5→307.2（+41.9%）、DOCX +1.0% 同量级；scroll nextRaf 8 样本中 5/8≥250 ms（中位约317.55）。已报、不通过验收。
- **R5 5582e16**：仅恢复分块预取（PDF24 chunk=4，pdf5 chunk=2，docx 1+2+2）并保留 page-ready/失败回退。上述 R4 的 allLoaded 回归已消失（+2.6%/−2.8%），scroll 高帧从 5/8 降到 2/8、中位 317.55→3.6 ms；partial-fail 回退仍 24/24。

## 8. 非阻断残余与限制（不得省略）

1. **DOCX5 没有明显首屏收益，且全载小幅退步。** firstVisibleDomMs n=5 1.02×（−1.9%，噪声内持平）；allLoaded +4.2%（n=5）/ +5.7%（n=3）。不能称 DOCX 获得预览提速；此小幅代价是当前候选的已知残余，未达到阻断标准（幅度小、无功能损失、PDF 主受益场景明显）。
2. **加载期立即输入会重渲染整轮，推迟首图。** n=3 ack 正常（中位1626.3 ms，之后最终loaded5/dirty）；首图直到约 6.0 s 的重渲完成才出现。若追求“边打边看”的 UX 需另案处理，但无数据丢失、无卡死，属非阻断。
3. **goPage 偶发慢帧未完全消失。** 合并 8 样本有 2 个 349/282.8 ms 高值（中位3.6）；baseline 13 样本 3 个高值（中位11.6）。没有统计证据证明相对回归，也不能说已消灭。goPageCallMs 本身 0.6 ms，目标页/全页最终正确。
4. 计时 n=3（DOCX n=5），有 Windows 桌面/OS 噪声；正式 R5 采用同窗口交错缓解，但不宣称统计显著。R4 时期的额外 baseline-r4 窗口有明显漂移，未用于 R5 判定（R4 的结论以当时交错 A/B 为准；那份 baseline-r4 的 pdf24 open 中位应为 1283.7 ms，早先误引 1517.8 已更正，与本 R5 报告无关）。
5. 未做 OCR/语义评审；逐页保真=与 baseline 全载后的 PNG sha256 完全相同（所以只证明等价，不证明 baseline 自身绝对正确）；firstVisiblePainted 未作依据。未实体打印（禁止）；原生“另存为”文件对话框未测（本轮功能只走保存确认/已有路径）；本轮没有重新做 R2 的编辑/undo/redo 像素/编辑后打印专题（只做了本轮要求的功能回归）；不声称这些范围通过。

## 9. 复现与关键文件

工作目录：C:\Users\Shadow\Documents\deepseek-harness\default-workspace\perf-preview-audit

- R5 官方交错 A/B：node preview-bench.mjs --root=./baseline-src --label=r5-ab-base-1 --reps=1 --scenarios=open-docx5,open-pdf24,open-pdf5 --out=results/r5-ab-base-1.json（其余 run 同理；顺序见 r5-ab-summary.json）；汇总脚本结果 results/r5-ab-summary.json。
- 交互：node interactive-preview.mjs --root=./candidate3-src --label=r5-interactive --reps=3 --which=tab,scroll,input --out=results/interactive-candidate3-n3.json（以及 scroll5 的 5-run 补样）；基线同脚本。
- 部分失败回退：node fitz-fallback-audit.mjs --root=./candidate3-src --label=r5-fitz-partial-fail --out=results/r5-fitz-partial-fail.json --waitMs 30000。
- 禁用/无模块回退：同脚本加 --disable-fitz --no-preload --file=pdf24.pdf；module-null 用 $env:NODE_OPTIONS="--require …\no-fitz-preload.cjs"（审计侧 preload 只注入 NODE_OPTIONS；waitMs 30000）。
- 功能：node functional-preview.js --label=functional-preview-r5 --root=./candidate3-src --out=results/functional-preview-r5.json --timeout=240000；退出码 1 是因为同时存在的两条 baseline HTML 串行化 FAIL，非崩溃。
- 保真：node fidelity-preview.mjs --root=./candidate3-src --label=r5-docx --out=results/fidelity-preview-r5.json；PDF24/PDF5 用 fidelity-preview-pdf.mjs / -pdf5.mjs。
- 打印顺序：node print-order-preview.js --root=./candidate3-src --label=r5 --out=results/print-order-preview-r5.json（无真实打印）。
- 总汇：results/r5-final-summary.json；机器可读证据清单：results/evidence-manifest.json。报告 sha256 见 manifest。

2027-01-01 · perf-auditor（独立）