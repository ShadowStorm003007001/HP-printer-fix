#!/usr/bin/env node
// Reproducible benchmark for print-image preparation speed.
//
// Measures the wall clock of DocSession.preparePrintImages(pageNumbers, outDir)
// from the call until ALL requested 300-dpi page images are returned on disk.
// Every rep is a fresh Node process (fresh DocSession, fresh temp directory):
//   init (open document, wait for deferred editor if any) is NOT part of the timed span;
//   the timed span starts immediately before preparePrintImages and ends when it resolves.
// After the first ("cold") call, a second ("warm") call is timed in the same session.
//
// Usage:
//   node tests/perf/print-bench.mjs --label baseline --reps 3 --out tests/perf/results/print-baseline.json
//   node tests/perf/print-bench.mjs --label after --reps 3 --scenario docx5-all
//   --keep-images <dir>   keep generated PNGs (for fidelity comparisons)
//   --workers N           passed through as ZHIXU_FITZ_WORKERS for the child process
//   --no-warm             skip the second in-session call
//
// Scenarios: docx5-all (5-page Chinese DOCX), docx5-range (pages 1-3,5),
//            pdf5-all, pdf5-range, pdf24-all.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const require = createRequire(import.meta.url);
const RUNS = path.join(here, '.runs');

const SCENARIOS = {
  'docx5-all': { kind: 'docx', file: path.join(repoRoot, 'test-files', '纸序双面打印验收样张.docx'), pages: 'all' },
  'docx5-range': { kind: 'docx', file: path.join(repoRoot, 'test-files', '纸序双面打印验收样张.docx'), pages: '1-3,5' },
  'pdf5-all': { kind: 'pdf', file: path.join(repoRoot, 'test-files', '纸序双面打印验收样张.pdf'), pages: 'all' },
  'pdf5-range': { kind: 'pdf', file: path.join(repoRoot, 'test-files', '纸序双面打印验收样张.pdf'), pages: '1-3,5' },
  'pdf24-all': { kind: 'pdf', file: path.resolve(repoRoot, '..', '排版样本册', '文档排版样本册.pdf'), pages: 'all' },
};

function parseArgs(argv) {
  const out = { scenario: 'all', reps: 3, workers: 0, warm: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--child') out.child = true;
    else if (a === '--no-warm') out.warm = false;
    else if (a === '--label') out.label = argv[++i];
    else if (a === '--out') out.out = argv[++i];
    else if (a === '--scenario') out.scenario = argv[++i];
    else if (a === '--reps') out.reps = Number(argv[++i]);
    else if (a === '--rep') out.rep = Number(argv[++i]);
    else if (a === '--workers') out.workers = Number(argv[++i]);
    else if (a === '--outdir') out.outdir = argv[++i];
    else if (a === '--keep-images') out.keepImages = argv[++i];
    else throw new Error('unknown arg: ' + a);
  }
  return out;
}

function parsePageSpec(spec, pageCount) {
  if (spec === 'all') return Array.from({ length: pageCount }, (_, i) => i + 1);
  const out = [];
  for (const part of String(spec).split(',')) {
    const m = part.trim().match(/^(\d+)\s*-\s*(\d+)$/);
    if (m) { for (let i = Number(m[1]); i <= Number(m[2]); i++) out.push(i); }
    else if (/^\d+$/.test(part.trim())) out.push(Number(part));
    else throw new Error('bad page spec: ' + spec);
  }
  return Array.from(new Set(out)).sort((a, b) => a - b);
}

// Read PNG width/height straight from IHDR (no decode dependency).
function pngSize(buf) {
  if (buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.toString('latin1', 1, 4) !== 'PNG') return null;
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
}

function expectedDims30dpi(session, page) {
  const r = session.pages[page - 1];
  let pw = Math.round(r.width / 1440 * 300);
  let ph = Math.round(r.height / 1440 * 300);
  const MAX_EDGE = 4096;
  if (pw > MAX_EDGE || ph > MAX_EDGE) {
    const k = Math.min(MAX_EDGE / pw, MAX_EDGE / ph);
    pw = Math.max(16, Math.round(pw * k)); ph = Math.max(16, Math.round(ph * k));
  }
  return { width: pw, height: ph };
}

async function runChild(opts) {
  const sc = SCENARIOS[opts.scenario];
  if (!sc) throw new Error('unknown scenario ' + opts.scenario);
  if (!fs.existsSync(sc.file)) throw new Error('missing file: ' + sc.file);
  const { DocSession } = require(path.join(repoRoot, 'src', 'lib', 'doc-service.js'));
  const outdir = path.resolve(opts.outdir);
  // IMPORTANT: never pre-create the outputDir passed to preparePrintImages. The legacy
  // PDF converter.renderImages path does a non-recursive mkdir and an existing directory
  // makes it throw (which would trigger the 200-dpi fallback), unlike real printStart
  // which passes a fresh temp name whose parent exists. Only ensure the parent exists.
  await fsp.rm(outdir, { recursive: true, force: true });
  await fsp.mkdir(path.dirname(outdir), { recursive: true });

  const tInit0 = performance.now();
  const session = new DocSession(sc.file, sc.kind);
  const meta = await session.init();
  const initMs = performance.now() - tInit0;
  let editorWaitMs = 0;
  if (sc.kind === 'docx' && session._editorReady) {
    const t = performance.now();
    try { await session._editorReady; } catch {}
    editorWaitMs = performance.now() - t;
  }
  const pageCount = session.pages.length;
  let pages = parsePageSpec(sc.pages, pageCount);
  if (pages.some(n => n < 1 || n > pageCount)) throw new Error('page spec out of range for ' + opts.scenario);
  const revisionBefore = session.editor ? session.editor.revision : null;
  const hasDocxPdf = !!session.docxPdf;
  const hasFitz = !!session.fitz;

  // ---- cold: first preparePrintImages call in this fresh process ----
  const t0 = performance.now();
  const prepared = await session.preparePrintImages(pages.slice(), outdir);
  const ms = performance.now() - t0;
  const t1 = performance.now();

  const files = [];
  let validationOk = prepared.length === pages.length;
  for (let i = 0; i < prepared.length; i++) {
    const p = prepared[i];
    const file = path.resolve(p.path);
    let st = null; try { st = await fsp.stat(file); } catch {}
    let dims = null; let hdrOk = false;
    if (st) { const b = await fsp.readFile(file); dims = pngSize(b); hdrOk = !!dims; }
    const exp = expectedDims30dpi(session, pages[i]);
    // Legacy DOCX prints: declared 2480x3508 but the actual PNG from editor.render can
    // be 1px shorter (3480x3507); legacy PDF dpi=300 returns 2481x3508 while the twips
    // formula gives 2480x3508. Allow +/-1 for the legacy rounding quirk and record both.
    const dimsOk = !!dims && Math.abs(dims.width - p.width) <= 1 && Math.abs(dims.height - p.height) <= 1;
    const reportDimsOk = !!dims && Math.abs(dims.width - exp.width) <= 2 && Math.abs(dims.height - exp.height) <= 2;
    if (!st || !hdrOk || !dimsOk || !reportDimsOk || p.page !== pages[i]) validationOk = false;
    files.push({ page: p.page, width: p.width, height: p.height, bytes: st ? st.size : 0, pngWidth: dims && dims.width, pngHeight: dims && dims.height,
      expected30dpiWidth: exp.width, expected30dpiHeight: exp.height, widthTwip: p.widthTwip, heightTwip: p.heightTwip,
      dimsOk, dimensionsMatchLegacy300dpi: reportDimsOk, file });
  }

  // ---- warm: second call in the same session (should hit in-session caches) ----
  let warmMs = null;
  if (opts.warm) {
    const outdir2 = outdir.replace(/[\\/]?$/, '') + '-warm';
    await fsp.rm(outdir2, { recursive: true, force: true });
    await fsp.mkdir(path.dirname(outdir2), { recursive: true });
    const w0 = performance.now();
    const prepared2 = await session.preparePrintImages(pages.slice(), outdir2);
    warmMs = performance.now() - w0;
    if (prepared2.length !== pages.length) validationOk = false;
    await fsp.rm(outdir2, { recursive: true, force: true });
  }

  const revisionAfter = session.editor ? session.editor.revision : null;
  const result = {
    scenario: opts.scenario, rep: opts.rep, ms, warmMs, initMs, editorWaitMs,
    pageCount, pages, revisionBefore, revisionAfter, hasDocxPdfBeforePrint: hasDocxPdf, hasFitz,
    validationOk, files,
  };
  try { await session.close(); } catch (e) { result.closeError = String(e && e.message || e); }
  process.stdout.write('\n@@PRINTBENCH@@' + JSON.stringify(result) + '\n');
  // The fitz sidecar keeps a child process + pipes alive; shut it down and exit explicitly
  // so the benchmark child can never linger after printing its result line.
  try { require(path.join(repoRoot, 'src', 'lib', 'fitz-accel.js')).shutdownFitzAccelerator(); } catch {}
  await new Promise((r) => setTimeout(r, 200));
  process.exit(0);
}

function stats(values) {
  const xs = values.filter(v => typeof v === 'number' && Number.isFinite(v)).slice().sort((a, b) => a - b);
  if (!xs.length) return null;
  const n = xs.length; const mean = xs.reduce((a, b) => a + b, 0) / n;
  const median = n % 2 ? xs[(n - 1) / 2] : (xs[n / 2 - 1] + xs[n / 2]) / 2;
  const variance = xs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n > 1 ? n - 1 : 1);
  const r1 = v => Math.round(v * 10) / 10;
  return { n, median: r1(median), min: r1(xs[0]), max: r1(xs[n - 1]), mean: r1(mean), sd: r1(Math.sqrt(variance)), values: xs.map(r1) };
}

function runOne(scenario, rep, opts) {
  return new Promise((resolve, reject) => {
    const outdir = opts.keepImages
      ? path.join(path.resolve(opts.keepImages), scenario, 'rep' + rep)
      : path.join(RUNS, 'print-bench', (opts.label || 'run'), scenario, 'rep' + rep);
    const args = [fileURLToPath(import.meta.url), '--child', '--scenario', scenario, '--rep', String(rep), '--outdir', outdir];
    if (!opts.warm) args.push('--no-warm');
    const env = { ...process.env };
    if (opts.workers) env.ZHIXU_FITZ_WORKERS = String(opts.workers);
    const child = spawn(process.execPath, args, { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    child.stdout.on('data', d => out += d);
    child.stderr.on('data', d => err += d);
    child.on('error', reject);
    child.on('close', code => {
      const line = out.split(/\r?\n/).find(l => l.startsWith('@@PRINTBENCH@@'));
      if (!line) return reject(new Error('child ' + scenario + ' rep ' + rep + ' exit ' + code + ' no result\n' + err.slice(-2000)));
      try { resolve(JSON.parse(line.slice('@@PRINTBENCH@@'.length))); } catch (e) { reject(e); }
    });
  });
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.child) return await runChild(opts);

  if (!opts.label) opts.label = 'run';
  if (opts.scenario === 'all') opts.scenario = Object.keys(SCENARIOS).join(',');
  const names = opts.scenario.split(',').map(s => s.trim()).filter(Boolean);
  for (const n of names) if (!SCENARIOS[n]) throw new Error('unknown scenario ' + n);
  if (!fs.existsSync(SCENARIOS['pdf24-all'].file)) {
    throw new Error('pdf24 sample not found: ' + SCENARIOS['pdf24-all'].file + ' (expected the sibling 排版样本册 folder)');
  }
  await fsp.mkdir(RUNS, { recursive: true });
  const startedAt = new Date().toISOString();
  let gitHead = '', gitStatus = '';
  try { gitHead = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot }).toString().trim(); gitStatus = execFileSync('git', ['status', '--porcelain'], { cwd: repoRoot }).toString().trim(); } catch {}
  const result = {
    label: opts.label, startedAt, finishedAt: null, gitHead, gitStatus,
    host: { platform: process.platform, arch: process.arch, cpus: os.cpus().length, cpuModel: (os.cpus()[0] || {}).model || '', node: process.version, totalMemGB: Math.round(os.totalmem() / 1e9) },
    timingDefinition: 'wall ms from calling DocSession.preparePrintImages(pageNumbers, outDir) until it resolves with all page files; init/open not timed; rep = fresh Node process + fresh DocSession + fresh outdir; warm = immediate 2nd call in same session after cold call.',
    command: 'node tests/perf/print-bench.mjs --label ' + opts.label + ' --reps ' + opts.reps + ' --scenario ' + opts.scenario + (opts.workers ? ' --workers ' + opts.workers : ''),
    scenarios: {}, summary: {},
  };

  for (const name of names) {
    const runs = [];
    for (let rep = 1; rep <= opts.reps; rep++) {
      const r = await runOne(name, rep, opts);
      runs.push(r);
      console.log(name, 'rep', rep, 'cold', Math.round(r.ms), 'ms', 'warm', r.warmMs == null ? '-' : Math.round(r.warmMs), 'ms', 'init', Math.round(r.initMs), 'ms', 'valid', r.validationOk);
    }
    const allValid = runs.every(r => r.validationOk);
    const dims = runs[0].files.map(f => f.width + 'x' + f.height);
    result.scenarios[name] = {
      file: SCENARIOS[name].file, pageSpec: SCENARIOS[name].pages, pageCount: runs[0].pageCount, pages: runs[0].pages,
      dims, allValid, hasDocxPdfBeforePrint: runs[0].hasDocxPdfBeforePrint, hasFitz: runs[0].hasFitz,
      coldMs: stats(runs.map(r => r.ms)), warmMs: stats(runs.map(r => r.warmMs)),
      initMs: stats(runs.map(r => r.initMs)), runs,
    };
    result.summary[name] = { coldMedianMs: result.scenarios[name].coldMs.median, warmMedianMs: result.scenarios[name].warmMs && result.scenarios[name].warmMs.median, allValid };
    console.log('  ->', name, 'cold median', result.scenarios[name].coldMs.median, 'ms', 'sd', result.scenarios[name].coldMs.sd);
  }
  const medians = names.map(n => result.scenarios[n].coldMs.median);
  result.summary.aggregateColdMedianSumMs = Math.round(medians.reduce((a, b) => a + b, 0) * 10) / 10;
  result.finishedAt = new Date().toISOString();
  if (opts.out) {
    await fsp.mkdir(path.dirname(path.resolve(opts.out)), { recursive: true });
    await fsp.writeFile(path.resolve(opts.out), JSON.stringify(result, null, 2));
    console.log('wrote', opts.out);
  }
}

main().catch(e => { console.error(e && e.stack || e); process.exitCode = 1; });
