# Separate finite cleanup-only container, never the build container or product runtime.
import pathlib,os,json,time,subprocess,signal,secrets,hashlib,runpy
H=lambda b:hashlib.sha256(b).hexdigest()
def clean(T,O,P,owner,deadline):
    stage=owner.get('durableStage');report={'status':'NO_DURABLE_STAGE_ACQUIRED','resourceKind':'SEPARATE_CLEANUP_ONLY_NO_PRODUCT_EXECUTION'}
    if not stage:return report
    root=T/stage['name'];controls=runpy.run_path(str(P/'durable-stage.py'));cid=None;nonce=secrets.token_hex(8);name='ved-stage-cleanup-'+nonce;label='instinct.ved-stage-cleanup='+nonce
    report.update(status='CLEANUP_PENDING',nonce=nonce,name=name,commands=[],failures=[])
    def save():(O/'stage-cleanup-receipt.json').write_text(json.dumps(report,indent=2))
    def gate():assert time.monotonic()<deadline,'original cleanup deadline'
    def validate_roots():
        assert controls['ident'](T.lstat())==owner['tempIdentityWithGid']and not T.is_symlink();assert controls['ident'](root.lstat())==stage['identity']and not root.is_symlink();assert stage['identity']['uid']==os.geteuid()==1001 and stage['identity']['gid']==os.getegid()==1001 and stage['identity']['mode']==0o757
    def top_names():
        result=[];name_bytes=0
        with os.scandir(root)as entries:
            for entry in entries:
                gate();assert len(result)<50000,'cleanup streaming top/entry ceiling';name_bytes+=len(entry.name.encode('utf8'))+4;assert name_bytes<=8*1024**2,'cleanup top names byte ceiling';result.append(entry.name)
        return sorted(result)
    def cli(argv,key,stdin=None):
        gate();out=O/('stage-cleanup-'+key+'.stdout');err=O/('stage-cleanup-'+key+'.stderr');x=None;begin=time.monotonic();row={'key':key,'argv':argv,'status':'STARTED','deadline':deadline};report['commands'].append(row);save()
        try:
            with out.open('xb')as a,err.open('xb')as b:
                x=subprocess.Popen(argv,stdin=stdin or subprocess.DEVNULL,stdout=a,stderr=b,start_new_session=True,env={'PATH':'/usr/bin:/bin','LANG':'C','LC_ALL':'C'})
                while x.poll()is None:
                    if time.monotonic()>=deadline or out.stat().st_size>1024**2 or err.stat().st_size>1024**2:raise TimeoutError('cleanup CLI deadline/stream cap')
                    time.sleep(.05)
                assert time.monotonic()<deadline and out.stat().st_size<=1024**2 and err.stat().st_size<=1024**2;row.update(exit=x.returncode,status='NORMAL_EXIT');assert x.returncode==0
        except BaseException as e:row['failure']={'name':type(e).__name__,'message':str(e)};raise
        finally:
            try:
                if x is not None and x.poll()is None:
                    os.killpg(x.pid,signal.SIGKILL);left=deadline-time.monotonic()
                    if left>0:x.wait(timeout=min(1,left))
                row['cliReaped']=x is not None and x.poll()is not None
            except BaseException as e:row['reapingUnverified']=type(e).__name__
            for k,f in [('stdout',out),('stderr',err)]:
                try:
                    size=f.stat().st_size;row[k]={'observedBytes':size,'truncated':size>1024**2}
                    if size>1024**2:
                        with f.open('r+b')as stream:stream.truncate(1024**2)
                    row[k].update(bytes=f.stat().st_size,sha256=H(f.read_bytes()))
                except BaseException as e:row[k+'FinalizationFailure']=type(e).__name__
            row['wallSeconds']=time.monotonic()-begin;save()
        return out
    try:
        validate_roots();gate();assert not subprocess.check_output(['docker','ps','-aq','--no-trunc','--filter','label=instinct.ved-candidate-compiler='+owner['nonce']],timeout=max(.01,min(3,deadline-time.monotonic()))).strip()
        post=O/'container-output/host-postabsence-complete-stage.json';earned=owner.get('frozenCustodyEarned')is True;rows=[];measured=None
        if earned:
            measured=controls['measure'](root,stage['identity'],stage['links'],deadline,hash_files=False)
            previous=json.loads(post.read_text());assert previous['vectorSHA256']==owner['postAbsenceStageVectorSHA256'];assert measured['rootMetadata']==previous['rootMetadata'];assert [{k:v for k,v in a.items()if k!='sha256'}for a in previous['rows']]==measured['rows']
            for a in measured['rows']:
                rows.append({'path':a['path'],'kind':a['kind'],'identity':{k:str(a[k])if k in ['mtimeNS','ctimeNS']else a[k]for k in ['device','inode','uid','gid','mode','size','nlink','mtimeNS','ctimeNS']},**({'target':a['target']}if a['kind']=='link'else{})})
        # Failure cleanup deliberately does not run the build acceptance inventory:
        # helper UID1000 can inspect its own0700/temporary/oversize objects without reading file bytes.
        report['custodyBeforeCleanup']='SUCCESSFUL_PRE_POST_CHECKPOINTS_THEN_DELIBERATE_DESTRUCTION'if earned else'FAILED_BUILD_CLEANUP_ONLY_NO_CUSTODY_EARNED'
        plan={'format':'EXACT_NONCE_STAGE_CONTENTS_ONLY_V1','nonce':nonce,'root':stage['identity'],'top':top_names(),'rows':rows,'failedCleanupOnly':not earned};data=json.dumps(plan,separators=(',',':')).encode();assert len(data)<=8*1024**2;planpath=T/'cleanup-plan.json';planpath.write_bytes(data);planpath.chmod(0o600)
        helper=(P/'stage-cleanup-helper.cjs').read_text();intent={'nonce':nonce,'name':name,'label':label,'stage':stage,'parent':owner['tempIdentityWithGid'],'image':owner['image'],'helperSHA256':H(helper.encode()),'planSHA256':H(data),'deadline':deadline,'custody':report['custodyBeforeCleanup']}
        with (O/'stage-cleanup-owner.json').open('x')as f:f.write(json.dumps(intent,indent=2));f.flush();os.fsync(f.fileno())
        d=os.open(O,os.O_DIRECTORY);os.fsync(d);os.close(d)
        validate_roots();assert top_names()==plan['top']
        if earned:assert controls['measure'](root,stage['identity'],stage['links'],deadline,hash_files=False)==measured
        remaining=max(1,int((deadline-time.monotonic())*1000));until=int(time.time()*1000)+remaining
        args=['docker','create','--pull','never','--platform','linux/amd64','--name',name,'--label',label,'--network','none','--read-only','--user','1000:1000','--cap-drop','ALL','--security-opt','no-new-privileges=true','--memory','128m','--memory-swap','128m','--cpus','0.25','--pids-limit','32','--log-driver','none','--interactive','--mount','type=bind,src='+str(root)+',dst=/stage,bind-propagation=rprivate','--entrypoint','node',owner['image'],'--max-old-space-size=64','-e',helper,str(until)]
        created=cli(args,'create');cid=created.read_text().strip();assert len(cid)==64 and all(c in '0123456789abcdef'for c in cid);report['container']=cid;save()
        inspect=json.loads(cli(['docker','inspect',cid],'inspect').read_text())[0];hc=inspect['HostConfig'];assert inspect['Id']==cid and inspect['Name']=='/'+name and inspect['Config']['Image']==owner['image']and inspect['Config']['Labels'].get('instinct.ved-stage-cleanup')==nonce and inspect['Config']['User']=='1000:1000'and inspect['Config']['Entrypoint']==['node']and inspect['Config']['Cmd']==args[args.index(owner['image'])+1:]
        assert hc['NetworkMode']=='none'and hc['ReadonlyRootfs']and not hc['Privileged']and hc['CapDrop']==['ALL']and hc['SecurityOpt']==['no-new-privileges=true']and hc['Memory']==hc['MemorySwap']==128*1024**2 and hc['NanoCpus']==250000000 and hc['PidsLimit']==32 and not hc['PortBindings']and not hc['PidMode']and not hc['GroupAdd']
        assert len(inspect['Mounts'])==1;mount=inspect['Mounts'][0];assert mount['Type']=='bind'and mount['Source']==str(root)and mount['Destination']=='/stage'and mount['RW']and mount['Propagation']=='rprivate'
        validate_roots()
        # No other container may alias the exact stage or any ancestor/subtree.
        aliases=cli(['docker','ps','-aq','--no-trunc'],'all-alias-ids').read_text().split();assert len(aliases)<=50
        for other in aliases:
            if other==cid:continue
            state=json.loads(cli(['docker','inspect',other],'alias-inspect-'+other[:12]).read_text())[0]
            for m in state['Mounts']:
                if m['Type']=='bind':
                    source=pathlib.Path(m['Source']);assert not(source==root or source in root.parents or root in source.parents),'other cleanup stage alias'
        with planpath.open('rb')as f:output=cli(['docker','start','--attach','--interactive',cid],'start',f)
        terminal=json.loads(cli(['docker','inspect',cid],'terminal').read_text())[0]['State'];report['terminal']=terminal;assert not terminal['Running']and not terminal['OOMKilled']and terminal['ExitCode']==0
        response=json.loads(output.read_text());assert response['status']=='EXACT_STAGE_CONTENTS_REMOVED_NORMAL_HELPER_EXIT_REQUIRED'and response['nonce']==nonce and 0<=response['removed']<=50000
        if earned:assert response['removed']==len(rows)
        report['helperResult']=response;report['normalHelperExit0']=True
    except BaseException as e:report['status']='CLEANUP_FAILED_OR_RESIDUAL_UNVERIFIED';report['failure']={'name':type(e).__name__,'message':str(e)}
    finally:
        # Reconcile exact cleanup label even when create stdout/ID was lost. No broad search.
        try:
            found=cli(['docker','ps','-aq','--no-trunc','--filter','label='+label],'reconcile').read_text().split()
            for candidate in found:
                state=json.loads(cli(['docker','inspect',candidate],'recovery-inspect-'+candidate[:12]).read_text())[0];assert state['Name']=='/'+name and state['Config']['Image']==owner['image']and state['Config']['Labels'].get('instinct.ved-stage-cleanup')==nonce
                cli(['docker','rm','--force','--volumes',candidate],'remove-'+candidate[:12])
            assert not cli(['docker','ps','-aq','--no-trunc','--filter','label='+label],'absence').read_text().strip();report['exactCleanupNonceAbsent']=True
            validate_roots();assert not top_names();report['sameStageIdentityEmpty']=True;root.rmdir();report['stageRemovedByRunner']=not root.exists()
            if report.get('normalHelperExit0'):report['status']='CLEANUP_HELPER_NORMAL0_AND_EXACT_ABSENCE_EMPTY_STAGE_REMOVED'
        except BaseException as e:report['status']='CLEANUP_FAILED_OR_RESIDUAL_UNVERIFIED';report['finalizationFailure']={'name':type(e).__name__,'message':str(e)}
        save()
    assert report['status']=='CLEANUP_HELPER_NORMAL0_AND_EXACT_ABSENCE_EMPTY_STAGE_REMOVED',report['status'];return report
