param(
  [string]$DriveName
)

$ErrorActionPreference = 'Stop'

$drives = @(Get-PSDrive -PSProvider FileSystem)
if ($PSBoundParameters.ContainsKey('DriveName') -and $DriveName) {
  $drives = @($drives | Where-Object { $_.Name -eq $DriveName })
}

foreach ($d in $drives) {
  $used = $null
  $free = $null
  if ($null -ne $d.Used) { $used = [Math]::Round($d.Used / 1GB, 2) }
  if ($null -ne $d.Free) { $free = [Math]::Round($d.Free / 1GB, 2) }
  $total = $null
  $percent = $null
  if ($null -ne $used -and $null -ne $free) {
    $total = [Math]::Round($used + $free, 2)
    if ($total -gt 0) { $percent = [Math]::Round($used / $total * 100, 1) }
  }
  [pscustomobject][ordered]@{
    Name        = $d.Name
    Root        = $d.Root
    UsedGB      = $used
    FreeGB      = $free
    TotalGB     = $total
    UsedPercent = $percent
  }
}
