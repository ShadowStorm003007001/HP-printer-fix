'use strict';

// HP printer fix · 文档会话：DOCX 使用 LibreOffice Writer 内核做保真排版与可撤销编辑；
// PDF 使用同一套 libreoffice-kit 的 PDFium 渲染（只读）。

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { PNG } = require('pngjs');
const { getFitzAccelerator } = require('./fitz-accel');

// 可选性能追踪：设置 ZHIXU_PERF_TRACE=<file> 时记录关键步骤时间戳。
const PERF_TRACE = process.env.ZHIXU_PERF_TRACE || '';
const TRACE_T0 = Date.now();
function trace(...parts) {
  if (!PERF_TRACE) return;
  try { fs.appendFileSync(PERF_TRACE, Date.now() + ' ds ' + parts.join(' ') + '\n'); } catch {}
}

const APP_ROOT = path.resolve(__dirname, '..', '..');
const LOCAL_ENGINE_DIR = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'ZhixuEngine');
const ENGINE_MANIFEST = path.join(LOCAL_ENGINE_DIR, 'package.json');

let enginePromise = null;
let kitPromise = null;

async function ensureEngine() {
  if (enginePromise) return enginePromise;
  enginePromise = (async () => {
    if (fs.existsSync(ENGINE_MANIFEST)) return ENGINE_MANIFEST;
    const src = path.join(APP_ROOT, 'node_modules', '@deepseek-ai', 'libreoffice-kit-win32-x64');
    if (!fs.existsSync(path.join(src, 'package.json'))) {
      throw new Error('未找到内置排版引擎，请先运行 npm install 或 npm run setup。');
    }
    console.log('[HP printer fix] 首次启动：把排版引擎部署到短路径 ' + LOCAL_ENGINE_DIR);
    await fsp.mkdir(path.dirname(LOCAL_ENGINE_DIR), { recursive: true });
    await fsp.cp(src, LOCAL_ENGINE_DIR, { recursive: true, force: true });
    if (!fs.existsSync(ENGINE_MANIFEST)) throw new Error('排版引擎部署失败：缺少 package.json。');
    return ENGINE_MANIFEST;
  })();
  try { return await enginePromise; } catch (e) { enginePromise = null; throw e; }
}

function resolveEnginePackage() { return ENGINE_MANIFEST; }

async function getKit() {
  if (kitPromise) return kitPromise;
  kitPromise = (async () => {
    await ensureEngine();
    const base = path.join(APP_ROOT, 'node_modules', '@deepseek-ai', 'libreoffice-kit', 'lib');
    const editorMod = await import(pathToFileURL(path.join(base, 'editor.js')).href);
    const indexMod = await import(pathToFileURL(path.join(base, 'index.js')).href);
    return { openDocument: editorMod.openDocument, createConverter: indexMod.createConverter };
  })();
  try { return await kitPromise; } catch (e) { kitPromise = null; throw e; }
}

function parseRectangles(text) {
  const out = [];
  for (const part of String(text || '').split(';')) {
    const nums = part.split(',').map(s => Number(s.trim()));
    if (nums.length === 4 && nums.every(n => Number.isFinite(n)) && nums[2] > 0 && nums[3] > 0) {
      out.push({ x: nums[0], y: nums[1], width: nums[2], height: nums[3] });
    }
  }
  return out;
}


// 延迟编辑器代理：打开完成前 revision=0（与全新编辑器一致）、missingFonts=[]；
// 其它任何方法调用都等 openDocument 完成后转发给真实编辑器（透明 Promise 语义）。
function makeDeferredEditor(holder, promise) {
  return new Proxy({}, {
    get(_t, prop) {
      if (prop === 'revision') return holder.ed ? holder.ed.revision : 0;
      if (prop === 'missingFonts') return holder.ed ? (holder.ed.missingFonts || []) : [];
      if (prop === 'then' || typeof prop === 'symbol') return undefined;
      return (...args) => promise.then((ed) => ed[prop](...args));
    },
  });
}

function makeTempName(prefix) {
  return path.join(os.tmpdir(), prefix + '-' + Date.now() + '-' + crypto.randomBytes(4).toString('hex'));
}

class DocSession {
  constructor(filePath, kind) {
    this.path = path.resolve(filePath);
    this.name = path.basename(this.path);
    this.kind = kind;
    this.editor = null;
    this.converter = null;
    this.info = null;
    this.pages = [];
    this.pdfDir = null;
    this.pdfDisplay = null;
    this.missingFonts = [];
    this.pageRenderCache = new Map();
    this.editorPageCache = new Map(); // 仅 editor.render 产物（打印保真 + 回退），绝不与屏幕 MuPDF 位图混用
    this.printPageCache = new Map(); // 300dpi 打印位图缓存（键含 revision，编辑/重开时清空）
    this.closed = false;
    this.fitz = null;            // 可选 PyMuPDF 加速器客户端（不可用则为 null）
    this.docxPdf = null;         // 当前编辑版本对应的 DOCX→PDF 快照（仅用于屏幕显示）
    this.docxPdfRevision = null;
    this.docxPngDir = null;
    this.docxPrefetch = null;    // 批量预热全页位图的 Promise（默认缩放）
    this.docxPageReady = null;   // 流式预取逐页就绪信号：key → { promise, resolve }（就绪即移除）
    this.pdfPageReady = null;    // PDF 流式预取逐页就绪信号：pageNumber → { promise, resolve }
    this.pdfRenderedPages = null; // PDF 流式预览已落盘的页号集合；null = 标准转换器路径（全部就绪）
    this.pdfPrefetch = null;     // PDF 后台预取 Promise
    this.pdfFallback = null;     // PDF 预取失败后回退标准转换器的 Promise（在飞期间新的页面请求都返回 pending）
    this.pdfFallbackFailed = false; // 标准转换器回退也失败：后续单页重试不再反复触发整文档回退
    this.onPageReady = null;     // 逐页就绪通知钩子（主进程转 doc:page-ready 事件，唤醒渲染器轮询）
    this.docxDisplayRebuild = null;   // 编辑后 snapshot→convert→fitz 重建快照的 Promise（防重入）
    this.docxDisplayFailedRev = null; // 该 revision 重建失败过：其余页直接走 editor.render，不反复重试
    this.onMetaUpdated = null;   // 延迟编辑器就绪后元数据（missingFonts 等）变化的通知钩子（主进程推 state）
    this.editorUnavailable = false; // 连标准编辑器回退也失败时，meta.editable 置 false（不再假装可编辑）
  }

  notifyMetaUpdated() {
    try { if (typeof this.onMetaUpdated === 'function') this.onMetaUpdated(); }
    catch (e) { console.error('[HP printer fix] 推送文档元数据通知失败：', e && e.message ? e.message : e); }
  }

  notifyPageReady(pageNumber) {
    try { if (typeof this.onPageReady === 'function') this.onPageReady(pageNumber); }
    catch (e) { console.error('[HP printer fix] 推送页面就绪通知失败：', e && e.message ? e.message : e); }
  }

  // 延迟编辑器（this.editor 是代理）还在后台打开时为 true：调用它的任何方法都会等 openDocument。
  isEditorOpening() { return !!(this._editorHolder && !this._editorHolder.ed); }

  cacheScreenPage(key, buf) {
    if (this.pageRenderCache.has(key)) this.pageRenderCache.delete(key);
    this.pageRenderCache.set(key, buf);
    const limit = Math.max(24, Math.min(160, this.pages.length || 0));
    while (this.pageRenderCache.size > limit) this.pageRenderCache.delete(this.pageRenderCache.keys().next().value);
  }

  // 300dpi 打印位图缓存：重复打印同一版本时省掉重新栅格化；键含 revision，大小有界。
  cachePrintPage(key, buf) {
    if (this.printPageCache.has(key)) this.printPageCache.delete(key);
    this.printPageCache.set(key, buf);
    let total = 0;
    for (const b of this.printPageCache.values()) total += b.length;
    while (this.printPageCache.size > 24 || (this.printPageCache.size > 1 && total > 96 * 1024 * 1024)) {
      const oldest = this.printPageCache.keys().next().value;
      total -= this.printPageCache.get(oldest).length;
      this.printPageCache.delete(oldest);
    }
  }

  async init() {
    const st = await fsp.stat(this.path);
    if (!st.isFile()) throw new Error('不是一个文件：' + this.path);
    if (st.size === 0) throw new Error('文件大小为 0：' + this.path);
    if (this.kind === 'docx') await this.initDocx();
    else if (this.kind === 'pdf') await this.initPdf();
    else throw new Error('只支持 .docx 和 .pdf 文件');
    return this.meta();
  }

  async makeConverter() {
    const kit = await getKit();
    return kit.createConverter({
      resolveEnginePackage,
      timeoutMs: 180000,
      maxInputBytes: 512 * 1024 * 1024,
      maxOutputBytes: 512 * 1024 * 1024,
    });
  }

  async ensureConverter() {
    if (!this.converter) this.converter = await this.makeConverter();
    return this.converter;
  }

  async initDocx() {
    trace('initDocx before fitz');
    // 启动 worker 池预热但先不 await：initDocxFast 会先开始 Writer→PDF 转换，
    // 只在真正需要 fitz.info/render 时才 await 这个 promise，预热与转换并行。
    // 首次打开不再先空等 worker 池启动（报告里 0.59–1.07s）再开始转换。
    const fitzPromise = getFitzAccelerator();
    try {
      const fast = await this.initDocxFast(fitzPromise);
      if (fast) return;
    } catch (e) {
      console.error('[HP printer fix] DOCX 加速初始化失败，回退内置渲染：', e && e.stack ? e.stack : e);
      await this.discardDocxAccel();
    }
    await this.initDocxStandard();
  }

  async initDocxStandard() {
    const kit = await getKit();
    const bytes = await fsp.readFile(this.path);
    this.editor = await kit.openDocument({
      bytes,
      format: 'docx',
      writable: true,
      renderBackend: 'raster',
      options: {
        timeoutMs: 180000,
        resolveEnginePackage,
        maxInputBytes: 512 * 1024 * 1024,
        maxOutputBytes: 512 * 1024 * 1024,
      },
    });
    this.info = await this.editor.getInfo();
    this.pages = parseRectangles(this.info.rectangles);
    if (!this.pages.length) throw new Error('文档没有可显示的页面。');
    this.missingFonts = Array.from(this.editor.missingFonts || []);
    this.editorUnavailable = false;
    await this.applyViewport();
  }

  // 快速路径：先只做 Writer→PDF 转换（不再与编辑器打开争 CPU），随即用 PyMuPDF 直接
  // 从转换出的 PDF 快照渲染屏幕位图，并把文档元数据立刻返回给渲染器。Writer 编辑器
  // （编辑/撤销/打印要用）继续在后台打开：this.editor 是一个延迟代理，任何编辑器调用都会
  // 排到打开完成之后，因此主进程/渲染器无需改动。转换失败则回退原来的 editor.render 路径。
  // fitzPromise 是尚未 await 的 getFitzAccelerator()：转换先跑，避免空等 worker 池预热。
  // 返回 true 表示快速路径已就绪；false 表示调用方应走 initDocxStandard 回退。
  async initDocxFast(fitzPromise) {
    trace('initDocxFast start (deferred editor)');
    const kit = await getKit();
    trace('kit loaded');
    const bytes = await fsp.readFile(this.path);
    trace('bytes read ' + bytes.length);
    const converter = await this.ensureConverter();
    trace('converter ready');
    const pdfPath = makeTempName('zhixu-docx-pdf') + '.pdf';
    trace('start convert (editor deferred)');
    let converted = false;
    try { await converter.convert({ inputPath: this.path, outputPath: pdfPath }); converted = true; }
    catch (e) { console.error('[HP printer fix] DOCX→PDF 转换失败，本会话回退编辑器位图：', e && e.message ? e.message : e); }
    trace('convert awaited, converted=' + converted);
    if (converted) {
      let fitz = null;
      try { fitz = await fitzPromise; } catch (e) { trace('initDocx fitz rejected ' + (e && e.message ? e.message : e)); }
      trace('initDocx after fitz ' + !!fitz);
      if (fitz) {
        this.fitz = fitz;
        try {
          const pinfo = await fitz.info(pdfPath);
          if (pinfo.pageCount > 0 && pinfo.pages && pinfo.pages.length === pinfo.pageCount) {
            // 页面几何先取自 PDF（与编辑器 getInfo().rectangles 的宽高逐位一致，见 perf 文档）；
            // 编辑器稍后打开时再用它自己的 rectangles 覆盖 x/y 偏移并核对页数。
            this.pages = pinfo.pages.map((p) => ({
              x: 0, y: 0,
              width: Math.round(p.width * 96 / 72 * 15),
              height: Math.round(p.height * 96 / 72 * 15),
            }));
            this.docxPdf = { path: pdfPath, pageCount: pinfo.pageCount, pages: pinfo.pages };
            this.docxPdfRevision = 0;
            this.startDeferredEditor(kit, bytes);
            this.startDocxPrefetch();
            trace('docx fast path ready pages=' + pinfo.pageCount);
            return true;
          }
          console.error('[HP printer fix] DOCX→PDF 页数为空，回退编辑器位图：', pinfo.pageCount);
        } catch (e) {
          console.error('[HP printer fix] 读取 DOCX→PDF 页信息失败：', e && e.message ? e.message : e);
        }
      }
    }
    try { await fsp.rm(pdfPath, { force: true }); } catch {}
    return false;
  }

  // 后台打开 Writer 编辑器；this.editor 先替换为延迟代理。打开完成后核对页面几何，
  // 并把 getInfo 的 x/y 偏移（编辑器画布坐标）写回 this.pages；页数/版本不符则丢弃
  // PDF 快照并回退到 editor.render 位图，绝不显示错版。
  startDeferredEditor(kit, bytes) {
    const openP = kit.openDocument({
      bytes,
      format: 'docx',
      writable: true,
      renderBackend: 'raster',
      options: {
        timeoutMs: 180000,
        resolveEnginePackage,
        maxInputBytes: 512 * 1024 * 1024,
        maxOutputBytes: 512 * 1024 * 1024,
      },
    });
    const holder = { ed: null };
    this._editorHolder = holder;
    this.editor = makeDeferredEditor(holder, openP);
    this._editorReady = openP.then(async (ed) => {
      holder.ed = ed;
      if (this.closed) { try { await ed.close(); } catch {} return null; }
      try {
        const info = await ed.getInfo();
        const rects = parseRectangles(info.rectangles);
        if (!rects.length || rects.length !== this.pages.length) {
          throw new Error('编辑器页数 ' + rects.length + ' 与 PDF 页数 ' + this.pages.length + ' 不一致');
        }
        this.info = info;
        this.pages = rects;
        this.missingFonts = Array.from(ed.missingFonts || []);
        await ed.setViewport({
          x: 0, y: 0,
          width: Math.max(1, Math.round(info.width || 1)),
          height: Math.max(1, Math.round(info.height || 1)),
          pixelSize: 96,
          twipSize: 1440,
        });
        if (ed.revision !== this.docxPdfRevision) await this.dropDocxPdf();
        trace('deferred editor ready rev=' + ed.revision + ' pages=' + rects.length);
        // missingFonts 只有编辑器打开后才知道：推给渲染器刷新字体提示条（不递增 docVersion，不重载页面）。
        this.notifyMetaUpdated();
        return ed;
      } catch (e) {
        console.error('[HP printer fix] 延迟编辑器打开后初始化失败，回退标准编辑器路径：', e && e.message ? e.message : e);
        return await this.fallbackFromDeferredEditor(e);
      }
    }).catch(async (e) => {
      console.error('[HP printer fix] 延迟打开编辑器失败，回退标准编辑器路径：', e && e.stack ? e.stack : e);
      return await this.fallbackFromDeferredEditor(e);
    });
    this._editorReady.catch(() => {});
  }

  // 延迟编辑器打开失败（或 getInfo/页数校验失败）时必须真正回退：与基线相同的
  // initDocxStandard 路径会重新打开一个可用的 Writer 编辑器，恢复缺失字体提示、编辑、
  // 保存与打印行为；只丢弃 PDF 快照会把 this.editor 留成一个永远 reject 的代理。
  async fallbackFromDeferredEditor(reason) {
    if (this.closed) return null;
    try {
      try { if (this.editor) await this.editor.close(); } catch {}
      this.editor = null;
      this.info = null;
      this._editorHolder = null;
      await this.dropDocxPdf();
      await this.initDocxStandard();
      trace('deferred editor fallback to standard editor ok pages=' + this.pages.length);
      this.notifyMetaUpdated();
      return this.editor;
    } catch (e) {
      console.error('[HP printer fix] 标准编辑器回退也失败：', e && e.stack ? e.stack : e);
      this.editor = null;
      this.editorUnavailable = true;
      try { this.notifyMetaUpdated(); } catch {}
      return null;
    }
  }

  async discardDocxAccel() {
    try { if (this.editor) await this.editor.close(); } catch {}
    this.editor = null;
    await this.dropDocxPdf();
    try { if (this.converter) await this.converter.dispose(); } catch {}
    this.converter = null;
  }

  async dropDocxPdf() {
    const p = this.docxPdf && this.docxPdf.path;
    this.docxPdf = null;
    this.docxPdfRevision = null;
    if (!p) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      try { await fsp.rm(p, { force: true }); return; }
      catch { await new Promise((r) => setTimeout(r, 120)); }
    }
  }

  async initPdf() {
    const fitz = await getFitzAccelerator();
    if (fitz) {
      try {
        this.fitz = fitz;
        await this.initPdfFast(fitz);
        return;
      } catch (e) {
        console.error('[HP printer fix] PDF 加速渲染失败，回退内置转换器：', e && e.stack ? e.stack : e);
        try { if (this.pdfDir) await fsp.rm(this.pdfDir, { recursive: true, force: true }); } catch {}
        this.pdfDir = null; this.pdfDisplay = null; this.pdfDisplayImages = null;
        this.pdfRenderedPages = null; this.pdfPageReady = null; this.pdfPrefetch = null;
        this.pdfFallback = null; this.pdfFallbackFailed = false;
        this.pages = [];
      }
    }
    await this.initPdfStandard();
  }

  async initPdfFast(fitz) {
    const info = await fitz.info(this.path);
    if (!info.pageCount || !info.pages || info.pages.length !== info.pageCount) throw new Error('PyMuPDF 页信息不完整。');
    this.pdfDir = makeTempName('zhixu-pdf-display');
    await fsp.mkdir(this.pdfDir, { recursive: true });
    this.pages = info.pages.map((p) => ({
      x: 0, y: 0,
      width: Math.round(p.width * 96 / 72 * 15),
      height: Math.round(p.height * 96 / 72 * 15),
    }));
    this.missingFonts = [];
    this.pdfDisplayImages = info.pages.map((p, i) => ({
      index: i, page: i + 1,
      path: 'page-' + String(i + 1).padStart(4, '0') + '.png',
      width: 0, height: 0,
    }));
    // 流式预览：逐页就绪信号。第 1 页在 init 内同步渲染——加速器渲染异常时仍和以前一样
    // 整体抛出，由 initPdf 回退标准转换器；其余页交给 startPdfPrefetch 在后台分块预取。
    this.pdfRenderedPages = new Set();
    this.pdfFallbackFailed = false;
    const ready = new Map();
    for (let n = 1; n <= info.pageCount; n++) {
      let settle;
      const promise = new Promise((r) => { settle = r; });
      ready.set(n, { promise, resolve: (ok) => settle(!!ok) });
    }
    this.pdfPageReady = ready;
    const first = (await fitz.render([{ path: this.path, page: 0, out: path.join(this.pdfDir, this.pdfDisplayImages[0].path), dpi: 200 }]))[0];
    if (!first || !first.ok) throw new Error('PyMuPDF 第 1 页渲染失败：' + ((first && first.error) || 'unknown'));
    this.markPdfPageRendered(1, first);
    this.startPdfPrefetch(fitz, info);
  }

  markPdfPageRendered(pageNumber, res) {
    const im = this.pdfDisplayImages && this.pdfDisplayImages[pageNumber - 1];
    if (im) { if (res && res.width) im.width = res.width; if (res && res.height) im.height = res.height; }
    if (this.pdfRenderedPages) this.pdfRenderedPages.add(pageNumber);
    const w = this.pdfPageReady && this.pdfPageReady.get(pageNumber);
    if (w) { this.pdfPageReady.delete(pageNumber); w.resolve(true); }
    this.notifyPageReady(pageNumber);
  }

  // PDF 流式预览：第 1 页已在 initPdfFast 内单独渲染（首屏快）；其余页分小批交给
  // fitz worker 池：每批至多 min(4, ceil(剩余/4)) 页，让已就绪页的取图/解码与后续
  // 批的渲染重叠（一整批一次交付会让 24 页取图串行压在最后，allLoaded 变慢）。
  // 分批也保持有界、可被 close 中断。每完成一页只唤醒等待该页的调用方；
  // 预取失败则整文档回退标准转换器。
  startPdfPrefetch(fitz, info) {
    const total = info.pageCount;
    const workers = Math.max(1, Math.min(8, Number(fitz.workers) || 2));
    const chunk = Math.max(workers, Math.min(4, Math.ceil(Math.max(0, total - 1) / 4)));
    const ready = this.pdfPageReady;
    const dir = this.pdfDir;
    const run = async () => {
      let next = 1;
      while (next < total) {
        if (this.closed) return;
        const start = next;
        next = Math.min(total, next + chunk);
        const jobs = [];
        for (let i = start; i < next; i++) {
          jobs.push({ path: this.path, page: i, out: path.join(dir, 'page-' + String(i + 1).padStart(4, '0') + '.png'), dpi: 200 });
        }
        let results;
        try { results = await fitz.render(jobs); }
        catch (e) { await this.fallbackPdfFromPrefetch(e); return; }
        if (this.closed) return;
        let bad = null;
        for (let k = 0; k < jobs.length; k++) {
          const r = results && results[k];
          if (r && r.ok) { this.markPdfPageRendered(start + k + 1, r); continue; }
          if (!bad) bad = { page: start + k + 1, error: (r && r.error) || 'unknown' };
        }
        if (bad) { await this.fallbackPdfFromPrefetch(new Error('第 ' + bad.page + ' 页预取失败：' + bad.error)); return; }
      }
      trace('pdf prefetch done ' + total);
    };
    this.pdfPrefetch = run().catch((e) => {
      trace('pdf prefetch failed ' + (e && e.message ? e.message : e));
    }).finally(() => {
      if (ready === this.pdfPageReady) {
        for (const [, w] of ready) w.resolve(false);
        ready.clear();
        this.pdfPageReady = null;
      } else {
        // 标准转换器回退已接管（pdfPageReady 已置 null）：旧的等待者均视为已就绪。
        for (const [, w] of ready) w.resolve(true);
        ready.clear();
      }
      this.pdfPrefetch = null;
    });
  }

  // PDF 流式预取在首页成功后失败（fitz.render 抛错或某页 ok=false）：不能再让其余页
  // 各自单页重试失败就永久报错。这里按 baseline 的语义整文档回退内置转换器：
  // initPdfStandard 会重建 pdfDir/pdfDisplayImages/pdfRenderedPages（全部页就绪）。
  // 期间新的页面请求直接返回 pending（见 renderPagePng 开头的 pdfFallback 守卫），
  // 完成后逐页 notifyPageReady 唤醒等待者，渲染器自动补齐全部页。
  async fallbackPdfFromPrefetch(reason) {
    if (this.closed) return;
    const msg = reason && reason.message ? reason.message : String(reason || 'unknown');
    trace('pdf prefetch failed, fallback to standard converter: ' + msg);
    console.error('[HP printer fix] PDF 流式预取失败，回退内置转换器：', reason && reason.stack ? reason.stack : msg);
    const oldDir = this.pdfDir;
    const fallback = (async () => {
      await this.initPdfStandard();
      if (this.closed) return;
      trace('pdf standard fallback ready pages=' + this.pages.length);
      // 标准转换器路径不再有 pending：逐页唤醒渲染器的轮询等待。
      for (let n = 1; n <= this.pages.length; n++) this.notifyPageReady(n);
    })();
    this.pdfFallback = fallback.catch(() => {});
    try {
      await fallback;
    } catch (e) {
      this.pdfFallbackFailed = true;
      trace('pdf standard fallback failed: ' + (e && e.message ? e.message : e));
      console.error('[HP printer fix] PDF 流式预取失败后回退内置转换器也失败：', e && e.stack ? e.stack : e);
    } finally {
      this.pdfFallback = null;
      if (oldDir) { try { await fsp.rm(oldDir, { recursive: true, force: true }); } catch {} }
    }
  }

  async initPdfStandard() {
    const kit = await getKit();
    this.converter = await kit.createConverter({
      resolveEnginePackage,
      timeoutMs: 180000,
      maxInputBytes: 512 * 1024 * 1024,
      maxOutputBytes: 512 * 1024 * 1024,
    });
    this.pdfDir = makeTempName('zhixu-pdf-display');
    const res = await this.converter.renderImages({
      inputPath: this.path,
      outputDir: this.pdfDir,
      pages: 'all',
      dpi: 200,
      maxPages: 5000,
      maxPixels: 16777216,
      maxDimension: 8192,
    });
    this.pdfDisplay = res;
    const imgs = (res.images || []).slice().sort((a, b) => a.index - b.index);
    this.pages = imgs.map((im) => {
      const r = im.rectangle || {};
      const cssW = Number(r.width) > 0 ? Number(r.width) : Number(im.width) * 96 / 200;
      const cssH = Number(r.height) > 0 ? Number(r.height) : Number(im.height) * 96 / 200;
      return { x: 0, y: 0, width: Math.round(cssW * 15), height: Math.round(cssH * 15) };
    });
    this.pdfDisplayImages = imgs;
    this.missingFonts = Array.from(res.missingFonts || []);
    this.pdfRenderedPages = null;
    this.pdfPageReady = null;
  }

  async applyViewport() {
    if (!this.editor || !this.info) return;
    await this.editor.setViewport({
      x: 0,
      y: 0,
      width: Math.max(1, Math.round(this.info.width || 1)),
      height: Math.max(1, Math.round(this.info.height || 1)),
      pixelSize: 96,
      twipSize: 1440,
    });
  }

  meta() {
    const revision = this.editor ? this.editor.revision : 0;
    return {
      path: this.path,
      name: this.name,
      kind: this.kind,
      editable: this.kind === 'docx' && !this.editorUnavailable,
      pageCount: this.pages.length,
      pages: this.pages.map(p => ({ x: p.x, y: p.y, width: p.width, height: p.height })),
      missingFonts: this.missingFonts.slice(),
      revision,
      pageSizesPx: this.pages.map(p => ({ width: p.width / 15, height: p.height / 15 })),
    };
  }

  async refreshMeta() {
    if (this.editor) {
      this.info = await this.editor.getInfo();
      const next = parseRectangles(this.info.rectangles);
      if (next.length) this.pages = next;
      this.missingFonts = Array.from(this.editor.missingFonts || this.missingFonts);
      await this.applyViewport();
    }
    return this.meta();
  }

  pdfImageFor(pageNumber) {
    // The renderImages manifest has 1-based index AND a page field. Do not use index === page-1:
    // when page exists, that matched the previous page for every page after page 1.
    const list = this.pdfDisplayImages || [];
    return list.find(im => im.page === pageNumber) || list.find(im => im.index === pageNumber) || list[pageNumber - 1] || null;
  }

  async getPdfImageData(pageNumber) {
    const img = this.pdfImageFor(pageNumber);
    if (!img) throw new Error('找不到 PDF 第 ' + pageNumber + ' 页的渲染图。');
    const data = await fsp.readFile(path.resolve(this.pdfDir, img.path));
    return { data, path: path.resolve(this.pdfDir, img.path), width: img.width, height: img.height };
  }

  // 编辑器位图路径（打印保真路径必须使用它，不受 PyMuPDF 加速影响）。
  async renderEditorPagePng(pageNumber, pixelWidth) {
    const r = this.pages[pageNumber - 1];
    if (!r) throw new Error('页码超出范围。');
    let pw = Math.max(16, Math.round(Number(pixelWidth) || 1200));
    let ph = Math.round(pw * r.height / r.width);
    const MAX_EDGE = 4096;
    if (ph > MAX_EDGE) { ph = MAX_EDGE; pw = Math.round(ph * r.width / r.height); }
    if (pw > MAX_EDGE) { pw = MAX_EDGE; ph = Math.round(pw * r.height / r.width); }
    const key = pageNumber + ':' + pw + ':' + ph + ':' + (this.editor.revision);
    const cached = this.editorPageCache.get(key);
    if (cached) return cached;
    const px = await this.editor.render({ x: r.x, y: r.y, width: r.width, height: r.height }, pw, ph);
    const png = new PNG({ width: px.width, height: px.height });
    png.data.set(px.pixels);
    const buf = PNG.sync.write(png);
    if (this.editorPageCache.size > 24) this.editorPageCache.delete(this.editorPageCache.keys().next().value);
    this.editorPageCache.set(key, buf);
    return buf;
  }

  // 打开后立即用 PyMuPDF 进程池并行渲染所有页面（按渲染器默认缩放会用的像素宽度）。
  // 流式预览：分块预取——首批只渲染第 1 页（尽快出首屏），之后每批 workers 页。
  // 每页有独立就绪信号；渲染器请求某页时只等这一页，不再等全文档预取完成。
  startDocxPrefetch() {
    if (!this.docxPdf || !this.fitz) return;
    const rev = this.editor.revision;
    const pdfPath = this.docxPdf.path;
    const jobs = [];
    for (let n = 1; n <= this.pages.length; n++) {
      const r = this.pages[n - 1];
      let pw = Math.round(Math.min(2400, Math.max(800, (r.width / 15) * 1.6)));
      let ph = Math.round(pw * r.height / r.width);
      const MAX_EDGE = 4096;
      if (ph > MAX_EDGE) { ph = MAX_EDGE; pw = Math.round(ph * r.width / r.height); }
      if (pw > MAX_EDGE) { pw = MAX_EDGE; ph = Math.round(pw * r.height / r.width); }
      const key = n + ':' + pw + ':' + ph + ':' + rev;
      if (this.pageRenderCache.has(key)) continue;
      jobs.push({ n, pw, ph, key });
    }
    if (!jobs.length) return;
    const ready = new Map();
    for (const j of jobs) {
      let settle;
      const promise = new Promise((r) => { settle = r; });
      ready.set(j.key, { promise, resolve: (ok) => settle(!!ok) });
    }
    this.docxPageReady = ready;
    const settleKey = (k, ok, n) => { const w = ready.get(k); if (w) { ready.delete(k); w.resolve(ok); if (ok) this.notifyPageReady(n); } };
    const run = async () => {
      if (this.closed) return;
      if (!this.docxPngDir) { this.docxPngDir = makeTempName('zhixu-docx-display'); await fsp.mkdir(this.docxPngDir, { recursive: true }); }
      // 第 1 页单独先渲染（首屏快）；其余页与 PDF 一样分小批（chunked）交给 worker 池，
      // 让已就绪页的取图与后续批的渲染重叠，避免最后一整批才交付导致的 allLoaded 回退。
      const workers = Math.max(1, Math.min(8, Number(this.fitz.workers) || 2));
      const chunk = Math.max(workers, Math.min(4, Math.ceil(Math.max(0, jobs.length - 1) / 4)));
      let next = 0;
      let cached = 0;
      while (next < jobs.length) {
        if (this.closed || !this.editor || this.editor.revision !== rev || !this.docxPdf || this.docxPdf.path !== pdfPath) return;
        const take = next === 0 ? 1 : Math.min(chunk, jobs.length - next);
        const batch = jobs.slice(next, next + take);
        next += take;
        let results;
        try {
          results = await this.fitz.render(batch.map(j => ({
            path: pdfPath, page: j.n - 1,
            out: path.join(this.docxPngDir, 'page-' + j.n + '-' + j.pw + '.png'), width: j.pw, height: j.ph,
          })));
        } catch (e) {
          trace('docx prefetch failed ' + (e && e.message ? e.message : e));
          return;
        }
        if (this.closed || !this.editor || this.editor.revision !== rev || !this.docxPdf || this.docxPdf.path !== pdfPath) return;
        for (let i = 0; i < batch.length; i++) {
          const res = results[i];
          if (!res || !res.ok) continue;
          try {
            const buf = await fsp.readFile(res.file);
            this.cacheScreenPage(batch[i].key, buf);
            settleKey(batch[i].key, true, batch[i].n);
            cached++;
          } catch (e) { trace('docx prefetch read failed ' + (e && e.message ? e.message : e)); }
        }
      }
      trace('docx prefetch cached ' + cached + '/' + jobs.length);
    };
    this.docxPrefetch = run().catch((e) => {
      trace('docx prefetch failed ' + (e && e.message ? e.message : e));
    }).finally(() => {
      for (const [, w] of ready) w.resolve(false);
      ready.clear();
      if (this.docxPageReady === ready) this.docxPageReady = null;
      this.docxPrefetch = null;
    });
  }

  async renderDocxPageWithFitz(pageNumber, pw, ph) {
    if (!this.docxPngDir) {
      this.docxPngDir = makeTempName('zhixu-docx-display');
      await fsp.mkdir(this.docxPngDir, { recursive: true });
    }
    const out = path.join(this.docxPngDir, 'page-' + pageNumber + '-' + pw + '.png');
    const results = await this.fitz.render([{ path: this.docxPdf.path, page: pageNumber - 1, out, width: pw, height: ph }]);
    trace('fitz.render returned', pageNumber);
    const r = results[0];
    if (!r || !r.ok) throw new Error((r && r.error) || 'PyMuPDF 渲染失败');
    return fsp.readFile(out);
  }

  // 延迟编辑器打开失败并回退标准编辑器期间，this.editor 会短暂为 null。并发的
  // doc:render-page 必须等回退完成，不能把 TypeError 抛给渲染器（否则会永远停在占位）。
  async waitForEditor() {
    if (this.editor) return this.editor;
    if (this.closed) throw new Error('文档会话已关闭。');
    if (this._editorReady) { try { await this._editorReady; } catch {} }
    if (this.closed) throw new Error('文档会话已关闭。');
    if (!this.editor) throw new Error('编辑器尚未就绪。');
    return this.editor;
  }

  // 编辑/撤销/改色后 editor.revision 与 docxPdfRevision 失配：旧实现退回 editor.render
  // （约 2.4 秒/页，5 页 ~12 秒）。这里复用打开时的快路径：导出当前 DOCX 快照 → 转 PDF
  // → PyMuPDF 预渲染。成功后 this.docxPdf 对应新 revision 并把整页位图灌进 pageRenderCache。
  // 任何失败都返回 false，由调用方退回 editor.render（正确性不变，只是变慢）。
  async refreshDocxDisplayPdf() {
    if (this.kind !== 'docx' || !this.fitz || this.closed) return false;
    const ed = await this.waitForEditor();
    const rev = ed.revision;
    if (this.docxPdf && this.docxPdfRevision === rev) return true;
    if (this.docxDisplayFailedRev === rev) return false;
    if (this.docxDisplayRebuild) {
      try { return await this.docxDisplayRebuild; } catch { return false; }
    }
    const build = (async () => {
      const snapshotDocx = makeTempName('zhixu-docx-rebuild') + '.docx';
      const newPdf = makeTempName('zhixu-docx-rebuild') + '.pdf';
      try {
        // 等旧快照的预热结束：新快照会复用同一个 docxPngDir 输出文件名。
        if (this.docxPrefetch) { try { await this.docxPrefetch; } catch {} }
        if (this.closed || this.editor.revision !== rev) return false;
        const snap = await ed.exportSnapshot();
        if (this.closed || this.editor.revision !== rev) return false;
        await fsp.writeFile(snapshotDocx, Buffer.from(snap.bytes));
        const converter = await this.ensureConverter();
        await converter.convert({ inputPath: snapshotDocx, outputPath: newPdf });
        if (this.closed || this.editor.revision !== rev) { try { await fsp.rm(newPdf, { force: true }); } catch {} return false; }
        const pinfo = await this.fitz.info(newPdf);
        if (!pinfo.pageCount || pinfo.pageCount !== this.pages.length) {
          throw new Error('重建快照页数 ' + pinfo.pageCount + ' 与当前文档页数 ' + this.pages.length + ' 不一致');
        }
        if (this.closed || this.editor.revision !== rev) { try { await fsp.rm(newPdf, { force: true }); } catch {} return false; }
        const prev = this.docxPdf && this.docxPdf.path;
        this.docxPdf = { path: newPdf, pageCount: pinfo.pageCount, pages: pinfo.pages };
        this.docxPdfRevision = rev;
        this.docxDisplayFailedRev = null;
        this.pageRenderCache.clear();
        if (prev && prev !== newPdf) { try { await fsp.rm(prev, { force: true }); } catch {} }
        this.startDocxPrefetch();
        trace('docx display rebuild ready rev=' + rev + ' pages=' + pinfo.pageCount);
        return true;
      } catch (e) {
        console.error('[HP printer fix] 编辑后 DOCX 显示快照重建失败，回退编辑器位图：', e && e.message ? e.message : e);
        this.docxDisplayFailedRev = rev;
        try { await fsp.rm(newPdf, { force: true }); } catch {}
        return false;
      } finally {
        try { await fsp.rm(snapshotDocx, { force: true }); } catch {}
      }
    })();
    this.docxDisplayRebuild = build;
    try { return await build; } finally { if (this.docxDisplayRebuild === build) this.docxDisplayRebuild = null; }
  }

  // 用于屏幕显示的位图。返回 PNG Buffer；尺寸由调用方按缩放/清晰度给出。
  // 流式预览：options.wait === false 时，若目标页仍由后台预取负责，就立即返回 null
  // （主进程回 { pending: true } 让渲染器稍后重试），不 await、不占住 IPC 队列。
  async renderPagePng(pageNumber, pixelWidth, options) {
    const wait = !options || options.wait !== false;
    if (this.kind === 'pdf') {
      // 整文档回退标准转换器在飞时，任何页面请求都只能算 pending，不能读取半初始化状态。
      if (this.pdfFallback) {
        if (!wait) return null;
        await this.pdfFallback;
      }
      let img = this.pdfImageFor(pageNumber);
      if (!img) throw new Error('页码超出范围。');
      if (this.pdfRenderedPages && !this.pdfRenderedPages.has(pageNumber)) {
        const pending = this.pdfPageReady && this.pdfPageReady.get(pageNumber);
        if (pending) {
          if (!wait) return null;
          await pending.promise;
          // 等待期间可能发生了整文档回退（pdfDisplayImages/pdfDir 已换新），必须重新取图。
          img = this.pdfImageFor(pageNumber);
          if (!img) throw new Error('页码超出范围。');
        }
        if (this.pdfRenderedPages && !this.pdfRenderedPages.has(pageNumber)) {
          // 该页预取失败，或预取已结束但仍缺页：先单页重试一次。
          let res = null;
          try {
            res = (await this.fitz.render([{ path: this.path, page: pageNumber - 1, out: path.resolve(this.pdfDir, img.path), dpi: 200 }]))[0];
          } catch (e) { console.error('[HP printer fix] PDF 单页补渲染失败：', e && e.message ? e.message : e); }
          if (!res || !res.ok) {
            // 单页重试也失败：必须整文档回退标准转换器，不能让其余页永久“无法显示此页”。
            const errorText = '第 ' + pageNumber + ' 页渲染失败：' + ((res && res.error) || 'unknown');
            if (this.pdfFallbackFailed) throw new Error(errorText);
            await this.fallbackPdfFromPrefetch(new Error(errorText));
            img = this.pdfImageFor(pageNumber);
            if (!img) throw new Error('页码超出范围。');
            if (this.pdfRenderedPages && !this.pdfRenderedPages.has(pageNumber)) throw new Error(errorText);
            return fsp.readFile(path.resolve(this.pdfDir, img.path));
          }
          this.markPdfPageRendered(pageNumber, res);
        }
      }
      return fsp.readFile(path.resolve(this.pdfDir, img.path));
    }
    if (!this.editor) await this.waitForEditor();
    const r = this.pages[pageNumber - 1];
    if (!r) throw new Error('页码超出范围。');
    let pw = Math.max(16, Math.round(Number(pixelWidth) || 1200));
    let ph = Math.round(pw * r.height / r.width);
    const MAX_EDGE = 4096;
    if (ph > MAX_EDGE) { ph = MAX_EDGE; pw = Math.round(ph * r.width / r.height); }
    if (pw > MAX_EDGE) { pw = MAX_EDGE; ph = Math.round(pw * r.height / r.width); }
    const key = pageNumber + ':' + pw + ':' + ph + ':' + (this.editor.revision);
    const cached = this.pageRenderCache.get(key);
    if (cached) return cached;
    // 只等这一页的预取信号；不再整份 await this.docxPrefetch（老实现要等所有页）。
    const pendingPage = this.docxPageReady && this.docxPageReady.get(key);
    if (pendingPage) {
      if (!wait) return null;
      try { await pendingPage.promise; } catch {}
      const hit = this.pageRenderCache.get(key);
      if (hit) return hit;
    }
    if (this.closed || !this.editor) throw new Error('文档会话已关闭。');

    if (this.fitz && this.kind === 'docx' && (!this.docxPdf || this.editor.revision !== this.docxPdfRevision)) {
      // 编辑/撤销/改色后：先尝试用当前 revision 的快照重建 docxPdf（见 refreshDocxDisplayPdf）。
      let rebuilt = false;
      try { rebuilt = await this.refreshDocxDisplayPdf(); } catch (e) { console.error('[HP printer fix] 重建编辑后显示快照异常：', e && e.message ? e.message : e); }
      if (rebuilt) {
        const pendingAfterRebuild = this.docxPageReady && this.docxPageReady.get(key);
        if (pendingAfterRebuild) {
          if (!wait) return null;
          try { await pendingAfterRebuild.promise; } catch {}
        }
        const hit = this.pageRenderCache.get(key);
        if (hit) return hit;
        if (this.closed) throw new Error('文档会话已关闭。');
      }
    }

    if (this.docxPdf) {
      if (this.editor.revision !== this.docxPdfRevision) {
        // 文档被编辑/撤销/改色后 revision 变化：旧 PDF 快照立即作废，绝不显示旧版。
        await this.dropDocxPdf();
      } else {
        try {
          trace('fitz render page start', pageNumber, pw);
          const buf = await this.renderDocxPageWithFitz(pageNumber, pw, ph);
          trace('fitz render page done', pageNumber, buf.length);
          this.cacheScreenPage(key, buf);
          return buf;
        } catch (e) {
          console.error('[HP printer fix] PyMuPDF 页面渲染失败，回退编辑器位图：', e && e.message ? e.message : e);
        }
      }
    }
    return this.renderEditorPagePng(pageNumber, pixelWidth);
  }

  // 颜色等通过 HTML 粘贴完成的修改会让 Writer 的选区状态失效；用刚导出的快照重开编辑器。
  async reopenDocxBytes(bytes) {
    if (this.kind !== 'docx') throw new Error('只有 DOCX 可以重新打开编辑会话。');
    const kit = await getKit();
    if (this.editor) { try { await this.editor.close(); } catch {} }
    this.editor = null;
    await this.dropDocxPdf();
    this.docxDisplayFailedRev = null; // 新编辑器 revision 会从 0 重新开始
    this.editor = await kit.openDocument({
      bytes, format: 'docx', writable: true, renderBackend: 'raster',
      options: {
        timeoutMs: 180000,
        resolveEnginePackage,
        maxInputBytes: 512 * 1024 * 1024,
        maxOutputBytes: 512 * 1024 * 1024,
      },
    });
    this.info = await this.editor.getInfo();
    const next = parseRectangles(this.info.rectangles);
    if (next.length) this.pages = next;
    this.missingFonts = Array.from(this.editor.missingFonts || this.missingFonts);
    this.pageRenderCache.clear();
    this.editorPageCache.clear();
    this.printPageCache.clear();
    await this.applyViewport();
    return this.meta();
  }

  async getSelection() {
    if (!this.editor) return { text: '', html: '' };
    const text = await this.editor.getSelection('text/plain;charset=utf-8');
    const html = await this.editor.getSelection('text/html');
    return { text: text || '', html: html || '' };
  }

  async close() {
    this.closed = true;
    // 在飞的 prefetch 可能还会写 docxPngDir：先等它收尾（最多 2 秒），再删目录。
    if (this.docxPrefetch) { try { await Promise.race([this.docxPrefetch, new Promise((r) => setTimeout(r, 2000))]); } catch {} }
    if (this.docxDisplayRebuild) { try { await Promise.race([this.docxDisplayRebuild, new Promise((r) => setTimeout(r, 2000))]); } catch {} }
    // PDF 预取也可能还在写 pdfDir：同样最多等 2 秒再删目录（不阻塞关闭）。
    if (this.pdfPrefetch) { try { await Promise.race([this.pdfPrefetch, new Promise((r) => setTimeout(r, 2000))]); } catch {} }
    // 预取失败触发的标准转换器回退也可能还在飞：同样最多等 2 秒再删目录。
    if (this.pdfFallback) { try { await Promise.race([this.pdfFallback, new Promise((r) => setTimeout(r, 2000))]); } catch {} }
    try { if (this.editor) await this.editor.close(); } catch (e) { console.error('[HP printer fix] 关闭编辑会话失败：', e.message); }
    this.editor = null;
    await this.dropDocxPdf();
    if (this.docxPngDir) { try { await fsp.rm(this.docxPngDir, { recursive: true, force: true }); } catch {} this.docxPngDir = null; }
    try { if (this.converter) await this.converter.dispose(); } catch (e) { console.error('[HP printer fix] 关闭 PDF 转换器失败：', e.message); }
    this.converter = null;
    if (this.pdfDir) { try { await fsp.rm(this.pdfDir, { recursive: true, force: true }); } catch {} this.pdfDir = null; }
  }

  // 为打印生成高分辨率位图。返回 [{page, path, width, height, widthTwip, heightTwip}]
  // 可选 PyMuPDF 加速：PDF 直接 300dpi 栅格化；DOCX 用当前版本 PDF 快照栅格化。
  // 任何一步失败都回退到原来的转换器/编辑器位图路径（与旧输出一致）。
  async preparePrintImages(pageNumbers, outDir) {
    if (this.fitz && this.kind === 'pdf') {
      try {
        return await this.preparePrintImagesPdfFitz(pageNumbers, outDir);
      } catch (e) {
        console.error('[HP printer fix] PyMuPDF PDF 打印位图失败，回退内置转换器：', e && e.message ? e.message : e);
        // 原 PDF 转换器要求输出目录不存在（内部只做单层 mkdir）：先清掉本次的半成品再回退。
        try { await fsp.rm(outDir, { recursive: true, force: true }); } catch {}
      }
    } else if (this.fitz && this.kind === 'docx') {
      try {
        return await this.preparePrintImagesDocxFitz(pageNumbers, outDir);
      } catch (e) {
        console.error('[HP printer fix] PyMuPDF DOCX 打印位图失败，回退编辑器位图：', e && e.message ? e.message : e);
      }
    }
    return await this.preparePrintImagesLegacy(pageNumbers, outDir);
  }

  async preparePrintImagesPdfFitz(pageNumbers, outDir) {
    const info = await this.fitz.info(this.path);
    const jobs = [];
    for (const page of pageNumbers) {
      if (!this.pages[page - 1]) throw new Error('页码超出范围：' + page);
      // 与原转换器相同的 300dpi 像素上限：超限就抛错走回退（回退路径会按 200dpi 再试）。
      const pt = info.pages && info.pages[page - 1];
      if (pt) {
        const w = Math.ceil(pt.width / 72 * 300), h = Math.ceil(pt.height / 72 * 300);
        if (w * h > 16777216 || w > 8192 || h > 8192) throw new Error('PDF 第 ' + page + ' 页 300dpi 位图超过像素上限。');
      }
      jobs.push({ path: this.path, page: page - 1, out: path.join(outDir, 'pdf-print-' + page + '.png'), dpi: 300 });
    }
    await fsp.mkdir(outDir, { recursive: true });
    const results = await this.fitz.render(jobs);
    if (!Array.isArray(results) || results.length !== jobs.length) throw new Error('PyMuPDF 打印位图返回数量不符。');
    const out = [];
    for (let i = 0; i < jobs.length; i++) {
      const r = results[i];
      if (!r || !r.ok) throw new Error('PyMuPDF 第 ' + pageNumbers[i] + ' 页打印位图生成失败：' + ((r && r.error) || 'unknown'));
      const p = this.pages[pageNumbers[i] - 1];
      out.push({ page: pageNumbers[i], path: r.file || jobs[i].out, width: r.width, height: r.height, widthTwip: p.width, heightTwip: p.height });
    }
    return out;
  }

  async preparePrintImagesDocxFitz(pageNumbers, outDir) {
    await this.waitForEditor();
    if (this.closed) throw new Error('文档会话已关闭。');
    const rev = this.editor.revision;
    let pdfPath;
    if (this.docxPdf && this.docxPdfRevision === rev) {
      if (!fs.existsSync(this.docxPdf.path)) throw new Error('DOCX 的 PDF 快照文件不存在。');
      pdfPath = this.docxPdf.path;
    } else {
      // 编辑/撤销/改色后 docxPdf 已作废：从编辑器当前状态导出 DOCX 快照，再转成 PDF 打印。
      await fsp.mkdir(outDir, { recursive: true });
      const snap = await this.editor.exportSnapshot();
      const snapshotDocx = path.join(outDir, 'print-snapshot.docx');
      pdfPath = path.join(outDir, 'print-snapshot.pdf');
      await fsp.writeFile(snapshotDocx, Buffer.from(snap.bytes));
      const converter = await this.ensureConverter();
      await converter.convert({ inputPath: snapshotDocx, outputPath: pdfPath });
    }

    const info = await this.fitz.info(pdfPath);
    if (!info.pageCount || info.pageCount !== this.pages.length) {
      throw new Error('打印快照页数 ' + info.pageCount + ' 与文档页数 ' + this.pages.length + ' 不一致。');
    }

    const MAX_EDGE = 4096;
    const items = [];
    for (const page of pageNumbers) {
      const r = this.pages[page - 1];
      if (!r) throw new Error('页码超出范围：' + page);
      // 与旧 DOCX 打印路径完全相同的取整：声明尺寸按 twip*300/1440，
      // 实际像素尺寸再按 renderEditorPagePng 的宽高比公式重算（旧输出高 3507 而非 3508）。
      let pw = Math.round(r.width / 1440 * 300);
      let phDecl = Math.round(r.height / 1440 * 300);
      if (pw > MAX_EDGE || phDecl > MAX_EDGE) {
        const k = Math.min(MAX_EDGE / pw, MAX_EDGE / phDecl);
        pw = Math.max(16, Math.round(pw * k)); phDecl = Math.max(16, Math.round(phDecl * k));
      }
      if (pw < 16) pw = 16;
      let ph = Math.round(pw * r.height / r.width);
      if (ph > MAX_EDGE) { ph = MAX_EDGE; pw = Math.round(ph * r.width / r.height); }
      if (pw > MAX_EDGE) { pw = MAX_EDGE; ph = Math.round(pw * r.height / r.width); }
      items.push({ page, r, pw, ph, phDecl, file: path.join(outDir, 'docx-page-' + page + '.png'), key: page + ':' + pw + ':' + ph + ':' + rev });
    }

    await fsp.mkdir(outDir, { recursive: true });
    const jobs = [];
    for (const it of items) {
      const hit = this.printPageCache.get(it.key);
      if (hit) await fsp.writeFile(it.file, hit);
      else jobs.push(it);
    }
    if (jobs.length) {
      const results = await this.fitz.render(jobs.map(it => ({ path: pdfPath, page: it.page - 1, out: it.file, width: it.pw, height: it.ph })));
      if (!Array.isArray(results) || results.length !== jobs.length) throw new Error('PyMuPDF 打印位图返回数量不符。');
      for (let i = 0; i < jobs.length; i++) {
        const r = results[i], it = jobs[i];
        if (!r || !r.ok) throw new Error('PyMuPDF 第 ' + it.page + ' 页打印位图生成失败：' + ((r && r.error) || 'unknown'));
        if (r.width !== it.pw || r.height !== it.ph) throw new Error('PyMuPDF 打印位图尺寸不符：' + r.width + 'x' + r.height + ' ≠ ' + it.pw + 'x' + it.ph);
        const buf = await fsp.readFile(r.file || it.file);
        this.cachePrintPage(it.key, buf);
      }
    }
    return items.map(it => ({ page: it.page, path: it.file, width: it.pw, height: it.phDecl, widthTwip: it.r.width, heightTwip: it.r.height }));
  }

  // 旧打印路径（无 PyMuPDF 时的回退；也是未加速前的原始实现）。
  async preparePrintImagesLegacy(pageNumbers, outDir) {
    const result = [];
    if (this.kind === 'pdf') {
      if (!this.converter) await this.ensureConverter();
      let res;
      let actualOut = null;
      try {
        res = await this.converter.renderImages({
          inputPath: this.path,
          outputDir: outDir,
          pages: pageNumbers.slice(),
          dpi: 300,
          maxPages: 5000,
          maxPixels: 16777216,
          maxDimension: 8192,
        });
        actualOut = outDir;
      } catch (e) {
        // 极端大页面在 300dpi 下可能超过单张像素上限，按 200dpi 再试一次。
        actualOut = makeTempName('zhixu-pdf-print');
        res = await this.converter.renderImages({
          inputPath: this.path,
          outputDir: actualOut,
          pages: pageNumbers.slice(),
          dpi: 200,
          maxPages: 5000,
          maxPixels: 16777216,
          maxDimension: 8192,
        });
      }
      const imgs = res.images || [];
      for (let i = 0; i < pageNumbers.length; i++) {
        const page = pageNumbers[i];
        const img = imgs.find(im => im.page === page) || imgs[i];
        if (!img) throw new Error('PDF 第 ' + page + ' 页打印位图生成失败。');
        const file = path.isAbsolute(img.path) ? img.path : path.resolve(actualOut, img.path);
        if (!fs.existsSync(file)) throw new Error('PDF 打印位图找不到：' + file);
        result.push({ page, path: file, width: img.width, height: img.height, widthTwip: this.pages[page - 1].width, heightTwip: this.pages[page - 1].height });
      }
      return result;
    }
    await fsp.mkdir(outDir, { recursive: true });
    for (const page of pageNumbers) {
      const r = this.pages[page - 1];
      if (!r) throw new Error('页码超出范围：' + page);
      let pw = Math.round(r.width / 1440 * 300);
      let ph = Math.round(r.height / 1440 * 300);
      const MAX_EDGE = 4096;
      if (pw > MAX_EDGE || ph > MAX_EDGE) {
        const k = Math.min(MAX_EDGE / pw, MAX_EDGE / ph);
        pw = Math.max(16, Math.round(pw * k)); ph = Math.max(16, Math.round(ph * k));
      }
      const buf = await this.renderEditorPagePng(page, pw);
      const file = path.join(outDir, 'docx-page-' + page + '.png');
      await fsp.writeFile(file, buf);
      result.push({ page, path: file, width: pw, height: ph, widthTwip: r.width, heightTwip: r.height });
    }
    return result;
  }
}

function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// 把 getSelection('text/html') 的正文改造成整段/多段保留字体信息、仅增加颜色的 HTML。
function buildColoredSelectionHtml(html, color) {
  const m = String(html || '').match(/<body[^>]*>([\s\S]*)<\/body>/i);
  let body = (m ? m[1] : html || '').trim();
  if (!body) return null;
  // LO 的 font-face 是 "Microsoft YaHei, serif"。原样回贴会把 "Arial;serif" 写进 OOXML 字体名，
  // 所以只保留首选字体名。
  body = body.replace(/face=(["'])([^"']+)\1/gi, (all, q, face) => 'face="' + face.split(',')[0].trim().replace(/"/g, '') + '"');
  const count = (body.match(/<p\b/gi) || []).length;
  if (count === 1) {
    let inner = body.replace(/^<p[^>]*>/i, '').replace(/<\/p>\s*$/i, '');
    return '<html><body><span style="color:' + color + '">' + inner + '</span></body></html>';
  }
  if (count > 1) {
    const spanned = body.replace(/(<p\b[^>]*>)([\s\S]*?)(<\/p>)/gi, (all, a, inner, c) => a + '<span style="color:' + color + '">' + inner + '</span>' + c);
    return '<html><body>' + spanned + '</body></html>';
  }
  return '<html><body><span style="color:' + color + '">' + body + '</span></body></html>';
}

function buildColoredTextHtml(text, color) {
  return '<html><body><span style="color:' + color + '">' + escapeHtml(text) + '</span></body></html>';
}

module.exports = {
  DocSession,
  ensureEngine,
  getKit,
  buildColoredSelectionHtml,
  buildColoredTextHtml,
  makeTempName,
};
