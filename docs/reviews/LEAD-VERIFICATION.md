# Lead 复核记录（2027-01-01 17:30）

在 main 基准 a7288ea 的未提交修复上，用隔离 userData（ZHIXU_USER_DATA=.tmp-test-profile/userdata）启动 Electron --remote-debugging-port=9222 实测；未做真实打印。
- syntax：node --check src/main.js、preload.js、doc-service.js、print-service.js、fitz-accel.js、app.js 全过（SYNTAX_OK）。
- 打开 5 页 DOCX：all pages loaded (naturalHeight 1796×5)。
- 选区跨标签：selectAll 1855 字（5 个 overlay）→ 打开 PDF 标签 → 切回 tab-1 → selectionStatus 仍“已选择 1855 字…”、overlay=5、anchor=all、doc:selection 仍 1855 字。
- 窗口关闭：把 DOCX 选区替换为 X（dirty、1 页）并开 PDF 标签；调用 handleRequestClose → confirmDialog 文案“要保留这些修改吗？如果选择不保存，退出后修改会丢失。”，按钮=取消/不保存并退出/保存并退出；点击不保存并退出 → 约 1.5s 后 CDP 连接关闭、Electron 进程 0。
- undo/redo：selectAll + type-text X → dirty=true、1 页；doc:undo → dirty=false、5 页；doc:redo → dirty=true、1 页、文本=“X”；再 undo → dirty=false、5 页。
- save 冲突：开原 DOCX 与 copy 标签，从 copy doc:save 到原路径 → ok:false，error=“目标文件已经在另一个标签页中打开：“纸序双面打印验收样张.docx”。请先关闭该标签页，或另存为其他文件名。”。
- 300×600 窗：innerWidth 286，scrollWidth 286；zoomX x=93.6..155.6、zoomY x=203.3..265.3（宽62），zoom-box 宽270 高60，viewer 高157。修前被裁在 278–449；300×200 viewer=0（物理空间不足）。
- 未做/未验证：真实 HP 打印（按要求不清空/不提交打印队列）、并发压力复现 openPath 队列修复、printPass 5 分钟超时分支、blankPage 混页尺寸、全量 UX 低危项。
