# Bounded host-only diagnostics within original phase/evidence budgets.
import json,time,traceback,os
MANIFEST_BYTES=8*1024**2
TRACEBACK_BYTES=16*1024

def retain_json(path,value,deadline,limit=MANIFEST_BYTES):
    # Encode incrementally and fail closed instead of producing a truncated JSON manifest.
    chunks=[];size=0
    for text in json.JSONEncoder(separators=(',',':')).iterencode(value):
        assert time.monotonic()<deadline,'original diagnostic deadline'
        b=text.encode();size+=len(b)
        assert size<=limit,'bounded diagnostic JSON bytes'
        chunks.append(b)
    with path.open('wb')as f:
        for b in chunks:f.write(b)
        f.flush();os.fsync(f.fileno())

def retain_failure(path,stage,error,deadline):
    # No locals, object reprs or source dumps. Bounded stack-frame identifiers and exception text.
    frames=[];tb=error.__traceback__
    while tb is not None and len(frames)<32:
        frames.append({'file':tb.tb_frame.f_code.co_filename,'line':tb.tb_lineno,'function':tb.tb_frame.f_code.co_name});tb=tb.tb_next
    data={'status':'HOST_CAPTURE_FAILED_NO_CUSTODY','stage':stage,'name':type(error).__name__,'message':str(error)[:2048],'tracebackFrames':frames,'framesTruncated':tb is not None}
    retain_json(path,data,deadline,TRACEBACK_BYTES)
