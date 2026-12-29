from ingest import *
def manual():
 # Individual editorial checks, not a general suffix rule.
 parts={}
 for l in Path('data/processed/parts.tsv').read_text().splitlines():
  m,g,*ex=l.split();parts[m]=(g,ex)
 for m,(g,ex) in parts.items():
  add('senses',m,'语素',g,'WF','')
  for w in ex:add('relations',m,w,'example','WF','')
 for w,seg in {
 'glycolysis':'glyco- -lysis','gluconeogenesis':'gluco- neo- -genesis','hypoglycemia':'hypo- glyc -emia','hyperglycemia':'hyper- glyc -emia',
 'hydrophobic':'hydro- -phobic','hydrophilic':'hydro- -philic','endocytosis':'endo- cytosis','exocytosis':'exo- cytosis','polymerase':'polymer -ase',
 'transcriptome':'transcript -ome','phosphorylation':'phosphoryl -ation','dephosphorylation':'de- phosphorylation','hyperphosphorylation':'hyper- phosphorylation',
 'immunohistochemistry':'immuno- histo- chemistry','bioinformatics':'bio- informatics','biochemistry':'bio- chemistry','epigenetics':'epi- genetics',
 'unpredictability':'un- predict -able -ity','predictability':'predict -able -ity','unpredictably':'un- predict -able -ly','predictably':'predict -able -ly','predictable':'predict -able','unpredictable':'un- predict -able',
 'irreplaceable':'ir- replace -able','independence':'in- dependent -ence','responsibility':'responsible -ity','misunderstanding':'mis- understand -ing',
 'internationalization':'inter- nation -al -ize -ation','transcription':'transcript -ion','activation':'activate -ion','deactivation':'de- activation','reactivation':'re- activation'
 }.items():
  for j,m in enumerate(seg.split()):add('morphemes',w,m,'组合形式' if m in 'glyco- hydro- gluco- histo- bio- immuno-'.split() else '前缀' if m.endswith('-') else '后缀' if m.startswith('-') else '词干',j,'WF')
 for b,w,m in [('predictable','predictability','-ity'),('predictable','predictably','-ly'),('unpredictable','unpredictably','-ly'),('phosphorylate','phosphorylation','-ion'),('depend','dependent','-ent'),('cytosis','endocytosis','endo-'),('cytosis','exocytosis','exo-')]:
  add('derivations',b,w,m,'WF','')
 for w,g in {'phosphorylation':'磷酸化','dephosphorylation':'去磷酸化','hyperphosphorylation':'过度磷酸化','glycolysis':'糖酵解','gluconeogenesis':'糖异生（糖质新生）','hypoglycemia':'低血糖','hyperglycemia':'高血糖','hydrophobic':'疏水的','hydrophilic':'亲水的','endocytosis':'胞吞作用（内吞作用）','exocytosis':'胞吐作用（外排作用）','polymerase':'聚合酶','transcriptome':'转录组','bioinformatics':'生物信息学','immunohistochemistry':'免疫组织化学','epigenetics':'表观遗传学','cytosis':'细胞的胞吞或胞吐过程','phosphoryl':'磷酰基','transcription':'转录；转写；抄录','neogenesis':'新生；新形成'}.items():
  add('senses',w,'专业简释',g,'WF','')
 for w,g in {'unpredictability':'-able 接 -ity 时变为 -ability。','predictability':'-able 接 -ity 时变为 -ability。','responsibility':'-ible 接 -ity 时变为 -ibility。','predictably':'-able 接 -ly 时变为 -ably。','unpredictably':'-able 接 -ly 时变为 -ably。','irreplaceable':'否定前缀 in- 在 r 前同化为 ir-。','independence':'词尾 -ent 在名词中对应 -ence。','internationalization':'-ize 去掉末尾的 e，再接 -ation。','phosphorylation':'与动词 phosphorylate 对应。名词形式去掉末尾的 e，再接 -ion。'}.items():add('notes',w,g,'WF')
 add('etymologies','predict','拉丁语 praedicō（预先说出），由 prae-（在前）与 dīcō（说）构成。过去分词为 praedictus。','WF')
 return len(parts)
if 'reclean' in sys.argv:
 q("delete from stages where name in ('WF','finish')")
 for t in ('senses','relations','morphemes','derivations','notes','etymologies'):
  q(f"delete from {t} where src='WF'")
 db.commit()
stage('WF',manual)
def finish():
 for tbl in ('heads','edges','forms','aliases','roots'):q(f'drop table if exists {tbl}')
 # 1. Clean NA discipline tags (strip HTML <p> and convert Traditional -> Simplified)
 na_pos=[r[0] for r in q("select distinct pos from senses where src='NA' and pos<>''").fetchall()]
 if na_pos:
  stripped=[clean(re.sub(r'<[^>]+>','',p)) for p in na_pos]
  conv=sp.check_output(['build/simplify'],input='\n'.join(stripped).encode()).decode().split('\n')
  assert len(conv)==len(na_pos)
  for old,new in zip(na_pos,conv):
   if old!=new:q("update senses set pos=? where src='NA' and pos=?",(new,old))
 # 2. Clean HTML tags, entities, PUA chars, and wiki markup (preserving <英>/<美>/<物> labels)
 for w,zh in q("select w,zh from entries where zh like '%<%' or zh like '%&%'").fetchall():
  cz=clean_html(zh,'；')
  if cz!=zh:q('update entries set zh=? where w=?',(cz,w))
 # Remove unbacked ECDICT English-only entries (Urban Dictionary slang) & blank remaining fallback eng
 q("delete from entries where zh='' and eng<>'' and not exists (select 1 from senses s where s.w=entries.w)")
 q("update entries set eng='' where zh='' and eng<>''")
 # Clean ZH wiki markup / HTML entities & EN HTML entities (leave GO chemical brackets untouched)
 for rid,g in q("select rowid,gloss from senses where src='ZH' and (gloss like '%[[%' or gloss like '%&%' or gloss like '%<%')").fetchall():
  cg=clean_wiki(clean_html(g,'；'),is_zh=True)
  if cg!=g:
   if cg:q('update senses set gloss=? where rowid=?',(cg,rid))
   else:q('delete from senses where rowid=?',(rid,))
 ent_re=re.compile(r'&(?:amp|lt|gt|quot|nbsp|#\d+|#x[0-9a-f]+);',re.I)
 for rid,g in q("select rowid,gloss from senses where src='EN' and gloss like '%&%'").fetchall():
  if ent_re.search(g):
   cg=clean_html(g,'；')
   if cg!=g:q('update senses set gloss=? where rowid=?',(cg,rid))
 for rid,b in q("select rowid,body from etymologies where body like '%[[%'").fetchall():
  cb=clean_wiki(b)
  cb=clean(re.sub(r'\[\[(?:File|Image):.*$','',cb,flags=re.I))
  if cb!=b:
   if cb:q('update etymologies set body=? where rowid=?',(cb,rid))
   else:q('delete from etymologies where rowid=?',(rid,))
 # 3. Preserve clean symmetric spelling variants into relations, then purge noisy word_forms
 for t,col in [('word_forms','lemma'),('word_forms','form'),('relations','w'),('senses','w')]:q(f'create index if not exists i_{t}_{col} on {t}({col})')
 q("""insert into relations(w,related,kind,src,context)
  select distinct f1.form,f1.lemma,'alternative_form','EN',''
  from word_forms f1
  join word_forms f2 on f1.form=f2.lemma and f1.lemma=f2.form
  join entries e1 on e1.w=f1.form
  join entries e2 on e2.w=f1.lemma
  where f1.kind='异拼' and f2.kind='异拼'
    and length(f1.form)>=4 and length(f1.lemma)>=4
    and f1.form glob '[a-z]*' and f1.lemma glob '[a-z]*'
    and not (f1.form glob '*[^a-z]*') and not (f1.lemma glob '*[^a-z]*')
    and ((e1.frequency between 1 and 30000) or exists (select 1 from senses s where s.w=f1.form and s.src='OD'))
    and ((e2.frequency between 1 and 30000) or exists (select 1 from senses s where s.w=f1.lemma and s.src='OD'))
    and not exists (select 1 from relations r where r.w=f1.form and r.related=f1.lemma and r.kind='alternative_form')""")
 q("delete from word_forms where kind='异拼'")
 q("delete from word_forms where form like '-%' or form like '%-' or lemma like '-%' or lemma like '%-'")
 q("delete from word_forms where instr(form,' ')=0 and instr(form,'/')=0 and instr(form,'.')=0 and instr(form,'''')=0 and (instr(lemma,' ')>0 or instr(lemma,'/')>0 or instr(lemma,'.')>0 or instr(lemma,'*')>0 or instr(lemma,'''')>0)")
 q("delete from word_forms where instr(form,'-')=0 and instr(lemma,'-')>0")
 q("""delete from word_forms where kind='原形关联' and src='EC'
  and lower(substr(lemma,1,1))!=lower(substr(form,1,1))
  and (lower(lemma)||'='||lower(form)) not in ('go=went','good=better','well=better','good=best','well=best','bad=worse','bad=worst','be=am','be=is','be=are','be=was','be=were','be=been','be=being','i=me','we=us','he=him','she=her','they=them')""")
 q("""delete from word_forms
  where lower(form)!=lower(lemma)
    and exists (select 1 from entries ef where ef.w=word_forms.form and ef.frequency between 1 and 5000)
    and not exists (select 1 from entries el where el.w=word_forms.lemma and el.frequency between 1 and 15000)""")
 q("""delete from word_forms
  where src='EN' and kind='词形' and lower(form)!=lower(lemma)
    and exists (select 1 from entries ef where ef.w=word_forms.form and ef.frequency between 5001 and 20000)
    and not exists (select 1 from entries el where el.w=word_forms.lemma and el.frequency>0)
    and not exists (select 1 from senses s where s.w=word_forms.lemma and s.src='OD')
    and lower(substr(form,1,max(3,length(lemma)-2)))!=lower(substr(lemma,1,max(3,length(lemma)-2)))""")
 # 4. Fix bad MorphoLex entry & remove exact duplicate rows across tables
 q("delete from morphemes where w='study' and src='ML'")
 q("delete from morphemes where rowid not in (select min(rowid) from morphemes group by w,part,kind,seq,src)")
 q("delete from etymologies where rowid not in (select min(rowid) from etymologies group by w,body,src)")
 q("delete from senses where rowid not in (select min(rowid) from senses group by w,pos,gloss,src)")
 q("delete from examples where rowid not in (select min(rowid) from examples group by w,en,zh,src)")
 q("delete from notes where rowid not in (select min(rowid) from notes group by w,body,src)")
 q("delete from word_forms where (lemma='go' and form='went' and kind!='过去式') or lemma='went' or lemma like '-%' or lemma like '%-' or (lemma='better' and (kind='复数' or form in ('betterer','betterest'))) or (lemma in ('phosphorylate','inhibit','predict','activate','transcribe') and kind='复数') or (lemma='run' and form='Runnings') or (lemma='running' and form='Runnings') or (lemma='GO' and lower(form) in ('went','gone','going','goes'))")
 q("delete from word_forms where src='EC' and kind='复数' and exists (select 1 from entries e where e.w=word_forms.lemma and e.zh like 'v%' and instr(e.zh,'n.')=0)")
 # Reject unstable mappings and retain evidence for individual observations.
 q("delete from word_forms where lemma=form or form in ('children','better','went','running','studies','inhibited','phosphorylated') and (form||'='||lemma) not in ('children=child','went=go','better=well','better=good','running=run','studies=study','inhibited=inhibit','phosphorylated=phosphorylate') or (lemma='children' and form='childrens') or (lemma='better' and form='betters' and kind='复数') or instr(form,'�')>0")
 q("delete from senses where instr(gloss,'====')>0 or (w='hyperglycemia' and gloss='多糖症') or (w='hydrophobic' and gloss='恐心病的') or instr(gloss,'�')>0")
 q("delete from derivations where (derived='running' and base!='run') or (derived in ('went','children','better','inhibited','studies','phosphorylated')) or (length(derived)<=length(base) and src!='WF') or base=derived or (derived='activation' and base='active') or (derived='hydrophobic' and base='hydrophobia') or (derived='predictability' and base='predict') or (derived='internationalization' and base='international') or (derived in ('unpredictability','predictability','predictable','unpredictable','predictably','unpredictably') and base not in ('predict','predictable','predictability','unpredictable'))")
 q("delete from word_forms where kind='原形关联' and src='EC' and (lemma,form) in (select lemma,form from word_forms where kind<>'原形关联')")
 for t,col in [('senses','w'),('examples','w'),('pronunciations','w'),('collocations','w'),('etymologies','w'),('notes','w'),('relations','w'),('morphemes','w'),('derivations','base'),('derivations','derived'),('word_forms','lemma'),('word_forms','form')]:q(f'create index if not exists i_{t}_{col} on {t}({col})')
 q("insert or ignore into entries select distinct w,'','','',0,'' from senses")
 q("create table heads(id integer primary key,w text unique)")
 q("insert into heads(w) select w from entries order by w")
 q("create table edges as select distinct d.base,d.derived,d.affix,d.src from derivations d join heads a on a.w=d.base join heads b on b.w=d.derived")
 q('create index ie1 on edges(base)');q('create index ie2 on edges(derived)')
 q("create table forms as select distinct lemma,form,kind,src from word_forms f join heads h on h.w=f.lemma where length(form)<115 and (length(lemma)>=2 or src='OD') and (instr(form,' ')=0 or instr(lemma,' ')>0 or kind in ('比较级','最高级'))")
 q("create index iform on forms(form)");q("create index ilemma on forms(lemma)")
 q("create table aliases as select distinct f.lemma,f.form from forms f left join heads h on h.w=f.form where h.w is null")
 q("create index ialias on aliases(lemma)")
 q("create table roots as select part,group_concat(w,'|') members from (select distinct m.part,m.w from morphemes m join heads h on h.w=m.w where m.kind='词根' and length(m.part)>=3 order by length(m.w),m.w) group by part having count(*) between 2 and 45")
 return q("select count(*) from heads").fetchone()[0]
if 'finish' in sys.argv or 'reclean' in sys.argv:stage('finish',finish)
db.execute('pragma wal_checkpoint(truncate)')

