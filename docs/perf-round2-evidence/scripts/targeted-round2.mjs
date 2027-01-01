import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
function parseArgs(argv) { const o = {}; for (let i = 0; i < argv.length; i++) { const a = argv[i]; if (!a.startsWith('--')) continue; const kv = a.slice(2); const eq = kv.indexOf('='); if (eq > 0) o[kv.slice(0, eq)] = kv.slice(eq + 1); else o[kv] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true; } return o; }
const args = parseArgs(process.argv.slice(2));
const root = path.resolve(HERE, args.root || '../zhixu');
const label = String(args.label || 'targeted');
const which = String(args.which || 'pause,undo,saveas').split(',').filter(Boolean);
const outPath = path.resolve(HERE, args.out || ('results/targeted-' + label + '.json'));
process.env.AUDIT_ROOT = root;
const { launch, waitReady, sleep, INPUTS } = await import('./lib.mjs');
const DOCX = path.join(INPUTS, 'docx5.docx');
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const runSrc = fs.readFileSync(path.join(HERE, 'run.mjs'), 'utf8');
const mm = runSrc.match(/const AUDIT_HELPERS = \x60([\s\S]*?)\x60;\n/);
if (!mm) throw new Error('could not extract AUDIT_HELPERS');
const AUDIT_HELPERS = mm[1];
function gitInfo() { try { return { head: execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim(), status: execFileSync('git', ['-C', root, 'status', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim() }; } catch { return { head: null, status: null }; } }
const data = { schema: 'perf-round2-audit/targeted/v1', label, root, startedAt: new Date().toISOString(), finishedAt: null, git: gitInfo(), scenarios: {}, config: { docx: DOCX, which } };
function save() { data.finishedAt = new Date().toISOString(); fs.writeFileSync(outPath, JSON.stringify(data, null, 2)); }
function log(...a) { console.log(...a); }
async function captureHashes(app) {
  const urls = await app.cdp.evalJS('pageEls.map(p=>p.img?p.img.src:"")');
  if (!Array.isArray(urls) || urls.length !== 5) throw new Error('expected 5 page data URLs got ' + urls.length);
  return urls.map((u, i) => { const m = u.match(/^data:image\/png(?:;charset=[^;,]+)?;base64,(.*)$/s); if (!m) throw new Error('not PNG data URL page ' + (i + 1)); return sha(Buffer.from(m[1], 'base64')); });
}
async function setup(labelName) {
  const app = await launch({ label: 'round2-targeted-' + labelName + '-' + label });
  await waitReady(app, { wantFonts: true });
  await app.cdp.evalJS(AUDIT_HELPERS);
  await app.cdp.evalJS("window.__metaUpdates = 0; api.on('doc:meta-updated', () => { window.__metaUpdates++; }); true");
  const o = await app.cdp.evalJS('(async()=>{ const t0=performance.now(); const v=await window.openDocument(' + JSON.stringify(DOCX) + '); await __audit.waitSettledStrict(appState.activeTabId,300000); await __perf.waitUntil(()=>appState.meta && appState.meta.missingFonts && appState.meta.missingFonts.length>0,120000,"warning ready"); await __perf.sleep(150); return {value:!!v,ms:+(performance.now()-t0).toFixed(1),detail:__audit.detail()}; })()');
  if (!o.value) throw new Error('openDocument returned false');
  return { app, open: o };
}
function attachConsole(sc, app) { sc.consoleErrors = app.cdp.consoleErrors.slice(); const std = app.getStdio(); sc.stdio = { stdoutBytes: Buffer.byteLength(std.stdout), stderrBytes: Buffer.byteLength(std.stderr), stderrTail: std.stderr.slice(-1500) }; }

async function scenarioPause() {
  const sc = data.scenarios.pause = {};
  let app = null;
  try {
    const s = await setup('pause'); app = s.app; sc.open = s.open;
    sc.beforeHashes = await captureHashes(app);
    const r = await app.cdp.evalJS('(async()=>{ const t0=performance.now(); let v=appState.version; sendText("a"); await __perf.waitUntil(()=>appState.version>v,120000,"a ack"); const aAckMs=performance.now()-t0; const afterAAck=__audit.detail(); const tbusy=performance.now(); await __perf.waitUntil(()=>pageLoadBusyTabId!==null,30000,"busy after idle debounce"); const waitFromStartToBusyMs=performance.now()-t0; const atBusy=__audit.detail(); const vB=appState.version; const tB=performance.now(); sendText("b"); await __perf.waitUntil(()=>appState.version>vB,120000,"b ack during rebuild"); const bAckMs=performance.now()-tB; const afterBAck=__audit.detail(); const sw=await __audit.waitSettledStrict(appState.activeTabId,300000); const totalMs=performance.now()-t0; return {aAckMs:+aAckMs.toFixed(1),waitFromStartToBusyMs:+waitFromStartToBusyMs.toFixed(1),aAckToBusyMs:+(waitFromStartToBusyMs-aAckMs).toFixed(1),bAckMs:+bAckMs.toFixed(1),settleWaitMs:+sw.toFixed(1),totalMs:+totalMs.toFixed(1),afterAAck,atBusy,afterBAck,afterSettle:__audit.detail(),finalSnap:__perf.snapshot()}; })()');
    sc.r = r; sc.afterHashes = await captureHashes(app);
    sc.checks = { busyAtBSend: r.atBusy.snap.busy !== null, bAckSlow: r.bAckMs > 1000, imagesChangedAfterSettle: JSON.stringify(sc.afterHashes) !== JSON.stringify(sc.beforeHashes), afterAAckHadCurrentKeys: r.afterAAck.keysAllCurrent };
    attachConsole(sc, app);
    log('PAUSE', JSON.stringify({ aAckMs: r.aAckMs, waitFromStartToBusyMs: r.waitFromStartToBusyMs, aAckToBusyMs: r.aAckToBusyMs, bAckMs: r.bAckMs, settleWaitMs: r.settleWaitMs, totalMs: r.totalMs, busyAtBSend: sc.checks.busyAtBSend, afterAAckLoaded: r.afterAAck.snap.loaded, afterAAckKeysCurrent: r.afterAAck.keysAllCurrent, afterBAckVersion: r.afterBAck.version, afterSettleLoaded: r.afterSettle.snap.loaded, afterSettleLoadedCount: r.afterSettle.snap.loaded, imagesChanged: sc.checks.imagesChangedAfterSettle, console: sc.consoleErrors.length }));
  } catch (e) { sc.error = String(e && e.stack || e); log('PAUSE ERROR', sc.error); if (app) { try { sc.lastDetail = await app.cdp.evalJS('__audit.detail()'); } catch {} } }
  finally { if (app) { try { attachConsole(sc, app); } catch {} try { await app.close(); } catch {} } save(); }
}

async function scenarioUndoRace() {
  const sc = data.scenarios.undoRace = {};
  let app = null;
  try {
    const s = await setup('undoRace'); app = s.app; sc.open = s.open;
    sc.beforeHashes = await captureHashes(app);
    const r = await app.cdp.evalJS('(async()=>{ const t0=performance.now(); let v=appState.version; sendText("a"); await __perf.waitUntil(()=>appState.version>v,120000,"a ack"); const aAckMs=performance.now()-t0; await __perf.waitUntil(()=>pageLoadBusyTabId!==null,30000,"busy after idle debounce"); const busyAt=__audit.detail(); const atBusyMs=performance.now()-t0; const vU=appState.version; const tU=performance.now(); undoAction(); await __perf.waitUntil(()=>appState.version>vU,120000,"undo ack during rebuild"); const undoAckMs=performance.now()-tU; const afterUndoAck=__audit.detail(); const sw=await __audit.waitSettledStrict(appState.activeTabId,300000); return {aAckMs:+aAckMs.toFixed(1),atBusyMs:+atBusyMs.toFixed(1),busyAt,undoAckMs:+undoAckMs.toFixed(1),settleWaitMs:+sw.toFixed(1),totalMs:+(performance.now()-t0).toFixed(1),afterUndoAck,afterSettle:__audit.detail(),finalSnap:__perf.snapshot()}; })()');
    sc.r = r; sc.afterHashes = await captureHashes(app);
    sc.checks = { busyAtUndoSend: r.busyAt.snap.busy !== null, undoAckSlow: r.undoAckMs > 1000, afterUndoSHAEqualsBefore: JSON.stringify(sc.afterHashes) === JSON.stringify(sc.beforeHashes), dirtyAfterUndo: r.afterSettle.snap.dirty, canRedoAfterUndo: r.afterSettle.snap.canRedo, loadedAfterUndo: r.afterSettle.snap.loaded };
    attachConsole(sc, app);
    log('UNDO_RACE', JSON.stringify({ aAckMs: r.aAckMs, atBusyMs: r.atBusyMs, undoAckMs: r.undoAckMs, settleWaitMs: r.settleWaitMs, totalMs: r.totalMs, busy: sc.checks.busyAtUndoSend, afterUndoAckVersion: r.afterUndoAck.version, afterSettleVersion: r.afterSettle.version, afterSettleDirty: r.afterSettle.snap.dirty, afterSettleCanRedo: r.afterSettle.snap.canRedo, afterSettleLoaded: r.afterSettle.snap.loaded, shaEqualsBefore: sc.checks.afterUndoSHAEqualsBefore, console: sc.consoleErrors.length }));
  } catch (e) { sc.error = String(e && e.stack || e); log('UNDO_RACE ERROR', sc.error); if (app) { try { sc.lastDetail = await app.cdp.evalJS('__audit.detail()'); } catch {} } }
  finally { if (app) { try { attachConsole(sc, app); } catch {} try { await app.close(); } catch {} } save(); }
}

async function scenarioSaveAs() {
  const sc = data.scenarios.saveAs = {};
  let app = null;
  try {
    const target = path.join(HERE, 'work', 'saveas-' + label + '.docx'); const bak = target + '.bak';
    for (const p of [target, bak]) { try { fs.rmSync(p, { force: true }); } catch {} }
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(DOCX, target);
    const origHash = sha(fs.readFileSync(DOCX)); const targetBeforeHash = sha(fs.readFileSync(target));
    const s = await setup('saveas'); app = s.app; sc.open = s.open;
    const sel = await app.cdp.evalJS('(async()=>{ selectAllAction(); await __perf.waitUntil(()=>selection && selection.text.length>0,30000,"selection"); return {len:selection.text.length,htmlLen:selection.html.length}; })()');
    sc.selection = sel;
    const to = await app.cdp.evalJS('(async()=>{ const v0=appState.version; const t0=performance.now(); document.getElementById("btnBold").click(); await __perf.waitUntil(()=>appState.version>v0,120000,"bold ack"); await __audit.waitSettledStrict(appState.activeTabId,300000); return {totalMs:+(performance.now()-t0).toFixed(1),dirty:appState.dirty,canUndo:appState.canUndo,version:appState.version}; })()');
    sc.edit = to;
    const saved = await app.cdp.evalJS('(async()=>{ const r=await api.invoke("doc:save",' + JSON.stringify(target) + '); if(!r.ok) throw new Error(r.error); applyState(r.state); return {ok:r.ok,saved:r.saved,unchanged:r.unchanged,savedPath:r.savedPath,backupPath:r.backupPath,stateDirty:r.state?r.state.dirty:null,stateVersion:r.state?r.state.version:null,snapshot:__perf.snapshot(),detail:__audit.detail()}; })()');
    sc.save = saved;
    sc.files = { target, bak, targetExists: fs.existsSync(target), bakExists: fs.existsSync(bak), targetHash: fs.existsSync(target) ? sha(fs.readFileSync(target)) : null, bakHash: fs.existsSync(bak) ? sha(fs.readFileSync(bak)) : null, inputHashAfter: sha(fs.readFileSync(DOCX)), targetSize: fs.existsSync(target) ? fs.statSync(target).size : null };
    sc.checks = { originalInputUnchanged: sc.files.inputHashAfter === origHash, backupEqualsPreexisting: sc.files.bakHash === targetBeforeHash, editedOutputDifferent: sc.files.targetHash && sc.files.targetHash !== targetBeforeHash, dirtyFalseAfterSave: saved.stateDirty === false, savedFlag: saved.saved === true, savedPathTarget: path.resolve(saved.savedPath || '') === path.resolve(target) };
    try { sc.zipTest = execFileSync('tar', ['-tf', target], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean).length; } catch (e) { sc.zipTestError = String(e.message || e); }
    attachConsole(sc, app);
    log('SAVEAS', JSON.stringify({sel,edit:to,save:{ok:saved.ok,saved:saved.saved,unchanged:saved.unchanged,savedPath:saved.savedPath,stateDirty:saved.stateDirty,stateVersion:saved.stateVersion},checks:sc.checks,zipEntries:sc.zipTest,console:sc.consoleErrors.length}));
  } catch (e) { sc.error = String(e && e.stack || e); log('SAVEAS ERROR', sc.error); }
  finally { if (app) { try { attachConsole(sc, app); } catch {} try { await app.close(); } catch {} } save(); }
}

if (which.includes('pause')) await scenarioPause();
if (which.includes('undo')) await scenarioUndoRace();
if (which.includes('saveas')) await scenarioSaveAs();
save();
if (Object.values(data.scenarios).some(s => s.error)) process.exitCode = 1;
