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

  async initDocx() {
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
    await this.applyViewport();
  }

  async initPdf() {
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
      editable: this.kind === 'docx',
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

  // 用于屏幕显示的位图。返回 PNG Buffer；尺寸由调用方按缩放/清晰度给出。
  async renderPagePng(pageNumber, pixelWidth) {
    if (this.kind === 'pdf') {
      const img = this.pdfImageFor(pageNumber);
      if (!img) throw new Error('页码超出范围。');
      return fsp.readFile(path.resolve(this.pdfDir, img.path));
    }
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
    const px = await this.editor.render({ x: r.x, y: r.y, width: r.width, height: r.height }, pw, ph);
    const png = new PNG({ width: px.width, height: px.height });
    png.data.set(px.pixels);
    const buf = PNG.sync.write(png);
    if (this.pageRenderCache.size > 24) this.pageRenderCache.clear();
    this.pageRenderCache.set(key, buf);
    return buf;
  }

  // 颜色等通过 HTML 粘贴完成的修改会让 Writer 的选区状态失效；用刚导出的快照重开编辑器。
  async reopenDocxBytes(bytes) {
    if (this.kind !== 'docx') throw new Error('只有 DOCX 可以重新打开编辑会话。');
    const kit = await getKit();
    if (this.editor) { try { await this.editor.close(); } catch {} }
    this.editor = null;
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
    try { if (this.editor) await this.editor.close(); } catch (e) { console.error('[HP printer fix] 关闭编辑会话失败：', e.message); }
    this.editor = null;
    try { if (this.converter) await this.converter.dispose(); } catch (e) { console.error('[HP printer fix] 关闭 PDF 转换器失败：', e.message); }
    this.converter = null;
    if (this.pdfDir) { try { await fsp.rm(this.pdfDir, { recursive: true, force: true }); } catch {} this.pdfDir = null; }
  }

  // 为打印生成高分辨率位图。返回 [{page, path, width, height, widthTwip, heightTwip}]
  async preparePrintImages(pageNumbers, outDir) {
    const result = [];
    if (this.kind === 'pdf') {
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
      const buf = await this.renderPagePng(page, pw);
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
