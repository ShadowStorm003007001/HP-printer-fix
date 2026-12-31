'use strict';

// 默认程序注册：只通过正常的 HKCU ProgID / RegisteredApplications / OpenWithProgids 登记，
// 然后打开 Windows 设置的默认应用页面让用户确认。绝不写 UserChoice 或哈希，也不改系统默认打印机。

const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileP = promisify(execFile);

const DOCX_PROGID = 'Zhixu.DOCX';
const PDF_PROGID = 'Zhixu.PDF';
const CAPS_PATH = 'Software\\Zhixu\\Capabilities';

function quoteArg(s) { return '"' + String(s).replace(/"/g, '\\"') + '"'; }

function buildOpenCommand({ exePath, appPath, packaged }) {
  if (packaged) return quoteArg(exePath) + ' "%1"';
  // 这台 Win11 主机的 Electron 39 需要 --no-sandbox 才能启动；开发模式的打开命令带上它。
  return quoteArg(exePath) + ' --no-sandbox ' + quoteArg(appPath) + ' "%1"';
}

function escapeRegString(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function decodeRegQuoted(raw) {
  if (!raw || raw[0] !== '"' || raw[raw.length - 1] !== '"') return null;
  return raw.slice(1, -1).replace(/\\(.)/g, (m, c) => c === 'n' ? '\n' : c === 'r' ? '\r' : c === 't' ? '\t' : c);
}

function linesToRegistryOps(lines) {
  const ops = []; let keyPath = null;
  for (const line of lines) {
    if (!line) continue;
    if (line[0] === '[' && line[line.length - 1] === ']') {
      keyPath = line.slice(1, -1).replace(/^HKEY_CURRENT_USER\\/i, '');
      continue;
    }
    if (!keyPath) continue;
    let name, rhs;
    if (line.startsWith('@=')) { name = ''; rhs = line.slice(2); }
    else {
      const m = /^"((?:[^"\\]|\\.)*)"=(.*)$/.exec(line);
      if (!m) continue;
      name = m[1].replace(/\\(.)/g, '$1'); rhs = m[2];
    }
    if (rhs.startsWith('hex(0):')) ops.push({ path: keyPath, name, kind: 'none' });
    else { const v = decodeRegQuoted(rhs); if (v !== null) ops.push({ path: keyPath, name, kind: 'string', value: v }); }
  }
  return ops;
}

// 备用写入路径：在 Electron 低完整性主进程中，reg.exe import 可能被注册表 ACL 拒绝；
// 此时让 Windows PowerShell 用 .NET Registry API 逐项 SetValue。注册表仍是 HKCU 正规 ProgID，
// 不写 UserChoice。走的是同一份 lines 数据。
async function writeRegistryViaPowerShell(lines) {
  const ops = linesToRegistryOps(lines);
  const stamp = Date.now() + '-' + Math.random().toString(16).slice(2);
  const jsonFile = path.join(os.tmpdir(), 'zhixu-reg-ops-' + stamp + '.json');
  const psFile = path.join(os.tmpdir(), 'zhixu-reg-ops-' + stamp + '.ps1');
  const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'";
  const ps = [
    "$ErrorActionPreference = 'Stop'",
    '$data = Get-Content -Raw -Encoding UTF8 -LiteralPath ' + psQuote(jsonFile) + ' | ConvertFrom-Json',
    'foreach ($o in $data.ops) {',
    '  $k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey([string]$o.path)',
    "  if ($null -eq $k) { throw ('CreateSubKey failed: ' + $o.path) }",
    '  try {',
    "    if ([string]$o.kind -eq 'none') { $k.SetValue([string]$o.name, [byte[]]@(), [Microsoft.Win32.RegistryValueKind]::None) }",
    "    else { $k.SetValue([string]$o.name, [string]$o.value, [Microsoft.Win32.RegistryValueKind]::String) }",
    '  } finally { $k.Close() }',
    '}',
    "Write-Output 'REG_OK'",
    ''
  ].join('\r\n');
  await fsp.writeFile(jsonFile, JSON.stringify({ ops }), 'utf8');
  await fsp.writeFile(psFile, ps, 'utf8');
  try {
    const r = await execFileP('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', psFile], { windowsHide: true, timeout: 60000 });
    if (!/REG_OK/.test(String(r.stdout || ''))) throw new Error('PowerShell 注册表写入未返回成功标记');
  } finally {
    await fsp.rm(jsonFile, { force: true }).catch(() => {});
    await fsp.rm(psFile, { force: true }).catch(() => {});
  }
}

async function writeAndImport(lines) {
  const f = path.join(os.tmpdir(), 'zhixu-register-' + Date.now() + '-' + Math.random().toString(16).slice(2) + '.reg');
  const text = '\uFEFF' + 'Windows Registry Editor Version 5.00\r\n\r\n' + lines.join('\r\n') + '\r\n';
  await fsp.writeFile(f, text, 'utf16le');
  try {
    await execFileP('reg.exe', ['import', f], { windowsHide: true, timeout: 30000 });
  } catch (err) {
    // Electron 主进程（低完整性）直接 reg.exe import 报「访问注册表时出错」时的备用路径。
    try { await writeRegistryViaPowerShell(lines); }
    catch (err2) { const e2 = new Error('注册表写入失败：' + String(err2.stderr || err2.message || err2)); e2.cause = err2; throw e2; }
  } finally {
    await fsp.rm(f, { force: true }).catch(() => {});
  }
}

async function registerDefaultApp({ exePath, appPath, packaged }) {
  const cmd = buildOpenCommand({ exePath, appPath, packaged });
  const icon = path.join(appPath, 'assets', 'app-icon.ico');
  // 文件类型图标与 WPS 文件图标一致：由本机 WPS 的 wpsofficeicon.dll 资源 37/13 逐尺寸提取后打包，
  // 放在应用自己的 assets 目录（不依赖 WPS 运行，也不改 WPS 安装）。见 docs/ICONS.md。
  const docxIcon = path.join(appPath, 'assets', 'docx.ico');
  const pdfIcon = path.join(appPath, 'assets', 'pdf.ico');
  const escCmd = escapeRegString(cmd);
  const escIcon = escapeRegString(icon);
  const escDocxIcon = escapeRegString(docxIcon);
  const escPdfIcon = escapeRegString(pdfIcon);

  const lines = [
    '[HKEY_CURRENT_USER\\Software\\Classes\\' + DOCX_PROGID + ']',
    '@="HP printer fix DOCX 文档"',
    '"FriendlyTypeName"="HP printer fix DOCX 文档"',
    '',
    '[HKEY_CURRENT_USER\\Software\\Classes\\' + DOCX_PROGID + '\\DefaultIcon]',
    '@="' + escDocxIcon + '"',
    '',
    '[HKEY_CURRENT_USER\\Software\\Classes\\' + DOCX_PROGID + '\\shell\\open\\command]',
    '@="' + escCmd + '"',
    '',
    '[HKEY_CURRENT_USER\\Software\\Classes\\' + PDF_PROGID + ']',
    '@="HP printer fix PDF 文档"',
    '"FriendlyTypeName"="HP printer fix PDF 文档"',
    '',
    '[HKEY_CURRENT_USER\\Software\\Classes\\' + PDF_PROGID + '\\DefaultIcon]',
    '@="' + escPdfIcon + '"',
    '',
    '[HKEY_CURRENT_USER\\Software\\Classes\\' + PDF_PROGID + '\\shell\\open\\command]',
    '@="' + escCmd + '"',
    '',
    '[HKEY_CURRENT_USER\\Software\\Classes\\.docx\\OpenWithProgids]',
    '"' + DOCX_PROGID + '"=hex(0):',
    '',
    '[HKEY_CURRENT_USER\\Software\\Classes\\.pdf\\OpenWithProgids]',
    '"' + PDF_PROGID + '"=hex(0):',
    '',
    '[HKEY_CURRENT_USER\\' + CAPS_PATH + ']',
    '"ApplicationName"="HP printer fix"',
    '"ApplicationDescription"="HP printer fix：本地 DOCX/PDF 查看、编辑与两趟手动双面打印"',
    '"ApplicationIcon"="' + escIcon + '"',
    '',
    '[HKEY_CURRENT_USER\\' + CAPS_PATH + '\\FileAssociations]',
    '".docx"="' + DOCX_PROGID + '"',
    '".pdf"="' + PDF_PROGID + '"',
    '',
    '[HKEY_CURRENT_USER\\Software\\RegisteredApplications]',
    '"HP printer fix"="' + CAPS_PATH + '"',
    '',
  ];
  await writeAndImport(lines);

  // 本机实测：reg.exe import 有时未把最后的 RegisteredApplications 值写入（其余键都成功）。
  // 用 reg add 单独补确认，保证 Windows 设置的“默认应用”能列出“HP printer fix”。
  await execFileP('reg.exe', ['add', 'HKCU\\Software\\RegisteredApplications', '/v', 'HP printer fix', '/t', 'REG_SZ', '/d', CAPS_PATH, '/f'], { windowsHide: true, timeout: 30000 });

  // 回读确认关键键已存在（不是 UserChoice；UserChoice 由用户在设置里确认后系统来写）
  const checks = [
    'HKCU\\Software\\Classes\\' + DOCX_PROGID + '\\shell\\open\\command',
    'HKCU\\Software\\Classes\\' + PDF_PROGID + '\\shell\\open\\command',
    'HKCU\\Software\\RegisteredApplications',
  ];
  for (const key of checks) {
    await execFileP('reg.exe', ['query', key], { windowsHide: true, encoding: 'utf8', timeout: 20000 });
  }
  return { ok: true, command: cmd, progids: [DOCX_PROGID, PDF_PROGID] };
}

async function queryUserChoice(ext) {
  try {
    const r = await execFileP('reg.exe', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FileExts\\' + ext + '\\UserChoice', '/v', 'ProgId'], { windowsHide: true, encoding: 'utf8', timeout: 15000 });
    const m = /ProgId\s+REG_SZ\s+(.+)/i.exec(r.stdout || '');
    return m ? m[1].trim() : null;
  } catch { return null; }
}

async function getAssociationStatus() {
  const docx = await queryUserChoice('.docx');
  const pdf = await queryUserChoice('.pdf');
  return {
    docx: { current: docx, isOurs: docx === DOCX_PROGID },
    pdf: { current: pdf, isOurs: pdf === PDF_PROGID },
    progids: [DOCX_PROGID, PDF_PROGID],
  };
}

module.exports = { registerDefaultApp, getAssociationStatus, DOCX_PROGID, PDF_PROGID };
