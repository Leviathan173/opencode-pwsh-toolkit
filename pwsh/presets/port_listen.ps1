param(
  [int]$LocalPort,
  [string]$LocalAddress,
  [int]$Max = 100
)

$ErrorActionPreference = 'Stop'

$params = @{ State = 'Listen' }
if ($PSBoundParameters.ContainsKey('LocalPort')) { $params['LocalPort'] = $LocalPort }
if ($PSBoundParameters.ContainsKey('LocalAddress')) { $params['LocalAddress'] = $LocalAddress }

$limit = [Math]::Max(1, [Math]::Min($Max, 500))
$rows = @(Get-NetTCPConnection @params | Select-Object -First $limit)

$names = @{}
$pids = @($rows | Select-Object -ExpandProperty OwningProcess -Unique)
if ($pids.Count -gt 0) {
  foreach ($p in @(Get-Process -Id $pids -ErrorAction SilentlyContinue)) {
    $names[[int]$p.Id] = $p.ProcessName
  }
}

foreach ($row in $rows) {
  $owner = [int]$row.OwningProcess
  [pscustomobject][ordered]@{
    LocalAddress = $row.LocalAddress
    LocalPort    = $row.LocalPort
    State        = [string]$row.State
    OwningProcess = $owner
    ProcessName  = if ($names.ContainsKey($owner)) { $names[$owner] } else { $null }
  }
}
