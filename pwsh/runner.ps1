param(
  [Parameter(Mandatory = $true)]
  [string]$ResultPath
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$utf8 = [System.Text.UTF8Encoding]::new($false)

try { [Console]::OutputEncoding = $utf8 } catch { }
$OutputEncoding = $utf8
$env:PYTHONIOENCODING = 'utf-8'
$env:PYTHONUTF8 = '1'

function Write-Result {
  param([Parameter(Mandatory = $true)]$Value)
  $json = $Value | ConvertTo-Json -Depth 12 -Compress
  [System.IO.File]::WriteAllText($ResultPath, $json, $utf8)
}

function New-ErrorInfo {
  param([Parameter(Mandatory = $true)]$ErrorRecord)
  $info = [ordered]@{
    message = $ErrorRecord.Exception.Message
    type    = $ErrorRecord.Exception.GetType().FullName
  }
  if ($ErrorRecord.FullyQualifiedErrorId) { $info.errorId = $ErrorRecord.FullyQualifiedErrorId }
  if ($ErrorRecord.InvocationInfo -and $ErrorRecord.InvocationInfo.PositionMessage) {
    $info.position = $ErrorRecord.InvocationInfo.PositionMessage
  }
  return $info
}

function Convert-ParamValue {
  param($Value, $Spec)
  if ($null -ne $Spec -and $Spec.type -eq 'string[]') {
    return , ([string[]]@($Value))
  }
  return $Value
}

function ConvertTo-SimpleValue {
  param($Value, [int]$Depth = 0)
  if ($null -eq $Value) { return $null }
  if ($Value -is [string] -or $Value -is [char]) { return [string]$Value }
  if ($Value -is [bool]) { return $Value }
  if ($Value -is [System.Enum]) { return [string]$Value }
  if ($Value -is [datetime]) { return $Value.ToString('o') }
  if ($Value -is [datetimeoffset]) { return $Value.ToString('o') }
  if ($Value -is [guid] -or $Value -is [uri] -or $Value -is [version]) { return [string]$Value }
  if ($Value -is [double] -or $Value -is [single]) {
    if ([double]::IsNaN([double]$Value) -or [double]::IsInfinity([double]$Value)) { return $null }
    return $Value
  }
  if ($Value.GetType().IsPrimitive -or $Value -is [decimal]) { return $Value }
  if ($Depth -ge 3) { return $null }

  if ($Value -is [System.Collections.IDictionary]) {
    $map = [ordered]@{}
    foreach ($key in $Value.Keys) {
      $item = $null
      try { $item = ConvertTo-SimpleValue -Value $Value[$key] -Depth ($Depth + 1) } catch { continue }
      $map[[string]$key] = $item
    }
    return $map
  }

  if ($Value -is [System.Collections.IEnumerable]) {
    $list = New-Object System.Collections.ArrayList
    foreach ($elem in $Value) {
      $item = $null
      try { $item = ConvertTo-SimpleValue -Value $elem -Depth ($Depth + 1) } catch { continue }
      [void]$list.Add($item)
    }
    return , ($list.ToArray())
  }

  $obj = [ordered]@{}
  foreach ($p in $Value.PSObject.Properties) {
    if ($p.Name -like 'PS*' -or $p.Name -like 'Cim*') { continue }
    $prop = $null
    try { $prop = $p.Value } catch { continue }
    if ($null -eq $prop) {
      $obj[$p.Name] = $null
      continue
    }
    if (-not ($prop -is [string] -or $prop -is [System.ValueType] -or $prop -is [System.Collections.IEnumerable] -or $Depth -lt 2)) {
      continue
    }
    $simple = $null
    try { $simple = ConvertTo-SimpleValue -Value $prop -Depth ($Depth + 1) } catch { continue }
    $obj[$p.Name] = $simple
  }
  return $obj
}

$stdin = [Console]::OpenStandardInput()
$reader = [System.IO.StreamReader]::new($stdin, $utf8, $true)
$raw = $reader.ReadToEnd()
$reader.Dispose()

try {
  $payload = $raw | ConvertFrom-Json
} catch {
  $err = New-ErrorInfo $_
  try { Write-Result ([ordered]@{ ok = $false; error = $err }) } catch { }
  [Console]::Error.WriteLine("无法解析输入 JSON: " + $err.message)
  exit 2
}

if ($payload.mode -eq 'command') {
  $ErrorActionPreference = 'Stop'
  try {
    $bound = @{}
    $fixed = $payload.fixedParams
    $allowed = $payload.allowedParams

    if ($null -ne $fixed) {
      foreach ($p in $fixed.PSObject.Properties) {
        $bound[$p.Name] = $p.Value
      }
    }
    if ($null -ne $payload.params) {
      foreach ($p in $payload.params.PSObject.Properties) {
        $name = $p.Name
        if ($null -eq $allowed -or $null -eq $allowed.PSObject.Properties[$name]) {
          throw "参数未在命令清单中声明: $name"
        }
        if ($null -ne $fixed -and $null -ne $fixed.PSObject.Properties[$name]) {
          throw "参数为固定值，不允许覆盖: $name"
        }
        $bound[$name] = Convert-ParamValue -Value $p.Value -Spec $allowed.PSObject.Properties[$name].Value
      }
    }

    $items = @()
    if ($payload.invoke.kind -eq 'cmdlet') {
      $cmd = [string]$payload.invoke.command
      if ($cmd -notmatch '^[A-Za-z][A-Za-z0-9]*-[A-Za-z][A-Za-z0-9]*$') {
        throw "非法的 cmdlet 名称: $cmd"
      }
      $items = @(& $cmd @bound)
    } elseif ($payload.invoke.kind -eq 'script') {
      $scriptPath = [string]$payload.invoke.path
      if (-not (Test-Path -LiteralPath $scriptPath -PathType Leaf)) {
        throw "预设脚本不存在: $scriptPath"
      }
      $items = @(& $scriptPath @bound)
    } else {
      throw "未知的调用类型: $($payload.invoke.kind)"
    }

    $simple = New-Object System.Collections.ArrayList
    foreach ($item in $items) {
      [void]$simple.Add((ConvertTo-SimpleValue -Value $item -Depth 0))
    }

    Write-Result ([ordered]@{ ok = $true; data = @($simple.ToArray()) })
    exit 0
  } catch {
    $err = New-ErrorInfo $_
    try { Write-Result ([ordered]@{ ok = $false; error = $err }) } catch { }
    [Console]::Error.WriteLine($err.message)
    exit 1
  }
}

if ($payload.mode -eq 'script') {
  $ErrorActionPreference = 'Continue'
  $userScript = [string]$payload.script
  $handler = "`n`nif (-not `$?) { if (`$null -ne `$LASTEXITCODE -and [int]`$LASTEXITCODE -ne 0) { exit [int]`$LASTEXITCODE }; exit 1 }`n"
  $LASTEXITCODE = $null
  try {
    $sb = [scriptblock]::Create($userScript + $handler)
    & $sb
  } catch {
    $err = New-ErrorInfo $_
    [Console]::Error.WriteLine($err.message)
    try { Write-Result ([ordered]@{ ok = $false; error = $err; exitCode = 1 }) } catch { }
    exit 1
  }

  try { Write-Result ([ordered]@{ ok = $true; exitCode = 0 }) } catch { }
  exit 0
}

$err = [ordered]@{ message = "未知的运行模式: $($payload.mode)" }
try { Write-Result ([ordered]@{ ok = $false; error = $err }) } catch { }
[Console]::Error.WriteLine($err.message)
exit 2
