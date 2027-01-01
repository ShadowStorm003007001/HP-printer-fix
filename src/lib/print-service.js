'use strict';

// 打印服务：所有实际作业由 bin/ZhixuPrint.exe（.NET PrintDocument）提交，
// 每次都在 DEVMODE 中强制 DMDUP_SIMPLEX；这里负责队列观察、等待作业离开和错误播报。

const path = require('node:path');
const os = require('node:os');
const fs = require('node:fs');
const fsp = fs.promises;
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileP = promisify(execFile);

const HELPER = path.resolve(__dirname, '..', '..', 'bin', 'ZhixuPrint.exe');
let activeWatchers = new Set();

function delay(ms) { return new Promise(r => setTimeout(r, ms)); }

async function runPowerShell(script, extraEnv, timeoutMs) {
  const wrapped = "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[System.Text.Encoding]::UTF8; $ProgressPreference='SilentlyContinue'; " + script;
  const r = await execFileP('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', wrapped], {
    windowsHide: true,
    encoding: 'utf8',
    timeout: timeoutMs || 30000,
    maxBuffer: 16 * 1024 * 1024,
    env: Object.assign({}, process.env, extraEnv || {}),
  });
  return String(r.stdout || '').replace(/^\uFEFF/, '').trim();
}

function normalizeArray(v) {
  if (v === null || v === undefined) return [];
  return Array.isArray(v) ? v : [v];
}

function parseJsonList(text) {
  if (!text) return [];
  try { return normalizeArray(JSON.parse(text)); } catch (e) { throw new Error('无法解析 PowerShell 返回：' + String(text).slice(0, 300)); }
}

async function getPrinters() {
  const script = 'Get-CimInstance Win32_Printer | Select-Object Name, Default, DriverName, PortName, WorkOffline, PrinterStatus, ExtendedPrinterStatus, PrinterState | ConvertTo-Json -Compress -Depth 3';
  let text;
  try { text = await runPowerShell(script, null, 30000); } catch (e) { throw new Error('无法读取本机打印机列表：' + (e.message || e)); }
  const rows = parseJsonList(text).filter(x => x && x.Name);
  const STATUS = { 0: '未知', 1: '其他', 2: '未知', 3: '空闲', 4: '打印中', 5: '预热中', 6: '停止打印', 7: '脱机' };
  return rows.map(x => {
    const combined = [x.Name, x.DriverName, x.PortName].join(' ');
    return {
      name: String(x.Name),
      isDefault: !!x.Default,
      driverName: x.DriverName || '',
      portName: x.PortName || '',
      workOffline: !!x.WorkOffline,
      printerStatus: Number(x.PrinterStatus) || 0,
      statusText: STATUS[Number(x.PrinterStatus)] || String(x.PrinterStatus || ''),
      extendedStatus: Number(x.ExtendedPrinterStatus) || 0,
      printerState: Number(x.PrinterState) || 0,
      looksPdf: /pdf/i.test(combined),
    };
  }).sort((a, b) => (Number(b.isDefault) - Number(a.isDefault)) || a.name.localeCompare(b.name, 'zh-CN'));
}

async function getPrintConfiguration(printerName) {
  const script = '$c = Get-PrintConfiguration -PrinterName $env:ZHIXU_PRINTER; $d = $c.DuplexingMode; [pscustomobject]@{ printerName = $env:ZHIXU_PRINTER; duplexingMode = $d; duplexName = $d.ToString(); duplexType = $d.GetType().FullName } | ConvertTo-Json -Compress';
  return parseJsonList(await runPowerShell(script, { ZHIXU_PRINTER: printerName }, 30000))[0] || null;
}

async function getPrintJobs(printerName) {
  const script = '$j = @(Get-PrintJob -PrinterName $env:ZHIXU_PRINTER); if ($j.Count -eq 0) { Write-Output "[]" } else { $j | Select-Object DocumentName, JobId, JobStatus, PagesPrinted, TotalPages | ConvertTo-Json -Compress -Depth 3 }';
  try {
    const text = await runPowerShell(script, { ZHIXU_PRINTER: printerName }, 30000);
    return parseJsonList(text);
  } catch (e) {
    // 队列里没有作业时某些驱动会让 Get-PrintJob 报“找不到元素”，按空队列处理。
    const m = String(e.stderr || e.message || '');
    if (/no job|找不到|没有|not found|empty/i.test(m)) return [];
    // 某些 HP 驱动在作业活动期间会让 Get-PrintJob 报“拒绝访问”。改用 Win32_PrintJob 重试，
    // 该接口读取的是同一 spooler 队列，能继续观察本趟作业和它离队。
    try {
      const cimScript = '$j = @(Get-CimInstance Win32_PrintJob | Where-Object { $_.Name -ne $null -and $_.Name.StartsWith($env:ZHIXU_PRINTER + ",") }); if ($j.Count -eq 0) { Write-Output "[]" } else { $j | Select-Object @{n="DocumentName";e={$_.Document}}, JobId, JobStatus, PagesPrinted, TotalPages | ConvertTo-Json -Compress -Depth 3 }';
      const cimText = await runPowerShell(cimScript, { ZHIXU_PRINTER: printerName }, 30000);
      return parseJsonList(cimText);
    } catch (e2) {
      const m2 = String(e2.stderr || e2.message || '');
      throw new Error('读取打印队列失败：' + m.split('\n')[0] + '；Win32_PrintJob：' + m2.split('\n')[0]);
    }
  }
}

function isJobError(status) {
  const s = Array.isArray(status) ? status.join(',') : String(status || '');
  return /error|offline|paperout|blocked|userintervention|paused|deleted/i.test(s);
}

function findJob(jobs, documentName) {
  return jobs.find(j => {
    const dn = String(j.DocumentName || '');
    return dn === documentName || dn.indexOf(documentName) >= 0 || documentName.indexOf(dn) >= 0 && dn.indexOf('ZHIXU') >= 0;
  });
}

function parseHelperJson(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { const o = JSON.parse(lines[i]); if (o && typeof o === 'object' && ('ok' in o)) return o; } catch {}
  }
  return null;
}

async function printPass({ printerName, documentName, pages, outputFile, useDefaultController, onStatus, timeoutMs }) {
  if (!fs.existsSync(HELPER)) throw new Error('打印辅助程序不存在：请先运行 npm run build:helper。');
  if (!pages || !pages.length) throw new Error('这一趟没有要打印的页面。');
  if (!documentName) documentName = 'ZHIXU-' + Date.now().toString(36) + '-' + crypto.randomBytes(2).toString('hex');
  const specPath = path.join(os.tmpdir(), 'zhixu-print-' + documentName.replace(/[^A-Za-z0-9_-]/g, '_') + '.json');
  const spec = {
    printer: printerName,
    documentName,
    outputFile: outputFile || '',
    useDefaultController: !!useDefaultController,
    pages: pages.map(p => ({
      image: path.resolve(p.path),
      widthIn: Number(p.widthTwip) / 1440,
      heightIn: Number(p.heightTwip) / 1440,
      landscape: Number(p.widthTwip) > Number(p.heightTwip),
      rotate180: !!p.rotate180,
    })),
  };
  await fsp.writeFile(specPath, JSON.stringify(spec), 'utf8');
  if (outputFile) {
    await fsp.mkdir(path.dirname(outputFile), { recursive: true });
    try { await fsp.rm(outputFile, { force: true }); } catch {}
  }

  const state = { seen: false, gone: false, error: null, lastJob: null, polls: 0 };
  let stop = false;
  let watcherError = null;
  const watcher = (async () => {
    while (!stop) {
      try {
        const jobs = await getPrintJobs(printerName);
        state.polls++;
        watcherError = null; // 一次瞬时队列读取失败不应掩盖随后成功观察到的作业
        const hit = findJob(jobs, documentName);
        if (hit) {
          state.seen = true;
          state.lastJob = hit;
          if (isJobError(hit.JobStatus)) state.error = '打印作业报告异常状态：' + (Array.isArray(hit.JobStatus) ? hit.JobStatus.join(',') : hit.JobStatus);
        } else if (state.seen) {
          state.gone = true;
          return;
        }
      } catch (e) { watcherError = e; }
      await delay(380);
    }
  })();

  let helperRes = null;
  let helperError = null;
  const started = Date.now();
  try {
    // windowsHide:true 会让 Microsoft Print to PDF 的保存对话框无法创建，
    // PrintControllerWithStatusDialog.OnStartPrint 直接抛 Win32Exception(5)。
    // 虚拟打印机保留默认控制器时必须允许它显示系统“另存为”窗口。
    const { stdout, stderr } = await execFileP(HELPER, [specPath], { windowsHide: !useDefaultController, encoding: 'utf8', timeout: timeoutMs || 600000, maxBuffer: 4 * 1024 * 1024 });
    helperRes = parseHelperJson(stdout);
    if (!helperRes) throw new Error('打印辅助程序没有返回结果。' + (stderr ? ' ' + stderr.slice(-300) : ''));
    if (!helperRes.ok) throw new Error(helperRes.error || '打印辅助程序报告失败。');
  } catch (e) {
    helperError = e;
    const j = parseHelperJson(e.stdout || '');
    if (j && j.error) helperError = new Error(j.error);
    try {
      fs.appendFileSync(path.join(os.tmpdir(), 'zhixu-print-debug.log'), JSON.stringify({ ts: new Date().toISOString(), message: e.message, code: e.code, stdout: String(e.stdout || '').slice(-2000), stderr: String(e.stderr || '').slice(-4000), stack: e.stack }) + '\n');
    } catch {}
  }

  let ok = false;
  const helperDoneAt = Date.now();
  if (!helperError) {
    // 等队列观察到作业并消失；如果作业很快，至少再等 5 秒，避免漏看。
    while (Date.now() - helperDoneAt < 5 * 60 * 1000) {
      if (state.error) break;
      if (state.gone) break;
      if (!state.seen && Date.now() - helperDoneAt > (helperRes && outputFile ? 4000 : 8000)) break;
      await delay(200);
    }
  }
  stop = true;
  await watcher;
  try { await fsp.rm(specPath, { force: true }); } catch {}

  if (helperError) throw helperError;
  if (watcherError) throw watcherError;
  if (state.error) throw new Error(state.error);

  let outputOk = null;
  if (outputFile) {
    outputOk = false;
    for (let i = 0; i < 30; i++) {
      try { const st = await fsp.stat(outputFile); if (st.size > 0) { outputOk = true; break; } } catch {}
      await delay(250);
    }
  }

  if (!state.seen) {
    if (outputFile && outputOk) {
      return { ok: true, sawJob: false, jobGone: false, outputFile, outputOk, polls: state.polls, elapsedMs: Date.now() - started, note: 'PDF 文件已生成，但队列观察未捕捉到短暂存在的作业。' };
    }
    throw new Error('作业已交给打印系统，但未在打印队列中观察到它，无法确认是否真正完成。打印机可能脱机或驱动立即拒绝了作业。');
  }
  // 循环也可能因 5 分钟上限退出：此时 state.seen=true 但 state.gone 仍为 false。
  // 不能把「仍留在队列」当成打印完成，否则 printStart 会提前提示翻纸/继续下一面。
  if (!state.gone) throw new Error('打印作业在 5 分钟内未从队列消失，无法确认本趟完成；尚未进入下一面。请检查打印机后重试。');
  if (outputFile && !outputOk) throw new Error('打印队列已清空，但没有生成 PDF 输出文件：' + outputFile);
  if (onStatus) onStatus({ phase: 'job-done', jobId: state.lastJob && state.lastJob.JobId, seen: state.seen, elapsedMs: Date.now() - started });
  return { ok: true, sawJob: true, jobGone: true, outputOk, jobId: state.lastJob && state.lastJob.JobId, polls: state.polls, elapsedMs: Date.now() - started, pages: pages.map(p => p.page) };
}

module.exports = { getPrinters, getPrintConfiguration, getPrintJobs, printPass, isJobError, delay, runPowerShell };
