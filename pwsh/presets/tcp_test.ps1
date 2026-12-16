param(
  [Parameter(Mandatory = $true)]
  [string]$ComputerName,
  [Parameter(Mandatory = $true)]
  [int]$Port,
  [int]$TimeoutMs = 3000
)

$ErrorActionPreference = 'Stop'

$limit = [Math]::Max(100, [Math]::Min($TimeoutMs, 30000))
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$client = [System.Net.Sockets.TcpClient]::new()
try {
  $task = $client.ConnectAsync($ComputerName, $Port)
  $completed = $task.Wait($limit)
  $reachable = $completed -and $client.Connected
  [pscustomobject][ordered]@{
    ComputerName = $ComputerName
    Port         = $Port
    Reachable    = $reachable
    TimedOut     = (-not $completed)
    DurationMs   = [Math]::Round($sw.Elapsed.TotalMilliseconds)
  }
} catch {
  $message = $_.Exception.Message
  if ($_.Exception.InnerException) { $message = $_.Exception.InnerException.Message }
  [pscustomobject][ordered]@{
    ComputerName = $ComputerName
    Port         = $Port
    Reachable    = $false
    TimedOut     = $false
    Error        = $message
    DurationMs   = [Math]::Round($sw.Elapsed.TotalMilliseconds)
  }
} finally {
  $client.Dispose()
}
