"""Build the Hostinger archive without rebuilding platform releases."""
import hashlib
import json
import re
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
PUBLIC_FILES = (
    'index.html', 'skydive-alternative.html', 'open-source-skydive.html', 'robots.txt', 'sitemap.xml', 'llms.txt', 'latest.json',
    '.htaccess', 'app.js', 'download.js', 'style.css', 'home.css', 'mark.svg', 'clouds.webp', 'try-first.webp', 'try-phone.webp',
    'shot-live.webp', 'shot-back.webp', 'shot-show.webp', 'shot-list.webp', 'shot-routines.webp',
    'shot-setup.webp', 'shot-signin.webp', 'shot-start.webp',
    'claude-color.svg', 'codex-color.svg', 'gemini-color.svg', 'openrouter.svg',
    'ollama.svg', 'lmstudio.svg', 'LobeHub.txt', 'preview.png',
    'mcp-panel.png', 'archivo.woff2', 'Archivo-LICENSE.txt', 'svgl.txt',
    '48b3fa14d323b63979eaa4116f729b45.txt',  # IndexNow: tells Bing and others that a page changed. Public on purpose.
    'app-chrome.svg', 'app-edge.svg', 'app-excel.svg', 'app-outlook.svg', 'app-powerpoint.svg', 'app-slack.svg', 'app-whatsapp.svg', 'app-word.svg',
)
# Browsers keep these for a year, so each page asks for them with a fingerprint that changes when they do.
STAMPED = ('style.css', 'home.css', 'app.js', 'download.js')


def stamp():
    """Put the fingerprint of each script, style and early picture in the pages (style.css?v=1a2b3c4d)."""
    site = ROOT / 'site'

    def put(path, names, before):
        text = new = path.read_text(encoding='utf-8')
        for name in names:
            mark = hashlib.sha256((site / name).read_bytes().replace(b'\r\n', b'\n')).hexdigest()[:8]
            new = re.sub(before + re.escape(name) + r'(\?v=[0-9a-f]+)?(?=[")])', lambda m: m.group(1) + name + '?v=' + mark, new)
        if new != text:
            path.write_text(new, encoding='utf-8', newline='\n')

    # The style sheet first: its own fingerprint depends on the pictures it names.
    put(site / 'home.css', ('clouds.webp',), r'(url\()')
    for page in sorted(site.glob('*.html')):
        put(page, STAMPED, r'((?:href|src)=")')



def package_site():
    # The app compares its own version with this file, so the two must be released together.
    version = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['version']
    latest = json.loads((ROOT / 'site' / 'latest.json').read_text(encoding='utf-8'))['version']
    if latest != version:
        raise SystemExit(f'site/latest.json says {latest} but package.json says {version}. Update the version, date and notes in site/latest.json.')
    stamp()
    destination = ROOT / 'output' / 'Pipdo-Hostinger.zip'
    destination.parent.mkdir(exist_ok=True)
    with ZipFile(destination, 'w', ZIP_DEFLATED) as website:
        for name in PUBLIC_FILES:
            website.write(ROOT / 'site' / name, name)
        # The screens people can try on the home page: npm run build:try -w apps/desktop
        tries = [p for p in sorted((ROOT / 'site' / 'try').iterdir()) if p.is_file()]
        if not any(p.name == 'try.html' for p in tries):
            raise SystemExit('site/try is missing. Run: npm run build:try -w apps/desktop')
        for path in tries:
            website.write(path, f'try/{path.name}')
    return destination


if __name__ == '__main__':
    print(package_site())
