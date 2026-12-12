"""Package the stabilized source and existing verified Windows runtimes."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import zipfile

ROOT = Path(__file__).resolve().parent.parent
OUT = Path(os.environ.get('VOTELEDGER_RELEASE_DIR', str(ROOT.parent / 'deliverables')))
OUT.mkdir(parents=True, exist_ok=True)
PREFIX = 'VoteLedger-Offline/'
tracked = subprocess.check_output(['git', 'ls-files', '-z'], cwd=ROOT).decode().split('\0')
files = {name: ROOT / name for name in tracked if name and name != 'docs/package-integrity.json'}
bundle = OUT / 'VoteLedger-history.bundle'
subprocess.run(['git', 'bundle', 'create', str(bundle), '--all'], cwd=ROOT, check=True)
files['VoteLedger-history.bundle'] = bundle


def digest(file):
    with file.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest()


def add_tree(folder):
    for file in (ROOT / folder).rglob('*'):
        if not file.is_file():
            continue
        rel = file.relative_to(ROOT)
        if any(p in {'__pycache__', '.cache', '.bin'} for p in rel.parts):
            continue
        if any(p.startswith(('swc-linux-', 'swc-darwin-', 'swc-win32-arm64-', 'sharp-linux-', 'sharp-libvips-linux-', 'sharp-darwin-', 'sharp-libvips-darwin-')) for p in rel.parts):
            continue
        if '.env' == file.name or file.name.startswith('.env.') and file.name != '.env.example':
            raise ValueError('Private environment file in release input: ' + str(rel))
        if rel.as_posix().startswith('.next/standalone/data/'):
            raise ValueError('Private data in standalone output')
        files[rel.as_posix()] = file


def add_linked_dependencies():
    # npm installs local file packages as directory links. pathlib.rglob does
    # not traverse those links, so explicitly use the tracked vendor files at
    # the module path Node expects inside an ordinary extracted ZIP.
    packages = json.loads((ROOT / 'package-lock.json').read_text())['packages']
    for alias, entry in packages.items():
        if not entry.get('link'):
            continue
        target = Path(entry['resolved'])
        destination = Path(alias)
        if (target.is_absolute() or '..' in target.parts or target.parts[:1] != ('vendor',)
                or destination.is_absolute() or '..' in destination.parts
                or destination.parts[:1] != ('node_modules',)):
            raise ValueError('Unexpected linked dependency: ' + alias)
        prefix = target.as_posix() + '/'
        if prefix + 'package.json' not in files:
            raise ValueError('Missing tracked dependency manifest: ' + str(target))
        for name, source in list(files.items()):
            if name.startswith(prefix):
                files[alias + '/' + name[len(prefix):]] = source


def write_zip(target, sources, portable):
    records = []
    for name, file in sorted(sources.items()):
        if name.startswith(('data/', '.venv/', '.test-data/', 'credentials/')) or Path(name).name in {'accounts.sqlite', 'first-run-code.txt', 'settings.json'}:
            raise ValueError('Private runtime file in release: ' + name)
        records.append({'path': name, 'bytes': file.stat().st_size, 'sha256': digest(file)})
    with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as output:
        for record in records:
            output.write(sources[record['path']], PREFIX + record['path'])
        output.writestr(PREFIX + 'docs/package-integrity.json', json.dumps(records, indent=2))
    with zipfile.ZipFile(target) as archive:
        assert archive.testzip() is None
        assert len(archive.namelist()) == len(set(archive.namelist()))
        if portable:
            for name in ['runtime/node/node.exe', 'runtime/python/python.exe', 'runtime/python/Lib/site-packages/sklearn/__init__.py', 'node_modules/@next/swc-win32-x64-msvc/next-swc.win32-x64-msvc.node', 'node_modules/braces/package.json', 'node_modules/braces/index.js', '.next/standalone/server.js', '.next/standalone/.next/BUILD_ID', '.next/types/routes.d.ts', '.env.example']:
                assert archive.getinfo(PREFIX + name).file_size > 0, name
    return {'file': target.name, 'bytes': target.stat().st_size, 'sha256': digest(target), 'files': len(records) + 1, 'zipCRC': 'passed', 'freshData': True, 'nativeWindowsExecution': 'not tested', 'sourceCommit': subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=ROOT, text=True).strip()}


source = write_zip(OUT / 'VoteLedger-Final-Source.zip', files.copy(), False)
for directory in ['node_modules', 'runtime', '.next/standalone', '.next/types']:
    add_tree(directory)
add_linked_dependencies()
portable = write_zip(OUT / 'VoteLedger-Final-Offline-Windows-x64.zip', files, True)
report = {'portable': portable, 'source': source, 'history': 'VoteLedger-history.bundle contains fix/final-stabilization and original baseline commits'}
(OUT / 'VoteLedger-Package-Verification.json').write_text(json.dumps(report, indent=2) + '\n')
print(json.dumps(report, indent=2), flush=True)
