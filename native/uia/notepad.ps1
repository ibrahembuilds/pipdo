<#
  Copy My Job · Windows helper (UI Automation, built into Windows; no SDK needed).

  -Action show      Open the file in Notepad and wait until its window/tab appears.
  -Action readback  Read the text Notepad is showing for this file, through UI Automation.
  -Action close     Close only this file's Notepad tab (or its window when it is the only tab).

  Prints one JSON object. Never types keys or clicks by coordinates.
#>
param(
  [Parameter(Mandatory = $true)][ValidateSet('show', 'readback', 'close')][string]$Action,
  [Parameter(Mandatory = $true)][string]$Path,
  [int]$TimeoutSec = 15
)
$ErrorActionPreference = 'Stop'
# Windows PowerShell 5.1 writes stdout in the console code page; force UTF-8 so text like "·" or "RM" survives.
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
$A = [System.Windows.Automation.AutomationElement]
$T = [System.Windows.Automation.TreeScope]
$CT = [System.Windows.Automation.ControlType]

function Out-Result($obj) { $obj | ConvertTo-Json -Compress -Depth 4; exit 0 }

$name = [System.IO.Path]::GetFileName($Path)

if (Get-Process -Name LogonUI -ErrorAction SilentlyContinue) {
  Out-Result @{ ok = $false; locked = $true; reason = 'Windows is locked; the desktop is not available.' }
}

function Find-NotepadWindow {
  $cond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, $CT::Window)
  foreach ($w in $A::RootElement.FindAll($T::Children, $cond)) {
    $title = $w.Current.Name
    if ($w.Current.ClassName -eq 'Notepad' -and $title -like "*$name*") { return $w }
  }
  return $null
}

function Find-Document($win) {
  foreach ($type in @($CT::Document, $CT::Edit)) {
    $cond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, $type)
    $el = $win.FindFirst($T::Descendants, $cond)
    if ($el) { return $el }
  }
  return $null
}

function Read-Text($el) {
  $tp = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern, [ref]$tp)) {
    return @{ text = $tp.DocumentRange.GetText(-1); pattern = 'TextPattern' }
  }
  $vp = $null
  if ($el.TryGetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern, [ref]$vp)) {
    return @{ text = $vp.Current.Value; pattern = 'ValuePattern' }
  }
  return $null
}

function Wait-Window {
  $deadline = (Get-Date).AddSeconds($TimeoutSec)
  while ((Get-Date) -lt $deadline) {
    $w = Find-NotepadWindow
    if ($w) { return $w }
    Start-Sleep -Milliseconds 250
  }
  return $null
}

switch ($Action) {
  'show' {
    if (-not (Test-Path -LiteralPath $Path)) { Out-Result @{ ok = $false; reason = "File not found: $Path" } }
    Start-Process -FilePath 'notepad.exe' -ArgumentList ('"' + $Path + '"') | Out-Null
    $w = Wait-Window
    if (-not $w) { Out-Result @{ ok = $false; reason = "No Notepad window showing $name after $TimeoutSec s." } }
    Out-Result @{ ok = $true; window = $w.Current.Name; pid = $w.Current.ProcessId }
  }
  'readback' {
    $w = Wait-Window
    if (-not $w) { Out-Result @{ ok = $false; reason = "No Notepad window showing $name." } }
    # The document can take a moment to fill after the window appears.
    $deadline = (Get-Date).AddSeconds($TimeoutSec)
    do {
      $doc = Find-Document $w
      $r = if ($doc) { Read-Text $doc } else { $null }
      if ($r -and $r.text.Length -gt 0) { break }
      Start-Sleep -Milliseconds 250
    } while ((Get-Date) -lt $deadline)
    if (-not $doc) { Out-Result @{ ok = $false; reason = 'Found the Notepad window but no document control.' } }
    if (-not $r) { Out-Result @{ ok = $false; reason = 'The document control supports neither TextPattern nor ValuePattern.' } }
    Out-Result @{ ok = $true; window = $w.Current.Name; pattern = $r.pattern; text = $r.text }
  }
  'close' {
    $w = Find-NotepadWindow
    if (-not $w) { Out-Result @{ ok = $true; closed = 'nothing to close' } }
    $tabCond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, $CT::TabItem)
    $tabs = $w.FindAll($T::Descendants, $tabCond)
    if ($tabs.Count -gt 1) {
      foreach ($tab in $tabs) {
        if ($tab.Current.Name -like "*$name*") {
          $btnCond = New-Object System.Windows.Automation.PropertyCondition($A::ControlTypeProperty, $CT::Button)
          foreach ($b in $tab.FindAll($T::Descendants, $btnCond)) {
            $ip = $null
            if ($b.Current.Name -match 'Close' -and $b.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$ip)) {
              $ip.Invoke(); Out-Result @{ ok = $true; closed = 'tab' }
            }
          }
          Out-Result @{ ok = $false; reason = 'Found the tab but not its close button.' }
        }
      }
      Out-Result @{ ok = $false; reason = 'Notepad has several tabs and none matches this file.' }
    }
    $wp = $null
    if ($w.TryGetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern, [ref]$wp)) { $wp.Close(); Out-Result @{ ok = $true; closed = 'window' } }
    Out-Result @{ ok = $false; reason = 'Window cannot be closed through UI Automation.' }
  }
}
