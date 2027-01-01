# _ac_keypress.ps1 - injects a REAL Ctrl+Tab chord (keybd_event, not SendInput) into the Chrome SxS window - the tab-switch-menu gesture - or a single Esc.
#
# WHY: some menu/gesture tests need the chord without a hand: the tool brings the SxS window
# foreground and sends Ctrl down / Tab down / optional hold / Tab up / Ctrl up, with -Esc sending only
# Esc (menu close). The variant study (release order, extra Tab presses) lives in Test/_ac_keypress2.ps1;
# this file is the plain chord. NOTE: the declared -TabRepeat switch is never referenced by the script.
#
# Usage:
#   powershell -File Test\_ac_keypress.ps1 [-HoldMs N] [-Esc]   (HoldMs = how long Tab is held down; 0 = quick tap)
# Exit: prints "OK ctrl+tab held=..." or "OK esc"; exits 1 when no Chrome SxS window with a main handle exists.
param(
  [int]$HoldMs = 0,      # hold Ctrl+Tab for this long (0 = quick tap)
  [switch]$Esc,          # send only Esc (close menu)
  [switch]$TabRepeat     # press Tab once while Ctrl is already down (move select mark)
)
Add-Type -AssemblyName Microsoft.VisualBasic
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ACKey {
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
}
"@
$proc = Get-Process chrome | Where-Object { $_.Path -like '*Chrome SxS*' -and $_.MainWindowHandle -ne 0 } | Select-Object -First 1
if (-not $proc) { Write-Output "NO SXS WINDOW"; exit 1 }
[ACKey]::SetForegroundWindow($proc.MainWindowHandle) | Out-Null
Start-Sleep -Milliseconds 500
if ($Esc) {
  [ACKey]::keybd_event(0x1B, 0, 0, [UIntPtr]::Zero)   # Esc down
  Start-Sleep -Milliseconds 40
  [ACKey]::keybd_event(0x1B, 0, 2, [UIntPtr]::Zero)   # Esc up
  Write-Output "OK esc"
  exit 0
}
[ACKey]::keybd_event(0x11, 0, 0, [UIntPtr]::Zero)      # Ctrl down
Start-Sleep -Milliseconds 60
[ACKey]::keybd_event(0x09, 0, 0, [UIntPtr]::Zero)      # Tab down
if ($HoldMs -gt 0) { Start-Sleep -Milliseconds $HoldMs }
[ACKey]::keybd_event(0x09, 0, 2, [UIntPtr]::Zero)      # Tab up
Start-Sleep -Milliseconds 60
[ACKey]::keybd_event(0x11, 0, 2, [UIntPtr]::Zero)      # Ctrl up
Write-Output "OK ctrl+tab held=$HoldMs focus=$($proc.MainWindowTitle)"
