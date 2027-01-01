#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Optional PyMuPDF rendering sidecar for Zhixu.

Electron starts this script only when a local Python + PyMuPDF install can be
used.  It is a pure accelerator: if it fails to start, doc-service.js falls
back to the bundled libreoffice-kit renderer.

Protocol: one JSON object per line on stdin/stdout.
  -> {"id":1,"op":"warm","workers":6}
  <- {"id":1,"ok":true,"pids":[...]}
  -> {"id":2,"op":"info","path":"C:\\x.pdf"}
  <- {"id":2,"ok":true,"pageCount":5,"pages":[{"width":595.3,"height":841.9}, ...]}
  -> {"id":3,"op":"render","jobs":[{"path":...,"page":0,"out":"...png","dpi":200}, ...]}
  <- {"id":3,"ok":true,"results":[{"ok":true,"page":0,"width":1654,"height":2339,"bytes":123,"file":"..."}, ...]}
"""
import sys, os, json, time, zlib, struct, threading, traceback, subprocess

try:
    import pymupdf
except Exception:  # very old PyMuPDF only exposes the fitz alias
    import fitz as pymupdf

try:
    import numpy as _np
except Exception:
    _np = None


_PNG_SIG = b'\x89PNG\r\n\x1a\n'
_pool = None
_pool_lock = threading.Lock()
_write_lock = threading.Lock()


def _chunk(tag, data):
    return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)


def _encode_png(pix):
    """Lossless RGB(A) PNG using filter 0 + zlib level 1.

    This is several times faster than MuPDF's built-in PNG encoder for page
    screenshots while staying lossless.  numpy (optional) vectorises the
    scanline filter-byte insertion.
    """
    w, h, n = pix.width, pix.height, pix.n
    stride = w * n
    samples = pix.samples
    rowle = stride + 1
    if _np is not None:
        rows = _np.zeros((h, rowle), dtype=_np.uint8)
        rows[:, 1:] = _np.frombuffer(samples, dtype=_np.uint8).reshape(h, stride)
        raw = rows.tobytes()
    else:
        rows = bytearray(h * rowle)
        mv = memoryview(samples)
        for y in range(h):
            rows[y * rowle + 1:(y + 1) * rowle] = mv[y * stride:(y + 1) * stride]
        raw = bytes(rows)
    comp = zlib.compress(raw, 1)
    ctype = 2 if n == 3 else (6 if n == 4 else 0)
    ihdr = struct.pack('>IIBBBBB', w, h, 8, ctype, 0, 0, 0)
    return _PNG_SIG + _chunk(b'IHDR', ihdr) + _chunk(b'IDAT', comp) + _chunk(b'IEND', b'')


def _render_one(job):
    """Worker function (runs in the process pool)."""
    t0 = time.perf_counter()
    try:
        path = job['path']
        idx = int(job['page'])
        out = job['out']
        doc = pymupdf.open(path)
        try:
            page = doc[idx]
            dpi = job.get('dpi')
            if dpi:
                pix = page.get_pixmap(dpi=int(round(float(dpi))), colorspace=pymupdf.csRGB, alpha=False)
            elif job.get('height'):
                # DOCX display path: both axes are given so the bitmap matches the
                # editor geometry exactly (width-based zoom can differ by 1 px).
                sx = float(job['width']) / page.rect.width
                sy = float(job['height']) / page.rect.height
                pix = page.get_pixmap(matrix=pymupdf.Matrix(sx, sy), colorspace=pymupdf.csRGB, alpha=False)
            else:
                width = float(job['width'])
                zoom = width / page.rect.width
                pix = page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), colorspace=pymupdf.csRGB, alpha=False)
            png = _encode_png(pix)
            w, h = pix.width, pix.height
            pix = None
        finally:
            doc.close()
        d = os.path.dirname(out)
        if d and not os.path.isdir(d):
            os.makedirs(d, exist_ok=True)
        tmp = out + '.tmp-' + str(os.getpid())
        with open(tmp, 'wb') as f:
            f.write(png)
        os.replace(tmp, out)
        return {'ok': True, 'page': idx, 'width': w, 'height': h, 'bytes': len(png),
                'file': out, 'ms': round((time.perf_counter() - t0) * 1000, 1)}
    except Exception as e:
        return {'ok': False, 'page': job.get('page'), 'error': (str(e) or repr(e))[:500],
                'trace': traceback.format_exc()[-1500:]}


class _Worker:
    """One persistent subprocess worker (own stdin/stdout JSON lines).

    Unlike multiprocessing's spawn pool this avoids CPython's Windows
    sys.stdin.close() deadlock when the sidecar has a pending stdin read, and
    workers exit by themselves as soon as the sidecar's pipe end closes."""

    def __init__(self):
        self.proc = subprocess.Popen(
            [sys.executable, '-u', '-X', 'utf8', os.path.abspath(__file__), '--worker'],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            cwd=os.path.dirname(os.path.abspath(__file__)))

    def call(self, jobs):
        data = ''.join(json.dumps(j, ensure_ascii=True) + '\n' for j in jobs).encode('ascii')
        self.proc.stdin.write(data)
        self.proc.stdin.flush()
        out = []
        for _ in jobs:
            line = self.proc.stdout.readline()
            if not line:
                raise RuntimeError('fitz worker exited (code %r)' % (self.proc.poll(),))
            out.append(json.loads(line.decode('utf-8')))
        return out

    def stop(self):
        try:
            self.proc.stdin.close()
        except Exception:
            pass
        try:
            self.proc.wait(timeout=1.5)
        except Exception:
            try:
                self.proc.kill()
            except Exception:
                pass


_workers = None
_workers_lock = threading.Lock()
_dispatch_lock = threading.Lock()


def _start_workers(n):
    global _workers
    with _workers_lock:
        if _workers is not None:
            return _workers
        ws = []
        try:
            for _ in range(n):
                ws.append(_Worker())
            for w in ws:
                r = w.call([{'op': 'ping'}])
                if not r or not r[0].get('ok'):
                    raise RuntimeError('worker ping failed: %r' % (r,))
            _workers = ws
            return _workers
        except Exception:
            for w in ws:
                w.stop()
            raise


def _stop_workers():
    global _workers
    with _workers_lock:
        ws = _workers
        _workers = None
    for w in ws or []:
        w.stop()


def _dispatch(jobs):
    with _dispatch_lock:
        ws = _workers
        if not ws:
            raise RuntimeError('fitz workers not started')
        parts = [[] for _ in ws]
        for i, job in enumerate(jobs):
            parts[i % len(ws)].append((i, job))
        results = [None] * len(jobs)
        errors = []

        def run(w, pairs):
            try:
                rs = w.call([p[1] for p in pairs])
                for (i, _), r in zip(pairs, rs):
                    results[i] = r
            except Exception as e:
                errors.append(str(e) or repr(e))

        threads = []
        for w, pairs in zip(ws, parts):
            if not pairs:
                continue
            t = threading.Thread(target=run, args=(w, pairs))
            t.start()
            threads.append(t)
        for t in threads:
            t.join()
        if errors or any(r is None for r in results):
            raise RuntimeError('fitz worker failure: ' + '; '.join(errors[:2]))
        return results


def _handle(req):
    op = req.get('op')
    rid = req.get('id')
    try:
        if op == 'warm':
            n = max(1, min(16, int(req.get('workers') or 6)))
            ws = _start_workers(n)
            return {'id': rid, 'ok': True, 'pid': os.getpid(), 'workers': n, 'pids': [w.proc.pid for w in ws]}
        if op == 'info':
            doc = pymupdf.open(req['path'])
            try:
                pages = [{'width': float(p.rect.width), 'height': float(p.rect.height)} for p in doc]
                return {'id': rid, 'ok': True, 'pageCount': int(doc.page_count), 'pages': pages}
            finally:
                doc.close()
        if op == 'render':
            jobs = req.get('jobs') or []
            if not jobs:
                return {'id': rid, 'ok': True, 'results': []}
            if _workers is None:
                _start_workers(int(req.get('workers') or 6))
            results = _dispatch(jobs)
            return {'id': rid, 'ok': True, 'results': results}
        if op == 'ping':
            return {'id': rid, 'ok': True, 'pid': os.getpid()}
        return {'id': rid, 'ok': False, 'error': 'unknown op: %r' % (op,)}
    except Exception as e:
        return {'id': rid, 'ok': False,
                'error': (str(e) or repr(e))[:800] + '\n' + traceback.format_exc()[-1200:]}


def _write(obj):
    data = json.dumps(obj, ensure_ascii=False).encode('utf-8') + b'\n'
    with _write_lock:
        sys.stdout.buffer.write(data)
        sys.stdout.buffer.flush()


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8', newline='\n')
    except Exception:
        pass
    _write({'hello': True, 'pymupdf': getattr(pymupdf, '__doc__', '') and getattr(pymupdf, 'VersionBind', ''), 'numpy': _np is not None})
    first = True
    for raw in sys.stdin.buffer:
        line = raw.strip()
        if not line:
            continue
        try:
            req = json.loads(line.decode('utf-8'))
        except Exception as e:
            _write({'id': None, 'ok': False, 'error': 'bad json: %s' % e})
            continue
        if first:
            # Handle the first request (always warm from fitz-accel.js) on the
            # main thread so all worker processes are up before we start
            # dispatching later requests from background threads.
            first = False
            _write(_handle(req))
            continue
        def run(req=req):
            _write(_handle(req))
        threading.Thread(target=run, daemon=True).start()

    # stdin closed -> parent is gone; stop workers (their stdin closes -> EOF -> exit).
    try:
        _stop_workers()
    except Exception:
        pass
    os._exit(0)


def worker_main():
    for raw in sys.stdin.buffer:
        line = raw.strip()
        if not line:
            continue
        try:
            job = json.loads(line.decode('utf-8'))
            if job.get('op') == 'ping':
                res = {'ok': True, 'pid': os.getpid()}
            else:
                res = _render_one(job)
        except Exception as e:
            res = {'ok': False, 'error': (str(e) or repr(e))[:500]}
        sys.stdout.write(json.dumps(res, ensure_ascii=True) + '\n')
        sys.stdout.flush()
    os._exit(0)


if __name__ == '__main__':
    if '--worker' in sys.argv[1:]:
        worker_main()
    else:
        main()
