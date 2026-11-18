#!/usr/bin/env python3
# Data only. Exact finite full packuments, no package selection, tarball or execution.
import pathlib,sys,json,ssl,socket,http.client,ipaddress,hashlib,time,os
from urllib.parse import quote
Q=pathlib.Path(__file__).resolve().parent;D=pathlib.Path(sys.argv[1]);O=pathlib.Path(sys.argv[2]);D.mkdir(mode=0o755);plan=json.loads((Q/'packument-plan.json').read_text());deadline=time.monotonic()+180;total=0;rows=[];report={'status':'METADATA_CAPTURE_STARTED','planSHA256':hashlib.sha256((Q/'packument-plan.json').read_bytes()).hexdigest(),'rows':rows,'noExecution':True}
def check():assert time.monotonic()<deadline,'global metadata deadline'
class ExactTLS(http.client.HTTPSConnection):
 def connect(self):
  check();addresses=socket.getaddrinfo('registry.npmjs.org',443,socket.AF_INET,socket.SOCK_STREAM,socket.IPPROTO_TCP);assert addresses
  assert all(ipaddress.ip_address(x[4][0]).is_global and not ipaddress.ip_address(x[4][0]).is_multicast for x in addresses)
  self.selected=addresses[0][4][0];raw=socket.socket(socket.AF_INET,socket.SOCK_STREAM);raw.settimeout(min(20,max(.1,deadline-time.monotonic())))
  try:raw.connect((self.selected,443));self.sock=self._context.wrap_socket(raw,server_hostname='registry.npmjs.org');assert self.sock.getpeername()[0]==self.selected
  except BaseException:raw.close();raise
try:
 assert len(plan['rows'])<=64 and len({r['name']for r in plan['rows']})==len(plan['rows']);assert plan['requestCountCap']==64 and plan['individualBytesCap']==16777216 and plan['totalBytesCap']==134217728
 for index,job in enumerate(plan['rows']):
  check();assert job['ordinal']==f'{index:03d}';assert job['url']=='https://registry.npmjs.org/'+quote(job['name'],safe='@').replace('%2F','%2f');target='/'+quote(job['name'],safe='@').replace('%2F','%2f');assert '?'not in target and '#'not in target and '\r'not in target and '\n'not in target
  conn=ExactTLS('registry.npmjs.org',443,context=ssl.create_default_context(),timeout=20);began=time.monotonic();payload=bytearray()
  try:
   conn.request('GET',target,headers={'Host':'registry.npmjs.org','Accept':'application/json','User-Agent':'bounded-full-packument-source-capture','Connection':'close'});response=conn.getresponse();assert response.status==200,'redirect/non200 stop';assert response.getheader('Content-Encoding')in [None,'identity'];assert 'application/json'in(response.getheader('Content-Type')or'')
   length=response.getheader('Content-Length');assert length is None or int(length)<=16777216
   while True:
    check();assert time.monotonic()-began<20;chunk=response.read(65536)
    if not chunk:break
    payload.extend(chunk);total+=len(chunk);assert len(payload)<=16777216 and total<=134217728
   data=json.loads(payload);assert data.get('name')==job['name']and isinstance(data.get('versions'),dict)and data['versions']and isinstance(data.get('dist-tags'),dict)
   # Preserve entire authentic response, including all versions/tags/time. Never prune, pick latest, rewrite manifests or inspect executable content.
   headerPairs=response.getheaders();names=[k.lower()for k,v in headerPairs];required=['content-type'];optional=['content-length','content-encoding','vary','cache-control','date','etag','expires','last-modified','location'];assert all(names.count(k)==1 for k in required);assert all(names.count(k)<=1 for k in optional);headers={k.lower():v for k,v in headerPairs};assert headers.get('vary','').strip()!='*';assert set(x.strip().lower()for x in headers.get('vary','').split(',')if x.strip())<= {'accept','accept-encoding'}
   out=D/(job['ordinal']+'.json');out.write_bytes(payload);out.chmod(0o444);rows.append({'ordinal':job['ordinal'],'name':job['name'],'url':job['url'],'httpStatus':200,'requestHeaders':{'accept':'application/json'},'responseHeaders':headers,'capturedAtUnixMilliseconds':int(time.time()*1000),'publicIPv4':conn.selected,'bytes':len(payload),'sha256':hashlib.sha256(payload).hexdigest()})
  finally:conn.close()
 report['status']='FULL_PACKUMENT_BYTES_CAPTURED_NOT_RESOLVED_OR_ADOPTED'
except BaseException as e:report['status']='STOPPED_METADATA_CAPTURE';report['failure']={'name':type(e).__name__,'message':str(e)}
finally:report['totalBytes']=total;report['wallSeconds']=180-(deadline-time.monotonic());O.write_text(json.dumps(report,indent=2)+'\n')
raise SystemExit(0 if report['status']=='FULL_PACKUMENT_BYTES_CAPTURED_NOT_RESOLVED_OR_ADOPTED'else 1)
