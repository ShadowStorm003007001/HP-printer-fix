# 知序 (zhixu) 全应用性能复查 — app-perf-review

日期：2027-01-01 (Asia/Shanghai)。基线 commit：main `a7288ea`，review 开始时 working tree clean。
仓库 **只读**（未修改、未 commit）；scratch 全部在本目录 `app-review\app-perf-review`。未发起任何真实打印，未调用 printStart/printPass/ZhixuPrint，未改打印机/注册表，未使用网络。
测量期间其他 reviewer 在仓库并发编辑（约 17:27–17:29 起出现未提交改动）；**本文的 typing/rapidtype/switch/zoom/startup/memory 基线数据采集于这批改动之前**（a7288ea）。之后只补测了 2-worker 的 startup/memory A/B（见 §5）。机器上其他 reviewer 的 Electron 同时在跑，故全部数字为**指示性**（重复 2 次的 headline 项已标注两次数值）。

## 0. 结论速览（按优先级）

| 优先级 | 机会 | 实测证据 | 建议 |
|---|---|---|---|
| **P0** | 编辑/撤销/重做后，5 页全部用 `editor.render` + `PNG.sync.write` 重渲染（每页 ~2.4–2.6s，串行） | 每次编辑/undo/redo 后 all-loaded 需 **12.3–12.45s**（2 次重复一致）；undo/redo 的 ack 本身 ~1.5s | 改：编辑后走已有 snapshot→convert→fitz 管线；并按 revision 做取消/抢占，别一次排满 5 页低优先级渲染 |
| **P0** | 主进程 jobQueue 非抢占：in-flight `doc:render-page` 阻塞高优先级 `doc:type-text` | 连续打字 ack：首字 363–390ms → **第 2 字 2541–2558ms → 第 3 字 2471–2554ms** | 改：render-page 支持过期取消/让路（或延后 all-page 预渲染到输入空闲）；type-text 不能排在整页渲染后 |
| **P1** | fitz 池默认 6 worker 常驻占内存 | idle private commit **2143MB**（其中 python 7 进程 **1953MB**）；`ZHIXU_FITZ_WORKERS=2` → idle **1027MB**（−1116MB, −52%），WS −114MB；3 次 open/close 无泄漏 | 改：默认 2–3 个，或按需懒增长/超时回收（保留 env 覆盖）；print 并发吞吐未测，需注意 |
| **P1** | 冷启动首次打开 DOCX 先 `await getFitzAccelerator()` 再开始转换，两段本可重叠 | 冷启动带文件参数：tReady 0.95–1.03s → tSettled **4.01s**；trace 中 fitz warm 等待 **0.59–1.07s**，convert 1.93–2.35s | 改：把 warm 与转换并行（Promise.all 或把 await 挪到 convert 之后首次使用 fitz 前）；只减少 worker 数**没有**加速启动（§5） |
| P2 | 缩放时重建全部 img、DOCX 重取自然尺寸位图（srcChars 1.63M→3.12M @200%）；PDF 缩放重发 15.3MB dataURL 但 natural 分辨率不变 | dockx5 zoom 往返约 0.29–0.72s；pdf24 0.37–0.69s，srcChars 恒 15.33M | 可选：滑动缩放时用 CSS 变换占位 + 防抖后再重排；同一 revision 的 dataURL/bitmap 做复用 |
| P2 | tab 切换重建所有 img 并重新 IPC 传 dataURL（pdf24 15.3MB） | 总耗时 docx→pdf 200–221ms、pdf→docx 118–125ms | 影响小，低于上面三项；可缓存 ImageBitmap/objectURL 按 (tab,revision) 复用 |
| 观察 | 字体枚举走 PowerShell `System.Drawing`，约 1.0–1.2s | launch 后 ready 712ms，fonts 列表 ready+1191ms；不阻塞打开（未 await），无直接用户可见成本 | 不建议本轮改 |

## 1. 方法与可复现资料

- 复用 `zhixu/tests/perf/bench.mjs` 与 `docs/PERFORMANCE.md` 的指标口径（open→settled、typing/undo/redo、switch、zoom；官方基线 docx5 1969.1ms、pdf24 705.9ms、pdf5 163.1ms 仅作参照，不是本次重测值）。
- 自写临时 harness（只读 repo；通过 Electron `--remote-debugging-port` 用 CDP 驱动 renderer）：
  - `lib.mjs` (launch / waitReady / waitSettled / closeTab / treeMemory2 等)
  - `review.mjs` → `results/smoke.json`, `switch.json`, `typing-rep1.json`, `typing.json` (第 2 次 typing), `typing-rep2.json` (拷贝), `rapidtype-rep1.json` 等；`extra.mjs --scenario zoom|fontblock|startupdoc|memory|rapidtype` → `*-extra.json`；`memory-lite.mjs`, `memory-lite-w2.mjs`, `startup-w2.mjs` → 对应 results。
  - 主进程 trace：`ZHIXU_PERF_TRACE=logs\*.log`，逐 IPC 作业 enter/done 时间戳，用来归因。
- 样本：`perf-audit\inputs\docx5.docx`（96KB，5 页）、`pdf24.pdf`（24 页）、`pdf5.pdf`。
- 重复：typing 2 次、rapidtype 2 次；startup 2 次（6-worker 1 次、2-worker 1 次）；memory 1 轮 × 2 配置（各 12 点）；zoom/switch 各 1 轮。全部为单机、冷/热不控温的**指示性**数字；其它 reviewer 负载可能影响绝对值，但同批 A/B 更有参考性。

## 2. P0 — 编辑后 all-page 重渲染 ~12.4s，且阻塞下一次输入

### 2.1 单一编辑的完整成本（typing，docx5，2 次重复）

`ackMs` = 发出 `sendText` 到 appState.version 变（renderer 已收到新 state）；`settleMs` = 之后还需等待全部图片 complete / busy 清空。

| 动作 | rep1 ack / settle | rep2 ack / settle |
|---|---:|---:|
| type-1 | 457.6 / 12441.6 ms | 411.6 / 12440.3 ms |
| type-2 | 194.8 / 12261.7 ms | 249.3 / 12305.9 ms |
| undo-1 | 1530.2 / 12273.0 ms | 1541.4 / 12351.1 ms |
| redo-1 | 1489.0 / 12327.8 ms | 1593.2 / 12452.9 ms |
| undo-2 | 1524.6 / 12270.4 ms | 1652.9 / 12450.5 ms |
| redo-2 | 1615.5 / 12273.4 ms | 1695.6 / 12399.2 ms |

→ **每次编辑/撤销/重做之后，页面都要再花 ~12.3–12.45s 才全部恢复**。和 `docs/PERFORMANCE.md` §2.2 记录的 10.8–11.1s busy tail 一致（是既有问题，不是本次优化引入；编辑后没有复用任何快路径）。

### 2.2 时间花在哪（trace `logs/typing-1798795295964.log`）

- 每个新 revision 触发 5 个 `doc:render-page` 作业，**串行**，每页 **2.40–2.57s**，一轮 ≈12.4s；一次会话录到 6 轮（type×2 + undo/redo×4）。
- 每页 PNG 大小：83,211 / 198,893 / 176,516 / 189,947 / 131,237 B（共 779,804 B）；编辑后 srcChars ~1,040,000（初始 1,629,138）。
- 代码路径：`src/lib/doc-service.js:560-600` `renderPagePng` → 文档被编辑后 `docxPdf` revision 失配 → `dropDocxPdf()` (:584-587) → fallback `renderEditorPagePng` (:475-492)：`this.editor.render(...)` + `png.data.set(px.pixels)` + **`PNG.sync.write`**（同步编码，每页 ~2.4–2.6s，且在主进程 job queue 中串行执行）。
- 编辑之后 **没有再次 `startDocxPrefetch()`**（只在打开时 :497 跑），也没有复用 `preparePrintImagesDocxFitz` (:698-760) 已有的 `exportSnapshot → 写 snapshot docx → converter.convert → fitz info/render` 快路径（官方 PRINT-PERFORMANCE §5.2：编辑后 print prep 约 2.43s，含 snapshot→convert）。

### 2.3 连续输入的体验被放大（rapidtype，2 次重复）

首字后等 150ms 即发第 2 字（此时 timer 已将 `pageLoadBusyTabId='tab-1'`，第一页渲染已开始）。结果：

| 指标 | rep1 | rep2 |
|---|---:|---:|
| 首字 ack | 390.2 ms | 362.8 ms |
| 第 2 字 ack | **2557.6 ms** | **2541.2 ms** |
| 第 3 字 ack | **2470.7 ms** | **2554.3 ms** |
| 三字后全部 settle | 18436.2 ms | 18187.6 ms |
| 其中 settle 等待 | 12704.4 ms | 12412.2 ms |

trace 显示：所有渲染都进 `main.js:68-97` 的单一 jobQueue（`jobRunning`，非抢占，按 priority 排序）；`doc:render-page` 为 priority 0 (`main.js:713-725`)，过期检查只在**作业出队开始**时做一次；`doc:type-text` 为 priority 1 (`main.js:728`) 但必须等当前 ~2.4s 的 render-page 结束。即使后面的页面作业会因 revision 过期被跳过（trace 中过一个 epoch 只跑 page1，其余 4 页 skip），**当前正在执行的第 1 页已经把下一次输入堵住 ~2.5s**。

### 2.4 建议（P0，建议尽快做）

1. **编辑后的重渲染改走 fitz 快路径**：编辑完成后复用 `exportSnapshot → convert → fitz`（或等价）生成新 revision 的 docxPdf 再逐页 fitz render；预期把一次编辑的全页 settle 从 **12.4s 降到 ~2.5–4s 量级**（按旧 print prep 数据估算，需要实测验证），且能去掉主线程 5× `PNG.sync.write`。风险：转换期间 revision 必须固定并 tag 每张图，过期结果丢弃；转换失败要能回退旧 `editor.render`；内存需按 revision 上限回收。
2. **别让整页渲染堵住输入**：渲染前先让出/可取消；新 edit 到来时能中止/放弃 in-flight 渲染（至少别在输入后立刻启动全页作业——把非可见页预热延后到输入空闲，先只渲染当前可见页）；或把快照/渲染移出主线程。预期把第 2/3 字 ack 从 **~2.5s 降回正常 ~0.2–0.45s**。风险：取消点/竞态复杂，需防旧图覆盖新 revision。

（两条合起来是本复查最大用户感知收益；只做其一：做 1 可去掉大部分 12.4s，做 2 可让连续输入不再卡顿。）

## 3. P1 — fitz 6-worker 池内存占用（已做 A/B）

测量：`Get-Process` 对本次 Electron 子树按进程名汇总 WorkingSet64 / PrivateMemorySize64（绝对 MB，包含共享页重复计；private 更能说明 commit）。`memory-lite.jsonl` = 默认（6 workers，python n=7），`memory-lite-w2.jsonl` = `ZHIXU_FITZ_WORKERS=2`（python n=3），同脚本连续 3 次 open→close 再开 pdf24。

| 状态 | 6 worker: WS / Private (MB) | 2 worker: WS / Private (MB) |
|---|---:|---:|
| idle | 750.9 / 2143.4 | 636.9 / 1027.0 |
| docx open-1 | 947.7 / 2271.2 | 728.0 / 1173.6 |
| closed-1 | 889.5 / 2244.7 | 649.9 / 1148.8 |
| open-2 | 957.6 / 2298.6 | 740.7 / 1170.5 |
| closed-2 | 898.6 / 2271.9 | 661.4 / 1143.3 |
| open-3 | 945.3 / 2285.7 | 726.8 / 1174.0 |
| closed-3 | 886.2 / 2258.8 | 647.6 / 1146.9 |
| pdf24 open | 1032.7 / 2363.6 | 781.3 / 1242.2 |
| pdf24 closed | 1032.7 / 2363.9 | 781.6 / 1242.5 |

- 默认 idle：python 7 进程 WS 384.9 / private **1952.9MB**（Electron 4 进程 358.7 / 189.3）。2-worker idle：python 3 进程 164.8 / **836.4**。
- **省 ~1116MB private（−52%）、~114MB WS**；与 worker 数量对应（每个 worker ≈ 279MB private）。
- **无泄漏迹象**：两配置都在 open-1 后升高，之后 3 轮 open/close 的 private 稳定在平台（6w 2271→2245→2299→2272→2286→2259；2w 1174→1149→1171→1143→1174→1147），jsHeap 始终 ~9.5MB。PDF 关闭后 Electron WS 未立刻回落（+143MB @6w），像 allocator 未归还，不判为泄漏。
- 来源：`src/lib/fitz-accel.js:14` `WORKERS = 6`（env `ZHIXU_FITZ_WORKERS`）；`main.js:821` 顶层 prewarm；`doc-service.js:165-172` `initDocx` await `getFitzAccelerator()`。
- **建议**：默认降到 2–3 个（或首个 worker 立即起、其余按需懒增长/空闲回收），保留 env 覆盖。风险：多页 300dpi 打印预取的并行吞吐会下降（**不允许真打印，未测**）；屏幕路径本次 1 个测量点未显示变慢（见 §4）。收益是常驻内存，不是速度。

## 4. P1 — 冷启动首次打开：fitz warm 与转换串行

带文件参数冷启动（docx5，`startupdoc-extra.json`，trace `logs/startupdoc-1798795174168.log`）：tReady **952ms** → tTab **3893ms** → tSettled **4006ms** → tFonts 4654ms。
trace：`ds initDocx before fitz` 174889 → `after fitz` 175955（**1066ms** 纯等 warm）→ convert 175962→177895（1933ms）；之后 5 页 render 1–2ms/页（prefetch 命中）。
之后（其它 reviewer 已改代码）的 2-worker A/B 复测：tReady 1033 → tTab 3902 → tSettled **4011ms**，其中 warm 588ms、convert 2354ms（`startupdoc-w2.json`, trace `startupdoc-w2-1798796192891.log`）。→ warm 等待 **0.59–1.07s**，占首次开文档约 15–27%。

**建议**：不要让 `initDocx` 先 await 整个池 warm 再开始 LibreOffice 转换；把 warm 与转换并行（先启动 convert，只是在首次真的用 fitz 时再 await warm），或用 `Promise.all`。预期省 **0.6–1.1s/首次打开**。风险：并行期间两个 lib 同时初始化会抢 CPU（转换主要是等待），需要用 trace 验证 convert 不升反降；warm 失败仍要能回退。**只改 worker 数不能替代**：2-worker 冷启动 tSettled 4011 vs 6-worker 4006ms，基本相同（warm 仍 ~0.6s），所以 worker 数只用于内存优化。

其余启动观察：launch→ready 712ms；`fonts:list`（PowerShell System.Drawing，`main.js:540-549`）在 ready+1191ms 完成，共 158 个字体；`loadFonts()` 未 await，未观察到阻塞打开。fontblock 场景（ready 后不等待字体立即 open）：openDoc 3051.5ms、字体列表在 open 后 848ms 才完成；trace 归因主要是 warm 852ms（非字体阻塞），但也受同时运行字体枚举占用主线程的影响，此归因置信度中等。

## 5. P2 — 缩放/切换（较小）

**zoom**（1 轮；`zoom-extra.json`）：docx5 多次 setZoom 150→100→150→100→200→100 的总往返：474.2 / 689.5 / 716.2 / 705.1 / 685.1 / 290.5 ms。页尺寸（natural）：1270×1796 @100 → 1488×2104 @150 → 1984×2806 @200；srcChars 1,629,138 → 2,036,910 → 3,122,094（重取自然尺寸图，data URL 变大）。pdf24：374.7 / 654.6 / 688.0 / 685.7 ms，natural 恒 1654×2339、srcChars 恒 15,326,776 —— **PDF 缩放只 CSS 缩放旧位图、重新传 15.3MB dataURL，不提高清晰度**（质量观察）。`setZoomAxes` 每步 `rebuildPages`（`app.js:663-673`, `:428-442`）。
建议（低优先）：缩放交互中先 CSS 变换占位、防抖后再做重排/取图；或同 revision 复用已有 src；避免重复 IPC 15MB。

**tab 切换**（`switch.json`）：docx→pdf 总 202.3 / 220.9 / 200.5ms；pdf→docx 122.5 / 118.2 / 124.3ms（applyState ack 分别 12–16ms、41–52ms；settle 185–208ms、73–77ms）。pdf24 的 srcChars 15.33M，而 switch 会 `applyState` 重置 pageSig→`rebuildPages`→重新创建全部 img 并再次 IPC dataURL（`main.js` `doc:switch-tab` 还 await 两次 `editor.getSelection`）。开销 **< 0.25s**，不如 P0/P1 重要；可选用按 (tab, revision) 缓存 ImageBitmap/objectURL。

## 6. 不建议本轮改的

- 字体列表 PowerShell 枚举 ~1.0–1.2s：在后台，不影响首次打开（未 await）。
- 新 worker 池的等待时间：单纯减少 worker 数不改变冷启动（§4）。
- pageRenderCache/editorPageCache 按 count 上限（24/160），没有字节上限：24 页文档理论上可能几十 MB；本次 3 轮 open/close 未观察到泄漏，仅列为后续观察。

## 7. 交付物

- `REPORT.md`（本文件）、`results\*.json(l)` 原始数据、`logs\*.log` trace、脚本 `lib.mjs / review.mjs / extra.mjs / memory-lite.mjs / memory-lite-w2.mjs / startup-w2.mjs`。
- 只读验证：未对 repo 做任何写操作（`git status` 中的改动均为其他 reviewer 的并发编辑）。所有由本 reviewer 启动的 Electron 进程已关闭；其他 reviewer 的 electron 进程未触碰。
