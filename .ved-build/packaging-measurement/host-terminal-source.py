# Direct durable-stage verification. Never docker cp, exec, resume or product import.
import pathlib,json,hashlib,os,runpy,time,signal
H=lambda b:hashlib.sha256(b).hexdigest()
def capture(owned,T,E,P,deadline,snapshot,npm):
    owner=json.loads((E.parent/'owner.json').read_text());ledger=owner['durableStage'];root=T/ledger['name'];controls=runpy.run_path(str(P/'durable-stage.py'))
    diagnostics=runpy.run_path(str(P/'host-capture-diagnostics.py'));stage='capture-setup'
    def checkpoint(label):
        nonlocal stage
        stage=label;diagnostics['retain_json'](E/'host-capture-progress.json',{'status':'HOST_CAPTURE_IN_PROGRESS_NOT_CUSTODY','stage':stage},deadline,4096)
    previous=signal.getsignal(signal.SIGALRM)
    def alarm(sig,frame):raise TimeoutError('original direct frozen stage deadline')
    signal.signal(signal.SIGALRM,alarm);signal.setitimer(signal.ITIMER_REAL,max(.01,deadline-time.monotonic()))
    try:
        checkpoint('whole-stage-measure')
        measured=controls['measure'](root,ledger['identity'],ledger['links'],deadline)
        diagnostics['retain_json'](E/'host-paused-stage-diagnostic.json',{'scope':'PRELIMINARY_MEASURED_STAGE_NOT_ACCEPTED_CUSTODY','measured':measured},deadline)
        checkpoint('complete-measured-row-map')
        regular={a['path']:a for a in measured['rows']if a['kind']=='regular'};links={a['path']:a['target']for a in measured['rows']if a['kind']=='link'};dirs={a['path']for a in measured['rows']if a['kind']=='directory'}
        assert len(regular)+len(links)+len(dirs)==len(measured['rows']),'duplicate complete stage path'
        checkpoint('dependency-links-and-controls')
        assert links==ledger['links'];Q=pathlib.Path(os.environ['VED_ACCEPTED_SOURCE_DIR']);source=json.loads((Q/'compiler/image-source-vector.json').read_text());delta=json.loads((P/'generated-preparation-delta.json').read_text());mutable={a['path']for a in delta['files']};package=json.loads((E/'compiler/packaging.json').read_text());normal=json.loads((P/'normal-v4-reference.json').read_text());strict=json.loads((P/'strict-v9-reference.json').read_text());six=json.loads((P/'finite-six-union-permutations.json').read_text())
        def row(rel):return {k:regular[rel][k]for k in ['path','sha256']}|{'bytes':regular[rel]['size']}
        checkpoint('non-generated-source')
        for a in source:
            if a['path']not in mutable:assert row(a['path'])==a
        checkpoint('generated-source')
        generated=package['preparationDelta']['regenerated'];assert {a['path']for a in generated}==mutable and len(generated)==66
        for a in generated:
            assert row(a['path'])=={k:a[k]for k in ['path','bytes','sha256']}
            if a.get('provenance','').startswith(('packages/','apps/')):assert regular[a['path']]['sha256']==regular[a['provenance']]['sha256']
        checkpoint('exact-core-map-and-original-reference-order')
        actualcore=[{'path':a['path'].removeprefix('packages/opencut-core/dist/'),'bytes':a['size'],'sha256':a['sha256']}for a in measured['rows']if a['kind']=='regular'and a['path'].startswith('packages/opencut-core/dist/')]
        actualcore=runpy.run_path(str(P/'core-reference-order.py'))['exact_reference_order'](actualcore,normal['files'],normal['vectorSHA256']);sixmap={a['path']:a for a in six['files']};strictmap={a['path']:a for a in strict['files']}
        checkpoint('strict-non-six-and-six-retained-bytes')
        for a in actualcore:
            if a['path']in sixmap:
                assert a==sixmap[a['path']]['normal']and strictmap[a['path']]==sixmap[a['path']]['strict'];b=(P/'normal-six'/a['path']).read_bytes();assert H(b)==a['sha256']and len(b)==a['bytes']
                assert H((E/'compiler/normal-core-different-bytes'/a['path']).read_bytes())==a['sha256']
            else:assert a==strictmap[a['path']]
        checkpoint('generated-tsbuildinfo')
        metadata=row('apps/web/tsconfig.tsbuildinfo');assert metadata=={k:package['generatedBuildMetadata'][k]for k in ['path','bytes','sha256']}and metadata['bytes']<=8*1024**2;assert H((E/'compiler/web-tsconfig.tsbuildinfo').read_bytes())==metadata['sha256']
        checkpoint('actual-asset-manifest')
        assets=[{'path':a['path'].removeprefix('apps/web/dist/'),'bytes':a['size'],'sha256':a['sha256']}for a in measured['rows']if a['kind']=='regular'and a['path'].startswith('apps/web/dist/')]
        assert assets==[{k:a[k]for k in ['path','bytes','sha256']}for a in package['assets']];assert len(assets)<=10000 and sum(a['bytes']for a in assets)<=160*1024**2 and all(a['bytes']<=64*1024**2 for a in assets)and any(a['path']=='index.html'for a in assets)
        mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.map':'application/json','.wasm':'application/wasm','.woff':'font/woff','.woff2':'font/woff2','.ttf':'font/ttf','.otf':'font/otf','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.webp':'image/webp','.avif':'image/avif','.ico':'image/x-icon','.txt':'text/plain','.md':'text/markdown','.mp3':'audio/mpeg','.mp4':'video/mp4'}
        for a in package['assets']:assert a['relativeURL']=='/'+a['path']and a['contentType']==mime[pathlib.Path(a['path']).suffix.lower()]and a['realpath']=='/work/compiler-product/apps/web/dist/'+a['path']
        checkpoint('retained-asset-bytes')
        retained=E/'compiler/web-asset-bytes';assert {str(f.relative_to(retained))for f in retained.rglob('*')if f.is_file()}=={a['path']for a in assets}
        for a in assets:
            f=retained/a['path'];assert not f.is_symlink()and f.stat().st_size==a['bytes']and H(f.read_bytes())==a['sha256']
        checkpoint('complete-stage-regular-directory-set')
        expected={a['path']for a in source}|{'apps/web/tsconfig.tsbuildinfo'}|{'packages/opencut-core/dist/'+a['path']for a in normal['files']}|{'apps/web/dist/'+a['path']for a in assets};assert set(regular)==expected
        expected_dirs={str(parent)for rel in expected|set(links)for parent in pathlib.PurePosixPath(rel).parents if str(parent)!='.'}|{'node_modules/.tmp','apps/web/node_modules/.tmp','packages/opencut-core/node_modules/.tmp'};directory_policy=runpy.run_path(str(P/'stage-directory-policy.py'))['require_stage_directories'](measured['rows'],expected_dirs)
        assert time.monotonic()<deadline and sum(f.lstat().st_size for f in E.parent.rglob('*')if f.is_file()and not f.is_symlink())<=192*1024**2
        (E/'host-paused-complete-stage.json').write_text(json.dumps(measured,indent=2));(E/'host-assets-manifest.json').write_text(json.dumps(assets,indent=2))
        checkpoint('static-url-graph')
        graph=runpy.run_path(str(P/'url-graph.py'))['capture'](root/'apps/web/dist',package['assets'],E/'web-static-url-graph.json',deadline)
        report={'status':'HOST_NON_GENERATED_SOURCE_EQUAL','directoryPolicy':directory_policy,'sourceRegularFiles':len(source),'generated':len(generated),'coreNormalVectorSHA256':normal['vectorSHA256'],'coreStrictVectorSHA256':strict['vectorSHA256'],'sixPinnedComparisonFiles':len(sixmap),'assetCount':len(assets),'assetBytes':sum(a['bytes']for a in assets),'completeStageVectorSHA256':measured['vectorSHA256'],'staticURLGraphStatus':graph['status'],'frozenContainer':owned,'withinPhaseDeadline':time.monotonic()<deadline,'scope':'VERIFIED_PAUSED_DIRECT_BOUND_ACTUAL_TREE_PRE_REMOVAL_ONLY'}
        checkpoint('host-capture-accepted-pre-removal-only')
        (E/'host-staged-source-final.json').write_text(json.dumps(report,indent=2));return report
    except BaseException as error:
        try:diagnostics['retain_failure'](E/'host-capture-failure.json',stage,error,deadline)
        except BaseException:pass # Original failure wins; expired/capped diagnostics never extend a budget.
        raise
    finally:signal.setitimer(signal.ITIMER_REAL,0);signal.signal(signal.SIGALRM,previous)
