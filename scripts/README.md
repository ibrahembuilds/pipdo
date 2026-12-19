# Prepare release files

Start in a fresh Windows x64 checkout with Microsoft Edge, Node 26, Python 3.9+ and .NET Framework 4.8.

```powershell
npm ci
npm run typecheck
npm run app:build
node scripts/windows.mjs
python scripts/package.py
```

The Windows builder packages a fresh application folder, the current Node executable with its upstream license, Playwright, the compiled UI, the Windows binaries and third-party notices. It requires access to GitHub for the matching Node license. It deliberately excludes local settings and histories. Use an official Node installation. The resulting app is unsigned.

Publish only the three platform archives and SHA256SUMS.txt in output/release to the GitHub release. Test them in clean directories first. Keep asset names stable because the static website links to the latest GitHub release.

The separate output/Pipdo-Hostinger.zip contains only the static site. Extract its contents into the site's document root. Keep index.html at the root. Do not publish the whole project to a web server.

