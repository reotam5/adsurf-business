# Exact map equality, then original pinned reference order. No reference mutation.
import json,hashlib

def exact_reference_order(actual,reference,expected_vector):
    def unique(rows):
        assert isinstance(rows,list),'core rows must be list'
        result={}
        for row in rows:
            assert isinstance(row,dict)and set(row)=={'path','bytes','sha256'},'exact core row fields'
            assert isinstance(row['path'],str)and row['path']not in result,'duplicate core path'
            assert type(row['bytes'])is int and row['bytes']>=0,'core byte count'
            assert isinstance(row['sha256'],str),'core digest required'
            result[row['path']]=row
        return result
    got=unique(actual);want=unique(reference)
    assert len(actual)==len(reference)==1318 and got.keys()==want.keys(),'complete core path set'
    for key in want:assert got[key]==want[key],'core row differs '+key
    ordered=[got[row['path']]for row in reference]
    assert ordered==reference,'reference-order exact rows'
    assert hashlib.sha256(json.dumps(ordered,separators=(',',':')).encode()).hexdigest()==expected_vector,'original core vector'
    return ordered
