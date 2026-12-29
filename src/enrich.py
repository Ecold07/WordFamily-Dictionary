from ingest import *
def ipa(w,sounds,src):
 seen=set()
 for s in sounds:
  ph=clean(s.get('ipa'));ts=set(s.get('tags',[]))
  reg='美' if ts&{'General-American','US','American'} else '英' if ts&{'Received-Pronunciation','UK','British'} else '通用' if not ts else ''
  if reg and ph and (reg,ph) not in seen and len(ph)<100:add('pronunciations',w,reg,ph,src);seen.add((reg,ph))
def forms(w,items,src):
 if w.startswith('-') or w.endswith('-'):return
 for f in items:
  t=set(f.get('tags',[]));v=word(f.get('text') or f.get('form'))
  if not valid(v) or v==w or v.startswith('-') or v.endswith('-') or t&{'obsolete','archaic','rare','nonstandard','error','canonical'}:continue
  if src=='EN' and 'alternative' in t:
   if len(w)>=4 and len(v)>=4 and w.isascii() and v.isascii() and w.isalpha() and v.isalpha() and w.islower() and v.islower():
    add('relations',w,v,'alternative_form','EN','')
   continue
  k=next((k for tag,k in [('plural','复数'),('comparative','比较级'),('superlative','最高级'),('participle','过去分词' if 'past' in t else '现在分词'),('past','过去式'),('third-person','第三人称单数')] if tag in t),None)
  if k and len(v.split())<=len(w.split())+1:add('word_forms',w,v,k,src)
def od():
 p=raw/'distribution.jsonl.gz'
 assert hashlib.sha256(p.read_bytes()).hexdigest()=='69af69cdc685b5dce465613d1cc8fffb598eb46714f57cf73bd6606c2ceb7e43'
 n=0
 for l in gzip.open(p):
  x=json.loads(l);w=word(x['headword']);n+=1
  if not valid(w):continue
  rank=lambda m:{'core':0,'common':1,'rare':3}.get(m.get('priority'),2)
  for g in sorted(x['pos_groups'],key=lambda g:min(map(rank,g['meanings']),default=4)):
   ipa(w,g['pronunciations'],'OD');forms(w,g['forms'],'OD')
   for m in sorted(g['meanings'],key=rank):
    gloss=clean(m.get('short_gloss') or m.get('learner_explanation'))
    if gloss:add('senses',w,g['pos'],gloss,'OD',json.dumps([clean(m.get('learner_explanation')),clean(m.get('usage_note')),g['etymology_id'],m.get('priority')],ensure_ascii=False))
    for e in m.get('examples') or []:
     if e.get('text') and e.get('translation'):add('examples',w,clean(e['text']),clean(e['translation']),'OD')
   for r in g['relations']:
    v=word(r.get('word'));t=r['type']
    if not valid(v) or w==v:continue
    if t in ('synonym','antonym','alternative_form','related_term'):add('relations',w,v,t,'OD',g['pos'])
    if t in ('derived_term','related_term','phrase','collocation') and ' ' in v and w.casefold() in v.casefold().split() and len(v)<80:add('collocations',w,v,'OD')
   if g.get('usage_note'):add('notes',w,clean(g['usage_note']),'OD')
  for e in x['etymologies']:
   if e.get('text'):
    et=clean_wiki(clean_html(e['text'],' '))
    if et:add('etymologies',w,et,'OD')
  if x.get('memory_hook'):add('notes',w,clean(x['memory_hook']),'OD-memory')
 assert n==84212
 return n
def zh():
 rows=[];n=0
 for p in ['zh1','zh2']:
  for l in gzip.open(raw/(p+'.jsonl.gz')):
   n+=1;x=json.loads(l);w=word(x['word'])
   if not valid(w) or x.get('lang_code')!='en':continue
   ipa(w,x.get('sounds',[]),'ZH')
   for s in x['senses']:
    gl=clean_wiki(clean_html('；'.join(s.get('glosses',[])),'；'),is_zh=True)
    if gl and han.search(gl):rows.append((w,x['pos'],gl,'ZH'))
    for e in s.get('examples',[]):
     if e.get('text') and han.search(e.get('translation') or ''):add('examples',w,clean(e['text']),clean(e['translation']),'ZH')
   if len(rows)>20000:simp(rows);rows=[]
 if rows:simp(rows)
 return n
def en():
 n=0;rows=[]
 for line in gzip.open(raw/'en.jsonl.gz'):
  n+=1;x=json.loads(line);w=word(x.get('word'))
  if not valid(w) or x.get('lang_code')!='en' or x['pos'] in ('character','symbol','punct','number') or len(w)>112:continue
  for s in x.get('senses',[]):
   gloss=clean(' · '.join(s.get('glosses',[])))
   if not gloss or '====' in gloss:continue
   if 'form_of' in s and not (w.startswith('-') or w.endswith('-')):
    for alt in s['form_of']:
     lemma=word(alt.get('word'))
     if valid(lemma) and lemma!=w and not (lemma.startswith('-') or lemma.endswith('-')) and len(lemma.split())<=len(w.split()):
      if not (not any(ch in w for ch in " /.'") and any(ch in lemma for ch in " /.*'")):
       add('word_forms',lemma,w,'词形','EN')
   if s.get('tags') and 'no-gloss' in s['tags']:continue
   add('senses',w,x['pos'],clean_html(gloss,'；'),'EN','')
  ipa(w,x.get('sounds',[]),'EN');forms(w,x.get('forms',[]),'EN')
  if x.get('etymology_text'):
   et=clean_wiki(clean_html(x['etymology_text'],' '))
   if et:add('etymologies',w,et,'EN')
  for a in x.get('translations',[]):
   if a.get('code') in ('zh','cmn') and han.search(a.get('word') or ''):rows.append((w,x['pos'],clean(a['word']),'WT'))
  if len(rows)>20000:simp(rows);rows=[]
  for a in x.get('etymology_templates',[]):
   args=a.get('args',{});name=a.get('name','').split(':')[-1]
   if args.get('1')!='en' or name not in ('compound','com','affix','af','prefix','suffix'):continue
   bits=[word(args.get(str(j))) for j in range(2,8) if args.get(str(j))]
   if len(bits)<2 or any(not b.strip('-').isalpha() for b in bits) or ''.join(bits).replace('-','').lower()!=w.replace('-','').lower():continue
   if name=='prefix':bits[0]=bits[0].rstrip('-')+'-'
   if name=='suffix':bits[-1]='-'+bits[-1].lstrip('-')
   for j,b in enumerate(bits):add('morphemes',w,b,'前缀' if b.endswith('-') else '后缀' if b.startswith('-') else '复合成分' if name in ('compound','com') else '词干',j,'EN')
   if len(bits)==2 and sum('-' in b for b in bits)==1:
    b,m=sorted(bits,key=lambda t:'-' in t)
    if len(b)>2:add('derivations',b,w,m,'EN',x['pos'])
   break
 if rows:simp(rows)
 return n
for name in sys.argv[1:]:stage(name,{'EN':en,'OD':od,'ZH':zh}[name])
