'use strict';

// HP printer fix renderer: document workspace, editing UI, print dialogs.
// All privileged work goes through the contextBridge API exposed as window.zhixu.

const api = window.zhixu;
const el = (id) => document.getElementById(id);
const ui = {
  app: el('app'),
  btnOpen: el('btnOpen'), btnSave: el('btnSave'), btnSaveAs: el('btnSaveAs'),
  btnUndo: el('btnUndo'), btnRedo: el('btnRedo'), btnDefault: el('btnDefault'), btnPrint: el('btnPrint'),
  formatbar: el('formatbar'), fontFamily: el('fontFamily'), fontSize: el('fontSize'),
  docTabs: el('docTabs'),
  btnBold: el('btnBold'), btnItalic: el('btnItalic'), btnUnderline: el('btnUnderline'),
  fontColor: el('fontColor'), btnColorApply: el('btnColorApply'),
  swatches: Array.from(document.querySelectorAll('.swatch')),
  formatHint: el('formatHint'), warningBar: el('warningBar'), warningText: el('warningText'), warningClose: el('warningClose'),
  welcome: el('welcome'), welcomeOpen: el('welcomeOpen'), welcomeDefault: el('welcomeDefault'),
  viewerWrap: el('viewerWrap'), btnPrevPage: el('btnPrevPage'), pageInput: el('pageInput'),
  pageTotal: el('pageTotal'), btnNextPage: el('btnNextPage'), docName: el('docName'),
  docTitle: el('docTitle'), dirtyBadge: el('dirtyBadge'),
  btnZoomOut: el('btnZoomOut'), zoomSelect: el('zoomSelect'), btnZoomIn: el('btnZoomIn'), btnFitWidth: el('btnFitWidth'),
  zoomX: el('zoomX'), zoomY: el('zoomY'),
  viewer: el('viewer'), pages: el('pages'), docState: el('docState'),
  selectionStatus: el('selectionStatus'), zoomStatus: el('zoomStatus'),
  loading: el('loading'), loadingText: el('loadingText'), loadingDetail: el('loadingDetail'),
  toasts: el('toasts'), ime: el('ime'),
  printDialog: el('printDialog'), printForm: el('printForm'), printTitle: el('printTitle'),
  printTotals: el('printTotals'), printCloseX: el('printCloseX'), printPrinter: el('printPrinter'),
  printerHint: el('printerHint'), rangeAll: el('rangeAll'), rangeCustom: el('rangeCustom'),
  rangeAllCount: el('rangeAllCount'), rangeInput: el('rangeInput'), rangeError: el('rangeError'),
  duplex: el('duplex'), copies: el('copies'), copiesMinus: el('copiesMinus'), copiesPlus: el('copiesPlus'),
  virtualHint: el('virtualHint'), printError: el('printError'), printCancel: el('printCancel'), printConfirm: el('printConfirm'),
  continueDialog: el('continueDialog'), continueTitle: el('continueTitle'), continueCopy: el('continueCopy'),
  continueText: el('continueText'), continueStatus: el('continueStatus'),
  continueButton: el('continueButton'), continueCancel: el('continueCancel'),
  confirmDialog: el('confirmDialog'), confirmTitle: el('confirmTitle'), confirmText: el('confirmText'),
  confirmCancel: el('confirmCancel'), confirmDiscard: el('confirmDiscard'), confirmSave: el('confirmSave'),
  assocDialog: el('assocDialog'), assocCloseX: el('assocCloseX'), assocDocx: el('assocDocx'), assocPdf: el('assocPdf'),
  assocMessage: el('assocMessage'), assocClose: el('assocClose'), assocRefresh: el('assocRefresh'), assocRegister: el('assocRegister'),
};

const EMPTY_SEL = { text: '', html: '' };
let appState = { meta: null, dirty: false, canUndo: false, canRedo: false, version: 0 };
let meta = null;
let zoom = 100;
let zoomY = 100;
let pageSig = '';
let lastVersion = -1;
let editIntentPending = false; // 本次 version 变化是否来自编辑/撤销/改色（用于推迟重渲染到输入空闲）
const EDIT_IDLE_RENDER_DELAY_MS = 600;
let currentPage = 1;
let pageEls = [];
let selection = EMPTY_SEL;
let selectionAnchor = null;
let drag = null;
let pendingColor = null;
let opChain = Promise.resolve();
let printActive = false;
let printersCache = null;
let printDialogLoadSeq = 0;
let continueCtx = null;
let continueBusy = false;
let saveNoticeAcknowledged = false;
let warningDismissed = false;
let closingPromptOpen = false;
let confirmResolver = null;
let fonts = [];
let lastFontValue = '';
let composing = false;
let refreshTimer = 0;
let scrollRaf = 0;
let zoomPresets = [50, 75, 100, 125, 150, 200, 300];
let tabViews = new Map(); // 每个标签页记住自己的缩放、滚动位置、已关闭的提示状态
let tabsSig = '';
let pendingScrollTop = null; // 下一次 rebuildPages 的 rAF 要恢复的像素滚动位置
let openingTabs = []; // 正在后台打开的新文档占位标签：{id,name,kind}（不占全屏遮罩）
let openingSeq = 0;
let pageLoadToken = 0; // 全页加载代次：切换标签/重建页面会令旧代次自动停止
let pageLoadBusyTabId = null; // 当前正在逐页载入的标签（该标签显示“载入中…”）
let openChain = Promise.resolve(); // 打开文档的专用队列，不阻塞当前文档的阅读/切换
let pageReadyWaiters = new Set(); // 等某页就绪的短暂等待者（doc:page-ready 事件到达即唤醒，不等退避计时）

function errText(e) {
  if (!e) return '未知错误';
  return e.message ? e.message : String(e);
}

// 等某页就绪：主进程推送 doc:page-ready 时立即醒来；超时则回退到下一次轮询。
function waitForPageReady(epoch, pageNumber, ms) {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (done) return; done = true; clearTimeout(timer); pageReadyWaiters.delete(entry); resolve(); };
    const entry = { epoch, pageNumber, finish };
    const timer = setTimeout(finish, ms);
    pageReadyWaiters.add(entry);
  });
}

function toast(message, type, ms) {
  const t = document.createElement('div');
  t.className = 'toast' + (type ? ' ' + type : '');
  t.textContent = String(message);
  ui.toasts.appendChild(t);
  while (ui.toasts.children.length > 5) ui.toasts.firstElementChild.remove();
  const life = typeof ms === 'number' ? ms : 3600;
  const remove = () => {
    if (!t.isConnected) return;
    t.classList.add('out');
    setTimeout(() => t.remove(), 300);
  };
  setTimeout(remove, life);
  t.addEventListener('click', remove, { once: true });
  return t;
}

function showOpError(e) {
  console.error('[HP printer fix]', e);
  toast(errText(e), 'error', 8000);
}

function queueDoc(fn) {
  const p = opChain.then(fn);
  opChain = p.then(() => undefined, (err) => { showOpError(err); });
  return p;
}

function clamp(n, lo, hi) { return Math.max(lo, Math.min(hi, n)); }

function showLoading(title, detail) {
  ui.loadingText.textContent = title || '正在处理…';
  ui.loadingDetail.textContent = detail || '';
  ui.loading.hidden = false;
  updateInert();
}
function setLoadingDetail(text) { ui.loadingDetail.textContent = text || ''; }
function hideLoading() {
  ui.loading.hidden = true;
  updateInert();
}
function updateInert() {
  const modal = !!document.querySelector('dialog[open]');
  ui.app.inert = modal || !ui.loading.hidden;
}
function anyDialogOpen() { return !!document.querySelector('dialog[open]'); }

function focusIme() {
  if (!meta || !meta.editable || printActive || anyDialogOpen()) return;
  try { ui.ime.focus({ preventScroll: true }); } catch {}
}

function emptySelection() {
  selection = EMPTY_SEL;
  selectionAnchor = null;
  ui.selectionStatus.textContent = '未选择文字';
  drawSelectionVisual(null);
  refreshFormatHint();
}

function selectionSummary(text) {
  const compact = String(text || '').replace(/\s+/g, ' ').trim();
  const prefix = compact ? '：' + compact.slice(0, 20) + (compact.length > 20 ? '…' : '') : '';
  return '已选择 ' + String(text || '').length + ' 字' + prefix;
}

function setSelection(sel) {
  const s = sel && typeof sel.text === 'string' ? sel : EMPTY_SEL;
  selection = { text: s.text || '', html: s.html || '' };
  if (!selection.text) {
    selectionAnchor = null;
    ui.selectionStatus.textContent = '未选择文字';
    drawSelectionVisual(null);
    refreshFormatHint();
    setFormatButtonsState();
    return;
  }
  ui.selectionStatus.textContent = selectionSummary(selection.text);
  if (selectionAnchor) selectionAnchor.textLength = selection.text.length;
  drawSelectionVisual(selectionAnchor);
  applySelectionFormats(selection.html);
  refreshFormatHint();
}

function refreshFormatHint() {
  if (!meta) { ui.formatHint.textContent = '请先打开 DOCX 或 PDF 文档。'; return; }
  if (meta.kind !== 'docx') { ui.formatHint.textContent = 'PDF 为只读：可浏览、缩放、跳页和打印，不支持修改。'; return; }
  if (selection.text) { ui.formatHint.textContent = '已选中文字：修改格式会作用于选区。'; return; }
  if (pendingColor) { ui.formatHint.textContent = '已选颜色 ' + pendingColor + '：接下来输入的文字将使用它。'; return; }
  ui.formatHint.textContent = '点击文字定位；拖动选择后可改字体、字号、加粗等。';
}

function setFormatButtonsState() {
  const editable = !!(meta && meta.editable);
  if (!selection.text) {
    // Keep whatever state was last shown for inserted text; but do not pretend selection facts.
    if (!editable) {
      ui.btnBold.setAttribute('aria-pressed', 'false');
      ui.btnItalic.setAttribute('aria-pressed', 'false');
      ui.btnUnderline.setAttribute('aria-pressed', 'false');
    }
    return;
  }
  // format parsing sets the actual values; this exists only as refresh hook.
}

function toHexColor(value) {
  if (!value) return null;
  let s = String(value).trim().toLowerCase();
  if (/^#[0-9a-f]{6}$/.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  const m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/);
  if (m) {
    const h = (x) => Math.max(0, Math.min(255, Number(x))).toString(16).padStart(2, '0');
    return '#' + h(m[1]) + h(m[2]) + h(m[3]);
  }
  return null;
}

function ensureFontOption(name) {
  if (!name) return;
  const exists = Array.from(ui.fontFamily.options).some(o => o.value === name);
  if (!exists) ui.fontFamily.add(new Option(name, name));
  ui.fontFamily.value = name;
  lastFontValue = name;
}

function resetFormatControls() {
  ui.fontFamily.value = '';
  ui.fontSize.value = '';
  ui.btnBold.setAttribute('aria-pressed', 'false');
  ui.btnItalic.setAttribute('aria-pressed', 'false');
  ui.btnUnderline.setAttribute('aria-pressed', 'false');
  ui.fontColor.value = '#d32f2f';
}

function applySelectionFormats(html) {
  if (!html) return;
  let doc;
  try { doc = new DOMParser().parseFromString(html, 'text/html'); } catch { return; }
  const body = doc.body;
  if (!body) return;
  const raw = body.innerHTML || '';
  const faceEls = body.querySelectorAll('font[face]');
  // Writer 可能在旧字体外面再套新字体；最内层才是当前应用的字体。
  const faceEl = faceEls.length ? faceEls[faceEls.length - 1] : null;
  let face = faceEl ? faceEl.getAttribute('face') : '';
  if (face) {
    face = face.replace(/^[\s"']+|[\s"']+$/g, '').split(',')[0].trim();
    if (face) ensureFontOption(face);
  }
  const sizeMatch = raw.match(/font-size\s*:\s*([0-9]+(?:\.[0-9]+)?)\s*pt/i);
  if (sizeMatch) {
    const n = Number(sizeMatch[1]);
    if (Number.isFinite(n) && n > 0) ui.fontSize.value = String(Math.round(n * 10) / 10);
  }
  const bold = /<b[\s>]/i.test(raw) || /<strong[\s>]/i.test(raw) || /font-weight\s*:\s*(bold|[6-9]00)/i.test(raw);
  const italic = /<i[\s>]/i.test(raw) || /<em[\s>]/i.test(raw) || /font-style\s*:\s*italic/i.test(raw);
  const underline = /<u[\s>]/i.test(raw) || /text-decoration[^;"']*underline/i.test(raw);
  ui.btnBold.setAttribute('aria-pressed', String(bold));
  ui.btnItalic.setAttribute('aria-pressed', String(italic));
  ui.btnUnderline.setAttribute('aria-pressed', String(underline));
  const colorEl = body.querySelector('font[color]');
  let color = colorEl ? colorEl.getAttribute('color') : '';
  if (!color) color = raw.match(/(?:^|[;"'])\s*color\s*:\s*([^;"']+)/i)?.[1] || '';
  const hex = toHexColor(color);
  if (hex) ui.fontColor.value = hex;
}

// ---------- State application and page rendering ----------

// ---------- WPS 风格文档标签栏 ----------
function anyDirtyNow() { return !!(appState && (appState.anyDirty || (appState.tabs || []).some(t => t.dirty))); }

function renderTabs(s) {
  if (!ui.docTabs) return;
  const tabs = Array.isArray(s && s.tabs) ? s.tabs : [];
  const active = (s && s.activeTabId) || null;
  const openings = openingTabs;
  const sig = JSON.stringify([active, tabs.map(t => [t.id, t.name, t.kind, !!t.dirty]), openings.map(o => [o.id, o.name, o.kind]), pageLoadBusyTabId]);
  if (sig === tabsSig) return;
  tabsSig = sig;
  ui.docTabs.textContent = '';
  if (!tabs.length && !openings.length) { ui.docTabs.hidden = true; return; }
  ui.docTabs.hidden = false;
  for (const tab of tabs) {
    const item = document.createElement('div');
    item.className = 'doc-tab' + (tab.id === active ? ' active' : '');
    item.dataset.tabId = tab.id;
    const main = document.createElement('button');
    main.type = 'button'; main.className = 'doc-tab-main'; main.setAttribute('role', 'tab');
    main.setAttribute('aria-selected', tab.id === active ? 'true' : 'false');
    main.dataset.tabSwitch = tab.id; main.title = tab.path || tab.name || '';
    const name = document.createElement('span'); name.className = 'doc-tab-name'; name.textContent = tab.name || '未命名文档';
    const kind = document.createElement('span'); kind.className = 'doc-tab-kind'; kind.textContent = tab.kind === 'docx' ? 'DOCX' : 'PDF';
    main.append(name, kind);
    if (tab.dirty) { const dot = document.createElement('span'); dot.className = 'doc-tab-dirty'; dot.title = '有未保存修改'; dot.setAttribute('aria-label', '有未保存修改'); main.append(dot); }
    if (tab.id === pageLoadBusyTabId) { const ld = document.createElement('span'); ld.className = 'doc-tab-progress'; ld.textContent = '载入中…'; main.append(ld); }
    const close = document.createElement('button');
    close.type = 'button'; close.className = 'doc-tab-close'; close.dataset.tabClose = tab.id;
    close.setAttribute('aria-label', '关闭 ' + (tab.name || '文档')); close.title = '关闭标签页'; close.textContent = '×';
    item.append(main, close); ui.docTabs.append(item);
  }
  for (const o of openings) {
    const item = document.createElement('div');
    item.className = 'doc-tab doc-tab-opening';
    item.dataset.openingId = o.id;
    item.title = '正在打开 ' + (o.name || '文档') + '…';
    item.setAttribute('aria-busy', 'true');
    const main = document.createElement('div'); main.className = 'doc-tab-main';
    const name = document.createElement('span'); name.className = 'doc-tab-name'; name.textContent = o.name || '文档';
    const kind = document.createElement('span'); kind.className = 'doc-tab-kind'; kind.textContent = o.kind === 'docx' ? 'DOCX' : 'PDF';
    const wait = document.createElement('span'); wait.className = 'doc-tab-progress'; wait.textContent = '打开中…';
    main.append(name, kind, wait); item.append(main); ui.docTabs.append(item);
  }
  const add = document.createElement('button'); add.type = 'button'; add.className = 'doc-tab-new'; add.id = 'btnTabNew';
  add.textContent = '＋'; add.title = '打开另一个文档（Ctrl+O）'; add.setAttribute('aria-label', '打开另一个文档');
  ui.docTabs.append(add);
  // 标签变多后，把当前标签滚到可见位置；不滚动页面本身。
  requestAnimationFrame(() => {
    // 新文档的「打开中…」占位若在标签栏右侧不可见，滚到它；否则滚到当前标签。
    const openingsEls = ui.docTabs.querySelectorAll('.doc-tab-opening');
    const at = openingsEls.length ? openingsEls[openingsEls.length - 1] : ui.docTabs.querySelector('.doc-tab.active');
    if (!at) return;
    const l = at.offsetLeft, r0 = l + at.offsetWidth;
    if (l < ui.docTabs.scrollLeft) ui.docTabs.scrollLeft = l;
    else if (r0 > ui.docTabs.scrollLeft + ui.docTabs.clientWidth) ui.docTabs.scrollLeft = r0 - ui.docTabs.clientWidth;
  });
}

function captureActiveTabView() {
  const id = appState && appState.activeTabId;
  if (!id || !appState.meta) return;
  tabViews.set(id, {
    zoom, zoomY, currentPage, scrollTop: ui.viewer.scrollTop, warningDismissed, saveNoticeAcknowledged,
    selection: { text: selection.text, html: selection.html },
    selectionAnchor: selectionAnchor ? JSON.parse(JSON.stringify(selectionAnchor)) : null,
  });
}

function adoptTabState(s, view) {
  selection = EMPTY_SEL; selectionAnchor = null; pendingColor = null; drag = null;
  resetFormatControls();
  ui.selectionStatus.textContent = '未选择文字';
  warningDismissed = !!(view && view.warningDismissed);
  saveNoticeAcknowledged = !!(view && view.saveNoticeAcknowledged);
  if (view && Number.isFinite(Number(view.zoom))) {
    const zx = Math.round(Number(view.zoom) * 100) / 100;
    const zy = view.zoomY !== undefined && Number.isFinite(Number(view.zoomY)) ? Math.round(Number(view.zoomY) * 100) / 100 : zx;
    if (zx > 0 && zy > 0) {
      zoom = zx;
      zoomY = zy;
      updateZoomUi();
    }
  }
  const vp = view && Number.isFinite(Number(view.currentPage)) ? Math.round(Number(view.currentPage)) : 1;
  currentPage = s && s.meta ? clamp(vp, 1, s.meta.pageCount) : 1;
  pendingScrollTop = view && Number.isFinite(Number(view.scrollTop)) ? Math.max(0, Number(view.scrollTop)) : 0;
  pageSig = ''; lastVersion = -1;
  ui.pageInput.value = String(currentPage);
  ui.viewer.scrollTop = 0;
  applyState(s);
  // 原生 Writer 选区在切换标签后仍保留；只清 UI 会让下一次输入/删除误作用于旧选区。
  // 若切走前有选区，则从 tab view 恢复它的可视覆盖层和格式栏状态。
  if (view && view.selection && view.selection.text) {
    selection = { text: view.selection.text, html: view.selection.html || '' };
    selectionAnchor = view.selectionAnchor ? JSON.parse(JSON.stringify(view.selectionAnchor)) : null;
    ui.selectionStatus.textContent = selectionSummary(selection.text);
    drawSelectionVisual(selectionAnchor);
    applySelectionFormats(selection.html);
    refreshFormatHint();
  }
}

function applyState(s) {
  if (!s || typeof s !== 'object') return;
  appState = s;
  meta = s.meta || null;
  renderTabs(s);
  const has = !!meta;
  const editable = has && !!meta.editable;
  ui.welcome.hidden = has;
  ui.viewerWrap.hidden = !has;
  ui.btnSave.disabled = !editable;
  ui.btnSaveAs.disabled = !editable;
  ui.btnUndo.disabled = !editable || !s.canUndo;
  ui.btnRedo.disabled = !editable || !s.canRedo;
  ui.btnPrint.disabled = !has;
  ui.btnDefault.disabled = false;
  ui.fontFamily.disabled = !editable;
  ui.fontSize.disabled = !editable;
  ui.btnBold.disabled = !editable; ui.btnItalic.disabled = !editable; ui.btnUnderline.disabled = !editable;
  ui.fontColor.disabled = !editable; ui.btnColorApply.disabled = !editable;
  ui.swatches.forEach(sw => { sw.disabled = !editable; });
  ui.formatbar.classList.toggle('is-inactive', !editable);

  if (!has) {
    document.title = 'HP printer fix · 本地文档阅读与打印';
    ui.docTitle.hidden = true;
    ui.docName.textContent = '—';
    ui.dirtyBadge.hidden = true;
    ui.warningBar.hidden = true;
    ui.docState.textContent = '就绪';
    ui.pageTotal.textContent = '0';
    ui.pageInput.value = '1';
    ui.pageInput.max = '1';
    pageSig = ''; pageEls = []; ui.pages.textContent = ''; lastVersion = -1;
    refreshFormatHint();
    return;
  }

  ui.docTitle.hidden = false;
  ui.docName.textContent = meta.name;
  ui.docName.title = meta.path || '';
  ui.dirtyBadge.hidden = !s.dirty;
  ui.pageTotal.textContent = String(meta.pageCount);
  ui.pageInput.max = String(meta.pageCount);
  if (Number(ui.pageInput.value) < 1 || Number(ui.pageInput.value) > meta.pageCount) ui.pageInput.value = String(currentPage);
  ui.rangeAllCount.textContent = '（共 ' + meta.pageCount + ' 页）';
  ui.docState.textContent = meta.kind === 'docx' ? '本地 DOCX · 可编辑 · 每趟单面提交' : '本地 PDF · 只读 · 每趟单面提交';
  document.title = (s.dirty ? '● ' : '') + (meta.name || '文档') + ' — HP printer fix';
  const mf = Array.isArray(meta.missingFonts) ? meta.missingFonts : [];
  if (mf.length && !warningDismissed) {
    ui.warningText.textContent = '字体提示：本机未找到 ' + mf.join('、') + '。这些文字可能以替代字体显示和打印，请仔细核对。';
    ui.warningBar.hidden = false;
  } else {
    ui.warningBar.hidden = true;
  }
  refreshFormatHint();

  const sig = String(s.activeTabId || '') + '|' + meta.kind + '|' + meta.pageCount + '|' + JSON.stringify(meta.pageSizesPx);
  if (sig !== pageSig) {
    pageSig = sig;
    selectionAnchor = null;
    rebuildPages(currentPage);
  }
  if (s.version !== lastVersion) {
    lastVersion = s.version;
    const fromEdit = editIntentPending;
    editIntentPending = false;
    invalidatePageImages(fromEdit ? EDIT_IDLE_RENDER_DELAY_MS : 50);
  }
}

function invalidatePageImages(delay = 50) {
  for (const po of pageEls) {
    po.key = null;
    po.pendingKey = null;
    po.requestId += 1;
  }
  // 编辑后不要立刻全页重渲染：等输入空闲（新编辑/undo/redo 会重新计时）再开始。
  // 否则第一张 2.4 秒的页面渲染会占住主进程队列，把下一次按键 ack 拖到 2.5 秒。
  scheduleRefresh(delay);
}

function scheduleRefresh(delay) {
  if (refreshTimer) clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => { refreshTimer = 0; refreshVisiblePages(); startAllPagesLoad(); }, delay);
}

function rebuildPages(prevPage) {
  if (!meta) return;
  ui.pages.textContent = '';
  pageEls = [];
  const sizes = meta.pageSizesPx || [];
  const zx = zoom / 100;
  const zy = zoomY / 100;
  const firstSizes = sizes[0] || { width: meta.pages[0].width / 15, height: meta.pages[0].height / 15 };
  const startPage = clamp(Math.round(Number(prevPage) || 1), 1, meta.pageCount);
  currentPage = startPage;
  ui.pageInput.value = String(currentPage);
  for (let i = 0; i < meta.pageCount; i++) {
    const sz = sizes[i] || firstSizes;
    const pe = document.createElement('div');
    pe.className = 'page';
    pe.dataset.page = String(i + 1);
    pe.style.width = (Math.round(sz.width * zx * 100) / 100) + 'px';
    pe.style.height = (Math.round(sz.height * zy * 100) / 100) + 'px';
    const ph = document.createElement('div');
    ph.className = 'page-placeholder';
    ph.textContent = '正在载入页面…';
    const img = document.createElement('img');
    img.className = 'page-img';
    img.alt = '第 ' + (i + 1) + ' 页';
    img.draggable = false;
    img.decoding = 'async';
    img.style.visibility = 'hidden';
    const label = document.createElement('span');
    label.className = 'page-label';
    label.textContent = '第 ' + (i + 1) + ' 页';
    const po = { el: pe, img, ph, label, index: i, key: null, pendingKey: null, pendingPromise: null, requestId: 0, hasImage: false };
    img.addEventListener('load', () => {
      po.hasImage = true;
      img.style.visibility = 'visible';
      ph.hidden = true;
    });
    img.addEventListener('error', () => {
      if (!po.hasImage) {
        ph.hidden = false;
        ph.classList.add('error');
        ph.textContent = '无法显示此页';
      }
    });
    pe.append(ph, img, label);
    ui.pages.appendChild(pe);
    pageEls.push(po);
  }
  drawSelectionVisual(selectionAnchor);
  requestAnimationFrame(() => {
    if (!meta || !pageEls.length) return;
    if (pendingScrollTop !== null) { ui.viewer.scrollTop = Math.max(0, pendingScrollTop); pendingScrollTop = null; updateCurrentPage(); refreshVisiblePages(); return; }
    const p = Math.min(Math.max(1, startPage), pageEls.length);
    const po = pageEls[p - 1];
    const top = ui.viewer.scrollTop + po.el.getBoundingClientRect().top - ui.viewer.getBoundingClientRect().top - 16;
    ui.viewer.scrollTop = Math.max(0, top);
    updateCurrentPage();
    refreshVisiblePages();
  });
  scheduleRefresh(0);
}

function ensurePage(i) {
  const po = pageEls[i];
  if (!po || !meta) return Promise.resolve(false);
  const sz = (meta.pageSizesPx || [])[i] || { width: 800, height: 1000 };
  const factor = Math.max(1.6, (Math.max(zoom, zoomY) / 100) * 1.25);
  const pw = Math.round(Math.min(2400, Math.max(800, sz.width * factor)));
  const key = appState.version + ':' + pw + ':' + meta.path;
  if (po.key === key) return Promise.resolve(true);
  if (po.pendingKey === key && po.pendingPromise) return po.pendingPromise;
  po.pendingKey = key;
  const rid = ++po.requestId;
  const epoch = appState.version;
  const promise = (async () => {
    try {
      let r = null;
      // 流式预览：目标页还在后台预取时主进程立即返回 { pending: true }（不占住 IPC 队列）。
      // 短暂让出后用同一 po/requestId/epoch 重试，期间切标签、滚动、输入可随时插队。
      const pendingDeadline = Date.now() + 120000;
      let pendingDelay = 80; // 逐页就绪前等待：doc:page-ready 立即唤醒，未收到事件才渐退轮询（上限 400ms）
      for (;;) {
        r = await api.invoke('doc:render-page', i + 1, pw, epoch);
        if (rid !== po.requestId || !appState || appState.version !== epoch) return false;
        if (r && r.stale) return false; // 主进程判定该 epoch 已过期（undo/redo 等），未做无谓渲染
        if (r && r.ok && r.pending) {
          if (Date.now() > pendingDeadline) throw new Error('页面载入超时');
          await waitForPageReady(epoch, i + 1, pendingDelay);
          pendingDelay = Math.min(400, Math.round(pendingDelay * 1.6));
          if (rid !== po.requestId || !appState || appState.version !== epoch) return false;
          continue;
        }
        break;
      }
      if (!r || !r.ok) throw new Error((r && r.error) || '页面渲染失败');
      // 等本次 data URL 真正 decode 成功后才写入 po.key；否则一次失败会永远命中缓存，
      // 之后再也不会重试（is 页的 key 已经提前等于当前 key）。
      const loaded = await new Promise((resolve) => {
        let done = false;
        const finish = (ok) => { if (done) return; done = true; resolve(ok); };
        po.img.addEventListener('load', () => finish(true), { once: true });
        po.img.addEventListener('error', () => finish(false), { once: true });
        po.img.src = r.dataUrl;
        setTimeout(() => finish(false), 5000);
      });
      if (loaded) {
        po.key = key;
        po.pendingKey = null;
        po.ph.classList.remove('error');
        po.ph.textContent = '正在载入页面…';
        if (po.hasImage) po.ph.hidden = true;
      } else {
        po.key = null;
        po.pendingKey = null;
        if (!po.hasImage) {
          po.ph.hidden = false;
          po.ph.classList.add('error');
          po.ph.textContent = '无法显示此页';
        }
      }
      return loaded;
    } catch (e) {
      if (rid !== po.requestId) return false;
      po.pendingKey = null;
      if (!po.hasImage) {
        po.ph.hidden = false;
        po.ph.classList.add('error');
        po.ph.textContent = '无法显示此页：' + errText(e);
      }
      return false;
    } finally {
      if (po.pendingPromise === promise) po.pendingPromise = null;
    }
  })();
  po.pendingPromise = promise;
  return promise;
}

function refreshVisiblePages() {
  if (!meta || !pageEls.length) return;
  const vr = ui.viewer.getBoundingClientRect();
  const margin = Math.max(320, vr.height * 0.7);
  const top = vr.top - margin;
  const bottom = vr.bottom + margin;
  for (const po of pageEls) {
    const r = po.el.getBoundingClientRect();
    if (r.bottom >= top && r.top <= bottom) ensurePage(po.index);
  }
}

// 一次把当前标签的全部页面都载出来，而不是等滚到下面才加载。
// 返回 Promise<boolean>；任何重建/切换/新代次会让旧循环自动停止。
function startAllPagesLoad() {
  if (!meta || !pageEls.length) return Promise.resolve(true);
  if (pageEls.every(po => !!po.key)) return Promise.resolve(true);
  const token = ++pageLoadToken;
  const list = pageEls;
  const epoch = appState.version;
  const tabId = appState.activeTabId || null;
  if (pageLoadBusyTabId !== tabId) {
    pageLoadBusyTabId = tabId;
    tabsSig = '';
    renderTabs(appState);
  }
  return (async () => {
    let ok = true;
    try {
      // 全页并行请求：主进程的页面位图已经预渲染/预热，逐页 await 只会把 IPC、
      // base64 传输与 <img> 解码串行化。每个页面的 requestId/epoch 校验仍在，
      // 换文档或缩放换代时旧响应会被丢弃。
      const results = await Promise.all(list.map((po) => {
        if (token !== pageLoadToken || list !== pageEls) return Promise.resolve(false);
        if (!appState || appState.version !== epoch) return Promise.resolve(false);
        return ensurePage(po.index);
      }));
      ok = results.every(Boolean);
    } finally {
      if (token === pageLoadToken) {
        if (pageLoadBusyTabId === tabId) pageLoadBusyTabId = null;
        tabsSig = '';
        renderTabs(appState);
      }
    }
    return ok;
  })();
}

function updateCurrentPage() {
  if (!pageEls.length) return;
  const vr = ui.viewer.getBoundingClientRect();
  const probe = vr.top + Math.min(180, vr.height * 0.3);
  let p = 1;
  for (const po of pageEls) {
    if (po.el.getBoundingClientRect().top <= probe) p = po.index + 1; else break;
  }
  currentPage = p;
  if (document.activeElement !== ui.pageInput) ui.pageInput.value = String(p);
}

function goPage(n) {
  if (!meta || !pageEls.length) return;
  const p = clamp(Math.round(Number(n) || 1), 1, meta.pageCount);
  currentPage = p;
  ui.pageInput.value = String(p);
  const po = pageEls[p - 1];
  if (!po) return;
  const top = ui.viewer.scrollTop + po.el.getBoundingClientRect().top - ui.viewer.getBoundingClientRect().top - 16;
  ui.viewer.scrollTop = Math.max(0, top);
  requestAnimationFrame(() => { updateCurrentPage(); refreshVisiblePages(); });
}

function zoomPercent(z) { return (Math.round(z * 100) / 100) + '%'; }

// 横向(zoom)与竖向(zoomY)是两个独立、无 30–300% 上下限的百分比；
// 只拒绝空值、非数字、0 和负数，因为 0 或负数不可能组成页面。
function updateZoomUi() {
  ui.zoomStatus.textContent = zoom === zoomY
    ? zoomPercent(zoom)
    : '横向 ' + zoomPercent(zoom) + ' · 竖向 ' + zoomPercent(zoomY);
  ui.zoomX.value = String(zoom);
  ui.zoomY.value = String(zoomY);
  if (zoom === zoomY) {
    if (!Array.from(ui.zoomSelect.options).some(o => Number(o.value) === zoom)) {
      ui.zoomSelect.add(new Option(zoomPercent(zoom), String(zoom)));
    }
    ui.zoomSelect.value = String(zoom);
  } else {
    let custom = ui.zoomSelect.querySelector('option[value="custom"]');
    if (!custom) {
      custom = new Option('自定义', 'custom');
      custom.disabled = true;
      ui.zoomSelect.add(custom);
    }
    ui.zoomSelect.value = 'custom';
  }
}

function setZoomAxes(zx, zy) {
  zx = Number(zx); zy = Number(zy);
  if (!Number.isFinite(zx) || !Number.isFinite(zy) || zx <= 0 || zy <= 0) return false;
  const anchorPage = currentPage;
  zoom = Math.round(zx * 100) / 100;
  zoomY = Math.round(zy * 100) / 100;
  try { localStorage.setItem('zhixu.zoom', String(zoom)); localStorage.setItem('zhixu.zoomY', String(zoomY)); } catch {}
  updateZoomUi();
  if (meta) rebuildPages(anchorPage);
  return true;
}

function setZoom(z) {
  return setZoomAxes(z, z);
}

function stepZoom(dir) {
  if (!meta) return;
  if (zoom !== zoomY) {
    // 已手动拉伸/压扁时，按钮按同一个倍率同时作用于两轴，不偷偷恢复等比例。
    const f = dir > 0 ? 1.25 : 0.8;
    setZoomAxes(zoom * f, zoomY * f);
    return;
  }
  if (dir > 0) {
    const next = zoomPresets.find(z => z > zoom);
    setZoom(next === undefined ? zoom * 1.25 : next);
  } else {
    let prev = null;
    for (const z of zoomPresets) if (z < zoom) prev = z;
    setZoom(prev === null ? zoom * 0.8 : prev);
  }
}

function fitWidth() {
  if (!meta || !meta.pageSizesPx || !meta.pageSizesPx.length) return;
  const maxW = Math.max(...meta.pageSizesPx.map(s => s.width));
  const avail = Math.max(280, ui.viewer.clientWidth - 70);
  setZoom(Math.floor((avail / maxW) * 100));
}

// ---------- Selection overlays ----------

function addOverlay(po, left, top, width, height, full) {
  const o = document.createElement('div');
  o.className = 'selection-overlay' + (full ? ' full' : '');
  if (full) {
    o.style.left = '0'; o.style.top = '0'; o.style.width = '100%'; o.style.height = '100%';
  } else {
    o.style.left = Math.max(0, left) + 'px';
    o.style.top = Math.max(0, top) + 'px';
    o.style.width = Math.max(1, width) + 'px';
    o.style.height = Math.max(1, height) + 'px';
  }
  po.el.appendChild(o);
}

function drawSelectionVisual(anchor) {
  ui.pages.querySelectorAll('.selection-overlay').forEach(n => n.remove());
  if (!anchor || !pageEls.length) return;
  if (anchor.kind === 'all') {
    for (const po of pageEls) addOverlay(po, 0, 0, 0, 0, true);
    return;
  }
  if (anchor.kind !== 'drag') return;
  const po = pageEls[anchor.pageIndex];
  if (!po) return;
  const w = po.el.clientWidth || 1;
  const h = po.el.clientHeight || 1;
  const x1 = anchor.sfx * w, y1 = anchor.sfy * h, x2 = anchor.efx * w, y2 = anchor.efy * h;
  const line = Math.max(1, Math.max(12 * zoomY / 100, Math.min(28 * zoomY / 100, h * 0.022)));
  if (anchor.moved && Math.abs(y2 - y1) > line * 1.15) {
    const left = Math.max(0, Math.min(x1, x2) - 2);
    const top = Math.min(y1, y2) - line * 0.15;
    addOverlay(po, left, top, w - left - 2, Math.abs(y2 - y1) + line * 0.8, false);
  } else if (anchor.moved) {
    const left = Math.min(x1, x2);
    const width = Math.max(Math.abs(x2 - x1), 2);
    addOverlay(po, left, Math.min(y1, y2) - line * 0.12, width, Math.abs(y2 - y1) + line * 0.9, false);
  } else {
    // A double-clicked word has a caret anchor; approximate highlight from text length.
    const left = anchor.efx > anchor.sfx ? Math.min(x1, x2) : x1;
    let width = Math.abs(x2 - x1);
    if (anchor.clickCount >= 2 || width < 3) width = Math.max(16, (anchor.textLength || 1) * 15 * zoom / 100);
    addOverlay(po, left, Math.min(y1, y2) - line * 0.12, width, line * 1.1, false);
  }
}

function addClickRing(pageIndex, fx, fy) {
  const po = pageEls[pageIndex];
  if (!po) return;
  const ring = document.createElement('div');
  ring.className = 'click-ring';
  ring.style.left = Math.max(0, fx * po.el.clientWidth - 5) + 'px';
  ring.style.top = Math.max(0, fy * po.el.clientHeight - 5) + 'px';
  po.el.appendChild(ring);
  setTimeout(() => ring.remove(), 850);
}

// ---------- Editing operations ----------

function makeDragAnchor(d, endFx, endFy, endTwips, textLength) {
  return {
    kind: 'drag', pageIndex: d.pageIndex,
    sfx: d.startFx, sfy: d.startFy, efx: endFx, efy: endFy,
    startTwips: { x: d.startX, y: d.startY }, endTwips: endTwips,
    clickCount: d.count, moved: d.moved, textLength: textLength || 0,
  };
}

function sendText(text) {
  if (!text || !meta || !meta.editable) return;
  const color = pendingColor || undefined;
  if (pendingColor) pendingColor = null;
  let r;
  queueDoc(async () => {
    r = await api.invoke('doc:type-text', { text, color });
    if (!r.ok) throw new Error(r.error);
    editIntentPending = true;
    applyState(r.state);
    setSelection(r.selection || EMPTY_SEL);
    refreshFormatHint();
  }).catch(() => {});
}

function applyCommand(name, value) {
  if (!meta || !meta.editable) return;
  queueDoc(async () => {
    const r = await api.invoke('doc:command', { name, value });
    if (!r.ok) throw new Error(r.error);
    editIntentPending = true;
    applyState(r.state);
    setSelection(r.selection || EMPTY_SEL);
    refreshFormatHint();
    focusIme();
  }).catch(() => {});
}

function applyColorAction(color) {
  const hex = toHexColor(color);
  if (!hex) { toast('无效的颜色值。', 'error'); return; }
  ui.fontColor.value = hex;
  if (!meta || !meta.editable) return;
  if (!selection.text) {
    pendingColor = hex;
    refreshFormatHint();
    toast('已选颜色 ' + hex + '。接下来输入的文字会使用这个颜色。', '', 2400);
    focusIme();
    return;
  }
  const savedAnchor = selectionAnchor;
  const savedText = selection.text;
  const anchorCopy = savedAnchor ? JSON.parse(JSON.stringify(savedAnchor)) : null;
  queueDoc(async () => {
    let r = await api.invoke('doc:apply-color', { color: hex });
    if (!r.ok) throw new Error(r.error);
    // Important: don't call setSelection before restoring, or the anchor would be lost.
    editIntentPending = true;
    applyState(r.state);
    pendingColor = null;
    let restored = null;
    if (anchorCopy && anchorCopy.kind === 'all') {
      const s2 = await api.invoke('doc:select-all');
      if (!s2.ok) throw new Error(s2.error);
      applyState(s2.state);
      restored = s2.selection || EMPTY_SEL;
      selectionAnchor = anchorCopy;
    } else if (anchorCopy) {
      const a = anchorCopy;
      const mm = async (type, tw, buttons) => {
        const q = await api.invoke('doc:mouse', { type, x: tw.x, y: tw.y, count: a.clickCount || 1, buttons, modifiers: 0 });
        if (!q.ok) throw new Error(q.error);
        if (q.reopened) applyState(q.state);
        return q;
      };
      await mm(0, a.startTwips, 1);
      if (a.moved) await mm(2, a.endTwips, 1);
      const up = await mm(1, a.endTwips, 0);
      restored = up.selection || EMPTY_SEL;
      selectionAnchor = anchorCopy;
    } else {
      const s1 = await api.invoke('doc:selection');
      restored = (s1.ok && s1.selection) ? s1.selection : EMPTY_SEL;
    }
    if (restored && restored.text) {
      selectionAnchor = anchorCopy || selectionAnchor;
      setSelection(restored);
    } else {
      selectionAnchor = null;
      drawSelectionVisual(null);
      ui.selectionStatus.textContent = '颜色已应用；原选区未能恢复。';
    }
    refreshFormatHint();
    focusIme();
  }).catch((e) => { console.error(e); });
}

function undoAction() {
  if (!meta || !meta.editable || !appState.canUndo) return;
  queueDoc(async () => {
    const r = await api.invoke('doc:undo');
    if (!r.ok) throw new Error(r.error);
    editIntentPending = true;
    applyState(r.state);
    setSelection(r.selection || EMPTY_SEL);
    refreshFormatHint();
    focusIme();
  }).catch(() => {});
}
function redoAction() {
  if (!meta || !meta.editable || !appState.canRedo) return;
  queueDoc(async () => {
    const r = await api.invoke('doc:redo');
    if (!r.ok) throw new Error(r.error);
    editIntentPending = true;
    applyState(r.state);
    setSelection(r.selection || EMPTY_SEL);
    refreshFormatHint();
    focusIme();
  }).catch(() => {});
}

function copySelection() {
  if (!meta || !meta.editable) return;
  queueDoc(async () => {
    const r = await api.invoke('doc:copy');
    if (!r.ok) throw new Error(r.error);
    setSelection(r.selection || EMPTY_SEL);
    if (r.copied) toast('已复制 ' + (r.selection.text || '').length + ' 个字符。', '', 1800);
  }).catch(() => {});
}
function cutSelection() {
  if (!meta || !meta.editable) return;
  queueDoc(async () => {
    const r = await api.invoke('doc:cut');
    if (!r.ok) throw new Error(r.error);
    editIntentPending = true;
    applyState(r.state);
    setSelection(r.selection || EMPTY_SEL);
    if (r.cut) toast('已剪切。', '', 1500);
    focusIme();
  }).catch(() => {});
}
function pasteSelection() {
  if (!meta || !meta.editable) return;
  queueDoc(async () => {
    const r = await api.invoke('doc:paste');
    if (!r.ok) throw new Error(r.error);
    editIntentPending = true;
    applyState(r.state);
    setSelection(r.selection || EMPTY_SEL);
    if (!r.pasted) toast('剪贴板里没有文本。', '', 1800);
    focusIme();
  }).catch(() => {});
}
function selectAllAction() {
  if (!meta || !meta.editable) return;
  queueDoc(async () => {
    const r = await api.invoke('doc:select-all');
    if (!r.ok) throw new Error(r.error);
    applyState(r.state);
    const sel = r.selection || EMPTY_SEL;
    if (sel.text) {
      selectionAnchor = { kind: 'all', textLength: sel.text.length };
      setSelection(sel);
    } else {
      setSelection(EMPTY_SEL);
    }
    focusIme();
  }).catch(() => {});
}

// ---------- Document open / save / confirm flows ----------

function baseName(p) { return String(p || '').split(/[\\/]/).pop() || '文档'; }

async function openFileDialog() {
  if (printActive) return;
  try {
    const r = await api.invoke('dialog:open');
    if (!r.ok) throw new Error(r.error);
    const paths = (Array.isArray(r.paths) && r.paths.length) ? r.paths : (r.path ? [r.path] : []);
    if (paths.length) await requestOpenPaths(paths);
  } catch (e) { showOpError(e); }
}

function addOpeningTab(p) {
  const name = baseName(p);
  const extMatch = /\.([^./\\]+)$/.exec(name);
  const kind = extMatch && extMatch[1].toLowerCase() === 'pdf' ? 'pdf' : 'docx';
  const item = { id: 'opening-' + (++openingSeq), name, kind };
  openingTabs.push(item);
  tabsSig = '';
  renderTabs(appState);
  return item;
}

function removeOpeningTab(id) {
  const i = openingTabs.findIndex(o => o.id === id);
  if (i >= 0) { openingTabs.splice(i, 1); tabsSig = ''; renderTabs(appState); }
}

function requestOpenPaths(paths) {
  const list = (Array.isArray(paths) ? paths : [paths]).filter(Boolean);
  if (!list.length) return Promise.resolve(false);
  if (printActive) { toast('正在打印，暂不能打开其他文档。', 'error'); return Promise.resolve(false); }
  const run = async () => {
    let any = false;
    for (const p of list) {
      // 文档初始化不占主进程队列；等待已经排队的编辑/翻页操作先完成，避免与文档状态交错。
      try { await opChain; } catch {}
      if (printActive) { toast('正在打印，暂不能打开其他文档。', 'error'); break; }
      const ok = await openDocument(p);
      if (ok) any = true;
    }
    return any;
  };
  const p = openChain.then(run, run);
  openChain = p.catch(() => {});
  return p;
}

function requestOpenPath(p) {
  return p ? requestOpenPaths([p]) : Promise.resolve(false);
}

// 新文档成为新标签页；已有标签页保持不动（不用再弹“未保存修改”确认）。
// 打开期间不再使用全屏遮罩：只在标签栏显示一个“打开中…”占位标签，旧文档仍可浏览/切换。
async function openDocument(p) {
  const prevTabId = appState.activeTabId || null;
  captureActiveTabView();
  const opening = addOpeningTab(p);
  try {
    const r = await api.invoke('doc:open', p);
    if (!r.ok) throw new Error(r.error);
    const st = r.state;
    removeOpeningTab(opening.id);
    // 打开期间用户可能翻过旧文档：在切到新标签前再次记住它的最新视图。
    if (appState.activeTabId === prevTabId) captureActiveTabView();
    if (r.reused && st.activeTabId === prevTabId) {
      applyState(st);
      toast('文档已经在当前标签页中打开：' + st.meta.name, '', 2200);
      return true;
    }
    adoptTabState(st, tabViews.get(st.activeTabId) || null);
    requestAnimationFrame(() => {
      updateCurrentPage();
      refreshVisiblePages();
      try { ui.viewer.focus({ preventScroll: true }); } catch {}
    });
    toast((r.reused ? '已切换到 ' : '已打开 ') + st.meta.name + '（共 ' + st.meta.pageCount + ' 页）', '', 2600);
    focusIme();
    if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = 0; }
    // 流式预览：不 await 全页加载。adoptTabState 已显示页面占位与“载入中…”，
    // 首屏页面/已就绪页随即出现，其余页由 startAllPagesLoad 在后台继续逐页加载。
    // openDocument 立即 resolve，全页加载不阻塞切 tab、滚动或输入。
    startAllPagesLoad();
    updateCurrentPage();
    return true;
  } catch (e) {
    removeOpeningTab(opening.id);
    showOpError(e);
    return false;
  }
}

function waitForChoice(opts) {
  return new Promise((resolve) => {
    if (confirmResolver) { const old = confirmResolver; confirmResolver = null; old('cancel'); }
    const buttons = [ui.confirmCancel, ui.confirmDiscard, ui.confirmSave];
    buttons.forEach(b => { b.hidden = true; b.onclick = null; b.type = 'button'; });
    ui.confirmTitle.textContent = opts.title || '请确认';
    ui.confirmText.textContent = opts.text || '';
    const choices = opts.choices || [];
    choices.forEach((c, i) => {
      const b = buttons[i];
      if (!b) return;
      b.hidden = false;
      b.textContent = c.label;
      b.className = 'btn' + (c.className ? ' ' + c.className : '');
      b.onclick = () => resolveConfirm(c.value);
    });
    confirmResolver = resolve;
    if (!ui.confirmDialog.open) ui.confirmDialog.showModal();
    updateInert();
    const primary = buttons.find(b => !b.hidden && b.classList.contains('primary')) || buttons.find(b => !b.hidden);
    try { primary?.focus(); } catch {}
  });
}
function resolveConfirm(value) {
  if (!confirmResolver) return;
  const r = confirmResolver; confirmResolver = null;
  if (ui.confirmDialog.open) ui.confirmDialog.close(value || '');
  r(value || 'cancel');
}

async function askUnsaved(action) {
  const closing = action === 'close';
  const closingTab = action === 'close-tab';
  const value = await waitForChoice({
    title: '当前文档有未保存的修改',
    text: '要保留这些修改吗？' + (closing ? '如果选择不保存，退出后修改会丢失。' : closingTab ? '如果选择不保存，关闭此标签页后这些修改会丢失。' : '如果选择不保存，这些修改会丢失。'),
    choices: [
      { value: 'cancel', label: '取消' },
      { value: 'discard', label: closing ? '不保存并退出' : closingTab ? '不保存并关闭' : '不保存并继续', className: 'danger' },
      { value: 'save', label: closing ? '保存并退出' : closingTab ? '保存并关闭' : '保存并继续', className: 'primary' },
    ],
  });
  if (value === 'cancel') return false;
  if (value === 'discard') return true;
  if (value === 'save') return await saveCurrent(false);
  return false;
}

async function saveCurrent(saveAs) {
  if (!meta || !meta.editable) return false;
  return queueDoc(() => saveCore(!!saveAs));
}

async function saveCore(saveAs) {
  try {
    if (!saveNoticeAcknowledged) {
      const ack = await waitForChoice({
        title: '保存前请确认',
        text: '保存会先在当前文件夹创建 .bak 备份，再用本地排版引擎重写 DOCX，最后原子替换原文件。正文、字体、表格、图片、页眉页脚等常见内容会保留，但宏、ActiveX、加密、复杂域等高级对象可能不受支持。如果文档含这类对象，请取消并用“另存为”保留原件。',
        choices: [
          { value: 'cancel', label: '取消' },
          { value: 'ack', label: '我已确认，继续保存', className: 'primary' },
        ],
      });
      if (ack !== 'ack') return false;
      saveNoticeAcknowledged = true;
    }
    let target;
    if (saveAs) {
      const d = await api.invoke('dialog:save-as', meta.name);
      if (!d.ok) throw new Error(d.error);
      if (!d.path) return false;
      target = d.path;
    }
    const r = await api.invoke('doc:save', target);
    if (!r.ok) throw new Error(r.error);
    applyState(r.state);
    if (r.saved) {
      toast('已保存：' + (r.savedPath || r.state.meta.path) + (r.backupPath ? '（已备份原文件 .bak）' : ''), 'ok', 5200);
    } else if (r.unchanged) {
      toast(saveAs ? '已另存为副本。' : '文档没有未保存的修改。', '', 2200);
    }
    focusIme();
    return true;
  } catch (e) {
    showOpError(e);
    return false;
  }
}

async function undoBlocked() { toast('没有可以撤销的修改。', '', 1600); }

function switchTabAction(tabId) {
  if (!tabId || tabId === appState.activeTabId) return;
  if (printActive) { toast('正在打印，暂不能切换标签页。', 'error'); return; }
  queueDoc(async () => { await switchTabNow(tabId); }).catch(() => {});
}

async function switchTabNow(tabId) {
  captureActiveTabView();
  const r = await api.invoke('doc:switch-tab', tabId);
  if (!r.ok) throw new Error(r.error);
  adoptTabState(r.state, tabViews.get(r.state.activeTabId) || null);
  focusIme();
}

function cycleTab(dir) {
  const tabs = Array.isArray(appState.tabs) ? appState.tabs : [];
  if (tabs.length < 2) return;
  const idx = tabs.findIndex(t => t.id === appState.activeTabId);
  const next = tabs[(idx + dir + tabs.length) % tabs.length];
  if (next) switchTabAction(next.id);
}

async function closeTabAction(tabId) {
  if (!tabId || printActive) return;
  await opChain;
  try {
    let tab = (appState.tabs || []).find(t => t.id === tabId);
    if (!tab) return;
    if (tab.dirty) {
      if (appState.activeTabId !== tabId) await switchTabNow(tabId);
      const go = await askUnsaved('close-tab');
      if (!go) return;
    }
    const prevActive = appState.activeTabId;
    const r = await api.invoke('doc:close-tab', { tabId, force: true });
    if (!r.ok) throw new Error(r.error);
    tabViews.delete(tabId);
    if (!r.state.activeTabId) adoptTabState(r.state, null);
    else if (r.state.activeTabId !== prevActive) adoptTabState(r.state, tabViews.get(r.state.activeTabId) || null);
    else applyState(r.state);
    focusIme();
  } catch (e) { showOpError(e); }
}

async function handleRequestClose() {
  if (closingPromptOpen) return;
  if (printActive) { toast('正在打印，请先在弹窗中选择“继续”或“取消”。', 'error', 3500); return; }
  closingPromptOpen = true;
  try {
    await opChain;
    // 逐个处理有未保存修改的标签页：先切到该页，再询问保存/不保存/取消。
    for (let guard = 0; guard < 100; guard++) {
      const dirtyTab = (appState.tabs || []).find(t => t.dirty);
      if (!dirtyTab) { await forceClose(); return; }
      if (dirtyTab.id !== appState.activeTabId) await switchTabNow(dirtyTab.id);
      const go = await askUnsaved('close');
      if (!go) return;
      // 已确认保存或放弃：真正关闭这个脏标签，再继续处理下一个；否则循环会卡在同一标签。
      const cr = await api.invoke('doc:close-tab', { tabId: dirtyTab.id, force: true });
      if (!cr.ok) throw new Error(cr.error);
      tabViews.delete(dirtyTab.id);
      adoptTabState(cr.state, cr.state.activeTabId ? (tabViews.get(cr.state.activeTabId) || null) : null);
      focusIme();
    }
  } catch (e) { showOpError(e); }
  finally { closingPromptOpen = false; }
}
async function forceClose() {
  try {
    const r = await api.invoke('app:force-close');
    if (!r.ok) throw new Error(r.error);
  } catch (e) { showOpError(e); }
}
function onCloseBlocked() {
  toast('正在打印，暂时不能关闭窗口。请先完成或取消当前打印。', 'error', 4000);
}

// ---------- Association dialog ----------

function describeAssoc(x) {
  if (!x) return '状态未知';
  if (x.isOurs) return 'HP printer fix（已设）';
  if (x.current) return '未设为 HP printer fix · 当前：' + x.current;
  return '未设置';
}
async function refreshAssociation() {
  try {
    const r = await api.invoke('association:status');
    if (!r.ok) throw new Error(r.error);
    const a = r.association;
    ui.assocDocx.textContent = describeAssoc(a.docx);
    ui.assocPdf.textContent = describeAssoc(a.pdf);
    ui.assocDocx.classList.toggle('assoc-yes', !!a.docx.isOurs);
    ui.assocPdf.classList.toggle('assoc-yes', !!a.pdf.isOurs);
  } catch (e) {
    ui.assocMessage.textContent = '读取关联状态失败：' + errText(e);
  }
}
async function openAssocDialog() {
  if (ui.assocDialog.open) return;
  ui.assocMessage.textContent = '';
  ui.assocDialog.showModal();
  updateInert();
  await refreshAssociation();
}

// ---------- Printing ----------

function parsePageRange(input, max) {
  let s = String(input == null ? '' : input).trim();
  if (!s) return { ok: false, error: '请输入要打印的页码，例如 1-3,5,8-10。' };
  s = s.replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
  s = s.replace(/\s*[-–—－~～至到]\s*/g, '-');
  s = s.replace(/[，、；;]/g, ',');
  const tokens = s.split(/[\s,]+/).filter(Boolean);
  if (!tokens.length) return { ok: false, error: '请输入要打印的页码，例如 1-3,5,8-10。' };
  const pages = new Set();
  for (const tok of tokens) {
    const m = tok.match(/^(\d+)(?:-(\d+))?$/);
    if (!m) return { ok: false, error: '无法识别“' + tok + '”。请输入如 1-3,5,8-10 的页码。' };
    let a = Number(m[1]);
    let b = m[2] === undefined ? a : Number(m[2]);
    if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return { ok: false, error: '页码数值过大。' };
    if (a < 1 || b < 1) return { ok: false, error: '页码必须从 1 开始。' };
    if (a > b) return { ok: false, error: '范围“' + tok + '”的起始页大于结束页。' };
    if (b > max) return { ok: false, error: '页码超出范围：本文档共 ' + max + ' 页。' };
    for (let i = a; i <= b; i++) pages.add(i);
  }
  return { ok: true, pages: Array.from(pages).sort((a, b) => a - b) };
}

function setPrintError(message) {
  if (message) { ui.printError.textContent = message; ui.printError.hidden = false; }
  else { ui.printError.textContent = ''; ui.printError.hidden = true; }
}
function setRangeError(message) { ui.rangeError.textContent = message || ''; }

function checkboxMode(checked) { return checked ? 'custom' : 'all'; }

function updatePrintRangeState(showErrors) {
  const custom = ui.rangeCustom.checked;
  ui.rangeInput.disabled = !custom;
  if (!custom) { setRangeError(''); return; }
  const text = ui.rangeInput.value;
  if (!text.trim()) {
    if (showErrors) setRangeError('请输入要打印的页码，例如 1-3,5,8-10。'); else setRangeError('');
    return;
  }
  const r = parsePageRange(text, meta ? meta.pageCount : 0);
  setRangeError(r.ok ? '' : r.error);
}

function printerIsVirtualHint(p) {
  if (!p) { ui.virtualHint.hidden = true; ui.virtualHint.textContent = ''; return; }
  if (!p.looksPdf) { ui.virtualHint.hidden = true; ui.virtualHint.textContent = ''; return; }
  ui.virtualHint.hidden = false;
  if (/wps/i.test(p.name)) {
    ui.virtualHint.textContent = '该 WPS 虚拟打印机在此系统上可能无法由通用 GDI 打印调用驱动；如报错，请改用 Microsoft Print to PDF 或实体打印机。';
  } else {
    ui.virtualHint.textContent = '虚拟 PDF 打印机：提交后由 Windows 驱动弹出“将打印输出另存为”窗口；两趟打印会分别弹一次，请分别指定文件名。HP printer fix 不会修改系统默认打印机。';
  }
}

function updatePrinterHint() {
  if (!printersCache) return;
  const p = printersCache.find(x => x.name === ui.printPrinter.value);
  const def = printersCache.find(x => x.isDefault);
  if (!p) { ui.printerHint.textContent = '没有找到已安装的打印机。'; printerIsVirtualHint(null); return; }
  let s;
  if (p.isDefault) s = '系统默认打印机（仅用于本次作业，不会修改系统默认）';
  else s = '仅本次使用，不会修改系统默认' + (def ? '（系统默认：' + def.name + '）' : '');
  if (p.workOffline) s += ' · 当前显示脱机，提交时会报错';
  ui.printerHint.textContent = s;
  printerIsVirtualHint(p);
}

function restorePrintFields(restore) {
  const r = restore || {};
  ui.copies.value = String(r.copies || 1);
  ui.duplex.checked = !!r.duplex;
  if (r.rangeMode === 'custom' && r.rangeText) {
    ui.rangeCustom.checked = true;
    ui.rangeInput.value = r.rangeText;
  } else {
    ui.rangeAll.checked = true;
    ui.rangeInput.value = '';
  }
  updatePrintRangeState(false);
}

async function openPrintDialog(opts) {
  opts = opts || {};
  if (!meta) { toast('请先打开要打印的文档。', '', 2200); return; }
  if (printActive) { toast('已有打印作业正在进行。', '', 2200); return; }
  if (ui.printDialog.open) return;

  const seq = ++printDialogLoadSeq;
  const restore = opts.restore || null;
  ui.printTotals.textContent = '共 ' + meta.pageCount + ' 页 · 可全部打印或指定页码';
  ui.printError.hidden = true; ui.printError.textContent = '';
  setRangeError('');
  restorePrintFields(restore);
  ui.rangeAllCount.textContent = '（共 ' + meta.pageCount + ' 页）';
  ui.printPrinter.textContent = '';
  ui.printPrinter.add(new Option('正在读取打印机列表…', ''));
  ui.printPrinter.disabled = true;
  ui.printConfirm.disabled = true;
  ui.printerHint.textContent = '';
  ui.virtualHint.hidden = true; ui.virtualHint.textContent = '';
  if (opts.errorMessage) setPrintError(opts.errorMessage);
  ui.printDialog.showModal();
  updateInert();

  try {
    const r = await api.invoke('printers:list');
    if (seq !== printDialogLoadSeq || !ui.printDialog.open) return;
    if (!r.ok) throw new Error(r.error);
    printersCache = r.printers || [];
    ui.printPrinter.textContent = '';
    if (!printersCache.length) {
      ui.printPrinter.add(new Option('没有找到已安装的打印机', ''));
      ui.printPrinter.disabled = true;
      ui.printerHint.textContent = 'Windows 中没有可用的打印机。';
      ui.printConfirm.disabled = true;
      return;
    }
    for (const p of printersCache) {
      const label = p.name + (p.isDefault ? '（系统默认）' : '') + (p.looksPdf ? ' · 虚拟 PDF' : '') + (p.workOffline ? '（脱机）' : '');
      ui.printPrinter.add(new Option(label, p.name));
    }
    ui.printPrinter.disabled = false;
    let remembered = '';
    try { remembered = localStorage.getItem('zhixu.lastPrinter') || ''; } catch {}
    const wanted = (restore && restore.printerName) || remembered;
    if (wanted && printersCache.some(p => p.name === wanted)) ui.printPrinter.value = wanted;
    else {
      const d = printersCache.find(p => p.isDefault);
      ui.printPrinter.value = (d || printersCache[0]).name;
    }
    updatePrinterHint();
    ui.printConfirm.disabled = false;
    if (opts.errorMessage) setPrintError(opts.errorMessage);
    if (restore) updatePrintRangeState(false);
    // 不在异步打印机列表返回后抢焦点：用户可能已在“选择页面/份数”输入。
  } catch (e) {
    if (seq !== printDialogLoadSeq || !ui.printDialog.open) return;
    ui.printPrinter.textContent = '';
    ui.printPrinter.add(new Option('无法读取打印机列表', ''));
    ui.printerHint.textContent = '';
    setPrintError('无法读取打印机列表：' + errText(e));
    ui.printConfirm.disabled = true;
  }
}

function submitPrintForm() {
  if (printActive || !meta) return;
  let pages;
  if (ui.rangeAll.checked) {
    pages = Array.from({ length: meta.pageCount }, (_, i) => i + 1);
  } else {
    const p = parsePageRange(ui.rangeInput.value, meta.pageCount);
    if (!p.ok) { setRangeError(p.error); updatePrintRangeState(true); ui.rangeInput.focus(); return; }
    pages = p.pages;
  }
  const copies = Number(ui.copies.value);
  if (!Number.isInteger(copies) || copies < 1 || copies > 999) {
    setPrintError('份数应为 1–999 的整数。'); ui.copies.focus(); return;
  }
  const printerName = ui.printPrinter.value;
  if (!printerName) { setPrintError('请选择打印机。'); ui.printPrinter.focus(); return; }
  setPrintError('');
  const payload = {
    printerName, pages, copies, duplex: ui.duplex.checked,
    rangeMode: ui.rangeAll.checked ? 'all' : 'custom',
    rangeText: ui.rangeAll.checked ? '' : ui.rangeInput.value.trim(),
  };
  try { localStorage.setItem('zhixu.lastPrinter', printerName); } catch {}
  ui.printDialog.close();
  startPrintOperation(payload);
}

let lastPrintPayload = null;

async function startPrintOperation(payload) {
  if (printActive) return;
  lastPrintPayload = payload;
  printActive = true;
  showLoading('正在打印…', '正在准备打印页面…');
  let res;
  try { res = await api.invoke('print:start', payload); }
  catch (e) { res = { ok: false, error: errText(e) }; }
  if (ui.continueDialog.open) ui.continueDialog.close();
  continueCtx = null; continueBusy = false;
  hideLoading();
  printActive = false;
  if (res && res.ok && res.outcome === 'completed') {
    const count = payload.pages.length;
    const mode = payload.duplex ? '双面' : '单面';
    toast(mode + '打印已完成：' + count + ' 页 × ' + payload.copies + ' 份 · ' + payload.printerName, 'ok', 6000);
    console.log('[HP printer fix] print completed', { mode: res.mode, pages: count, copies: res.copies, printer: res.printerName });
    try { ui.viewer.focus({ preventScroll: true }); } catch {}
    return;
  }
  if (res && res.ok && res.outcome === 'cancelled') {
    toast('已取消：第二面没有发送，未继续打印。', '', 6000);
    console.log('[HP printer fix] print cancelled', payload);
    return;
  }
  const message = (res && res.error) ? res.error : '打印失败：未知错误。';
  console.error('[HP printer fix] print failed:', message);
  hideLoading();
  printActive = false;
  toast(message, 'error', 12000);
  await openPrintDialog({ restore: payload, errorMessage: message });
}

function showContinueDialog(ev) {
  continueCtx = ev;
  continueBusy = false;
  ui.continueTitle.textContent = '继续打印';
  ui.continueText.textContent = '第一面已打印。请取出纸张，将已打印面朝下、方向不变地放回纸盒，然后点击“继续”。';
  let cmsg;
  if (ev.batch) {
    ui.continueCopy.textContent = '全部 ' + ev.copies + ' 份';
    cmsg = '已打印全部 ' + ev.copies + ' 份第一面（每份奇数页 ' + ev.oddCount + ' 页）。点击“继续”后将自动打印第二面（每份偶数页 ' + ev.evenCount + ' 页，倒序）';
  } else {
    ui.continueCopy.textContent = '第 ' + ev.copyIndex + '/' + ev.copies + ' 份';
    cmsg = '已打印奇数页 ' + ev.oddCount + ' 页。点击“继续”后将自动打印偶数页 ' + ev.evenCount + ' 页（倒序）';
  }
  if (ev.blankCount > 0) {
    if (ev.batch && ev.blankPerCopy) cmsg += '，并自动补 ' + ev.blankCount + ' 张空白对齐页（每份 ' + ev.blankPerCopy + ' 张），使每张纸正面与背面的页码连续';
    else cmsg += '，并自动补 ' + ev.blankCount + ' 张空白对齐页，使每张纸正面与背面的页码连续';
  }
  ui.continueStatus.textContent = cmsg + '。';
  ui.continueButton.disabled = false;
  ui.continueCancel.disabled = false;
  ui.continueButton.textContent = '继续';
  if (!ui.continueDialog.open) ui.continueDialog.showModal();
  updateInert();
  try { ui.continueButton.focus(); } catch {}
}

async function continueClick() {
  if (!continueCtx || continueBusy) return;
  continueBusy = true;
  ui.continueButton.disabled = true;
  ui.continueCancel.disabled = true;
  ui.continueButton.textContent = '正在打印…';
  ui.continueTitle.textContent = continueCtx.batch ? ('正在打印全部 ' + continueCtx.copies + ' 份第二面…') : '正在打印第二面…';
  ui.continueStatus.textContent = '正在提交第二面，请稍候…';
  try {
    const r = await api.invoke('print:decide', { token: continueCtx.token, action: 'continue' });
    if (!r.ok) {
      continueBusy = false;
      ui.continueButton.disabled = false; ui.continueCancel.disabled = false;
      ui.continueButton.textContent = '继续';
      ui.continueTitle.textContent = '继续打印';
      ui.continueStatus.textContent = '提交没有成功：' + r.error;
      return;
    }
    // Success: the dialog stays open (buttons locked) until job-done arrives.
  } catch (e) {
    continueBusy = false;
    ui.continueButton.disabled = false; ui.continueCancel.disabled = false;
    ui.continueButton.textContent = '继续';
    ui.continueStatus.textContent = '提交没有成功：' + errText(e);
  }
}

async function continueCancelClick() {
  if (!continueCtx || continueBusy) return;
  ui.continueButton.disabled = true;
  ui.continueCancel.disabled = true;
  try {
    const r = await api.invoke('print:decide', { token: continueCtx.token, action: 'cancel' });
    if (!r.ok) {
      ui.continueButton.disabled = false; ui.continueCancel.disabled = false;
      ui.continueStatus.textContent = '取消没有成功：' + r.error;
      return;
    }
    if (ui.continueDialog.open) ui.continueDialog.close();
  } catch (e) {
    ui.continueButton.disabled = false; ui.continueCancel.disabled = false;
    ui.continueStatus.textContent = '取消没有成功：' + errText(e);
  }
}

function onPrintEvent(ev) {
  if (!ev || typeof ev !== 'object') return;
  if (ev.type === 'progress') {
    if (printActive) setLoadingDetail(ev.message || '正在打印…');
    if (continueBusy && ui.continueDialog.open && ev.message) ui.continueStatus.textContent = ev.message;
    if (ev.phase === 'batch-done' && continueBusy) {
      continueBusy = false;
      if (ui.continueDialog.open) ui.continueDialog.close();
      continueCtx = null;
      // 最终完成提示由 startPrintOperation 在 print:start 返回后统一弹出。
    }
    return;
  }
  if (ev.type === 'ask-continue') showContinueDialog(ev);
}

// ---------- Event wiring ----------

function isUiControl(target) {
  if (!(target instanceof Element)) return false;
  if (target === ui.ime) return false;
  return !!target.closest('input, select, textarea, button, a, summary, [contenteditable="true"], [role="button"]');
}

function onWindowKeyDown(e) {
  if (e.isComposing) return;
  if (anyDialogOpen()) return;
  const target = e.target;
  const control = isUiControl(target);
  const mod = e.ctrlKey || e.metaKey;
  const k = (e.key || '').toLowerCase();

  if (mod) {
    if (k === 'o') { e.preventDefault(); openFileDialog(); return; }
    if (k === 's') { e.preventDefault(); if (meta && meta.editable) saveCurrent(e.shiftKey); return; }
    if (k === 'p') { e.preventDefault(); openPrintDialog(); return; }
    if (e.key === 'Tab') { e.preventDefault(); cycleTab(e.shiftKey ? -1 : 1); return; }
    if (k === 'w') { e.preventDefault(); if (appState.activeTabId) closeTabAction(appState.activeTabId); return; }
    if (control) return;
    if (!meta) return;
    if (k === '=' || k === '+') { e.preventDefault(); stepZoom(1); return; }
    if (k === '-') { e.preventDefault(); stepZoom(-1); return; }
    if (k === '0') { e.preventDefault(); setZoom(100); return; }
    if (!meta.editable || document.activeElement !== ui.ime) return;
    if (k === 'z') { e.preventDefault(); if (e.shiftKey) redoAction(); else undoAction(); return; }
    if (k === 'y') { e.preventDefault(); redoAction(); return; }
    if (k === 'c') { e.preventDefault(); copySelection(); return; }
    if (k === 'x') { e.preventDefault(); cutSelection(); return; }
    if (k === 'v') { e.preventDefault(); pasteSelection(); return; }
    if (k === 'a') { e.preventDefault(); selectAllAction(); return; }
    return;
  }
  if (control) return;
  if (!meta) return;
  if (document.activeElement !== ui.ime) return; // navigation keys keep native scrolling until a page was clicked

  if (e.key && e.key.length === 1 && !e.altKey) {
    e.preventDefault();
    sendText(e.key);
    return;
  }
  const map = {
    ArrowDown: 1024, ArrowUp: 1025, ArrowLeft: 1026, ArrowRight: 1027,
    Home: 1028, End: 1029, PageUp: 1030, PageDown: 1031,
    Enter: 1280, Escape: 1281, Tab: 1282, Backspace: 1283, Insert: 1285, Delete: 1286,
  };
  const code = map[e.key];
  if (!code) return;
  let mods = 0;
  if (e.shiftKey) mods |= 0x1000;
  if (e.altKey) mods |= 0x4000;
  e.preventDefault();
  queueDoc(async () => {
    const r = await api.invoke('doc:key', { key: code | mods });
    if (!r.ok) throw new Error(r.error);
    editIntentPending = true;
    applyState(r.state);
    setSelection(r.selection || EMPTY_SEL);
    refreshFormatHint();
  }).catch(() => {});
}

function bindUi() {
  ui.btnOpen.addEventListener('click', () => openFileDialog());
  ui.docTabs.addEventListener('click', (e) => {
    const t = e.target instanceof Element ? e.target : null;
    if (!t) return;
    const closeBtn = t.closest('[data-tab-close]');
    if (closeBtn) { e.preventDefault(); e.stopPropagation(); closeTabAction(closeBtn.dataset.tabClose); return; }
    if (t.closest('.doc-tab-new')) { openFileDialog(); return; }
    const sw = t.closest('[data-tab-switch]');
    if (sw) { switchTabAction(sw.dataset.tabSwitch); }
  });
  ui.welcomeOpen.addEventListener('click', () => openFileDialog());
  ui.btnSave.addEventListener('click', () => saveCurrent(false));
  ui.btnSaveAs.addEventListener('click', () => saveCurrent(true));
  ui.btnUndo.addEventListener('click', undoAction);
  ui.btnRedo.addEventListener('click', redoAction);
  ui.btnPrint.addEventListener('click', () => openPrintDialog());
  ui.btnDefault.addEventListener('click', () => openAssocDialog());
  ui.welcomeDefault.addEventListener('click', () => openAssocDialog());
  ui.warningClose.addEventListener('click', () => { warningDismissed = true; ui.warningBar.hidden = true; });

  ui.btnBold.addEventListener('click', () => applyCommand('Bold'));
  ui.btnItalic.addEventListener('click', () => applyCommand('Italic'));
  ui.btnUnderline.addEventListener('click', () => applyCommand('Underline'));
  ui.fontFamily.addEventListener('change', () => {
    if (!ui.fontFamily.value) return;
    lastFontValue = ui.fontFamily.value;
    applyCommand('CharFontName', ui.fontFamily.value);
  });
  ui.fontSize.addEventListener('change', () => {
    const n = Number(ui.fontSize.value);
    if (!Number.isFinite(n) || n < 1 || n > 1000) { toast('字号必须为 1–1000 之间的数字。', 'error'); return; }
    applyCommand('FontHeight', n);
  });
  ui.btnColorApply.addEventListener('click', () => applyColorAction(ui.fontColor.value));
  ui.fontColor.addEventListener('change', () => applyColorAction(ui.fontColor.value));
  ui.swatches.forEach(sw => sw.addEventListener('click', () => {
    const c = sw.dataset.color || sw.getAttribute('data-color') || '';
    ui.fontColor.value = c;
    applyColorAction(c);
  }));

  ui.btnPrevPage.addEventListener('click', () => { if (meta) goPage(currentPage - 1); });
  ui.btnNextPage.addEventListener('click', () => { if (meta) goPage(currentPage + 1); });
  ui.pageInput.addEventListener('change', () => { if (meta) goPage(Number(ui.pageInput.value)); });
  ui.pageInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); if (meta) goPage(Number(ui.pageInput.value)); ui.pageInput.blur(); try { ui.viewer.focus({preventScroll:true}); } catch {} }
  });
  ui.zoomSelect.addEventListener('change', () => {
    if (ui.zoomSelect.value === 'custom') { updateZoomUi(); return; }
    setZoom(Number(ui.zoomSelect.value));
  });
  ui.btnZoomIn.addEventListener('click', () => stepZoom(1));
  ui.btnZoomOut.addEventListener('click', () => stepZoom(-1));
  ui.btnFitWidth.addEventListener('click', fitWidth);
  const commitZoomInputs = () => {
    const vx = Number(ui.zoomX.value), vy = Number(ui.zoomY.value);
    if (!Number.isFinite(vx) || !Number.isFinite(vy) || vx <= 0 || vy <= 0) {
      toast('横向、竖向缩放百分比必须为大于 0 的数字。', 'error');
      updateZoomUi();
      return;
    }
    setZoomAxes(vx, vy);
  };
  ui.zoomX.addEventListener('change', commitZoomInputs);
  ui.zoomY.addEventListener('change', commitZoomInputs);
  for (const inp of [ui.zoomX, ui.zoomY]) inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); inp.blur(); }
  });

  ui.viewer.addEventListener('scroll', () => {
    if (scrollRaf) return;
    scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; updateCurrentPage(); refreshVisiblePages(); });
  }, { passive: true });
  window.addEventListener('resize', () => scheduleRefresh(120));
  window.addEventListener('keydown', onWindowKeyDown, true);

  ui.ime.addEventListener('compositionstart', () => { composing = true; });
  ui.ime.addEventListener('compositionend', (e) => {
    composing = false;
    const text = e.data || '';
    try { ui.ime.value = ''; } catch {}
    if (text) sendText(text);
  });
  ui.ime.addEventListener('input', () => {
    // Normal keydown insertion is prevented before it reaches the textarea. Anything left here is composed text or an unexpected insertion.
    if (composing) return;
    const text = ui.ime.value;
    if (text) { try { ui.ime.value = ''; } catch {} sendText(text); }
  });

  ui.pages.addEventListener('pointerdown', onPointerDown);
  ui.pages.addEventListener('pointermove', onPointerMove);
  ui.pages.addEventListener('pointerup', onPointerUp);
  ui.pages.addEventListener('pointercancel', onPointerCancel);
  ui.pages.addEventListener('dragstart', (e) => e.preventDefault());

  // Dialogs.
  ui.printCloseX.addEventListener('click', () => ui.printDialog.close());
  ui.printCancel.addEventListener('click', () => ui.printDialog.close());
  ui.printForm.addEventListener('submit', (e) => { e.preventDefault(); submitPrintForm(); });
  ui.printPrinter.addEventListener('change', updatePrinterHint);
  ui.rangeAll.addEventListener('change', () => { if (ui.rangeAll.checked) updatePrintRangeState(false); });
  ui.rangeCustom.addEventListener('change', () => { if (ui.rangeCustom.checked) { ui.rangeInput.disabled = false; ui.rangeInput.focus(); updatePrintRangeState(false); } });
  ui.rangeInput.addEventListener('input', () => { if (ui.rangeCustom.checked) updatePrintRangeState(true); });
  ui.copiesMinus.addEventListener('click', () => { let n = Math.floor(Number(ui.copies.value) || 1); ui.copies.value = String(Math.max(1, n - 1)); });
  ui.copiesPlus.addEventListener('click', () => { let n = Math.floor(Number(ui.copies.value) || 1); ui.copies.value = String(Math.min(999, n + 1)); });
  ui.copies.addEventListener('change', () => { let n = Number(ui.copies.value); if (!Number.isInteger(n)) n = Math.round(n); if (!Number.isFinite(n)) n = 1; ui.copies.value = String(clamp(n, 1, 999)); });

  ui.continueButton.addEventListener('click', continueClick);
  ui.continueCancel.addEventListener('click', continueCancelClick);
  ui.continueDialog.addEventListener('cancel', (e) => e.preventDefault());

  ui.confirmDialog.addEventListener('cancel', (e) => { e.preventDefault(); resolveConfirm('cancel'); });
  ui.confirmCancel.addEventListener('click', () => resolveConfirm('cancel'));
  ui.assocClose.addEventListener('click', () => ui.assocDialog.close());
  ui.assocCloseX.addEventListener('click', () => ui.assocDialog.close());
  ui.assocRefresh.addEventListener('click', async () => { ui.assocMessage.textContent = '正在读取关联状态…'; await refreshAssociation(); ui.assocMessage.textContent = ''; });
  ui.assocRegister.addEventListener('click', async () => {
    ui.assocRegister.disabled = true;
    ui.assocMessage.textContent = '正在登记本地文件关联并打开 Windows 设置…';
    try {
      const r = await api.invoke('association:register');
      if (!r.ok) throw new Error(r.error);
      await refreshAssociation();
      ui.assocMessage.textContent = '已登记 .docx 和 .pdf 的 ProgID 与打开命令。' + (r.opened ? '已尝试打开 Windows“默认应用”设置；请在那里确认“HP printer fix”后回这里点“刷新状态”。' : '请打开 Windows 设置 → 应用 → 默认应用，确认 .docx 和 .pdf 选择“HP printer fix”，然后回来点“刷新状态”。');
    } catch (e) {
      ui.assocMessage.textContent = '登记失败：' + errText(e);
    } finally {
      ui.assocRegister.disabled = false;
    }
  });

  for (const d of document.querySelectorAll('dialog')) {
    d.addEventListener('close', () => {
      if (d === ui.printDialog) printDialogLoadSeq += 1;
      updateInert();
      if (!anyDialogOpen() && meta && meta.editable) setTimeout(focusIme, 30);
    });
  }
  document.addEventListener('contextmenu', (e) => {
    if (e.target instanceof Element && e.target.closest('input, textarea')) return;
    e.preventDefault();
  });

  document.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); });
  document.addEventListener('drop', (e) => {
    e.preventDefault(); e.stopPropagation();
    const files = e.dataTransfer && e.dataTransfer.files ? Array.from(e.dataTransfer.files) : [];
    if (!files.length) return;
    const paths = [];
    for (const f of files) {
      try { const p = api.pathForFile(f); if (p) paths.push(p); } catch (err) { showOpError(err); }
    }
    if (paths.length) requestOpenPaths(paths);
  });

  api.on('print:event', onPrintEvent);
  api.on('app:request-close', () => { handleRequestClose(); });
  api.on('app:close-blocked', onCloseBlocked);
  api.on('app:open-external', (p) => { requestOpenPath(p); });
  // 延迟打开的 DOCX 编辑器就绪后 missingFonts 才可得知：重新拉一次 state 以显示字体提示条。
  // 该 state 的 version 与上次相同，applyState 不会重载页面。
  api.on('doc:meta-updated', async () => {
    try {
      const r = await api.invoke('doc:state');
      if (r && r.ok && r.state) applyState(r.state);
    } catch (e) { console.warn('刷新文档元数据失败：', e); }
  });
  // 后台预取又落盘了一页：立即唤醒正在等这一页的 ensurePage（当前标签、当前 version 才有效）。
  api.on('doc:page-ready', (msg) => {
    if (!msg || !appState || msg.tabId !== appState.activeTabId) return;
    for (const w of Array.from(pageReadyWaiters)) {
      if (w.epoch === appState.version && w.pageNumber === Number(msg.page)) w.finish();
    }
  });
}

// ---------- Pointer-driven document editing ----------

function pageInfoFromEvent(e) {
  const pageDiv = e.target instanceof Element ? e.target.closest('.page') : null;
  if (!pageDiv) return null;
  const idx = pageEls.findIndex(po => po.el === pageDiv);
  if (idx < 0) return null;
  const po = pageEls[idx];
  const r = pageDiv.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  const fx = clamp((e.clientX - r.left) / r.width, 0, 1);
  const fy = clamp((e.clientY - r.top) / r.height, 0, 1);
  const pg = meta.pages[idx];
  return { idx, po, fx, fy, x: Math.round(pg.x + fx * pg.width), y: Math.round(pg.y + fy * pg.height) };
}

function onPointerDown(e) {
  if (e.button !== 0) return;
  if (!meta || !meta.editable || printActive || anyDialogOpen()) return;
  const info = pageInfoFromEvent(e);
  if (!info) return;
  e.preventDefault();
  if (drag) onPointerCancel(e);
  const count = clamp(Number(e.detail) || 1, 1, 3);
  pendingColor = null;
  selectionAnchor = null;
  drawSelectionVisual(null);
  selection = EMPTY_SEL;
  ui.selectionStatus.textContent = '未选择文字';
  refreshFormatHint();
  drag = {
    pointerId: e.pointerId, pageIndex: info.idx, startFx: info.fx, startFy: info.fy,
    lastFx: info.fx, lastFy: info.fy,
    startX: info.x, startY: info.y, startClientX: e.clientX, startClientY: e.clientY,
    count, moved: false, lastSentX: info.x, lastSentY: info.y, lastMoveAt: 0, moveDirty: false,
  };
  try { info.po.el.setPointerCapture(e.pointerId); } catch {}
  try { ui.ime.focus({ preventScroll: true }); } catch {}
  const d = drag;
  queueDoc(async () => {
    const r = await api.invoke('doc:mouse', { type: 0, x: d.startX, y: d.startY, count: d.count, buttons: 1, modifiers: 0 });
    if (!r.ok) throw new Error(r.error);
    if (r.reopened) {
      applyState(r.state);
      setSelection(r.selection || EMPTY_SEL);
    }
  }).catch(() => {});
}

function onPointerMove(e) {
  if (!drag || drag.pointerId !== e.pointerId) return;
  const info = pageInfoFromEvent(e);
  if (!info || info.idx !== drag.pageIndex) return;
  drag.lastFx = info.fx; drag.lastFy = info.fy;
  if (Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) >= 3) drag.moved = true;
  if (!drag.moved) return;
  const now = e.timeStamp || Date.now();
  if (now - drag.lastMoveAt > 30 && (info.x !== drag.lastSentX || info.y !== drag.lastSentY)) {
    drag.lastMoveAt = now; drag.lastSentX = info.x; drag.lastSentY = info.y; drag.moveDirty = false;
    const x = info.x, y = info.y, count = drag.count;
    queueDoc(async () => {
      const r = await api.invoke('doc:mouse', { type: 2, x, y, count, buttons: 1, modifiers: 0 });
      if (!r.ok) throw new Error(r.error);
    }).catch(() => {});
  } else {
    drag.moveDirty = true;
  }
}

function onPointerUp(e) {
  if (!drag || drag.pointerId !== e.pointerId) return;
  const info = pageInfoFromEvent(e);
  if (!info || info.idx !== drag.pageIndex) { onPointerCancel(e); return; }
  drag.lastFx = info.fx; drag.lastFy = info.fy;
  if (Math.hypot(e.clientX - drag.startClientX, e.clientY - drag.startClientY) >= 3) drag.moved = true;
  const d = drag; drag = null;
  e.preventDefault();
  try { d.pageEl?.releasePointerCapture?.(e.pointerId); } catch {}
  try { info.po.el.releasePointerCapture(e.pointerId); } catch {}
  const count = d.count;
  queueDoc(async () => {
    if (d.moved && (d.moveDirty || info.x !== d.lastSentX || info.y !== d.lastSentY)) {
      const mv = await api.invoke('doc:mouse', { type: 2, x: info.x, y: info.y, count, buttons: 1, modifiers: 0 });
      if (!mv.ok) throw new Error(mv.error);
    }
    const r = await api.invoke('doc:mouse', { type: 1, x: info.x, y: info.y, count, buttons: 0, modifiers: 0 });
    if (!r.ok) throw new Error(r.error);
    if (r.reopened) applyState(r.state);
    const sel = r.selection || EMPTY_SEL;
    if (sel.text) {
      selectionAnchor = makeDragAnchor(d, info.fx, info.fy, { x: info.x, y: info.y }, sel.text.length);
      setSelection(sel);
    } else {
      setSelection(EMPTY_SEL);
      addClickRing(d.pageIndex, d.startFx, d.startFy);
    }
    refreshFormatHint();
  }).catch(() => {});
}

function onPointerCancel(e) {
  if (!drag) return;
  const d = drag; drag = null;
  try { pageEls[d.pageIndex]?.el.releasePointerCapture?.(d.pointerId); } catch {}
}

// ---------- Initialization ----------

async function loadFonts() {
  try {
    const r = await api.invoke('fonts:list');
    if (!r.ok) throw new Error(r.error);
    fonts = r.fonts || [];
    const prev = ui.fontFamily.value || lastFontValue;
    ui.fontFamily.textContent = '';
    if (!ui.fontFamily.querySelector('option[value=""]')) {
      const ph = new Option('选择字体…', '');
      ph.disabled = true;
      ui.fontFamily.add(ph);
    }
    for (const f of fonts) ui.fontFamily.add(new Option(f, f));
    if (prev) ensureFontOption(prev);
    else ui.fontFamily.value = '';
  } catch (e) { console.error('[HP printer fix] fonts:list failed', e); }
}

async function init() {
  let savedZoom = 100, savedZoomY = null;
  try {
    const z = Number(localStorage.getItem('zhixu.zoom'));
    if (Number.isFinite(z) && z > 0) savedZoom = Math.round(z * 100) / 100;
    const y = Number(localStorage.getItem('zhixu.zoomY'));
    if (Number.isFinite(y) && y > 0) savedZoomY = Math.round(y * 100) / 100;
  } catch {}
  zoom = savedZoom;
  zoomY = savedZoomY === null ? savedZoom : savedZoomY;
  updateZoomUi();

  bindUi();
  applyState(appState);
  api.ready();

  try {
    const sf = await api.invoke('app:startup-file');
    if (sf && sf.ok && sf.path) await requestOpenPaths([sf.path]);
  } catch (e) { showOpError(e); }
  loadFonts();
}

init().catch((e) => { console.error(e); toast('初始化失败：' + errText(e), 'error', 10000); });
