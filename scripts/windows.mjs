// Build a fresh, allowlisted Windows distribution. Never copy the development profile.
import {cpSync,copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,writeFileSync,readdirSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import {rolldown} from 'rolldown';
import {buildHelper} from '../packages/model-hub/src/helper-exe.ts';

if(process.platform !== 'win32' || process.arch !== 'x64' || +process.versions.node.split('.')[0] < 26) throw Error('Run with Windows x64 Node 26+');
process.chdir(resolve(import.meta.dirname,'..'));
mkdirSync('output/release',{recursive:true});
const version=JSON.parse(readFileSync('package.json','utf8')).version;
if(!readFileSync('native/win/version.cs','utf8').includes('AssemblyFileVersion("'+version+'.0")')) throw Error('native/win/version.cs is not at '+version);
const stage=mkdtempSync(resolve('output/build-'));
const root=join(stage,'Pipdo');
const copy=(src,dest=src)=>cpSync(src,join(root,dest),{recursive:true,filter:p=>!/(?:^|[\\/])(?:\.env.*|\.data|\.git|__pycache__|.*\.log|.*\.lnk)$/.test(p)});
// Only what the app opens. No scripts, no compiler sources, no developer tools: less to download, to scan and to load.
for(const file of ['LICENSE','README.md','package.json','config/models.example.json','workflows/campaign-daily.fixture.json',
  'apps/desktop/dist','apps/desktop/public/pipdo.ico','notices/LobeHub.txt','services/app-server/package.json',
  // Claude Code and Codex start this one by its path, so it keeps it.
  'services/mcp/package.json','services/mcp/src/server.ts','services/mcp/src/endpoint.ts',
  ...['package.json','index.js','index.mjs','browsers.json','LICENSE','NOTICE','ThirdPartyNotices.txt',
    'lib/bootstrap.js','lib/coreBundle.js','lib/utilsBundle.js','lib/utilsBundle.js.LICENSE'].map(f=>'node_modules/playwright-core/'+f)]) copy(file);
// The app server as one readable file, in the folder its sources have, so it finds the rest the same way.
const app=await rolldown({input:'services/app-server/src/launch.ts',platform:'node',external:[/^node:/,'playwright-core']});
await app.write({dir:join(root,'services/app-server/src'),format:'esm',entryFileNames:'launch.js',chunkFileNames:'[name].js',minify:false});
await app.close();
for(const dep of ['react','react-dom','scheduler','@fontsource-variable/archivo','@fontsource/ibm-plex-mono']) {
  copy('node_modules/'+dep+'/LICENSE','notices/'+dep.split('/').at(-1)+'.txt');
}
mkdirSync(join(root,'runtime'));
copyFileSync(process.execPath,join(root,'runtime','node.exe'));
const license=await fetch('https://raw.githubusercontent.com/nodejs/node/'+process.version+'/LICENSE');
if(!license.ok) throw Error('Node license unavailable');
writeFileSync(join(root,'runtime','LICENSE.txt'),await license.text());
const win=process.env.SystemRoot;
execFileSync(join(win,'Microsoft.NET/Framework64/v4.0.30319/csc.exe'),[
  '-nologo','-target:winexe','-optimize+','-define:PORTABLE','-r:System.Windows.Forms.dll','-r:System.Drawing.dll',
  '-win32icon:'+resolve('apps/desktop/public/pipdo.ico'),'-out:'+join(root,'Pipdo.exe'),resolve('native/win/Pipdo.cs'),resolve('native/win/version.cs')
],{windowsHide:true,stdio:'inherit'});
buildHelper(join(root,'pipdo-helper.exe'));
writeFileSync(join(root,'START HERE.txt'),[
 'Pipdo for Windows x64','',
 'Extract the whole ZIP to a writable folder. Double-click Pipdo.exe. Requires Microsoft Edge.',
 'Hold Ctrl+Shift+Space in any app while Pipdo is running, and say what you want. Change this in Settings.',
 'Try Open Calculator. For screen AI, select a provider in Connections.',
 'Task text and screen content may go to the provider. Review sensitive actions.',
 'Move your mouse to pause. Press Esc twice to stop.',
 'This unsigned preview keeps your settings and task history inside .data in this folder.',
 'Do not share the folder after use. Share the original release ZIP instead.',
 'Source and support at https://github.com/ibrahembuilds/pipdo'
].join('\r\n'));
const files=readdirSync(root,{recursive:true});
if(files.some(p=>/^(?:\.data|config[\\/]models\.json|output)(?:[\\/]|$)/.test(p))) throw Error('Unexpected data in package');
const programs=files.filter(p=>/\.(?:exe|dll|node|ps1|psm1|bat|cmd|vbs|vbe|wsf|hta|scr|com|msi|sh|py|cs)$/i.test(p)).map(p=>p.replaceAll('\\','/')).sort();
if(programs.join()!=='Pipdo.exe,pipdo-helper.exe,runtime/node.exe') throw Error('Unexpected programs or scripts in the package: '+programs.join(', '));
console.log(files.length+' files and folders; programs: '+programs.join(', '));
const archive=resolve('output/release/Pipdo-Windows-x64.zip');
// Windows' own bsdtar: Git Bash's GNU tar reads "C:" in a path as a remote host.
execFileSync(join(win,'System32','tar.exe'),['-a','-cf',archive,'-C',stage,'Pipdo'],{windowsHide:true});
console.log(archive);
// Setup.exe (per-user install, Start menu, uninstaller) when Inno Setup is installed: winget install JRSoftware.InnoSetup
const iscc=[process.env.ISCC,join(process.env.LOCALAPPDATA??'','Programs/Inno Setup 6/ISCC.exe'),join(process.env['ProgramFiles(x86)']??'','Inno Setup 6/ISCC.exe'),join(process.env.ProgramFiles??'','Inno Setup 6/ISCC.exe')].find(p=>p&&existsSync(p));
if(iscc){
  // An antivirus scan can hold the new file for a moment, and Setup then fails to build. Trying again is enough.
  for(let left=3;;left--) try{
    execFileSync(iscc,['/Q','/DSourceDir='+root,'/DOutputDir='+resolve('output/release'),'/DAppVersion='+version,resolve('scripts/installer.iss')],{windowsHide:true,stdio:'inherit'});
    break;
  }catch(e){
    if(left<=1) throw e;
    await new Promise(r=>setTimeout(r,3000));
  }
  console.log(resolve('output/release/Pipdo-Setup-x64.exe'));
}else console.log('Inno Setup not found, so Pipdo-Setup-x64.exe was skipped. Install it with: winget install JRSoftware.InnoSetup');

