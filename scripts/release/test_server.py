import hashlib,importlib.util,io,pathlib,tarfile,tempfile,unittest
spec=importlib.util.spec_from_file_location('server',pathlib.Path(__file__).with_name('server.py'));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
class ServerTests(unittest.TestCase):
 def test_only_fixed_commands(self):
  for x in ['bash','deploy main abc','deploy '+'a'*40+' '+'b'*64+'; id','validate ../../x x']:self.assertIsNone(m.COMMAND.fullmatch(x))
  self.assertTrue(m.COMMAND.fullmatch('validate '+'a'*40+' '+'b'*64))
 def test_transport_corruption(self):
  with tempfile.TemporaryDirectory() as t:
   with self.assertRaises(ValueError):m.receive(io.BytesIO(b'abc'),pathlib.Path(t)/'bundle','0'*64)
 def test_path_traversal_rejected(self):
  with tempfile.TemporaryDirectory() as t:
   p=pathlib.Path(t)/'bad.tar'
   with tarfile.open(p,'w') as tar:
    x=tarfile.TarInfo('../../escape');x.size=1;tar.addfile(x,io.BytesIO(b'x'))
   with self.assertRaises(ValueError):m.unpack(p,pathlib.Path(t))
 def test_symlink_rejected(self):
  with tempfile.TemporaryDirectory() as t:
   p=pathlib.Path(t)/'bad.tar'
   with tarfile.open(p,'w') as tar:
    for name in ['api.tar.gz','manifest.json','web.tar.gz']:
     x=tarfile.TarInfo(name);x.type=tarfile.SYMTYPE;x.linkname='/etc/passwd';tar.addfile(x)
   with self.assertRaises(ValueError):m.unpack(p,pathlib.Path(t))
if __name__=='__main__':unittest.main()
