import subprocess as sp,sys,os,json,re,html,random,collections
from pathlib import Path
os.chdir(Path(__file__).resolve().parents[1])
pilot='pilot' in sys.argv;live='installed' in sys.argv
home=Path('build/pilot' if pilot else 'build/full')
app='@local.wordfamily.en-zh'+('.pilot' if pilot else '')
env=dict(os.environ)
if not live:
 t=Path('build/isolated'+('Pilot' if pilot else 'Final')).resolve();f=t/'Library/Dictionaries';f.mkdir(parents=True,exist_ok=True)
 p=f/'WordFamily.dictionary'
 if p.is_symlink():p.unlink()
 bundle=home/'objects/WordFamily.dictionary'
 if not bundle.is_dir():bundle=Path('dist/WordFamily.dictionary')
 p.symlink_to(bundle.resolve());env['CFFIXED_USER_HOME']=str(t)
core=Path('tests/words.txt').read_text().split()
pred='predict prediction predictor predictive predictable predictably predictability unpredictable unpredictably unpredictability'.split()
extra=['gene expression','cell cycle','take into account','ice cream','-able','-tion','bio-','anti-','-ase','-ose','color','colour']
expected={w:(uid,h) for w,uid,h in map(json.loads,open(home/'samples.jsonl'))}
randoms=[w for w in expected if w not in core+pred+extra and len(w)<85]
random.Random(23).shuffle(randoms)
words=list(dict.fromkeys(core+pred+extra+randoms[:320]))
rows={};missing=[];diff=[];bad=[];duplicates=[];links=0;families={};raw={}
for k in range(0,len(words),50):
 res=sp.check_output(['build/lookup',app,*words[k:k+50]],env=env)
 for line in res.splitlines():
  w,a=json.loads(line);matched=[x for x in a if x[0]==w]
  if not matched:missing.append(w);continue
  h=matched[0][1];raw[w]=h
  def plain(s):return ' '.join(html.unescape(re.sub('<[^>]+>',' ',s)).split())
  if w in expected and 'id="'+expected[w][0]+'"' not in h:diff.append(w)
  if '\ufffd' in h or '====翻译' in h:bad.append(w)
  defs=re.findall('<p><b>[^<]*</b>([^<]+)</p>',h)
  if len(defs)!=len(set(defs)):duplicates.append(w)
  if w in pred:families[w]=[v for v in pred if v!=w and '>'+v+'</a>' not in h]
  g=re.search('<p class="core">(.*?)</p>',h)
  lemma=re.search('<b>原形</b>(.*?)</p>',h)
  rows[w]=[plain(g[1])[:130] if g else '',plain(lemma[1]) if lemma else '', 'class="ipa"' in h, '构词</b>' in h or '历史语素' in h, '同族</b>' in h or '直接派生</b>' in h or '基础词</b>' in h]
for w,h in raw.items():
 for ref,t in re.findall(r'href="x-dictionary:r:(w\d+)">([^<]+)</a>',h):
  t=html.unescape(t)
  if t in raw:
   links+=1
   if 'id="'+ref+'"' not in raw[t]:diff.append((w,t))
stats={'指定词':len(core),'精确命中':sum(w in rows for w in core),'首屏中文':sum(bool(re.search('[\u3400-\u9fff]',rows.get(w,[''])[0])) for w in core),'抽样查询总数':len(words),'原生精确匹配':len(rows),'未精确匹配':missing,'乱码或残余标记':bad,'重复段落候选':duplicates,'核对链接':links,'目标或编号不符':diff,'predict各词缺失的同族链接':families}
name='pilot' if pilot else 'installed' if live else 'native'
Path('reports/'+name+'.json').write_text(json.dumps(dict(stats=stats,results=rows),indent=2,ensure_ascii=False))
print(str(stats)[:1250])
print('lemmas',[(w,rows.get(w,['',''])[1]) for w in core[-7:]])
if live:
 out=['# WordFamily 本机原生查词实测','',f'指定词精确命中 {stats["精确命中"]}/43。macOS Dictionary Services 在本机已安装的包中返回以下正文。音标栏包括 ECDICT 旧式注音。图形界面点击和 Force Click 须另验。','','|查询|首屏释义|原形|注音|构词|派生|','|---|---|---|---|---|---|']
 for w in dict.fromkeys(core+pred+extra):
  v=rows.get(w,['未精确匹配','',False,False,False]);out.append('|'+ '|'.join([w,v[0].replace('|','/'),v[1]]+['✓' if i else '—' for i in v[2:]])+'|')
 Path('reports/查词实测.md').write_text('\n'.join(out))

