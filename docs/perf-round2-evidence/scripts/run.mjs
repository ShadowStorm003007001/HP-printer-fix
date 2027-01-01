import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
function parseArgs(argv) { const o = { _: [] }; for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (!a.startsWith('--')) { o._.push(a); continue; } const kv = a.slice(2), eq = kv.indexOf('='); if (eq > 0) { o[kv.slice(0, eq)] = kv.slice(eq + 1); } else { o[kv] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; } } return o; }
const args = parseArgs(process.argv.slice(2));
const root = path.resolve(HERE, args.root || '../zhixu');
const label = String(args.label || 'run');
const reps = Number(args.reps || 3);
const scenarioNames = String(args.scenarios || 'open,startupdoc,edit,rapidtype,memory').split(',').filter(Boolean);
const outPath = path.resolve(HERE, args.out || ('results/' + label + '.json'));
const workers = args.workers ? String(args.workers) : null;
process.env.AUDIT_ROOT = root;
const lib = await import('./lib.mjs');
const { launch, waitReady, sleep, INPUTS, treeMemory2, stats } = lib;
const DOCX = path.join(INPUTS, 'docx5.docx');
const PDF24 = path.join(INPUTS, 'pdf24.pdf');
let activeChild = null;

function sha256File(p) { return crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex'); }
function sh(cmd, a, opts = {}) { try { return execFileSync(cmd, a, { encoding: 'utf8', timeout: 30000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], ...opts }).trim(); } catch (e) { return null; } }
function gitInfo() { if (!fs.existsSync(path.join(root, '.git'))) return { head: null, branch: null, statusPorcelain: null, describe: null, note: 'no .git directory in this archive root' }; return { head: sh('git', ['-C', root, 'rev-parse', 'HEAD']), branch: sh('git', ['-C', root, 'rev-parse', '--abbrev-ref', 'HEAD']), statusPorcelain: sh('git', ['-C', root, 'status', '--porcelain']), describe: sh('git', ['-C', root, 'describe', '--tags', '--always']) }; }
function sourceHashes() { const out = {}; function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.isFile()) { const rel = path.relative(root, p).replaceAll('\\', '/'); if (rel.startsWith('src/') || rel === 'src/main.js') out[rel] = sha256File(p); } } } walk(path.join(root, 'src')); return out; }
function procList() { const q = "Get-CimInstance Win32_Process | Where-Object { @('electron.exe','node.exe','python.exe','dsoffice.exe') -contains $_.Name } | Select-Object ProcessId,ParentProcessId,Name,WorkingSetSize,CommandLine | ConvertTo-Json -Compress -Depth 3"; const s2 = sh('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', q], { maxBuffer: 4194304 }); try { const x = JSON.parse(s2 || '[]'); return (Array.isArray(x) ? x : [x]).map(p => ({pid:p.ProcessId,ppid:p.ParentProcessId,name:p.Name,wsMB:+(p.WorkingSetSize/1048576).toFixed(1),cmd:String(p.CommandLine||'').slice(0,240)})); } catch { return null; } }
const HOST = { hostname: os.hostname(), platform: os.platform(), release: os.release(), cpus: os.cpus().length, cpuModel: os.cpus()[0]?.model, totalMemGB: +(os.totalmem()/1073741824).toFixed(2), node: process.version, electronExeBytes: fs.statSync(path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe')).size };

const AUDIT_HELPERS = `(() => {
  window.__audit = {
    dom() {
      const dn = document.querySelector('#docName');
      const imgs = Array.from(document.querySelectorAll('#pages .page-img'));
      const phs = Array.from(document.querySelectorAll('#pages .page-placeholder'));
      const ld = document.querySelector('#loading');
      return { docName: dn ? dn.textContent.trim() : '', pageDoms: document.querySelectorAll('#pages .page').length, imgDoms: imgs.length, loaded: imgs.filter(i=>i.complete&&i.naturalWidth>0).length, placeholders:phs.length, placeholdersShown:phs.filter(p=>!p.hidden).length, opening:document.querySelectorAll('.doc-tab-opening').length, progress:document.querySelectorAll('.doc-tab-progress').length, loadingHidden:ld?!!ld.hidden:null, visibility:document.visibilityState, documentHidden:document.hidden, inner:[innerWidth,innerHeight] };
    },
    detail() {
      const ps = pageEls || [];
      return { snap: __perf.snapshot(), version: appState.version, activeTabId: appState.activeTabId, metaEditable: !!(meta && meta.editable), metaPageCount: meta ? meta.pageCount : 0, metaRevision: meta ? meta.revision : null, metaMissingFonts: meta && meta.missingFonts ? meta.missingFonts.slice() : null, keysAllCurrent: ps.length > 0 && ps.every(p => p.key && String(p.key).startsWith(String(appState.version) + ':')), pendingCount: ps.filter(p => !!p.pendingKey).length, hasImageCount: ps.filter(p => p.hasImage).length, dom: this.dom() };
    },
    settledStrict(tabId) {
      const ps = pageEls || [];
      if (!(appState.activeTabId === tabId && !!meta && ps.length === meta.pageCount && ps.length > 0 && pageLoadBusyTabId === null && refreshTimer === 0)) return false;
      if (!ps.every(p => p.hasImage && p.img && p.img.complete && p.img.naturalWidth > 0)) return false;
      if (!ps.every(p => p.key && String(p.key).startsWith(String(appState.version) + ':'))) return false;
      const d = this.dom();
      if (d.placeholdersShown !== 0 || d.opening !== 0 || d.progress !== 0 || d.loadingHidden !== true) return false;
      return true;
    },
    async waitSettledStrict(tabId, timeout=300000) {
      const t0=performance.now();
      while (performance.now() - t0 < timeout) { if (this.settledStrict(tabId)) return performance.now()-t0; await __perf.sleep(8); }
      throw new Error('waitSettledStrict timeout tab=' + tabId + ' ' + JSON.stringify(this.detail()));
    }
  };
  return true;
})()`;

async function installAudit(app) { await app.cdp.evalJS(AUDIT_HELPERS); }
function traceEnv(rep, scenario) { return { ZHIXU_PERF_TRACE: path.join(HERE, 'logs', label + '-' + scenario + '-r' + rep + '.trace.log'), ...(workers ? { ZHIXU_FITZ_WORKERS: workers } : {}) }; }
function cleanStdio(s) { return { stdoutTail: s.stdout.slice(-4000), stderrTail: s.stderr.slice(-4000), stdoutBytes: Buffer.byteLength(s.stdout), stderrBytes: Buffer.byteLength(s.stderr) }; }
async function finish(app, labelScenario, rep, consoleErrors) {
  const s = app.getStdio ? app.getStdio() : { stdout:'', stderr:'' };
  if (!app.__logWritten) { fs.writeFileSync(path.join(HERE, 'logs', label + '-' + labelScenario + '-r' + rep + '.log'), 'STDOUT\n' + s.stdout + '\nSTDERR\n' + s.stderr); app.__logWritten = true; }
  return { consoleErrors: consoleErrors || app.cdp.consoleErrors.slice(), stdio: cleanStdio(s) };
}

async function scenarioOpen(rep) {
  const app = await launch({ label: label + '-open-r' + rep, extraEnv: traceEnv(rep, 'open') }); activeChild = app.child;
  let err = null, result = null;
  try {
    const ready = await waitReady(app, { wantFonts: true }); await installAudit(app);
    const docx = await app.cdp.evalJS(`(async()=>{ const t0=performance.now(); const op=window.openDocument(${JSON.stringify(DOCX)}); const r=await op; const openResolvedMs=performance.now()-t0; const settleWait=await __audit.waitSettledStrict(appState.activeTabId,300000); const totalMs=performance.now()-t0; return {openResult:!!r,openResolvedMs:+openResolvedMs.toFixed(1),settleWaitMs:+settleWait.toFixed(1),totalMs:+totalMs.toFixed(1),detail:__audit.detail()}; })()`);
    const docxDetailed = await app.cdp.evalJS('__audit.detail()');
    const close = await app.cdp.evalJS(`(async()=>{const t=performance.now(); const s=await __perf.closeTab(appState.activeTabId); return {closeMs:+(performance.now()-t).toFixed(1),tabs:s.tabs.length};})()`);
    const pdf24 = await app.cdp.evalJS(`(async()=>{ const t0=performance.now(); const r=await window.openDocument(${JSON.stringify(PDF24)}); const openResolvedMs=performance.now()-t0; const settleWait=await __audit.waitSettledStrict(appState.activeTabId,300000); const totalMs=performance.now()-t0; return {openResult:!!r,openResolvedMs:+openResolvedMs.toFixed(1),settleWaitMs:+settleWait.toFixed(1),totalMs:+totalMs.toFixed(1),detail:__audit.detail()}; })()`);
    result = { ready, docx, docxDetailed, close, pdf24 };
  } catch (e) { err = String(e && e.stack || e); }
  const finishInfo = await finish(app, 'open', rep, app.cdp.consoleErrors.slice());
  await app.close(); activeChild = null;
  if (err) throw new Error(err);
  return { ...result, ...finishInfo };
}

async function scenarioStartupdoc(rep) {
  const app = await launch({ label: label + '-startup-r' + rep, extraArgs: [DOCX], extraEnv: traceEnv(rep, 'startupdoc') }); activeChild = app.child;
  let err = null, result = null;
  try {
    const ready = await waitReady(app, { wantFonts: false }); await installAudit(app);
    const tReady = ready.launchToReadyMs;
    await app.cdp.evalJS('__perf.waitUntil(() => appState.tabs && appState.tabs.length > 0, 120000, "tab")');
    const tTab = Date.now() - app.launchTime;
    const settle = await app.cdp.evalJS('__audit.waitSettledStrict(appState.activeTabId, 300000)');
    const tSettled = Date.now() - app.launchTime;
    let tFonts = null;
    while (Date.now() - t0date(app) < 60000) { const n = await app.cdp.evalJS("document.querySelector('#fontFamily') ? document.querySelector('#fontFamily').options.length : 0"); if (n > 1) { tFonts = Date.now() - app.launchTime; break; } await sleep(20); }
    const detail = await app.cdp.evalJS('__audit.detail()');
    result = { ready, tReady, tTab, tSettled, settleWaitMs: +settle.toFixed(1), tFonts, detail };
  } catch (e) { err = String(e && e.stack || e); }
  const finishInfo = await finish(app, 'startupdoc', rep, app.cdp.consoleErrors.slice());
  await app.close(); activeChild = null;
  if (err) throw new Error(err);
  return { ...result, ...finishInfo };
}
function t0date(app) { return app.launchTime; }

async function prepEdit(app) {
  await app.cdp.evalJS("(() => { window.__metaUpdates = 0; api.on('doc:meta-updated', () => { window.__metaUpdates++; }); return true; })()");
  const m0 = await app.cdp.evalJS('window.__metaUpdates');
  const d = await app.cdp.evalJS('__perf.openDoc(' + JSON.stringify(DOCX) + ')');
  await app.cdp.evalJS('__perf.waitUntil(() => window.__metaUpdates > ' + m0 + ', 120000, "editor ready")');
  const sw = await app.cdp.evalJS('__audit.waitSettledStrict(appState.activeTabId, 300000)');
  await sleep(400);
  return { m0, open: d, settleWaitMs: +sw.toFixed(1), detail: await app.cdp.evalJS('__audit.detail()') };
}

async function scenarioEdit(rep) {
  const app = await launch({ label: label + '-edit-r' + rep, extraEnv: traceEnv(rep, 'edit') }); activeChild = app.child;
  let err = null, result = null;
  try {
    const ready = await waitReady(app, { wantFonts: true }); await installAudit(app);
    const prep = await prepEdit(app);
    const res = await app.cdp.evalJS(`(async () => {
      const out = [];
      async function timed(name, fn, timeout) {
        const v0 = appState.version; const t0 = performance.now(); fn();
        const ack = await __perf.waitUntil(() => appState.version > v0, timeout || 120000, name + ' ack');
        const ackMs = performance.now() - t0;
        const settle = await __audit.waitSettledStrict(appState.activeTabId, timeout || 300000);
        const totalMs = performance.now() - t0; const s = __perf.snapshot();
        out.push({ name, ackMs:+ackMs.toFixed(1), settleMs:+settle.toFixed(1), totalMs:+totalMs.toFixed(1), version:s.version, loaded:s.loaded, natural:s.natural, canUndo:s.canUndo, canRedo:s.canRedo, dirty:s.dirty, dom:__audit.dom() });
      }
      await timed('type-1', () => sendText('a'));
      await timed('type-2', () => sendText('b'));
      await timed('undo-1', () => undoAction());
      await timed('redo-1', () => redoAction());
      await timed('undo-2', () => undoAction());
      await timed('redo-2', () => redoAction());
      return { steps: out, final: __audit.detail(), visibility:document.visibilityState };
    })()`);
    result = { ready, prep, ...res };
  } catch (e) { err = String(e && e.stack || e); }
  const finishInfo = await finish(app, 'edit', rep, app.cdp.consoleErrors.slice());
  await app.close(); activeChild = null;
  if (err) throw new Error(err);
  return { ...result, ...finishInfo };
}

async function scenarioRapidtype(rep) {
  const app = await launch({ label: label + '-rapid-r' + rep, extraEnv: traceEnv(rep, 'rapidtype') }); activeChild = app.child;
  let err = null, result = null;
  try {
    const ready = await waitReady(app, { wantFonts: true }); await installAudit(app);
    const prep = await prepEdit(app);
    const res = await app.cdp.evalJS(`(async () => {
      const out = {}; const marks = []; const t0 = performance.now(); let v = appState.version;
      sendText('a'); await __perf.waitUntil(() => appState.version > v, 120000, 'a ack'); out.aAckMs = +(performance.now()-t0).toFixed(1);
      await __perf.sleep(150); marks.push({ phase:'after-150ms', timer:!!refreshTimer, busy:pageLoadBusyTabId, version:appState.version });
      v = appState.version; let ts = performance.now(); sendText('b'); await __perf.waitUntil(() => appState.version > v, 120000, 'b ack'); out.bAckMs = +(performance.now()-ts).toFixed(1); out.bEffectiveAckSinceStartMs = +(performance.now()-t0).toFixed(1);
      await __perf.sleep(150); marks.push({ phase:'after-b-150ms', timer:!!refreshTimer, busy:pageLoadBusyTabId, version:appState.version });
      v = appState.version; ts = performance.now(); sendText('c'); await __perf.waitUntil(() => appState.version > v, 120000, 'c ack'); out.cAckMs = +(performance.now()-ts).toFixed(1);
      const settleWait = await __audit.waitSettledStrict(appState.activeTabId, 300000); out.totalToSettledMs = +(performance.now()-t0).toFixed(1); out.settleWaitMs = +settleWait.toFixed(1);
      out.snapshot = __perf.snapshot(); out.detail = __audit.detail(); out.marks = marks; out.visibility=document.visibilityState; return out;
    })()`);
    result = { ready, prep, ...res };
  } catch (e) { err = String(e && e.stack || e); }
  const finishInfo = await finish(app, 'rapidtype', rep, app.cdp.consoleErrors.slice());
  await app.close(); activeChild = null;
  if (err) throw new Error(err);
  return { ...result, ...finishInfo };
}

async function scenarioMemory(rep) {
  const app = await launch({ label: label + '-memory-r' + rep, extraEnv: traceEnv(rep, 'memory') }); activeChild = app.child;
  let err = null, result = null;
  try {
    const ready = await waitReady(app, { wantFonts: true }); await installAudit(app);
    await app.cdp.send('HeapProfiler.enable', {});
    const mem = async (mark) => {
      try { await app.cdp.send('HeapProfiler.collectGarbage', {}); } catch {}
      await sleep(250);
      const tm = treeMemory2(app.child.pid);
      const hm = await app.cdp.evalJS('performance.memory ? {used:performance.memory.usedJSHeapSize,total:performance.memory.totalJSHeapSize} : null');
      const s = await app.cdp.evalJS('__perf.snapshot()');
      const o = { mark, ...tm, jsHeapMB: hm ? +(hm.used/1048576).toFixed(1) : null, pageCount:s.pageCount, loaded:s.loaded, zoom:s.zoom };
      console.log('MEM', label, 'r'+rep, JSON.stringify(o));
      return o;
    };
    const out = []; out.push(await mem('idle'));
    await app.cdp.evalJS('__perf.openDoc(' + JSON.stringify(DOCX) + ')'); await sleep(500); out.push(await mem('docx-open'));
    for (const z of [150, 100]) { await app.cdp.evalJS(`(async()=>{ setZoom(${z}); await __audit.waitSettledStrict(appState.activeTabId,300000); })()`); await sleep(200); out.push(await mem('docx-zoom-'+z)); }
    await app.cdp.evalJS('__perf.closeTab(appState.activeTabId)'); await sleep(600); out.push(await mem('docx-closed'));
    for (let i=1;i<=3;i++) { await app.cdp.evalJS('__perf.openDoc(' + JSON.stringify(DOCX) + ')'); await sleep(400); out.push(await mem('docx-reopen-'+i)); await app.cdp.evalJS('__perf.closeTab(appState.activeTabId)'); await sleep(500); out.push(await mem('docx-reclose-'+i)); }
    await app.cdp.evalJS('__perf.openDoc(' + JSON.stringify(PDF24) + ')'); await sleep(300); out.push(await mem('pdf24-open')); await app.cdp.evalJS('__perf.closeTab(appState.activeTabId)'); await sleep(500); out.push(await mem('pdf24-closed'));
    result = { ready, out };
  } catch (e) { err = String(e && e.stack || e); }
  const finishInfo = await finish(app, 'memory', rep, app.cdp.consoleErrors.slice());
  await app.close(); activeChild = null;
  if (err) throw new Error(err);
  return { ...result, ...finishInfo };
}

const scenarios = { open: scenarioOpen, startupdoc: scenarioStartupdoc, edit: scenarioEdit, rapidtype: scenarioRapidtype, memory: scenarioMemory };
fs.mkdirSync(path.dirname(outPath), { recursive: true }); fs.mkdirSync(path.join(HERE, 'logs'), { recursive: true });
const data = { schema: 'perf-round2-audit/v1', label, root, startedAt: new Date().toISOString(), finishedAt: null, host: HOST, git: gitInfo(), sourceHashes: sourceHashes(), config: { reps, scenarios: scenarioNames, workers, inputHashes: { docx5: sha256File(DOCX), pdf24: sha256File(PDF24) }, flags: ['--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'], definition: { installDelayMs: 400, background: 'fresh Electron per scenario per rep; fresh ZHIXU_USER_DATA; waitReady fonts loaded; open via window.openDocument; waitSettledStrict requires active tab, meta pageCount == pageEls length, every img loaded/image present, no placeholder shown, opening/progress=0, loading.hidden=true, busy=null, refreshTimer=0 and every page key begins current version:', editAck: 'sendText/undoAction/redoAction to appState.version increase', editSettle: 'waitSettledStrict immediately after ack; totalMs includes ack', rapidtype: 'a; wait ack; sleep150; b; wait ack; sleep150; c; wait ack; waitSettledStrict; total from first send', memory: 'fresh process; waitReady; HeapProfiler.collectGarbage; sleep250; PowerShell tree sums WorkingSet64/PrivateMemorySize64; sequence per prior review' } }, processesAtStart: procList(), scenarios: {}, summary: {} };
function save() { fs.writeFileSync(outPath, JSON.stringify(data, null, 2)); }
save();
console.log('START', label, 'root=' + root, 'head=' + data.git.head, 'reps=' + reps, 'scenarios=' + scenarioNames.join(','));
try {
  for (const name of scenarioNames) {
    if (!scenarios[name]) throw new Error('unknown scenario ' + name);
    const bucket = data.scenarios[name] = data.scenarios[name] || { reps: [], errors: [] };
    for (let rep = 1; rep <= reps; rep++) {
      const t0 = Date.now();
      try {
        const r = await scenarios[name](rep);
        r.rep = rep; r.durationMs = Date.now() - t0;
        bucket.reps.push(r); save();
        console.log('OK', name, 'rep' + rep, 'durationMs=' + r.durationMs, 'consoleErrors=' + r.consoleErrors.length);
      } catch (e) {
        const er = { rep, error: String(e && e.stack || e), durationMs: Date.now() - t0 }; bucket.errors.push(er); save();
        console.log('ERR', name, 'rep' + rep, er.error.slice(0, 1000));
      }
    }
  }
  data.finishedAt = new Date().toISOString();
  data.processesAtEnd = procList();
  try { data.sourceHashesAfter = sourceHashes(); data.gitAfter = gitInfo(); } catch {}
  data.summary = buildSummary(data.scenarios);
  save();
  console.log('DONE', outPath);
} catch (e) { console.error('FATAL', e && e.stack || e); process.exitCode = 1; }

function numericSummary(vals) { const a = vals.filter(v => typeof v === 'number' && Number.isFinite(v)); return a.length ? stats(a) : null; }
function buildSummary(sc) {
  const o = {};
  const add = (name, vals) => { o[name] = numericSummary(vals); };
  if (sc.open?.reps?.length) { add('open.docxResolvedMs', sc.open.reps.map(r=>r.docx.openResolvedMs)); add('open.docxResolvedTotalMs', sc.open.reps.map(r=>r.docx.openResolvedMs)); add('open.docxTotalMs', sc.open.reps.map(r=>r.docx.totalMs)); add('open.pdf24TotalMs', sc.open.reps.map(r=>r.pdf24.openResolvedMs)); add('open.closeMs', sc.open.reps.map(r=>r.close.closeMs)); add('open.ready.launchToReadyMs', sc.open.reps.map(r=>r.ready.launchToReadyMs)); }
  if (sc.startupdoc?.reps?.length) { add('startupdoc.tReady', sc.startupdoc.reps.map(r=>r.tReady)); add('startupdoc.tTab', sc.startupdoc.reps.map(r=>r.tTab)); add('startupdoc.tSettled', sc.startupdoc.reps.map(r=>r.tSettled)); add('startupdoc.tFonts', sc.startupdoc.reps.map(r=>r.tFonts)); }
  if (sc.edit?.reps?.length) { for (const step of ['type-1','type-2','undo-1','redo-1','undo-2','redo-2']) { add('edit.'+step+'.ackMs', sc.edit.reps.map(r=>r.steps.find(s=>s.name===step)?.ackMs)); add('edit.'+step+'.settleMs', sc.edit.reps.map(r=>r.steps.find(s=>s.name===step)?.settleMs)); add('edit.'+step+'.totalMs', sc.edit.reps.map(r=>r.steps.find(s=>s.name===step)?.totalMs)); } add('edit.prepOpenMs', sc.edit.reps.map(r=>r.prep.open.ms)); }
  if (sc.rapidtype?.reps?.length) { for (const k of ['aAckMs','bAckMs','bEffectiveAckSinceStartMs','cAckMs','settleWaitMs','totalToSettledMs']) add('rapidtype.'+k, sc.rapidtype.reps.map(r=>r[k])); add('rapidtype.prepOpenMs', sc.rapidtype.reps.map(r=>r.prep.open.ms)); }
  if (sc.memory?.reps?.length) { const marks = [...new Set(sc.memory.reps.flatMap(r=>r.out.map(x=>x.mark)))]; for (const mk of marks) { add('memory.'+mk+'.privateMB', sc.memory.reps.map(r=>r.out.find(x=>x.mark===mk)?.privateMB)); add('memory.'+mk+'.workingSetMB', sc.memory.reps.map(r=>r.out.find(x=>x.mark===mk)?.workingSetMB)); add('memory.'+mk+'.count', sc.memory.reps.map(r=>r.out.find(x=>x.mark===mk)?.count)); } }
  return o;
}

process.on('exit', () => { if (activeChild) { try { execFileSync('taskkill', ['/pid', String(activeChild.pid), '/T', '/F'], {stdio:'ignore'}); } catch {} } });
