# Exact known empty Vite temporary directory, retained in complete-stage custody.
OPTIONAL_EMPTY_DIRECTORY='apps/web/node_modules/.vite-temp'

def require_stage_directories(rows,expected):
    paths={}
    for row in rows:
        path=row['path'];assert path not in paths,'duplicate complete stage path';paths[path]=row
    actual={row['path']for row in rows if row['kind']=='directory'}
    assert not set(expected)-actual,'missing expected stage directory'
    extra=actual-set(expected)
    assert extra<= {OPTIONAL_EMPTY_DIRECTORY},'unexpected/empty stage directory'
    if OPTIONAL_EMPTY_DIRECTORY in paths:
        candidate=paths[OPTIONAL_EMPTY_DIRECTORY]
        assert candidate['kind']=='directory','Vite temporary path must be directory'
        assert candidate['uid']==candidate['gid']==1000 and candidate['mode']==0o755,'Vite temporary directory identity/mode'
        assert not any(path.startswith(OPTIONAL_EMPTY_DIRECTORY+'/')for path in paths),'Vite temporary directory must be empty'
    return {'optionalEmptyDirectory':OPTIONAL_EMPTY_DIRECTORY,'present':OPTIONAL_EMPTY_DIRECTORY in paths,'completeStageRowsUnmodified':True}
