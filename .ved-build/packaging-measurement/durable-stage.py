# Source-only host controls for the exact durable stage. No product imports.
import os,stat,time,hashlib,json,pathlib,shutil
LIMITS={'bytes':3*1024**3,'files':10000,'directories':5000,'links':5000,'singleBytes':256*1024**2}
def ident(st):
    return {'device':st.st_dev,'inode':st.st_ino,'uid':st.st_uid,'gid':st.st_gid,'mode':stat.S_IMODE(st.st_mode)}
def metadata(st):
    return dict(ident(st),size=st.st_size,nlink=st.st_nlink,mtimeNS=st.st_mtime_ns,ctimeNS=st.st_ctime_ns)
def measure(root,expected_root,expected_links,deadline,hash_files=True):
    root=pathlib.Path(root);flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW
    fd=os.open(root,flags);rootmeta=metadata(os.fstat(fd));rows=[];totals={'bytes':0,'files':0,'directories':0,'links':0};foundlinks={}
    def gate():assert time.monotonic()<deadline,'original stage measurement deadline'
    def walk(dfd,prefix):
        gate();dbefore=os.fstat(dfd)
        with os.scandir(dfd)as iterator:names=sorted(e.name for e in iterator)
        for name in names:
            gate();assert name not in ['.','..']and '/'not in name
            rel=prefix+name;before=os.stat(name,dir_fd=dfd,follow_symlinks=False);assert before.st_dev==expected_root['device'],'nested/cross-device stage object';item={'path':rel,**metadata(before)}
            if stat.S_ISDIR(before.st_mode):
                totals['directories']+=1;assert totals['directories']<=LIMITS['directories'];assert before.st_uid==1000 and stat.S_IMODE(before.st_mode)==0o755,'unexpected stage directory identity/mode'
                child=os.open(name,flags,dir_fd=dfd)
                try:
                    assert metadata(os.fstat(child))==metadata(before);walk(child,rel+'/');assert metadata(os.fstat(child))==metadata(before)
                finally:os.close(child)
                item['kind']='directory'
            elif stat.S_ISLNK(before.st_mode):
                totals['links']+=1;assert totals['links']<=LIMITS['links'];assert before.st_uid==1000 and before.st_nlink==1
                target=os.readlink(name,dir_fd=dfd);assert expected_links.get(rel)==target,'unexpected stage link';foundlinks[rel]=target;item.update(kind='link',target=target)
            else:
                assert stat.S_ISREG(before.st_mode)and before.st_uid==1000 and stat.S_IMODE(before.st_mode)==0o644 and before.st_nlink==1,'unexpected stage regular/type/mode/linkcount'
                totals['files']+=1;totals['bytes']+=before.st_size;assert before.st_size<=LIMITS['singleBytes']and totals['files']<=LIMITS['files']and totals['bytes']<=LIMITS['bytes']
                item['kind']='regular'
                if hash_files:
                    f=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=dfd)
                    try:
                        assert metadata(os.fstat(f))==metadata(before);h=hashlib.sha256();count=0
                        while True:
                            gate();b=os.read(f,1024*1024)
                            if not b:break
                            count+=len(b);assert count<=before.st_size and count<=LIMITS['singleBytes'];h.update(b)
                        assert count==before.st_size and metadata(os.fstat(f))==metadata(before);item['sha256']=h.hexdigest()
                    finally:os.close(f)
            assert metadata(os.stat(name,dir_fd=dfd,follow_symlinks=False))==metadata(before);rows.append(item)
        assert metadata(os.fstat(dfd))==metadata(dbefore),'stage directory changed during read'
    try:
        assert ident(os.fstat(fd))==expected_root and stat.S_ISDIR(os.fstat(fd).st_mode);walk(fd,'');assert ident(os.fstat(fd))==expected_root
    finally:os.close(fd)
    assert ident(root.lstat())==expected_root and not root.is_symlink()
    if hash_files:assert foundlinks==expected_links,'complete stage dependency-link set differs'
    rows.sort(key=lambda a:a['path']);return {'root':expected_root,'rootMetadata':rootmeta,'totals':totals,'rows':rows,'vectorSHA256':hashlib.sha256(json.dumps(rows,sort_keys=True,separators=(',',':')).encode()).hexdigest(),'withinOriginalDeadline':time.monotonic()<deadline}

def live_bounds(root,expected_root,deadline):
    # Live files can be changing and links still staging, so inspect lstat only; never follow them.
    root=pathlib.Path(root);assert shutil.disk_usage(root).free>=2*1024**3,'host free-space reserve below2GiB';assert ident(root.lstat())==expected_root and not root.is_symlink();totals={'bytes':0,'files':0,'directories':0,'links':0}
    def walk(fd):
        assert time.monotonic()<deadline
        with os.scandir(fd)as iterator:names=[e.name for e in iterator]
        for name in names:
            try:s=os.stat(name,dir_fd=fd,follow_symlinks=False)
            except FileNotFoundError:continue
            if stat.S_ISLNK(s.st_mode):totals['links']+=1
            elif stat.S_ISDIR(s.st_mode):
                totals['directories']+=1
                try:child=os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
                except FileNotFoundError:continue
                try:
                    opened=os.fstat(child);assert opened.st_dev==s.st_dev==expected_root['device']and opened.st_ino==s.st_ino,'live opened directory identity';walk(child)
                finally:os.close(child)
            else:
                assert stat.S_ISREG(s.st_mode);totals['files']+=1;totals['bytes']+=s.st_size;assert s.st_size<=LIMITS['singleBytes']
            for k in totals:assert totals[k]<=LIMITS[k],'live whole-stage '+k+' cap'
    fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        assert ident(os.fstat(fd))==expected_root,'live opened root differs';walk(fd);assert ident(os.fstat(fd))==expected_root
    finally:os.close(fd)
    return totals
