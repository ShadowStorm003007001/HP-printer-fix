# Third-party notices

This project uses the following mature open-source components:

- Electron 39.x — MIT License (the runtime is included only in the local D-drive runnable package; not committed to Git).
- @deepseek-ai/libreoffice-kit 0.2.5 — MPL-2.0. It bundles a LibreOffice writer/rendering engine; upstream licenses are in the npm package/licence files.
- pngjs 7.x — MIT License.
- fflate, fontkit, saxes and koffi used by the kit’s npm dependency tree — their own licenses apply.

`assets/docx.ico` and `assets/pdf.ico` were extracted from the WPS Office installed on the acceptance computer for visual parity with the requested file icons; they are not intended as original artwork of this project.
The app icon (`assets/app-icon.png`, `assets/app-icon.ico`) was produced from an icon image supplied by the project owner.

See `node_modules/*/LICENSE*` after `npm install` for full texts.

## Optional accelerator: PyMuPDF / MuPDF

The app can optionally use a locally installed Python + PyMuPDF to render page bitmaps faster (`src/lib/fitz_sidecar.py`, launched by `src/lib/fitz-accel.js`). It is **not** bundled with this repository and is not installed by `npm install`. If Python is missing, `import pymupdf` fails, or the sidecar errors, the app falls back to the built-in libreoffice-kit renderers (PDFium / Writer editor bitmaps); `ZHIXU_DISABLE_FITZ=1` forces that fallback.

- **PyMuPDF** (pip package `pymupdf`, tested 2.3; includes MuPDF 1.28.7) — dual-licensed under the GNU Affero General Public License v3.0 or an Artifex commercial license. Copyright Artifex Software, Inc. and contributors. https://pymupdf.readthedocs.io/ (license: https://pymupdf.readthedocs.io/en/latest/about.html#license).
- The AGPL-3.0 text is available at https://www.gnu.org/licenses/agpl-3.0.html . If this app is redistributed together with PyMuPDF, AGPL-3.0 obligations apply unless an Artifex commercial license is obtained.
- The accelerator is a local, separate Python process; `ZHIXU_FITZ_PYTHON` can point at a specific interpreter and `ZHIXU_FITZ_WORKERS` (1–8, default 6) sets the number of rendering worker subprocesses.