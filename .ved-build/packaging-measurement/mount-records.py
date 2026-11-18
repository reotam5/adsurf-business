# Compare complete Docker mount records, ignoring record order only.
import json

def exact_mount_records(mounts):
    assert isinstance(mounts,list),'mount list required'
    keyed={}
    for record in mounts:
        assert isinstance(record,dict),'mount record required'
        destination=record.get('Destination')
        assert isinstance(destination,str)and destination.startswith('/'),'absolute mount destination required'
        assert destination not in keyed,'duplicate mount destination'
        # JSON preserves scalar types and every field; only object-key order is irrelevant.
        keyed[destination]=json.dumps(record,sort_keys=True,separators=(',',':'),allow_nan=False)
    return keyed

def require_exact_mounts(before,after):
    assert exact_mount_records(before)==exact_mount_records(after),'complete frozen mount set drift'
    return True
