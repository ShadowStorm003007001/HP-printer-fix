# 打印任务生成基线审查（BASELINE）

任务：用户要求“再优化一下生成打印任务的速度，至少3倍”。本文件冻结优化前的可复现基线。
审查角色：perf-auditor（独立审查，不采用 optimizer 自报数字）。审查时间：2027-01-01 16:01:44–16:11:32（+08:00，任务内本地时间）。
状态：**基线初跑已冻结（原始 JSON 后遭覆盖）；恢复重跑已完成，见第 9 节**。

> **证据恢复附注（2027-01-01 16:21 记，16:35 补全）**：初跑（16:01:44–16:11:32）的原始 `results/baseline.json`、`print-images/baseline/`、`logs/baseline-*` 在 16:21 被审计员误用 `node print-bench.js --help` 调用覆盖（脚本没有 help 分支，`--help` 被忽略，按默认 `label=baseline`、`root=../zhixu` 真跑了候选）。初跑数字完整保留在本文件第 5 节，未伪造旧 JSON。之后从 `git archive e1c1709` 导出 `baseline-src`（`doc-service.js` SHA-256 与初跑一致）并按同一脚本/参数重跑，结果见第 9 节；恢复图的首页哈希与初跑记录一致。**主判定仍用第 5 节初跑冻结值，第 9 节并列作复现与敏感性对照。**

## 1. 测量对象与“不打印”确认

- **只测生成打印任务位图的墙钟**：DocSession.preparePrintImages(pageNumbers, outDir) 从调用前一行 performance.now() 起，到该 Promise 完成（包括转换器首次创建、300dpi 渲染、PNG 写入、必要时的内部重试）为止。
- 不含：DocSession.init()、等待编辑器和背景 prefetch 的 settle、结果校验、session.close()、后台 fitz sidecar 关闭。调用 setup 时间仍记录在 JSON 的 initMs / settleMs，供判断上下文。
- **没有提交真实打印作业**：benchmark 只 require ../zhixu/src/lib/doc-service.js 与 fitz-accel.js；只调用 preparePrintImages。没有调用 main.js 的 printStart / printPass，没有调用 ZhixuPrint.exe，没有调用任何打印机 API 或向 HP 队列提交任何作业，也没有在测试中真正打印测试页。benchmark 源码里 printStart / printPass 只出现在一句“No ... is called”的注释中。
- 与真实程序对齐：真实 printStart 在 preparePrintImages(pages, tempDir) 后才会继续打印；本审查在 prepare 返回处停止，不执行后续步骤。
- 重要目录约束：converter.renderImages 以非递归 mkdir(outputDir) 创建目录，若预先建好 outDir 会 EEXIST，doc-service 会静默 catch 后按 200dpi 重试（数值看似更快，但降到 200dpi）。所以每个待测 outDir 都被预设为**不存在、父目录存在**。已作废的 probe-pdf5 初测正是此陷阱（200dpi/1654x2339），不纳入本基线。

## 2. 环境与代码冻结

- 仓库：C:/Users/Shadow/Documents/deepseek-harness/default-workspace/zhixu
- 分支 perf/print-speed-3x，HEAD（运行前后相同）：e1c1709f36a44936cf28b01d023e6aa74e0d28d1（tag print-speed-baseline-e1c1709）
- git diff --stat 与 --cached --stat 为空（tracked clean）。未跟踪文件只有 optimizer 的 tests/perf/print-bench.mjs；本审查完全不用它。
- src/lib/doc-service.js SHA-256（前后相同）：0bb32618fb4662c7f7eefa86eccce2b80265842fc6c0ca6677d6a946898121ca
- 环境：Windows 10.0.26300 x64；Intel Core i5-10210U 1.60GHz，os.cpus()=8，内存 8.329 GB；Node v26.15.1。本 benchmark 不用 Electron GUI（纯 Node 子进程），不启动可见窗口。
- 子进程 TEMP/TMP/TMPDIR 统一指向 .../perf-print-audit/tmp。运行前已确认 optimizer 的 15:51 smoke 挂起进程已被终止；无 electron/dsoffice 抢占。常驻的 billion-context node (PID 9672) 及用户其它应用无法隔离，故有下文方差警告。

### 输入文件（复制到 perf-print-audit/inputs，未改）
| 文件 | 字节 | SHA-256 |
|---|---:|---|
| docx5.docx | 96136 | E03F49529D16ECE1DA5257960EA42FA2AD69A01A49EF401DF35073F96A759F26 |
| pdf5.pdf | 322847 | C25371DAFF5700EFC7823DE662CA1E95453390A2BE2C61F20EA9A88726A025CD |
| pdf24.pdf | 1001128 | A4605B2B4FA94724DDD415940FA7BD82589C146D932823692A8CF067E8933DAE |

docx5/pdf5 与 zhixu/test-files/纸序双面打印验收样张.* 相同；pdf24 与 ../排版样本册/文档排版样本册.pdf 相同。

## 3. 场景、顺序与冷热定义

| 场景 | 文件 | 页（1-based） | 说明 |
|---|---|---|---:|
| docx5-all | docx5.docx | all = [1,2,3,4,5] | 5页中文 DOCX 全选 |
| docx5-range | docx5.docx | [1,2,3,5] | DOCX 范围 |
| pdf5-all | pdf5.pdf | all = [1,2,3,4,5] | 5页 PDF 全选 |
| pdf5-range | pdf5.pdf | [1,2,3,5] | PDF 范围 |
| pdf24-all | pdf24.pdf | all = 1..24 | 24页 PDF 全选 |

- 每个 (场景, rep) **spawn 全新 node 子进程**、全新 DocSession；reps=3，共 15 个 cold 调用与 15 个 warm 调用。场景/rep 顺序执行，不交错：依次 docx5-all → docx5-range → pdf5-all → pdf5-range → pdf24-all，各做 rep1..3。
- **cold（冷）**：新进程 DocSession.init() 后先 settle——若存在，await _editorReady 与 await docxPrefetch，再 setImmediate——然后第一次调用 preparePrintImages；测其墙钟。并不清空 Windows 文件缓存；“冷”指全新进程/全新 session 第一次生成。
- **warm（热）**：同一个 session 中，cold 完成并校验后立刻第二次调用 preparePrintImages，输出到新的空目录；测墙钟。中间没有任何文档编辑。
- 每次调用使用唯一输出的 print-images/baseline/<场景>/repN/cold 与 .../warm；调用前保证 outDir 不存在。无效的 200dpi probe 不计入。

## 4. 独立校验（质量门）

- 用 pngjs 解码每个实际 PNG，逐页核对：文件存在且字节>0、page 序号与请求页序一致、PNG 完整可解码、尺寸对应 300dpi 且与 expected 相差≤1px。所有 30 次（15 cold + 15 warm）均通过，allValid=true。
- 同场景同页在 three reps × cold/warm 的 SHA-256 完全一致（包括 DOCX 与 PDF）。例如 docx5 第1页 6cee81e5…，pdf5 第1页 eac1b661…，pdf24 第1页 4b0ef923…（完整 252 个文件及 hash 在 baseline.json）。
- DOCX 输出：请求 5页时 5 个 docx-page-N.png；请求 [1,2,3,5] 时 4 个文件且顺序正确。返回的 width/height 是 2480x3508，但实际 PNG 解码为 **2480x3507**（高度差1）。这是基线已有现象，因此记 reportedDimsOk=false；质量门按 300dpi 复核为 width 2480=exp2480，height 与 exp3508 差≤1。未发现 shrunken/stretched 或漏页。
- PDF 输出：实际 PNG 与返回均为 2481x3508；twip 公式 round(11906/1440*300)=2480，差1来自 PDF points→整数像素取整。质量门接受 ±1px；不是降 DPI。
- 本基线未做全页 OCR，也未做视觉像素相似度门；留待优化后与相同 baseline PNG（sha）对比。

## 5. 基线结果（初跑冻结值；原 JSON 被覆盖，现存证据说明见第 9 节）

### cold（主判据：task-4 的打印任务生成时间）
| 场景 | rep1 (ms) | rep2 (ms) | rep3 (ms) | **中位数** | 均值 ± SD | CV |
|---|---:|---:|---:|---:|---:|---:|
| docx5-all | 46349.081 | 46046.539 | 48334.748 | **46349.081** | 46910.123 ± 1243.001 | 2.65% |
| docx5-range | 37713.973 | 36564.174 | 36536.318 | **36564.174** | 36938.155 ± 672.022 | 1.82% |
| pdf5-all | 4984.754 | 5295.737 | 4913.690 | **4984.754** | 5064.727 ± 203.191 | 4.01% |
| pdf5-range | 4705.307 | 5385.316 | 7426.880 | **5385.316** | 5839.168 ± 1416.413 | 24.26% |
| pdf24-all | 21645.617 | 22645.004 | 31499.405 | **22645.004** | 25263.342 ± 5423.657 | 21.47% |

- 五项 cold 中位数之和（固定等权场景汇总，仅参考）：**115928.329 ms**（1.159 分钟）。
- 对 ≥3× 的审查口径：after cold median 必须 ≤ baseline median ÷ 3 —— docx5-all ≤15449.694ms；docx5-range ≤12188.058ms；pdf5-all ≤1661.585ms；pdf5-range ≤1795.105ms；pdf24-all ≤7548.335ms。所有场景都必须真实 300dpi 全页、无漏页；不能靠预热/缓存把成本挪出计时区。
- 中位数/均值来自本 JSON 的 summary 与 scenarios[].cold；SD 为样本标准差（n−1）。

### warm（同 session 第二次调用，仅信息参考）
| 场景 | rep1 (ms) | rep2 (ms) | rep3 (ms) | 中位数 |
|---|---:|---:|---:|---:|
| docx5-all | 17.179 | 10.346 | 17.419 | 17.179 |
| docx5-range | 18.166 | 6.936 | 16.166 | 16.166 |
| pdf5-all | 4756.557 | 4712.954 | 4784.579 | 4756.557 |
| pdf5-range | 5845.867 | 6291.301 | 6260.858 | 6260.858 |
| pdf24-all | 19262.803 | 21950.670 | 25192.875 | 21950.670 |

- DOCX warm 仅 ~16–17ms：第一次生成后 editorPageCache 在同一 session 命中，属于既有内存缓存，不是真实整份重做；PDF 没有对应全量缓存，warm ≈ cold（甚至更慢）。warm 中位数之和 33001.43ms。
- 不应拿 DOCX warm 的 17ms 作“优化前”基数，也不应把 warm 当冷启动打印任务耗时。≥3× 验收应看 cold（新会话/全新进程首次生成）。

## 6. 方差、限制与审查注意

- 耗时方差明显：pdf5-range 与 pdf24-all 的 rep3 分别冲到 7426.88 / 31499.405ms（相对各自 min 高约 58% / 46%），CV 24.26% / 21.47%；docx 两个场景 CV 只有 2.65% / 1.82%。未发现脚本并发或残留 worker；具体系统噪声来源未确认。
- 因此中位数和“加速≥3×”边缘结果必须谨慎：若优化后某场景在阈值附近，应追加重复或交错复测。不要把极小 difference 当稳定提速。本报告的“至少3倍”门限按中位数；同时保留 reps 全量供审。
- 测量不是完全系统级隔离：常驻 DSH/billion-context node 与用户其它应用在跑；没有停用户程序。未清 OS 文件缓存。场景固定顺序未随机化。
- JSON 在每个 rep 完成后落盘（中途读取会得到 n=1/n=2 的临时中位数）；只有 finishedAt 已写、每场景 runs 长度=3 的最终文件有效。最终 json 的 startedAt 2027-01-01T08:01:44.533Z，finishedAt 08:11:32.177Z。
- 尚未进行优化后复审/回归/SSIM；本文件只冻结基线。

## 7. 复现

cd C:/Users/Shadow/Documents/deepseek-harness/default-workspace/perf-print-audit
node --check print-bench.js
node print-bench.js --label=baseline --root=../zhixu --reps=3 --out=results/baseline.json

- print-bench.js（12888 B）独立实现：不依赖 optimizer 的 tests/perf/print-bench.mjs，不调用 main.js。参数亦有 --scenarios、--out；内部每个 scenario×rep 再以 --child 启动全新 Node。
- 结果：results/baseline.json；日志 logs/baseline-<场景>-rep<r>.log（15 个）；图片 print-images/baseline/<场景>/rep<r>/{cold,warm}/docx-page-N.png 或 page-NNNN.png（共 252 个 PNG）。成功退出码 0；用时 9 分 47.6 秒。
- 已记录 gitAtStart/gitAtEnd、sourceFileSha256、host、config、definition/timing、每次 before/after 的 page 几何、每个文件 bytes/sha256/pngWidth/pngHeight/expected300dpi；都可直接从 JSON 复算。

## 8. 结论（待优化验证）

基线已按用户口径冻结：5 个真实场景（5页 DOCX全选/范围，5页 PDF全选/范围，24页 PDF全选）×3 fresh-process cold reps，均为 300dpi 全页位图、校验通过。任何优化必须在同一输入、同一场景、同一 fresh-process cold 口径下使每个场景达到 ≥3×；不得靠降低 DPI、漏页/跳页、提前 resolve 或把工作挪出计时边界。最终是否通过将由 perf-print-audit/REPORT.md 的独立复测判定。

## 9. 证据恢复附注（初跑后于 2027-01-01 16:21 追加，16:35 补全）

**事故与恢复**：初跑（16:01:44.533–16:11:32.177 +08:00）的 `results/baseline.json`、`print-images/baseline/`、`logs/baseline-*` 于 16:21 被审计员误调用 `node print-bench.js --help` 覆盖。该脚本没有 help 分支，把 `--help` 当未知参数忽略，以默认 `label=baseline`、`root=../zhixu`、`reps=3` 真跑了一遍候选 27cc1c8（该次另存为 `results/candidate-initial-defaultlabel.json`，**不是 baseline**）。初跑数字已在本文件第 5 节；原 JSON 已无法取回，此处不伪造旧文件或旧哈希。随后从 `git archive e1c1709 -- src assets bin package.json package-lock.json` 导出 `perf-print-audit/baseline-src`（`doc-service.js` SHA-256=0bb32618…2121ca，与初跑一致）并用同一 `print-bench.js` 重跑：startedAt=2027-01-01T08:23:46.955Z，finishedAt=2027-01-01T08:32:51.900Z（本地 16:23:46–16:32:51 +08:00）。

- 新 `results/baseline.json`：299150 B，SHA-256 `6615666386d15296440be44f6bc1165f5c88bfcf95f5b511fec76453e088051c`；初跑文件大小/哈希为 299312 B / `1e4860875bad7654ac114e7ce3d932f45595a4ef3356277efafc75cbaf27ed5f`。
- 新 JSON 的 root 是 `baseline-src`（e1c1709 的 git archive；非 git 仓库），所以 gitAtStart/gitAtEnd 为 null；`sourceFileSha256` 前后均为 0bb32618…2121ca，可追溯 e1c1709。新图 252 张、30 次 PNG 校验全 allValid。
- 恢复重跑首页 SHA-256 前 8 位与初跑记录一致：docx5 `6cee81e5…`、pdf5 `eac1b661…`、pdf24 `4b0ef923…`（完整哈希见 JSON），说明位图输出是可复现的。
- **主判定仍采用第 5 节“初跑冻结值”**（初跑证据已记在本文件，未掩盖）；第 9 节重跑值用于独立复现与敏感性检查。两套基线均得出每场景 ≥3x 的同一结论。

| 场景 | 初跑冻结 cold median (ms) | 恢复重跑 cold reps (ms) | 恢复重跑 median (ms) | 与初跑差 | 恢复重跑 CV |
|---|---:|---|---:|---:|---:|
| docx5-all | 46349.081 | 46057.352 / 46119.795 / 49225.472 | 46119.795 | −0.49% | 3.84% |
| docx5-range | 36564.174 | 36583.052 / 37411.582 / 36690.322 | 36690.322 | +0.35% | 1.22% |
| pdf5-all | 4984.754 | 4623.027 / 4735.128 / 4726.791 | 4726.791 | −5.18% | 1.33% |
| pdf5-range | 5385.316 | 3562.572 / 3946.441 / 4107.405 | 3946.441 | −26.7% | 7.23% |
| pdf24-all | 22645.004 | 20175.199 / 20691.326 / 25089.218 | 20691.326 | −8.63% | 12.28% |

恢复重跑 warm median：17.744 / 7.748 / 4474.75 / 3824.34 / 20557.604 ms；五场景 cold median 之和 112174.675 ms（初跑 115928.329 ms）。初跑 pdf5-range/pdf24 的高方差仍存在（重跑 CV 降至 7.23%/12.28%，但绝对最大值仍偏高），因此最终报告同时列初跑/重跑及极值敏感性。
