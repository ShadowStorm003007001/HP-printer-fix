# 第二轮性能优化独立审计报告（P0a / P0b / P1）

- 日期：2027-01-01（Asia/Shanghai）
- 审查：perf-auditor（独立审计；不采信 optimizer 自报数字）
- 基线：e185b990e1bbb286c6de0a08426b70630b286b0b（tag perf-review-baseline-e185b99）；从该提交 git archive 出来的只读副本 ./baseline-src
- 候选：ba2fd6f4c31bdff7c094aaa705f68eaba51d9511（分支 perf/review-round2，HEAD；审计前后 git status 均为空）
- 范围：e185b99..ba2fd6f 的 P0a（编辑/撤销重做后全页 settle）、P0b（连续输入 ack）、P1（fitz worker 空闲内存），以及首次打开、启动、回退、功能、位图、打印页序的回归审查。
- **最终裁决：PASS（在已测范围内无阻断回归；主目标收益显著）。** 本报告同时保留非阻断限制：600 ms 停顿后进入页面重建再输入仍要等约 2.4 s ack；fitz 运行期失败回退时第 1 页 31 px 偏移是基线已有行为；两条 HTML 字符串断言基线也失败；未做实体打印和 OCR。

## 1. 约束与审计边界

- 只读仓库 zhixu；所有脚本、结果、日志、profile、截图、临时页图只写入 perf-round2-audit/。
- **没有调用 main.printStart、printPass、ZhixuPrint 或系统打印 API，没有提交真实打印作业。** 只直接调用 DocSession.preparePrintImages 让它把 PNG 写进审计目录的临时文件夹（print-order-tmp/），以及读取页面 data URL。
- 正式基线/候选各 5 场景 × 3 reps（30 个 fresh Electron 进程，每个 fresh ZHIXU_USER_DATA profile），同机同命令，n=3 中位数为主。
- 正式号段无其它并发重型进程：开始时仅有常驻 node PID 9672（billion-context）；前后进程检查只余该常驻 node。无遗留 Electron、dsoffice、Python worker。
- 审计后 git status 为空，HEAD 仍为 ba2fd6f4c31bdff7c094aaa705f68eaba51d9511。全部改动生产文件通过 node --check，审计脚本同样通过。

## 2. 审查对象与方法

候选改动（git diff --numstat e185b99..ba2fd6f）：
- src/lib/doc-service.js +109/-35：编辑后的 DOCX 显示快照 PDF 重建（exportSnapshot → convert → fitz.info → 换 docxPdf、version/revision 校验、单飞、清理旧缓存、按 revision 重新预取）；fitz fallback 和 displayFailed 状态。
- src/lib/fitz-accel.js +3/-1：fitz 默认 worker 从 6 降为 2（ZHIXU_FITZ_WORKERS 可覆盖）。
- src/renderer/app.js +17/-3：编辑意图后把全页刷新 debounce 到 600 ms（version 改变时 editIntentPending ? 600 : 50），输入操作设置该意图。
- tests/perf/round2-bench.mjs、round2-lib.mjs 仅测试辅助，未作为结论依据。
- src/main.js、src/lib/duplex-plan.js、src/lib/print-service.js、src/lib/fitz_sidecar.py 与基线 hash 相同。候选的 stale render 取消/优先级逻辑在本轮引入前已存在于 e185b99，本轮只复核行为。

计时口径（run.mjs，三轮均相同）：
- 真 Electron 窗口 + CDP，performance.now() 在页面内计时。
- 每个场景单独 fresh Electron，waitReady 等窗口加载、API 就绪和字体列表加载完成（#fontFamily options>1）后再安装探针 + 200 ms；启动时加 --disable-background-timer-throttling、--disable-renderer-backgrounding、--disable-backgrounding-occluded-windows。
- open：window.openDocument 的 resolve 时间（docxResolvedMs）以及到达严格全页就绪的 totalMs；再单独 open pdf24。
- startupdoc：带 DOCX 参数启动到 tReady / tTab / tSettled / tFonts。
- edit：打开 docx5 并稳定后，依次 sendText('a')、sendText('b')、undo、redo、undo、redo。每一步 ack = appState.version 增大；settleMs = ack 后到严格全页就绪；totalMs = 从发出操作起（含 ack）。六步各为一次样本，三轮取中位数。
- rapidtype：打开 docx5 稳定后 sendText('a')，等 ack，sleep 150 ms 后 sendText('b')，等 ack，再 sleep 150 ms 后 sendText('c')，等 ack，再 waitSettledStrict。aAckMs/bAckMs/cAckMs 是本步发起到 ack；bEffectiveAckSinceStartMs 从第一个 a 起算；totalToSettledMs 从第一个 a 起算到严格 settle。
- memory：fresh 进程 waitReady → HeapProfiler.collectGarbage → sleep 250 → PowerShell 按进程树汇总 WorkingSet64 / PrivateMemorySize64；之后按脚本序列 idle → 打开 docx5 → zoom150 → zoom100 → close → 3 次 reopen/reclose → 打开/关闭 pdf24。下表均为 PrivateMemorySize64 中位 MB，除注明 WS。
- 严格 settle（waitSettledStrict，8 ms 轮询）：activeTabId 正确；meta.pageCount === pageEls.length；每页 hasImage、img.complete 且 naturalWidth>0；无可见 placeholder、opening/progress 为 0、loading.hidden=true、pageLoadBusyTabId=null、refreshTimer=0；且每页 page key 以当前 appState.version 开头。相比只看旧图/旧 DOM，它要求重渲染后当前版本的真实新图。所有场景三轮结束均满足；consoleErrors 全部为 0（共 30 个 run）。

## 3. 正式 A/B 结果

基准时间（UTC）：baseline 12:40:59.268–12:48:44.741；candidate 12:52:28.701–12:56:17.134。先 baseline 后 candidate（非交替随机化）；同一台 i5-10210U 4C/8T、8.3 GB、Node 26.15.1、Electron 39.8.10。
结果文件：results/baseline.json、results/candidate.json；每场景 errors 为空，所有 run 的 consoleErrors 为空。

### 3.1 P0a：编辑/撤销/重做后的页面稳定

单位 ms，均为三轮中位数。speedup = baseline / candidate。

| 操作 | baseline ack | candidate ack | baseline settle（ack 后） | candidate settle（ack 后） | baseline total（含 ack） | candidate total（含 ack） | total 提速 |
|---|---:|---:|---:|---:|---:|---:|---:|
| type-1 | 373.5 | 366.8 | 12220.1 | 2726.2 | 12593.6 | 3094.2 | 4.07x |
| type-2 | 199.6 | 210.8 | 12162.3 | 2565.5 | 12361.9 | 2776.3 | 4.45x |
| undo-1 | 1450.0 | 1450.7 | 12329.4 | 2578.4 | 13779.4 | 4024.5 | 3.42x |
| redo-1 | 1438.8 | 1443.4 | 12255.3 | 2563.2 | 13694.1 | 4021.2 | 3.41x |
| undo-2 | 1423.8 | 1439.1 | 12225.1 | 2583.7 | 13638.1 | 4055.6 | 3.36x |
| redo-2 | 1420.0 | 1432.2 | 12268.4 | 2576.0 | 13699.8 | 3999.1 | 3.43x |

- 六步 settle-after-ack：baseline 中位 12220.1–12329.4 ms → candidate 2563.2–2726.2 ms，为 **4.48–4.78x 提速**。
- 含输入 ack 的 total（用户实际等全页稳定的时长）：12361.9–13799.4 → 2776.3–4055.6 ms，**3.36–4.45x 提速**。
- ack 本身基本不变（type-1 373.5→366.8；type-2 199.6→210.8；undo/redo 约 1420–1450 ms 两侧同量级）；提速来自 ack 后的重渲染时间缩短，不是把工作量藏到 ack 前。
- 三轮原值（baseline / candidate）：type-1 total [12572.2,12593.6,13502] / [3010.1,3094.2,3112.5]；type-2 [12313.2,12361.9,12837] / [2772.3,2776.3,2818.6]；undo-1 [13648.4,13779.4,14541.1] / [3994.9,4024.5,4087.3]；redo-1 [13629.4,13694.1,14364] / [3994.6,4021.2,4021.5]；undo-2 [13584.6,13638.1,13652.5] / [4009.7,4055.6,4121.1]；redo-2 [13657.6,13699.8,13814.2] / [3982.7,3999.1,4038.5]。全部六步的单轮值也表现为候选更快。

### 3.2 P0b：150 ms 间隔三连输入

| 指标 | baseline 中位 | candidate 中位 | 比较 |
|---|---:|---:|---:|
| aAckMs（第 1 字） | 339.0 | 362.5 | 0.94x（慢 23.5 ms，两侧区间重叠，视为未改善/噪声） |
| bAckMs（第 2 字） | 2535.1 | 219.1 | **11.57x 提速** |
| cAckMs（第 3 字） | 2464.3 | 201.0 | **12.26x 提速** |
| bEffectiveAckSinceStartMs | 3023.9 | 723.8 | 4.18x |
| settleWaitMs（c ack 后） | 12181.4 | 2702.3 | 4.51x |
| totalToSettledMs（从 a 起） | 17827.3 | 3757.6 | **4.74x 提速** |

三轮原值：baseline a [333.4,339,399.1] / candidate [334.9,362.5,363]；b [2518.3,2535.1,2591.2] / [203.4,219.1,219.8]；c [2457.8,2464.3,2469] / [178,201,206.8]；settleWait [12160.4,12181.4,12297.7] / [2662.7,2702.3,2711.5]；totalToSettled [17800.3,17827.3,18058.5] / [3756.4,3757.6,3782.2]。三个重复的原值也无异号。
结论：连续敲击时 b/c 的 ack 从 ~2.5 s 降到 ~0.2 s，全页最终 settle 从 17.8 s 降到 3.76 s；首字 ack 无改善（不是明显的新回归）。

### 3.3 P1：内存（PrivateMemorySize64 中位 MB；WS 另注）

| 阶段 | baseline private | candidate private | 变化 | baseline WS | candidate WS |
|---|---:|---:|---:|---:|---:|
| idle | 2142.5 | 1026.9 | -52.1% | 751.6 | 532.3 |
| 打开 docx5 | 2356.9 | 1232.8 | -47.7% | 1056.8 | 823.5 |
| zoom 150 | 2393.7 | 1266.8 | -47.1% | 1128.6 | 892.6 |
| zoom 100 | 2401.9 | 1275.0 | -46.9% | 1100.1 | 898.7 |
| 关闭 docx（第 1 次） | 2299.3 | 1172.7 | -49.0% | 937.7 | 744.4 |
| reopen 1 / reclose 1 | 2391.1 / 2288.5 | 1268.1 / 1166.8 | -47.0% / -49.0% | 1086.6 / 931.2 | 853.2 / 698.0 |
| reopen 2 / reclose 2 | 2379.7 / 2274.8 | 1263.9 / 1157.7 | -46.9% / -49.1% | 1074.0 / 916.1 | 848.7 / 687.6 |
| reopen 3 / reclose 3 | 2374.8 / 2272.9 | 1265.9 / 1163.5 | -46.7% / -48.8% | 1071.2 / 916.3 | 849.4 / 694.1 |
| pdf24 打开 / 关闭 | 2366.4 / 2361.7 | 1249.6 / 1244.2 | -47.2% / -47.3% | 1029.9 / 1026.1 | 792.1 / 787.6 |

- idle private 2142.5 → 1026.9 MB（**-52.1%，约 2.09x**），idle WS 751.6 → 532.3 MB（-29.2%）；进程树进程数 idle 12 → 8、docx 打开 14 → 10。
- 三次 reopen/reclose 后 candidate 将 private 稳定在 1157.7–1166.8 MB（baseline 2272.9–2288.5 MB）；没有可重复的单调增长。关闭后相对 idle 仍多约 130 MB，baseline 也同样（~130 MB），所以不是本轮引入；没有宣称该残留被消除。
- 所有内存轮次 consoleErrors=0；三轮 original 读数见 candidate.json 的 memory.*.all。

### 3.4 首次打开、启动等附带计时（未设门槛，按实报告）

| 指标 | baseline 中位 | candidate 中位 | 比较 |
|---|---:|---:|---:|
| open docxResolved | 3576.8 | 1973.4 | 1.81x |
| open docxTotal（严格 settle） | 3577.6 | 1973.9 | 1.81x |
| open pdf24Total | 948.5 | 986.5 | 0.96x（慢 38.0 ms / 4.0%，小幅回退） |
| open closeMs | 1466.3 | 1159.8 | 1.26x |
| launchToReadyMs | 952.0 | 698.0 | 1.36x |
| startupdoc tReady | 1078 | 685 | 1.57x |
| startupdoc tTab | 5049 | 2722 | 1.85x |
| startupdoc tSettled | 5170 | 2815 | 1.84x |
| startupdoc tFonts | 5785 | 3373 | 1.72x |

首次 DOCX 打开从 3.58 s 到 1.97 s，启动后完整稳定从 5.17 s 到 2.82 s。pdf24 的 +38 ms（4.0%）与 baseline 三轮范围 [886.8,956.0]、candidate [972.3,1027.3] 不重叠，是 P1 worker 减少后的小幅权衡/回退，非阻断，也不应报为提速。open/startup 的三轮离散较大（baseline open docx 2372.7–4603.8），所以小幅百分比指标的解释力有限。其余 pre-open 时间（edit.prepOpenMs 1892.1→1957.5，rapidtype 1920.5→1939.4）为准备阶段，未计入表中 ack/settle 门槛。

## 4. 功能与保真回归

### 4.1 真 Electron 全流程 UI 回归（与 baseline 同脚本对照）

命令（在 perf-round2-audit 下，均 fresh profile）：
    node functional-round2.js --label=round2-candidate --root=../zhixu --out=results/functional-round2-candidate.json
    node functional-round2.js --label=round2-baseline --root=./baseline-src --out=results/functional-round2-baseline.json

- candidate 与 baseline 都是 **60 passed / 2 failed / 62 total，fatalError=null，consoleCounts 全 0**；失败的名字与 detail 逐项相同：
  - edit/undo-restores-html：htmlLen 46389 对 beforeLen 43356，matches=false，textMatches=true；
  - edit/redo-restores-bold-html：htmlLen 41583 对 beforeLen 38679，matches=false，textMatches=true。
- 这两个是 baseline 已有的 LibreOffice HTML serialization 属性顺序/长度差，不是本轮引入；按上一轮口径记为 non-blocking divergent serializer，不当成通过。除这 2 项外，以下 60 项均过：启动空文档/welcome、PDF24 占位到全页、旧文档不被新 opening 冻结且可 goPage、DOCX 占位/自然尺寸、多标签切换、selectAll→bold→dirty/canUndo、undo→canRedo、redo、保存确认/.bak/原输入 sha 不变/zip 可读/粗体标记 27→303、第三条 pdf5 tab、打印设置/页码解析/越界验证、取消打印（未提交）与最终无 busy。
- 本轮仍禁止实际打印；只打开打印对话框并点取消，并静态/函数级核对页序（见 4.5）。

### 4.2 页面像素/撤销重做（pixel-round2.mjs + fidelity-round2.py）

从真界面抓 5 页的 page img data URL（1270×1796）后做 SSIM（8-bit 灰度，Gaussian sigma 1.5）+ MAE。结果在 results/pixel-candidate.json、pixel-baseline.json、fidelity-round2-metrics.json；页图在 page-images/{candidate,baseline}/。

- **候选与基线初始页面逐页 hash 完全相同**（5 页；baseVsCandidate_before SSIM mean=1、min=1、MAE=0）。
- 候选：选全选 + Bold 后 dirty=true、v2、canUndo=true；与 before 的 SSIM mean 0.982447 / min 0.966925（MAE 1.916，changedPct 2.343%），画面确实全篇加粗，无缺页；undo 后逐页 hash 精确等于 before（SSIM 1），redo 逐页精确等于 bold（SSIM 1）。
- baseline：undo 后不是 before（SSIM mean 0.960858，undoPageHashesEqualBefore=false），是基线已有行为；候选对 undo/redo 的像素恢复更准确，不是回归。
- 候选 bold 对基线 bold：SSIM mean 0.951154 / min 0.935886，MAE 3.520，changedPct 5.128%。两边都是可见的加粗，文字/分页一致；这是编辑后改走 exportSnapshot→convert→MuPDF 与基线旧 editor 位图的渲染 AA/字重差异，非逐像素相同。没有 OCR，因此只声明像素统计 + 目视样本（page1 全页已查）支持“可接受的渲染路径差”，不宣称所有字符已机器核验。before 基础像素完全一致、undo/redo 可逆是硬证据。
- 数据中 baseline bold 对 before 的 SSIM mean 0.947135 / min 0.92823（参考：候选加粗变化幅度反而略小但明显可读）；未出现内容丢失证据。

### 4.3 targeted 边界（单次探索性样本，不冒充 n=3；targeted-round2.mjs）

- **输入停顿超过 600 ms 后重建期间再输入**：先 sendText('a') 等 ack，等 pageLoadBusyTabId!=null 后再 sendText('b')。候选 aAck 354.1，aAck→busy 608.9 ms（总 963），bAck 2381.8，之后 settle 2508.7，total 5870.6；baseline aAck 346.2，aAck→busy 62.5，bAck 2640.7，settle 12174，total 15241.3。候选的 bAck 仍约 2.4 s，和 baseline 的 2.64 s 同量级（相对还快约 10%），不是新增回归；这说明 600 ms debounce 只处理连续敲击，停顿触发的旧快照重建仍按旧 job 队列走。afterAAck loaded5、keysAllCurrent=false；afterSettle imagesChanged=true、loaded5，说明 600 ms 延迟不是永久旧图。
- **页面重建中 undo**：候选 undoAck 3550.2，settleWait 2592.1，total 7099.2；baseline 3835.2 / 12233.7 / 16493.6。候选 undo 后 dirty=false、canRedo=true、loaded5、逐页 SHA 等于初始 before（baseline 因旧 quirk 不等于）。ack 偏慢是基线既有调度限制，整体候选仍 2.3x 快；无阻塞回归。
- **Save As 的IPC路径（绕过原生窗口）**：直接 api.invoke('doc:save', targetPath) 写审计 work/saveas-candidate.docx（是预置旧目标的副本）；edit total 3046.8 ms，dirty=true、canUndo=true、v2；保存后 ok/saved=true、savedPath=target、stateDirty=false、v3。originalInputUnchanged=true、backupEqualsPreexisting=true、editedOutputDifferent=true，zip 有 22 个条目；baseline edit total 12407.6 ms 同样通过六项 checks。原生 dialog:save-as 窗口未自动操作，这是限制，不等同于测过原生对话框。
- 这些 targeted 均为一次 fresh Electron 样本；数值不得并入 n=3 的 summary。

### 4.4 fitz 回退（env / module-null / runtime render throw）

- ZHIXU_DISABLE_FITZ=1：results/fallback-disabled.json。docx openResolved 15304.2，严格 settle 后 5 页全 loaded、natural 1270×1796、keysAllCurrent true、placeholder 0、missingFonts=[Courier]、metaEditable true；pdf24 10092.9、24 页全载 1654×2339。consoleErrors=0。trace 显示 initDocx 时 fitz 不可用后走旧 editor 位图；无未捕获异常。
- module null（NODE_OPTIONS --require ./no-fitz-preload.cjs，使 getFitzAccelerator 返回 null）：results/fallback-module-null.json。docx 15211.6 / pdf24 10163.4；5/24 页全载、natural 正确、keysAllCurrent true、consoleErrors 0。preload 只拦截 doc-service 的 fitz-accel 请求。
- runtime render fault（./fitz-runtime-fail-preload.cjs 让 client.render 抛 AUDIT_FAULT_INJECTED_FITZ_RENDER，fitz.info 正常）：results/fallback-runtime.json。docx 15248.5 / pdf24 10272.2；5/24 页全载、natural 正确、keysAllCurrent true。renderer consoleErrors=0，但主进程 stderr 确有 5 条 “PyMuPDF 页面渲染失败，回退编辑器位图” + “PDF 加速渲染失败，回退内置转换器” AUDIT_FAULT 栈，trace 证实正常走 fallback 而不是没触发。
- 三条回退均可达全页；ZHIXU_DISABLE_FITZ=1 及 module-null 下界面没有保真降级（页面仍来自旧 editor 路径，与 baseline 一致）。**注意**：runtime-fault 的 page1 与 disabled page1 相比有 +31px x/y 平移（ink bbox 234,369..1024,1739 → 264,400..1054,1769），SSIM normal-vs-runtime 0.9289（normal-vs-disabled 0.9867）；其余页逐 hash 一致。baseline 在同样 runtime 注入下逐页 hash 与 candidate runtime 完全相同（candidate runtime pages f7715e11523d:82657, 6a7e890d0af3:198893, 3a823a8c757a:176516, 2a686e2b1251:189947, 2ea2c0335954:131237；baseline disabled/candidate disabled 也逐页相同）。这是 e185b99 已有的 deferred-editor 时序行为（holder.ed 在 getInfo/setViewport 前赋值，page1 可能用未设置 viewport 的 editor.render），不是本轮优化引入；应计作未修复的既有边界，不能报为“完美回退”。
- 对应页图/指标：page-images/fallback-*/page1..5.png、results/fallback-images-*.json、fidelity-fallback-page1.py。

### 4.5 打印页序 / duplex 计划（未真实打印）

- results/print-order-candidate.json / print-order-baseline.json：candidate 7 个 checks 全 true —— mainUnchanged、duplexPlanUnchanged、printServiceUnchanged、sidecarUnchanged、allDuplexPlansMatchBaseline、preparedOrderMatchesSelected、preparedFilesExist。
- 直接 DocSession.init→settle→preparePrintImages([1,2,3,5]) 返回 count=4、pageOrder=[1,2,3,5]、文件名 docx-page-1/2/3/5.png，133 ms（baseline 134 ms）；只写 print-order-tmp。
- 纯 planner 与 baseline 逐案相等：5-all selected[1..5]→odd[1,3,5] evenDesc[4,2] backPlan[0,4,2] blank1；5-range-1-3-5→odd[1,3,5] evenDesc[2] backPlan[0,0,2] blank2；24-all odd1..23 evenDesc24..2 backPlan=evenDesc；odd-only[1,3,5]→[0,0,0]；even-only[2,4]→[4,2]；single3→[0]。
- 源文件 hash 与 baseline 相同，且 main.js 未改，因此打印顺序/双面计划未受本轮改动影响。未调用 printStart/printPass/真实打印。

### 4.6 错误与语法

- 正式 A/B 30 个 run 的 consoleErrors 全部为空；functional 60/62 的 consoleCounts 为 {total:0,errors:0,exceptions:0,logErrors:0}；targeted、print-order、fallback 均 consoleErrors 0（runtime fault 的预期主进程 stderr 是注入故障证据，不是 renderer console）。
- node --check 通过：src/lib/doc-service.js、src/lib/fitz-accel.js、src/renderer/app.js、run.mjs、targeted-round2.mjs、pixel-round2.mjs、functional-round2.js、print-order-audit.js。

## 5. 残余风险、限制和不能声称的东西

1. P0a/P0b/P1 的正式 n=3 只用了 docx5.docx（全部场景）+ PDF24 的打开/内存；没有覆盖其它 DOCX/PDF 文档、超长文档、特殊字体/大图、并发打字/粘贴/撤销混合压力。
2. 600 ms idle debounce 只解决连续敲击。明确等待 >600 ms busy 后 sendText('b') 仍需 ~2.38 s 才 ack（baseline 2.64 s，不是回归）；页面重建中 undo 的 ack 3.55 s（baseline 3.84 s）。这是仍需接受的残余延迟，不能声称“任何输入都即时 ack”。
3. P1 的 6→2 worker 让 idle private −52%，但 pdf24 首次打开 948.5→986.5 ms（+4%）小幅退步，应如实披露；不影响本轮核心目标，不是阻断。
4. 编辑后显示路径不是逐像素等同基线（候选 bold vs baseline bold SSIM 0.951）；与当前 before 的差异 candidate 0.982 / baseline 0.947；目视内容/分页/加粗正确，undo/redo 像素可逆更强。未做 OCR，不能声称全字符识别级一致。PDF 的页面与 fallback 的 page1 31 px 既有偏移也不应被“没有回归”掩盖。
5. fitz runtime fault 的 page1 +31px 是基线已有；本轮没有修它；若用户要求所有故障模式完全同画面，这仍是已知限制。
6. 未实际向任何打印机提交作业；打印页序/duplex 是源代码未改 + 函数级/输出页名核对，不是端到端真实打印验证。原生 Save As 文件对话框未点，只测其后的同一 doc:save 路径。
7. 反证限制：baseline 先行、candidate 后行，不交替也不随机；CPU 频率/OS 缓存漂移未知。n=3 且部分基线方差大（open docx 2372.7–4603.8），小差异（pdf24 +4%、首字 ack 0.94x、pre-open 0.97x）不应当作确凿性能结论。
8. 所有 benchmark 运行时没有其它重负载；没有验证多用户/多窗口并发、断网、系统打印服务存在性。
9. 本报告只对 ba2fd6f4... 有效；之后任何源码变动需要重跑。

## 6. 结论（逐项）

| 项 | 判定 | 依据 |
|---|---|---|
| P0a 编辑/撤销重做后全页 settle | PASS | settle 4.48–4.78x；total 3.36–4.45x（n=3 六步中位）；原值同向；undo/redo 结果正确 |
| P0b 连续输入 ack | PASS（有边界） | b/c ack 11.57/12.26x，totalToSettled 4.74x；aAck 未改善；>600ms 停顿再输入仍 ~2.38s ack（基线已有，非新回归） |
| P1 内存 | PASS（有代价） | idle private −52.1%、WS −29.2%、进程 12→8；反复 reopen 无增长；pdf24 open +4% 小幅退步 |
| 功能/保存/回退/打印页序 | PASS（有说明） | functional 60/62 两侧同 2 个 baseline serializer 差；fallback 三路径全页加载；4 页 prepared 顺序正确 + 6 个 planner case 相等；source hash 未改；未实打印 |
| 保真 | PASS（有披露） | before 像素全同；bold 可读且内容/分页一致，但 SSIM 0.951 vs baseline bold；undo 精确回原、redo 精确回粗体；未 OCR |

**总报告结论：PASS — 在审计可复现范围内无阻断回归，P0a/P0b/P1 三项目标均有实质收益。** 以上 1–9 项是必须保留的限定，不将其解读为“所有场景完美”或“100% 保真”。

## 7. 复现与证据索引

在 C:/Users/Shadow/Documents/deepseek-harness/default-workspace/perf-round2-audit 下：

    node run.mjs --root ./baseline-src --label baseline --reps 3 --scenarios open,startupdoc,edit,rapidtype,memory --out results/baseline.json
    node run.mjs --root ../zhixu --label candidate --reps 3 --scenarios open,startupdoc,edit,rapidtype,memory --out results/candidate.json
    node targeted-round2.mjs --root ../zhixu --label=targeted-candidate --out results/targeted-candidate.json
    node targeted-round2.mjs --root ./baseline-src --label=targeted-baseline --out results/targeted-baseline.json
    node pixel-round2.mjs --root ../zhixu --label candidate --out results/pixel-candidate.json
    node pixel-round2.mjs --root ./baseline-src --label baseline --out results/pixel-baseline.json
    node print-order-audit.js --root ../zhixu --label=candidate --out=results/print-order-candidate.json
    node print-order-audit.js --root ./baseline-src --label=baseline --out=results/print-order-baseline.json
    node functional-round2.js --label=round2-candidate --root=../zhixu --out=results/functional-round2-candidate.json
    node functional-round2.js --label=round2-baseline --root=./baseline-src --out=results/functional-round2-baseline.json
    node run.mjs --root ../zhixu --label fallback-disabled --reps 1 --scenarios open --out results/fallback-disabled.json        # 环境 ZHIXU_DISABLE_FITZ=1
    # module-null/runtime：NODE_OPTIONS=--require ./no-fitz-preload.cjs 或 ./fitz-runtime-fail-preload.cjs，同上 --label fallback-module-null / fallback-runtime

关键证据（全部在 perf-round2-audit/）：
- 正式数字：results/baseline.json、results/candidate.json（均有 summary 的 n/min/median/max/mean/all）
- UI：results/functional-round2-{baseline,candidate}.json、results/round2-* sel*.html
- 像素：results/fidelity-round2-metrics.json、results/pixel-{baseline,candidate}.json、page-images/{baseline,candidate}/
- 边界：results/targeted-{baseline,candidate}.json
- 回退：results/fallback-*.json、results/fallback-images-*.json、page-images/fallback-*、logs/
- 页序：results/print-order-{baseline,candidate}.json、print-order-tmp/
- 脚本：run.mjs、lib.mjs、targeted-round2.mjs、pixel-round2.mjs、fidelity-round2.py、fidelity-fallback-page1.py、print-order-audit.js、functional-round2.js、no-fitz-preload.cjs、fitz-runtime-fail-preload.cjs、fallback-image-check.mjs
