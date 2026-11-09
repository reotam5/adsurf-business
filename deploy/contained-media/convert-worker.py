#!/usr/bin/env python3
"""Container-only media converter. Fixed /input/blob and /output/data, no
URLs/paths/argv from client. Target is a fixed host enum (MEDIA_KIND +
CONVERT_TARGET pair), never a user string. Same containment contract as
adsurf-media-probe: no network, read-only rootfs, non-root, hard deadlines.
HEIF (heic/heif/avif) goes through libheif because it reassembles grid/tile
items; ffmpeg decodes only the first tile. Originals are never modified."""
import hashlib,json,os,selectors,signal,subprocess,time
INPUT='/input/blob';OUTPUT='/output/data'
MAX_IN=512*1024*1024;MAX_OUT=256*1024*1024
PROVENANCE={'protocol':'adsurf-contained-media-v1','implementation':'ffmpeg-contained','revision':'v1'}
class ContentRejected(Exception):pass
class ConvertInfrastructure(Exception):pass
def fail():raise ContentRejected('invalid media')
def run(argv,deadline_secs):
    p=subprocess.Popen(argv,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
        env={'PATH':'/usr/local/bin:/usr/bin:/bin','LANG':'C'},cwd='/tmp',start_new_session=True)
    sel=selectors.DefaultSelector();sel.register(p.stdout,selectors.EVENT_READ);sel.register(p.stderr,selectors.EVENT_READ)
    total=0;deadline=time.monotonic()+deadline_secs
    try:
        while sel.get_map():
            if time.monotonic()>deadline:raise ConvertInfrastructure('converter deadline')
            for key,_ in sel.select(.5):
                data=os.read(key.fileobj.fileno(),4096)
                if not data:sel.unregister(key.fileobj);continue
                total+=len(data)
                if total>65536:raise ConvertInfrastructure('converter output cap')
        code=p.wait(timeout=1)
        if code<0:raise ConvertInfrastructure('converter terminated')
        if code!=0:fail()
    finally:
        sel.close()
        if p.poll() is None:os.killpg(p.pid,signal.SIGKILL);p.wait()
        p.stdout.close();p.stderr.close()
def main():
    kind=os.environ.get('MEDIA_KIND');target=os.environ.get('CONVERT_TARGET') # fixed host enums
    if (kind,target) not in (('image','image-jpeg'),('video','video-mp4'),('audio','audio-aac')):fail()
    size=os.stat(INPUT).st_size
    if not 1<=size<=MAX_IN:fail()
    if target=='image-jpeg':
        # heif-convert picks the output codec from the file extension, so the
        # real write uses a fixed .jpg name and is renamed to the fixed output.
        staged='/output/data.jpg'
        run(['heif-convert','-q','95',INPUT,staged],120)
        if not os.path.isfile(staged):fail()
        os.replace(staged,OUTPUT)
        ctype='image/jpeg'
    elif target=='audio-aac':
        run(['ffmpeg','-v','error','-protocol_whitelist','file','-nostdin','-i',INPUT,
            '-map','0:a:0','-vn','-c:a','aac','-b:a','256k','-f','adts','-y',OUTPUT],180)
        ctype='audio/aac'
    else:
        # First video stream + first audio stream when present (optional map);
        # subtitle/data tracks are not model inputs and are intentionally left out.
        run(['ffmpeg','-v','error','-protocol_whitelist','file','-nostdin','-i',INPUT,
            '-map','0:v:0','-map','0:a:0?','-c:v','libx264','-preset','veryfast','-crf','18',
            '-pix_fmt','yuv420p','-c:a','aac','-b:a','192k','-movflags','+faststart','-f','mp4','-y',OUTPUT],840)
        ctype='video/mp4'
    if not os.path.isfile(OUTPUT):fail()
    osize=os.stat(OUTPUT).st_size
    if not 1<=osize<=MAX_OUT:fail()
    h=hashlib.sha256()
    with open(OUTPUT,'rb') as f:
        while True:
            b=f.read(1024*1024)
            if not b:break
            h.update(b)
    print(json.dumps({'version':1,'status':'converted','target':target,'kind':kind,'contentType':ctype,
        'sha256':h.hexdigest(),'byteLength':osize,'converter':PROVENANCE},allow_nan=False),flush=True)
if __name__=='__main__':
    try:main()
    except ContentRejected:raise SystemExit(2)
    except Exception:raise SystemExit(3) # infrastructure is retryable/unavailable, no hostile logs
