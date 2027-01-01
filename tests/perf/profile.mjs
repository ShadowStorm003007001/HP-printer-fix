#!/usr/bin/env node
// Node-side profiling for the DOCX render pipeline (no Electron, no window).
// Usage: node tests/perf/profile.mjs --file <docx> [--backend raster|auto|ganesh] [--pages 5]
// It times: kit import, openDocument, getInfo, setViewport, editor.render per page,
// and several ways to encode the returned RGBA pixels as PNG.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import zlib from 'node:zlib';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..');
const { getKit } = require(path.join(repoRoot, 'src', 'lib', 'doc-service.js'));

const args = process.argv.slice(2);
let file = null, backend = 'raster', limitPages = 0, encodeOnly = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--file') file = path.resolve(args[++i]);
  else if (args[i] === '--backend') backend = args[++i];
  else if (args[i] === '--pages') limitPages = Number(args[++i]);
}
if (!file) throw new Error('need --file');
const ENGINE = path.join(process.env.LOCALAPPDATA || path.join(process.env.USERPROFILE, 'AppData', 'Local'), 'ZhixuEngine', 'package.json');
const resolveEnginePackage = () => ENGINE;

const t = () => performance.now();
function ms(a) { return Math.round((performance.now() - a) * 10) / 10; }

// ---- fast PNG encoder: filter 0 scanlines + native zlib deflate ----
const CRC_TABLE = (() => { const a = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1); a[n] = c >>> 0; } return a; })();
function crc32(buf) { let c = 0xFFFFFFFF; for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
function chunk(type, data) { const b = Buffer.allocUnsafe(12 + data.length); b.writeUInt32BE(data.length, 0); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(crc32(b.subarray(4, 8 + data.length)), 8 + data.length); return b; }
function fastPng(pixels, w, h, level = 1) {
  const stride = w * 4;
  const raw = Buffer.allocUnsafe((stride + 1) * h);
  const src = Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength);
  for (let y = 0; y < h; y++) { raw[y * (stride + 1)] = 0; src.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level });
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

const kit = await getKit();
let tt = t();
const bytes = readFileSync(file);
console.log(JSON.stringify({ file: path.basename(file), backend, bytes: bytes.length }));
const editor = await kit.openDocument({
  bytes, format: 'docx', writable: true, renderBackend: backend,
  options: { timeoutMs: 180000, resolveEnginePackage, maxInputBytes: 512 * 1024 * 1024, maxOutputBytes: 512 * 1024 * 1024 },
});
console.log('openDocument ms', ms(tt));
tt = t(); const info = await editor.getInfo(); console.log('getInfo ms', ms(tt), 'renderBackend', info.renderBackend);
const pages = [];
for (const part of String(info.rectangles || '').split(';')) { const n = part.split(',').map(Number); if (n.length === 4 && n[2] > 0 && n[3] > 0) pages.push({ x: n[0], y: n[1], width: n[2], height: n[3] }); }
console.log('pages', pages.length, 'size twip', pages.map(p => p.width + 'x' + p.height).join(' '));
tt = t();
await editor.setViewport({ x: 0, y: 0, width: Math.max(1, Math.round(info.width || 1)), height: Math.max(1, Math.round(info.height || 1)), pixelSize: 96, twipSize: 1440 });
console.log('setViewport ms', ms(tt));

const nPages = limitPages > 0 ? Math.min(limitPages, pages.length) : pages.length;
const renders = [];
for (let i = 0; i < nPages; i++) {
  const r = pages[i];
  const pw = Math.round((r.width / 15) * 1.6);
  const ph = Math.round(pw * r.height / r.width);
  tt = t(); const px = await editor.render({ x: r.x, y: r.y, width: r.width, height: r.height }, pw, ph); const rms = ms(tt);
  renders.push({ i: i + 1, pw, ph, rms, bytes: px.pixels.byteLength, width: px.width, height: px.height });
  console.log('render page', i + 1, pw + 'x' + ph, 'ms', rms, 'pixels', px.pixels.byteLength);
  if (i === 0) {
    const { PNG } = require('pngjs');
    tt = t(); const png = new PNG({ width: px.width, height: px.height }); png.data.set(px.pixels); const bufDefault = PNG.sync.write(png); console.log('pngjs default ms', ms(tt), 'bytes', bufDefault.length);
    tt = t(); const buf1 = PNG.sync.write(png, { deflateLevel: 1 }); console.log('pngjs level1 ms', ms(tt), 'bytes', buf1.length);
    tt = t(); const bufFast = fastPng(px.pixels, px.width, px.height, 1); console.log('fastPng L1 ms', ms(tt), 'bytes', bufFast.length);
    tt = t(); const bufFast3 = fastPng(px.pixels, px.width, px.height, 3); console.log('fastPng L3 ms', ms(tt), 'bytes', bufFast3.length);
    tt = t(); const bufFast6 = fastPng(px.pixels, px.width, px.height, 6); console.log('fastPng L6 ms', ms(tt), 'bytes', bufFast6.length);
    tt = t(); const b64 = bufFast.toString('base64'); console.log('base64 ms', ms(tt), 'len', b64.length);
    // round-trip check: decode fast png and compare to source pixels
    const dec = PNG.sync.read(bufFast);
    let same = dec.width === px.width && dec.height === px.height && Buffer.compare(dec.data, Buffer.from(px.pixels.buffer, px.pixels.byteOffset, px.pixels.byteLength)) === 0;
    console.log('fastPng roundtrip exact', same);
    // also compare against pngjs default (same pixels expected)
    const dec2 = PNG.sync.read(bufDefault);
    console.log('default png same pixels', Buffer.compare(dec.data, dec2.data) === 0);
  }
}
console.log('RESULT', JSON.stringify({ backend: info.renderBackend, openMs: null, renders }));
await editor.close();
