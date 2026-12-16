param(
  [string]$Name,
  [int]$Id,
  [int]$Max = 50
)

$ErrorActionPreference = 'Stop'

$params = @{}
if ($PSBoundParameters.ContainsKey('Name')) { $params['Name'] = $Name }
if ($PSBoundParameters.ContainsKey('Id')) { $params['Id'] = $Id }
if ($params.ContainsKey('Name') -and $params.ContainsKey('Id')) {
  throw 'Name 与 Id 不能同时指定'
}

$limit = [Math]::Max(1, [Math]::Min($Max, 500))
$procs = @(Get-Process @params)
$procs = @($procs | Sort-Object -Property @{ Expression = 'CPU'; Descending = $true } | Select-Object -First $limit)

foreach ($p in $procs) {
  $start = $null
  try { if ($p.StartTime) { $start = $p.StartTime.ToString('yyyy-MM-dd HH:mm:ss') } } catch { }
  $cpu = $null
  try { if ($null -ne $p.CPU) { $cpu = [Math]::Round($p.CPU, 2) } } catch { }
  [pscustomobject][ordered]@{
    Id           = $p.Id
    ProcessName  = $p.ProcessName
    CPU          = $cpu
    WorkingSetMB = [Math]::Round($p.WorkingSet64 / 1MB, 1)
    StartTime    = $start
  }
}
