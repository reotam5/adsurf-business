# Independent host verification of exact frozen-container output. No application code imported.
import pathlib,json,hashlib,subprocess,time,os,runpy,signal

def capture(owned,T,E,P,deadline,snapshot,npm):
    start=time.monotonic();previous=signal.getsignal(signal.SIGALRM)
    def alarm(sig,frame):raise TimeoutError('host frozen capture phase deadline')
    signal.signal(signal.SIGALRM,alarm);signal.setitimer(signal.ITIMER_REAL,max(.01,deadline-time.monotonic()))
    try:return checked(owned,T,E,P,deadline,snapshot,npm)
    finally:signal.setitimer(signal.ITIMER_REAL,0);signal.signal(signal.SIGALRM,previous)

def checked(owned,T,E,P,deadline,snapshot,npm):
    root=T/'post-package-host-copy';root.mkdir(mode=0o700)
    subprocess.run(['docker','cp',owned+':/work/compiler-product/.',str(root)],check=True,timeout=min(30,max(.1,deadline-time.monotonic())))
    H=lambda b:hashlib.sha256(b).hexdigest();report={'status':'HOST_TERMINAL_SOURCE_CHECK_PENDING','source':[],'generated':[],'frozenContainer':owned}
    Q=pathlib.Path(os.environ['VED_ACCEPTED_SOURCE_DIR']);source=json.loads((Q/'compiler/image-source-vector.json').read_text());delta=json.loads((P/'generated-preparation-delta.json').read_text());mutable={a['path']for a in delta['files']};failures=[]
    def gate():
        assert time.monotonic()<deadline
        evidence=E.parent;assert sum(f.lstat().st_size for f in evidence.rglob('*')if f.is_file()and not f.is_symlink())<=192*1024**2
    last=0
    def bytesof(f):
        nonlocal last
        if time.monotonic()-last>.5:gate();last=time.monotonic()
        current=root
        if f.is_relative_to(root):
            for part in f.relative_to(root).parts:current=current/part;assert not current.is_symlink()
        assert f.is_file()and not f.is_symlink();return f.read_bytes()
    for a in source:
        f=root/a['path'];item={'path':a['path']}
        try:
            b=bytesof(f);item.update(bytes=len(b),sha256=H(b))
            if a['path']not in mutable:assert item['bytes']==a['bytes']and item['sha256']==a['sha256']
        except (TimeoutError,OverflowError):raise
        except Exception as e:item['failure']=type(e).__name__;failures.append(a['path'])
        report['generated'if a['path']in mutable else'source'].append(item)
    package=json.loads((E/'compiler/packaging.json').read_text());assert {a['path']for a in package['preparationDelta']['removed']}==mutable
    for a in package['preparationDelta']['regenerated']:
        item=next(x for x in report['generated']if x['path']==a['path']);assert item.get('sha256')==a['sha256']and item.get('bytes')==a['bytes']
        rel=a['path']
        if rel.startswith('packages/opencut-core/fonts/'):provenance=rel.replace('packages/opencut-core/fonts/','packages/opencut-core/src/fonts/')
        elif rel.startswith('apps/web/public/fonts/bundled/'):provenance=rel.replace('apps/web/public/fonts/bundled/','packages/opencut-core/src/fonts/bundled/')
        elif rel.startswith('apps/web/public/fonts/'):provenance=rel.replace('apps/web/public/fonts/','packages/opencut-core/src/fonts/atlas/')
        else:provenance=None
        if provenance:assert H(bytesof(root/provenance))==item['sha256']
    def walk(subroot):
        rows=[]
        for f in sorted(subroot.rglob('*')):
            assert not f.is_symlink()
            if f.is_file():b=bytesof(f);rows.append({'path':str(f.relative_to(subroot)),'bytes':len(b),'sha256':H(b)})
            else:assert f.is_dir()
        return rows
    regenerated={}
    for prefix in ['packages/opencut-core/fonts','apps/web/public/fonts','apps/web/src/ved-generated']:
        for a in walk(root/prefix):regenerated[prefix+'/'+a['path']]=a
    assert set(regenerated)==mutable;report['completeGeneratedPathSetEqual']=True
    expected=json.loads((P/'core-emitted-files.json').read_text());actual=walk(root/'packages/opencut-core/dist');assert actual==expected['files'];report['coreEmitVectorSHA256']=H(json.dumps(actual,separators=(',',':')).encode());assert report['coreEmitVectorSHA256']==expected['vectorSHA256']
    metadatafile=root/'apps/web/tsconfig.tsbuildinfo';metadatabytes=bytesof(metadatafile);assert len(metadatabytes)<=8*1024**2;metadata={'path':'apps/web/tsconfig.tsbuildinfo','bytes':len(metadatabytes),'sha256':H(metadatabytes)};assert all(package['generatedBuildMetadata'][k]==v for k,v in metadata.items());assert(E/'compiler/web-tsconfig.tsbuildinfo').read_bytes()==metadatabytes;report['independentBuildMetadata']=metadata
    assets=walk(root/'apps/web/dist');assert len(assets)<=10000 and sum(a['bytes']for a in assets)<=160*1024**2 and all(a['bytes']<=64*1024**2 for a in assets)
    assert assets==[{k:a[k]for k in ['path','bytes','sha256']}for a in package['assets']]
    mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.map':'application/json','.wasm':'application/wasm','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.otf':'font/otf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.webp':'image/webp','.avif':'image/avif','.ico':'image/x-icon','.txt':'text/plain','.md':'text/markdown','.mp3':'audio/mpeg','.mp4':'video/mp4'}
    for a in package['assets']:assert a['relativeURL']=='/'+a['path']and a['contentType']==mime[pathlib.Path(a['path']).suffix.lower()]
    evidence=walk(E/'compiler/web-asset-bytes');assert evidence==assets;(E/'host-assets-manifest.json').write_text(json.dumps(assets,indent=2)+'\n');report['completeAssetsHostAndEvidenceEqual']=True;report['assetCount']=len(assets);report['assetBytes']=sum(a['bytes']for a in assets)
    # No unreviewed product source file outside accepted-source, approved generated output, core dist, Vite output, or dependency links.
    expectedset={a['path']for a in source}|{'apps/web/tsconfig.tsbuildinfo'}|{'packages/opencut-core/dist/'+a['path']for a in expected['files']}|{'apps/web/dist/'+a['path']for a in assets}
    actualset=set()
    for f in root.rglob('*'):
        rel=str(f.relative_to(root))
        if any(rel==d or rel.startswith(d+'/')for d in ['node_modules','apps/web/node_modules','packages/opencut-core/node_modules']):continue
        assert not f.is_symlink()
        if f.is_file():actualset.add(rel)
    assert actualset==expectedset,{'unexpected':sorted(actualset-expectedset),'missing':sorted(expectedset-actualset)};report['completeStagedRegularFileSetEqual']=True
    report['status']='HOST_NON_GENERATED_SOURCE_EQUAL'if not failures else'HOST_SOURCE_EQUALITY_FAILED';report['failures']=failures;report['withinPhaseDeadline']=time.monotonic()<deadline
    if assets:report['staticURLGraphStatus']=runpy.run_path(str(P/'url-graph.py'))['capture'](root/'apps/web/dist',package['assets'],E/'web-static-url-graph.json',deadline)['status']
    gate();(E/'host-staged-source-final.json').write_text(json.dumps(report,indent=2)+'\n');return report
