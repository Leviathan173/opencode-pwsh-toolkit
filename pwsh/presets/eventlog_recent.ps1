param(
  [string]$LogName = 'System',
  [int]$MaxEvents = 10,
  [int]$Level,
  [string]$ProviderName
)

$ErrorActionPreference = 'Stop'

$limit = [Math]::Max(1, [Math]::Min($MaxEvents, 50))
$params = @{ LogName = $LogName; MaxEvents = $limit }
if ($PSBoundParameters.ContainsKey('Level')) { $params['Level'] = $Level }
if ($PSBoundParameters.ContainsKey('ProviderName')) { $params['ProviderName'] = $ProviderName }

foreach ($evt in @(Get-WinEvent @params)) {
  $msg = if ($null -ne $evt.Message) { [string]$evt.Message } else { '' }
  if ($msg.Length -gt 400) { $msg = $msg.Substring(0, 400) + '...' }
  [pscustomobject][ordered]@{
    TimeCreated = $evt.TimeCreated.ToString('yyyy-MM-dd HH:mm:ss')
    Id          = $evt.Id
    Level       = $evt.LevelDisplayName
    Provider    = $evt.ProviderName
    Message     = $msg
  }
}
