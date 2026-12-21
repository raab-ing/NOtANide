# wsize.ps1 — resize the NOtANide main window (responsive audit)
param([int]$W = 540, [int]$H = 800, [int]$X = 200, [int]$Y = 60)
Add-Type @"
using System;using System.Runtime.InteropServices;
public class W32 {
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr i, int x, int y, int w, int ht, uint f);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int c);
}
"@
$p = Get-Process NOtANide -ErrorAction SilentlyContinue
if (-not $p) { Write-Output "no NOtANide process"; exit 1 }
$h = $p.MainWindowHandle
[W32]::ShowWindow($h, 9) | Out-Null   # SW_RESTORE
[W32]::SetWindowPos($h, [IntPtr]::Zero, $X, $Y, $W, $H, 0) | Out-Null
Write-Output "resized to $W x $H"
