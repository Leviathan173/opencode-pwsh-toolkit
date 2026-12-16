param(
  [string]$Name = '*',
  [string]$Status
)

$ErrorActionPreference = 'Stop'

$services = @(Get-Service -Name $Name)
if ($PSBoundParameters.ContainsKey('Status') -and $Status) {
  $services = @($services | Where-Object { [string]$_.Status -eq $Status })
}

foreach ($svc in $services) {
  [pscustomobject][ordered]@{
    Name                = $svc.Name
    DisplayName         = $svc.DisplayName
    Status              = [string]$svc.Status
    CanStop             = $svc.CanStop
    CanPauseAndContinue = $svc.CanPauseAndContinue
  }
}
