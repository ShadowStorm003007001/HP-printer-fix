#!/usr/bin/env node
// zhixu end-to-end benchmark: launch Electron, call window.openDocument(path) over CDP,
// await its promise (it resolves only after every page image has loaded), verify the state.
//
// Usage:
//   node tests/perf/bench.mjs --file <doc> [--file <doc> ...] [--runs 3] [--app <appRoot>]
//                             [--out results.json] [--label name] [--no-fonts-wait]
//
// Each run is a fresh Electron process with a fresh ZHIXU_USER_DATA directory.
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const ELECTRON = path.join(repoRoot, 'node_modules', 'electron', 'dist', 'electron.exe');

function parseArgs(argv) {
  const o = { files: [], runs: 1, app: repoRoot, waitFonts: true, out: null, label: '' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--file') o.files.push(path.resolve(next()));
    else if (a === '--runs') o.runs = Number(next());
    else if (a === '--app') o.app = path.resolve(next());
    else if (a === '--out') o.out = path.resolve(next());
    else if (a === '--label') o.label = next();
    else if (a === '--no-fonts-wait') o.waitFonts = false;
    else if (a === '--help') { console.log('bench.mjs --file <doc> [--runs N] [--app <appRoot>] [--out <json>]'); process.exit(0); }
    else throw new Error('unknown arg: ' + a);
  }
  if (!o.files.length) throw new Error('need --file <doc>');
  if (!existsSync(ELECTRON)) throw new Error('electron not found: ' + ELECTRON);
  return o;
}

class CDP {
  constructor(ws) {
    this.ws = ws; this.nextId = 1; this.pending = new Map(); this.closed = false;
    ws.addEventListener('message', (ev) => {
      let msg; try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id); this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
    ws.addEventListener('close', () => { this.closed = true; for (const p of this.pending.values()) p.reject(new Error('CDP closed')); this.pending.clear(); });
  }
  static connect(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const to = setTimeout(() => reject(new Error('CDP ws open timeout')), 15000);
      ws.addEventListener('open', () => { clearTimeout(to); resolve(new CDP(ws)); }, { once: true });
      ws.addEventListener('error', () => { clearTimeout(to); reject(new Error('CDP ws error')); }, { once: true });
    });
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async evalValue(expression) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new Error('evaluate failed: ' + JSON.stringify(r.exceptionDetails).slice(0, 1000));
    return r.result ? r.result.value : undefined;
  }
  close() { try { this.ws.close(); } catch {} }
}

function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    s.on('error', reject);
  });
}

async function waitForTarget(port, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = '';
  while (Date.now() < deadline) {
    try {
      const list = await (await fetch('http://127.0.0.1:' + port + '/json/list')).json();
      const page = list.find(t => t.type === 'page' && String(t.url).includes('index.html'));
      if (page && page.webSocketDebuggerUrl) return page;
    } catch (e) { lastErr = String(e); }
    await sleep(100);
  }
  throw new Error('CDP target timeout: ' + lastErr);
}

function killTree(pid) {
  try { execFileSync('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', timeout: 15000 }); } catch {}
}

async function runOnce({ app, file, waitFonts }) {
  const port = await freePort();
  // Keep profiles inside the workspace: Electron cannot create its singleton lock under %TEMP% here.
  const udRoot = path.join(here, '.runs');
  mkdirSync(udRoot, { recursive: true });
  const userData = mkdtempSync(path.join(udRoot, 'ud-'));
  const tSpawn = Date.now();
  // The host harness sets ELECTRON_RUN_AS_NODE=1; without removing it electron.exe runs as plain node.
  const env = { ...process.env, ZHIXU_USER_DATA: userData };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.CHROME_CRASHPAD_PIPE_NAME;
  const child = spawn(ELECTRON, [app, '--no-sandbox', '--remote-debugging-port=' + port], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
  });
  let stderr = '';
  child.stderr.on('data', d => { stderr = (stderr + d).slice(-20000); });
  child.stdout.on('data', () => {});
  let exitInfo = null;
  child.on('exit', (code, signal) => { exitInfo = { code, signal }; });
  let cdp = null;
  try {
    const target = await waitForTarget(port, 30000);
    cdp = await CDP.connect(target.webSocketDebuggerUrl);
    await cdp.send('Runtime.enable');

    const readyDeadline = Date.now() + 30000;
    let ready = false;
    while (Date.now() < readyDeadline) {
      try {
        ready = await cdp.evalValue("typeof window.openDocument === 'function' && document.readyState === 'complete' && !!window.zhixu");
        if (ready) break;
      } catch {}
      await sleep(100);
    }
    if (!ready) throw new Error('app did not become ready');
    if (waitFonts) {
      const fd = Date.now() + 30000;
      while (Date.now() < fd) {
        try {
          const f = await cdp.evalValue("(()=>{const s=document.querySelector('#fontFamily');return !!(s && s.options.length>1)})()");
          if (f) break;
        } catch {}
        await sleep(100);
      }
    }
    const tReady = Date.now();
    await sleep(200);

    const expr = "(async () => {" +
      "const t0 = performance.now();" +
      "let err = null;" +
      "try { await window.openDocument(" + JSON.stringify(file) + "); } catch (e) { err = String((e && e.stack) || e); }" +
      "const t1 = performance.now();" +
      "const all = (typeof pageEls !== 'undefined' ? pageEls : []);" +
      "return { ms: t1 - t0, err," +
      "  pageCount: (appState && appState.meta && appState.meta.pageCount) || 0," +
      "  pageEls: all.length," +
      "  allHasImage: all.length > 0 && all.every(p => p.hasImage)," +
      "  allNatural: all.length > 0 && all.every(p => p.img && p.img.complete && p.img.naturalWidth > 0)," +
      "  naturalWidths: all.map(p => p.img ? p.img.naturalWidth : 0)," +
      "  naturalHeights: all.map(p => p.img ? p.img.naturalHeight : 0)," +
      "  busy: (typeof pageLoadBusyTabId === 'undefined' ? null : pageLoadBusyTabId)," +
      "  visiblePlaceholders: all.filter(p => p.ph && !p.ph.hidden).length," +
      "  tabCount: (appState && appState.tabs) ? appState.tabs.length : 0," +
      "  loadingHidden: document.querySelector('#loading').hidden," +
      "  inert: !!document.querySelector('#app').inert," +
      "};" +
      "})()";
    let evalTimer;
    const res = await Promise.race([
      cdp.evalValue(expr),
      new Promise((_, rej) => { evalTimer = setTimeout(() => rej(new Error('openDocument evaluation timeout (180s)')), 180000); }),
    ]).finally(() => clearTimeout(evalTimer));
    return Object.assign({ file, runStartedAt: new Date().toISOString(), startupMs: tReady - tSpawn }, res);
  } finally {
    try { cdp && cdp.close(); } catch {}
    killTree(child.pid);
    {
      for (let i = 0; i < 30 && !exitInfo; i++) await sleep(100);
      for (let i = 0; i < 10; i++) {
        try { rmSync(userData, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 }); break; } catch { await sleep(200); }
      }
    }
    if (stderr && /error/i.test(stderr)) console.error('[stderr]', stderr.slice(-2000));
  }
}

function stats(nums) {
  const a = nums.slice().sort((x, y) => x - y);
  const n = a.length;
  const mean = a.reduce((s, x) => s + x, 0) / n;
  const med = n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
  const sd = Math.sqrt(a.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, n - 1));
  return { n, median: Math.round(med), min: a[0], max: a[n - 1], mean: Math.round(mean), sd: Math.round(sd) };
}

const opts = parseArgs(process.argv.slice(2));
const out = { label: opts.label, app: opts.app, time: new Date().toISOString(), runs: [] };
for (const file of opts.files) {
  for (let i = 0; i < opts.runs; i++) {
    process.stderr.write('run ' + path.basename(file) + ' #' + (i + 1) + ' ... ');
    const r = await runOnce({ app: opts.app, file, waitFonts: opts.waitFonts });
    out.runs.push(r);
    process.stderr.write(r.err ? ('ERROR ' + r.err.slice(0, 200)) : (Math.round(r.ms) + 'ms') + ' pages=' + r.pageEls + ' hasImage=' + r.allHasImage + ' natural=' + r.allNatural + ' busy=' + r.busy) + '\n';
  }
}
out.summary = {};
for (const file of opts.files) {
  const rs = out.runs.filter(r => r.file === file);
  out.summary[path.basename(file)] = stats(rs.map(r => r.ms));
}
console.log(JSON.stringify(out.summary, null, 2));
if (opts.out) {
  mkdirSync(path.dirname(opts.out), { recursive: true });
  writeFileSync(opts.out, JSON.stringify(out, null, 2));
  console.log('wrote ' + opts.out);
}
const bad = out.runs.find(r => r.err || !r.allHasImage || !r.allNatural || r.busy !== null || r.visiblePlaceholders !== 0);
if (bad) { console.error('VERIFY FAILED: ' + JSON.stringify(bad).slice(0, 1000)); process.exitCode = 1; }
