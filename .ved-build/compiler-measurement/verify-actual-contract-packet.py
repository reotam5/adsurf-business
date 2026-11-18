from pathlib import Path
import json,hashlib,stat,ipaddress,collections,subprocess
import sys
D=Path(sys.argv[1]);Q=Path(sys.argv[2]);H=lambda b:hashlib.sha256(b).hexdigest();checks=[]
def load(p):return json.loads(p.read_text())
def ok(n,b):assert b,n;checks.append(n)
m=load(D/'FINAL-EVIDENCE-PINS.json');r=load(D/'receipt.json');i=load(D/'container-output/inventory.json');f=load(D/'fallback-cleanup.json');s=load(D/'container-output/compiler/semantic-contracts.json');base=load(Q/'compiler/accepted-install-reference.json');o=load(D/'container-output/overlay-evidence.json');pref=load(D/'prefetch-receipt.json')
ok('GitHubartifactdigest',H((Q/'contract-result/actual-contract-artifact.zip').read_bytes())=='076aa64641e2f04b7e1f648bd9938af486987648c0853876f5559e9adebc5c51')
for p in [D,*D.rglob('*')]:ok('lstat '+str(p.relative_to(D)),not p.is_symlink()and(stat.S_ISREG(p.lstat().st_mode)or stat.S_ISDIR(p.lstat().st_mode)))
ok('exactregularset',{str(p.relative_to(D))for p in D.rglob('*')if p.is_file()}=={a['path']for a in m['rows']}|{'FINAL-EVIDENCE-PINS.json'})
for a in m['rows']:
 b=(D/a['path']).read_bytes();ok('transport '+a['path'],len(b)==a['bytes']and H(b)==a['sha256'])
ok('totals',m['files']==len(m['rows'])==477 and m['bytes']==sum(a['bytes']for a in m['rows'])==83440230);ok('parents',{str(p)for a in m['rows']for p in Path(a['path']).parents if str(p)!='.'}==set(m['impliedParentDirectories']))
ok('commit',r['commit']==load(D/'owner.json')['commit']=='9e198c2b3a46846ece401276279296b161278926');ok('normalfallbackcleanup',r['exactNonceContainersAbsent']and r['disposableSourceRemoved']and f['status']=='EXACT_NONCE_FALLBACK_CLEAN'and f['exactNonceContainersAbsent']and f['disposableSourceAbsent'])
ok('installerterminal',r['terminal']==r['terminalInspect']['State']==r['installTerminal']and r['terminal']['ExitCode']==0 and not r['terminal']['OOMKilled']and not r['terminal']['Running']);ok('compilerterminal',r['compilerTerminal']==r['compilerTerminalInspect']['State']==r['cleanup'][0]['terminal']and r['compilerTerminal']['ExitCode']==0 and not r['compilerTerminal']['OOMKilled']and not r['compilerTerminal']['Running']);ok('no timeoutcancel',all(a['guard']is None for a in r['commands'])and r['cancelSignal']is None)
for z in [r['containerInspect'],r['compilerInspect']]:
 h=z['HostConfig'];ok('resourcecontainment '+z['Id'],h['NetworkMode']=='none'and h['Memory']==h['MemorySwap']==4294967296 and h['NanoCpus']==2000000000 and h['PidsLimit']==256 and h['ReadonlyRootfs']and not h['Privileged']and h['CapDrop']==['ALL']and h['SecurityOpt']==['no-new-privileges=true']and z['Config']['User']=='1000:1000')
ok('resources',r['admission']['availableMemoryBytes']>=5*1024**3 and r['admission']['freeDiskBytes']>=6*1024**3)
by={a['url']:a for a in pref['rows']};plan=load(Q/'prefetch-plan.json');ok('capture1256',len(by)==len(pref['rows'])==len(plan)==1256 and pref==i['seedPrefetch']and pref['totalDownloadedBytes']==sum(a['bytes']for a in pref['rows'])==1060624286 and pref['wallSeconds']<180)
for a in plan:
 b=by[a['url']];ok('authenticated '+a['url'],b['expectedIntegrity']==a['integrity']and b['lockPaths']==a['lockPaths']and b['manifestName']==a['expectedManifestName']and b['manifestVersion']==a['expectedManifestVersion']and b['lifecycle']==a['expectedLifecycle']and b['status']=='AUTHENTICATED_DATA_CACHED'and b['httpStatus']==200 and ipaddress.ip_address(b['peerPublicIPv4']).is_global and b['wallSeconds']<15 and b['bytes']<=268435456)
for k in ['files','allInstalledFiles','nativeFiles','symlinks','packages','hiddenLockSHA256','actualInstalledInputVectorSHA256','fullInstalledVectorSHA256','parsedHookRuns','optionalHookFailures']:ok('rawbaselineexact '+k,i[k]==base[k])
ok('rawgatebeforeoverlays',i['acceptedInstallVectorGate']=='EXACT_SELECTED_RUNTIME_NATIVE_LINK_PACKAGE_HOOK_HIDDENLOCK_MATCH'and i['status']=='NORMAL_INSTALL_INVENTORY_CAPTURED_PENDING_INDEPENDENT_DELTA_REVIEW'and not i['partialCapture']and not i['captureErrors']);ok('npmci',i['npmVersion']=='10.9.9'and len(i['commands'])==2 and all(a['exit']==0 and a['signal']is None and not a['termSent']and not a['killSent']for a in i['commands']))
pol=load(Q/'repair/allowed-native-link-groups.json');topos=[load(D/'container-output'/n)for n in ['overlay-evidence.json.topology-before.json','overlay-evidence.json.topology-after.json','export-topology-before.json','export-topology-after.json']]
for t in topos:
 ok('topology '+t['phase'],t['measured']and t['status']=='ONLY_MEASURED_CONTAINED_REVIEWED_NATIVE_ALIAS_GROUPS'and not t['rejections']and len(t['groups'])==7 and t['regularFiles']==78607 and t['symlinks']==83)
 for g in t['groups']:
  a=next(x for x in pol['groups']if x['paths']==g['paths']);ok('containedgroup '+t['phase']+' '+g['paths'][0],g['accepted']and len(g['entries'])==2 and len({(x['device'],x['inode'])for x in g['entries']})==1 and all(x['kind']=='regular'and x['nlink']==2 and x['uid']==x['gid']==1000 and x['mode']==493 and x['bytes']==a['bytes']for x in g['entries'])and all(x['sha256']==a['sha256']for x in g['hashes']))
for t in topos[1:]:ok('samegroups '+t['phase'],t['groups']==topos[0]['groups'])
ok('exportsametopology',topos[2]['topologySHA256']==topos[3]['topologySHA256']==i['snapshotTransfer']['sourceTopologySHA256']);ok('overlayevidencehash',i['overlay']['evidenceSHA256']==H((D/'container-output/overlay-evidence.json').read_bytes()));rows=load(Q/'repair/overlay-manifest.json');ok('19exactoverlayrows',o['changes']==i['overlay']['changes']==rows and len(rows)==19);before={a['path']:a for a in o['before']};after={a['path']:a for a in o['after']};om={a['path']:a for a in rows};ok('samevectorpaths',before.keys()==after.keys())
for p,a in before.items():
 b=after[p]
 if p in om:
  x=om[p];ok('intendedonly '+p,a['kind']==b['kind']=='regular'and a['bytes']==x['beforeBytes']and a['sha256']==x['beforeSHA256']and b['bytes']==x['afterBytes']and b['sha256']==x['afterSHA256']and all(a[k]==b[k]for k in ['mode','uid','gid']))
 else:ok('nonoverlayinvariant '+p,a==b)
ok('snapshothostverified',r['installContainerAbsentBeforeCompiler']and r['snapshot']['status']=='EXACT_FILES_MODES_HASHES_CONTAINED_LINKS_VERIFIED'and r['snapshot']['regularFiles']==i['snapshotTransfer']['regularFiles']==78607 and r['snapshot']['bytes']==i['snapshotTransfer']['bytes']==1284786569 and r['snapshot']['symlinks']==83 and r['snapshot']['flatAbsent']);ok('snapshotrawstartup',bool(s['snapshotBefore']));ok('mountsinvariant',s['containment']['startup']['mountinfoSHA256']==s['containment']['terminal']['mountinfoSHA256']and s['containment']['startup']['uid']==1000)
ok('39attempts39validated',len(s['contracts'])==39 and [a['name']for a in s['contracts'][:3]]==['positive-node','positive-web','positive-core']and len(s['commands'])==117 and s['status']=='CONTRACTS_CAPTURED_STRICT_SOURCE_INTENT_PENDING_INDEPENDENT_REVIEW'and not s['sourceAdopted']and s['runtimeOrModelInvocations']==0)
selected={a['path']:a for a in load(Q/'compiler/overlaid-dependency-input-pins.json')['files']};staged={a['path']:a for a in load(Q/'compiler/image-source-vector.json')+s['fixturePins']};sites=load(Q/'repair/contracts/negative-sites.json')['sites'];validatedSites=[]
import re
for index,job in enumerate(s['contracts']):
 ok('process '+job['name'],job['exit']==(0 if not job['negativeFiles'] else 2)and job['signal']is None and job.get('error')is None and job['readsetExit']==0 and not job['readsetStderr']and not job['stderr'])
 for k,v in {'strict':True,'noEmit':True,'skipLibCheck':False,'noCheck':False}.items():ok('strictconfig '+job['name']+' '+k,job['effectiveConfig'][k]==v)
 for a in job['readset']:
  p=a['path'];pin=selected.get(p.removeprefix('/work/product/'))if p.startswith('/work/product/')else staged.get(p.removeprefix('/work/compiler-product/'));ok('readsetpin '+job['name']+' '+p,a['pinMatched']and pin is not None and a['sha256']==pin['sha256']and a['bytes']==pin['bytes'])
 bun=[a for a in job['readset']if'/node_modules/bun-types/'in a['path']];ok('nobroadBun '+job['name'],all(a['path']=='/work/product/node_modules/bun-types/sqlite.d.ts'for a in bun))
 if index<2:ok('sqlitepositive '+job['name'],len(bun)==1 and bun[0]['sha256']=='c48cfa6fbdd40d1fa8083cb021455aeafe6910b16ef4e451ec84d427c5b8c87b')
 if not job['negativeFiles']:ok('positive0 '+job['name'],job['validation']['diagnostics']==0 and not job['stdout'])
 else:
  expected=[a for a in sites if a['path']in job['negativeFiles']];diagnostics=[]
  for line in job['stdout'].splitlines():
   match=re.fullmatch(r'(.*?)\((\d+),(\d+)\): error TS(\d+): (.*)',line)
   if match:diagnostics.append({'path':match[1],'line':int(match[2]),'column':int(match[3]),'code':int(match[4]),'message':match[5]})
   elif line.strip():ok('continuation '+job['name'],bool(diagnostics)and line[0].isspace());diagnostics[-1]['message']+='\n'+line
  ok('negativevalidationcounts '+job['name'],job['validation']['negativeSites']==len(expected)and job['validation']['diagnostics']==len(diagnostics))
  mapped={a['path']+':'+str(a['line']):[]for a in expected}
  for d in diagnostics:
   matches=[a for a in expected if d['path']==('.qualification/mgpstr/'+a['path'][5:]if a['path'].startswith('core/')else'.qualification/contracts/'+a['path'])and d['line']==a['line']and d['code']in a['intendedCodes']and re.search(a['messagePattern'],d['message'],re.I)]
   ok('exactdiagnostic '+job['name'],len(matches)==1);a=matches[0];mapped[a['path']+':'+str(a['line'])].append(d)
  for a in expected:
   ds=mapped[a['path']+':'+str(a['line'])];ok('exactcardinality '+job['name']+' '+a['path']+':'+str(a['line']),a.get('minimumDiagnostics',a.get('requiredDiagnostics'))<=len(ds)<=a.get('maximumDiagnostics',a.get('requiredDiagnostics'))and len({d['column']for d in ds})==len(ds));validatedSites.append(a)
stdout=(D/'container-output/compiler/negative-core.stdout').read_text()
compatNames=['workflow-dom-baseline-positive','workflow-dom-with-public-positive','workflow-dom-baseline-negative','negative-workflow-no-global-augmentation'];compat=[a for a in s['contracts']if a['name']in compatNames];ok('allfourcompat',len(compat)==4)
for job in compat:
 paths=[a['path']for a in job['readset']];has=lambda suffix:any(p.endswith(suffix)for p in paths);withWorkflow=job['name']in ['workflow-dom-with-public-positive','negative-workflow-no-global-augmentation'];ok('compatenvironment '+job['name'],job['effectiveConfig']['types']==['node']and 'esnext.float16'in job['effectiveConfig']['lib']and 'dom'in job['effectiveConfig']['lib']and has('/node_modules/@types/node/web-globals/fetch.d.ts')and has('/lib/lib.esnext.float16.d.ts')and has('/.qualification/contracts/workflow-dom-isolation.mts'))
 if withWorkflow:ok('fullpublicgraph '+job['name'],all(has(p)for p in ['/.qualification/contracts/workflow-duplex.mts','/node_modules/@workflow/core/dist/serialization.d.ts','/node_modules/@workflow/core/dist/serialization/types.d.ts','/node_modules/@workflow/core/dist/encryption.d.ts','/node_modules/devalue/types/types.d.ts']))
 else:ok('noWorkflowbaseline '+job['name'],not any('/node_modules/@workflow/'in p for p in paths))
 if not job['negativeFiles']:ok('absolutecompatpositive '+job['name'],job['exit']==0 and not job['stdout']and job['validation']['diagnostics']==0)
 else:ok('sole2339compatnegative '+job['name'],job['exit']==2 and job['validation']['diagnostics']==1 and len(job['stdout'].splitlines())==1 and 'TS2339'in job['stdout'])
fixture=next(a for a in s['fixturePins']if a['path']=='.qualification/contracts/workflow-dom-isolation.mts');ok('actualabsoluteDOMfixturepin',fixture['sha256']==H((Q/'repair/contracts/workflow-dom-isolation.mts').read_bytes()))
for a in s['commands']:
 for ext in ['stdout','stderr']:ok('commandbytes '+a['name']+'.'+ext,H((D/'container-output/compiler'/(a['name']+'.'+ext)).read_bytes())==a[ext+'SHA256'])
ok('productlanesnotrun',not load(D/'container-output/compiler/qualification.json')['projects'])
ok('fullfinallyequality',s['snapshotBefore']==s['snapshotFinally']and s['snapshotFinallyEvidence']['status']=='FULL_READONLY_SNAPSHOT_EQUAL'and s['snapshotFinallyEvidence']['withinOriginalDeadline']and s['snapshotFinallyEvidence']['regularFiles']==78607)
ok('fullhostafterexit1equality',r['snapshotTerminalEvidence']['status']=='FULL_FILES_HASHES_MODES_UID_SINGLELINK_CONTAINED_SYMLINKS_EQUAL'and r['snapshotTerminalEvidence']['compilerExit']==0 and r['snapshotTerminalEvidence']['withinOriginalDeadline']and r['snapshotTerminalEvidence']['regularFiles']==78607 and r['snapshotTerminalEvidence']['symlinks']==83 and r['snapshotTerminalEvidence']['expectedManifestSHA256']==s['snapshotFinallyEvidence']['expectedManifestSHA256']==H((Q/'compiler/snapshot-regular-files.json').read_bytes()))
# Previously existing qualification references are pinned installed bytes, never execute package code.
for rel in ['node_modules/bun-types/package.json','node_modules/bun-types/sqlite.d.ts']:
 b=(D/'container-output/changed-input-bytes'/rel).read_bytes();a=next(x for x in base['allInstalledFiles']if x['path']==rel);ok('bunactualbytes '+rel,H(b)==a['sha256']and len(b)==a['bytes'])
sqliteNames=['positive-web-sqlite-standalone','negative-web-sqlite-no-Bun-global','negative-web-sqlite-no-function-binding'];sqlite=[a for a in s['contracts']if a['name']in sqliteNames];ok('all3standaloneSQLite',len(sqlite)==3)
for job in sqlite:
 paths=[a['path']for a in job['readset']];has=lambda suffix:any(p.endswith(suffix)for p in paths)
 ok('standaloneSQLiteHost '+job['name'],job['effectiveConfig']['types']==['node']and job['effectiveConfig']['module']=='esnext'and job['effectiveConfig']['moduleResolution']=='bundler'and all(has(x)for x in ['/node_modules/@types/node/index.d.ts','/node_modules/@types/node/sqlite.d.ts','/node_modules/@types/node/buffer.d.ts','/node_modules/@types/node/globals.d.ts','/lib/lib.esnext.disposable.d.ts','/lib/lib.esnext.float16.d.ts','/node_modules/@better-auth/core/dist/types/init-options.d.mts','/.qualification/contracts/auth-sqlite.mts'])and not any('/node_modules/fabric/'in p or'/node_modules/@types/jsdom/'in p for p in paths))
 ok('standaloneSQLiteNarrowOnly '+job['name'],[p for p in paths if'/node_modules/bun-types/'in p]==['/work/product/node_modules/bun-types/sqlite.d.ts'])
ok('all38UniqueSites',len({(a['path'],a['line'])for a in validatedSites})==len(sites)==38)
core=s['contracts'][-1];ok('originalCore9Sites11Diagnostics',core['name']=='negative-core'and core['validation']['negativeSites']==9 and core['validation']['diagnostics']==11)
qual=load(D/'container-output/compiler/qualification.json');ok('contractOnlyQualification',qual=={'status':'STRICT_CONTRACTS_CAPTURED_PENDING_INDEPENDENT_REVIEW','scope':'CONTRACTS_ONLY_NOT_PRODUCT_RUNTIME_OR_ADOPTION','contractJobs':39,'uniqueCataloguedSites':38,'projects':[],'productPhaseInvoked':False}and r['status']=='CONTRACTS_ONLY_PENDING_INDEPENDENT_REVIEW'and not r.get('failure')and r['snapshotVerifiedAfterCompiler'])
outer=(Q/'contract-result/contract-outer.py').read_text();ok('actualOuterExitWiringDefectSource',outer.endswith("raise SystemExit(0 if report['status']=='COMPILER_MEASUREMENT_PENDING_INDEPENDENT_REVIEW'else 1)\n")and "report['status']='CONTRACTS_ONLY_PENDING_INDEPENDENT_REVIEW'"in outer)
result={'status':'ALL39_CONTRACTS_VALIDATED_WORKFLOW_FAILED_LEGACY_OUTER_EXIT_STATUS_WIRING','checksPassed':len(checks),'artifactSHA256':'076aa64641e2f04b7e1f648bd9938af486987648c0853876f5559e9adebc5c51','regularEvidenceFiles':477,'regularEvidenceBytes':83440230,'rawBaselineExact':True,'nativeGroupsMeasured':7,'declarationOverlays':19,'snapshotFiles':78607,'snapshotBytes':1284786569,'snapshotLinks':83,'prefetchSeconds':pref['wallSeconds'],'npmCiMilliseconds':i['commands'][1]['wallMilliseconds'],'installerExit':0,'compilerExit':0,'OOMKilled':False,'positiveReadsets':{a['name']:len(a['readset'])for a in s['contracts']if not a['negativeFiles']},'workflowAll4Validated':True,'standaloneSQLiteAll3Validated':True,'contractsCompleted':39,'contractAttempts':39,'zeroDiagnosticPositiveJobs':6,'validatedNegativeJobs':33,'uniqueNegativeSitesValidated':38,'coreNegativeSites':9,'coreNegativeDiagnostics':11,'coreFinalArrayDiagnostics':3,'contractJobsRemainingUnrun':0,'productLanesRun':0,'noProductInvocation':True,'normalFallbackCleanupClean':True,'compilerWallSeconds':next(a['wallSeconds']for a in r['commands']if a['argv'][-1]==r['compilerTerminalInspect']['Id']and a['argv'][:3]==['docker','start','--attach']),'all39ContractFit':'MEASURED_WITH_FINAL_EQUALITY_WITHIN_ORIGINAL510s','postCompilerFullSnapshotRecheck':'FULL_SEMANTIC_AND_HOST_EQUALITY_VERIFIED_WITHIN_EXISTING_DEADLINES','workflowFailure':'Outer final SystemExit recognizes legacy combined-phase status only, contract-only success receipt therefore exits1. Actual run stays FAILED, no retroactive green claim.','adopted':False,'retry':False,'checks':checks};Path(sys.argv[3]).write_text(json.dumps(result,indent=2)+'\n');print(json.dumps({k:v for k,v in result.items()if k!='checks'},indent=2))
