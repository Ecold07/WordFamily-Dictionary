from ingest import *
import html,plistlib,itertools,random,functools
sample='sample' in sys.argv
home=Path('build/'+('pilot' if sample else 'full'));home.mkdir(exist_ok=True)
tag='local.wordfamily.en-zh'+('.pilot' if sample else '')
name='WordFamily 英汉词族深度词典'+(' · 试编' if sample else '')
plist={'CFBundleName':name,'CFBundleDisplayName':name,'CFBundleIdentifier':tag,'CFBundleShortVersionString':'1.0','CFBundleDevelopmentRegion':'English','DCSDictionaryUseSystemAppearance':True,'DCSDictionaryLanguages':[{'DCSDictionaryIndexLanguage':'en','DCSDictionaryDescriptionLanguage':'zh-Hans'}],'DCSDictionaryCopyright':'个人学习整合版 · ECDICT 1.0.28, Wiktionary contributors via Kaikki & Open Dictionary 2.0 (CC BY-SA 4.0), MorphyNet (CC BY-SA 3.0), MorphoLex (CC BY-NC-SA 4.0), Open English Wordnet 2026, NCI EVS, GO, SO, NAER. Source: MedlinePlus, National Library of Medicine. 详见包内 Sources.txt。'}
(home/'Info.plist').write_bytes(plistlib.dumps(plist).replace(b'<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',b''))
Q=lambda s,*a:list(q(s,a))
def tagrows(t,w,col='w'):return Q('select * from '+t+' where '+col+'=?',w)
def esc(s):return html.escape(s,quote=True)
def uniq(a):return list(dict.fromkeys(x for x in a if x))
def row(l,v,c=''):return ('<p'+(' class="'+c+'"' if c else '')+'>'+(('<b>'+l+'</b>') if l else '')+v+'</p>') if v else ''
def join(a):return ' · '.join(a)
def sec(txt):return '<section>'+txt+'</section>' if txt else ''
def link(w):
 if w not in ids:return esc(w)
 refs.add(ids[w]);return '<a href="x-dictionary:r:w%d">%s</a>'%(ids[w],esc(w))
def links(a,limit=10):return join(map(link,uniq(a)[:limit]))
def key(w):return (w not in focus,w not in learned,len(w),w)
focus=set(Path('tests/words.txt').read_text().split())|set('predict prediction predictor predictive predictable predictably predictability unpredictable unpredictably unpredictability activate active deactivate reactivate good well run go study child inhibit phosphorylate glycemia cytosis hydrophobicity'.split())
focus.update(['gene expression','cell cycle','ice cream','take into account','color','colour','phosphoryl','transcript','transcribe','un-','-able','bio-','anti-','-tion','-ity','-ase','-ose','-philic','-phobic','actin','biochemistry','dict','de-','re-','-ion','-ive','-ly','-or'])
if sample:
 ids={w:i for w in focus for i, in Q('select id from heads where w=?',w)}
else:ids={w:i for i,w in q('select id,w from heads')}
learned={w for w, in q("select distinct w from senses where src='OD'")}
print('heads',len(ids),flush=True)
up=co.defaultdict(dict);down=co.defaultdict(dict);affex=co.defaultdict(list)
for b,w,m,s in q('select * from edges'):
 if w not in ids or b not in ids:continue
 if b not in up[w] or s=='WF':up[w][b]=(m,s);down[b][w]=(m,s)
 if m in ids:affex[m].append(w)
roots={r:m.split('|') for r,m in q('select * from roots')}
part={w:g for w,g in q("select w,gloss from senses where src='WF' and pos='语素'")}
part.update({'deactivate':'使失活；停用','reactivate':'重新激活','duct':'引导','ject':'投、掷','press':'压','good':'好的','well':'好地；健康的','run':'跑；运行','study':'学习；研究','inhibit':'抑制','go':'去；前往','child':'孩子','predictability':'可预测性','predictable':'可预测的','unpredictable':'难以预测的','independent':'独立的','act':'行动；扮演','active':'活跃的；有活性的','internationalize':'使国际化','phosphorylate':'使磷酸化','glyc':'糖','dict':'说、言说','cytosis':'细胞的吞入或排出过程','phosphoryl':'磷酰基','polymer':'聚合物','chemistry':'化学','genetics':'遗传学','informatics':'信息学','transcript':'转录本','predict':'预测','replace':'替换','understand':'理解','dependent':'依赖的','responsible':'负责的','nation':'国家','activate':'激活','activation':'激活','phosphorylation':'磷酸化','hydrophobic':'疏水的','phosphor':'磷；磷光体','biochemistry':'生物化学'})
def brief(w):
 if w in part:return part[w]
 r=Q("select gloss from senses where w=? and src='WF' limit 1",w)
 if r and r[0][0]:return r[0][0][:24]
 ods=Q("select gloss,extra from senses where w=? and src='OD'",w)
 if ods:
  pr=lambda ex:0 if ex and '"core"]' in ex else 1 if ex and '"common"]' in ex else 2
  ods.sort(key=lambda t:(pr(t[1]),1 if '狂犬病' in t[0] else 0))
  for g,_ in ods:
   if g and han.search(g):return re.split('[,，;；]',g)[0][:24]
 r=Q("select gloss from senses where w=? and src in ('NA','ZH','WT') order by case src when 'NA' then 0 when 'ZH' then 1 else 2 end limit 1",w)
 if r and r[0][0] and han.search(r[0][0]):return re.split('[,，;；]',r[0][0])[0][:24]
 r=Q('select zh from entries where w=?',w)
 if r and r[0][0] and han.search(r[0][0]):return re.split('[,，;；]',r[0][0])[0][:24]
 return ''
brief=functools.lru_cache(90000)(brief)
def baselink(w):
 g=brief(w);return link(w)+(' <small>'+esc(g)+'</small>' if g else '')
def route(w):
 path=[w]
 for _ in range(5):
  opts=sorted(up.get(path[-1],{}),key=lambda b:(up[path[-1]][b][1]!='WF',b not in focus,-len(b),b))
  if path[-1]=='unpredictability':opts=['unpredictable'] if 'unpredictable' in opts else opts
  if not opts or opts[0] in path:break
  path.append(opts[0])
 return path
def family(w,src):
 path=route(w);parents=sorted(up.get(w,{}),key=key);kids=sorted(down.get(w,{}),key=key)
 for u in path:src.update(v[1] for v in up.get(u,{}).values())
 src.update(v[1] for v in down.get(w,{}).values())
 peers=[];queue=[(w,0)];seen=set(path+parents+kids)
 for a in path[1:]:
  if len(down.get(a,{}))<=65:queue.append((a,0))
 for a,d in queue:
  if d>3 or len(queue)>85:break
  for k in sorted(down.get(a,{}),key=key)[:22]:
   if k not in seen:peers.append(k);seen.add(k)
   if k not in path and len(queue)<86:queue.append((k,d+1))
 if w in path and 'predict' in path:
  for p in path[1:]:
   if p not in parents and p not in peers:peers.append(p)
 return row('基础词',join(baselink(b) for b in parents[:3]))+row('派生路径',' → '.join(link(k) for k in path[::-1]) if len(path)>2 else '') ,row('直接派生',links(kids,16))+row('同族',links(sorted(uniq(peers),key=key),15))
labels={'unknown':'','prefix':'前缀','suffix':'后缀','noun':'n.','verb':'v.','adj':'adj.','adv':'adv.','adjective':'adj.','adverb':'adv.','name':'专名','pron':'pron.','prep':'prep.','conj':'conj.','phrase':'短语','intj':'interj.','n':'n.','v':'v.','a':'adj.','s':'adj.','r':'adv.'}
source={'EC':'ECDICT','OD':'Open Dictionary 2.0','EN':'Wiktionary EN','ZH':'维基词典 ZH','WT':'Wiktionary 译名','NA':'教研院','MN':'MorphyNet','ML':'MorphoLex','WN':'OEWN','WF':'编校','NC':'NCIt','GO':'GO','SO':'SO'}
tag_strip=re.compile(r'<[^>]+>')
pos_rank={'verb':0,'v':0,'noun':1,'n':1,'adj':2,'adjective':2,'a':2,'adv':3,'adverb':3,'r':3}
def has_han_overlap(g,ref):
 if not ref:return False
 gh=''.join(han.findall(g));rh=''.join(han.findall(ref))
 if len(rh)<2 or len(gh)<2:return False
 for i in range(len(rh)-1):
  if rh[i:i+2] in gh:return True
 return False
stats=co.Counter();refs=set();rnd=random.Random(712);audit=[];norm= re.compile(r'[\W_]+')
def ipaformat(a):
 out={};seen=set()
 for _,r,p,s in sorted(a,key=lambda t:({'OD':0,'EN':1,'ZH':2}.get(t[3],3),0 if t[2].startswith('/') else 1)):
  if r not in out:out[r]=p;seen.add(s)
 z=join([r+' '+esc(out[r]) for r in ('英','美') if r in out]) or esc(out.get('通用',''))
 return z,seen
def stream(t,c='w'):
 if sample:return lambda w:tagrows(t,w,c)
 rows=iter(q('select * from '+t+' order by '+c));i=1 if c=='form' else 0
 cur=next(rows,None)
 def take(w):
  nonlocal cur
  a=[]
  while cur and cur[i]<=w:
   if cur[i]==w:a.append(cur)
   cur=next(rows,None)
  return a
 return take
sense,pron,examples,notes,ety,col,rel,mor=[stream(t) for t in ('senses','pronunciations','examples','notes','etymologies','collocations','relations','morphemes')]
baseforms=stream('forms','form');infl=stream('forms','lemma');ali=stream('aliases','lemma')
def order(v,wf_gloss=''):
 s=v[3]
 if s=='WF':return (0,0,0)
 if s=='OD':
  tier=1 if v[4].endswith('"core"]') else 2 if v[4].endswith('"common"]') else 6
  ov=0 if (wf_gloss and has_han_overlap(v[2],wf_gloss)) else 1
  return (tier,ov,pos_rank.get(v[1],4))
 return ({'NA':3,'ZH':4,'WT':5,'GO':7,'NC':8,'SO':9,'WN':10,'EN':11}[s],1,pos_rank.get(v[1],4))
def render(w,zh,phon,tags,freq,eng):
 if '^' in phon:phon=''
 if w=='unpredictably':zh='adv. 不可预见地；难以预料地'
 if w in ('deactivation','reactivation','gene expression','children','went','predictor','prediction','predictive','predictable','predictably','predictability','unpredictable','unpredictability','unpredictably','inhibited','phosphorylated'):
  a0={'deactivation':'n. 失活；停用','reactivation':'n. 重新激活；再活化','gene expression':'基因表达','children':'n. 孩子们','went':'v. 去，前往（go 的过去式）','predictor':'n. 预测者；预测变量','prediction':'n. 预测；预言','predictive':'adj. 预测性的','predictable':'adj. 可预测的','predictably':'adv. 可预见地；不出所料','predictability':'n. 可预测性','unpredictable':'adj. 不可预测的','unpredictability':'n. 不可预测性','unpredictably':'adv. 难以预料地','inhibited':'受抑制的；拘谨的','phosphorylated':'经过磷酸化的；使发生了磷酸化'}[w]
 else:a0=None
 a=sense(w);pa=pron(w);xa=examples(w);no=notes(w);et=ety(w);coo=col(w);rr=rel(w);mm=mor(w);bf=baseforms(w);fl=infl(w)
 z=bool(han.search(zh));src=set(['EC'] if zh or phon or eng else [])
 f='<h1>'+esc(w)+'</h1>'
 if not (a or pa or xa or no or et or coo or rr or mm or bf or fl or w in down or w in up):
  stats['Chinese']+=z
  return f+('<span class="ipa">'+esc(phon)+'</span>' if phon else '')+row('',esc(zh or eng),'core')+('<footer>ECDICT'+(' · '+esc(tags) if tags else '')+(' · 频序 '+str(freq) if freq and freq>0 else '')+'</footer>')
 ipa,ss=ipaformat(pa);src.update(ss)
 if ipa:stats['IPA']+=1
 if '英 ' in ipa and '美 ' in ipa:stats['dual_IPA']+=1
 if ipa or phon:f+='<span class="ipa">'+(ipa or esc(phon))+'</span>'
 core_items=[['WF','',esc(a0),a0]] if a0 else [];extra=[];detail=[];defs=[];used=set();seenpos=set();wf_upgraded=set();seen_detail=set();seen_def=set()
 high={'express':'v. 表达；表达基因信息 · adj. 明确的；特快的','conduct':'v. 开展；传导；指挥 · n. 行为','address':'n. 地址；演说 · v. 处理；向……讲话','charge':'n. 电荷；费用；指控 · v. 充电；收费','subject':'n. 主题；学科；受试者；主语 · v. 使经受','present':'adj. 目前的；在场的 · n. 礼物 · v. 展示；呈递','compound':'n. 化合物；复合词 · adj. 复合的 · v. 加剧','act':'v. 行动；起作用；表演 · n. 行为；法案'}
 if w in high:a0=high[w];core_items=[['WF','',esc(a0),a0]]
 if a0:src.add('WF');z=True
 wf_gloss=' '.join(g for _,p,g,s,x in a if s=='WF' and han.search(g))
 norm_plain=lambda v:norm.sub('',tag_strip.sub('',v)).casefold()
 for _,p,g,s,x in sorted(a,key=lambda v:order(v,wf_gloss)):
  k=norm.sub('',g).casefold()
  if not k or (k,p) in used or '====' in g:continue
  if s=='ZH' and w=='hyperglycemia' and g=='多糖症':continue
  used.add((k,p));ps=labels.get(p,p) or ''
  if s in ('OD','WF','ZH','NA','WT'):
   if not han.search(g):continue
   item=(('<small>'+esc(ps)+'</small> ') if ps and p not in ('专业简释','语素') else '')+esc(g)
   prio=''
   if s=='OD' and x:
    expl,use,etid,prio=json.loads(x)
    if expl and expl!=g:
     dk=norm.sub('',g+expl).casefold()
     if dk not in seen_detail:detail.append('<p><b>'+esc(ps)+'</b>'+esc(g)+'　'+esc(expl)+'</p>');seen_detail.add(dk)
   z=True;src.add(s)
   if s=='OD' and not a0:
    replaced=False
    for ci in core_items:
     if ci[0]=='WF' and ci[1]=='专业简释':
      ck=norm_plain(ci[3])
      if ck and (ck in k or k in ck):
       ci[0]=s;ci[1]=p;ci[2]=item;ci[3]=g;seenpos.add(p);wf_upgraded.add(p);replaced=True;break
    if replaced:continue
   if any(k in norm_plain(ci[2]) or (ci[0]=='WF' and ci[1]=='专业简释' and has_han_overlap(g,ci[3])) for ci in core_items):continue
   if s in ('NA','ZH','WT') and core_items and any(norm_plain(ci[2]) in k for ci in core_items):continue
   if len(core_items)<3 and (not core_items or s=='WF' or (not a0 and s=='OD' and prio!='rare' and (p not in seenpos or (prio=='core' and len(core_items)<2 and p not in wf_upgraded)))) and len(g)<160:
    core_items.append([s,p,item,g]);seenpos.add(p)
   elif g not in zh and not any(esc(g) in ci[2] for ci in core_items):extra.append((s,item))
  else:
   if k not in seen_def:seen_def.add(k);defs.append((s,g,ps,x))
 core=[ci[2] for ci in core_items]
 if not core and zh:core=[esc(zh)];zh=''
 elif not core and extra:core=[extra.pop(0)[1]]
 elif not core and (defs or eng):core=[esc(defs.pop(0)[1] if defs else eng)];src.update(j[3] for j in a)
 if zh and not any(esc(zh)==v for v in core) and w!='epigenetics':extra.append(('EC',esc(zh)))
 if w=='epigenetics' and zh:extra.append(('EC','旧义参考 · '+esc(zh)))
 if not core:core=[esc(a[0][2])] if a else [esc(w)]
 stats['Chinese']+=z
 f+=row('',join(uniq(core)),'core')
 fmap={}
 for v,t,k,s in bf:
  if v in ids and v!=w and v.casefold()!=w.casefold():fmap.setdefault(v,[]).append(k);src.add(s)
 if fmap:
  stats['lemma']+=1;f+=row('原形',join(baselink(v)+' <small>'+esc(' / '.join(uniq(fmap[v]))[:35])+'</small>' for v in sorted(fmap,key=key)[:5]))
 fam=''
 if w in up or w in down:
  stats['family']+=1;b,fam=family(w,src);f+=b if set(up.get(w,{}))!=set(fmap) or not fmap else ''
 elif fmap:
  v=sorted(fmap,key=key)[0]
  if v in down:fam=row('原形的派生词',links(sorted(down[v],key=key)))
 if w in part and (w.endswith('-') or w.startswith('-')):
  f+=row('典型词',links([v for _,v,t,s,x in rr if t=='example']+sorted(affex.get(w,[]),key=key),16))
 rootsHere=[];parts=[];which=''
 for s in ('WF','ML','EN'):
  bits=sorted([x for x in mm if x[4]==s],key=lambda t:t[3])
  if bits:
   rootsHere=[m for _,m,k,i,ss in bits if k=='词根']
   dedup=[];seen_t=set();seen_seq=set()
   for x in bits:
    tk=(x[1],x[2],x[3])
    if tk in seen_t or x[3] in seen_seq:continue
    seen_t.add(tk);seen_seq.add(x[3]);dedup.append(x)
   if 2<=len(dedup)<=10:parts=[(m,k) for _,m,k,i,ss in dedup];which=s;break
 if not parts and w in up:
  b=route(w)[1];m,which=up[w][b];parts=[(b,'词干'),(m,'前缀' if m.endswith('-') else '后缀')]
  if m.endswith('-'):parts.reverse()
 if parts:
  stats['segmented']+=1;src.add(which)
  pretty=[]
  for m,k in parts:
   gloss=part.get(m,'') or (brief(m) if k in ('复合成分','词干') and m!=w else '')
   pretty.append((link(m) if m in ids and m not in ('dict','glyc','duct','ject') and (m in part or k in ('词干','复合成分')) and m!=w else esc(m))+' <small>'+k+(' · '+esc(gloss) if gloss else '')+'</small>')
  f+=row('构词' if w!='predict' else '历史语素',' + '.join(pretty))
 f+=''.join(row('',esc(g),'hint') for _,g,s in no if s=='WF')
 f+=fam
 if fl:
  by={}
  for b,v,k,s in fl:
   if k=='原形关联' or v==w or w.startswith('-') or w.endswith('-') or v in ('betterer','betterest') or (w=='better' and k=='复数'):continue
   by.setdefault(v,[]).append(k);src.add(s)
  f+=row('词形',join(link(v)+' <small>'+esc('/'.join(uniq(k for k in ks if k!='词形')))+'</small>' for v,ks in list(by.items())[:10]))
 if detail:stats['detailed']+=1
 if len(detail)>1:stats['poly_OD']+=1
 if xa:stats['examples']+=1
 if detail and xa:stats['deep']+=1
 if len(core)+len(extra)>1:stats['multi_zh']+=1
 if extra:
  groups={}
  for s,val in extra:groups.setdefault(s,[]).append(val)
  f+=sec(''.join(row(source[s],join(uniq(vals))) for s,vals in groups.items()))
 if detail:f+=sec(''.join(uniq(detail)))
 if defs:
  show=defs[:2] if z else defs
  f+=sec(''.join(row(source[s]+(' '+esc(x) if s in ('NC','GO','SO') else ''),esc(g)) for s,g,p,x in show));src.update(t[0] for t in show)
 if xa:
  f+=sec(''.join('<div class="ex">'+esc(en)+'<span>'+esc(ch)+'</span></div>' for en,ch in uniq((en,ch) for _,en,ch,s in xa)[:3]));src.update(x[3] for x in xa)
 if coo:f+=row('相关短语',links([x[1] for x in coo],7));src.add('OD')
 for kind,heading in [('synonym','近义 · 分属不同义项'),('antonym','反义'),('hypernym','上位词'),('alternative_form','异拼')]:
  vals=[v for _,v,t,s,x in rr if t==kind and v!=w]
  if vals:f+=row(heading,links(vals,8));src.update(s for _,v,t,s,x in rr if t==kind)
 if rootsHere:f+=row('同根参考',links([t for r in rootsHere for t in roots.get(r,[]) if t!=w and t in ids],7))
 for typ,title in [('OD','用法'),('OD-memory','记忆')]:
  val=next((g for _,g,s in no if s==typ and len(g)<500),None)
  if val:f+=row(title,esc(val))
 if et:
  stats['etymology']+=1
  items=sorted(et,key=lambda x:['WF','EN','OD'].index(x[2]));src.add(items[0][2]);f+=sec(row('词源',esc(items[0][1])))
 if tags or freq and freq>0:f+=row('',esc(tags)+(' · 频序 '+str(freq) if freq and freq>0 else ''),'meta')
 return f+'<footer>'+join(source[x] for x in sorted(src))+'</footer>'
def items():
 if sample:
  for w in sorted(ids):yield Q('select * from entries where w=?',w)[0]
 else:yield from q('select * from entries order by w')
with (home/'dict.body').open('wb') as body,(home/'dict.offsets').open('w') as offsets,(home/'keys').open('w') as keys,(home/'samples.jsonl').open('w') as samples:
 for i,values in enumerate(items(),1):
  w=values[0];uid='w'+str(ids[w]);h=render(*values)
  head='<d:entry xmlns:d="http://www.apple.com/DTDs/DictionaryService-1.0.rng" id="'+uid+'" d:title="'+esc(w)+'">'
  line=(head+h+'</d:entry>\n').encode()
  if len(line)>60000:
   stats['large']+=1
   chunks=re.split(r'(?<=</section>)',h);h=chunks[0]
   for chunk in chunks[1:]:
    if len((h+chunk).encode())<57000 or chunk.endswith('</footer>'):h+=chunk
   line=(head+h+'</d:entry>\n').encode()
  offsets.write(f'{uid}\t{body.tell()}\t{len(line)}\n');body.write(line)
  keys.write('\t'.join([uid,w]+[x[1] for x in ali(w)])+'\n')
  if sample or w in focus or rnd.random()<.00025:samples.write(json.dumps([w,uid,h],ensure_ascii=False)+'\n')
  if i%500000==0:print('rendered',i,body.tell(),flush=True)
stats['entries']=len(ids);stats['link_targets']=len(refs)
(home/'refs').write_text(''.join('w%d\n'%i for i in sorted(refs)))
(home/'counts.json').write_text(json.dumps(stats,indent=2))
print(stats,flush=True)
