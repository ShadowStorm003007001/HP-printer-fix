'use strict';

// 可选加速器：本机 Python + PyMuPDF (MuPDF) 渲染。找不到 Python、缺少 PyMuPDF
// 或进程异常时，getFitzAccelerator() 解析为 null，doc-service 自动回退到
// libreoffice-kit 原渲染器（PDFium / Writer 编辑器位图），功能完全一致。
// 用 ZHIXU_DISABLE_FITZ=1 可强制禁用，用于验证回退路径。

const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const readline = require('node:readline');

const SCRIPT = path.join(__dirname, 'fitz_sidecar.py');
// 默认 2 个 worker：每个 Python worker 约 280MB private，2 个比 6 个少约 1.1GB 常驻内存；
// 仍可用 ZHIXU_FITZ_WORKERS 覆盖（1..8）。
const WORKERS = Math.max(1, Math.min(8, Number(process.env.ZHIXU_FITZ_WORKERS) || 2));

let accelPromise = null;
let liveClient = null;

function attach(child) {
  let nextId = 1;
  const pending = new Map();
  let stderrTail = '';
  let exited = false;
  let helloResolve;
  let helloReject;
  let helloSettled = false;
  const hello = new Promise((resolve, reject) => { helloResolve = resolve; helloReject = reject; });
  const failHello = (err) => { if (!helloSettled) { helloSettled = true; helloReject(err); } };

  const rl = readline.createInterface({ input: child.stdout });
  rl.on('line', (line) => {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg && msg.hello) { if (!helloSettled) { helloSettled = true; helloResolve(msg); } return; }
    const p = pending.get(msg && msg.id);
    if (!p) return;
    pending.delete(msg.id);
    clearTimeout(p.timer);
    if (msg.ok) p.resolve(msg);
    else p.reject(new Error(String(msg.error || 'fitz sidecar error')));
  });
  child.stderr.on('data', (d) => { stderrTail = (stderrTail + d.toString()).slice(-4000); });
  // A sidecar that exits right after spawn makes stdin writes emit EPIPE; surface it via exit instead.
  child.stdin.on('error', () => {});
  child.on('error', (e) => {
    failHello(e);
    for (const [, p] of pending) { clearTimeout(p.timer); p.reject(e); }
    pending.clear();
  });
  child.on('exit', (code) => {
    exited = true;
    const err = new Error('fitz sidecar exited (code ' + code + ')' + (stderrTail ? ': ' + stderrTail.slice(-500) : ''));
    failHello(err);
    for (const [, p] of pending) { clearTimeout(p.timer); p.reject(err); }
    pending.clear();
  });

  function request(op, payload, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (exited) { reject(new Error('fitz sidecar is not running')); return; }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('fitz sidecar ' + op + ' timed out after ' + (timeoutMs || 0) + 'ms'));
      }, timeoutMs || 600000);
      pending.set(id, { resolve, reject, timer });
      try {
        child.stdin.write(JSON.stringify(Object.assign({ id, op }, payload || {})) + '\n');
      } catch (e) {
        clearTimeout(timer); pending.delete(id); reject(e);
      }
    });
  }

  return { hello, request, child, get stderrTail() { return stderrTail; } };
}

function withTimeout(promise, ms, label) {
  let timer;
  const t = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(label + ' timeout')), ms); });
  return Promise.race([promise, t]).finally(() => clearTimeout(timer));
}

async function startAccelerator() {
  if (process.env.ZHIXU_DISABLE_FITZ === '1') return null;
  try { if (!fs.existsSync(SCRIPT)) return null; } catch { return null; }
  const candidates = [];
  if (process.env.ZHIXU_FITZ_PYTHON) candidates.push(process.env.ZHIXU_FITZ_PYTHON);
  candidates.push('python', 'python3');
  for (const python of candidates) {
    let child = null;
    try {
      child = spawn(python, ['-u', '-X', 'utf8', SCRIPT], {
        cwd: __dirname, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
        env: Object.assign({}, process.env, { PYTHONIOENCODING: 'utf-8' }),
      });
      const c = attach(child);
      await withTimeout(c.hello, 30000, 'hello');
      const warm = await c.request('warm', { workers: WORKERS }, 120000);
      if (!warm || !warm.ok) throw new Error('warm failed: ' + JSON.stringify(warm).slice(0, 300));
      const client = {
        workers: WORKERS,
        request(op, payload, timeoutMs) { return c.request(op, payload, timeoutMs); },
        async info(pdfPath) { const r = await c.request('info', { path: pdfPath }, 120000); return { pageCount: r.pageCount, pages: r.pages }; },
        async render(jobs) { const r = await c.request('render', { jobs }, 600000); return r.results || []; },
        dispose() {
          // Close stdin so the sidecar stops its worker processes and exits cleanly;
          // force-kill only if it has not exited shortly after.
          try { child.stdin.end(); } catch {}
          const t = setTimeout(() => { try { child.kill(); } catch {} }, 2500);
          if (t.unref) t.unref();
        },
      };
      liveClient = client;
      return client;
    } catch (e) {
      console.error('[HP printer fix] PyMuPDF 加速器不可用（回退内置渲染器）：' + (e && e.message ? e.message : e));
      try { if (child) child.kill(); } catch {}
    }
  }
  return null;
}

// 解析为 client 或 null；只会尝试启动一次。
function getFitzAccelerator() {
  if (!accelPromise) accelPromise = startAccelerator().catch((e) => {
    console.error('[HP printer fix] PyMuPDF 加速器异常：', e && e.stack ? e.stack : e);
    return null;
  });
  return accelPromise;
}

function shutdownFitzAccelerator() {
  try { if (liveClient) liveClient.dispose(); } catch {}
  liveClient = null;
}

module.exports = { getFitzAccelerator, shutdownFitzAccelerator, WORKERS };
