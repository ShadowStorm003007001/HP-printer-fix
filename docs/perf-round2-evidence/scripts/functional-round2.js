'use strict';

// Independent functional regression audit for zhixu (perf-auditor).
// Drives the real Electron renderer through CDP.  Read-only on the repo; writes only
// under perf-audit/ (work copy of docx5, screenshots, logs, JSON result).
//
// Usage: node functional.js --label=functional-baseline --root=../perf-baseline
//
// Safety: this script NEVER clicks #printConfirm nor calls submitPrintForm.
// It opens the print dialog, exercises range validation, then cancels.

const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn, spawnSync } = require('node:child_process');

const AUDIT_DIR = __dirname;
const WORKSPACE = path.resolve(AUDIT_DIR, '..');
const RESULTS_DIR = path.join(AUDIT_DIR, 'results');
const LOGS_DIR = path.join(AUDIT_DIR, 'logs');
const SHOTS_DIR = path.join(AUDIT_DIR, 'screenshots');
const PROFILE_DIR = path.join(AUDIT_DIR, 'profiles');
const WORK_DIR = path.join(AUDIT_DIR, 'work');
const INPUT_DIR = path.join(AUDIT_DIR, 'inputs');
const ELECTRON = path.join(WORKSPACE, 'zhixu', 'node_modules', 'electron', 'dist', 'electron.exe');

function parseArgv(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const eq = a.indexOf('=');
    if (eq > 0) out[a.slice(2, eq)] = a.slice(eq + 1);
    else out[a.slice(2)] = true;
  }
  return out;
}
const args = parseArgv(process.argv.slice(2));
const label = String(args.label || 'functional-baseline');
const root = path.resolve(String(args.root || path.join(WORKSPACE, 'perf-baseline')));
const timeoutMs = Number(args.timeout || 180000);
const outFile = path.resolve(String(args.out || path.join(RESULTS_DIR, 'functional-' + label + '.json')));
const runTag = 'functional-' + label;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sha256File(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
function sha256Str(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function normPath(p) { return String(p || '').replace(/\//g, '\\').toLowerCase(); }

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}
function httpGetJson(url, timeout) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { timeout: timeout || 2000 }, (res) => {
      let s = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { s += c; });
      res.on('end', () => { try { resolve(JSON.parse(s)); } catch (e) { reject(new Error('non-JSON response (' + res.statusCode + '): ' + s.slice(0, 200))); } });
    });
    req.on('timeout', () => req.destroy(new Error('http timeout')));
    req.on('error', reject);
  });
}

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl; this.ws = null; this.nextId = 1; this.pending = new Map();
    this.console = []; this.exceptions = []; this.logs = []; this.closed = false;
  }
  connect(timeoutMs) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl); this.ws = ws;
      const timer = setTimeout(() => { try { ws.close(); } catch (e) {} reject(new Error('CDP websocket open timeout')); }, timeoutMs || 15000);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
      ws.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP websocket error')); });
      ws.addEventListener('close', () => { this.closed = true; for (const p of this.pending.values()) p.reject(new Error('CDP closed')); this.pending.clear(); });
      ws.addEventListener('message', (ev) => this._onMessage(ev));
    });
  }
  _onMessage(ev) {
    let m; try { m = JSON.parse(String(ev.data)); } catch (e) { return; }
    if (m.id != null) {
      const p = this.pending.get(m.id); if (!p) return;
      this.pending.delete(m.id);
      if (m.error) p.reject(new Error(m.error.message || 'CDP error')); else p.resolve(m.result);
      return;
    }
    const method = m.method || ''; const p = m.params || {};
    if (method === 'Runtime.consoleAPICalled') {
      const text = (p.args || []).map((a) => {
        if (a.value !== undefined) return typeof a.value === 'string' ? a.value : JSON.stringify(a.value);
        return a.description || a.type;
      }).join(' ');
      this.console.push({ type: p.type, text: text.slice(0, 2000) });
    } else if (method === 'Runtime.exceptionThrown') {
      const d = p.exceptionDetails || {};
      this.exceptions.push({ text: ((d.exception && (d.exception.description || d.exception.value)) || d.text || 'exception').toString().slice(0, 2000), url: d.url || '', line: d.lineNumber });
    } else if (method === 'Log.entryAdded') {
      const e = p.entry || {};
      this.logs.push({ level: e.level || '', text: (e.text || '').slice(0, 2000), url: e.url || '' });
    }
  }
  send(method, params) {
    if (!this.ws || this.ws.readyState !== 1) return Promise.reject(new Error('CDP socket not open'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      try { this.ws.send(JSON.stringify({ id, method, params: params || {} })); } catch (e) { this.pending.delete(id); reject(e); }
    });
  }
  close() { try { if (this.ws) this.ws.close(); } catch (e) {} }
}

async function waitForTarget(port, deadline) {
  let lastErr = null;
  while (Date.now() < deadline) {
    try {
      const list = await httpGetJson('http://127.0.0.1:' + port + '/json/list', 1500);
      const t = (Array.isArray(list) ? list : []).find((x) => x.type === 'page' && String(x.url || '').includes('/src/renderer/index.html'));
      if (t) return t;
      lastErr = new Error('page target not present yet');
    } catch (e) { lastErr = e; }
    await sleep(200);
  }
  throw new Error('waitForTarget: ' + (lastErr && lastErr.message));
}

function errText(e) { return String((e && e.stack) || e).slice(0, 2000); }

// ---------------------------------------------------------------------------
// Page-side state reader (no assumptions about internals except state globals)
// ---------------------------------------------------------------------------
function pageSnap() {
  const q = (s) => document.querySelector(s);
  const qa = (s) => Array.from(document.querySelectorAll(s));
  const txt = (s) => { const e = q(s); return e ? (e.textContent || '') : ''; };
  const imgs = qa('#pages .page-img');
  let loaded = 0; let visible = 0;
  for (const im of imgs) { if (im.complete && im.naturalWidth > 0) loaded++; if (im.style.visibility !== 'hidden') visible++; }
  const phs = qa('#pages .page-placeholder'); let phShown = 0;
  for (const p of phs) if (!p.hidden) phShown++;
  const ld = document.getElementById('loading');
  const state = (typeof appState !== 'undefined' && appState) || {};
  const sel = (typeof selection !== 'undefined' && selection) || { text: '', html: '' };
  const m = (typeof meta !== 'undefined' && meta) || null;
  const toasts = document.getElementById('toasts');
  const cd = document.getElementById('confirmDialog');
  const pd = document.getElementById('printDialog');
  const nat = imgs.map((i) => i.naturalWidth + 'x' + i.naturalHeight);
  return {
    t: Math.round(performance.now()),
    docName: txt('#docName'), pageTotal: txt('#pageTotal'), docState: txt('#docState'),
    pages: qa('#pages .page').length, imgs: imgs.length, loaded: loaded, visible: visible,
    placeholders: phs.length, placeholdersShown: phShown,
    opening: qa('.doc-tab-opening').length, progress: qa('.doc-tab-progress').length,
    loadingHidden: ld ? !!ld.hidden : null,
    appInert: !!((document.getElementById('app')) && document.getElementById('app').inert),
    welcomeHidden: !!((document.getElementById('welcome')) && document.getElementById('welcome').hidden),
    tabs: Array.isArray(state.tabs) ? state.tabs.map((t) => ({ id: t.id, name: t.name, kind: t.kind, dirty: !!t.dirty })) : [],
    activeTabId: state.activeTabId || null,
    dirty: !!state.dirty, canUndo: !!state.canUndo, canRedo: !!state.canRedo,
    version: (typeof state.version === 'number') ? state.version : null,
    editable: !!(m && m.editable), pageCount: m ? m.pageCount : null, metaPath: m ? (m.path || '') : null,
    selLen: (sel.text || '').length, selHtmlLen: (sel.html || '').length,
    selHead: (sel.text || '').slice(0, 30), selHtmlHead: (sel.html || '').slice(0, 120),
    busyTabId: (typeof pageLoadBusyTabId !== 'undefined') ? pageLoadBusyTabId : null,
    hasImageFlag: (function () { try { return (typeof pageEls !== 'undefined' && Array.isArray(pageEls)) ? pageEls.filter((p) => p.hasImage).length : null; } catch (e) { return null; } })(),
    natUnique: Array.from(new Set(nat)).slice(0, 10), natFirst: nat.slice(0, 3),
    toastText: toasts ? (toasts.textContent || '').slice(-260) : '',
    confirmOpen: !!(cd && cd.open), confirmText: (document.getElementById('confirmText') || {}).textContent || '',
    printOpen: !!(pd && pd.open)
  };
}
const SNAP_EXPR = '(' + pageSnap.toString() + ')()';

async function evalV(cdp, expression, awaitPromise) {
  const r = await cdp.send('Runtime.evaluate', { expression: expression, returnByValue: true, awaitPromise: !!awaitPromise, userGesture: false });
  if (r.exceptionDetails) throw new Error('evaluate exception: ' + JSON.stringify(r.exceptionDetails).slice(0, 1200));
  return r.result ? r.result.value : undefined;
}
async function getSnap(cdp) { return evalV(cdp, SNAP_EXPR); }

async function waitSnap(cdp, desc, pred, timeout) {
  const start = Date.now(); let last = null;
  while (Date.now() - start < timeout) {
    last = await getSnap(cdp);
    if (pred(last)) return { snap: last, ms: Date.now() - start };
    await sleep(30);
  }
  throw new Error('waitSnap timeout: ' + desc + ' last=' + JSON.stringify(last).slice(0, 1200));
}
async function waitEval(cdp, desc, expr, timeout) {
  const start = Date.now(); let last = null;
  while (Date.now() - start < timeout) {
    last = await evalV(cdp, expr);
    if (last) return { value: last, ms: Date.now() - start };
    await sleep(40);
  }
  throw new Error('waitEval timeout: ' + desc + ' last=' + JSON.stringify(last).slice(0, 600));
}

function openRecordExpr(p) {
  const P = JSON.stringify(p);
  return '(() => {' +
    ' const qa = (s) => Array.from(document.querySelectorAll(s));' +
    ' const q = (s) => document.querySelector(s);' +
    ' window.__auditOpen = { t0: performance.now(), done: false, value: null, error: null, t1: null, sync: null };' +
    ' let pr;' +
    ' try { pr = window.openDocument(' + P + '); } catch (e) { window.__auditOpen.error = String((e && e.stack) || e); window.__auditOpen.done = true; window.__auditOpen.t1 = performance.now(); return { threw: window.__auditOpen.error }; }' +
    ' window.__auditOpen.promise = pr;' +
    ' window.__auditOpen.sync = {' +
    '  opening: qa(".doc-tab-opening").length,' +
    '  openingText: qa(".doc-tab-opening").map(function(x){ return (x.textContent || "").trim(); }).join(" | ").slice(0, 300),' +
    '  loadingHidden: (function(){ var l = q("#loading"); return l ? !!l.hidden : null; })(),' +
    '  appInert: !!(q("#app") && q("#app").inert),' +
    '  docName: (q("#docName") || {}).textContent || "",' +
    '  loaded: qa("#pages .page-img").filter(function(i){ return i.complete && i.naturalWidth > 0; }).length,' +
    '  pages: qa("#pages .page").length,' +
    '  activeTabId: (typeof appState !== "undefined" && appState.activeTabId) || null' +
    ' };' +
    ' Promise.resolve(pr).then(function(v){ window.__auditOpen.done = true; window.__auditOpen.value = v; window.__auditOpen.t1 = performance.now(); }, function(e){ window.__auditOpen.done = true; window.__auditOpen.error = String((e && e.stack) || e); window.__auditOpen.t1 = performance.now(); });' +
    ' return window.__auditOpen.sync;' +
    '})()';
}
async function getOpenRecord(cdp) {
  return evalV(cdp, '(() => { const o = window.__auditOpen; if (!o) return null; return { done: !!o.done, value: (o.value === undefined ? null : o.value), error: o.error || null, dt: (o.t1 === null ? null : Math.round(o.t1 - o.t0)), sync: o.sync || null }; })()');
}
async function waitOpenRecordDone(cdp, timeout) {
  const start = Date.now(); let rec = null;
  while (Date.now() - start < timeout) { rec = await getOpenRecord(cdp); if (rec && rec.done) return rec; await sleep(40); }
  throw new Error('openDocument promise did not settle: ' + JSON.stringify(rec));
}

// ---------------------------------------------------------------------------
// runner
// ---------------------------------------------------------------------------
const startedAt = new Date().toISOString();
const results = {
  label: label, root: root, startedAt: startedAt, checks: [], phases: [], notes: [],
  electronVersion: null, gitHead: null, gitStatus: null, files: {}, summary: null
};
let checksPassed = 0; let checksFailed = 0;
function check(name, ok, detail) {
  ok = !!ok;
  if (ok) checksPassed++; else checksFailed++;
  results.checks.push({ name: name, ok: ok, detail: detail === undefined ? null : detail });
  console.log((ok ? 'PASS ' : 'FAIL ') + name + (detail === undefined ? '' : (' | ' + JSON.stringify(detail).slice(0, 500))));
}
function note(s) { results.notes.push(s); console.log('NOTE ' + s); }

let cdp = null; let child = null; let exitInfo = null; let logFile = null; let childShell = null;
let fatalError = null;

async function main() {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  fs.mkdirSync(LOGS_DIR, { recursive: true });
  fs.mkdirSync(SHOTS_DIR, { recursive: true });
  fs.mkdirSync(WORK_DIR, { recursive: true });
  const profilePath = path.join(PROFILE_DIR, runTag);
  fs.rmSync(profilePath, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  fs.mkdirSync(profilePath, { recursive: true });

  // --- read environment facts (read-only git calls) ---
  try {
    results.gitHead = spawnSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
    results.gitStatus = spawnSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8' }).stdout.trim().slice(0, 4000);
  } catch (e) {}

  // --- prepare editable copy ---
  const origDocx = path.join(INPUT_DIR, 'docx5.docx');
  const editDocx = path.join(WORK_DIR, 'edit-' + label + '.docx');
  const editName = path.basename(editDocx);
  const origSha = sha256File(origDocx);
  fs.copyFileSync(origDocx, editDocx);
  try { fs.rmSync(editDocx + '.bak', { force: true }); } catch (e) {}
  results.files.editDocx = editDocx;
  results.files.origSha = origSha;
  results.files.editShaBefore = sha256File(editDocx);

  const port = await getFreePort();
  logFile = path.join(LOGS_DIR, runTag + '.log');
  const logFd = fs.openSync(logFile, 'w');
  const env = Object.assign({}, process.env);
  delete env.ELECTRON_RUN_AS_NODE;
  env.ZHIXU_USER_DATA = profilePath;
  child = spawn(ELECTRON, [root, '--remote-debugging-port=' + port, '--no-sandbox'], { cwd: root, env: env, stdio: ['ignore', logFd, logFd], windowsHide: true });
  fs.closeSync(logFd);
  child.once('exit', (code, signal) => { exitInfo = { code: code, signal: signal }; });
  const ttd = Date.now() + 60000;
  let target = null;
  while (Date.now() < ttd) {
    if (exitInfo) throw new Error('electron exited before target (code=' + exitInfo.code + ')');
    try { target = await waitForTarget(port, Math.min(ttd, Date.now() + 2500)); } catch (e) { target = null; }
    if (target) break;
  }
  if (!target) throw new Error('no CDP page target');
  cdp = new Cdp(target.webSocketDebuggerUrl);
  await cdp.connect(15000);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  try { await cdp.send('Log.enable'); } catch (e) {}
  try { results.electronVersion = (await cdp.send('Browser.getVersion')).product; } catch (e) {}

  // --- wait readiness: fonts loaded (same gate as bench) ---
  const readiness = '(() => { var f=document.getElementById("fontFamily"); return { readyState: document.readyState, open: typeof window.openDocument, fonts: f ? f.options.length : -1 }; })()';
  let ready = null; const rdl = Date.now() + 180000;
  while (Date.now() < rdl) {
    try { ready = await evalV(cdp, readiness); } catch (e) { await sleep(100); continue; }
    if (ready && ready.readyState === 'complete' && ready.open === 'function' && ready.fonts > 1) break;
    await sleep(100);
  }
  if (!ready || ready.fonts <= 1) throw new Error('renderer not ready: ' + JSON.stringify(ready));
  await sleep(300);
  const fontCount = await evalV(cdp, 'document.getElementById("fontFamily").options.length');
  results.initialFontCount = fontCount;
  console.log('READY ' + JSON.stringify(ready) + ' fonts=' + fontCount);

  let s = await getSnap(cdp);
  check('startup/empty-document', s.docName === '\u2014' && s.tabs.length === 0 && s.pages === 0 && s.pageCount === null, { docName: s.docName, tabs: s.tabs.length, pages: s.pages, pageCount: s.pageCount });
  check('startup/welcome-visible-loading-hidden-not-inert', s.welcomeHidden === false && s.loadingHidden === true && s.appInert === false, { welcomeHidden: s.welcomeHidden, loadingHidden: s.loadingHidden, appInert: s.appInert });
  check('startup/fonts-ready', fontCount > 1, { fontCount: fontCount });

  async function shot(name) {
    try {
      const r = await cdp.send('Page.captureScreenshot', { format: 'png' });
      const p = path.join(SHOTS_DIR, runTag + '-' + name + '.png');
      fs.writeFileSync(p, Buffer.from(r.data, 'base64'));
      return p;
    } catch (e) { return null; }
  }

  // ==== Open pdf24 ====
  console.log('--- opening pdf24.pdf');
  let sync = await evalV(cdp, openRecordExpr(path.join(INPUT_DIR, 'pdf24.pdf')));
  if (sync && sync.threw) throw new Error('openDocument(pdf24) threw synchronously: ' + sync.threw);
  let w = await waitSnap(cdp, 'pdf24 done', (x) => x.docName === 'pdf24.pdf' && x.pages === 24 && x.imgs === 24 && x.loaded === 24 && x.placeholdersShown === 0 && x.opening === 0 && x.progress === 0 && x.loadingHidden === true, timeoutMs);
  let rec = await waitOpenRecordDone(cdp, 30000);
  await sleep(150);
  let sPdf24 = await getSnap(cdp);
  results.phases.push({ name: 'open-pdf24', elapsedMs: w.ms, sync: sync, rec: rec, snap: sPdf24 });
  check('pdf24/sync-opening-placeholder', sync.opening >= 1 && /pdf24\.pdf/.test(sync.openingText) && sync.loadingHidden === true && sync.appInert === false, sync);
  check('pdf24/open-promise-true', rec.value === true && !rec.error, { value: rec.value, error: rec.error, dt: rec.dt });
  check('pdf24/final-state', sPdf24.docName === 'pdf24.pdf' && sPdf24.pageTotal === '24' && sPdf24.pages === 24 && sPdf24.loaded === 24 && sPdf24.placeholdersShown === 0 && sPdf24.activeTabId && sPdf24.tabs.length === 1, { docName: sPdf24.docName, pageTotal: sPdf24.pageTotal, loaded: sPdf24.loaded, tabs: sPdf24.tabs.length, opening: sPdf24.opening, progress: sPdf24.progress });
  check('pdf24/natural-size-1654x2339', JSON.stringify(sPdf24.natUnique) === JSON.stringify(['1654x2339']), sPdf24.natUnique);
  check('pdf24/internal-pageEls-hasImage', sPdf24.hasImageFlag === 24, { hasImageFlag: sPdf24.hasImageFlag, busyTabId: sPdf24.busyTabId });
  await shot('01-pdf24');

  // ==== Open editable docx copy as a new tab (from active pdf24) ====
  console.log('--- opening editable docx copy (placeholder checks)');
  sync = await evalV(cdp, openRecordExpr(editDocx));
  if (sync && sync.threw) throw new Error('openDocument(editDocx) threw synchronously: ' + sync.threw);
  const beforeDocxName = sync.docName; const beforeDocxLoaded = sync.loaded;
  check('docx-open/sync-opening-placeholder', sync.opening >= 1 && sync.openingText.indexOf(editName) >= 0 && sync.loadingHidden === true && sync.appInert === false, sync);
  check('docx-open/old-doc-still-shown', sync.docName === 'pdf24.pdf' && sync.loaded === 24 && sync.pages === 24, { docName: sync.docName, loaded: sync.loaded, pages: sync.pages });
  // old document must remain navigable while the new one is being converted.
  const goPageRes = await evalV(cdp, '(() => { try { goPage(3); return document.getElementById("pageInput").value; } catch (e) { return String(e); } })()');
  check('docx-open/old-doc-goPage-works-while-opening', goPageRes === '3', { pageInput: goPageRes });
  w = await waitSnap(cdp, 'docx done', (x) => x.docName === editName && x.pages === 5 && x.imgs === 5 && x.loaded === 5 && x.placeholdersShown === 0 && x.opening === 0 && x.progress === 0 && x.loadingHidden === true, timeoutMs);
  rec = await waitOpenRecordDone(cdp, 30000);
  await sleep(150);
  let sDocx = await getSnap(cdp);
  results.phases.push({ name: 'open-docx-copy', elapsedMs: w.ms, sync: sync, rec: rec, snap: sDocx, goPageResult: goPageRes });
  check('docx-open/open-promise-true', rec.value === true && !rec.error, { value: rec.value, error: rec.error, dt: rec.dt });
  check('docx-open/final-state', sDocx.docName === editName && sDocx.pageTotal === '5' && sDocx.pages === 5 && sDocx.loaded === 5 && sDocx.placeholdersShown === 0 && sDocx.tabs.length === 2 && sDocx.activeTabId === (sDocx.tabs.find((t) => t.name === editName) || {}).id, { docName: sDocx.docName, loaded: sDocx.loaded, tabs: sDocx.tabs.map((t) => t.name), activeTabId: sDocx.activeTabId, opening: sDocx.opening, progress: sDocx.progress });
  check('docx-open/natural-size-1270x1796', JSON.stringify(sDocx.natUnique) === JSON.stringify(['1270x1796']), sDocx.natUnique);
  check('docx-open/editable-path', sDocx.editable === true && normPath(sDocx.metaPath) === normPath(editDocx), { editable: sDocx.editable, metaPath: sDocx.metaPath });
  check('docx-open/internal-pageEls-hasImage', sDocx.hasImageFlag === 5, { hasImageFlag: sDocx.hasImageFlag, busyTabId: sDocx.busyTabId });
  await shot('02-docx-editable');

  // ==== Zoom regression through the real UI select (rebuilds pages, must finish loading again) ====
  console.log('--- zoom');
  const zoomProbeExpr = '(() => { const p=document.querySelector("#pages .page"); const ims=Array.from(document.querySelectorAll("#pages .page-img")); return { zoomText:document.getElementById("zoomStatus").textContent, zoomX:document.getElementById("zoomX").value, zoomY:document.getElementById("zoomY").value, pageW:p?p.getBoundingClientRect().width:null, pageH:p?p.getBoundingClientRect().height:null, loaded:ims.filter(i=>i.complete&&i.naturalWidth>0).length, pages:document.querySelectorAll("#pages .page").length, placeholdersShown:Array.from(document.querySelectorAll("#pages .page-placeholder")).filter(p=>!p.hidden).length, busy:(typeof pageLoadBusyTabId!=="undefined"&&pageLoadBusyTabId)||null }; })()';
  const zBefore = await evalV(cdp, zoomProbeExpr);
  await evalV(cdp, '(() => { const s=document.getElementById("zoomSelect"); s.value="125"; s.dispatchEvent(new Event("change", { bubbles:true })); return s.value; })()');
  await waitEval(cdp, 'zoom 125 reload', 'document.getElementById("zoomStatus").textContent === "125%" && Array.from(document.querySelectorAll("#pages .page-img")).filter(i=>i.complete&&i.naturalWidth>0).length === 5 && (typeof pageLoadBusyTabId === "undefined" || pageLoadBusyTabId === null)', 120000);
  await sleep(150);
  const z125 = await evalV(cdp, zoomProbeExpr);
  results.phases.push({ name:'zoom-125', before:zBefore, after:z125 });
  check('zoom/select-125-applied', z125.zoomText === '125%' && z125.zoomX === '125' && z125.zoomY === '125', z125);
  check('zoom/select-125-layout-and-reload', z125.loaded === 5 && z125.pages === 5 && z125.placeholdersShown === 0 && z125.busy === null && Math.abs(z125.pageW - zBefore.pageW * 1.25) < 2 && Math.abs(z125.pageH - zBefore.pageH * 1.25) < 2, { before:zBefore, after:z125 });
  await shot('02b-zoom-125');
  await evalV(cdp, '(() => { const s=document.getElementById("zoomSelect"); s.value="100"; s.dispatchEvent(new Event("change", { bubbles:true })); return s.value; })()');
  await waitEval(cdp, 'zoom back 100 reload', 'document.getElementById("zoomStatus").textContent === "100%" && Array.from(document.querySelectorAll("#pages .page-img")).filter(i=>i.complete&&i.naturalWidth>0).length === 5 && (typeof pageLoadBusyTabId === "undefined" || pageLoadBusyTabId === null)', 120000);
  await sleep(150);
  const z100 = await evalV(cdp, zoomProbeExpr);
  await evalV(cdp, 'document.getElementById("btnFitWidth").click(); true');
  await waitEval(cdp, 'fit width reload', 'document.getElementById("zoomStatus").textContent !== "100%" && Array.from(document.querySelectorAll("#pages .page-img")).filter(i=>i.complete&&i.naturalWidth>0).length === 5 && (typeof pageLoadBusyTabId === "undefined" || pageLoadBusyTabId === null)', 120000);
  await sleep(150);
  const zFit = await evalV(cdp, zoomProbeExpr);
  results.phases.push({ name:'zoom-reset-fitwidth', z100:z100, zFit:zFit });
  check('zoom/back-to-100-restored', z100.zoomText === '100%' && z100.loaded === 5 && Math.abs(z100.pageW - zBefore.pageW) < 2, { before:zBefore, after:z100 });
  check('zoom/fit-width-button-works', zFit.zoomText !== '100%' && zFit.loaded === 5 && zFit.pages === 5 && zFit.placeholdersShown === 0 && zFit.pageW > z100.pageW, { z100:z100, zFit:zFit });
  await evalV(cdp, 'setZoom(100); true');
  await waitEval(cdp, 'zoom final reset 100', 'document.getElementById("zoomStatus").textContent === "100%" && Array.from(document.querySelectorAll("#pages .page-img")).filter(i=>i.complete&&i.naturalWidth>0).length === 5 && (typeof pageLoadBusyTabId === "undefined" || pageLoadBusyTabId === null)', 120000);
  await sleep(150);

  const tabPdf24 = sDocx.tabs.find((t) => t.name === 'pdf24.pdf').id;
  const tabDocx = sDocx.tabs.find((t) => t.name === editName).id;
  check('tabs/have-two-distinct-ids', !!tabPdf24 && !!tabDocx && tabPdf24 !== tabDocx, { tabPdf24: tabPdf24, tabDocx: tabDocx });

  async function clickTab(id) {
    const expr = '(() => { const all = document.querySelectorAll("[data-tab-switch]"); const b = Array.from(all).find(function(e){ return e.dataset.tabSwitch === ' + JSON.stringify(id) + '; }); if (!b) return false; b.click(); return true; })()';
    return evalV(cdp, expr);
  }

  // ==== Switch to pdf24 (reloads all 24 pages for that tab) ====
  console.log('--- switch tab -> pdf24');
  let tsw = Date.now();
  check('tabs/click-pdf24-found', (await clickTab(tabPdf24)) === true);
  let sw = await waitSnap(cdp, 'switch pdf24', (x) => x.activeTabId === tabPdf24 && x.docName === 'pdf24.pdf' && x.pages === 24 && x.loaded === 24 && x.progress === 0 && x.opening === 0 && x.loadingHidden === true, 120000);
  await sleep(150);
  let sSwitchPdf = await getSnap(cdp);
  results.phases.push({ name: 'switch-to-pdf24', elapsedMs: Date.now() - tsw, snap: sSwitchPdf });
  check('tabs/switch-pdf24-loaded', sSwitchPdf.loaded === 24 && sSwitchPdf.pages === 24 && sSwitchPdf.tabs.length === 2 && sSwitchPdf.activeTabId === tabPdf24, { activeTabId: sSwitchPdf.activeTabId, loaded: sSwitchPdf.loaded, tabs: sSwitchPdf.tabs.length });
  check('tabs/switch-pdf24-natural-size', JSON.stringify(sSwitchPdf.natUnique) === JSON.stringify(['1654x2339']), sSwitchPdf.natUnique);

  // ==== Switch back to docx ====
  console.log('--- switch tab -> docx');
  tsw = Date.now();
  check('tabs/click-docx-found', (await clickTab(tabDocx)) === true);
  sw = await waitSnap(cdp, 'switch docx', (x) => x.activeTabId === tabDocx && x.docName === editName && x.pages === 5 && x.loaded === 5 && x.progress === 0 && x.opening === 0 && x.loadingHidden === true, 120000);
  await sleep(150);
  let sSwitchDocx = await getSnap(cdp);
  results.phases.push({ name: 'switch-to-docx', elapsedMs: Date.now() - tsw, snap: sSwitchDocx });
  check('tabs/switch-docx-loaded', sSwitchDocx.loaded === 5 && sSwitchDocx.pages === 5 && sSwitchDocx.tabs.length === 2 && sSwitchDocx.activeTabId === tabDocx, { activeTabId: sSwitchDocx.activeTabId, loaded: sSwitchDocx.loaded, tabs: sSwitchDocx.tabs.length });
  check('tabs/switch-docx-natural-size', JSON.stringify(sSwitchDocx.natUnique) === JSON.stringify(['1270x1796']), sSwitchDocx.natUnique);

  // ==== Edit: select all -> Bold -> Undo -> Redo ====
  console.log('--- editing');
  const preEdit = await getSnap(cdp);
  const v0 = preEdit.version;
  await evalV(cdp, 'selectAllAction(); true');
  await waitEval(cdp, 'select-all selection', 'typeof selection !== "undefined" && !!selection && selection.text.length > 0', 30000);
  const selBefore = await evalV(cdp, '({ text: selection.text, html: selection.html })');
  fs.writeFileSync(path.join(RESULTS_DIR, label + '-selBefore.html'), selBefore.html);
  results.phases.push({ name: 'select-all', selectionLength: selBefore.text.length, htmlLength: selBefore.html.length, htmlHash: sha256Str(selBefore.html), htmlHead: selBefore.html.slice(0, 200) });
  check('edit/select-all-has-text', selBefore.text.length > 100, { textLen: selBefore.text.length, htmlLen: selBefore.html.length, head: selBefore.text.slice(0, 30) });
  const boldDisabled = await evalV(cdp, 'document.getElementById("btnBold").disabled');
  check('edit/bold-button-enabled', boldDisabled === false);

  await evalV(cdp, 'document.getElementById("btnBold").click(); true');
  await waitEval(cdp, 'bold applied', 'typeof appState !== "undefined" && appState.version !== ' + v0 + ' && appState.dirty === true && appState.canUndo === true', 30000);
  const selBold = await evalV(cdp, '({ text: selection.text, html: selection.html })');
  const sBold = await getSnap(cdp);
  fs.writeFileSync(path.join(RESULTS_DIR, label + '-selBold.html'), selBold.html);
  results.phases.push({ name: 'bold', version: sBold.version, dirty: sBold.dirty, canUndo: sBold.canUndo, canRedo: sBold.canRedo, htmlHash: sha256Str(selBold.html), htmlLength: selBold.html.length, htmlHead: selBold.html.slice(0, 200) });
  check('edit/bold-changed-selection-html', selBold.html !== selBefore.html, { beforeLen: selBefore.html.length, afterLen: selBold.html.length, afterHead: selBold.html.slice(0, 200) });
  check('edit/bold-html-marks-bold', /<(b|strong)\b|font-weight\s*:\s*(bold|[6-9]00)/i.test(selBold.html), { afterHead: selBold.html.slice(0, 200) });
  check('edit/bold-state-dirty-canUndo', sBold.dirty === true && sBold.canUndo === true, { dirty: sBold.dirty, canUndo: sBold.canUndo, canRedo: sBold.canRedo, version: sBold.version });

  const vBold = sBold.version;
  await evalV(cdp, 'document.getElementById("btnUndo").click(); true');
  // Baseline and optimized both reopen the snapshot and clear the selection on undo/redo.
  // So wait on state, re-select all, and compare document HTML instead of assuming the old selection survives.
  await waitEval(cdp, 'undo applied', 'typeof appState !== "undefined" && appState.version !== ' + vBold + ' && appState.dirty === false && appState.canRedo === true', 30000);
  const sUndoCleared = await getSnap(cdp);
  check('edit/undo-clears-selection-like-baseline', sUndoCleared.selLen === 0, { selLen: sUndoCleared.selLen });
  await evalV(cdp, 'selectAllAction(); true');
  await waitEval(cdp, 'select-all after undo', 'typeof selection !== "undefined" && !!selection && selection.text.length > 0', 30000);
  const selUndo = await evalV(cdp, '({ text: selection.text, html: selection.html })');
  fs.writeFileSync(path.join(RESULTS_DIR, label + '-selUndo.html'), selUndo.html);
  check('edit/undo-restores-html', selUndo.html === selBefore.html, { htmlLen: selUndo.html.length, beforeLen: selBefore.html.length, textLen: selUndo.text.length, beforeTextLen: selBefore.text.length, matches: selUndo.html === selBefore.html, textMatches: selUndo.text === selBefore.text });
  const sUndo = await getSnap(cdp);
  results.phases.push({ name: 'undo', version: sUndo.version, dirty: sUndo.dirty, canUndo: sUndo.canUndo, canRedo: sUndo.canRedo, selectionCleared: sUndoCleared.selLen === 0 });
  check('edit/undo-state-canRedo', sUndo.canRedo === true, { canUndo: sUndo.canUndo, canRedo: sUndo.canRedo, dirty: sUndo.dirty });

  const vUndo = sUndo.version;
  await evalV(cdp, 'document.getElementById("btnRedo").click(); true');
  await waitEval(cdp, 'redo applied', 'typeof appState !== "undefined" && appState.version !== ' + vUndo + ' && appState.dirty === true && appState.canUndo === true && appState.canRedo === false', 30000);
  await evalV(cdp, 'selectAllAction(); true');
  await waitEval(cdp, 'select-all after redo', 'typeof selection !== "undefined" && !!selection && selection.text.length > 0', 30000);
  const selRedo = await evalV(cdp, '({ text: selection.text, html: selection.html })');
  fs.writeFileSync(path.join(RESULTS_DIR, label + '-selRedo.html'), selRedo.html);
  check('edit/redo-restores-bold-html', selRedo.html === selBold.html, { htmlLen: selRedo.html.length, beforeLen: selBold.html.length, textLen: selRedo.text.length, beforeTextLen: selBold.text.length, matches: selRedo.html === selBold.html, textMatches: selRedo.text === selBold.text });
  const sRedo = await getSnap(cdp);
  results.phases.push({ name: 'redo', version: sRedo.version, dirty: sRedo.dirty, canUndo: sRedo.canUndo, canRedo: sRedo.canRedo });
  check('edit/redo-state-dirty-canUndo', sRedo.dirty === true && sRedo.canUndo === true, { dirty: sRedo.dirty, canUndo: sRedo.canUndo, canRedo: sRedo.canRedo });

  // ==== Save (with confirm dialog acknowledgement) ====
  console.log('--- save');
  const beforeSaveSnap = await getSnap(cdp);
  const shaBeforeSave = sha256File(editDocx);
  await evalV(cdp, 'document.getElementById("btnSave").click(); true');
  await waitEval(cdp, 'save confirm dialog opens', 'document.getElementById("confirmDialog").open === true', 30000);
  const dlg = await evalV(cdp, '(() => { const b = Array.from(document.querySelectorAll("#confirmDialog button")).filter(function(x){ return !x.hidden; }).map(function(x){ return { id: x.id, text: (x.textContent || "").trim(), cls: x.className }; }); return { title: document.getElementById("confirmTitle").textContent, text: document.getElementById("confirmText").textContent.slice(0, 500), buttons: b }; })()');
  results.phases.push({ name: 'save-confirm-dialog', dialog: dlg });
  check('save/confirm-dialog-visible', dlg.buttons.some((b) => b.text.indexOf('继续保存') >= 0), dlg.buttons);
  check('save/confirm-dialog-warns-bak', /\.bak|备份/.test(dlg.text), { text: dlg.text.slice(0, 200) });

  const ackClicked = await evalV(cdp, '(() => { const b = Array.from(document.querySelectorAll("#confirmDialog button")).find(function(x){ return !x.hidden && (x.textContent || "").indexOf("继续保存") >= 0; }); if (!b) return null; b.click(); return { id: b.id, text: (b.textContent || "").trim() }; })()');
  check('save/ack-button-clicked', !!ackClicked, ackClicked);

  let saved = null;
  {
    const startS = Date.now(); let lastS = null;
    while (Date.now() - startS < 180000) {
      lastS = await getSnap(cdp);
      if (lastS.dirty === false && lastS.confirmOpen === false) { saved = lastS; break; }
      await sleep(50);
    }
    if (!saved) throw new Error('save did not finish; last=' + JSON.stringify(lastS).slice(0, 800));
    results.phases.push({ name: 'save-complete', elapsedMs: Date.now() - startS, snap: saved });
  }
  await sleep(200);
  const afterSave = await getSnap(cdp);
  const shaAfterSave = sha256File(editDocx);
  check('save/dirty-false', afterSave.dirty === false, { dirty: afterSave.dirty });
  check('save/file-sha-changed', shaAfterSave !== origSha && shaAfterSave !== results.files.editShaBefore, { before: results.files.editShaBefore.slice(0, 16), after: shaAfterSave.slice(0, 16) });
  check('save/original-input-untouched', sha256File(origDocx) === origSha, { sha: sha256File(origDocx).slice(0, 16) });
  check('save/bak-exists-with-original-bytes', fs.existsSync(editDocx + '.bak') && sha256File(editDocx + '.bak') === origSha, { exists: fs.existsSync(editDocx + '.bak') });
  check('save/meta-path-is-copy', normPath(afterSave.metaPath) === normPath(editDocx), afterSave.metaPath);
  check('save/toast-mentions-saved', /已保存/.test(afterSave.toastText), afterSave.toastText.slice(-200));
  check('save/still-five-pages-all-loaded', afterSave.pages === 5 && afterSave.loaded === 5 && afterSave.placeholdersShown === 0, { pages: afterSave.pages, loaded: afterSave.loaded });
  await shot('03-saved');

  // Inspect the saved docx zip.
  const t1 = spawnSync('tar', ['-xOf', editDocx, 'word/document.xml'], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
  const xmlAfter = t1.stdout || '';
  const t2 = spawnSync('tar', ['-xOf', origDocx, 'word/document.xml'], { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
  const xmlBefore = t2.stdout || '';
  function boldCount(xml) {
    const tags = xml.match(/<w:b\b[^>]*>/g) || [];
    let n = 0; for (const t of tags) { if (/w:val\s*=\s*"(0|false)"/i.test(t)) continue; n++; }
    return n;
  }
  results.savedDocx = { xmlLen: xmlAfter.length, xmlLenBefore: xmlBefore.length, bBefore: boldCount(xmlBefore), bAfter: boldCount(xmlAfter), textLen: (xmlAfter.replace(/<[^>]+>/g, '') || '').length, t1status: t1.status, stderr: String(t1.stderr || '').slice(0, 300) };
  check('save/docx-zip-readable', t1.status === 0 && xmlAfter.length > 10000 && /<w:document/.test(xmlAfter), { xmlLen: xmlAfter.length, status: t1.status });
  check('save/bold-markers-changed', boldCount(xmlAfter) !== boldCount(xmlBefore), { before: boldCount(xmlBefore), after: boldCount(xmlAfter) });

  // ==== Third tab: pdf5, then tab switching after save ====
  console.log('--- opening pdf5 as third tab');
  sync = await evalV(cdp, openRecordExpr(path.join(INPUT_DIR, 'pdf5.pdf')));
  w = await waitSnap(cdp, 'pdf5 done', (x) => x.docName === 'pdf5.pdf' && x.pages === 5 && x.imgs === 5 && x.loaded === 5 && x.placeholdersShown === 0 && x.opening === 0 && x.progress === 0 && x.loadingHidden === true, timeoutMs);
  rec = await waitOpenRecordDone(cdp, 30000);
  await sleep(150);
  const sPdf5 = await getSnap(cdp);
  results.phases.push({ name: 'open-pdf5', elapsedMs: w.ms, sync: sync, rec: rec, snap: sPdf5 });
  check('pdf5/third-tab-ok', rec.value === true && sPdf5.docName === 'pdf5.pdf' && sPdf5.tabs.length === 3 && sPdf5.loaded === 5, { value: rec.value, docName: sPdf5.docName, tabs: sPdf5.tabs.map((t) => t.name), loaded: sPdf5.loaded });
  check('pdf5/natural-size', JSON.stringify(sPdf5.natUnique) === JSON.stringify(['1654x2339']), sPdf5.natUnique);

  // ==== Switch to the saved docx tab; its 5 pages must still load ====
  console.log('--- switch to saved docx tab after pdf5');
  const r2 = await clickTab(tabDocx);
  check('tabs/click-saved-docx-found', r2 === true);
  const swSaved = await waitSnap(cdp, 'switch back saved docx', (x) => x.activeTabId === tabDocx && x.docName === editName && x.pages === 5 && x.loaded === 5 && x.progress === 0 && x.opening === 0 && x.loadingHidden === true, 120000);
  await sleep(150);
  const sSavedTab = await getSnap(cdp);
  check('tabs/saved-docx-tab-loads-after-switch', sSavedTab.loaded === 5 && sSavedTab.dirty === false && sSavedTab.tabs.length === 3, { loaded: sSavedTab.loaded, dirty: sSavedTab.dirty, tabs: sSavedTab.tabs.length });

  // ==== Print dialog (settings only; never submit) ====
  console.log('--- print dialog settings');
  await evalV(cdp, 'document.getElementById("btnPrint").click(); true');
  await waitEval(cdp, 'print dialog open', 'document.getElementById("printDialog").open === true', 10000);
  await waitEval(cdp, 'printers loaded', '!document.getElementById("printPrinter").disabled && document.getElementById("printPrinter").options.length > 0', 30000);
  const pd = await evalV(cdp, '(() => { const pr=document.getElementById("printPrinter"); return { totals: document.getElementById("printTotals").textContent, allCount: document.getElementById("rangeAllCount").textContent, rangeAll: document.getElementById("rangeAll").checked, rangeCustom: document.getElementById("rangeCustom").checked, duplex: document.getElementById("duplex").checked, copies: document.getElementById("copies").value, printers: pr.options.length, printer: pr.value, confirmDisabled: document.getElementById("printConfirm").disabled, dialogText: (document.getElementById("printDialog").innerText||"").slice(0,200) }; })()');
  results.phases.push({ name: 'print-dialog', dialog: pd });
  check('print/dialog-settings', pd.totals.indexOf('共 5 页') >= 0 && pd.allCount.indexOf('共 5 页') >= 0 && pd.rangeAll === true && pd.duplex === false && pd.copies === '1', pd);
  check('print/printers-listed', pd.printers > 0, { printers: pd.printers, printer: pd.printer });

  const rangeTests = await evalV(cdp, '({ a: parsePageRange("1-3,5", 5), b: parsePageRange("0", 5), c: parsePageRange("abc", 5), d: parsePageRange("6", 5) })');
  results.phases.push({ name: 'parsePageRange', rangeTests: rangeTests });
  check('print/parsePageRange-valid', rangeTests.a.ok === true && JSON.stringify(rangeTests.a.pages) === JSON.stringify([1, 2, 3, 5]), rangeTests.a);
  check('print/parsePageRange-invalid', rangeTests.b.ok === false && rangeTests.c.ok === false && rangeTests.d.ok === false, { b: rangeTests.b, c: rangeTests.c, d: rangeTests.d });

  await evalV(cdp, '(() => { const c = document.getElementById("rangeCustom"); c.checked = true; c.dispatchEvent(new Event("change", { bubbles: true })); const i = document.getElementById("rangeInput"); i.value = "1-3"; i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()');
  await sleep(100);
  const rangeValid = await evalV(cdp, '({ err: document.getElementById("rangeError").textContent, disabled: document.getElementById("rangeInput").disabled })');
  check('print/range-input-valid-no-error', rangeValid.err === '' && rangeValid.disabled === false, rangeValid);
  await evalV(cdp, '(() => { const i = document.getElementById("rangeInput"); i.value = "9"; i.dispatchEvent(new Event("input", { bubbles: true })); return true; })()');
  await sleep(100);
  const rangeInvalid = await evalV(cdp, 'document.getElementById("rangeError").textContent');
  check('print/range-input-invalid-shows-error', !!rangeInvalid && /超出范围/.test(rangeInvalid), { error: rangeInvalid });
  await shot('04-print-dialog');
  await evalV(cdp, 'document.getElementById("printCancel").click(); true');
  await waitEval(cdp, 'print dialog closed', 'document.getElementById("printDialog").open === false', 5000);
  check('print/dialog-cancelled-without-printing', true, { printConfirmClicked: false });

  // ==== Final stable state ====
  await sleep(200);
  const finalSnap = await getSnap(cdp);
  results.finalSnap = finalSnap;
  check('final/no-busy-and-all-loaded', finalSnap.opening === 0 && finalSnap.progress === 0 && finalSnap.loadingHidden === true && finalSnap.placeholdersShown === 0 && finalSnap.loaded === 5, { opening: finalSnap.opening, progress: finalSnap.progress, loadingHidden: finalSnap.loadingHidden, loaded: finalSnap.loaded, pages: finalSnap.pages });

  // ==== Console / exceptions ====
  results.console = cdp.console.slice(); results.exceptions = cdp.exceptions.slice(); results.logs = cdp.logs.slice();
  const errs = results.console.filter((x) => x.type === 'error' || x.type === 'assert');
  const logErrs = results.logs.filter((x) => x.level === 'error');
  results.consoleCounts = { total: results.console.length, errors: errs.length, exceptions: results.exceptions.length, logErrors: logErrs.length };
  check('console/zero-errors-exceptions-logErrors', errs.length === 0 && results.exceptions.length === 0 && logErrs.length === 0, { counts: results.consoleCounts, errs: errs.slice(0, 3), exceptions: results.exceptions.slice(0, 2), logErrs: logErrs.slice(0, 2) });

  try { results.stdoutLogBytes = fs.statSync(logFile).size; results.stdoutLog = fs.readFileSync(logFile, 'utf8').slice(0, 2000); } catch (e) {}
}

(async () => {
  try {
    await main();
  } catch (e) {
    fatalError = errText(e);
    console.log('FATAL ' + fatalError);
    results.fatalError = fatalError;
    if (cdp) {
      try { results.consoleAtFatal = cdp.console.slice(); results.exceptionsAtFatal = cdp.exceptions.slice(); } catch (ee) {}
      try { results.snapAtFatal = await getSnap(cdp); } catch (ee) {}
      try { const r = await cdp.send('Page.captureScreenshot', { format: 'png' }); fs.writeFileSync(path.join(SHOTS_DIR, runTag + '-fatal.png'), Buffer.from(r.data, 'base64')); } catch (ee) {}
    }
  } finally {
    try { if (cdp) cdp.close(); } catch (e) {}
    try { if (child && child.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, encoding: 'utf8' }); } catch (e) {}
    await sleep(300);
    results.finishedAt = new Date().toISOString();
    results.summary = { passed: checksPassed, failed: checksFailed, total: checksPassed + checksFailed, fatalError: fatalError };
    try { fs.writeFileSync(outFile, JSON.stringify(results, null, 2)); console.log('RESULT ' + outFile); } catch (e) { console.log('write failed ' + e); }
    console.log('SUMMARY passed=' + checksPassed + ' failed=' + checksFailed + ' fatal=' + (fatalError ? 'yes' : 'no'));
    setTimeout(() => process.exit(fatalError || checksFailed ? 1 : 0), 200);
  }
})();