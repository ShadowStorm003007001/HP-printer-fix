import fs from 'node:fs';
import path from 'node:path';
import { launch, waitReady, parseArgs, HERE, INPUTS, REPO, RUNS, sleep, treeMemory2, stats } from './round2-lib.mjs';

const DOCX = path.join(INPUTS, 'docx5.docx');
const PDF24 = path.join(INPUTS, 'pdf24.pdf');
const args = parseArgs(process.argv.slice(2));
const scenario = args.scenario || 'typing';
const reps = Math.max(1, Number(args.reps || 1));
const label = args.label || ('round2-' + scenario);
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const outPath = args.out || path.join(RUNS, 'results', label + '.json');
fs.mkdirSync(path.dirname(outPath), { recursive: true });
function log(...a) { console.log(...a); }

async function scenarioTyping(rep) {
  const app = await launch({ label: label + '-typing-' + rep });
  try {
    const m = await waitReady(app);
    await app.cdp.evalJS("(() => { window.__metaUpdates = 0; api.on('doc:meta-updated', () => { window.__metaUpdates++; }); return true; })()");
    await app.cdp.evalJS('__perf.openDoc(' + JSON.stringify(DOCX) + ')');
    await app.cdp.evalJS('__perf.waitUntil(() => window.__metaUpdates > 0, 120000, "editor ready")');
    await sleep(400);
    const res = await app.cdp.evalJS(`(async () => {
      const out = [];
      async function timed(name, fn, timeout) {
        const v0 = appState.version; const t0 = performance.now(); fn();
        const ack = await __perf.waitUntil(() => appState.version > v0, timeout || 120000, name + ' ack');
        const ackMs = performance.now() - t0;
        const settle = await __perf.waitSettled(appState.activeTabId, timeout || 240000);
        const totalMs = performance.now() - t0; const s = __perf.snapshot();
        out.push({ name, ackMs: +ackMs.toFixed(1), settleMs: +settle.toFixed(1), totalMs: +totalMs.toFixed(1), version: s.version, loaded: s.loaded, srcChars: s.srcChars, natural: s.natural, canUndo: s.canUndo, canRedo: s.canRedo, dirty: s.dirty });
      }
      await timed('type-1', () => sendText('a'));
      await timed('type-2', () => sendText('b'));
      await timed('undo-1', () => undoAction());
      await timed('redo-1', () => redoAction());
      await timed('undo-2', () => undoAction());
      await timed('redo-2', () => redoAction());
      return { steps: out, final: __perf.snapshot() };
    })()`);
    return { ready: m, ...res, consoleErrors: app.cdp.consoleErrors.slice(-10) };
  } finally { await app.close(); }
}

async function scenarioRapidtype(rep) {
  const app = await launch({ label: label + '-rapid-' + rep });
  try {
    await waitReady(app);
    await app.cdp.evalJS("(() => { window.__metaUpdates = 0; api.on('doc:meta-updated', () => { window.__metaUpdates++; }); return true; })()");
    await app.cdp.evalJS('__perf.openDoc(' + JSON.stringify(DOCX) + ')');
    await app.cdp.evalJS('__perf.waitUntil(() => window.__metaUpdates > 0, 120000, "editor ready")');
    await sleep(400);
    const res = await app.cdp.evalJS(`(async () => {
      const out = {}; const marks = []; const t0 = performance.now();
      let v = appState.version; sendText('a');
      await __perf.waitUntil(() => appState.version > v, 120000, 'a ack');
      out.aAckMs = +(performance.now() - t0).toFixed(1);
      await __perf.sleep(150);
      marks.push({ phase: 'after-150ms', timer: !!refreshTimer, busy: pageLoadBusyTabId, version: appState.version });
      v = appState.version; let ts = performance.now(); sendText('b');
      await __perf.waitUntil(() => appState.version > v, 120000, 'b ack');
      out.bAckMs = +(performance.now() - ts).toFixed(1); out.bEffectiveAckSinceStartMs = +(performance.now() - t0).toFixed(1);
      await __perf.sleep(150);
      marks.push({ phase: 'after-b-150ms', timer: !!refreshTimer, busy: pageLoadBusyTabId, version: appState.version });
      v = appState.version; ts = performance.now(); sendText('c');
      await __perf.waitUntil(() => appState.version > v, 120000, 'c ack');
      out.cAckMs = +(performance.now() - ts).toFixed(1);
      const settleWait = await __perf.waitSettled(appState.activeTabId, 300000);
      out.totalToSettledMs = +(performance.now() - t0).toFixed(1); out.settleWaitMs = +settleWait.toFixed(1);
      out.snapshot = __perf.snapshot(); out.marks = marks; return out;
    })()`);
    return { ...res, consoleErrors: app.cdp.consoleErrors.slice(-10) };
  } finally { await app.close(); }
}

async function scenarioStartupdoc(rep) {
  const app = await launch({ label: label + '-startup-' + rep, extraArgs: [DOCX] });
  const t0 = app.launchTime;
  try {
    const m = await waitReady(app, { wantFonts: false });
    const tReady = Date.now() - t0;
    await app.cdp.evalJS('__perf.waitUntil(() => appState.tabs && appState.tabs.length > 0, 120000, "tab")');
    const tTab = Date.now() - t0;
    const settle = await app.cdp.evalJS('__perf.waitSettled(appState.activeTabId, 240000)');
    const tSettled = Date.now() - t0;
    let tFonts = null;
    while (Date.now() - t0 < 60000) { const n = await app.cdp.evalJS("document.querySelector('#fontFamily') ? document.querySelector('#fontFamily').options.length : 0"); if (n > 1) { tFonts = Date.now() - t0; break; } await sleep(20); }
    const s = await app.cdp.evalJS('__perf.snapshot()');
    return { ready: m, tReady, tTab, tSettled, tFonts, settle, snapshot: s, consoleErrors: app.cdp.consoleErrors.slice(-10), stdioTail: app.getStdio().stdout.slice(-500) };
  } finally { await app.close(); }
}

async function scenarioMemory(rep) {
  const app = await launch({ label: label + '-mem-' + rep });
  try {
    await waitReady(app, { wantFonts: false });
    await sleep(2500);
    const mem = async (name) => {
      try { await app.cdp.send('HeapProfiler.enable', {}); await app.cdp.send('HeapProfiler.collectGarbage', {}); } catch {}
      await sleep(300);
      const tm = treeMemory2(app.child.pid);
      const hm = await app.cdp.evalJS('performance.memory ? { used: performance.memory.usedJSHeapSize } : null');
      const s = await app.cdp.evalJS('__perf.snapshot()');
      const o = { name, ...tm, jsHeapMB: hm ? +(hm.used / 1048576).toFixed(1) : null, pageCount: s.pageCount, loaded: s.loaded };
      log('mem', JSON.stringify(o)); return o;
    };
    const out = [];
    out.push(await mem('idle-after-warm'));
    await app.cdp.evalJS('__perf.openDoc(' + JSON.stringify(DOCX) + ')');
    await app.cdp.evalJS('__perf.waitSettled(appState.activeTabId, 240000)');
    out.push(await mem('docx5-settled'));
    await app.cdp.evalJS('api.invoke("doc:close-tab", {tabId: appState.activeTabId, force:true}).then(r => applyState(r.state))');
    await sleep(700);
    out.push(await mem('docx5-closed'));
    await app.cdp.evalJS('__perf.openDoc(' + JSON.stringify(PDF24) + ')');
    await app.cdp.evalJS('__perf.waitSettled(appState.activeTabId, 240000)');
    out.push(await mem('pdf24-settled'));
    return { out };
  } finally { await app.close(); }
}

const scenarios = { typing: scenarioTyping, rapidtype: scenarioRapidtype, startupdoc: scenarioStartupdoc, memory: scenarioMemory };
const runs = [];
for (let i = 1; i <= reps; i++) {
  const t0 = Date.now();
  log('[[rep ' + i + '/' + reps + ' ' + scenario + ']]');
  try {
    const out = await scenarios[scenario](i);
    const r = { rep: i, durationMs: Date.now() - t0, out };
    runs.push(r); log(JSON.stringify({ rep: i, out: summarize(scenario, out) }));
  } catch (e) { console.error('FAILED rep ' + i, e && e.stack ? e.stack : e); runs.push({ rep: i, error: String(e && e.stack ? e.stack : e) }); process.exitCode = 1; }
}
function summarize(sc, out) {
  if (sc === 'typing') return (out.steps || []).map((s) => ({ name: s.name, ackMs: s.ackMs, settleMs: s.settleMs, totalMs: s.totalMs }));
  if (sc === 'rapidtype') return { aAckMs: out.aAckMs, bAckMs: out.bAckMs, cAckMs: out.cAckMs, totalToSettledMs: out.totalToSettledMs, settleWaitMs: out.settleWaitMs };
  if (sc === 'startupdoc') return { tReady: out.tReady, tTab: out.tTab, tSettled: out.tSettled, tFonts: out.tFonts };
  if (sc === 'memory') return (out.out || []).map((m) => ({ name: m.name, privateMB: m.privateMB, workingSetMB: m.workingSetMB, count: m.count, byName: m.byName }));
  return {};
}
const payload = { scenario, label, reps, ranAt: new Date().toISOString(), gitHead: args.gitHead || null, runs };
if (scenario === 'typing') payload.aggregate = { ackMs: stats(runs.flatMap((r) => (r.out && r.out.steps || []).map((s) => s.ackMs))), settleMs: stats(runs.flatMap((r) => (r.out && r.out.steps || []).map((s) => s.settleMs))) };
if (scenario === 'rapidtype') payload.aggregate = { aAckMs: stats(runs.map((r) => r.out && r.out.aAckMs)), bAckMs: stats(runs.map((r) => r.out && r.out.bAckMs)), cAckMs: stats(runs.map((r) => r.out && r.out.cAckMs)), totalToSettledMs: stats(runs.map((r) => r.out && r.out.totalToSettledMs)) };
if (scenario === 'startupdoc') payload.aggregate = { tReady: stats(runs.map((r) => r.out && r.out.tReady)), tTab: stats(runs.map((r) => r.out && r.out.tTab)), tSettled: stats(runs.map((r) => r.out && r.out.tSettled)) };
fs.writeFileSync(outPath, JSON.stringify(payload, null, 2));
log('wrote', outPath);