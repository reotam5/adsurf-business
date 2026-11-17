import pathlib,json,hashlib
ROOT=pathlib.Path(__file__).resolve().parent
for name,digest in json.loads((ROOT/'BINDING.json').read_text())['files'].items():
 p=ROOT/name
 if p.is_symlink()or not p.is_file()or hashlib.sha256(p.read_bytes()).hexdigest()!=digest:raise ValueError('Source binding mismatch: '+name)
print('EXACT_PG17_INSTALLER_SOURCE_VERIFIED')
