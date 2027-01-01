# 打印任务生成 ≥3× 独立复核报告（task-4）

**结论：PASS（按约定的 cold 打印任务生成时间为验收主判据）。** 对候选 `27cc1c8692d30f62bf9c651b26432cdd1a841894`（`perf/print-speed-3x`，审查时 clean），五个 cold 场景全部达到 3×：相对初跑冻结基线为 **35.74×–406.84×**，相对恢复重跑基线为 **32.65×–408.25×**。300dpi 尺寸与页数完整；保真差异集中在字缘抗锯齿和 DOCX 的 1px 左移，审查判为可接受但**不是逐像素相同**。warm 单列：PDF 仍快 34–61×，但 DOCX warm **没有**加速（0.79×/0.84×），因为基线同 session 的 PNG 缓存已命中；cold 验收不依赖 warm，也不把 warm DOCX 说成提速。

- 审查角色：perf-auditor，独立脚本/测量；不采信 optimizer 的 `tests/perf/print-bench.mjs` 或自报数字，不对仓库做修改。脚本、截图、结果只写 `perf-print-audit/`。
- 审查日期：2027-01-01（+08:00）。初跑基线 16:01:44–16:11:32；候选正式跑 16:22:07–16:23:29；恢复基线 16:23:46–16:32:52。
- 没有提交真实打印作业：所有程序化场景止于 `DocSession.preparePrintImages` 的 Promise 返回；UI 回归只开打印对话框、改范围、校验后点取消，`printConfirmClicked=false`。没有调用 printStart/printPass 或任何打印机 API。

## 1. 审查对象与变更面

- 基线 commit/tag：`e1c1709f36a44936cf28b01d023e6aa74e0d28d1` / `print-speed-baseline-e1c1709`。
- 候选：`27cc1c8692d30f62bf9c651b26432cdd1a841894`，运行前后 `git status --short` 为空。
- `git diff e1c1709..27cc1c8 --stat` 仅两文件：`src/lib/doc-service.js` +128、`tests/perf/print-bench.mjs` +259（候选的测试文件未被本审查用作判据）。`main.js`、`duplex-plan.js` 与基线相同。
- 生产改动只涉及打印准备快路径：用已转成的 DOCX PDF / PDF 直接经 fitz 300dpi 批量渲染，加 24 项/96MB 的打印页 LRU；异常回退旧 `preparePrintImagesLegacy`；`reopenDocxBytes` 清缓存。
- 输入（复制在 `perf-print-audit/inputs/`，未改）：docx5.docx 96136B `E03F4952…9F26`；pdf5.pdf 322847B `C25371DA…25CD`；pdf24.pdf 1001128B `A4605B2B…3DAE`。原始文件全 hash 见 BASELINE.md 第 2 节。

## 2. 计时口径与环境

- 计时对象：`await DocSession.preparePrintImages(pageNumbers, outDir)` 的墙钟；起点是调用前，终点是 Promise resolve。包含首次转换器/fitz 初始化、300dpi 位图渲染、PNG 写盘与内部必要重试（同实际 printStart 的准备阶段）。不含 init/等待后台编辑器的 settle、结果校验、close。
- 每个 scenario×rep **新 Node 子进程**、新 DocSession；n=3。cold = init 后 await `_editorReady`/`docxPrefetch` 再 setImmediate 的**第一次** preparePrintImages。warm = 同 session 校验后立刻第二次调用，输出到新的空目录。
- 每个 outDir 调用前不存在（converter 的 mkdir 非递归；预建会 EEXIST 并静默落到 200dpi，已避开此坑）。质量校验逐张解码 PNG。
- 同机：Windows 10.0.26300 x64，Intel i5-10210U（8 logical CPUs），8.329GB RAM，Node v26.15.1。每个场景 3 reps 顺序执行：docx5-all → docx5-range → pdf5-all → pdf5-range → pdf24-all。常驻的 billion-context node 保留，其余无 Electron/dsoffice 竞争者。未隔离 Windows 文件缓存/OS 调度，方差见第 6 节。
- 场景：docx5-all=[1,2,3,4,5]；docx5-range=[1,2,3,5]；pdf5-all=[1,2,3,4,5]；pdf5-range=[1,2,3,5]；pdf24-all=[1..24]。

## 3. 冷启动生成时间（主判据）

**表 1：cold `preparePrintImages` 中位数（ms）**。门槛=初跑基线中位数÷3。

| 场景 | 初跑基线中位（3 reps） | 恢复基线中位 | 候选中位（3 reps） | 对初跑 | 对恢复 | 3× 门槛（初跑） |
|---|---:|---:|---:|---:|---:|---:|
| docx5-all | 46349.081（46349.081 / 46046.539 / 48334.748） | 46119.795 | 157.207（193.587 / 157.207 / 112.580） | 294.83× | 293.37× | 15449.694 |
| docx5-range | 36564.174（37713.973 / 36564.174 / 36536.318） | 36690.322 | 89.873（94.386 / 89.278 / 89.873） | 406.84× | 408.25× | 12188.058 |
| pdf5-all | 4984.754（4984.754 / 5295.737 / 4913.690） | 4726.791 | 115.181（126.001 / 115.181 / 114.373） | 43.28× | 41.04× | 1661.585 |
| pdf5-range | 5385.316（4705.307 / 5385.316 / 7426.880） | 3946.441 | 85.197（84.027 / 88.994 / 85.197） | 63.21× | 46.32× | 1795.105 |
| pdf24-all | 22645.004（21645.617 / 22645.004 / 31499.405） | 20691.326 | 633.647（667.253 / 633.647 / 626.624） | 35.74× | 32.65× | 7548.335 |

- **5/5 场景 PASS，且两套基线、两种门槛都过。** 顺序、文件数和 PNG hash 均由本审查自己的脚本校验；每次 30 次调用（15 cold+15 warm）allValid=true，共 252 张候选 PNG，3 reps × cold/warm 的每页 SHA-256 完全一致（DP 确定性通过）。
- 等权场景中位数合计：初跑 115928.329 → 候选 1081.105 ms = **107.23×**；恢复 112174.675 → 1081.105 ms = **103.76×**。对照组门槛合计 38642.776 ms（初跑中位之和÷3）。该合计只作辅助，不替代逐场景结果。
- 保守压测（每场景取 baseline 最小 rep ÷ 候选最大 rep）：对初跑 237.86× / 387.09× / 39.00× / 52.87× / 32.44×；对恢复 237.92× / 387.59× / 36.69× / 40.03× / 30.24×。即不依赖中位数滤波仍 5/5 过 3×。
- 候选最慢单 rep / 对应场景初跑中位：docx5-all 193.587ms 仍 239.4×；pdf24-all 667.253ms 仍 33.94×。没有用 100× 目标要求本轮（本轮要求是 ≥3×）。

### warm（同 session 第二次调用，仅供分列披露，不纳入 cold 门槛）

| 场景 | 初跑基线 warm 中位 | 恢复基线 warm 中位 | 候选 warm 中位 | 倍率（初跑÷候选） | 倍率（恢复÷候选） |
|---|---:|---:|---:|---:|---:|
| docx5-all | 17.179 | 17.744 | 21.747 | 0.79× | 0.82× |
| docx5-range | 16.166 | 7.748 | 19.182 | 0.84× | 0.40× |
| pdf5-all | 4756.557 | 4474.750 | 110.322 | 43.12× | 40.56× |
| pdf5-range | 6260.858 | 3824.340 | 103.260 | 60.63× | 37.04× |
| pdf24-all | 21950.670 | 20557.604 | 601.680 | 36.48× | 34.17× |

**warm DOCX 未达 3×、且比基线略慢，必须明确：** 基线同 session 的 `editorPageCache` 已命中，17ms 是在已有 PNG 内存缓存上写文件；候选新路径的 cache hit 仍约 19–22ms（多一层准备/写入开销）。PDF 无旧缓存，仍 34–61×。若把 warm 也当验收，DOCX warm 是 0.79–0.84× 而非提速；本 PASS 仅指约定的 cold 主判据，报告不混淆两者。

## 4. 300dpi、位图保真与“所见即所印”

- **尺寸/完整性**：候选全部 300dpi 输出与原实现同尺寸：DOCX 实际 PNG 2480×3507（返回元数据声明 2480×3508，原基线已有 1px 差）；PDF 实际 2481×3508。逐张解码、页数（all=5/5/24，range=4）、页序对应正确；没有缩小、漏页、跳页、占位图。全部 SHA 在 3 reps × cold/warm 间相同。
- **旧 300dpi vs 新 300dpi**（每场景全页比较，独立 `fidelity-audit.py`：8-bit luma，GaussianBlur sigma=1.5，C1=2.55²、C2=7.65² 的全图 SSIM map 均值；MAE 为 0–255 平均绝对差）：

| 场景 | SSIM 均值 / 最差页 | MAE 均值 | 变更像素比例（任一通道>0） | 暗像素比 new/old（<128） |
|---|---:|---:|---:|---:|
| docx5-all | 0.97893 / 0.97053 | 1.621 | 3.146% | 1.013 |
| docx5-range | 0.97992 / 0.97053 | 1.572 | 2.059% | 1.004 |
| pdf5-all | 0.99322 / 0.98506 | 0.712 | 4.935% | 0.985 |
| pdf5-range | 0.99526 / 0.99311 | 0.602 | 4.528% | 0.986 |
| pdf24-all | 0.98964 / 0.98110 | 1.324 | 4.265% | 0.965 |

- **DOCX 偏移**：所有 5 页最佳整数对齐均为 new 相对 old `dx=-1, dy=0`（整体左移 1px）；按整数平移对齐后逐页 SSIM 为 0.99799 / 0.98793 / 0.98960 / 0.98460 / 0.98858（均值≈0.9897）。PDF 全部 dx=0,dy=0，无位移。
- **与当前屏幕预览对照**：把 300dpi 打印图用 INTER_AREA 缩到同一屏幕尺寸后，old→screen / new→screen 的 SSIM 均值：docx5-all .98056→**.99222**，docx5-range .98179→**.99316**，pdf5-all .98818→**.99115**，pdf5-range .98943→**.99061**，pdf24-all .98073→**.98400**。新打印图在所有场景**更接近**当前 MuPDF 屏幕预览，不是更远。
- **目视**：已查看最差页 DOCX page2 的旧/新并排裁剪 `evidence/fidelity-docx-page2-old-vs-new-crop.png` 与 page4 同类，以及 ×4 diff 图；文字、换行、版式、位置一致，差异集中在字缘抗锯齿、字重微小变化和 1px 左移；无缺行。PDF 的差异为局部字形抗锯齿。
- **判定：可接受（不降 DPI、不丢内容；不是逐像素保真）。** 300dpi 与文档结构完整，SSIM 最差 DOCX 页 0.9705、PDF 0.9811，且新打印比旧打印更贴近屏幕。
- **限制**：这是全页像素统计 + 最差两页目视，**没有做全文 OCR 或逐字语义核对**；不能声称已证明每个字都对。未覆盖其它任意字体/版式文档。optimizer 自报的 .845–.954 与本审查的 SSIM 口径不同，报告只用本审查复算值，不采用其数字。

## 5. 功能、回退与编辑后打印（独立实测）

### 5.1 fitz 回退（均非 3× 验收；只证明正确回退，1 rep）

| 检查 | 结果 |
|---|---|
| `ZHIXU_DISABLE_FITZ=1`，5 场景×1 | allValid，全部输出页 SHA 与同场景基线一致；cold ms = 46459.613 / 36591.221 / 4517.268 / 3633.388 / 17634.629（回到旧的慢路径） |
| fitz accelerator 为 null（两场景×1） | hasFitz=false，allValid，SHA 与基线一致；docx5-all 45729.649ms、pdf5-all 4181.560ms |
| 注入 `fitz.render` 运行时抛错（两场景×1） | 观察到预期故障、console error count=1；pdf5 4818.413ms、docx5 45854.522ms；allValid 且页 SHA 与基线一致（回退成功） |

### 5.2 编辑/undo/redo 后打印（真实 DocSession，非 mock）

- 原图先打：180.593ms（5 页）；SelectAll→Bold→exportSnapshot→refreshMeta 后编辑版：2429.904ms；重新打开原快照（undo）后：2195.131ms；重做快照（redo）后：1883.877ms。
- 5/5 页 SHA：**edited 全 ≠ original；undo 全 == original；redo 全 == edited**。`printPageCache`、`editorPageCache`、`pageRenderCache` 计数和 `docxPdf` 在 undo/redo 后均为 0/false。说明编辑结果被真实渲染、缓存也正确失效，无“打印旧图/串图”。
- 备注：未编辑的 DOCX 命中新 fitz 缓存路径（≤200ms）；编辑/快照重开路径会重建转换，约 1.9–2.4s，仍比基线旧 9s 级路径快，但不是这轮 cold 快路径同一量级。

### 5.3 页序 / simplex / duplex 规划（静态 + 数据，不实打印）

- `main.js`、`duplex-plan.js` 在 e1c→27cc 未改。仍先去重升序 `pages`，调用 `preparePrintImages(pages,tempDir)`，按 `byPage` 映射 selected；simplex 用 selected，duplex 用 `odd(升序) + evenDesc(降序)` + `buildDuplexBackPlan`，空白页用 `prepared[0].width/height`。
- 独立 `print-order-audit.js`：候选 252/252 个 PNG 的 page 字段与文件顺序符合请求；5 个场景的 selected、odd、evenDesc、backPlan 与基线 planner 完全一致。例：5-all → odd [1,3,5]，evenDesc [4,2]，backPlan [0,4,2]，blank=1；5-range → selected [1,2,3,5]，odd[1,3,5]，evenDesc[2]，backPlan[0,0,2]；24-all 的 backPlan=evenDesc 24..2。odd-only/even-only/single3 的边界也与基线相同。

### 5.4 UI 功能回归（真 Electron、fresh profile；同一套脚本对候选和 e1c 基线各跑一次）

- 最终结果：候选 **60 PASS / 2 FAIL / 62**，e1c 基线 **60 PASS / 2 FAIL / 62**，两者失败项同名同因；`fatalError=null`，双方 `consoleCounts {total:0, errors:0, exceptions:0, logErrors:0}`。
- 两个失败：`edit/undo-restores-html`、`edit/redo-restores-bold-html`。严格 HTML 字符串与 before 不等（候选 undo htmlLen 46389 vs before 43356；redo bold htmlLen 41583 vs before 38679），但 `textMatches=true` 且同一基线也失败；这是 **baseline 已存在的 LibreOffice serialization/CSS 属性顺序分歧**，不是本轮回归，非阻断。没有把 62 项写成全过。
- 通过的 60 项含：启动无文档；打开 pdf24 同步占位后 24/24 就绪；在旧 pdf24 上打开 docx 时旧页仍可 goPage/不冻结；多标签切换回已加载文档；自然尺寸 1270×1796 / 1654×2339；真实缩放 #zoomSelect 125% 后 5 页 loaded、宽高 793.729→992.167 / 1122.521→1403.167、还原 100%、FitWidth 148% 后 1174.729×1661.344；SelectAll/Bold 变 dirty/canUndo；undo/redo 状态；保存确认弹窗、.bak 与原件 SHA 不变、zip 可读、bold 标记 27→303、正文保持；pdf5 第三 tab；打印对话框（页面范围 1-3,5 验证、越界报错、取消，`printConfirmClicked=false`）；最终无 busy、5/5 loaded。
- 运行：`node functional-print.js --label=print-zoom-final --root=../zhixu --out=results/functional-print-zoom-final.json --timeout=240000`；基线 `--label=print-zoom-baseline --root=./baseline-src --out=results/functional-print-zoom-baseline.json`。两个 JSON 即最终证据；之前 58 项的版本也保留。
- 源码语法检查：`node --check src/lib/doc-service.js`、`node --check tests/perf/print-bench.mjs` 均 exit 0。

## 6. 事故、噪声与限制（必须与结论一起读）

1. **审计侧误覆盖并恢复**：16:21 左右我误运行 `node print-bench.js --help`（脚本无 help 分支，按默认 label=baseline/root=../zhixu 真跑了候选），覆盖了初跑 `results/baseline.json`、`print-images/baseline`、`logs/baseline-*`。初跑数字原样保存在 BASELINE.md 第 5 节，未伪造旧 JSON；候选误跑的 JSON 另存 `results/candidate-initial-defaultlabel.json`（不纳入正式 n=3）。随后用 `git archive e1c1709` 导出 `baseline-src`（doc-service SHA 与初跑相同 0bb32618…）并用同一脚本重跑，得到现存 `results/baseline.json`。两份基线数字分别列出：**主判据是初跑冻结值，恢复重跑是独立复现/敏感性**。详见 BASELINE.md 第 9 节。
2. **基线和候选不是同批交错**：初跑在优化前，候选在之后，恢复基线在更后。初跑/恢复两套基线分别给出；阈值余量极大（最差仍 32×），不依赖一次幸运样本。
3. **方差大**：基线 pdf5-range CV 24.26%、pdf24-all 21.47%（各一次长尾），候选 docx5-all 112.580–193.587ms（约 1.7× 波动）等。这里用约定 n=3 中位数，并给出极值压力比（全部>30×）；结论不依赖方差小的假设。
4. **“保真”只到独立统计/目视层**：未做全文档 OCR、未印刷实测、未验证色差/灰度/打印机驱动/网络队列。实际打印之后的后半环节只做了静态与 UI 取消验证，没有提交真实作业。
5. **范围**：只测给定 3 个验收文件、5 场景与指定范围；可扩展性、其他字体、异常磁盘/内存条件未覆盖。回退为每场景 1 rep 的 smoke（不是 n=3 性能门）。
6. 正式候选两个 JSON `gitAtStart/gitAtEnd` 均为 27cc…，status clean；候选文档 SHA 08d59469…；运行后检查仍 clean。全程未改仓库源码。

## 7. 证据与复现

- `BASELINE.md`：基线初跑冻结表、恢复重跑、环境、输入 hash、事故披露。
- `print-bench.js`：本审查的独立 bench（新 Node 子进程、无预建 outdir、PNG 解码/hash/尺寸验证）；正式结果 `results/optimized.json`、`results/baseline.json` 与 `results/speedup-summary.json`。
- `fidelity-audit.py`、`fidelity-alignment.py`、`screen-fidelity.js`、`make-fidelity-crops.py`：独立像素保真/对齐/屏幕对照；`results/fidelity-metrics.json`、`fidelity-alignment.json`、`fidelity-screen.json`、`evidence/`。
- `edit-audit.js`、`print-order-audit.js`、`fallback-runtime.js`、`no-fitz-preload.cjs`：`results/edit-audit.json`、`print-order-audit.json`、`fallback-runtime.json`；`fallback-disabled.json`、`fallback-module-null.json` 是禁用/置空 fitz 的回退证据。
- `functional-print.js`：UI 回归；正式 `results/functional-print-zoom-final.json`（候选）与 `functional-print-zoom-baseline.json`（e1c 基线归档）。
- `results/evidence-manifest.json`：本报告用到的现存证据文件的 SHA-256/字节数清单（初跑被覆盖的 JSON 不在其中）。

复现命令（cwd=`perf-print-audit`）：

```
node print-bench.js --label=optimized --root=../zhixu --reps=3 --out=results/optimized.json
node print-bench.js --label=baseline --root=./baseline-src --reps=3 --out=results/baseline.json
node functional-print.js --label=print-zoom-final --root=../zhixu --out=results/functional-print-zoom-final.json --timeout=240000
node functional-print.js --label=print-zoom-baseline --root=./baseline-src --out=results/functional-print-zoom-baseline.json --timeout=240000
```

（`baseline-src` 是 `git archive e1c1709` 导出的只读对照；`results/baseline.json` 是恢复重跑，初跑数值只以 BASELINE.md 记录为准。fidelity/alignment/edit/order 的各 script 与 JSON 同目录，均只读仓库、只写 perf-print-audit。）
