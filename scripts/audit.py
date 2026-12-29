from pathlib import Path
import os,sqlite3,subprocess as sp,json,re,hashlib,collections
os.chdir(Path(__file__).resolve().parents[1])
db=sqlite3.connect('data/database/WordFamily.sqlite',timeout=100)
q=db.execute
def one(s):return q(s).fetchone()[0]
for line in Path('sources/Sources.txt').read_text().splitlines():
 if line.count('|')==4:
  a=line.split('|');q('insert or replace into sources values(?,?,?,?,?)',a);q('insert or replace into licenses values(?,?)',(a[0],a[3]))
db.commit()
assert one('pragma quick_check')=='ok'
counts=json.loads(Path('build/full/counts.json').read_text())
n=counts['entries']
stats={'raw':dict(q("select * from stages where name!='finish'")),'fields':counts,'percent':{k:round(v*100/n,2) for k,v in counts.items()},'distinct_edges':one('select count(*) from (select distinct base,derived from edges)'),'forms':one('select count(*) from (select distinct lemma,form from forms)'),'aliases':one('select count(distinct form) from aliases')}
db.close()
p=Path('build/full')
logs=Path('reports/build.log').read_text(errors='replace')
skip=collections.Counter(x.split('\t')[0].encode() for x in re.findall(r'Long key text. Skipped line \[(.*)',logs))
out=Path('reports/long-keys.txt')
out.write_bytes(b'\n'.join(skip.keys()))
stats['long_index_skips']=sum(skip.values())
def count(fn):
 e=dict(os.environ,LC_ALL='C',TMPDIR=str(p.resolve()))
 with open(p/fn,'rb') as f,open(p/'sorted','wb') as o:sp.run(['sort','-u','-S','300M'],env=e,stdin=f,stdout=o,check=True)
 return int(sp.check_output(['wc','-l',str(p/'sorted')]).split()[0])
with open(p/'finalkeys','rb') as f,open(p/'norm','wb') as o,open(p/'spell','wb') as d:
 c=0
 for l in f:
  r=l.split(b'\t')
  if skip[r[0]]:skip[r[0]]-=1;continue
  c+=1;o.write(r[0]+b'\n');d.write(r[3]+b'\n')
stats['accepted_records']=c
stats['distinct_index_strings']=count('spell');stats['normalized_keys']=count('norm')
Path('reports/statistics.json').write_text(json.dumps(stats,ensure_ascii=False,indent=2))
print(stats)

