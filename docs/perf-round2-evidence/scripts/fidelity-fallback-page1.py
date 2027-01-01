import cv2, numpy as np, pathlib, json, hashlib
base=pathlib.Path(r'C:\Users\Shadow\Documents\deepseek-harness\default-workspace\perf-round2-audit\page-images')
names={'normal': base/'candidate'/'before-page1.png','disabled':base/'fallback-disabled'/'page1.png','runtime':base/'fallback-runtime'/'page1.png'}
im={k:cv2.imread(str(v),cv2.IMREAD_GRAYSCALE) for k,v in names.items()}
def ssim(a,b):
    a=a.astype(np.float32); b=b.astype(np.float32); C1=(0.01*255)**2; C2=(0.03*255)**2
    mu1=cv2.GaussianBlur(a,(0,0),1.5); mu2=cv2.GaussianBlur(b,(0,0),1.5); s1=cv2.GaussianBlur(a*a,(0,0),1.5)-mu1*mu1; s2=cv2.GaussianBlur(b*b,(0,0),1.5)-mu2*mu2; s12=cv2.GaussianBlur(a*b,(0,0),1.5)-mu1*mu2
    return float((((2*mu1*mu2+C1)*(2*s12+C2))/((mu1*mu1+mu2*mu2+C1)*(s1+s2+C2))).mean())
for a in names:
 for b in names:
  if a<b: print(a,b,'ssim',ssim(im[a],im[b]),'mae',float(np.mean(np.abs(im[a].astype(float)-im[b].astype(float)))),'diffpx',int((im[a]!=im[b]).sum()))
for k,v in im.items():
    ys,xs=np.where(v<200); print(k,'ink bbox',xs.min(),ys.min(),xs.max(),ys.max(),'ink<200',int((v<200).sum()),'mean',float(v.mean()))
# bbox per row zones for rough scale
for k,v in im.items():
    rows=(v<200).sum(axis=1)>10; yy=np.where(rows)[0]; print(k,'row span',yy.min(),yy.max(),'segments',[(int(g[0]),int(g[-1])) for g in np.split(yy,np.where(np.diff(yy)>1)[0]+1)])