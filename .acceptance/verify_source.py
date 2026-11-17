import hashlib,json,pathlib
root=pathlib.Path(__file__).resolve().parents[1]
for row in json.loads((root/'.acceptance/SELECTED-SOURCE.json').read_text()):
 p=root/row['path']
 if hashlib.sha256(p.read_bytes()).hexdigest()!=row['sha256']:raise ValueError('Selected source mismatch: '+row['path'])
print('EXACT_SELECTED_SOURCE_VERIFIED')
