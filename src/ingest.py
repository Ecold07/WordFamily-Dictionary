import os,sqlite3 as sql,sys,json,re,collections as co,unicodedata as ud,gzip,zipfile,subprocess as sp,csv,hashlib,shutil,html as htmlmod,xml.etree.ElementTree as ET
from pathlib import Path
os.chdir(Path(__file__).resolve().parents[1])
raw=Path('data/raw')
db=sql.connect(os.environ.get('WF_DB','data/database/WordFamily.sqlite'),timeout=60)
q=db.execute
db.executescript("""
pragma journal_mode=wal;pragma synchronous=normal;pragma temp_store=memory;pragma cache_size=-220000;
CREATE TABLE IF NOT EXISTS stages(name primary key,rows int);
CREATE TABLE IF NOT EXISTS entries(w text primary key,zh text,ipa text,tags text,frequency int,eng text) without rowid;
CREATE TABLE IF NOT EXISTS senses(w text,pos text,gloss text,src text,extra text);
CREATE TABLE IF NOT EXISTS pronunciations(w text,region text,ipa text,src text);
CREATE TABLE IF NOT EXISTS examples(w text,en text,zh text,src text);
CREATE TABLE IF NOT EXISTS word_forms(lemma text,form text,kind text,src text);
CREATE TABLE IF NOT EXISTS morphemes(w text,part text,kind text,seq int,src text);
CREATE TABLE IF NOT EXISTS derivations(base text,derived text,affix text,src text,pos text);
CREATE TABLE IF NOT EXISTS relations(w text,related text,kind text,src text,context text);
CREATE TABLE IF NOT EXISTS etymologies(w text,body text,src text);
CREATE TABLE IF NOT EXISTS collocations(w text,expression text,src text);
CREATE TABLE IF NOT EXISTS notes(w text,body text,src text);
CREATE TABLE IF NOT EXISTS sources(id text primary key,name text,version text,license text,url text);
CREATE TABLE IF NOT EXISTS licenses(id text primary key,terms text);
CREATE VIEW IF NOT EXISTS translations AS select w,zh as translation,'EC' src from entries where zh<>'' union all select w,gloss,src from senses where src in ('OD','ZH','NA','WF');
CREATE VIEW IF NOT EXISTS synonyms AS select * from relations where kind='synonym';
CREATE VIEW IF NOT EXISTS antonyms AS select * from relations where kind='antonym';
CREATE VIEW IF NOT EXISTS word_families AS select base w,derived member,'down' direction,src from derivations union all select derived,base,'up',src from derivations;
""")
han=re.compile('[\u3400-\u9fff]')
junk=re.compile('[\x00-\x08\x0b-\x1f\x7f\ufffe\uffff]')
html_tag=re.compile(r'</?(?:p|div|span|i|b|u|a|font|sup|sub|small|strong|em|li|ul|ol|table|tr|td|h[1-6]|img)\b[^>]*>',re.I)
br_tag=re.compile(r'<br\s*/?>',re.I)
pua_char=re.compile(r'[\ue000-\uf8ff]')
wiki_file=re.compile(r'\[\[(?:File|Image):[^\]]*\]\]',re.I)
wiki_self=re.compile(r'\(see\s+\[\[#[^\]]*\]\]\)',re.I)
wiki_anchor=re.compile(r'\[\[#[^\]]*\]\]')
wiki_inter=re.compile(r'\[\[[a-z]{2,3}:[^\]]*\]?',re.I)
wiki_pipe=re.compile(r'\[\[[^|\]]+\|([^\]]+)\]\]')
wiki_link=re.compile(r'\[\[([^\]]+)\]\]')
def clean(s):return ' '.join(junk.sub(' ',ud.normalize('NFC',s or '')).split())
def clean_html(s,sep='；'):
 if not s:return ''
 s=br_tag.sub(sep,s)
 s=html_tag.sub('',s)
 s=htmlmod.unescape(s)
 s=pua_char.sub('',s)
 return clean(s)
def clean_wiki(s,is_zh=False):
 if not s:return ''
 s=wiki_file.sub('',s)
 s=wiki_self.sub('',s)
 s=wiki_anchor.sub('',s)
 s=wiki_inter.sub('',s)
 if is_zh:
  s=s.replace('][','；').replace('[[','').replace(']]','')
 else:
  s=wiki_pipe.sub(r'\1',s)
  s=wiki_link.sub(r'\1',s)
 return clean(s)
def word(s):return clean(s).replace('‑','-').replace('‐','-').replace('’',"'")
def valid(w):return w and len(w)<160 and any(c.isalpha() for c in w) and '\ufffd' not in w
def add(t,*r):q('insert into '+t+' values('+','.join(['?']*len(r))+')',r)
def stage(name,f):
 if q('select 1 from stages where name=?',(name,)).fetchone():return
 print('start',name,flush=True)
 with db:
  n=f();add('stages',name,n)
 print(name,n,flush=True)
def ec():
 z=zipfile.ZipFile(raw/'ec.zip')
 with z.open('stardict.db') as src,open('build/ec.db','wb') as f:shutil.copyfileobj(src,f)
 d=sql.connect('file:build/ec.db?mode=ro',uri=True)
 n=0
 for w,zh,ipa,tag,frq,bnc,en,ex in d.execute('select word,translation,phonetic,tag,frq,bnc,definition,exchange from stardict'):
  n+=1;w=word(w);zh=clean_html((zh or '').replace('\\n','；').replace('\n','；'),'；')
  if not valid(w):continue
  if zh:q('insert or ignore into entries values(?,?,?,?,?,?)',(w,zh,clean(ipa),clean(tag),frq or bnc or 0,''))
  for item in (ex or '').split('/'):
   k,_,v=item.partition(':');v=word(v)
   if v and v!=w and k in ('p','d','i','3','s','r','t','0') and valid(v) and ',' not in v:
    a,b=(v,w) if k=='0' else (w,v)
    add('word_forms',a,b,{'p':'过去式','d':'过去分词','i':'现在分词','3':'第三人称单数','s':'复数','r':'比较级','t':'最高级','0':'原形关联'}[k],'EC')
 d.close();return n
def morph():
 n=0
 for line in open(raw/'eng.der'):
  n+=1;a=line.rstrip().split('\t')
  if len(a)!=6:continue
  b,w,p1,p2,m,k=a;b=word(b);w=word(w)
  if not valid(b) or not valid(w) or len(b)<3 or not m.isalpha() or k not in ('prefix','suffix') or b==w:continue
  if k=='prefix':
   if w.lower().replace('-','')!=(m+b).lower().replace('-',''):continue
  else:
   if m in ('est','eth','ed') or not w.endswith(m) or not w.startswith(b[:max(3,len(b)-2)]) or len(w)<=len(b):continue
  add('derivations',b,w,m+'-' if k=='prefix' else '-'+m,'MN',p1+'→'+p2)
 return n
def inf():
 n=0
 for l in open(raw/'eng.inf'):
  n+=1;a=l.strip().split('\t')
  if len(a)!=4:continue
  b,w,k,_=a;b=word(b);w=word(w)
  if w==b or not valid(b) or not valid(w) or len(b)<2 or not w.startswith(b[:max(2,len(b)-2)]) or w in ['better','best','worse','worst']:continue
  typ=next((v for t,v in [('V.PTCP;PST','过去分词'),('V.PTCP;PRS','现在分词'),('PST','过去式'),('3;SG','第三人称单数'),('PL','复数'),('CMPR','比较级'),('SPRL','最高级')] if t in k),None)
  if typ:add('word_forms',b,w,typ,'MN')
 return n
def ml():
 z=zipfile.ZipFile(raw/'mlex.xlsx');s=[''.join(e.itertext()) for e in ET.fromstring(z.read('xl/sharedStrings.xml'))];n=0
 for i in range(2,33):
  for _,r in ET.iterparse(z.open('xl/worksheets/sheet%d.xml'%i)):
   if not r.tag.endswith('}row'):continue
   a={c.get('r')[0]:s[int(c.findtext('{*}v'))] for c in list(r)[:6] if c.get('t')=='s'};r.clear()
   if i==2:a={'B':a.get('E'),'F':a.get('I')}
   if a.get('B') in (None,'Word') or not a.get('F'):continue
   n+=1;w=word(a['B'])
   for j,(p,b,t) in enumerate(re.findall(r'<([^<>]+)<|\(([^()]+)\)|>([^<>]+)>',a['F'])):
    m=p+'-' if p else '-'+t if t else b
    if m.strip('-').isalpha():add('morphemes',w,m,'前缀' if p else '后缀' if t else '词根',j,'ML')
 return n
def oewn():
 by=co.defaultdict(list);key={};ant=[];n=0
 for _,e in ET.iterparse(gzip.open(raw/'oewn.xml.gz')):
  if e.tag=='LexicalEntry':
   w=word(e.find('Lemma').get('writtenForm'));n+=1
   if valid(w):
    for s in e.findall('Sense'):
     sid=s.get('synset');by[sid].append(w);key[s.get('id')]=w
     for rel in s.findall('SenseRelation'):
      if rel.get('relType')=='antonym':ant.append((w,rel.get('target'),sid))
   e.clear()
  elif e.tag=='Synset':
   sid=e.get('id');gloss=clean(e.findtext('Definition'))
   for w in by[sid]:
    if gloss:add('senses',w,e.get('partOfSpeech'),gloss,'WN',sid)
    for other in by[sid]:
     if w!=other:add('relations',w,other,'synonym','WN',sid)
    for rel in e.findall('SynsetRelation'):
     if rel.get('relType')=='hypernym' and by.get(rel.get('target')):add('relations',w,by[rel.get('target')][0],'hypernym','WN',sid)
   e.clear()
 for w,t,i in ant:
  if t in key:add('relations',w,key[t],'antonym','WN',i)
 return n
def simp(rows):
 text='\n'.join(i[2] for i in rows)
 converted=sp.check_output(['build/simplify'],input=text.encode()).decode().split('\n')
 assert len(converted)==len(rows)
 for (w,p,g,src),c in zip(rows,converted):
  if han.search(c):add('senses',w,p,c,src,g if c!=g else '')
def na():
 a=list(csv.reader(open(raw/'naer.csv',encoding='utf-8-sig')))[1:];rows=[]
 for _,en,zh,p,_ in a:
  pc=clean(re.sub(r'<[^>]+>','',p or ''))
  for x in en.split(';'):
   w=word(x.split('{')[0])
   if valid(w):rows.append((w,pc,clean_html(zh,'；'),'NA'))
 if rows:
  ps=list(dict.fromkeys(r[1] for r in rows if r[1]))
  if ps:
   pm=dict(zip(ps,sp.check_output(['build/simplify'],input='\n'.join(ps).encode()).decode().split('\n')))
   rows=[(w,pm.get(p,p),g,s) for w,p,g,s in rows]
  simp(rows)
 return len(a)
def onto(src):
 n=0
 for item in Path('sources/'+src).read_text().split('\n[Term]\n')[1:]:
  n+=1
  if 'is_obsolete: true' in item:continue
  m=re.search(r'(?m)^name: (.*)',item);d=re.search(r'(?m)^def: "(.*?)" \[',item)
  if not m or not d:continue
  w=word(m[1].replace('_',' '))
  if valid(w) and len(w)<65 and not re.search(r'\d{3}|^\w+:|[{}]',w) and len(w.split())<=6:add('senses',w,'',clean(d[1]),src.upper(),item.splitlines()[0][4:])
 return n
def nc():
 n=0
 with zipfile.ZipFile(raw/'ncit.zip').open('Thesaurus.txt') as f:
  for l in f:
   n+=1;code,_,_,names,d,_,status,sem,_=l.decode().rstrip('\r\n').split('\t');w=word(names.split('|')[0])
   if not d or status or not re.fullmatch(r"[A-Za-z][a-zA-Z '-]{2,48}",w) or len(w.split())>4 or not re.search(r'Cell|Molecular|Biolog|Amino Acid|Genetic|Physiolog|Tissue|Anatom|Organism|Laboratory|Pathologic|Body Part|Function|Phenomenon|Enzyme',sem):continue
   if w.istitle() and not re.search(r"\b[A-Z]{2}",w):w=w.lower()
   add('senses',w,sem,clean(d),'NC',code)
 return n
for name in (sys.argv[1:] if __name__=='__main__' else []):
 stage(name,{'EC':ec,'MN':morph,'MI':inf,'ML':ml,'WN':oewn,'NA':na,'SO':lambda:onto('so'),'GO':lambda:onto('go'),'NC':nc}[name])

