import json, statistics, math
from pathlib import Path
from PIL import Image
import numpy as np, cv2
R=Path(__file__).resolve().parent
cand=json.loads((R/'results/pixel-candidate.json').read_text(encoding='utf-8'))
base=json.loads((R/'results/pixel-baseline.json').read_text(encoding='utf-8'))
def read(p): return np.asarray(Image.open(p).convert('RGB'))
def gray(a): return cv2.cvtColor(a, cv2.COLOR_RGB2GRAY)
def ssim(g1,g2):
    g1=g1.astype(np.float32); g2=g2.astype(np.float32); C1=(0.01*255)**2; C2=(0.03*255)**2
    mu1=cv2.GaussianBlur(g1,(0,0),1.5); mu2=cv2.GaussianBlur(g2,(0,0),1.5)
    s1=cv2.GaussianBlur(g1*g1,(0,0),1.5)-mu1*mu1; s2=cv2.GaussianBlur(g2*g2,(0,0),1.5)-mu2*mu2
    s12=cv2.GaussianBlur(g1*g2,(0,0),1.5)-mu1*mu2
    m=((2*mu1*mu2+C1)*(2*s12+C2))/((mu1*mu1+mu2*mu2+C1)*(s1+s2+C2)); return float(m.mean())
def pair(a,b):
    if a.shape!=b.shape: return {'shapeMismatch':[list(a.shape),list(b.shape)]}
    ga=gray(a); gb=gray(b); d=np.abs(a.astype(np.int16)-b.astype(np.int16)); n=a.shape[0]*a.shape[1]
    ch=int(np.count_nonzero(np.any(d>0,axis=2))); mse=float(np.mean((a.astype(np.float32)-b.astype(np.float32))**2))
    return {'ssim':round(ssim(ga,gb),6),'mae':round(float(d.mean()),4),'changedPct':round(100*ch/n,4),'maxAbs':int(d.max())}
def get(j,stage): return [read(x['file']) for x in j['stages'][stage]['pages']]
def si(rows,k): return round(statistics.mean(r[k] for r in rows),6) if rows and k in rows[0] else None
comparisons={}
for st in ['before','bold','undo','redo']:
    a=get(base,st); b=get(cand,st); rows=[dict(page=i+1,**pair(a[i],b[i])) for i in range(5)]; comparisons['baseVsCandidate_'+st]={'rows':rows,'ssimMean':si(rows,'ssim'),'ssimMin':min(r['ssim'] for r in rows if 'ssim' in r),'maeMean':si(rows,'mae'),'changedPctMean':si(rows,'changedPct')}
    print('BASE vs CAND',st,comparisons['baseVsCandidate_'+st]['ssimMean'],comparisons['baseVsCandidate_'+st]['ssimMin'],comparisons['baseVsCandidate_'+st]['maeMean'],comparisons['baseVsCandidate_'+st]['changedPctMean'])
internal=[('candidate','bold','before'),('candidate','undo','before'),('candidate','redo','bold'),('baseline','bold','before'),('baseline','undo','before'),('baseline','redo','bold')]
for who,st,ref in internal:
    j=cand if who=='candidate' else base; a=get(j,st); b=get(j,ref); rows=[dict(page=i+1,**pair(a[i],b[i])) for i in range(5)]
    comparisons[who+'_'+st+'_vs_'+ref]={'rows':rows,'ssimMean':si(rows,'ssim'),'ssimMin':min(r['ssim'] for r in rows if 'ssim' in r),'maeMean':si(rows,'mae'),'changedPctMean':si(rows,'changedPct')}
    c=comparisons[who+'_'+st+'_vs_'+ref]; print(who,st,'vs',ref,c['ssimMean'],c['ssimMin'],c['maeMean'],c['changedPctMean'] if c['changedPctMean'] is not None else c['rows'][0])
out={'schema':'perf-round2-audit/fidelity-metrics/v1','comparisons':comparisons,'hashes':{'beforeEqual':[x['sha256'] for x in cand['stages']['before']['pages']]==[x['sha256'] for x in base['stages']['before']['pages']],'candUndoEqualsCandBefore':cand['checks']['undoPageHashesEqualBefore'],'baselineUndoEqualsBaselineBefore':base['checks']['undoPageHashesEqualBefore']}}
out['verdict']={'identicalBefore':out['hashes']['beforeEqual'],'candidateEditIsVisible':cand['checks']['boldPageHashesDifferBefore'],'candidateUndoRestoresOriginalPixels':cand['checks']['undoPageHashesEqualBefore'],'candidateRedoRestoresBoldPixels':cand['checks']['redoPageHashesEqualBold'],'baselineUndoRestoresOriginalPixels':base['checks']['undoPageHashesEqualBefore']}
(R/'results/fidelity-round2-metrics.json').write_text(json.dumps(out,ensure_ascii=False,indent=2),encoding='utf-8')
print('VERDICT',json.dumps(out['verdict']))