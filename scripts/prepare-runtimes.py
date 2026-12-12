"""Release preparation only. The finished package never runs this networked script."""
import concurrent.futures
import hashlib
import json
import re
import tarfile
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CACHE = ROOT / '.release-cache'
CACHE.mkdir(exist_ok=True)


def download(url, target, expected=None):
    target.parent.mkdir(parents=True, exist_ok=True)
    if not target.exists():
        temp = target.with_suffix(target.suffix + '.part')
        with urllib.request.urlopen(url, timeout=120) as response, temp.open('wb') as out:
            while chunk := response.read(1024 * 1024):
                out.write(chunk)
        temp.replace(target)
    digest = hashlib.sha256(target.read_bytes()).hexdigest()
    if expected and digest != expected:
        raise ValueError('Checksum mismatch: ' + target.name)
    print('Verified', target.name, target.stat().st_size, flush=True)
    return {'source': url, 'file': target.name, 'sha256': digest, 'bytes': target.stat().st_size}


def node():
    base = 'https://nodejs.org/dist/latest-v22.x/'
    sums = urllib.request.urlopen(base + 'SHASUMS256.txt', timeout=30).read().decode()
    wanted = [(line.split()[0], line.split()[1]) for line in sums.splitlines() if line.endswith(('win-x64.zip', 'linux-x64.tar.xz'))]
    manifest = []
    for digest, name in wanted:
        target = CACHE / name
        manifest.append(download(base + name, target, digest))
        if name.endswith('.zip'):
            dest = ROOT / 'runtime/node'
            with zipfile.ZipFile(target) as archive:
                for member in archive.infolist():
                    tail = Path(*Path(member.filename).parts[1:])
                    if not tail.parts or member.is_dir():
                        continue
                    file = dest / tail
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_bytes(archive.read(member))
        else:
            dest = ROOT / 'runtime-linux'
            dest.mkdir(exist_ok=True)
            with tarfile.open(target) as archive:
                archive.extractall(dest, filter='data')
            (ROOT / 'evidence/linux-node-path.txt').write_text(str(dest / name.removesuffix('.tar.xz') / 'bin/node'))
    return manifest


def python():
    listing = urllib.request.urlopen('https://www.python.org/ftp/python/', timeout=30).read().decode()
    releases = sorted(set(re.findall(r'href="(3\.13\.\d+)/', listing)), key=lambda s: tuple(map(int, s.split('.'))), reverse=True)
    for version in releases:
        url = f'https://www.python.org/ftp/python/{version}/python-{version}-embed-amd64.zip'
        try:
            urllib.request.urlopen(urllib.request.Request(url, method='HEAD'), timeout=20).close()
        except Exception:
            continue
        target = CACHE / f'python-{version}-embed-amd64.zip'
        item = download(url, target)
        dest = ROOT / 'runtime/python'
        dest.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(target) as archive:
            archive.extractall(dest)
        (dest / 'python313._pth').write_text('python313.zip\n.\nLib/site-packages\nimport site\n')
        (ROOT / 'evidence/windows-python-version.txt').write_text(version)
        return [item]
    raise RuntimeError('A Python embeddable distribution could not be obtained')


if __name__ == '__main__':
    with concurrent.futures.ThreadPoolExecutor(max_workers=2) as pool:
        items = list(pool.map(lambda fn: fn(), [node, python]))
    (ROOT / 'docs/runtime-manifest.json').write_text(json.dumps([item for group in items for item in group], indent=2))
