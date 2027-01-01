# UX / requirements regression review — app-ux-review (task-7)

Repo: `C:\Users\Shadow\Documents\deepseek-harness\default-workspace\zhixu` — reviewed against clean HEAD `a7288ea` (main).
Scope: read-only review of actual Electron UI behavior + source/docs consistency. No network, no print API call, no printer/registry/default-app change. Scratch work only under `C:\Users\Shadow\Documents\deepseek-harness\default-workspace\app-review\app-ux-review`.
Method: launched local Electron via CDP port 9444 with a scratch user-data profile; used copied sample DOCX/PDFs; measured DOM geometry, real keyboard events (CDP), real `WM_CLOSE` (PowerShell CloseMainWindow), screenshots. No print submission was performed. `printActive` was toggled in the renderer only to test guard behavior (clearly marked below).

**Working-tree caveat (important for lead):** the repo became dirty during my review (I never wrote there): `git status --porcelain` shows `M src/main.js` (+38/-12) and `M src/renderer/app.js` (+6) at the end. The UI tests ran against code loaded before those edits. All line numbers below refer to HEAD a7288ea; the +6-line app.js insertion is after line 1140, so later app.js line numbers in the current worktree are +6. The new closing loop still calls `askUnsaved('close-tab')`, so H1 remains. Re-check after merging the in-flight edits.

## P1 — highest-value fixes

### P1-1. Window-close unsaved prompt talks about a tab, not the window/exit
- **Reproduced (real WM_CLOSE on a dirty window):** dialog text is `当前文档有未保存的修改` → `要保留这些修改吗？如果选择不保存，关闭此标签页后这些修改会丢失。`; buttons `不保存并关闭` / `保存并关闭`.
- **Cause:** `src/renderer/app.js:1139` calls `askUnsaved('close-tab')` from `handleRequestClose()` (window-level). `askUnsaved` has a dedicated `action === 'close'` branch with `不保存并退出` / `保存并退出` / `退出后修改会丢失` at `src/renderer/app.js:1022-1038`, but no caller uses `close` (tab × correctly uses `close-tab` at app.js:1114).
- **Impact:** wrong scope/outcome wording on a data-loss decision; a user closing the app is told only a tab will close. Screenshot: `shots\12-close-dirty-window-prompt.png`.

### P1-2. Print dialog steals focus to the 打印 button when the async printer list finishes
- **Reproduced:** Ctrl+P → dialog opens (~15 ms, printer list still loading, only placeholder option, confirm disabled; focus printCloseX). Programmatically click 选择页面 and focus the range field at ~21 ms (active=rangeInput at 36 ms). At ~622 ms the printer list arrives (3 printers) and focus is forcibly moved to `printConfirm` (`app.js:1321` `try { ui.printConfirm.focus(); } catch {}`).
- **Impact:** keyboard input started in 选择页面 gets dropped; a subsequent Enter/Space is aimed at the default action 打印. Worse when printer enumeration is slow. Timing was captured with `timing.mjs` (CDP, ~10 ms polling).
- **Fix direction:** only focus the confirm button when focus is still the initial dialog close button / explicit initial state; do not focus after await if the user has since focused an input.

## P2 — medium

### P2-1. 300 px-wide layout clips the independent zoom fields; README '300×200 无横向溢出' is false
- Measured at inner 300×600 with loaded DOCX and missing-font warning dismissed: `.zoom-box` is 454 px wide from x=8 to 462, wider than viewport. `zoomX` rect = [278..340], `zoomY` = [387..449] — 横向/竖向 fields cut; 竖向 field entirely unreachable. `document.documentElement.scrollWidth` is 300 because body clipping hides the overflow. viewerbar `scrollWidth 462 / clientWidth 300`. Screenshot: `shots\08-doc-300x600-overflow.png` (clearly shows `横向` field cut at edge and `竖向` gone).
- Same geometry with warning visible at 300×200; plus file warning bar adds 52–71 px header height. With DOCX loaded: at 500×400 viewer height is only 72 px (topbar 67 + tabs38 + formatbar73 + warning52 + viewerbar70 + status28); at 300×200 (warning dismissed) viewer height is 0 — the page area disappears. At 300×200 `viewerbar` begins at y=315 (below viewport). This is partly acknowledged in README ('300×200 时固定栏会占满高度'), but not the horizontal clipping.
- **README claim:** `README.md:125` says `500×400、300×200 窗口均实测无横向溢出`. Contradicted.
- **Cause:** `.zoom-box { display:flex; ... }` has no flex-wrap (`src/renderer/style.css:146-149`); narrow media query only sets `margin-left:0` (`style.css:298`), and inputs are width 62. Fix: allow zoom-box to wrap/stack inputs at narrow width, or narrow controls; and update README claim/test.

### P2-2. Stale '单面' copy contradicts the built-in manual duplex feature
- Welcome screen chips: `打印强制单面` (`src/renderer/index.html:82`), while the same screen lead says `应用内单面与手动双面打印` (`index.html:75`).
- After opening both DOCX and PDF, status bar `docState` is `本地 DOCX · 可编辑 · 单面提交` or `本地 PDF · 只读 · 单面提交` (`src/renderer/app.js:389`, seen in screenshots 04/16).
- The print dialog has a 双面打印 checkbox with a full two-pass workflow, and the app intentionally exposes manual duplex. The old '强制单面' wording is misleading about capability.
- Also low: zero-document format hint says `请先打开 DOCX 文档。` (`app.js` refreshFormatHint, observed after closing all tabs), even though the welcome screen and file dialog explicitly support PDF.

### P2-3. '打开中…' placeholder is never scrolled into view when the tab strip overflows
- With 15 PDF tabs filling the strip and scrollLeft 438 (scrollWidth 1752 / clientWidth 1266), opening a 16th file: at 640 ms tabs=16, opening=true, placeholder rect [1269..1379] is fully outside the 1266 px viewport while active tab ends at 1266; scrollLeft stays 438. At 797 ms opening ends and scrollLeft jumps to 551.33 to show the new active tab. Observed placeholder lifetime ~157 ms for a 5-page PDF copy; real DOCX was ~3 s initially, so the invisible window is longer.
- Cause: renderTabs's rAF scrolls only `.doc-tab.active` into view (app.js ~305-311), not the `.doc-tab-opening` placeholder. Violates the intent of the per-tab opening placeholder (README:95).
- Evidence: monitor log `monitor-open1.log`/`state-expr-overflow.txt` + screenshot `shots\18-tab-opening-placeholder-overflow.png` (likely caught after state settled); `17-many-tabs-overflow.png`, `19-many-tabs-16-loaded.png`.

### P2-4. Failure toast is raw English technical text with no filename/context
- Corrupt `scratch\docs\corrupt.pdf` attempt: red error toast exactly `Input does not contain a PDF header.` (English, 8 s), no file name. State recovered afterward (16 tabs remained, opening placeholder removed, old doc active). Screenshot `shots\20-corrupt-pdf-error-toast.png`.
- Missing-file attempt earlier produced raw Node text: `ENOENT: no such file or directory, stat ...`.
- Cause: `showOpError(e)` → `toast(errText(e), 'error', 8000)`; `errText` returns `e.message` only (`src/renderer/app.js:81-84`, `103-106`, called in `openDocument` catch ~986). Fix: prefix `无法打开 “<filename>”：` plus friendly Chinese reason/next step, keep detail for console.

## P3 — lower-priority inconsistencies / accessibility

- **Print guards inconsistent/silent:** during printing, `switchTabAction` shows `正在打印，暂不能切换标签页。` (app.js:1086) and `requestOpenPaths` shows `正在打印，暂不能打开其他文档。` (app.js:934), but Ctrl+W / tab × hits `closeTabAction` guard `if (!tabId || printActive) return;` (app.js:1107) with no toast, and `openFileDialog` returns silently on printActive (app.js:905-906). Reproduced with printActive=true only (no print call): Ctrl+W gave no dialog/toast/change. Likely also the 打开 button path gives no feedback.
- **Tablist keyboard gap:** 16 tabs = 16 `role=tab` buttons all with no tabindex (all tab stops); with active tab focused, CDP ArrowLeft/ArrowRight neither moved focus nor active tab. No roving tabindex/arrow-key handling; WAI-ARIA tablist pattern expects arrows. (Ctrl+Tab does work in code.)
- **Ctrl+A after open is a no-op:** after opening sample.docx from a second instance, activeElement is `viewer` and Ctrl+A does nothing; editing shortcuts only apply when activeElement is the hidden textarea `#ime`. After focusing #ime (as the app does after a dialog closes), Ctrl+A selected 1855 chars and typing made dirty=true. This is a common-keyboard-expectation gap; hint '点击文字定位' partially explains the click-first flow.
- **Range field a11y:** validation text is shown inside `role=alert` and is immediate/clear (tested invalid, out-of-range, reversed, zero, full-width, dedupe), but the input never gets `aria-invalid=true`; confirm stays enabled after errors (submit is blocked instead). Minor; helpful to set aria-invalid on error.
- **Dead CSS class:** `ui.assocDocx/assocPdf.classList.toggle('assoc-yes', ...)` (app.js:1176-1177) has no CSS rule; only `.assoc-line .yes/.no` exist (style.css:234-235). Code-read only — not independently visually checked this pass.
- **Code-read risk (not repro'd):** `openDocument` shows `已打开 …` toast before `await startAllPagesLoad()` and ignores its boolean result (~app.js:979-984); page-level failures only appear in the page placeholder (`无法显示此页：…`). Could leave stale success toast after partial failure.

## Checked and OK / not issues
- Zero-document state after discarding only dirty tab: resets cleanly — title `HP printer fix · 本地文档阅读与打印`, welcome visible, docTabs/wiewer hidden, docName `—`, docState `就绪`, pageTotal 0, pageInput 1, selectionStatus `未选择文字`, hint → `请先打开 DOCX 文档。`, formatbar `is-inactive`; old doc toasts cleared. Active focus remains on hidden #ime though (minor). Screenshot `shots\15-zero-doc-after-discard.png`.
- PDF read-only state: formatbar is inactive; save/undo disabled; hint `PDF 为只读：可浏览、缩放、跳页和打印，不支持修改。`; pages render; docState is the stale '单面提交' wording above. Screenshot 16.
- Page range validation messages are exact Chinese and handle full-width digits/dashes, spaces, dedupe/sort; error text cleared on valid input. Screenshot 10.
- Tab × dirty prompt correctly says `关闭此标签页`; cancel reverted (dialog closed, dirty true, same title). Tab list scrollbar works; after load the active last tab is brought into view.
- At 1266×635 and 500×400 loaded DOCX: no horizontal document overflow except the 300 px case above. (500×400 only 72 px viewer height — see P2-1.)
- Canvas/screenshot DPR is 1.5; UI width measured in CSS px. Window height is limited by OS work area (outer 1280×820 clamps to ~1280×672 → inner 1266×635).
- Not a finding counted: JS `window.close()` in renderer bypassed the close handler; real `WM_CLOSE`/window X path is correct to test and did prompt. Did not test actual print submit by design.

## Artifact map (all under C:\Users\Shadow\Documents\deepseek-harness\default-workspace\app-review\app-ux-review)
- `REPORT.md` (this file)
- `shots\01-welcome-1280x820.png`, `02-welcome-500x400.png`, `03-welcome-300x200.png`
- `shots\04-doc-1280x672.png`, `05-doc-500x400.png`, `06-doc-300x200.png`, `07-doc-300x200-nowarn.png`, `08-doc-300x600-overflow.png`
- `shots\09-print-dialog-1266x635.png`, `10-print-dialog-range-valid.png`, `11-dirty-doc.png`, `12-close-dirty-window-prompt.png`, `14-ctrlw-during-print-silent.png`
- `shots\15-zero-doc-after-discard.png`, `16-pdf-loaded.png`, `17-many-tabs-overflow.png`, `18-tab-opening-placeholder-overflow.png`, `19-many-tabs-16-loaded.png`, `20-corrupt-pdf-error-toast.png`
- Helpers: `cdp.mjs`, `timing.mjs`, `monitor.mjs`, `task.json`, `state-expr*.txt`, `monitor-open1.log`; copies only in `docs\` (sample.docx/sample.pdf, tabs\tabcopy*.pdf, corrupt.pdf).
