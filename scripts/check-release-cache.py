"""Verify cached vendor runtime archives; re-fetch corrupt cache entries only."""
import hashlib
import json
import urllib.request
import zipfile
from pathlib import Path

root=Path(__file__).resolve().parent.parent
for item in json.loads((root/'docs/runtime-manifest.json').read_text()):
    file=root/'.release-cache'/item['file']
    if not file.exists() or hashlib.sha256(file.read_bytes()).hexdigest()!=item['sha256']:
        print('Re-fetching damaged runtime cache:',item['file'],flush=True)
        temp=file.with_suffix(file.suffix+'.verified-part')
        with urllib.request.urlopen(item['source'],timeout=120) as response, temp.open('wb') as out:
            while chunk:=response.read(1024*1024):
                out.write(chunk)
        assert hashlib.sha256(temp.read_bytes()).hexdigest()==item['sha256'], item['file']
        temp.replace(file)
    print('SHA-256 verified:',item['file'],flush=True)
for file in (root/'.release-cache/windows-wheels').glob('*.whl'):
    with zipfile.ZipFile(file) as archive:
        assert archive.testzip() is None, file.name
print('Python wheel CRC checks passed',flush=True)
