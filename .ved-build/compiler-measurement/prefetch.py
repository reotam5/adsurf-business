#!/usr/bin/env python3
# Data-only, exact-lock registry prefetch. No npm, archive extraction or hook execution.
import pathlib,sys,json,ssl,socket,http.client,ipaddress,hashlib,base64,time,threading,concurrent.futures,tarfile,os
Q=pathlib.Path(__file__).resolve().parent
D=pathlib.Path(sys.argv[1]);O=pathlib.Path(sys.argv[2]);D.mkdir(mode=0o755);O.parent.mkdir(parents=True,exist_ok=True)
plan=json.loads((Q/'prefetch-plan.json').read_text());deadline=time.monotonic()+180;lock=threading.Lock();total=0;rows=[];failed=threading.Event();result={'status':'PREFETCH_RUNNING','rows':rows,'policy':{'host':'registry.npmjs.org','port':443,'redirects':False,'ipFamily':'public IPv4 only, pinned connection IP with certificate hostname registry.npmjs.org','threads':4,'totalBytesCap':1610612736,'individualBytesCap':268435456,'wallSeconds':180,'requestSeconds':15,'lifecycleExecution':False,'archiveExtraction':False}}
def save():O.write_text(json.dumps(result,indent=2))
def check():
    assert not failed.is_set(),'another prefetch failed';assert time.monotonic()<deadline,'prefetch wall deadline'
class ExactPublicTLS(http.client.HTTPSConnection):
    def connect(self):
        check()
        addresses=socket.getaddrinfo('registry.npmjs.org',443,socket.AF_INET,socket.SOCK_STREAM,socket.IPPROTO_TCP)
        assert addresses,'no public IPv4 addresses'
        # Every resolved address must be globally routable, even though only one is selected.
        for item in addresses:
            ip=ipaddress.ip_address(item[4][0]);assert ip.version==4 and ip.is_global and not any([ip.is_private,ip.is_loopback,ip.is_link_local,ip.is_multicast,ip.is_reserved,ip.is_unspecified]),'nonpublic DNS result'
        selected=addresses[0][4][0];self.selected_ip=selected
        raw=socket.socket(socket.AF_INET,socket.SOCK_STREAM);raw.settimeout(min(15,max(.1,deadline-time.monotonic())))
        try:
            raw.connect((selected,443));self.sock=self._context.wrap_socket(raw,server_hostname='registry.npmjs.org');assert self.sock.getpeername()[0]==selected,'peer IP drift'
        except BaseException:raw.close();raise

def one(job):
    global total
    from urllib.parse import urlsplit
    u=urlsplit(job['url']);assert u.scheme=='https'and u.hostname=='registry.npmjs.org'and u.port in [None,443]and not u.username and not u.password and not u.fragment and not u.query
    assert u.path.startswith('/')and u.path.endswith('.tgz')and '/-/'in u.path and '\r'not in u.path and '\n'not in u.path
    integrity=job['integrity'];algorithm,digest=integrity.split('-',1);assert algorithm=='sha512'and' 'not in digest
    expected=base64.b64decode(digest,validate=True);assert len(expected)==64;hexdigest=expected.hex();dest=D/'sha512'/hexdigest[:2]/hexdigest[2:4]/hexdigest[4:];dest.parent.mkdir(parents=True,exist_ok=True)
    conn=ExactPublicTLS('registry.npmjs.org',443,context=ssl.create_default_context(),timeout=15);began=time.monotonic();size=0;h=hashlib.sha512();sha=hashlib.sha256();tmp=dest.with_name(dest.name+'.partial')
    row={'url':job['url'],'lockPaths':job['lockPaths'],'expectedIntegrity':integrity,'status':'STARTED'}
    try:
        check();conn.request('GET',u.path,headers={'Host':'registry.npmjs.org','Accept':'application/octet-stream','Accept-Encoding':'identity','User-Agent':'exact-lock-content-prefetch','Connection':'close'})
        response=conn.getresponse();row.update({'peerPublicIPv4':conn.selected_ip,'httpStatus':response.status});assert response.status==200,'redirect/non200 prohibited'
        if response.getheader('Content-Length'):assert int(response.getheader('Content-Length'))<=268435456,'individual Content-Length cap'
        assert response.getheader('Content-Encoding')in [None,'identity'],'encoded transport prohibited'
        with tmp.open('xb')as out:
            while True:
                check();assert time.monotonic()-began<15,'per-request wall deadline';b=response.read(1024*1024)
                if not b:break
                size+=len(b);assert size<=268435456,'individual byte cap'
                with lock:total+=len(b);assert total<=1610612736,'total byte cap'
                h.update(b);sha.update(b);out.write(b)
        assert h.digest()==expected,'lock integrity mismatch'
        # Inspect registry manifest as DATA before it enters the executable cache.
        manifest=None;binding=False;members=0;bundledManifests=[]
        with tarfile.open(tmp,'r:gz')as tar:
            for m in tar:
                check();members+=1;assert members<=100000,'archive member cap'
                p=pathlib.PurePosixPath(m.name);assert not p.is_absolute()and'..'not in p.parts,'unsafe archive member'
                rel='/'.join(p.parts[1:])
                if rel=='package.json'and m.isfile():assert m.size<=2*1024**2;assert manifest is None;manifest=json.loads(tar.extractfile(m).read())
                if rel=='binding.gyp':binding=True
                if rel.endswith('/package.json')and '/node_modules/'in '/'+rel and m.isfile():
                    assert m.size<=2*1024**2;bundled=json.loads(tar.extractfile(m).read());assert not any(bundled.get('scripts',{}).get(e)for e in ['preinstall','install','postinstall']),'unreviewed bundled lifecycle';bundledManifests.append(rel)
        assert manifest is not None,'missing manifest'
        assert manifest.get('name')==job['expectedManifestName']and manifest.get('version')==job['expectedManifestVersion'],'authenticated tarball manifest identity mismatch'
        scripts=manifest.get('scripts',{});actual={e:scripts[e]for e in ['preinstall','install','postinstall']if e in scripts}
        assert actual==job['expectedLifecycle'],'unreviewed install lifecycle in authenticated tarball'
        assert not(binding and not scripts.get('install')and not scripts.get('preinstall')),'unreviewed implicit node-gyp install'
        tmp.replace(dest);dest.chmod(0o444)
        row.update({'status':'AUTHENTICATED_DATA_CACHED','bytes':size,'sha256':sha.hexdigest(),'manifestName':manifest.get('name'),'manifestVersion':manifest.get('version'),'lifecycle':actual,'archiveMembers':members,'bundledManifestsWithoutInstallHooks':bundledManifests,'wallSeconds':time.monotonic()-began})
    except BaseException as error:
        failed.set();row.update({'status':'BLOCKED_PREFETCH','bytes':size,'error':{'name':type(error).__name__,'message':str(error)}})
        if tmp.exists():tmp.unlink()
        raise
    finally:
        conn.close()
        with lock:rows.append(row);result['totalDownloadedBytes']=total;save()
try:
    assert len(plan)==1256
    with concurrent.futures.ThreadPoolExecutor(max_workers=4)as pool:
        jobs=[pool.submit(one,j)for j in plan]
        for job in concurrent.futures.as_completed(jobs):job.result()
    assert len(rows)==len(plan)and all(x['status']=='AUTHENTICATED_DATA_CACHED'for x in rows)
    result['status']='ALL_LOCK_TARBALLS_AUTHENTICATED_NO_HOOKS_EXECUTED'
except BaseException as error:
    failed.set();result['status']='BLOCKED_PREFETCH_NO_INSTALL_ADMISSION';result['error']={'name':type(error).__name__,'message':str(error)}
finally:result['wallSeconds']=180-(deadline-time.monotonic());save()
raise SystemExit(0 if result['status']=='ALL_LOCK_TARBALLS_AUTHENTICATED_NO_HOOKS_EXECUTED'else 1)
