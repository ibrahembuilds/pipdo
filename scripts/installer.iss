; Pipdo for Windows x64: Setup.exe built from the staged release folder by scripts/windows.mjs.
;   ISCC /DSourceDir=<staged Pipdo folder> /DOutputDir=output\release /DAppVersion=0.4.1 scripts\installer.iss
; Installs for the current user only (no admin prompt) into %LOCALAPPDATA%\Programs\Pipdo, because
; Pipdo keeps its settings, keys and task history in .data next to Pipdo.exe and must be able to write there.

#ifndef SourceDir
  #error Pass /DSourceDir=<staged Pipdo folder>
#endif
#ifndef OutputDir
  #define OutputDir "..\output\release"
#endif
#ifndef AppVersion
  #define AppVersion "0.4.1"
#endif

[Setup]
; Keep this AppId forever: it is how Windows knows a new Setup upgrades the same app.
AppId={{67BAA1BA-AAEC-4039-AE62-F5AE520C1F55}
AppName=Pipdo
AppVersion={#AppVersion}
AppVerName=Pipdo {#AppVersion}
AppPublisher=Pipdo
AppPublisherURL=https://pipdo.site/
AppSupportURL=https://github.com/ibrahembuilds/pipdo/issues
AppUpdatesURL=https://pipdo.site/#install
; The maker, name and version Windows and virus scanners show for Setup itself.
VersionInfoVersion={#AppVersion}.0
VersionInfoCompany=Pipdo
VersionInfoProductName=Pipdo
VersionInfoDescription=Pipdo Setup
VersionInfoCopyright=Copyright (c) 2026 Pipdo contributors. MIT License.
DefaultDirName={localappdata}\Programs\Pipdo
DisableDirPage=yes
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutputDir}
OutputBaseFilename=Pipdo-Setup-x64
SetupIconFile={#SourceDir}\apps\desktop\public\pipdo.ico
UninstallDisplayIcon={app}\Pipdo.exe
UninstallDisplayName=Pipdo
; One page with an Install button, then the last page. The license is in the folder and on that page.
DisableReadyPage=yes
WizardSmallImageFile=setup-55.bmp,setup-83.bmp,setup-110.bmp
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; Setup closes a running Pipdo itself (see [Code]); this covers any other program holding a file.
CloseApplications=yes
RestartApplications=no

[Messages]
SetupWindowTitle=Setup - Pipdo
WizardSelectTasks=Install Pipdo
SelectTasksDesc=Free and open source, for your Windows account only.
SelectTasksLabel2=Press Install. You can remove Pipdo any time in Windows Settings, under Apps.%n%nPipdo uses the MIT License: anyone may use, copy and change it, and it comes without a warranty.
FinishedHeadingLabel=Pipdo is ready
FinishedLabel=You find Pipdo in the Start menu.
FinishedLabelNoIcons=You find Pipdo in the Start menu.
ClickFinish=Press Finish to close Setup.

[Tasks]
Name: "desktopicon"; Description: "Also put Pipdo on the desktop"; Flags: unchecked

[InstallDelete]
; What versions up to 0.4.0 brought along and Pipdo no longer needs. Settings, keys and history in .data stay.
Type: filesandordirs; Name: "{app}\node_modules"
Type: filesandordirs; Name: "{app}\native"
Type: filesandordirs; Name: "{app}\packages"
Type: filesandordirs; Name: "{app}\services"
Type: filesandordirs; Name: "{app}\.data\bin"

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{autoprograms}\Pipdo"; Filename: "{app}\Pipdo.exe"; Comment: "Say it. Pipdo does it."; AppUserModelID: "Pipdo.Desktop"
Name: "{autodesktop}\Pipdo"; Filename: "{app}\Pipdo.exe"; AppUserModelID: "Pipdo.Desktop"; Tasks: desktopicon

[Registry]
; "Open Pipdo when Windows starts" is switched on in Pipdo itself. Setup only takes it away again on uninstall.
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueType: none; ValueName: "Pipdo"; Flags: dontcreatekey uninsdeletevalue

[Run]
Filename: "{app}\Pipdo.exe"; Description: "Open Pipdo"; Flags: nowait postinstall skipifsilent

[UninstallDelete]
; The MCP endpoint (only there while "Let Claude Code and Codex use Pipdo" is on and Pipdo is open).
Type: files; Name: "{localappdata}\Pipdo\mcp-endpoint.json"
Type: dirifempty; Name: "{localappdata}\Pipdo"

[Code]
// Windows can't close Pipdo's background process for us, so an update over an open Pipdo would fail.
// Only programs running from this install folder, or showing its window, are ever touched.
const
  JustCount = 0;
  CloseWindow = 1;
  StopAll = 2;

function PipdoProcesses(Act: Integer): Integer;
var
  Wmi, List, Item: Variant;
  I, Pid, Code: Integer;
  Path, Line, Root: String;
  Window: Boolean;
begin
  Result := 0;
  Root := Lowercase(AddBackslash(ExpandConstant('{app}')));
  try
    Wmi := CreateOleObject('WbemScripting.SWbemLocator');
    Wmi := Wmi.ConnectServer('.', 'root\cimv2');
    List := Wmi.ExecQuery('SELECT * FROM Win32_Process WHERE Name="node.exe" OR Name="Pipdo.exe" OR Name="pipdo-helper.exe" OR (Name="msedge.exe" AND CommandLine LIKE "%app-window%" AND NOT CommandLine LIKE "%--type=%")');
    for I := 0 to List.Count - 1 do
    begin
      Item := List.ItemIndex(I);
      Path := '';
      Line := '';
      if not VarIsNull(Item.ExecutablePath) then Path := Item.ExecutablePath;
      if not VarIsNull(Item.CommandLine) then Line := Item.CommandLine;
      Pid := Item.ProcessId;
      Window := (Pos(Root + '.data\app-window', Lowercase(Line)) > 0) and (Pos('--type=', Line) = 0);
      if Window or (Pos(Root, Lowercase(Path)) = 1) then
      begin
        if Window or (Act <> CloseWindow) then Result := Result + 1;
        if Window and (Act = CloseWindow) then
          Exec(ExpandConstant('{sys}\taskkill.exe'), '/PID ' + IntToStr(Pid), '', SW_HIDE, ewWaitUntilTerminated, Code)
        else if Act = StopAll then
          Item.Terminate();
      end;
    end;
  except
    Log('Could not look for a running Pipdo: ' + GetExceptionMessage);
  end;
end;

procedure ClosePipdo();
var
  Tries: Integer;
begin
  // Closing the window stops everything the normal way. Whatever is still there a few seconds later is stopped.
  if PipdoProcesses(CloseWindow) > 0 then
    for Tries := 1 to 6 do
    begin
      Sleep(500);
      if PipdoProcesses(JustCount) = 0 then Exit;
    end;
  if PipdoProcesses(StopAll) > 0 then Sleep(700);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  // A first install has nothing to close, so it doesn't look at what is running.
  if not FileExists(ExpandConstant('{app}\Pipdo.exe')) then Exit;
  if PipdoProcesses(JustCount) = 0 then Exit;
  if SuppressibleMsgBox('Pipdo is open. Setup will close it to finish the update. A task that is running will stop.', mbInformation, MB_OKCANCEL, IDOK) <> IDOK then
  begin
    Result := 'Close Pipdo, then run Setup again.';
    Exit;
  end;
  ClosePipdo();
end;

// The only page before installing: its button does what it says.
procedure CurPageChanged(CurPageID: Integer);
begin
  if CurPageID = wpSelectTasks then WizardForm.NextButton.Caption := SetupMessage(msgButtonInstall);
end;

// Settings, saved keys and task history stay unless you choose to delete them, so a reinstall keeps them.
procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Data: String;
begin
  if CurUninstallStep = usUninstall then ClosePipdo();
  if CurUninstallStep = usPostUninstall then
  begin
    Data := ExpandConstant('{app}\.data');
    if DirExists(Data) then
      if SuppressibleMsgBox('Also delete your Pipdo settings, saved keys and task history?', mbConfirmation, MB_YESNO or MB_DEFBUTTON2, IDNO) = IDYES then
      begin
        DelTree(Data, True, True, True);
        RemoveDir(ExpandConstant('{app}'));
      end;
  end;
end;
