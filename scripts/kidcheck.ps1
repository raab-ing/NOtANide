$ds = Get-Process NOtANide -ErrorAction SilentlyContinue
if (-not $ds) { 'NOtANide not running'; exit }
$kids = Get-CimInstance Win32_Process -Filter "Name='devin.exe'" |
        Where-Object { $_.ParentProcessId -eq $ds.Id }
'NOtANide pid=' + $ds.Id + ' ws=' + [math]::Round($ds.WorkingSet64/1MB) + 'MB'
'devin.exe children: ' + ($kids | Measure-Object).Count
foreach ($k in $kids) {
  $p = Get-Process -Id $k.ProcessId -ErrorAction SilentlyContinue
  if ($p) { '  pid ' + $k.ProcessId + ' ws ' + [math]::Round($p.WorkingSet64/1MB) + 'MB' }
}
$wv = Get-Process msedgewebview2 -ErrorAction SilentlyContinue |
      Where-Object { $_.Path -like '*NOtANide*' -or $_.CommandLine -like '*NOtANide*' }
