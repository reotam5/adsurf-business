"""Inspect portable Docker/OCI archives before loading them."""
import hashlib,json,re,tarfile
DIGEST=re.compile(r'[0-9a-f]{64}')
def identity(path,service,commit,config_id):
 wanted='adsurf-release-'+service+':'+commit;records={};config=None;index=None;manifest=None
 with tarfile.open(path,'r|gz') as tar:
  seen=set()
  for item in tar:
   name=item.name
   if name in seen or name.startswith('/') or '..' in name.split('/') or not (item.isfile() or item.isdir()):raise ValueError('Unsafe image archive member')
   seen.add(name)
   if name in ['manifest.json','index.json'] or name in ['blobs/sha256/'+config_id.removeprefix('sha256:'),config_id.removeprefix('sha256:')+'.json'] or (name.startswith('blobs/sha256/') and item.size<65536):
    if item.size>1024*1024:raise ValueError('Oversized image metadata')
    data=tar.extractfile(item).read();records[name]=data
 if 'manifest.json' not in records:raise ValueError('Missing Docker archive manifest')
 entries=json.loads(records['manifest.json'])
 if len(entries)!=1 or entries[0].get('RepoTags')!=[wanted]:raise ValueError('Unexpected image tags')
 cp=entries[0]['Config']
 if cp!='blobs/sha256/'+config_id.removeprefix('sha256:') and cp!=config_id.removeprefix('sha256:')+'.json':raise ValueError('Wrong archive config identity')
 data=records.get(cp)
 if data is None or 'sha256:'+hashlib.sha256(data).hexdigest()!=config_id:raise ValueError('Image config hash mismatch')
 config=json.loads(data)
 if config.get('architecture')!='amd64' or config.get('os')!='linux' or config.get('config',{}).get('Labels',{}).get('org.opencontainers.image.revision')!=commit:raise ValueError('Image config provenance mismatch')
 allowed={config_id}
 for name,data in records.items():
  if name.startswith('blobs/sha256/'):
   try:j=json.loads(data)
   except (ValueError,UnicodeDecodeError):continue
   if isinstance(j,dict) and isinstance(j.get('config'),dict) and j['config'].get('digest')==config_id:
    digest='sha256:'+hashlib.sha256(data).hexdigest()
    if name!='blobs/sha256/'+digest[7:]:raise ValueError('OCI manifest hash mismatch')
    allowed.add(digest)
 return wanted,allowed,config
