import re, glob, json

pages = {}
for f in sorted(glob.glob('/tmp/m1-batch*.txt')) + ['/tmp/kie-doc-4o-flux.txt','/tmp/kie-docs-rest.txt','/tmp/kie-recs1.txt','/tmp/kie-recs2.txt']:
    txt = open(f, encoding='utf-8', errors='replace').read()
    parts = re.split(r'\n?\[\d+\] ([^\n]+)\n(https?://\S+)\n', txt)
    for i in range(1, len(parts)-2, 3):
        if 'docs.kie.ai' in parts[i+1]:
            pages[parts[i+1]] = parts[i] + "\n" + parts[i+2]

NOISE = {'schema','examples','code','msg','data','properties','items','type','example'}
def is_noise(name):
    return name in NOISE or (len(name) == 26 and name.isalnum())

INPUT_RE = re.compile(r'\n(\s+)input:\n((?:[^\n]*\n){0,14}?)\s+properties:\n')

def extract_props(body):
    best = ({}, [])
    for im in INPUT_RE.finditer(body):
        base = len(im.group(1)) + 2
        rest = "\n" + body[im.end():]
        cut = re.search(r'\n {0,%d}\S' % (base-1), rest)
        if cut: rest = rest[:cut.start()]
        props = {}
        prop_re = re.compile(r"\n%s'?(\w+?)'?:((?:\n {%d,}.*)*)" % (' '*(base+2), base+4))
        for pm in prop_re.finditer(rest):
            name, pbody = pm.group(1), pm.group(2)
            if is_noise(name): continue
            info = {}
            en = re.search(r'enum:\n((?:\s+- .*\n)+)', pbody)
            if en: info['enum'] = [x.strip().strip('- ').strip("'\"") for x in en.group(1).strip().split('\n')]
            df = re.search(r"default:\s*('?[\w:.-]+'?|\[ *\])", pbody)
            if df: info['default'] = df.group(1).strip("'")
            mx = re.search(r'maximum:\s*([\d.]+)', pbody); mn = re.search(r'minimum:\s*([\d.]+)', pbody)
            if mx: info['max'] = mx.group(1)
            if mn: info['min'] = mn.group(1)
            mi = re.search(r'maxItems:\s*(\d+)', pbody)
            if mi: info['maxItems'] = mi.group(1)
            ml = re.search(r'maxLength:\s*(\d+)', pbody)
            if ml: info['maxLength'] = ml.group(1)
            desc = re.search(r"description:\s*(.{0,90})", pbody)
            if desc and desc.group(1).strip() not in ('>-','>','|','|-'): info['desc'] = desc.group(1).strip()
            else:
                desc2 = re.search(r"description:\s*>-?\n\s+(.{0,90})", pbody)
                if desc2: info['desc'] = desc2.group(1).strip()
            props[name] = info
        rq = re.search(r'\n {0,%d}required:\n((?:\s+- \w+\n)+)' % (base+2), rest)
        req = [x.strip('- ') for x in rq.group(1).strip().split('\n')] if rq else []
        if len(props) > len(best[0]):
            best = (props, req)
    return best

out = {}
for url, body in sorted(pages.items()):
    ids = set(re.findall(r'"model":\s*"([a-z0-9./-]+)"', body))
    mb = re.search(r'\n\s+model:\n((?:\s{10,}.*\n){1,10})', body)
    if mb:
        for m in re.finditer(r"- '?([a-z0-9][a-z0-9./-]{2,})'?\s*$", mb.group(1), re.M): ids.add(m.group(1))
        d = re.search(r'default:\s*([a-z0-9./-]+)', mb.group(1))
        if d: ids.add(d.group(1))
    ids = {i for i in ids if 'task' not in i and len(i) > 3 and i not in ('input','model')}
    props, req = extract_props(body)
    out[url] = {'ids': sorted(ids), 'required': req, 'props': props}

json.dump(out, open('/tmp/m1/catalogue-raw.json','w'), indent=1)
with open('/tmp/m1/digest.txt','w') as fh:
    for url in sorted(out):
        e = out[url]
        short = url.replace('https://docs.kie.ai/','')
        fh.write(f"\n== {short}  ids={e['ids']} req={e['required']}\n")
        for k,v in e['props'].items():
            fh.write(f"   {k}: {json.dumps(v, ensure_ascii=False)[:240]}\n")
total = sum(len(e['props']) for e in out.values())
empty = sum(1 for e in out.values() for v in e['props'].values() if not v)
noprops = [u.replace('https://docs.kie.ai/','') for u,e in out.items() if not e['props']]
print(f"props={total} empty-info={empty} noprops={noprops}")
