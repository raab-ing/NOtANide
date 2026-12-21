Add-Type -TypeDefinition @"
using System; using System.Runtime.InteropServices;
public class W32z { [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n); }
"@
$ds = Get-Process NOtANide
[W32z]::ShowWindow($ds.MainWindowHandle, 6) | Out-Null
Start-Sleep -Seconds 4
'--- minimized, evaluating ---'
& node "F:\.dev\NOtANide\scripts\drive.mjs" --eval "1+1" 2>&1 | Select-Object -Last 3
[W32z]::ShowWindow($ds.MainWindowHandle, 9) | Out-Null
Start-Sleep -Seconds 2
'--- restored, evaluating ---'
& node "F:\.dev\NOtANide\scripts\drive.mjs" --eval "1+1" 2>&1 | Select-Object -Last 3
