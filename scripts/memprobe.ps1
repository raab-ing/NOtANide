$ErrorActionPreference='SilentlyContinue'
$db = Join-Path $env:APPDATA 'Devin\cli\sessions.db'
foreach($f in @($db,"$db-wal","$db-shm")){ if(Test-Path $f){ '{0,-22} {1,8:N1} MB' -f (Split-Path $f -Leaf),((Get-Item $f).Length/1MB) } }
$ds = Get-Process NOtANide | Select-Object -First 1
# child processes of NOtANide
$kids = Get-CimInstance Win32_Process | Where-Object { $_.ParentProcessId -eq $ds.Id }
'--- direct children of NOtANide ---'
foreach($k in $kids){ $pr=Get-Process -Id $k.ProcessId; '{0,-24} pid={1,-7} ws={2,6:N0} MB' -f $k.Name,$k.ProcessId,($pr.WorkingSet64/1MB) }
# webview tree details incl private
$wv = Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" | Where-Object { $_.CommandLine -match 'NOtANide' }
'--- webview2 (NOtANide) ---'
$tot=0
foreach($p in $wv){ $proc=Get-Process -Id $p.ProcessId; if($proc){ $typ = if($p.CommandLine -match '--type=([a-z-]+)'){$Matches[1]}else{'browser'}; '{0,-16} ws={1,5:N0} priv={2,5:N0} MB' -f $typ,($proc.WorkingSet64/1MB),($proc.PrivateMemorySize64/1MB); $tot+=$proc.WorkingSet64 } }
'webview ws total: {0:N0} MB' -f ($tot/1MB)
