# Recreate the Windows shortcuts after moving or rebuilding this project.
$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..\..')).Path
Push-Location -LiteralPath $root
try {
  if (Test-Path -LiteralPath '.\runtime\node.exe') {
    $exe = (Resolve-Path '.\Pipdo.exe').Path
  } else {
  node.exe --input-type=module -e "import {ensureDesktop} from './services/app-server/src/desktop.ts'; ensureDesktop()"
  if ($LASTEXITCODE -ne 0) { throw 'Could not build the launcher.' }
  $exe = (Resolve-Path '.data\bin\Pipdo.exe').Path
  }
  $desktop = [Environment]::GetFolderPath('DesktopDirectory')
  $shell = New-Object -ComObject WScript.Shell
  foreach ($dir in @($root, $desktop)) {
    $path = Join-Path $dir 'Pipdo.lnk'
    $link = $shell.CreateShortcut($path)
    if ((Test-Path -LiteralPath $path) -and ($link.TargetPath -ne $exe) -and ($link.Description -ne 'Open Pipdo on this PC')) {
      throw "There is already a different shortcut at $path."
    }
    $link.TargetPath = $exe
    $link.WorkingDirectory = $root
    $link.IconLocation = "$exe,0"
    $link.Description = 'Open Pipdo on this PC'
    if ($dir -eq $desktop) { $link.Hotkey = 'CTRL+ALT+P' }
    $link.Save()
    Write-Output $path
  }
} finally {
  Pop-Location
}
