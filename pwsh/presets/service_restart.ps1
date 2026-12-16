param(
  [Parameter(Mandatory = $true)]
  [string]$Name,
  [switch]$Force
)

$ErrorActionPreference = 'Stop'

$params = @{ Name = $Name }
if ($Force) { $params['Force'] = $true }

Restart-Service @params
$svc = Get-Service -Name $Name -ErrorAction Stop

[pscustomobject][ordered]@{
  Name        = $svc.Name
  DisplayName = $svc.DisplayName
  Status      = [string]$svc.Status
  Restarted   = $true
}
