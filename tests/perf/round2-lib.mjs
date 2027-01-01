import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..', '..');
export const INPUTS = path.join(REPO, '..', 'perf-audit', 'inputs');
export const RUNS = path.join(HERE, '.runs', 'round2');
export const ELECTRON = path.join(REPO, 'node_modules', 'electron', 'dist', 'electron.exe');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function freePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => resolve(p)); });
  });
}

export class CDP {
  constructor(wsUrl) { this.wsUrl = wsUrl; this.next = 1; this.pending = new Map(); this.consoleErrors = []; this.closed = false; }
  async open() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('ws open timeout')), 15000);
      this.ws.addEventListener('open', () => { clearTimeout(timer); resolve(); });
      this.ws.addEventListener('error', (e) => { clearTimeout(timer); reject(new Error('ws error ' + (e && e.message ? e.message : ''))); });
    });
    this.ws.addEventListener('message', (ev) => {
      let msg; try { msg = JSON.parse(String(ev.data)); } catch { return; }
      if (msg.id) {
        const p = this.pending.get(msg.id); if (!p) return;
        this.pending.delete(msg.id); clearTimeout(p.timer);
        if (msg.error) p.reject(new Error('CDP ' + p.method + ': ' + (msg.error.message || JSON.stringify(msg.error))));
        else p.resolve(msg.result);
      } else if (msg.method === 'Runtime.exceptionThrown') {
        this.consoleErrors.push('exceptionThrown: ' + (msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text || '').slice(0, 500));
      } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
        this.consoleErrors.push('console.error: ' + (msg.params.args || []).map((a) => a.value ?? a.description ?? '').join(' ').slice(0, 500));
      }
    });
    await this.send('Runtime.enable', {});
  }
  send(method, params = {}, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const id = this.next++;
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error('CDP timeout ' + method + ' after ' + timeoutMs + 'ms')); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, method });
      try { this.ws.send(JSON.stringify({ id, method, params })); } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }
  async evalJS(expression, timeoutMs = 180000) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true }, timeoutMs);
    if (r.exceptionDetails) { const d = r.exceptionDetails; throw new Error('page exception: ' + (d.exception && d.exception.description ? d.exception.description : (d.text || 'unknown'))); }
    return r.result ? r.result.value : undefined;
  }
  close() { if (this.closed) return; this.closed = true; try { this.ws.close(); } catch {} for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error('CDP closed')); } this.pending.clear(); }
}

export async function launch(opts = {}) {
  const { label = 'run', extraEnv = {}, extraArgs = [] } = opts;
  fs.mkdirSync(path.join(RUNS, 'profiles'), { recursive: true });
  const port = await freePort();
  const userData = fs.mkdtempSync(path.join(RUNS, 'profiles', label + '-'));
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE; delete env.CHROME_CRASHPAD_PIPE_NAME;
  env.ZHIXU_USER_DATA = userData;
  for (const [k, v] of Object.entries(extraEnv)) env[k] = v;
  const args = [REPO, '--no-sandbox', '--remote-debugging-port=' + port, ...extraArgs];
  const launchTime = Date.now();
  const child = spawn(ELECTRON, args, { env, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  let stdout = '', stderr = '';
  child.stdout.on('data', (d) => { stdout = (stdout + d.toString()).slice(-8000); });
  child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-8000); });
  let exitInfo = null; child.on('exit', (code, signal) => { exitInfo = { code, signal, at: Date.now() }; });
  let target = null; const deadline = Date.now() + 90000;
  while (Date.now() < deadline) {
    if (exitInfo) throw new Error('electron exited early: ' + JSON.stringify(exitInfo) + ' ' + stderr);
    try { const res = await fetch('http://127.0.0.1:' + port + '/json/list', { signal: AbortSignal.timeout(2000) }); const list = await res.json(); target = list.find((t) => t.type === 'page' && String(t.url).includes('index.html')); if (target) break; } catch {}
    await sleep(40);
  }
  if (!target) { try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} throw new Error('no page target after 90s ' + stderr); }
  const cdp = new CDP(target.webSocketDebuggerUrl); await cdp.open();
  const app = { child, port, userData, cdp, launchTime, label, getStdio: () => ({ stdout, stderr }) };
  app.close = async () => { cdp.close(); try { execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); } catch {} await sleep(300); try { fs.rmSync(userData, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {} };
  return app;
}

export const HELPERS = `(() => {
  window.__perf = {
    sleep(ms) { return new Promise((r) => setTimeout(r, ms)); },
    snapshot() {
      const ps = pageEls || [];
      const imgs = ps.map((p) => ({ has: !!p.hasImage, c: !!(p.img && p.img.complete), w: p.img ? p.img.naturalWidth : 0, h: p.img ? p.img.naturalHeight : 0, src: p.img && p.img.src ? p.img.src.length : 0 }));
      return { activeTabId: appState.activeTabId, version: appState.version, pageCount: meta ? meta.pageCount : 0, pageEls: ps.length, loaded: imgs.filter((x) => x.has && x.c && x.w > 0).length, natural: imgs.slice(0, 2).map((x) => [x.w, x.h]), srcChars: imgs.reduce((a, x) => a + x.src, 0), busy: pageLoadBusyTabId, refreshTimer: !!refreshTimer, zoom, zoomY, canUndo: appState.canUndo, canRedo: appState.canRedo, dirty: appState.dirty, missingFonts: meta && meta.missingFonts ? meta.missingFonts.length : 0 };
    },
    settled(tabId) { return appState.activeTabId === tabId && !!meta && pageEls.length === meta.pageCount && pageEls.length > 0 && pageEls.every((p) => p.hasImage && p.img && p.img.complete && p.img.naturalWidth > 0) && pageLoadBusyTabId === null && refreshTimer === 0; },
    async waitSettled(tabId, timeout = 180000) { const t0 = performance.now(); while (performance.now() - t0 < timeout) { if (this.settled(tabId)) return performance.now() - t0; await this.sleep(8); } throw new Error('waitSettled timeout tab=' + tabId + ' ' + JSON.stringify(this.snapshot())); },
    async waitUntil(fn, timeout = 60000, label = 'condition') { const t0 = performance.now(); while (performance.now() - t0 < timeout) { try { if (fn()) return performance.now() - t0; } catch {} await this.sleep(10); } throw new Error('waitUntil timeout ' + label); },
    async openDoc(p) { const t0 = performance.now(); await window.openDocument(p); return { ms: performance.now() - t0, state: this.snapshot() }; },
  };
  return true;
})()`;

export async function waitReady(app, opts = {}) {
  const { wantFonts = true } = opts; const cdp = app.cdp; let readyAt = null; const deadline = Date.now() + 90000;
  while (Date.now() < deadline) { let v; try { v = await cdp.evalJS("({ready: document.readyState, open: typeof window.openDocument === 'function', api: !!window.zhixu})"); } catch { v = null; } if (v && v.ready === 'complete' && v.open && v.api) { readyAt = Date.now(); break; } await sleep(20); }
  if (!readyAt) throw new Error('renderer not ready');
  const out = { launchToReadyMs: readyAt - app.launchTime };
  if (wantFonts) { let fontsAt = null; const d2 = Date.now() + 30000; while (Date.now() < d2) { const n = await cdp.evalJS("document.querySelector('#fontFamily') ? document.querySelector('#fontFamily').options.length : 0"); if (n > 1) { fontsAt = Date.now(); break; } await sleep(15); } if (!fontsAt) throw new Error('fonts never loaded'); out.launchToFontsReadyMs = fontsAt - app.launchTime; }
  await cdp.evalJS(HELPERS); await sleep(200); return out;
}

export function stats(arr) {
  if (!arr.length) return null; const a = arr.slice().sort((x, y) => x - y); const sum = a.reduce((s, x) => s + x, 0);
  const median = a.length % 2 ? a[(a.length - 1) / 2] : (a[a.length / 2 - 1] + a[a.length / 2]) / 2;
  return { n: a.length, min: +a[0].toFixed(1), median: +median.toFixed(1), max: +a[a.length - 1].toFixed(1), mean: +(sum / a.length).toFixed(1), sd: +Math.sqrt(a.reduce((s, x) => s + (x - sum / a.length) ** 2, 0) / a.length).toFixed(1), all: a.map((x) => +x.toFixed(1)) };
}

export function parseArgs(argv) { const out = { _: [] }; for (let i = 0; i < argv.length; i++) { if (argv[i].startsWith('--')) { const k = argv[i].slice(2); const v = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; out[k] = v; } else out._.push(argv[i]); } return out; }

export function ps(script) { const enc = Buffer.from(script, 'utf16le').toString('base64'); return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc], { encoding: 'utf8', timeout: 30000 }).trim(); }
export function treeMemory2(rootPid) {
  const script = '$root = ' + Number(rootPid) + String.fromCharCode(10) + [
    '$procs = Get-CimInstance Win32_Process',
    '$ids = @($root)',
    'for ($i = 0; $i -lt 8; $i++) { $kids = @($procs | Where-Object { $ids -contains $_.ParentProcessId -and $ids -notcontains $_.ProcessId }); if ($kids.Count -eq 0) { break }; $ids += $kids.ProcessId }',
    '$gp = @(Get-Process -Id $ids -ErrorAction SilentlyContinue | Where-Object { $_.ProcessName -ne "powershell" })',
    '$ws = ($gp | Measure-Object WorkingSet64 -Sum).Sum',
    '$priv = ($gp | Measure-Object PrivateMemorySize64 -Sum).Sum',
    '$groups = @($gp | Group-Object ProcessName | ForEach-Object { [pscustomobject]@{ name=$_.Name; n=$_.Count; wsMB=[math]::Round((($_.Group | Measure-Object WorkingSet64 -Sum).Sum)/1MB,1); privMB=[math]::Round((($_.Group | Measure-Object PrivateMemorySize64 -Sum).Sum)/1MB,1) } })',
    '[pscustomobject]@{ count=$gp.Count; workingSetMB=[math]::Round($ws/1MB,1); privateMB=[math]::Round($priv/1MB,1); byName=$groups } | ConvertTo-Json -Compress -Depth 5',
  ].join(String.fromCharCode(10));
  try { return JSON.parse(ps(script)); } catch (e) { return { error: String(e) }; }
}