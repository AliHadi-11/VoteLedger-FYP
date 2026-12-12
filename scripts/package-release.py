"""Build a fresh-data Windows ZIP from verified vendor archives and local source."""
import base64
import hashlib
import json
import tarfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT.parent / 'deliverables'
OUT.mkdir(exist_ok=True)
PREFIX = 'VoteLedger-Offline/'
target = OUT / 'VoteLedger-Offline-Windows-x64.zip'
inventory = []
for metadata in (ROOT / 'node_modules').rglob('package.json'):
    try:
        item = json.loads(metadata.read_text())
        if item.get('name') and item.get('version'):
            inventory.append({key: item[key] for key in ['name', 'version', 'license', 'repository'] if key in item})
    except (ValueError, UnicodeError):
        continue
(ROOT / 'docs/dependency-inventory.json').write_text(json.dumps(inventory, indent=2))
files = {}
folders = ['app', 'components', 'lib', 'server', 'ai-module', 'public', 'scripts', 'tests', 'docs', 'evidence', 'node_modules', '.next/standalone']
for folder in folders:
    for file in (ROOT / folder).rglob('*'):
        if not file.is_file():
            continue
        rel = file.relative_to(ROOT).as_posix()
        parts = file.relative_to(ROOT).parts
        if any(p in {'__pycache__', '.cache', '.bin'} for p in parts) or rel.startswith('.next/standalone/data/'):
            continue
        if any(p.startswith(('swc-linux-', 'swc-darwin-', 'swc-win32-arm64-', 'sharp-linux-', 'sharp-libvips-linux-', 'sharp-darwin-', 'sharp-libvips-darwin-')) for p in parts):
            continue
        if any(p.startswith(('swc-win32-x64-', 'sharp-win32-x64', 'sharp-libvips-win32-x64')) for p in parts):
            continue  # Read large native files directly from their verified archive below.
        if rel in {'docs/package-integrity.json', 'evidence/integration-services.log', 'evidence/runtime-preparation.log', 'evidence/linux-node-path.txt'}:
            continue
        files[rel] = file
for file in ROOT.iterdir():
    if file.is_file() and (file.suffix in {'.json', '.mjs', '.ts', '.md', '.cmd', '.sh'} or file.name == '.gitignore'):
        files[file.name] = file

records = []
with zipfile.ZipFile(target, 'w', compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as out:
    def add(name, data):
        out.writestr(PREFIX + name, data)
        records.append({'path': name, 'bytes': len(data), 'sha256': hashlib.sha256(data).hexdigest()})

    for name, file in sorted(files.items()):
        add(name, file.read_bytes())
    runtime_manifest = json.loads((ROOT / 'docs/runtime-manifest.json').read_text())
    for item in runtime_manifest:
        if not item['file'].endswith('.zip'):
            continue
        archive = ROOT / '.release-cache' / item['file']
        assert hashlib.sha256(archive.read_bytes()).hexdigest() == item['sha256']
        with zipfile.ZipFile(archive) as source:
            assert source.testzip() is None
            for member in source.infolist():
                if member.is_dir():
                    continue
                if item['file'].startswith('node-'):
                    name = 'runtime/node/' + '/'.join(Path(member.filename).parts[1:])
                else:
                    name = 'runtime/python/' + member.filename
                    if member.filename.endswith('._pth'):
                        continue
                add(name, source.read(member))
    add('runtime/python/python313._pth', b'python313.zip\n.\nLib/site-packages\nimport site\n')
    wheel_manifest = []
    for wheel in sorted((ROOT / '.release-cache/windows-wheels').glob('*.whl')):
        wheel_manifest.append({'file': wheel.name, 'sha256': hashlib.sha256(wheel.read_bytes()).hexdigest()})
        with zipfile.ZipFile(wheel) as source:
            assert source.testzip() is None
            for member in source.infolist():
                if not member.is_dir():
                    add('runtime/python/Lib/site-packages/' + member.filename, source.read(member))
    add('docs/windows-wheel-manifest.json', json.dumps(wheel_manifest, indent=2).encode())
    native = json.loads((ROOT / 'docs/windows-native-manifest.json').read_text())
    for item in native:
        archive = ROOT / '.release-cache/windows-native' / item['archive']
        algorithm, expected = item['integrity'].split('-', 1)
        assert base64.b64encode(hashlib.new(algorithm, archive.read_bytes()).digest()).decode() == expected
        with tarfile.open(archive) as source:
            for member in source.getmembers():
                if member.isfile():
                    relative = '/'.join(Path(member.name).parts[1:])
                    add('node_modules/' + item['name'] + '/' + relative, source.extractfile(member).read())
    # No generated database, setup code, session, or user key enters the release.
    assert not any(r['path'].startswith(('data/', '.next/standalone/data/')) or Path(r['path']).name in {'accounts.sqlite', 'ledger-1.sqlite', 'ledger-2.sqlite', 'ledger-3.sqlite', 'first-run-code.txt'} for r in records)
    assert len({r['path'] for r in records}) == len(records)
    out.writestr(PREFIX + 'docs/package-integrity.json', json.dumps(records, indent=2))

with zipfile.ZipFile(target) as archive:
    assert archive.testzip() is None
    required = ['runtime/node/node.exe', 'runtime/python/python.exe', 'runtime/python/Lib/site-packages/colorama/__init__.py', 'node_modules/@next/swc-win32-x64-msvc/next-swc.win32-x64-msvc.node', '.next/standalone/server.js', '.next/standalone/.next/BUILD_ID']
    for name in required:
        assert archive.getinfo(PREFIX + name).file_size > 0, name
digest = hashlib.sha256(target.read_bytes()).hexdigest()
summary = {'file': target.name, 'sha256': digest, 'bytes': target.stat().st_size, 'files': len(records)+1, 'zipCRC': 'passed', 'freshData': True, 'nativeWindowsExecution': 'not tested'}
(OUT / 'VoteLedger-Package-Verification.json').write_text(json.dumps(summary, indent=2))
print(json.dumps(summary, indent=2), flush=True)
