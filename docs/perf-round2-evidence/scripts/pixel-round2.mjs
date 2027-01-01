import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const HERE = path.dirname(fileURLToPath(import.meta.url));
function parseArgs(argv){const o={}; for(let i=0;i<argv.length;i++){const a=argv[i]; if(!a.startsWith('--'))continue; const kv=a.slice(2); const eq=kv.indexOf('='); if(eq>0)o[kv.slice(0,eq)]=kv.slice(eq+1); else o[kv]=argv[i+1]&&!argv[i+1].startsWith('--')?argv[++i]:true;} return o;}
const args=parseArgs(process.argv.slice(2));
const root=path.resolve(HERE,args.root||'../zhixu');
const label=String(args.label||'pixel');
const outPath=path.resolve(HERE,args.out||('results/pixel-'+label+'.json'));
process.env.AUDIT_ROOT=root;
const {launch,waitReady,sleep,INPUTS}=await import('./lib.mjs');
const DOCX=path.join(INPUTS,'docx5.docx');
const OUTDIR=path.join(HERE,'page-images',label); fs.mkdirSync(OUTDIR,{recursive:true});
const sha=(b)=>crypto.createHash('sha256').update(b).digest('hex');

const runSrc=fs.readFileSync(path.join(HERE,'run.mjs'),'utf8');
const m=runSrc.match(/const AUDIT_HELPERS = \x60([\s\S]*?)\x60;\n/);
if(!m) throw new Error('could not extract AUDIT_HELPERS');
const AUDIT_HELPERS=m[1];

const data={schema:'perf-round2-audit/pixel-fidelity/v1',label,root,startedAt:new Date().toISOString(),finishedAt:null,gitHead:null,gitStatus:null,stages:{},checks:{},consoleErrors:[]};
function save(){data.finishedAt=new Date().toISOString(); fs.writeFileSync(outPath,JSON.stringify(data,null,2));}
let app=null;
try{
 app=await launch({label:'round2-pixel-'+label, extraEnv: (process.env.ZHIXU_DISABLE_FITZ?{ZHIXU_DISABLE_FITZ:process.env.ZHIXU_DISABLE_FITZ}:{})});
 const ready=await waitReady(app,{wantFonts:true});
 await app.cdp.evalJS(AUDIT_HELPERS);
 const open=await app.cdp.evalJS('(async()=>{ const t0=performance.now(); const v=await window.openDocument('+JSON.stringify(DOCX)+'); await __audit.waitSettledStrict(appState.activeTabId,300000); await __perf.waitUntil(()=>meta && meta.missingFonts && meta.missingFonts.length>0,120000,"warning ready"); return {value:!!v,ms:+(performance.now()-t0).toFixed(1),detail:__audit.detail()}; })()');
 data.open=open; data.ready=ready;

 async function capture(stage){
   const urls=await app.cdp.evalJS('pageEls.map(p=>p.img?p.img.src:"")');
   if(!Array.isArray(urls)||urls.length!==5) throw new Error('capture expected 5 page data URLs, got '+urls.length);
   const arr=[]; const paths=[];
   for(let i=0;i<urls.length;i++){
     const mu=urls[i].match(/^data:image\/png(?:;charset=[^;,]+)?;base64,(.*)$/s);
     if(!mu) throw new Error('not a PNG data URL at page '+(i+1)+' head='+urls[i].slice(0,50));
     const b=Buffer.from(mu[1],'base64'); const fp=path.join(OUTDIR,stage+'-page'+(i+1)+'.png'); fs.writeFileSync(fp,b);
     arr.push({page:i+1,file:fp,bytes:b.length,sha256:sha(b)});
   }
   const snap=await app.cdp.evalJS('({snap:__perf.snapshot(),detail:__audit.detail(),version:appState.version,metaPath:meta?meta.path:null,metaName:meta?meta.name:null})');
   data.stages[stage]={pages:arr,snap,detail:snap.detail,version:snap.version}; save(); console.log('CAPTURE',stage,arr.map(x=>x.sha256.slice(0,12)).join(','));
   return arr;
 }
 async function waitAndReport(expr, labelName){
   const r=await app.cdp.evalJS(expr);
   r.stage=labelName; console.log('STEP',labelName,JSON.stringify({ackMs:r.ackMs,totalMs:r.totalMs,version:r.version,dirty:r.dirty,canUndo:r.canUndo,canRedo:r.canRedo,selLen:r.selLen})); data.stages[labelName]={...(data.stages[labelName]||{}),transition:r}; save(); return r;
 }
 await capture('before');
 const sel0=await app.cdp.evalJS('(async()=>{ selectAllAction(); await __perf.waitUntil(()=>typeof selection!=="undefined" && !!selection && selection.text.length>0,30000,"selection"); return {len:selection.text.length,head:selection.text.slice(0,50),htmlLen:selection.html.length}; })()');
 data.selectionBefore=sel0;
 await waitAndReport('(async()=>{ const v0=appState.version; const t0=performance.now(); document.getElementById("btnBold").click(); await __perf.waitUntil(()=>appState.version>v0,120000,"bold ack"); const ackMs=performance.now()-t0; await __audit.waitSettledStrict(appState.activeTabId,300000); return {ackMs:+ackMs.toFixed(1),totalMs:+(performance.now()-t0).toFixed(1),version:appState.version,dirty:appState.dirty,canUndo:appState.canUndo,canRedo:appState.canRedo,selLen:selection?selection.text.length:0}; })()','bold');
 await capture('bold');
 await waitAndReport('(async()=>{ const v0=appState.version; const t0=performance.now(); document.getElementById("btnUndo").click(); await __perf.waitUntil(()=>appState.version>v0,120000,"undo ack"); const ackMs=performance.now()-t0; await __audit.waitSettledStrict(appState.activeTabId,300000); return {ackMs:+ackMs.toFixed(1),totalMs:+(performance.now()-t0).toFixed(1),version:appState.version,dirty:appState.dirty,canUndo:appState.canUndo,canRedo:appState.canRedo,selLen:selection?selection.text.length:0}; })()','undo');
 await capture('undo');
 await waitAndReport('(async()=>{ const v0=appState.version; const t0=performance.now(); document.getElementById("btnRedo").click(); await __perf.waitUntil(()=>appState.version>v0,120000,"redo ack"); const ackMs=performance.now()-t0; await __audit.waitSettledStrict(appState.activeTabId,300000); return {ackMs:+ackMs.toFixed(1),totalMs:+(performance.now()-t0).toFixed(1),version:appState.version,dirty:appState.dirty,canUndo:appState.canUndo,canRedo:appState.canRedo,selLen:selection?selection.text.length:0}; })()','redo');
 await capture('redo');
 data.checks.undoPageHashesEqualBefore = JSON.stringify(data.stages.before.pages.map(x=>x.sha256))===JSON.stringify(data.stages.undo.pages.map(x=>x.sha256));
 data.checks.redoPageHashesEqualBold = JSON.stringify(data.stages.bold.pages.map(x=>x.sha256))===JSON.stringify(data.stages.redo.pages.map(x=>x.sha256));
 data.checks.boldPageHashesDifferBefore = JSON.stringify(data.stages.bold.pages.map(x=>x.sha256))!==JSON.stringify(data.stages.before.pages.map(x=>x.sha256));
 data.consoleErrors=app.cdp.consoleErrors.slice();
 data.finalDetail=await app.cdp.evalJS('__audit.detail()');
 data.finalSnapshot=await app.cdp.evalJS('__perf.snapshot()');
 console.log('CHECKS',JSON.stringify(data.checks),'consoleErrors',data.consoleErrors.length);
}catch(e){data.fatalError=String(e&&e.stack||e); console.error(data.fatalError);}
finally{try{if(app)await app.close();}catch{} save();}
if(data.fatalError)process.exitCode=1;
