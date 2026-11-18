# Bounded host-evidence export only. No stage traversal, product imports or CLI calls.
import pathlib,os,stat,json,hashlib

def export_transport(base,cases,remaining,owner_uid=1001):
    base=pathlib.Path(base);transport=base/'transport';transport.mkdir();pins=[];total=0
    candidates=[p for p in base.iterdir()if p.is_file()and not p.is_symlink()]
    for case in cases:
        remaining();evidence=base/case['mode']/'ved-candidate-compiler-evidence'
        if evidence.exists():
            for folder,dirs,files in os.walk(evidence,followlinks=False):
                remaining();dirs[:]=[d for d in dirs if not(pathlib.Path(folder)/d).is_symlink()]
                assert len(dirs)<=100 and len(candidates)+len(files)<=4096
                candidates.extend(pathlib.Path(folder)/f for f in files)
    for src in candidates:
        remaining();st=src.lstat();assert stat.S_ISREG(st.st_mode)and st.st_uid==owner_uid and st.st_nlink==1 and st.st_size<=8*1024**2;total+=st.st_size;assert total<=64*1024**2
        relative=src.relative_to(base);dest=transport/relative;dest.parent.mkdir(parents=True,exist_ok=True);data=src.read_bytes();remaining();dest.write_bytes(data);remaining();pins.append({'path':str(relative),'bytes':len(data),'sha256':hashlib.sha256(data).hexdigest()})
    remaining();(transport/'TRANSPORT-PINS.json').write_text(json.dumps(pins,indent=2));remaining();return {'files':len(pins),'bytes':total,'transport':str(transport)}
