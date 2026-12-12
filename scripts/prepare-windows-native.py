"""Release-time vendor downloads. Never executed by the offline launcher."""
import base64
import hashlib
import io
import json
import tarfile
import urllib.request
from pathlib import Path

root = Path(__file__).resolve().parent.parent
packages = {'@next/swc-win32-x64-msvc': json.loads((root / 'node_modules/next/package.json').read_text())['version']}
sharp = root / 'node_modules/sharp/package.json'
if sharp.exists():
    for name, version in json.loads(sharp.read_text()).get('optionalDependencies', {}).items():
        if 'win32-x64' in name:
            packages[name] = version.lstrip('~^')
manifest = []
for name, version in packages.items():
    with urllib.request.urlopen(f'https://registry.npmjs.org/{name}/{version}', timeout=60) as response:
        metadata = json.load(response)
    url = metadata['dist']['tarball']
    with urllib.request.urlopen(url, timeout=120) as response:
        payload = response.read()
    integrity = metadata['dist']['integrity']
    algorithm, digest = integrity.split('-', 1)
    assert base64.b64encode(hashlib.new(algorithm, payload).digest()).decode() == digest
    cached = root / '.release-cache' / 'windows-native'
    cached.mkdir(parents=True, exist_ok=True)
    archive_name = name.replace('/', '__').replace('@', '') + '.tgz'
    (cached / archive_name).write_bytes(payload)
    destination = root / 'node_modules' / name
    destination.mkdir(parents=True, exist_ok=True)
    with tarfile.open(fileobj=io.BytesIO(payload), mode='r:gz') as archive:
        for member in archive.getmembers():
            if not member.isfile():
                continue
            relative = Path(*Path(member.name).parts[1:])
            assert '..' not in relative.parts
            target = destination / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(archive.extractfile(member).read())
    manifest.append({'name': name, 'version': version, 'source': url, 'integrity': integrity, 'archive': archive_name})
    print('Verified Windows native dependency:', name, version, flush=True)
(root / 'docs/windows-native-manifest.json').write_text(json.dumps(manifest, indent=2))
