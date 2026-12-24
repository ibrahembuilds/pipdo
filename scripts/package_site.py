"""Build the Hostinger archive without rebuilding platform releases."""
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
PUBLIC_FILES = (
    'index.html', 'skydive-alternative.html', 'robots.txt', 'sitemap.xml', 'latest.json',
    '.htaccess', 'app.js', 'download.js', 'style.css', 'mark.svg', 'clouds.webp', 'mist.webp', 'pipdo-flying.webp',
    'claude-color.svg', 'codex-color.svg', 'gemini-color.svg', 'openrouter.svg',
    'ollama.svg', 'lmstudio.svg', 'LobeHub.txt', 'preview.png',
    'mcp-panel.png', 'archivo.woff2', 'Archivo-LICENSE.txt',
)


def package_site():
    # The app compares its own version with this file, so the two must be released together.
    version = json.loads((ROOT / 'package.json').read_text(encoding='utf-8'))['version']
    latest = json.loads((ROOT / 'site' / 'latest.json').read_text(encoding='utf-8'))['version']
    if latest != version:
        raise SystemExit(f'site/latest.json says {latest} but package.json says {version}. Update the version, date and notes in site/latest.json.')
    destination = ROOT / 'output' / 'Pipdo-Hostinger.zip'
    destination.parent.mkdir(exist_ok=True)
    with ZipFile(destination, 'w', ZIP_DEFLATED) as website:
        for name in PUBLIC_FILES:
            website.write(ROOT / 'site' / name, name)
    return destination


if __name__ == '__main__':
    print(package_site())
