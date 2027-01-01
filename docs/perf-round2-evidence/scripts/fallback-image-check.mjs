import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const HERE=path.dirname(fileURLToPath(import.meta.url));
const args=Object.fromEntries(process.argv.slice(2).filter(a=>a.startsWith('--')).map(a=>{const i=a.indexOf('=');return i>0?[a.slice(2,i),a.slice(i+1)]:[a.slice(2),true];}));
const root=path.resolve(HERE,args.root||'../zhixu'); const label=String(args.label||'fallback');
const outPath=path.resolve(HERE,args.out||('results/fallback-images-'+label+'.json'));
process.env.AUDIT_ROOT=root;
const {launch,waitReady,INPUTS}=await import('./lib.mjs');
const DOCX=path.join(INPUTS,'docx5.docx');
const OUTDIR=path.join(HERE,'page-images','fallback-'+label); fs.mkdirSync(OUTDIR,{recursive:true});
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const runSrc=fs.readFileSync(path.join(HERE,'run.mjs'),'utf8');
const HELP=runSrc.match(/const AUDIT_HELPERS = \x60([\s\S]*?)\x60;\n/)[1];
let app=null; const data={label,root,startedAt:new Date().toISOString(),pages:null,errors:[]};
try {
 app=await launch({label:'fallback-pixels-'+label});
 const ready=await waitReady(app,{wantFonts:true});
 await app.cdp.evalJS(HELP);
 const open=await app.cdp.evalJS('(async()=>{const t0=performance.now();const v=await window.openDocument('+JSON.stringify(DOCX)+');await __audit.waitSettledStrict(appState.activeTabId,300000);return {value:!!v,ms:+(performance.now()-t0).toFixed(1),detail:__audit.detail()};})()');
 data.open=open; data.ready=ready; data.consoleErrors=app.cdp.consoleErrors.slice();
 const urls=await app.cdp.evalJS('pageEls.map(p=>p.img?p.img.src:"")');
 const pages=[];
 for(let i=0;i<urls.length;i++){ const m=urls[i].match(/^data:image\/png(?:;charset=[^;,]+)?;base64,(.*)$/s); if(!m) throw new Error('bad image url '+i); const b=Buffer.from(m[1],'base64'); const fp=path.join(OUTDIR,'page'+(i+1)+'.png'); fs.writeFileSync(fp,b); pages.push({page:i+1,file:fp,bytes:b.length,sha256:sha(b)}); }
 data.pages=pages; data.snapshot=await app.cdp.evalJS('__perf.snapshot()');
 console.log('CAPTURE',label,pages.map(p=>p.sha256.slice(0,12)+':'+p.bytes).join(','));
} catch(e){ data.errors.push(String(e.stack||e)); console.error('FATAL',data.errors[0]); }
finally { try{if(app)await app.close();}catch{} data.finishedAt=new Date().toISOString(); fs.writeFileSync(outPath,JSON.stringify(data,null,2)); }
if(data.errors.length) process.exitCode=1;