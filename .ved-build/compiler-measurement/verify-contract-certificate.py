from pathlib import Path,PurePosixPath
import sys,json,hashlib,zipfile,stat,subprocess,shutil
Q=Path(__file__).resolve().parent;D=Path(sys.argv[1]);O=Path(sys.argv[2]);H=lambda b:hashlib.sha256(b).hexdigest();E=Q/'contract-result'
assert H((E/'certificate.json').read_bytes())=='b76bddcad5a7b705f6d0c931c2e51109a4a18cf7070685d6e245e57996b13714'
c=json.loads((E/'certificate.json').read_text());assert c['schema']=='VED_ACTUAL_CONTRACT_RESULT_BINDING_V1'and c['executionAuthority']is False and c['productInvokedInContractRun']is False
assert H((E/'actual-contract-artifact.zip').read_bytes())==c['actualArtifactSHA256']
assert H((E/'contract-source-CONTROL-SHA256SUMS').read_bytes())==c['contractSourceCONTROL_SHA256']
assert H((E/'contract-outer.py').read_bytes())==c['contractOuterSHA256']
# Compare every original non-orchestration source byte with the accepted contract source, not just a selected vector.
changed={'outer.py','REVIEW.md','source-only-checks.json','CONTROL-MODES.json'}
for line in (E/'contract-source-CONTROL-SHA256SUMS').read_text().splitlines():
 digest,relative=line.split('  ',1);rel=PurePosixPath(relative);assert not rel.is_absolute()and'..'not in rel.parts
 if relative not in changed:assert H((Q/relative).read_bytes())==digest,relative
for a in c['invariantSourcePins']:
 b=(Q/a['path']).read_bytes();assert len(b)==a['bytes']and H(b)==a['sha256'],a['path']
assert not D.exists();D.mkdir(mode=0o700)
try:
 with zipfile.ZipFile(E/'actual-contract-artifact.zip')as z:
  seen=set();assert len(z.infolist())<=600 and sum(a.file_size for a in z.infolist())<=100*1024**2
  for a in z.infolist():
   rel=PurePosixPath(a.filename);assert not rel.is_absolute()and'..'not in rel.parts and a.filename not in seen and not stat.S_ISLNK(a.external_attr>>16);seen.add(a.filename);p=D/a.filename
   if a.is_dir():p.mkdir(parents=True,exist_ok=True)
   else:p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(z.read(a))
 assert H((D/'FINAL-EVIDENCE-PINS.json').read_bytes())==c['actualTransportManifestSHA256']
 subprocess.run([sys.executable,'-B',str(Q/'verify-actual-contract-packet.py'),str(D),str(Q),str(O)],check=True,timeout=55)
 s=json.loads((D/'container-output/compiler/semantic-contracts.json').read_text());actual=[]
 for a in s['contracts']:actual.append({'name':a['name'],'exit':a['exit'],'diagnostics':a['validation']['diagnostics'],'negativeSites':a['validation']['negativeSites'],'configSHA256':a['configSHA256'],'showConfigSHA256':a['showConfigSHA256'],'compilerSHA256':a['compilerSHA256'],'canonicalReadsetSHA256':H(json.dumps(a['readset'],sort_keys=True,separators=(',',':')).encode()),'stdoutSHA256':H(a['stdout'].encode()),'stderrSHA256':H(a['stderr'].encode())})
 assert actual==c['actualJobs']and len(actual)==39
 assert s['snapshotFinally']==c['semanticVectorSHA256']
 report=json.loads(O.read_text());assert report['contractsCompleted']==39 and report['uniqueNegativeSitesValidated']==38 and report['normalFallbackCleanupClean']and report['noProductInvocation']
 report['certificateSHA256']=H((E/'certificate.json').read_bytes());report['boundActualArtifactSHA256']=c['actualArtifactSHA256'];report['sourceInvariantsRechecked']=True;report['certificateIsNotExecutionAuthority']=True;O.write_text(json.dumps(report,indent=2)+'\n')
finally:shutil.rmtree(D)
