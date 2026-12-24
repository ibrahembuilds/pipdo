# Prepare release files

For a new version, change `version` in every package.json, `AppVersion` in `scripts/installer.iss`, the numbers in `native/win/version.cs` and `VERSION` in `services/mcp/src/server.ts`. Then set the same version, the date and up to six short notes in `site/latest.json`: open copies of Pipdo read that file from the website once a day to show that an update is out. `package_site.py` stops if the two versions differ.

Start in a fresh Windows x64 checkout with Microsoft Edge, Node 26, Python 3.9+, .NET Framework 4.8 and Inno Setup 6 (`winget install JRSoftware.InnoSetup`; without it the build skips Setup.exe).

```powershell
npm ci
npm run typecheck
npm run app:build
node scripts/windows.mjs
python scripts/package.py
```

The Windows builder packages a fresh application folder, the current Node executable with its upstream license, Playwright, the compiled UI, the Windows binaries and third-party notices. It requires access to GitHub for the matching Node license. It deliberately excludes local settings and histories. Use an official Node installation. The resulting app is unsigned.

The Windows builder also makes `Pipdo-Setup-x64.exe` from `scripts/installer.iss`. It installs for the current user only (no admin prompt) into `%LOCALAPPDATA%\Programs\Pipdo`, adds a Start menu entry, an optional desktop shortcut and an uninstaller. Setup and the uninstaller close a running Pipdo first. The uninstaller asks before deleting settings, keys and task history, and keeps them by default. Keep the AppId in the script unchanged so new versions upgrade in place.

The website serves the downloads itself: upload Pipdo-Setup-x64.exe, the three platform archives and SHA256SUMS.txt from output/release to `downloads/` in the site's document root. Publish the same files to the GitHub release. Test them in clean directories first. Keep the names stable because the website links to them. Upload the downloads before `latest.json`, so nobody is told about a file that is not there yet.

The separate output/Pipdo-Hostinger.zip contains only the static site. Extract its contents into the site's document root. Keep index.html at the root and leave the `downloads/` folder in place. Do not publish the whole project to a web server.

The home page shows the app’s own screens in a frame. After changes to the app’s screens, run `npm run build:try -w apps/desktop`; it writes `site/try/`, which works on a pretend poster without a server or an AI. For website-only changes run `python scripts/package_site.py`. This leaves platform archives and checksums untouched. Check that the live home page, `/skydive-alternative.html`, `/robots.txt` and `/sitemap.xml` serve the new content on https://pipdo.site/. Use the verified domain property in Search Console to submit https://pipdo.site/sitemap.xml and inspect both page URLs.

