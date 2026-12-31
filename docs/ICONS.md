# 纸序文件图标（与 WPS Office 同款）

2026-12-31 更换。目标：`.docx` 用 WPS Office 的蓝色 W 文档图标，`.pdf` 用 WPS PDF 的红色 P 图标；不是近似重画，而是直接使用本机 WPS 安装包里的同一组图标资源。

## 来源

- WPS Office 12.1.0.30323 安装目录：`C:\Users\Shadow\AppData\Local\Kingsoft\WPS Office\12.1.0.30323\office6\wpsofficeicon.dll`
- WPS 自己的文件关联：`WPS.Docx.6\DefaultIcon = wpsofficeicon.dll,37`，`KWPS.PDF.9\DefaultIcon = wpsofficeicon.dll,13`。
- 用 `user32!PrivateExtractIcons` 按索引 37 / 13 分别提取 16/32/48/64/128/256 像素 PNG（`.tmp-test/extract-wps-icons.ps1` → `.tmp-test/wps-docx-<size>.png` / `wps-pdf-<size>.png`）。目视两枚图标均为 WPS 原样（蓝 W / 红 P）。
- 256 像素预览保存在 `docs/screenshots/20-wps-icon-docx.png` 与 `20-wps-icon-pdf.png`。

## 产物

- `assets/docx.ico`：9589 B，含 16/32/48/64/128/256 六个 PNG 帧。
- `assets/pdf.ico`：9052 B，同样六个帧。
- 用 `.tmp-test/make-wps-icons.py` 把 PNG 帧写入 ICO 容器；`.NET System.Drawing.Icon` 可加载。
- `.tmp-test/install-wps-icons-registry.js` 用正常权限 Node 调用 `src/lib/registry.js` 的 `registerDefaultApp` 重新写 ProgID。当前 `HKCU\Software\Classes\Zhixu.DOCX\DefaultIcon` 指向 `...\zhixu\assets\docx.ico`，`Zhixu.PDF\DefaultIcon` 指向 `...\zhixu\assets\pdf.ico`。

## 生效与验证

- 写完后广播 `SHChangeNotify(0x08000000)`（`SHCNE_ASSOCCHANGED`）并运行 `ie4uinit.exe -show`；打开资源管理器 `test-files` 刷新。
- 关键步骤：WPS 图标资源更换时 `.pdf` 的 UserChoice 被改回了 `KWPS.PDF.9`，所以直到用户在 设置 → 应用 → 默认应用 → 纸序 中把 `.pdf` 的默认应用改回纸序后，PDF 才显示我们的 `pdf.ico`。
- 最终验证（`window.zhixu.invoke("association:status")`）：`.docx` → `Zhixu.DOCX`，`.pdf` → `Zhixu.PDF`，两者 `isOurs:true`。
- 资源管理器截图 `docs/screenshots/21-icons-after-pdf-restored.png`：两份文件分别显示蓝 W 与红 P；类型列显示“纸序 DOCX 文档”“纸序 PDF 文档”。→ 与 WPS 同款，用户可见。

## 备注

- 运行时不依赖 WPS；图标已随 `assets/` 打包。重新生成只需本机 WPS 的 DLL（或复用现有 .ico）。
- Windows 可能缓存图标；若改变后仍显示旧图，刷新/重开资源管理器或重新登录即可。
- 不要用伪造 UserChoice 或改他人文件的方式更换图标；这里只改自己 ProgID 的 DefaultIcon。


---

## 应用图标（2027-01-01，与文件类型图标分开）

- 用户提供的 1536×1536 图片（右下角有即梦AI水印）裁成 1260×1260（box 137,137–1397,1397）后，加半径300圆角透明 mask，生成 `assets/app-icon.png`（1024）、`assets/app-icon-256.png`、`src/renderer/app-icon.png`（64）。水印在裁剪区域之外，已看不到；没有生成式补画。
- `assets/app-icon.ico`（43,006 B）为 7 个 DIB 帧（16,20,24,32,40,48,64；32bpp）。这个格式/尺寸结构是最终在本机 Explorer 快捷方式可正常显示的；PNG 压缩帧的中间版本虽 WPF 可解但快捷方式显示空白，已废弃。
- 用 `main.js` BrowserWindow icon、顶栏 brand-mark (img) 与 `registry.js` ApplicationIcon。桌面快捷方式用短路径图标副本 `C:\Users\Shadow\HPprinterfix.ico`（深层长路径在快捷方式上显示空白）。
- 注意：本次**没有改** `Zhixu.DOCX / Zhixu.PDF` 的 DefaultIcon（仍是 WPS 同款 docx.ico / pdf.ico）。
- 验收截图：docs/screenshots/37–40。
