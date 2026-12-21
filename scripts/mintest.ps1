Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public class W32 {
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
}
"@
$ds = Get-Process NOtANide
$kids = { Get-Process NOtANide | Select-Object -Expand Id | ForEach-Object {
    Get-Process -Id $_ } }.Invoke
function WvMem {
  $wv = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" |
        Where-Object { $_.CommandLine -like '*NOtANide*' }
  $tot = 0; foreach ($w in $wv) {
    $p = Get-Process -Id $w.ProcessId -ErrorAction SilentlyContinue
    if ($p) { $tot += $p.WorkingSet64 } }
  [math]::Round($tot/1MB)
}
'before-minimize webview=' + (WvMem) + 'MB'
[W32]::ShowWindow($ds.MainWindowHandle, 6) | Out-Null   # SW_MINIMIZE
Start-Sleep -Seconds 4
'after-minimize  webview=' + (WvMem) + 'MB'
[W32]::ShowWindow($ds.MainWindowHandle, 9) | Out-Null   # SW_RESTORE
Start-Sleep -Seconds 3
'after-restore   webview=' + (WvMem) + 'MB'
