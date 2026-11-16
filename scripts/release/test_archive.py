import hashlib,io,json,pathlib,tarfile,tempfile,unittest
from archive import identity
class ArchiveTests(unittest.TestCase):
 def build(self,root,tag=None,link=False,config_bad=False):
  commit='a'*40;config={'architecture':'amd64','os':'linux','config':{'Labels':{'org.opencontainers.image.revision':commit}},'rootfs':{'diff_ids':[]}};data=json.dumps(config).encode();digest=hashlib.sha256(data).hexdigest();oci=json.dumps({'config':{'digest':'sha256:'+digest}}).encode();od=hashlib.sha256(oci).hexdigest();p=pathlib.Path(root)/'image.tar.gz'
  records={'blobs/sha256/'+digest:b'changed' if config_bad else data,'blobs/sha256/'+od:oci,'manifest.json':json.dumps([{'Config':'blobs/sha256/'+digest,'RepoTags':[tag or 'adsurf-release-api:'+commit],'Layers':[]}]).encode()}
  with tarfile.open(p,'w:gz') as t:
   for n,b in records.items():
    i=tarfile.TarInfo(n);i.size=len(b)
    if link:i.type=tarfile.SYMTYPE;i.linkname='/etc/passwd'
    t.addfile(i,io.BytesIO(b))
  return p,commit,'sha256:'+digest,'sha256:'+od
 def test_portable_config_and_oci_identity(self):
  with tempfile.TemporaryDirectory() as d:
   p,c,i,o=self.build(d);tag,allowed,config=identity(p,'api',c,i);self.assertEqual(allowed,{i,o})
 def test_unexpected_tag(self):
  with tempfile.TemporaryDirectory() as d:
   p,c,i,o=self.build(d,tag='production:latest')
   with self.assertRaises(ValueError):identity(p,'api',c,i)
 def test_config_tamper(self):
  with tempfile.TemporaryDirectory() as d:
   p,c,i,o=self.build(d,config_bad=True)
   with self.assertRaises(ValueError):identity(p,'api',c,i)
 def test_link_rejected(self):
  with tempfile.TemporaryDirectory() as d:
   p,c,i,o=self.build(d,link=True)
   with self.assertRaises(ValueError):identity(p,'api',c,i)
