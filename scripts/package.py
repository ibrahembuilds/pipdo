"""Create both read-only companion archives and a static site ZIP."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
from tarfile import open as taropen
import hashlib
import os
from package_site import package_site

ROOT = Path(__file__).resolve().parents[1]
os.chdir(ROOT)
OUT = ROOT / 'output' / 'release'
OUT.mkdir(exist_ok=True, parents=True)
FILES = ['index.html', 'pipdo.py', 'app.js', 'style.css', 'README.md', 'mark.svg', 'archivo.woff2', 'Archivo-LICENSE.txt']
MAC = OUT / 'Pipdo-Companion-macOS.zip'
LINUX = OUT / 'Pipdo-Companion-Linux.tar.gz'
WIN = OUT / 'Pipdo-Windows-x64.zip'
SETUP = OUT / 'Pipdo-Setup-x64.exe'
with ZipFile(MAC, 'w', ZIP_DEFLATED) as mac, taropen(LINUX, 'w:gz') as linux:
    for name in FILES + ['LICENSE']:
        source = Path('LICENSE') if name == 'LICENSE' else Path('companion') / name
        target = 'Pipdo-Companion/' + name
        mac.write(source, target)
        linux.add(source, target)
    script = b'#!/bin/sh\ncd "$(dirname "$0")" || exit 1\nexec python3 pipdo.py\n'
    from zipfile import ZipInfo
    opener = ZipInfo('Pipdo-Companion/Pipdo.command')
    opener.create_system = 3
    opener.external_attr = 0o100755 << 16
    mac.writestr(opener, script)
    from tarfile import TarInfo
    from io import BytesIO
    opener = TarInfo('Pipdo-Companion/pipdo.sh')
    opener.mode = 0o755
    opener.size = len(script)
    linux.addfile(opener, BytesIO(script))

package_site()

with (OUT / 'SHA256SUMS.txt').open('w',encoding='utf-8',newline='\n') as hashes:
    for path in (SETUP, WIN, MAC, LINUX):
        if path.is_file():
            print(hashlib.sha256(path.read_bytes()).hexdigest(),path.name,sep='  ',file=hashes)

