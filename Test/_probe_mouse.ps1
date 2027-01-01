# Temporary probe (2026-09-20): minimal mouse injector for a NON-Chrome window
# (the shared _ac_mouse.ps1 / zone_fg_wheel.ps1 hardcode Chrome SxS and use the
# ALT-hold foreground trick, which OPENS THE OPERA MENU and therefore changes
# the zone answer under the cursor). This one never touches the keyboard.
# Usage:
#   powershell -NoProfile -File Test/_probe_mouse.ps1 -Action move  -X 370 -Y 560
#   powershell -NoProfile -File Test/_probe_mouse.ps1 -Action lmb   -X 800 -Y 900
#   powershell -NoProfile -File Test/_probe_mouse.ps1 -Action wheel -X 370 -Y 560 -Ticks 1 -Delta -120
#   powershell -NoProfile -File Test/_probe_mouse.ps1 -Action pos
#   powershell -NoProfile -File Test/_probe_mouse.ps1 -Action movepos -X 370 -Y 560
# -Action pos (2026-12-31) only reads the cursor back: it prints "cursor <x>,<y>" in
# PHYSICAL pixels. A scripted-cursor test needs it — "the OS cursor is where we asked"
# is a measurement, not an assumption.
# -Action movepos (2026-12-31) sets AND reads in one process and prints
# "asked X,Y cursor x,y": the set/read pair must be atomic, otherwise a human hand
# moving the real mouse between two separate calls is mistaken for aiming error
# (measured 2026-12-31: requested [-1476,-1668] read back at 1528,1666).
param(
  [string]$Action = "move",
  [int]$X = 0, [int]$Y = 0,
  [int]$Ticks = 1,
  [int]$Delta = -120,
  [int]$HoldMs = 90
)
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class Pm {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint dx, uint dy, uint data, UIntPtr extra);
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int x, y; }
}
"@
# DPI-AWARE (2026-09-20): WITHOUT this, SetCursorPos takes LOGICAL coordinates
# and the OS scales them - the cursor landed at 1.5x the requested point on
# this 150% display, so every probe silently measured a different spot (the
# "fresh helper answers zone 3" red herring).
try { [void][Pm]::SetProcessDPIAware() } catch {}
if ($Action -ne 'pos' -and $Action -ne 'movepos') {
  [Pm]::SetCursorPos($X, $Y) | Out-Null
  Start-Sleep -Milliseconds 250
}
# "movepos" (2026-12-31): SetCursorPos and GetCursorPos IN THE SAME PROCESS, with no sleep between
# them. A scripted-cursor test needs the pair to be atomic: reading the position back from a SECOND
# powershell process leaves a ~300 ms window in which a human hand moving the real mouse changes the
# answer, and the driver then "corrects" toward where the hand left it (this is what made a whole run
# of aim attempts unattributable on 2026-12-31).
$asked = "asked $X,$Y"
switch ($Action) {
  "move"  { "moved to $X,$Y" }
  "movepos" {
    [Pm]::SetCursorPos($X, $Y) | Out-Null
    $p = New-Object Pm+POINT; [void][Pm]::GetCursorPos([ref]$p)
    "$asked cursor $($p.x),$($p.y)"
  }
  "pos"   { $p = New-Object Pm+POINT; [void][Pm]::GetCursorPos([ref]$p); "cursor $($p.x),$($p.y)" }
  "lmb"   { [Pm]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds $HoldMs
            [Pm]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero); "lmb at $X,$Y" }
  "rmb"   { [Pm]::mouse_event(0x0008, 0, 0, 0, [UIntPtr]::Zero); Start-Sleep -Milliseconds $HoldMs
            [Pm]::mouse_event(0x0010, 0, 0, 0, [UIntPtr]::Zero); "rmb at $X,$Y" }
  "wheel" {
    $d = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$Delta), 0)
    for ($i = 0; $i -lt $Ticks; $i++) {
      [Pm]::mouse_event(0x0800, 0, 0, $d, [UIntPtr]::Zero)
      Start-Sleep -Milliseconds 120
    }
    "wheel $Ticks x $Delta at $X,$Y"
  }
  default { "unknown action $Action" }
}
