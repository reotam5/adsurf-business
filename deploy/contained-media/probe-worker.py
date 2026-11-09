#!/usr/bin/env python3
"""Container-only parser. Fixed /input/blob, no URLs/paths/argv from client.
Candidate source; image build/install/activation explicitly out of scope.
"""
import hashlib,json,math,os,selectors,signal,subprocess,time
INPUT='/input/blob'
MAX=512*1024*1024
PROVENANCE={'protocol':'adsurf-contained-media-v1','implementation':'ffprobe-contained','revision':'v1'}
class ContentRejected(Exception): pass
class ProbeInfrastructure(Exception): pass
def fail(): raise ContentRejected('invalid media')
def run(argv):
    p=subprocess.Popen(argv,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
        env={'PATH':'/usr/local/bin:/usr/bin:/bin','LANG':'C'},cwd='/tmp',start_new_session=True)
    sel=selectors.DefaultSelector();sel.register(p.stdout,selectors.EVENT_READ);sel.register(p.stderr,selectors.EVENT_READ)
    output=bytearray();total=0;deadline=time.monotonic()+25
    try:
        while sel.get_map():
            if time.monotonic()>deadline: raise ProbeInfrastructure('parser deadline')
            for key,_ in sel.select(.1):
                data=os.read(key.fileobj.fileno(),4096)
                if not data: sel.unregister(key.fileobj);continue
                total+=len(data)
                if total>32768: raise ProbeInfrastructure('parser output cap')
                if key.fileobj is p.stdout: output.extend(data)
        code=p.wait(timeout=1)
        if code < 0: raise ProbeInfrastructure('parser terminated')
        if code != 0: fail()
        try: return json.loads(output)
        except (ValueError,UnicodeDecodeError): raise ProbeInfrastructure('parser report invalid')
    finally:
        sel.close()
        if p.poll() is None:
            os.killpg(p.pid,signal.SIGKILL);p.wait()
        p.stdout.close();p.stderr.close()
def run_text(argv):
    p=subprocess.Popen(argv,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
        env={'PATH':'/usr/local/bin:/usr/bin:/bin','LANG':'C'},cwd='/tmp',start_new_session=True)
    sel=selectors.DefaultSelector();sel.register(p.stdout,selectors.EVENT_READ);sel.register(p.stderr,selectors.EVENT_READ)
    output=bytearray();total=0;deadline=time.monotonic()+25
    try:
        while sel.get_map():
            if time.monotonic()>deadline: raise ProbeInfrastructure('parser deadline')
            for key,_ in sel.select(.1):
                data=os.read(key.fileobj.fileno(),4096)
                if not data: sel.unregister(key.fileobj);continue
                total+=len(data)
                if total>32768: raise ProbeInfrastructure('parser output cap')
                if key.fileobj is p.stdout: output.extend(data)
        code=p.wait(timeout=1)
        if code < 0: raise ProbeInfrastructure('parser terminated')
        if code != 0: fail()
        try: return output.decode('utf-8')
        except UnicodeDecodeError: raise ProbeInfrastructure('parser report invalid')
    finally:
        sel.close()
        if p.poll() is None:
            os.killpg(p.pid,signal.SIGKILL);p.wait()
        p.stdout.close();p.stderr.close()
HEIF_BRANDS={b'heic',b'heix',b'hevc',b'hevx',b'mif1',b'msf1',b'avif'}
def heif_report(kind,h,size):
    # HEIF stills (heic/heif; avif takes the ffprobe path only when single-item,
    # but grids land here too): ffprobe exposes only individual tiles, never the
    # composed image, so dimensions come from libheif's primary item.
    import re
    if kind!='image': fail()
    text=run_text(['heif-info','/input/blob'])
    primary=re.findall(r'^image: (\d+)x(\d+) \(id=\d+\), primary$',text,re.M)
    if len(primary)!=1: fail()
    width=finite(primary[0][0],1,8192);height=finite(primary[0][1],1,8192)
    if int(width)!=width or int(height)!=height: fail()
    print(json.dumps({'version':1,'status':'verified','sha256':h.hexdigest(),'byteLength':size,'kind':'image',
        'durationSeconds':None,'width':int(width),'height':int(height),'fps':None,'hasAudio':False,'probe':PROVENANCE},allow_nan=False),flush=True)
def finite(v,lo,hi):
    if isinstance(v,bool): fail()
    try: n=float(v)
    except (ValueError,TypeError): fail()
    if not math.isfinite(n) or not lo<=n<=hi: fail()
    return n
def rational(v):
    if not isinstance(v,str) or len(v)>32 or v.count('/')!=1: fail()
    a,b=v.split('/')
    if not a.isdecimal() or not b.isdecimal(): fail()
    a,b=int(a),int(b)
    if not 1<=a<=10**9 or not 1<=b<=10**9 or not .001<=a/b<=240: fail()
    return {'numerator':a,'denominator':b}
def main():
    kind=os.environ.get('MEDIA_KIND') # fixed host enum, not a user env map
    if kind not in ('image','video','audio'): fail()
    size=os.stat(INPUT).st_size
    if not 1<=size<=MAX: fail()
    h=hashlib.sha256()
    with open(INPUT,'rb') as f:
        head=f.read(16);h.update(head)
        while True:
            b=f.read(1024*1024)
            if not b: break
            h.update(b)
    mov=len(head)>=8 and head[4:8]==b'ftyp'
    demux=('mov' if mov else 'matroska' if head.startswith(b'\x1aE\xdf\xa3') else
        'gif' if head[:6] in (b'GIF87a',b'GIF89a') else
        'png_pipe' if head.startswith(b'\x89PNG\r\n\x1a\n') else
        'jpeg_pipe' if head.startswith(b'\xff\xd8\xff') else
        'webp_pipe' if head[:4]==b'RIFF' and head[8:12]==b'WEBP' else
        'wav' if head[:4]==b'RIFF' and head[8:12]==b'WAVE' else
        'ogg' if head.startswith(b'OggS') else
        'mp3' if head.startswith(b'ID3') or head[:2] in (b'\xff\xfb',b'\xff\xf3',b'\xff\xf2') else
        'aac' if head[:2] in (b'\xff\xf1',b'\xff\xf9') else
        'flac' if head.startswith(b'fLaC') else None)
    allowed={'image':{'png_pipe','jpeg_pipe','webp_pipe','gif','mov'},'video':{'mov','matroska'},'audio':{'mov','matroska','wav','ogg','mp3','aac','flac'}}
    if demux not in allowed[kind]: fail()
    if demux=='mov' and head[8:12] in HEIF_BRANDS:
        heif_report(kind,h,size);return
    args=['ffprobe','-v','error','-protocol_whitelist','file']
    if mov: args+=['-enable_drefs','0','-use_absolute_path','0']
    args+=['-f',demux,'-print_format','json','-show_entries','format=duration:stream=codec_type,codec_name,width,height,avg_frame_rate,duration',INPUT]
    meta=run(args)
    if not isinstance(meta,dict): fail()
    streams=meta.get('streams')
    if not isinstance(streams,list) or not 1<=len(streams)<=8: fail()
    visual=[s for s in streams if s.get('codec_type')=='video'];audio=[s for s in streams if s.get('codec_type')=='audio']
    if len(visual)>1 or len(audio)>1 or len(visual)+len(audio)!=len(streams): fail()
    if visual and visual[0].get('codec_name') not in ('h264','hevc','vp8','vp9','av1','png','mjpeg','webp','gif'): fail()
    # Multi-item HEIF/AVIF grids: ffprobe reports one stream per tile, so a
    # single-stream check would fail closed on real iPhone files. Grid brands
    # already went down the libheif path above; single-item files only here.
    if audio and audio[0].get('codec_name') not in ('aac','mp3','opus','vorbis','pcm_s16le','pcm_s24le','flac'): fail()
    if kind=='audio' and (not audio or visual): fail()
    if kind in ('image','video') and not visual: fail()
    if kind=='image' and audio: fail()
    width=height=fps=duration=None
    if visual:
        width=finite(visual[0].get('width'),1,8192);height=finite(visual[0].get('height'),1,8192)
        if int(width)!=width or int(height)!=height: fail()
        width,height=int(width),int(height)
    if kind!='image': duration=finite(meta.get('format',{}).get('duration'),.001,1800)
    if kind=='video': fps=rational(visual[0].get('avg_frame_rate'))
    print(json.dumps({'version':1,'status':'verified','sha256':h.hexdigest(),'byteLength':size,'kind':kind,
        'durationSeconds':duration,'width':width,'height':height,'fps':fps,'hasAudio':bool(audio),'probe':PROVENANCE},allow_nan=False),flush=True)
if __name__=='__main__':
    try: main()
    except ContentRejected: raise SystemExit(2)
    except Exception: raise SystemExit(3) # infrastructure is retryable/unavailable, no hostile logs
