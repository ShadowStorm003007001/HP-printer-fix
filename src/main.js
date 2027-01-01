'use strict';

// HP printer fix · 主进程：文档会话、快照式撤销/保存、系统字体与默认程序、打印状态机。
const { app, BrowserWindow, ipcMain, dialog, shell, clipboard, Menu } = require('electron');
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { PNG } = require('pngjs');

const { DocSession, buildColoredSelectionHtml, buildColoredTextHtml, makeTempName, getKit } = require('./lib/doc-service');
const { getFitzAccelerator, shutdownFitzAccelerator } = require('./lib/fitz-accel');
const ps = require('./lib/print-service');
const registry = require('./lib/registry');
const { buildDuplexBackPlan } = require('./lib/duplex-plan');

// 本机实测：Electron 主进程在系统默认 TEMP 下调用 mkdtemp 会得到 EPERM。
// 在加载 LibreOffice 引擎前，先切到应用自己的可写临时目录（失败则回退到项目目录）。
let runtimeTempDir = null;
try {
  const candidates = [
    path.join(os.homedir(), 'AppData', 'Local', 'Zhixu', 'runtime-temp'),
    path.join(__dirname, '..', '.runtime-temp'),
  ];
  for (const candidate of candidates) {
    try {
      fs.mkdirSync(candidate, { recursive: true });
      const probe = path.join(candidate, '.write-probe-' + process.pid);
      fs.writeFileSync(probe, 'ok'); fs.unlinkSync(probe);
      runtimeTempDir = candidate; break;
    } catch {}
  }
  if (runtimeTempDir) { process.env.TEMP = runtimeTempDir; process.env.TMP = runtimeTempDir; }
} catch (err) { console.error('[HP printer fix] runtime temp setup failed:', err); }

// Electron 39 on this host terminates natively when resolving the default userData path.
// Set an explicit, non-default userData directory before Chromium initialises.
try {
  const userDataDir = process.env.ZHIXU_USER_DATA || path.join(os.tmpdir(), 'Zhixu', 'userdata');
  app.setPath('userData', userDataDir);
} catch (err) {
  console.error('[HP printer fix] setPath userData failed:', err);
}

// 单实例：第二次双击/命令行带入新文档时，由已经运行的窗口把它作为新标签页接住。
// 锁和 second-instance 事件都依赖上面已经设定的 userData 目录。
const gotSingleInstanceLock = app.requestSingleInstanceLock();

let win = null;
let session = null;          // 当前打开的 DocSession
let docs = [];               // 多个打开文档：{ id, session, snap, needsReset }
let activeTabId = null;
let tabSeq = 0;
let docVersion = 0;          // 渲染缓存失效用：任何会改变画面或文档的状态变化都 +1
let needsReset = false;      // HTML 粘贴后 Writer 的鼠标选区状态失效，下次 pointerdown 前用当前快照重开

function makeSnapState() {
  return { undo: [], redo: [], current: null, saved: null, lastGroup: null, lastUndoAt: 0 };
}
let snap = makeSnapState();
const MAX_UNDO = 40;
const TYPE_COALESCE_MS = 700;

// 交互操作（编辑、撤销/重做、切换标签…）优先于后台页面位图渲染。
// doc:render-page 用低优先级（0）入队：用户一旦发起撤销/重做等操作，它会先于尚未开始的
// 旧页面渲染执行；旧 epoch 的渲染请求之后因 docVersion 不符被立即判为 stale，不再空耗数秒。
const jobQueue = [];
let jobRunning = false;
function enqueue(fn, priority = 1) {
  return new Promise((resolve, reject) => {
    jobQueue.push({ fn, resolve, reject, priority });
    pumpJobs();
  });
}
function pumpJobs() {
  if (jobRunning || !jobQueue.length) return;
  let best = 0;
  for (let i = 1; i < jobQueue.length; i++) {
    if (jobQueue[i].priority > jobQueue[best].priority) best = i; // 同优先级保持 FIFO
  }
  const job = jobQueue.splice(best, 1)[0];
  jobRunning = true;
  Promise.resolve().then(job.fn).then(job.resolve, job.reject).finally(() => { jobRunning = false; pumpJobs(); });
}
function wrap(fn, useQueue = true, priority = 1) {
  return async (event, ...args) => {
    try {
      const r = useQueue ? await enqueue(() => fn(event, ...args), priority) : await fn(event, ...args);
      if (r && typeof r === 'object' && !Array.isArray(r)) return Object.assign({ ok: true }, r);
      return { ok: true, value: r === undefined ? null : r };
    } catch (e) {
      console.error('[HP printer fix] IPC 失败：', e && e.stack ? e.stack : e);
      return { ok: false, error: (e && e.message) ? e.message : String(e) };
    }
  };
}

let printInProgress = false;
let pendingDecision = null;
let allowClose = false;
let pendingStartupPath = null;
let rendererReady = false;
let pendingExternalPath = null;

function findFileArg(argv, baseDir) {
  for (const a of (argv || []).slice(1)) {
    if (!a || a.startsWith('-')) continue;
    try {
      const candidate = path.isAbsolute(a) ? a : path.resolve(baseDir || process.cwd(), a);
      const st = fs.statSync(candidate);
      if (!st.isFile()) continue;
      const ext = path.extname(candidate).toLowerCase();
      if (ext === '.docx' || ext === '.pdf') return candidate;
    } catch {}
  }
  return null;
}

function sameBytes(a, b) {
  if (!a || !b) return a === b;
  return a.length === b.length && Buffer.compare(a, b) === 0;
}
function isDirty() {
  const tab = currentTabRecord();
  return !!(tab && tab.session && tab.snap.current && tab.snap.saved && !sameBytes(tab.snap.current, tab.snap.saved));
}
function tabDirty(tab) {
  return !!(tab && tab.session && tab.snap.current && tab.snap.saved && !sameBytes(tab.snap.current, tab.snap.saved));
}
function currentTabRecord() {
  return docs.find(t => t.id === activeTabId) || null;
}
function activateTabRecord(tab) {
  const prev = currentTabRecord();
  if (prev && prev !== tab) prev.needsReset = needsReset;
  activeTabId = tab.id;
  session = tab.session;
  snap = tab.snap;
  needsReset = !!tab.needsReset;
  docVersion++;
}
function stateObject() {
  const tabs = docs.map(t => ({ id: t.id, name: t.session.name, path: t.session.path, kind: t.session.kind, dirty: tabDirty(t) }));
  return {
    meta: session ? session.meta() : null,
    dirty: isDirty(),
    canUndo: snap.undo.length > 0,
    canRedo: snap.redo.length > 0,
    version: docVersion,
    printing: printInProgress,
    tabs,
    activeTabId,
    anyDirty: tabs.some(t => t.dirty),
  };
}
function stateReply(extra) { return Object.assign({ state: stateObject() }, extra || {}); }

function resetDocumentState() {
  snap.undo = []; snap.redo = []; snap.current = null; snap.saved = null;
  snap.lastGroup = null; snap.lastUndoAt = 0;
  needsReset = false;
  docVersion++;
}

function assertEditable() {
  if (!session) throw new Error('请先打开一个 DOCX 文档。');
  if (session.kind !== 'docx' || !session.editor) throw new Error('只有 DOCX 文档可以编辑。');
}
function validColor(color) {
  const c = String(color || '').trim();
  if (!/^#[0-9a-fA-F]{6}$/.test(c)) throw new Error('颜色值格式无效。');
  return c.toLowerCase();
}

async function getSelectionData() {
  if (!session || !session.editor) return { text: '', html: '' };
  try { return await session.getSelection(); } catch (e) { return { text: '', html: '' }; }
}

async function ensureBaseline() {
  assertEditable();
  if (!snap.current) {
    const e = await session.editor.exportSnapshot();
    const b = Buffer.from(e.bytes);
    snap.current = b;
    snap.saved = b;
  }
}

function recordUndo(beforeBytes, group) {
  const now = Date.now();
  if (group === 'type' && snap.lastGroup === 'type' && now - snap.lastUndoAt < TYPE_COALESCE_MS) {
    snap.lastUndoAt = now;
  } else {
    snap.undo.push(beforeBytes);
    if (snap.undo.length > MAX_UNDO) snap.undo.shift();
    snap.lastGroup = group;
    snap.lastUndoAt = now;
  }
  snap.redo.length = 0;
}

// 在已经完成一次成功的修改后调用：导出快照、比较变化、记录撤销点。
async function finishEdit(beforeBytes, group) {
  const e = await session.editor.exportSnapshot();
  const after = Buffer.from(e.bytes);
  if (sameBytes(beforeBytes, after)) return false;
  recordUndo(beforeBytes, group);
  snap.current = after;
  await session.refreshMeta();
  docVersion++;
  return true;
}

async function reopenFromSnapshot(bytes) {
  await session.reopenDocxBytes(bytes);
  needsReset = false;
  snap.lastGroup = null;
  snap.lastUndoAt = 0;
  docVersion++;
}

async function openPath(filePath) {
  if (printInProgress) throw new Error('正在打印，完成或取消当前打印后再打开别的文档。');
  const p = path.resolve(String(filePath || ''));
  const ext = path.extname(p).toLowerCase();
  if (ext !== '.docx' && ext !== '.pdf') throw new Error('只支持打开 .docx 和 .pdf 文件。');
  // 切换活动 tab 会替换全局 session/snap。必须在作业队列中执行，避免排队中的编辑/保存
  // 在 await 之后把结果写到另一份文档的 snap 上（跨标签状态腐败）。
  const existing = docs.find(t => t.session.path.toLowerCase() === p.toLowerCase());
  if (existing) {
    return await enqueue(() => {
      if (printInProgress) throw new Error('正在打印，完成或取消当前打印后再打开别的文档。');
      const again = docs.find(t => t.session.path.toLowerCase() === p.toLowerCase());
      if (!again) throw new Error('该文档标签页已关闭，请重新打开。');
      if (again.id !== activeTabId) activateTabRecord(again);
      return stateReply({ reused: true });
    });
  }
  const candidate = new DocSession(p, ext === '.docx' ? 'docx' : 'pdf');
  // 延迟打开编辑器就绪后 missingFonts 才确定：若它仍是当前文档，推一条通知让渲染器刷新 state。
  candidate.onMetaUpdated = () => {
    if (session === candidate && win && !win.isDestroyed()) win.webContents.send('doc:meta-updated');
  };
  // 逐页就绪：渲染器正在等待该页时立即醒来取图，不再靠固定间隔轮询。
  candidate.onPageReady = (pageNumber) => {
    if (win && !win.isDestroyed()) win.webContents.send('doc:page-ready', { tabId: candidate.id || null, page: pageNumber });
  };
  // 后台初始化保持队列外（不阻塞当前文档），真正的切换/入列必须进入队列内串行提交。
  try { await candidate.init(); }
  catch (e) { try { await candidate.close(); } catch {} throw e; }
  let committed = false;
  try {
    return await enqueue(async () => {
      if (printInProgress) throw new Error('正在打印，完成或取消当前打印后再打开别的文档。');
      const again = docs.find(t => t.session.path.toLowerCase() === p.toLowerCase());
      if (again) {
        try { await candidate.close(); } catch {}
        if (again.id !== activeTabId) activateTabRecord(again);
        return stateReply({ reused: true });
      }
      // 多文档：新文件成为新标签页，已打开文档（包括未保存的）保持不动。
      const tab = { id: 'tab-' + (++tabSeq), session: candidate, snap: makeSnapState(), needsReset: false };
      candidate.id = tab.id;
      docs.push(tab);
      activateTabRecord(tab);
      committed = true;
      return stateReply({ reused: false });
    });
  } catch (e) {
    if (!committed) { try { await candidate.close(); } catch {} }
    throw e;
  }
}

async function switchDocTab(tabId) {
  if (printInProgress) throw new Error('正在打印，完成或取消当前打印后再切换标签页。');
  const tab = docs.find(t => t.id === tabId);
  if (!tab) throw new Error('找不到要切换的标签页。');
  if (tab.id === activeTabId) return stateReply({ selection: await getSelectionData() });
  activateTabRecord(tab);
  // 延迟编辑器还在后台打开时 getSelection 会等 openDocument 完成（可达数秒），
  // 不能让它拖住标签切换；切换后渲染器本来就会清空选区。
  if (tab.session.isEditorOpening && tab.session.isEditorOpening()) {
    return stateReply({ selection: { text: '', html: '' } });
  }
  return stateReply({ selection: await getSelectionData() });
}

async function closeDocTab(tabId, force) {
  if (printInProgress) throw new Error('正在打印，暂不能关闭标签页。');
  const idx = docs.findIndex(t => t.id === tabId);
  if (idx < 0) throw new Error('找不到要关闭的标签页。');
  const tab = docs[idx];
  if (tabDirty(tab) && !force) throw new Error('该标签页有未保存的修改，请先保存。');
  const wasActive = tab.id === activeTabId;
  const next = docs[idx + 1] || docs[idx - 1] || null;
  try { await tab.session.close(); } catch {}
  docs.splice(idx, 1);
  if (!wasActive) { docVersion++; return stateReply(); }
  if (!docs.length) { session = null; activeTabId = null; resetDocumentState(); return stateReply(); }
  activeTabId = next.id; session = next.session; snap = next.snap; needsReset = !!next.needsReset; docVersion++;
  return stateReply({ selection: await getSelectionData() });
}

async function undo() {
  assertEditable();
  if (!snap.undo.length) return stateReply();
  // 先成功重开快照，再改撤销栈：若重开失败，栈仍保持原样（并尝试恢复当前文档），
  // 不会出现“栈已弹出但 editor 为 null”的不可恢复状态。
  const prev = snap.undo[snap.undo.length - 1];
  const before = snap.current;
  try { await reopenFromSnapshot(prev); }
  catch (e) { try { await session.reopenDocxBytes(before); } catch {} throw e; }
  snap.undo.pop();
  snap.redo.push(before);
  snap.current = prev;
  return stateReply({ selection: await getSelectionData() });
}
async function redo() {
  assertEditable();
  if (!snap.redo.length) return stateReply();
  const next = snap.redo[snap.redo.length - 1];
  const before = snap.current;
  try { await reopenFromSnapshot(next); }
  catch (e) { try { await session.reopenDocxBytes(before); } catch {} throw e; }
  snap.redo.pop();
  snap.undo.push(before);
  snap.current = next;
  return stateReply({ selection: await getSelectionData() });
}

async function validateZipDocx(bytes) {
  try {
    const fflate = require('fflate');
    const zip = fflate.unzipSync(bytes, { filter: f => f.name === 'word/document.xml' || f.name === '[Content_Types].xml' });
    if (!zip['word/document.xml'] || !zip['[Content_Types].xml']) throw new Error('缺少 word/document.xml 或 [Content_Types].xml');
  } catch (e) {
    if (e && e.code === 'MODULE_NOT_FOUND') {
      if (bytes.length < 100 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error('生成的 DOCX 不是有效的 ZIP 文件。');
      return;
    }
    throw new Error('生成的 DOCX 结构校验失败：' + (e.message || e));
  }
}

async function atomicWriteWithBackup(target, bytes) {
  const dir = path.dirname(target);
  const tmp = path.join(dir, '.' + path.basename(target) + '.zhixu-tmp-' + process.pid + '-' + crypto.randomBytes(3).toString('hex'));
  let fh = null;
  try {
    fh = await fsp.open(tmp, 'wx');
    await fh.writeFile(bytes);
    await fh.sync();
    await fh.close(); fh = null;
    let backup = null;
    try {
      await fsp.access(target);
      await fsp.copyFile(target, target + '.bak');
      backup = target + '.bak';
    } catch (e) { if (e && e.code !== 'ENOENT') throw e; }
    await fsp.rename(tmp, target);
    return { backup };
  } catch (e) {
    try { if (fh) await fh.close(); } catch {}
    try { await fsp.rm(tmp, { force: true }); } catch {}
    throw e;
  }
}

async function saveDoc(targetPath) {
  assertEditable();
  let target;
  if (targetPath) {
    target = path.resolve(String(targetPath));
    if (!path.extname(target)) target += '.docx';
    if (path.extname(target).toLowerCase() !== '.docx') throw new Error('DOCX 只能另存为 .docx 文件。');
  } else {
    target = session.path;
  }
  const sameTargetTab = docs.find(t => t.session !== session && t.session.path.toLowerCase() === target.toLowerCase());
  if (sameTargetTab) throw new Error('目标文件已经在另一个标签页中打开：“' + sameTargetTab.session.name + '”。请先关闭该标签页，或另存为其他文件名。');
  if (!isDirty()) {
    if (target === session.path) return stateReply({ saved: false, unchanged: true });
    const orig = await fsp.readFile(session.path);
    await atomicWriteWithBackup(target, orig);
    snap.current = Buffer.from(orig);
    snap.saved = snap.current;
    session.path = target; session.name = path.basename(target);
    docVersion++;
    return stateReply({ saved: true, savedPath: target, unchanged: true });
  }
  const bytes = snap.current;
  await validateZipDocx(bytes);
  const r = await atomicWriteWithBackup(target, bytes);
  snap.saved = snap.current;
  if (target !== session.path) { session.path = target; session.name = path.basename(target); }
  docVersion++;
  return stateReply({ saved: true, savedPath: target, backupPath: r.backup });
}

async function docCommand(payload) {
  assertEditable();
  const name = String(payload && payload.name || '');
  const value = payload ? payload.value : undefined;
  if (name === 'SelectAll') {
    if (needsReset) {
      await session.reopenDocxBytes(snap.current);
      needsReset = false; docVersion++;
    }
    await session.editor.dispatch('SelectAll');
    return stateReply({ selection: await getSelectionData() });
  }
  if (!['Bold', 'Italic', 'Underline', 'CharFontName', 'FontHeight'].includes(name)) throw new Error('不支持的命令：' + name);
  await ensureBaseline();
  const before = snap.current;
  if (name === 'CharFontName') {
    const font = String(value || '').trim();
    if (!font) throw new Error('字体名不能为空。');
    await session.editor.dispatch('CharFontName', { 'CharFontName.FamilyName': { type: 'string', value: font } });
  } else if (name === 'FontHeight') {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 1 || n > 1000) throw new Error('字号必须为 1–1000 之间的数字。');
    await session.editor.dispatch('FontHeight', { 'FontHeight.Height': { type: 'float', value: n } });
  } else {
    await session.editor.dispatch(name);
  }
  await finishEdit(before, 'format');
  return stateReply({ selection: await getSelectionData() });
}

async function typeText(payload) {
  assertEditable();
  const text = String(payload && payload.text || '');
  if (!text) return stateReply({ selection: await getSelectionData() });
  const color = payload && payload.color ? validColor(payload.color) : null;
  await ensureBaseline();
  const before = snap.current;
  if (color) {
    await session.editor.input({ op: 'paste', mime: 'text/html', text: buildColoredTextHtml(text, color) });
    needsReset = true;
  } else {
    for (const ch of Array.from(text)) {
      if (ch === '\r') continue;
      if (ch === '\n') {
        await session.editor.input({ op: 'key', type: 0, character: 0, key: 1280 });
        await session.editor.input({ op: 'key', type: 1, character: 0, key: 1280 });
        continue;
      }
      const cp = ch.codePointAt(0);
      await session.editor.input({ op: 'key', type: 0, character: cp, key: 0 });
      await session.editor.input({ op: 'key', type: 1, character: cp, key: 0 });
    }
  }
  await finishEdit(before, 'type');
  return stateReply({ selection: await getSelectionData() });
}

async function applyColor(payload) {
  assertEditable();
  const color = validColor(payload && payload.color);
  const sel = await getSelectionData();
  if (!sel.text) throw new Error('当前没有选中文字。');
  const html = buildColoredSelectionHtml(sel.html, color);
  if (!html) throw new Error('无法读取当前选区，未修改颜色。');
  await ensureBaseline();
  const before = snap.current;
  await session.editor.input({ op: 'paste', mime: 'text/html', text: html });
  const e = await session.editor.exportSnapshot();
  const after = Buffer.from(e.bytes);
  if (sameBytes(before, after)) throw new Error('颜色没有生效，文档未被修改。');
  recordUndo(before, 'color');
  snap.current = after;
  await session.reopenDocxBytes(after);
  needsReset = false;
  snap.lastGroup = null; snap.lastUndoAt = 0;
  docVersion++;
  return stateReply({ selectionLost: true, selection: await getSelectionData() });
}

async function handleMouse(payload) {
  assertEditable();
  const type = Number(payload && payload.type);
  if (![0, 1, 2].includes(type)) throw new Error('无效的鼠标事件。');
  let reopened = false;
  if (type === 0 && needsReset) {
    await session.reopenDocxBytes(snap.current);
    needsReset = false; docVersion++; reopened = true;
  }
  const x = Math.max(0, Math.round(Number(payload.x) || 0));
  const y = Math.max(0, Math.round(Number(payload.y) || 0));
  const count = Math.min(3, Math.max(1, Number(payload.count) || 1));
  const buttons = Number.isFinite(Number(payload.buttons)) ? Number(payload.buttons) : (type === 0 ? 1 : 0);
  await session.editor.input({ op: 'mouse', type, x, y, count, buttons, modifiers: Number(payload.modifiers) || 0 });
  let selection = null;
  if (type === 1) selection = await getSelectionData();
  const out = { selection, reopened };
  if (reopened) { out.state = stateObject(); out.selection = await getSelectionData(); }
  return out;
}

async function handleKey(payload) {
  assertEditable();
  const key = Number(payload && payload.key) | 0;
  if (!key) throw new Error('无效的按键。');
  // 渲染器把 Shift/Ctrl/Alt 修饰位（0x1000/0x2000/0x4000）或在高位；必须按低 12 位
  // 的 VCL 键码判断是否编辑键，否则 Shift+Enter 等会绕过 undo/dirty 记录。
  const keyCode = key & 0x0fff;
  const modifies = keyCode === 1280 || keyCode === 1282 || keyCode === 1283 || keyCode === 1286;
  let before = null;
  if (modifies) { await ensureBaseline(); before = snap.current; }
  await session.editor.input({ op: 'key', type: 0, character: 0, key });
  await session.editor.input({ op: 'key', type: 1, character: 0, key });
  let changed = false;
  if (modifies) changed = await finishEdit(before, 'key');
  return stateReply({ selection: await getSelectionData(), changed });
}

async function handlePaste() {
  assertEditable();
  const text = clipboard.readText();
  if (!text) return stateReply({ selection: await getSelectionData(), pasted: false });
  await ensureBaseline();
  const before = snap.current;
  await session.editor.input({ op: 'paste', mime: 'text/plain;charset=utf-8', text });
  await finishEdit(before, 'paste');
  return stateReply({ selection: await getSelectionData(), pasted: true });
}

async function cutSelection() {
  assertEditable();
  const sel = await getSelectionData();
  if (!sel.text) return stateReply({ selection: sel, cut: false });
  clipboard.writeText(sel.text);
  await ensureBaseline();
  const before = snap.current;
  await session.editor.dispatch('Cut');
  await finishEdit(before, 'cut');
  return stateReply({ selection: await getSelectionData(), cut: true });
}

async function selectAll() {
  assertEditable();
  if (needsReset) { await session.reopenDocxBytes(snap.current); needsReset = false; docVersion++; }
  await session.editor.dispatch('SelectAll');
  return stateReply({ selection: await getSelectionData() });
}

async function listFonts() {
  const script = "Add-Type -AssemblyName System.Drawing; $fc = New-Object System.Drawing.Text.InstalledFontCollection; @($fc.Families | ForEach-Object { $_.Name }) | ConvertTo-Json -Compress";
  const text = await ps.runPowerShell(script, null, 30000);
  let arr;
  try { arr = JSON.parse(text); } catch { arr = text.split(/\r?\n/); }
  if (!Array.isArray(arr)) arr = arr ? [arr] : [];
  arr = arr.map(x => String(x).trim()).filter(x => x && !x.startsWith('@'));
  arr = Array.from(new Set(arr));
  arr.sort((a, b) => a.localeCompare(b, 'zh-CN'));
  return { fonts: arr };
}

async function printStart(payload) {
  if (!session) throw new Error('请先打开要打印的文档。');
  if (printInProgress) throw new Error('已有打印作业正在进行。');
  if (!session.editor && session.kind === 'docx') throw new Error('当前文档不可用。');
  const pageCount = session.pages.length;
  let pages = Array.isArray(payload && payload.pages) ? payload.pages.map(Number) : [];
  if (!pages.length) throw new Error('没有选择要打印的页面。');
  pages = Array.from(new Set(pages)).sort((a, b) => a - b);
  if (pages.some(n => !Number.isInteger(n) || n < 1 || n > pageCount)) throw new Error('打印页码超出文档范围。');
  const copies = Number(payload && payload.copies);
  if (!Number.isInteger(copies) || copies < 1 || copies > 999) throw new Error('份数应为 1–999 的整数。');
  const duplex = !!(payload && payload.duplex);
  const printerName = String(payload && payload.printerName || '');
  if (!printerName) throw new Error('请先选择打印机。');

  printInProgress = true;
  let tempDir = null;
  try {
    sendPrintEvent({ type: 'progress', phase: 'preparing', message: '正在读取打印机并准备页面…' });
    const printers = await ps.getPrinters();
    const printer = printers.find(p => p.name === printerName);
    if (!printer) throw new Error('找不到所选打印机：' + printerName);
    if (printer.workOffline || printer.printerStatus === 7 || printer.printerStatus === 6) {
      throw new Error('打印机“' + printerName + '”当前离线或已停止，无法打印。');
    }
    const useDefaultController = !!printer.looksPdf;

    tempDir = makeTempName('zhixu-printjob');
    sendPrintEvent({ type: 'progress', phase: 'preparing', message: '正在生成打印页面（高分辨率）…' });
    const prepared = await session.preparePrintImages(pages, tempDir);
    const byPage = new Map(prepared.map(p => [p.page, p]));
    const selected = pages.map(n => byPage.get(n));
    if (selected.some(x => !x)) throw new Error('打印页图生成不完整。');

    const baseName = 'ZX-' + Date.now().toString(36) + '-' + crypto.randomBytes(2).toString('hex');
    const ev = (o) => sendPrintEvent(o);
    let cancelled = false;

    let blankPage = null;
    async function blankPageForPrint() {
      if (blankPage) return blankPage;
      const ref = prepared[0];
      const png = new PNG({ width: ref.width, height: ref.height });
      png.data.fill(255); // 全白、不透明：与所选页同尺寸的对齐空白页
      const file = path.join(tempDir, 'zhixu-duplex-alignment-blank.png');
      await fsp.writeFile(file, PNG.sync.write(png));
      blankPage = { page: 0, path: file, width: ref.width, height: ref.height, widthTwip: ref.widthTwip, heightTwip: ref.heightTwip };
      return blankPage;
    }

    const doPass = async (seq, copyIndex, side, rotate180, merged = false) => {
      const passPages = [];
      for (const n of seq) passPages.push(n === 0 ? await blankPageForPrint() : byPage.get(n));
      const sideText = side === 'odd' ? '第一面（奇数页）' : side === 'even' ? '第二面（偶数页）' : side === 'even-only' ? '偶数页' : '所选页面';
      const mergedMsg = '正在打印' + sideText + '（共 ' + seq.length + ' 页）…';
      ev({ type: 'progress', phase: 'pass', copyIndex, copies, side, pages: seq, merged: !!merged, pageCount: seq.length,
        message: merged ? mergedMsg : ('第 ' + copyIndex + '/' + copies + ' 份 · 正在打印' + sideText + '…') });
      await ps.printPass({
        printerName,
        documentName: baseName + (merged ? '-ALL' + copies : '-C' + copyIndex) + '-' + side.toUpperCase(),
        pages: passPages.map(p => rotate180 ? Object.assign({}, p, { rotate180: true }) : p),
        useDefaultController,
        timeoutMs: 10 * 60 * 1000,
        onStatus: (st) => ev({ type: 'progress', phase: 'job-done', copyIndex, copies, side, merged: !!merged, jobId: st && st.jobId, elapsedMs: st && st.elapsedMs,
          message: merged ? '打印完成。' : ('第 ' + copyIndex + '/' + copies + ' 份本趟作业已完成。') }),
      });
    };

    const odd = selected.filter(p => p.page % 2 === 1).map(p => p.page).sort((a, b) => a - b);
    const evenDesc = selected.filter(p => p.page % 2 === 0).map(p => p.page).sort((a, b) => b - a);
    // 一次 PrintDocument 作业内按份重复页序（不是为每一份再提交一个作业），避免份与份之间停打。
    const repeatSeq = (seq) => {
      if (copies === 1) return seq.slice();
      const out = [];
      for (let c = 0; c < copies; c++) out.push(...seq);
      return out;
    };

    if (!duplex) {
      if (copies === 1) await doPass(pages, 1, 'all');
      else await doPass(repeatSeq(pages), copies, 'all', false, true);
      return stateReply({ outcome: 'completed', copies, pages, mode: 'simplex', printerName });
    }

    // 第二面按物理出纸堆叠对齐（见 lib/duplex-plan.js）：用 0 表示空白对齐页。
    // 只有第一面必须有奇数页时才使用；若用户只选偶数页，仍按需求直接单面打印 E。
    const evenPlan = buildDuplexBackPlan(odd, evenDesc);
    const blankCount = evenPlan.filter(n => n === 0).length;

    if (!odd.length && evenDesc.length) {
      // 没有奇数页：不弹翻纸框，直接单面打印偶数页（降序）。多份合并在同 1 份连续作业中。
      if (copies === 1) await doPass(evenDesc, 1, 'even-only');
      else await doPass(repeatSeq(evenDesc), copies, 'even-only', false, true);
    } else if (odd.length && !evenDesc.length) {
      // 只有奇数页：没有第二面，打印完奇数页即结束，不弹翻纸框。多份合并在同 1 份连续作业中。
      if (copies === 1) await doPass(odd, 1, 'odd');
      else await doPass(repeatSeq(odd), copies, 'odd', false, true);
    } else if (odd.length && evenDesc.length) {
      // 多份双面：所有份的第一面合并为 1 份连续作业（一次 PrintDocument / 一个队列作业），
      // 等它真正打完才弹一次“继续”；随后所有份第二面也合并为 1 份连续作业。
      const oddRun = repeatSeq(odd);
      const evenRun = repeatSeq(evenPlan);
      await doPass(oddRun, copies, 'odd', false, copies > 1);
      ev({
        type: 'progress', phase: 'waiting-flip', copyIndex: copies, copies,
        message: '第一面已打印，等待放入纸张…',
      });
      const proceed = await askContinue({
        batch: copies > 1, copyIndex: copies, copies,
        oddCount: odd.length, evenCount: evenDesc.length,
        blankCount: blankCount * copies, blankPerCopy: blankCount,
      });
      if (!proceed) cancelled = true;
      else {
        // 偶数页需要旋转 180°：按固定提示放回纸叠后，背面走纸方向相对第一面上下颠倒。
        await doPass(evenRun, copies, 'even', true, copies > 1);
        ev({ type: 'progress', phase: 'batch-done', copyIndex: copies, copies, message: '第二面已打印完成。' });
      }
    }

    return stateReply({ outcome: cancelled ? 'cancelled' : 'completed', copies, pages, mode: 'duplex', printerName });
  } finally {
    printInProgress = false;
    if (pendingDecision) { try { pendingDecision.resolve(false); } catch {} pendingDecision = null; }
    try { if (tempDir) await fsp.rm(tempDir, { recursive: true, force: true }); } catch {}
    try { if (win && !win.isDestroyed()) win.setAlwaysOnTop(false); } catch {}
  }
}

function sendPrintEvent(obj) {
  try { if (win && !win.isDestroyed()) win.webContents.send('print:event', obj); } catch {}
}
function askContinue(info) {
  return new Promise(resolve => {
    const token = crypto.randomBytes(8).toString('hex');
    pendingDecision = { token, resolve };
    try { if (win) win.setAlwaysOnTop(true); } catch {}
    sendPrintEvent(Object.assign({ type: 'ask-continue', token }, info));
  });
}

function perfTrace(...args) {
  if (!process.env.ZHIXU_PERF_TRACE) return;
  try { require('node:fs').appendFileSync(process.env.ZHIXU_PERF_TRACE, Date.now() + ' main ' + args.join(' ') + '\n'); } catch {}
}

function registerIpc() {
perfTrace('registerIpc');
ipcMain.handle('doc:state', wrap(async () => stateReply()));
// doc:open 不进入全局 jobs 队列：初始化新文档只在后台进行，不阻塞已经在读的文档的切换、滚动或编辑。
// 打开期间它的候选 DocSession 尚未加入 docs；真正切换时仍是普通同步的 activateTabRecord。
ipcMain.handle('doc:open', wrap(async (e, filePath) => {
  perfTrace('doc:open enter', filePath);
  try { const r = await openPath(filePath); perfTrace('doc:open done'); return r; }
  catch (err) { perfTrace('doc:open error', String(err && err.message)); throw err; }
}, false));
ipcMain.handle('doc:switch-tab', wrap(async (e, tabId) => switchDocTab(String(tabId || ''))));
ipcMain.handle('doc:close-tab', wrap(async (e, payload) => {
  const o = (payload && typeof payload === 'object') ? payload : { tabId: payload };
  return closeDocTab(String(o.tabId || ''), !!o.force);
}));
  ipcMain.handle('doc:render-page', wrap(async (e, page, pixelWidth, stateVersion) => {
    if (!session) throw new Error('当前没有文档。');
    // 渲染器带上的 state epoch：排队期间若已发生 undo/redo/切换标签（docVersion 递增），
    // 这个旧请求的位图必然被渲染器丢弃，直接返回 stale，别浪费几秒渲染。
    if (stateVersion !== undefined && Number(stateVersion) !== docVersion) return { stale: true };
    const n = Number(page);
    if (!Number.isInteger(n) || n < 1 || n > session.pages.length) throw new Error('页码超出范围。');
    const pw = Math.max(200, Math.min(4096, Math.round(Number(pixelWidth) || 1200)));
    perfTrace('render-page enter', n, pw);
    // 流式预览：该页还在后台预取时立即返回 pending，不 await、不堵住 IPC 队列；
    // 渲染器会短暂让出后重试同一页，期间切 tab/滚动/输入照常被处理。
    const buf = await session.renderPagePng(n, pw, { wait: false });
    if (!buf) { perfTrace('render-page pending', n); return { pending: true }; }
    perfTrace('render-page done', n, buf.length);
    return { dataUrl: 'data:image/png;base64,' + buf.toString('base64'), width: pw };
  }, true, 0));
  ipcMain.handle('doc:mouse', wrap((e, payload) => handleMouse(payload)));
  ipcMain.handle('doc:key', wrap((e, payload) => handleKey(payload)));
  ipcMain.handle('doc:type-text', wrap((e, payload) => typeText(payload)));
  ipcMain.handle('doc:command', wrap((e, payload) => docCommand(payload)));
  ipcMain.handle('doc:select-all', wrap((e) => selectAll()));
  ipcMain.handle('doc:selection', wrap(async () => ({ selection: await getSelectionData() })));
  ipcMain.handle('doc:apply-color', wrap((e, payload) => applyColor(payload)));
  ipcMain.handle('doc:undo', wrap((e) => undo()));
  ipcMain.handle('doc:redo', wrap((e) => redo()));
  ipcMain.handle('doc:save', wrap(async (e, targetPath) => saveDoc(targetPath)));
  ipcMain.handle('doc:copy', wrap(async () => { const s = await getSelectionData(); if (s.text) clipboard.writeText(s.text); return { selection: s, copied: !!s.text }; }));
  ipcMain.handle('doc:cut', wrap((e) => cutSelection()));
  ipcMain.handle('doc:paste', wrap((e) => handlePaste()));
  ipcMain.handle('doc:clipboard-write', wrap(async (e, text) => { clipboard.writeText(String(text || '')); return {}; }));

  ipcMain.handle('fonts:list', wrap((e) => listFonts()));
  ipcMain.handle('printers:list', wrap(async () => ({ printers: await ps.getPrinters() })));
  ipcMain.handle('dialog:open', wrap(async () => {
    const r = await dialog.showOpenDialog(win, { title: '打开文档（可多选，每个文件一个标签页）', properties: ['openFile', 'multiSelections'], filters: [{ name: '文档 (*.docx, *.pdf)', extensions: ['docx', 'pdf'] }] });
    if (r.canceled || !r.filePaths.length) return { path: null, paths: [] };
    return { path: r.filePaths[0], paths: r.filePaths };
  }, false));
  ipcMain.handle('dialog:save-as', wrap(async (e, suggestedName) => {
    if (!session) throw new Error('当前没有文档。');
    const r = await dialog.showSaveDialog(win, { title: '另存为 DOCX', defaultPath: path.join(path.dirname(session.path), suggestedName || ('另存-' + session.name)), filters: [{ name: 'Word 文档 (*.docx)', extensions: ['docx'] }] });
    if (r.canceled || !r.filePath) return { path: null };
    let out = r.filePath;
    if (!path.extname(out)) out += '.docx';
    return { path: out };
  }, false));

  ipcMain.handle('association:status', wrap(async () => ({ association: await registry.getAssociationStatus() }), false));
  ipcMain.handle('association:register', wrap(async () => {
    // 开发模式下通过绝对脚本路径启动时 app.getAppPath() 可能指向 src 而非项目根；
    // 默认打开命令必须指向含 package.json 的根目录，故这里显式取 __dirname/..。
    const registration = await registry.registerDefaultApp({ exePath: process.execPath, appPath: path.resolve(__dirname, '..'), packaged: app.isPackaged });
    let opened = false;
    try { await shell.openExternal('ms-settings:defaultapps?registeredAppUser=' + encodeURIComponent('HP printer fix')); opened = true; } catch {}
    const association = await registry.getAssociationStatus();
    return { registration, association, opened };
  }, false));

  ipcMain.handle('print:start', wrap((e, payload) => printStart(payload)));
  ipcMain.handle('print:decide', async (e, payload) => {
    const d = pendingDecision;
    if (!d || !payload || d.token !== payload.token) return { ok: false, error: '没有等待中的继续确认。' };
    if (payload.action !== 'continue' && payload.action !== 'cancel') return { ok: false, error: '无效的操作。' };
    pendingDecision = null;
    const proceed = payload.action === 'continue';
    try { if (win) win.setAlwaysOnTop(false); } catch {}
    d.resolve(proceed);
    return { ok: true };
  });

  ipcMain.handle('app:startup-file', (e) => {
    const p = pendingStartupPath; pendingStartupPath = null;
    return { ok: true, path: p };
  });
  ipcMain.handle('app:force-close', async () => {
    if (printInProgress) return { ok: false, error: '正在打印，暂不能退出。' };
    allowClose = true;
    for (const tab of docs) { try { await tab.session?.close(); } catch {} }
    docs = []; activeTabId = null; session = null;
    if (win) win.close();
    return { ok: true };
  });
  ipcMain.on('app:renderer-ready', () => { rendererReady = true; });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 1, minHeight: 1, // 窗口可选任意尺寸：不设 900×600 的人为下限，横纵轴分别自由拖拽
    title: 'HP printer fix', icon: path.join(__dirname, '..', 'assets', 'app-icon.ico'), backgroundColor: '#e9edf3', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  try { Menu.setApplicationMenu(null); win.setMenuBarVisibility(false); } catch {}
  win.once('ready-to-show', () => win.show());
  win.webContents.on('did-finish-load', () => { rendererReady = true; if (pendingExternalPath) { const p = pendingExternalPath; pendingExternalPath = null; win.webContents.send('app:open-external', p); } });
  win.on('close', (e) => {
    if (allowClose) return;
    if (!win.webContents || win.webContents.isLoading()) { allowClose = true; return; }
    e.preventDefault();
    if (printInProgress) { win.webContents.send('app:close-blocked'); return; }
    win.webContents.send('app:request-close');
  });
  win.on('closed', () => { win = null; });
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

if (!gotSingleInstanceLock) {
  app.quit();
} else {
  // 尽早预热（模块加载通常早于 app ready 约 0.5–1 秒）：提前加载 LibreOffice 模块并启动
  // 可选的 PyMuPDF 进程池。两者失败都只影响加速，不影响正常打开。
  getKit().catch(() => {});
  getFitzAccelerator().catch(() => {});
  app.on('second-instance', (event, argv, workingDirectory) => {
    // 系统把双击文件/命令行参数交给已运行的实例；不创建第二个应用窗口。
    const incoming = findFileArg(argv, workingDirectory);
    if (win) {
      try { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } catch {}
    }
    if (incoming) {
      if (rendererReady && win && !win.isDestroyed()) win.webContents.send('app:open-external', incoming);
      else pendingExternalPath = incoming;
    }
  });
  app.whenReady().then(() => {
    pendingStartupPath = findFileArg(process.argv);
    registerIpc();
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}
app.on('window-all-closed', () => { app.quit(); });
app.on('will-quit', () => { shutdownFitzAccelerator(); });
process.on('uncaughtException', (e) => { console.error('[HP printer fix] uncaughtException', e); });
process.on('unhandledRejection', (e) => { console.error('[HP printer fix] unhandledRejection', e); });
