import subprocess as sp,concurrent.futures as ft,sys,re,os,shutil
from pathlib import Path
name=sys.argv[1]
url=dict(x.split() for f in ['urls','more','extra'] for x in Path('sources/'+f+'.txt').read_text().splitlines() if x.strip())[name]
target=Path(name)
if target.exists():sys.exit()
tmp=Path('build')/target.name
tmp.mkdir(exist_ok=True)
def run(a,b,p):
 h=sp.check_output(['curl','-fsSL','--retry','3','--retry-all-errors','--max-time','170','-r',f'{a}-{b}','-D','-','-o',str(p),url])
 m=re.findall(rb'(?im)^content-range: bytes (\d+)-(\d+)/(\d+)',h)[-1]
 assert int(m[0])==a and int(m[1])==b and p.stat().st_size==b-a+1
 return int(m[2])
size=run(0,20,tmp/'probe')
step=4194304
def work(a):
 p=tmp/str(a);b=min(size,a+step)-1
 if not p.exists() or p.stat().st_size!=b-a+1:
  assert run(a,b,p.with_suffix('.part'))==size
  p.with_suffix('.part').rename(p)
 print(a,flush=True)
with ft.ThreadPoolExecutor(int(sys.argv[2])) as pool:list(pool.map(work,range(0,size,step)))
with (tmp/'out').open('wb') as f:
 for a in range(0,size,step):
  with (tmp/str(a)).open('rb') as g:shutil.copyfileobj(g,f)
if not target.exists():(tmp/'out').rename(target)
shutil.rmtree(tmp)
