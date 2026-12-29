from pathlib import Path
import concurrent.futures as cf,subprocess as sp,sys,os,hashlib,json
os.chdir(Path(__file__).resolve().parents[1])
for folder in ['data/raw','sources','licenses','build','data/database','data/processed','dist','reports']:Path(folder).mkdir(parents=True,exist_ok=True)
def get(line):
 name,url=line.strip().split()
 dst=Path(name); partial=Path(name+'.part')
 if not dst.exists():
  r=sp.run(['curl','-fsSL','--retry','3','--retry-all-errors','--connect-timeout','15','--speed-limit','1000','--speed-time','60','-C','-','-o',str(partial),url],capture_output=True)
  if r.returncode:print(name,r.stderr.decode()[-180:],flush=True);return
  partial.rename(dst)
 print(name,dst.stat().st_size,flush=True)
with cf.ThreadPoolExecutor(6) as pool:list(pool.map(get,[l for l in Path(sys.argv[1] if len(sys.argv)>1 else 'sources/datasets.txt').read_text().splitlines() if l.strip() and not l.startswith('#')]))
