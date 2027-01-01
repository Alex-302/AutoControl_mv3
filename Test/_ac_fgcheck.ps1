# _ac_fgcheck.ps1 - prints the foreground window (hwnd, title, class, pid and its process) so a probe run can PROVE focus was where it should be.
#
# WHY: one-off check left from the input/trigger sessions: gestures that "did nothing" often had simply
# lost focus, so GetForegroundWindow + GetWindowText/GetClassName/GetWindowThreadProcessId are printed
# verbatim before or after any injection to attribute a result to the right window. Neighbouring tools
# inject (Test/_ac_mouse.ps1, Test/_ac_keypress.ps1); this one only reads.
#
# Usage:
#   powershell -File Test\_ac_fgcheck.ps1   (no arguments)
# Exit: prints "fg hwnd=... title=... class=... pid=..." and, when resolvable, a "proc:" line; no verdict codes.
Add-Type @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public class FW3 {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern int GetClassName(IntPtr h, StringBuilder sb, int max);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
"@
$fg = [FW3]::GetForegroundWindow()
$t = New-Object System.Text.StringBuilder 256
$c = New-Object System.Text.StringBuilder 256
[FW3]::GetWindowText($fg, $t, 256) | Out-Null
[FW3]::GetClassName($fg, $c, 256) | Out-Null
$pid2 = 0
[FW3]::GetWindowThreadProcessId($fg, [ref]$pid2) | Out-Null
Write-Output "fg hwnd=$fg title='$($t.ToString())' class='$($c.ToString())' pid=$pid2"
$p = Get-Process -Id $pid2 -ErrorAction SilentlyContinue
if ($p) { Write-Output "proc: $($p.ProcessName) path=$($p.Path)" }
