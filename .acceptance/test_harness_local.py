import json,os,pathlib,runpy,sys,tempfile,unittest
HERE=pathlib.Path(__file__).resolve().parent
sys.path.insert(0,str(HERE))
import cleanup_owned
class Review(unittest.TestCase):
 def test_existing_evidence_preserved_and_symlink_refused(self):
  with tempfile.TemporaryDirectory()as t:
   os.environ.update(RUNNER_TEMP=t,GITHUB_SHA='a'*40);p=pathlib.Path(t)/'del-docker-evidence';p.mkdir();(p/'preflight.txt').write_text('keep')
   g=runpy.run_path(str(HERE/'docker_acceptance.py'),run_name='source_review_only');self.assertEqual((p/'preflight.txt').read_text(),'keep');self.assertIn('nonce',json.loads((p/'owned.json').read_text()))
  with tempfile.TemporaryDirectory()as t:
   os.environ['RUNNER_TEMP']=t;p=pathlib.Path(t);(p/'target').mkdir();(p/'del-docker-evidence').symlink_to(p/'target')
   with self.assertRaises(ValueError):runpy.run_path(str(HERE/'docker_acceptance.py'),run_name='source_review_only')
 def test_cleanup_exact_ids_and_unknown_refusal(self):
  nonce='b'*32;present={'container':{'c'*64},'network':{'d'*64},'image':{'sha256:'+'e'*64}};removed=[]
  def fake(args):
   if '--filter'in args:
    kind='container'if args[0]=='ps'else args[0];return '\n'.join(present[kind])
   kind=args[0];ident=args[-1]
   if args[1]=='inspect':return json.dumps([{'Config':{'Labels':{cleanup_owned.LABEL:nonce}},'Labels':{cleanup_owned.LABEL:nonce},'Mounts':[{'Type':'tmpfs'}]}])
   if args[1]=='rm':self.assertIn(ident,present[kind]);present[kind].remove(ident);removed.append((kind,ident));return ident
   raise AssertionError(args)
  original=cleanup_owned.run
  try:
   cleanup_owned.run=fake;r=cleanup_owned.cleanup({'nonce':nonce});self.assertEqual(len(r),3);self.assertEqual(len(removed),3)
   def wrong(args):
    if '--filter'in args:return 'unknown'
    return json.dumps([{'Config':{'Labels':{cleanup_owned.LABEL:'not-ours'}}}])
   cleanup_owned.run=wrong
   with self.assertRaises(ValueError):cleanup_owned.cleanup({'nonce':nonce})
  finally:cleanup_owned.run=original
 def test_database_readiness_refuses_temporary_missing_wrong_and_timeout(self):
  import subprocess
  with tempfile.TemporaryDirectory()as t:
   os.environ.update(RUNNER_TEMP=t,GITHUB_SHA='a'*40);g=runpy.run_path(str(HERE/'docker_acceptance.py'),run_name='source_review_only');fn=g['await_database'];glob=fn.__globals__;seen=[]
   results=[subprocess.CalledProcessError(2,['psql'],output='TCP refused'),subprocess.CalledProcessError(2,['psql'],output='database missing'),subprocess.TimeoutExpired(['psql'],1), 'postgres\n','adsurf_current\n']
   def call(args,**kw):
    self.assertIn('127.0.0.1',args);self.assertEqual(args[args.index('-d')+1],'adsurf_current');self.assertLessEqual(kw['timeout'],5);seen.append(args)
    item=results.pop(0)
    if isinstance(item,Exception):raise item
    return item
   glob['call']=call;fn();self.assertEqual(len(seen),5)
   glob['DEADLINE']=0
   with self.assertRaises(RuntimeError):fn()
 def test_signal_enters_finally(self):
  with tempfile.TemporaryDirectory()as t:
   os.environ.update(RUNNER_TEMP=t,GITHUB_SHA='a'*40);g=runpy.run_path(str(HERE/'docker_acceptance.py'),run_name='source_review_only');seen=[]
   try:
    try:g['interrupted'](15,None)
    finally:seen.append('cleanup-reached')
   except SystemExit:pass
   self.assertEqual(seen,['cleanup-reached'])
if __name__=='__main__':unittest.main()
