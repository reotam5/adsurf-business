"""Real receiver orchestration with fake Docker/network, never production effects."""
import hashlib,importlib.util,io,json,os,pathlib,sys,tarfile,tempfile,unittest,yaml
from unittest.mock import patch
spec=importlib.util.spec_from_file_location('receiver',pathlib.Path(__file__).with_name('server.py'));r=importlib.util.module_from_spec(spec);spec.loader.exec_module(r)
class Rehearsal(unittest.TestCase):
 def exercise(self,failure=None,runtime_shape=None):
  with tempfile.TemporaryDirectory() as d:
   root=pathlib.Path(d);state=root/'state';state.mkdir()
   if failure!='disabled':(state/'ENABLED').touch()
   base=root/'compose.yml';old={'services':{'api':{'image':'mutable-api','volumes':[]},'web':{'image':'mutable-web'},'worker':{'image':'keep-worker'}}};base.write_text(yaml.safe_dump(old));original=base.read_bytes()
   commit='a'*40;images={}
   for n in ['api','web']:
    data=(n+' image').encode();(root/(n+'.tar.gz')).write_bytes(data);images[n]={'file':n+'.tar.gz','sha256':hashlib.sha256(data).hexdigest(),'id':'sha256:'+('1' if n=='api' else '2')*64}
   runtime_ids={n:('sha256:'+('3' if n=='api' else '4')*64 if runtime_shape else images[n]['id']) for n in images}
   manifest={'schema':1,'commit':commit,'images':images,'scope':{'services':['api','web'],'schema':'verify-only','worker':'retain-current'}};(root/'manifest.json').write_text(json.dumps(manifest));buf=io.BytesIO()
   with tarfile.open(fileobj=buf,mode='w') as t:
    for n in ['manifest.json','api.tar.gz','web.tar.gz']:t.add(root/n,arcname=n)
   body=buf.getvalue();checksum=hashlib.sha256(body).hexdigest();calls=[];switched=False
   def call(args,**kw):
    nonlocal switched
    calls.append(args)
    if 'config' in args and failure=='preflight':raise ValueError('bad compose')
    if 'up' in args:switched=True
    if args[:3]==['docker','image','inspect']:
     n='api' if 'api' in args[-1] else 'web';return json.dumps([{'Id':('sha256:'+'f'*64 if failure=='loaded_id' else runtime_ids[n]),'Architecture':'amd64','RootFS':{'Layers':['sha256:'+'f'*64] if failure=='loaded_layers' else []},'Config':{'Labels':{'org.opencontainers.image.revision':commit}}}]).encode()
    if args[:2]==['docker','inspect']:
     n='api' if '-api-' in args[-1] else 'web';return json.dumps([{'Image':runtime_ids[n] if switched else 'sha256:'+'9'*64}]).encode()
    return b''
   def identity(path,n,c,i):return 'adsurf-release-'+n+':'+c,{i,runtime_ids[n]},{'rootfs':{'diff_ids':[]}}
   stdin=type('Input',(),{'buffer':io.BytesIO(b'token\n'+body)})();schema=ValueError('schema') if failure=='schema' else None
   with patch.object(r,'cleanup_old_images'),patch.object(r,'ROOT',state),patch.object(r,'BASE',base),patch.object(r,'schema_check',side_effect=schema),patch.object(r,'verify_oidc',return_value='123-1'),patch.object(r,'healthy',side_effect=[False,True] if failure=='health' else [True]),patch.object(r,'call',side_effect=call),patch('archive.identity',side_effect=identity),patch.object(r.shutil,'disk_usage',return_value=type('Disk',(),{'free':10*1024**3})()),patch.object(sys,'stdin',stdin),patch.dict(os.environ,{'SSH_ORIGINAL_COMMAND':'deploy '+commit+' '+checksum}):
    if failure:
     with self.assertRaises((RuntimeError,ValueError)):r.main()
    else:r.main()
    c=yaml.safe_load(base.read_text());self.assertEqual(c['services']['worker'],old['services']['worker'])
    if failure=='health':
     for n in ['api','web']:self.assertEqual(c['services'][n]['image'],'sha256:'+'9'*64)
    elif failure:self.assertEqual(base.read_bytes(),original)
    else:self.assertEqual(c['services']['api']['image'],runtime_ids['api'])
    if failure!='disabled':
     with self.assertRaises(FileExistsError):r.main()
   up=[x for x in calls if 'up' in x];self.assertEqual(len(up),2 if failure=='health' else 0 if failure else 1)
 def test_graph_bound_postload_form(self):self.exercise(runtime_shape='containerd')
 def test_unrelated_postload_id_rejected(self):self.exercise('loaded_id')
 def test_postload_diff_ids_mismatch_rejected(self):self.exercise('loaded_layers')
 def test_success_worker_retained(self):self.exercise()
 def test_failed_health_immutable_rollback(self):self.exercise('health')
 def test_compose_rejected_before_switch(self):self.exercise('preflight')
 def test_schema_rejected_before_load(self):self.exercise('schema')
 def test_disabled_before_receive(self):self.exercise('disabled')
if __name__=='__main__':unittest.main()

