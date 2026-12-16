param(
  [Parameter(Mandatory = $true)]
  [int]$Id,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'

$proc = Get-Process -Id $Id -ErrorAction Stop
$name = $proc.ProcessName

$params = @{ Id = $Id }
if ($Force) { $params['Force'] = $true }
Stop-Process @params

[pscustomobject][ordered]@{
  Id          = $Id
  ProcessName = $name
  Stopped     = $true
  Force       = [bool]$Force
}
