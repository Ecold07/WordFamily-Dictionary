from pathlib import Path
import os,sys,shutil,plistlib,subprocess as sp,datetime
root=Path(__file__).resolve().parents[1];os.chdir(root)
target=Path.home()/'Library/Dictionaries/WordFamily.dictionary'
src=root/'dist/WordFamily.dictionary'
action=sys.argv[1]
def check(p):
 if p.is_symlink() or plistlib.loads((p/'Contents/Info.plist').read_bytes())['CFBundleIdentifier']!='local.wordfamily.en-zh':raise SystemExit('不是本项目的词典，停止操作')
 for f in ('Body.data','KeyText.index','EntryID.index','KeyText.data','EntryID.data','DefaultStyle.css'):
  if not (p/'Contents/Resources'/f).stat().st_size:raise SystemExit(f)
if action in ('update','uninstall'):
 check(target);backup=root/'dist'/('backup-'+datetime.datetime.now().strftime('%Y%m%d-%H%M%S'))
 if action=='update':check(src)
 target.rename(backup)
 print('已移至',backup)
if action in ('install','update'):
 check(src)
 if target.exists() or target.is_symlink():raise SystemExit('目标存在，未覆盖')
 try:
  target.parent.mkdir(exist_ok=True)
  shutil.copytree(src,target);check(target)
 except Exception:
  if action=='update' and not target.exists():backup.rename(target)
  raise
 print(target)
