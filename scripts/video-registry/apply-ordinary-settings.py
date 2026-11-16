from pathlib import Path
import json,re
root=Path(__file__).resolve().parents[2];plan=json.loads((root/'scripts/video-registry/ordinary-settings-20261113.json').read_text());p=root/'apps/api/src/video-models.ts';s=p.read_text()
for id,change in plan['models'].items():
 match=re.search(r'(?m)^  \{\n(?:    //[^\n]*\n)*    id: '+re.escape(json.dumps(id))+r',',s)
 if not match:raise ValueError('Missing model block '+id)
 end=s.find('\n  },',match.end());assert end>0
 block=s[match.start():end]
 if '    advanced: [' in block:
  pos=block.index('    advanced: [')+len('    advanced: [');depth=1;quote=None;escape=False;i=pos
  while depth:
   c=block[i]
   if quote:
    if escape:escape=False
    elif c=='\\':escape=True
    elif c==quote:quote=None
   elif c in ['"',"'"]:quote=c
   elif c=='[':depth+=1
   elif c==']':depth-=1
   i+=1
  existing=block[pos:i-1]
  additions=[a for a in change['advanced'] if 'key: '+json.dumps(a['key']) not in existing and '"key": '+json.dumps(a['key']) not in existing]
  block=block[:i-1]+(', ' if existing.strip() and additions else '')+', '.join(json.dumps(a,ensure_ascii=False) for a in additions)+block[i-1:]
 else:block+='\n    advanced: '+json.dumps(change['advanced'],ensure_ascii=False)+','
 s=s[:match.start()]+block+s[end:]
p.write_text(s)
