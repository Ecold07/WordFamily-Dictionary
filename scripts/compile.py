"""Use the Apple DDK package, body, normalization, trie and reference builders.
The renderer writes DDK body/offset streams directly, avoiding multi-GB Perl DOM copies."""
from pathlib import Path
import os,subprocess as sp,sys,shutil,time,itertools,plistlib,sqlite3
project=Path(__file__).resolve().parents[1];os.chdir(project)
def find_ddk():
 env=os.environ.get('WORD_FAMILY_DDK')
 if env:return Path(env).expanduser().resolve()
 local=project/'tools/devkit/Dictionary Development Kit/bin'
 if (local/'add_body_record').exists():return local.resolve()
 cfg=project/'sources/ddk-path.txt'
 if cfg.exists() and cfg.read_text().strip():return Path(cfg.read_text().strip()).expanduser().resolve()
 raise SystemExit('Apple Dictionary Development Kit not found. Set WORD_FAMILY_DDK or place it under tools/devkit/Dictionary Development Kit/bin')
kit=find_ddk()
if not (kit/'add_body_record').exists():raise SystemExit(f'add_body_record not found under {kit}')
sample='sample' in sys.argv
root=project/'build'/('pilot' if sample else 'full')
os.chdir(root)
obj=root/'objects'
if obj.exists():shutil.rmtree(obj)
obj.mkdir()
bundle=obj/'WordFamily.dictionary';info=bundle/'Contents/Info.plist';resources=bundle/'Contents/Resources'
def run(*args,stdin=None,stdout=None):
 a=list(map(str,args));a[0]=str(kit/a[0]) if '/' not in a[0] else a[0]
 print(time.ctime(),Path(a[0]).name,flush=True)
 with open(stdin or os.devnull,'rb') as i,open(stdout or os.devnull,'wb') as o:sp.run(a,stdin=i,stdout=o,check=True)
run('/usr/bin/xsltproc',kit/'extract_property.xsl','Info.plist',stdout='properties')
run('generate_dict_template.sh','-c','1','-t','1','-v','3','properties',stdout='template.plist')
run('make_dict_package',bundle,'template.plist')
run('add_body_record',bundle,'Body.data','dict.offsets','dict.body',stdout='bodyids')
refs=set(Path('refs').read_bytes().splitlines())
with open('refids','wb') as r,open('mapping','wb') as out,open('keys','rb') as keys,open('bodyids','rb') as body:
 for a,b in itertools.zip_longest(keys,body):
  uid,w,*aliases=a.rstrip(b'\n').split(b'\t');i,j=b.rstrip().split(b'\t')
  assert i==uid
  if i in refs:r.write(b);refs.remove(i)
  for v in [w]+aliases:out.write(b'\t'.join((v,j,b'0',v,b'',b'',w))+b'\n')
assert not refs
run('normalize_key_text',stdin='mapping',stdout='normalized')
run('add_supplementary_key',stdin='normalized',stdout='expanded')
with open('expanded','rb') as src,open('finalkeys','wb') as out:
 prev=b'';seen=set()
 for l in src:
  a=l.split(b'\t',2)
  if len(a)<3 or not a[0]:continue
  if a[1]!=prev:seen.clear();prev=a[1]
  if l not in seen:out.write(l);seen.add(l)
run('build_key_index',bundle,'KeyText.index','finalkeys','10.11')
run('build_reference_index',bundle,'EntryID.index','refids')
run('/usr/bin/plutil','-convert','xml1','-o','rw.plist',info)
run('make_readonly.pl',stdin='rw.plist',stdout=info)
meta=plistlib.loads(info.read_bytes())
meta['DCSDictionaryUseSystemAppearance']=True
info.write_bytes(plistlib.dumps(meta,fmt=plistlib.FMT_BINARY))
shutil.copyfile(project/'templates/style.css',resources/'DefaultStyle.css')
if (project/'sources/Sources.txt').exists():shutil.copyfile(project/'sources/Sources.txt',resources/'Sources.txt')
meta=plistlib.loads(info.read_bytes());assert meta['CFBundleIdentifier'].startswith('local.wordfamily.') and meta.get('DCSDictionaryUseSystemAppearance') is True
print('done',bundle,time.ctime())
