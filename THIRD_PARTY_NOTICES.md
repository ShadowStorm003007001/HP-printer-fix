# Third-party notices

This project uses the following mature open-source components:

- Electron 39.x — MIT License (the runtime is included only in the local D-drive runnable package; not committed to Git).
- @deepseek-ai/libreoffice-kit 0.2.5 — MPL-2.0. It bundles a LibreOffice writer/rendering engine; upstream licenses are in the npm package/licence files.
- pngjs 7.x — MIT License.
- fflate, fontkit, saxes and koffi used by the kit’s npm dependency tree — their own licenses apply.

`assets/docx.ico` and `assets/pdf.ico` were extracted from the WPS Office installed on the acceptance computer for visual parity with the requested file icons; they are not intended as original artwork of this project.
The app icon (`assets/app-icon.png`, `assets/app-icon.ico`) was produced from an icon image supplied by the project owner.

See `node_modules/*/LICENSE*` after `npm install` for full texts.