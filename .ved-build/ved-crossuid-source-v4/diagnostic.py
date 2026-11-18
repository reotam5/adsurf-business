#!/usr/bin/env python3
# SOURCE ONLY. No dispatch authority. Fixed synthetic bytes, no npm/network/package inputs.
import os,pathlib,json,hashlib,subprocess,time,secrets,shutil,runpy,signal
Q=pathlib.Path(__file__).resolve().parent;R=pathlib.Path(os.environ['RUNNER_TEMP']).resolve();O=R/'ved-peer-lock-evidence';T=None
IMAGE='node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';nonce=secrets.token_hex(8);name='ved-peer-lock-'+nonce;deadline=time.monotonic()+110;report={'scope':'SYNTHETIC_CROSS_UID_ONLY_NO_NPM_OR_GENERATION_CONTAINERS_NETWORK_NONE','commands':[],'status':'NOT_STARTED'}
def interrupted(signum,frame):raise InterruptedError('diagnostic signal '+str(signum))
signal.signal(signal.SIGTERM,interrupted);signal.signal(signal.SIGINT,interrupted)
assert not O.exists();O.mkdir(mode=0o700)
def save():(O/'diagnostic.json').write_text(json.dumps(report,indent=2)+'\n')
def cmd(argv,check=True,seconds=12):
 left=min(seconds,deadline-time.monotonic());assert left>0;began=time.monotonic();p=subprocess.run(argv,capture_output=True,timeout=left,env={'PATH':'/usr/bin:/bin','HOME':str(R),'LANG':'C','LC_ALL':'C','RUNNER_TEMP':str(R),'GITHUB_SHA':os.environ['GITHUB_SHA']});n=len(report['commands']);(O/(str(n)+'.stdout')).write_bytes(p.stdout);(O/(str(n)+'.stderr')).write_bytes(p.stderr);report['commands'].append({'argv':argv,'exit':p.returncode,'wallSeconds':time.monotonic()-began});save()
 if check:assert p.returncode==0
 return p
# Exact V5 preservation/pinning/cleanup controls copied byte-for-byte and source-pinned.
def identity(p):
 s=p.lstat();assert p.is_dir()and not p.is_symlink()and s.st_uid==1001;return {'device':s.st_dev,'inode':s.st_ino,'uid':s.st_uid,'mode':s.st_mode&0o777}
owner=None;ownerDurable=False;generatedIdentity=None;phaseOrdinal=0

def durable_owner():
 global ownerDurable
 # Atomic fixed owner record, fsync file and parent before container acquisition.
 temp=O/'owner.pending';data=json.dumps(owner,indent=2).encode()
 with temp.open('xb')as f:f.write(data);f.flush();os.fsync(f.fileno())
 os.replace(temp,O/'owner.json');fd=os.open(O,os.O_DIRECTORY);os.fsync(fd);os.close(fd);ownerDurable=True

def restore_known_debug():
 # Covers missing-debug window and partial positive rmtree without following paths.
 if T is None or not T.exists():return 'TEMP_ABSENT'
 assert identity(T)==owner['tempIdentity']
 g=T/'generated'
 if not g.exists():
  assert not g.is_symlink();return 'GENERATED_ABSENT'
 assert identity(g)==generatedIdentity
 d=g/'npm-debug'
 if not d.exists():
  assert not d.is_symlink();d.mkdir(mode=0o733);d.chmod(0o733);return 'RESTORED_EXACT_HOST_DEBUG'
 st=d.lstat();assert not d.is_symlink()and d.is_dir()
 assert st.st_uid==1001 and st.st_mode&0o777==0o733
 return 'KNOWN_HOST_DEBUG_PRESENT'


def writer(script,phase):
 # Each script is a fixed source literal, never external content. Strict isolated uid1000 envelope.
 global phaseOrdinal
 assert ownerDurable and identity(T)==owner['tempIdentity']and identity(T/'generated')==generatedIdentity
 phaseOrdinal+=1;cname=name+'-'+phase;args=['docker','create','--pull','never','--platform','linux/amd64','--name',cname,'--label','instinct.ved-peer-lock='+nonce,'--network','none','--read-only','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges=true','--memory','4g','--memory-swap','4g','--cpus','2','--pids-limit','128','--log-driver','none','--ulimit','fsize=268435456:268435456','--ulimit','nofile=1024:1024','--mount','type=bind,src='+str(T/'generated')+',dst=/case/output','--tmpfs','/tmp:rw,nosuid,nodev,noexec,size=67108864,mode=1777','--tmpfs','/work:rw,nosuid,nodev,size=536870912,uid=1000,gid=1000,mode=0700','--tmpfs','/home/validator:rw,nosuid,nodev,noexec,size=16777216,uid=1000,gid=1000,mode=0700','--tmpfs','/case/cache:rw,nosuid,nodev,noexec,size=268435456,uid=1000,gid=1000,mode=0700','--entrypoint','node',IMAGE,'--max-old-space-size=1024','-e',script]
 cid=cmd(args).stdout.decode().strip();assert len(cid)==64 and all(c in '0123456789abcdef'for c in cid)
 z=json.loads(cmd(['docker','inspect',cid]).stdout)[0];h=z['HostConfig'];assert z['Image']==report['baseImage']['Id'];assert z['Config']['User']=='1000:1000'and z['Config']['Image']==IMAGE and z['Config']['Labels']['instinct.ved-peer-lock']==nonce and h['NetworkMode']=='none'and h['ReadonlyRootfs']and h['CapDrop']==['ALL']and h['SecurityOpt']==['no-new-privileges=true']and not h['Privileged'];assert h['Memory']==h['MemorySwap']==4294967296 and h['NanoCpus']==2000000000 and h['PidsLimit']==128;assert {(m['Source'],m['Destination'],m['RW'])for m in z['Mounts']if m['Type']=='bind'}=={(str(T/'generated'),'/case/output',True)};assert h['Tmpfs']=={'/tmp':'rw,nosuid,nodev,noexec,size=67108864,mode=1777','/work':'rw,nosuid,nodev,size=536870912,uid=1000,gid=1000,mode=0700','/home/validator':'rw,nosuid,nodev,noexec,size=16777216,uid=1000,gid=1000,mode=0700','/case/cache':'rw,nosuid,nodev,noexec,size=268435456,uid=1000,gid=1000,mode=0700'};assert z['Config']['Entrypoint']==['node']and z['Config']['Cmd']==['--max-old-space-size=1024','-e',script];assert {(u['Name'],u['Soft'],u['Hard'])for u in h['Ulimits']}=={('fsize',268435456,268435456),('nofile',1024,1024)};report.setdefault('inspect',[]).append({'ordinal':phaseOrdinal,'nonce':nonce,'inspect':z});save()
 try:
  x=cmd(['docker','start','--attach',cid],False);state=json.loads(cmd(['docker','inspect',cid]).stdout)[0]['State'];report.setdefault('terminalStates',[]).append({'id':cid,'phase':phase,'state':state});save();assert x.returncode==0 and not state['Running']and not state['OOMKilled']and state['ExitCode']==0
 finally:
  z=json.loads(cmd(['docker','inspect',cid]).stdout)[0];report.setdefault('finallyObservedStates',[]).append({'id':cid,'state':z['State']});save();assert not z['State']['Running'];cmd(['docker','rm','--volumes',cid])
try:
 # Persist observed identity before any predicate/resource acquisition. Supplemental groups are data.
 report['actualHostIdentity']={'uid':os.getuid(),'euid':os.geteuid(),'gid':os.getgid(),'egid':os.getegid(),'groups':os.getgroups()};save()
 host=report['actualHostIdentity'];assert host['uid']==host['euid']==host['gid']==host['egid']==1001
 assert all(isinstance(g,int)and g>0 and g!=1000 for g in host['groups']),'supplementary root/writer-group access rejected'
 report['hostIdentityPredicate']='EXACT_NONROOT_UID_GID1001_WITHOUT_ROOT_OR_WRITER1000_SUPPLEMENTARY_GROUP';save()
 assert shutil.disk_usage(R).free>=2*1024**3
 mem=pathlib.Path('/proc/meminfo').read_text();assert int(next(x.split()[1]for x in mem.splitlines()if x.startswith('MemAvailable:')))*1024>=5*1024**3
 # Sole bounded network acquisition is exact prior-approved base digest, outside containers.
 probe=cmd(['docker','image','inspect',IMAGE],False)
 if probe.returncode:cmd(['docker','pull','--platform','linux/amd64',IMAGE],seconds=60)
 z=json.loads(cmd(['docker','image','inspect',IMAGE]).stdout)[0];assert z['Architecture']=='amd64'and z['Os']=='linux'and any(v.endswith('@'+IMAGE.split('@')[1])for v in z['RepoDigests']);report['baseImage']=z;save()
 T=R/('ved-peer-lock-input-'+nonce);T.mkdir(mode=0o700);owner={'nonce':nonce,'name':name,'image':IMAGE,'commit':os.environ['GITHUB_SHA'],'sourceDirName':T.name,'tempIdentity':identity(T),'outputDirName':O.name};durable_owner()
 g=T/'generated';g.mkdir(mode=0o733);g.chmod(0o733);d=g/'npm-debug';d.mkdir(mode=0o733);d.chmod(0o733);generatedIdentity=identity(g)
 writer("const fs=require('fs'),a=require('assert/strict');a(process.getuid()===1000&&process.getgid()===1000);const s=fs.lstatSync('/case/output/npm-debug');a(s.uid===1001&&(s.mode&511)===475);fs.writeFileSync('/case/output/npm-debug/000.log','synthetic crossUID debug\\n',{flag:'wx'});fs.writeFileSync('/case/output/npm.stderr','synthetic failure\\n',{flag:'wx'});",'generate')
 report['positiveHostDirectories']={str(p.relative_to(T)):identity(p)for p in [g,d]};log=d/'000.log';assert log.stat().st_uid==1000;report['positiveWriterFileUID']=log.stat().st_uid
 # Actual V5 preservation, eligibility predicate, and exact-owned-root deletion shape.
 receipt=runpy.run_path(str(Q/'controls/preserve-evidence.py'))['preserve'](T,O,deadline);report['positivePreservation']=receipt;assert receipt['remainingTempCleanupEligible'];assert identity(T)==owner['tempIdentity'];shutil.rmtree(T);report['positiveTempAbsent']=not T.exists();save()
 # Execute actual V5 fallback twice after normal cleanup. It must retain prior custody.
 for _ in range(2):cmd(['/usr/bin/python3','-B',str(Q/'controls/cleanup-only.py')]);fallback=json.loads((O/'fallback-cleanup.json').read_text());assert fallback['status']=='EXACT_NONCE_FALLBACK_CLEAN'and fallback['disposableSourceAbsent'];report.setdefault('positiveFallbackReceipts',[]).append(fallback)
 # Exact same root name gets a NEW identity and owner record before any new writer.
 T.mkdir(mode=0o700);owner['tempIdentity']=identity(T);durable_owner();g=T/'generated';g.mkdir(mode=0o733);g.chmod(0o733);generatedIdentity=identity(g)
 writer("const fs=require('fs');fs.mkdirSync('/case/output/npm-debug',{mode:493});fs.writeFileSync('/case/output/npm-debug/000.log','synthetic foreign755\\n',{flag:'wx'});",'generate')
 # New negative output directory: keep positive evidence intact and no receipt mixing.
 negative=O/'negative-case';negative.mkdir();rejected=False
 try:runpy.run_path(str(Q/'controls/preserve-evidence.py'))['preserve'](T,negative,deadline)
 except AssertionError:rejected=True
 assert rejected and (g/'npm-debug/000.log').exists();report['foreign755RejectedBeforeDeletion']=True;save()
 # Exact owning uid1000 writer removes only its fixed file and directory through same sole mount.
 writer("const fs=require('fs'),a=require('assert/strict');const d='/case/output/npm-debug',s=fs.lstatSync(d);a(s.uid===1000&&(s.mode&511)===493);a(JSON.stringify(fs.readdirSync(d))==='[\"000.log\"]');fs.unlinkSync(d+'/000.log');fs.rmdirSync(d);",'generate')
 assert not(g/'npm-debug').exists();report['missingDebugWindowRestoration']=restore_known_debug();assert report['missingDebugWindowRestoration']=='RESTORED_EXACT_HOST_DEBUG'
 # Exercise partial-positive-rmtree window: known debug removed while parent remains.
 (g/'npm-debug').rmdir();report['partialRmtreeWindowRestoration']=restore_known_debug();assert report['partialRmtreeWindowRestoration']=='RESTORED_EXACT_HOST_DEBUG'
 # Same actual audit/preservation and exact-root deletion, separate synthetic negative receipt.
 audit=runpy.run_path(str(Q/'controls/preserve-evidence.py'))['preserve'](T,negative,deadline);assert audit['remainingTempCleanupEligible'];report['negativeRestoredPreservation']=audit;assert identity(T)==owner['tempIdentity'];shutil.rmtree(T);report['foreign755OwningWriterCleanupAndTempAbsent']=not T.exists()
 for _ in range(2):cmd(['/usr/bin/python3','-B',str(Q/'controls/cleanup-only.py')]);fallback=json.loads((O/'fallback-cleanup.json').read_text());assert fallback['status']=='EXACT_NONCE_FALLBACK_CLEAN'and fallback['disposableSourceAbsent'];report.setdefault('negativeFallbackReceipts',[]).append(fallback)
 assert not cmd(['docker','ps','-aq','--no-trunc','--filter','label=instinct.ved-peer-lock='+nonce]).stdout.strip();assert phaseOrdinal==3 and len(report['inspect'])==3 and len(report['terminalStates'])==3;report['writerPhaseCount']=phaseOrdinal;report['nonce']=nonce;report['status']='CROSS_UID_SYNTHETIC_CAPABILITY_QUALIFIED_NOT_GENERATION_ADMISSION'
except BaseException as e:
 report['status']='DIAGNOSTIC_FAILED_NO_RETRY';report['failure']={'name':type(e).__name__,'message':str(e)};deadline=time.monotonic()+35
 # Quiesce only exact nonce owned containers before same-name owner-writer recovery.
 try:
  for cid in (cmd(['docker','ps','-aq','--no-trunc','--filter','label=instinct.ved-peer-lock='+nonce]).stdout.decode().split()if ownerDurable else[]):
   z=json.loads(cmd(['docker','inspect',cid]).stdout)[0];assert z['Name']=='/'+name+'-generate'and z['Config']['Image']==IMAGE and z['Config']['Labels']['instinct.ved-peer-lock']==nonce
   if z['State']['Running']:cmd(['docker','stop','--time','3',cid],seconds=5)
   z=json.loads(cmd(['docker','inspect',cid]).stdout)[0];assert not z['State']['Running'];report.setdefault('failureTerminalStates',[]).append({'id':cid,'state':z['State']});save();cmd(['docker','rm','--volumes',cid])
 except BaseException as stopped:report['failureContainerCleanup']={'name':type(stopped).__name__,'message':str(stopped)}
 # No success substitution. An interrupted negative case may leave foreign directories.
 # Only the exact owning writer is a permitted recovery, never broad chmod/chown/sudo.
 if ownerDurable and T is not None and T.exists()and(T/'generated/npm-debug').exists():
  try:
   st=(T/'generated/npm-debug').lstat()
   if st.st_uid==1000 and st.st_mode&0o777==0o755:
    writer("const fs=require('fs'),a=require('assert/strict');const d='/case/output/npm-debug',s=fs.lstatSync(d);a(s.uid===1000&&(s.mode&511)===493);const n=fs.readdirSync(d);a(n.every(x=>x==='000.log'));if(n.length)fs.unlinkSync(d+'/000.log');fs.rmdirSync(d);",'generate');report['failureForeignDirectoryOwnerRecovery']=True
  except BaseException as recovery:report['ownerRecoveryFailure']={'name':type(recovery).__name__,'message':str(recovery)}
 if ownerDurable:
  try:report['failureMissingDebugRecovery']=restore_known_debug()
  except BaseException as recovery:report['missingDebugRecoveryFailure']={'name':type(recovery).__name__,'message':str(recovery)}
 else:report['preOwnerFailureSemantics']='NO_OWNER_NO_CONTAINER_ACQUIRED_NO_RESOURCE_SEARCH'
finally:
 save();runpy.run_path(str(Q/'controls/pin-evidence.py'))['pin'](O)
raise SystemExit(0 if report['status']=='CROSS_UID_SYNTHETIC_CAPABILITY_QUALIFIED_NOT_GENERATION_ADMISSION'else 1)
