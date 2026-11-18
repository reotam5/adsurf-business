# Static output URL categorization. It never fetches a URL or claims dynamic browser coverage.
import pathlib,json,re,posixpath,urllib.parse,time
from html.parser import HTMLParser

def capture(root,assets,out,deadline):
    root=pathlib.Path(root);known={a['path']for a in assets};refs=[];unresolved=[];seen={}
    for a in assets:
        assert time.monotonic()<deadline
        raw='/'+a['path'];decoded=urllib.parse.unquote(raw,errors='strict');assert '\\'not in decoded and '\x00'not in decoded
        normalized=posixpath.normpath(decoded);assert normalized==decoded and normalized not in seen
        assert not any(normalized==p or normalized.startswith(p+'/')for p in ['/api','/mcp','/.well-known']);seen[normalized]=a['path']
    def add(origin,raw,kind):
        assert time.monotonic()<deadline
        v=raw.strip();u=urllib.parse.urlsplit(urllib.parse.urljoin('https://fixture.invalid/'+origin,v));row={'origin':origin,'raw':raw,'context':kind}
        if not v or v.startswith('#'):row['category']='DOCUMENT_FRAGMENT'
        elif u.scheme in ['data','blob']:row['category']='INLINE_OR_RUNTIME_BLOB'
        elif u.scheme!='https'or u.netloc!='fixture.invalid':row['category']='EXTERNAL_REFERENCE_NOT_FETCHED'
        else:
            decoded=urllib.parse.unquote(u.path,errors='strict');assert '\\'not in decoded and '\x00'not in decoded
            n=posixpath.normpath(decoded);row.update(category='LOCAL_ASSET_REFERENCE',normalizedPath=n,query=u.query,fragment=u.fragment,exists=n.lstrip('/')in known)
            if any(n==p or n.startswith(p+'/')for p in ['/api','/mcp','/.well-known']):row.update(category='APPLICATION_RESERVED_ROUTE_REFERENCE_NOT_STATIC_ASSET',exists=None)
        refs.append(row)
    class HTML(HTMLParser):
        def __init__(self,origin):super().__init__();self.origin=origin
        def handle_starttag(self,tag,attrs):
            d=dict(attrs)
            for k in ['src','poster']:
                if k in d:add(self.origin,d[k],'html:'+tag+':'+k)
            if tag=='link'and'href'in d:add(self.origin,d['href'],'html:link:href')
            if 'srcset'in d:unresolved.append({'origin':self.origin,'context':'srcset','value':d['srcset']})
    for a in assets:
        assert time.monotonic()<deadline
        p=root/a['path'];ext=p.suffix.lower()
        if ext not in ['.html','.css','.js']:continue
        text=p.read_text()
        if ext=='.html':HTML(a['path']).feed(text)
        elif ext=='.css':
            for m in re.finditer(r'url\(\s*([\'"]?)(.*?)\1\s*\)',text,re.S):add(a['path'],m[2],'css:url')
            for m in re.finditer(r'@import\s+[\'"]([^\'"]+)[\'"]',text):add(a['path'],m[1],'css:import')
        else:
            for pattern,kind in [(r'\b(?:import|export)\s*(?:[^;]*?\sfrom\s*)?[\'"]([^\'"]+)[\'"]','js:module'),(r'\b(?:import|fetch|Worker|SharedWorker|Audio|URL)\s*\(\s*[\'"]([^\'"]+)[\'"]','js:literal-call')]:
                for m in re.finditer(pattern,text):add(a['path'],m[1],kind)
            for m in re.finditer(r'\b(import|fetch|Worker|SharedWorker|Audio|URL)\s*\(\s*(?![\'"\s])',text):unresolved.append({'origin':a['path'],'context':m[1],'offset':m.start(),'category':'COMPUTED_CALL_REQUIRES_SOURCE_REVIEW'})
    missing=[a for a in refs if a.get('exists')is False]
    result={'status':'STATIC_URL_GRAPH_CAPTURE_ONLY_REQUIRES_REVIEW','normalization':'UTF8 percent-decode, posix normalized unique path, decoded reserved-route refusal','references':refs,'missingLocalReferences':missing,'computedContexts':unresolved,'scope':'Regex literal/context capture is not JavaScript interpretation or actual dynamic request proof. External references are recorded, never fetched; arbitrary JS string URLs are not assumed asset requests. Bridge admission remains held.'};pathlib.Path(out).write_text(json.dumps(result,indent=2)+'\n');return result
