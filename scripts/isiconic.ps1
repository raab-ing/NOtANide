Add-Type '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool IsIconic(System.IntPtr h);' -Name U -Namespace W
$p=Get-Process NOtANide | ? {$_.MainWindowHandle -ne 0} | Select -First 1
"iconic: $([W.U]::IsIconic($p.MainWindowHandle))"
