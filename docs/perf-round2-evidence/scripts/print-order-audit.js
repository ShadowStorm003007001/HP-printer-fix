'use strict';
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const HERE=__dirname;
function parseArgs(a){const o={};for(let i=0;i<a.length;i++){const s=a[i];if(!s.startsWith('--'))continue;const j=s.indexOf('=');if(j>0)o[s.slice(2,j)]=s.slice(j+1);else o[s.slice(2)]=a[++i]||true;}return o;}
const args=parseArgs(process.argv.slice(2)); const ROOT=path.resolve(HERE,args.root||'../zhixu'); const BASE=path.resolve(HERE,'baseline-src'); const label=args.label||'candidate'; const OUT=path.resolve(HERE,args.out||('results/print-order-'+label+'.json'));
const sha=p=>crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex');
const hashRel=rel=>({candidate:sha(path.join(ROOT,rel)),baseline:sha(path.join(BASE,rel)),equal:sha(path.join(ROOT,rel))===sha(path.join(BASE,rel))});
const files=['src/main.js','src/lib/duplex-plan.js','src/lib/print-service.js','src/lib/fitz_sidecar.py'];
const out={schema:'perf-round2-audit/print-order-audit/v1',finishedAt:new Date().toISOString(),root:ROOT,label,sourceHashes:Object.fromEntries(files.map(f=>[f,hashRel(f)])),cases:{},checks:{}};
out.checks.mainUnchanged=out.sourceHashes['src/main.js'].equal; out.checks.duplexPlanUnchanged=out.sourceHashes['src/lib/duplex-plan.js'].equal; out.checks.printServiceUnchanged=out.sourceHashes['src/lib/print-service.js'].equal; out.checks.sidecarUnchanged=out.sourceHashes['src/lib/fitz_sidecar.py'].equal;
const {buildDuplexBackPlan}=require(path.join(ROOT,'src','lib','duplex-plan.js')); const {buildDuplexBackPlan:bp}=require(path.join(BASE,'src','lib','duplex-plan.js'));
for(const [name,pages] of Object.entries({'5-all':[1,2,3,4,5],'5-range-1-3-5':[1,2,3,5],'24-all':Array.from({length:24},(_,i)=>i+1),'odd-only-1-3-5':[1,3,5],'even-only-2-4':[2,4],'single-3':[3]})){
 const selected=Array.from(new Set(pages)).filter(n=>Number.isInteger(n)&&n>=1&&n<=24).sort((a,b)=>a-b); const odd=selected.filter(n=>n%2===1), evenDesc=selected.filter(n=>n%2===0).sort((a,b)=>b-a); const plan=buildDuplexBackPlan(odd,evenDesc), base=Array.isArray(bp(odd,evenDesc))?bp(odd,evenDesc):bp(odd,evenDesc); // both same module signature
 out.cases[name]={selected,duplexOddPass:odd,duplexEvenDescending:evenDesc,duplexBackPlan:plan,duplexBackPlanMatchesBaseline:JSON.stringify(plan)===JSON.stringify(base),blankCount:plan.filter(n=>n===0).length};
}
out.checks.allDuplexPlansMatchBaseline=Object.values(out.cases).every(c=>c.duplexBackPlanMatchesBaseline);
(async()=>{
 let s=null; let fitz=null;
 try{
  const {DocSession}=require(path.join(ROOT,'src','lib','doc-service.js')); fitz=require(path.join(ROOT,'src','lib','fitz-accel.js'));
  s=new DocSession(path.join(HERE,'inputs','docx5.docx'),'docx'); await s.init(); if(s._editorReady) await s._editorReady; if(s.docxPrefetch) await s.docxPrefetch;
  const dir=path.join(HERE,'print-order-tmp',label); fs.rmSync(dir,{recursive:true,force:true}); fs.mkdirSync(path.dirname(dir),{recursive:true});
  const pages=[1,2,3,5]; const t=Date.now(); const prepared=await s.preparePrintImages(pages.slice(),dir); const ms=Date.now()-t;
  out.prepared={requested:pages,count:prepared.length,pageOrder:prepared.map(x=>x.page),names:prepared.map(x=>path.basename(x.path)),ms};
  out.checks.preparedOrderMatchesSelected=JSON.stringify(out.prepared.pageOrder)===JSON.stringify(pages)&&prepared.length===pages.length;
  out.checks.preparedFilesExist=prepared.every(x=>fs.existsSync(x.path));
 } catch(e){ out.error=String(e&&e.stack||e); out.checks.preparedOrderMatchesSelected=false; out.checks.preparedFilesExist=false; }
 finally{ if(s) try{await s.close();}catch{} if(fitz) try{fitz.shutdownFitzAccelerator();}catch{} out.finishedAt=new Date().toISOString(); fs.mkdirSync(path.dirname(OUT),{recursive:true}); fs.writeFileSync(OUT,JSON.stringify(out,null,2)); }
 console.log(JSON.stringify({label,checks:out.checks,prepared:out.prepared,error:out.error?out.error.slice(0,500):null},null,2));
 if(out.error||!Object.values(out.checks).every(Boolean)) process.exitCode=1;
 setTimeout(()=>process.exit(process.exitCode||0),500);
})();
