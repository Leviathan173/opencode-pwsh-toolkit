param(
  [Parameter(Mandatory = $true)]
  [string]$ResultPath
)

$ErrorActionPreference = 'Continue'
$ProgressPreference = 'SilentlyContinue'
$utf8 = [System.Text.UTF8Encoding]::new($false)

try { [Console]::OutputEncoding = $utf8 } catch { }
$OutputEncoding = $utf8
try { $PSStyle.OutputRendering = 'PlainText' } catch { }
$env:PYTHONIOENCODING = 'utf-8'
$env:PYTHONUTF8 = '1'

$script:AnsiPattern = [regex]::new("`e\[[0-9;?]*[ -/]*[@-~]|`e\][^`a]*(`a|`e\\)|\u009b[0-9;?]*[ -/]*[@-~]")
function Remove-Ansi {
  param($Value)
  $text = [string]$Value
  if ($text.IndexOf([char]27) -lt 0 -and $text.IndexOf([char]0x9b) -lt 0) { return $text }
  return $script:AnsiPattern.Replace($text, '')
}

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

function Get-PropertyValue {
  param($Item, [string]$PropertyPath)
  if ($null -eq $Item) { return $null }
  $current = $Item
  foreach ($part in $PropertyPath.Split('.')) {
    if ($null -eq $current) { return $null }
    $prop = $null
    try { $prop = $current.PSObject.Properties[$part] } catch { return $null }
    if ($null -eq $prop) { return $null }
    $current = $prop.Value
  }
  return $current
}

function Test-PipelineCondition {
  param($Actual, [string]$Operator, $Expected)
  switch ($Operator) {
    'eq' { return ($Actual -eq $Expected) }
    'ne' { return ($Actual -ne $Expected) }
    'gt' { return ($Actual -gt $Expected) }
    'ge' { return ($Actual -ge $Expected) }
    'lt' { return ($Actual -lt $Expected) }
    'le' { return ($Actual -le $Expected) }
    'like' { return ([string]$Actual -like [string]$Expected) }
    'notlike' { return ([string]$Actual -notlike [string]$Expected) }
    'match' { return ([string]$Actual -match [string]$Expected) }
    'notmatch' { return ([string]$Actual -notmatch [string]$Expected) }
    'contains' {
      if ($Actual -is [string]) {
        return ([string]$Actual).IndexOf([string]$Expected, [System.StringComparison]::OrdinalIgnoreCase) -ge 0
      }
      return (@($Actual) -contains $Expected)
    }
    'in' { return (@($Expected) -contains $Actual) }
    default { throw "不支持的过滤操作符: $Operator" }
  }
}

# 这些属性通常是大体积嵌套对象或与主属性重复，转成 JSON 会让 token 成倍增长
$script:NoisyPropertyPattern = '^(?:VersionInfo|Directory|Parent|ResolvedTarget|LinkTarget|ModeWithoutHardLink)$|Utc$'

function Test-NoisyProperty {
  param([string]$Name)
  return ($Name -match $script:NoisyPropertyPattern)
}

function ConvertTo-SimpleValue {
  param($Value, [int]$Depth = 0)
  if ($null -eq $Value) { return $null }
  if ($Value -is [string] -or $Value -is [char]) { return (Remove-Ansi $Value) }
  if ($Value -is [bool]) { return $Value }
  if ($Value -is [System.Enum]) { return [string]$Value }
  if ($Value -is [datetime]) { return $Value.ToString('yyyy-MM-dd HH:mm:ss') }
  if ($Value -is [datetimeoffset]) { return $Value.ToString('yyyy-MM-dd HH:mm:ss') }
  if ($Value -is [guid] -or $Value -is [uri] -or $Value -is [version]) { return [string]$Value }
  if ($Value -is [double] -or $Value -is [single]) {
    if ([double]::IsNaN([double]$Value) -or [double]::IsInfinity([double]$Value)) { return $null }
    return $Value
  }
  if ($Value.GetType().IsPrimitive -or $Value -is [decimal]) { return $Value }
  if ($Depth -ge 2) { return $null }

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
    if (Test-NoisyProperty $p.Name) { continue }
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

if ($payload.mode -eq 'pipeline') {
  $ErrorActionPreference = 'Stop'
  try {
    $cmd = [string]$payload.cmdlet
    if ($cmd -notmatch '^(?:[A-Za-z0-9_.]+\\)?[A-Za-z][A-Za-z0-9]*-[A-Za-z][A-Za-z0-9]*$') {
      throw "非法的 cmdlet 名称: $cmd"
    }

    $bound = @{}
    if ($null -ne $payload.params) {
      foreach ($p in $payload.params.PSObject.Properties) {
        if ($p.Name -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') {
          throw "参数名非法: $($p.Name)"
        }
        $bound[$p.Name] = $p.Value
      }
    }

    $items = @(& $cmd @bound)

    if ($null -ne $payload.where) {
      foreach ($stage in @($payload.where)) {
        if ($null -eq $stage) { continue }
        $prop = [string]$stage.property
        $op = [string]$stage.operator
        $expected = $stage.value
        $items = @($items | Where-Object {
            $actual = Get-PropertyValue -Item $_ -PropertyPath $prop
            Test-PipelineCondition -Actual $actual -Operator $op -Expected $expected
          })
      }
    }

    if ($null -ne $payload.sort -and @($payload.sort).Count -gt 0) {
      $specs = @()
      foreach ($s in @($payload.sort)) {
        $specs += @{ Expression = [string]$s.property; Descending = [bool]$s.descending }
      }
      $items = @($items | Sort-Object -Property $specs)
    }

    $hasSelect = ($null -ne $payload.select -and @($payload.select).Count -gt 0)
    $defaultProps = @()
    if ($hasSelect) {
      $props = [string[]]@($payload.select)
      $items = @($items | Select-Object -Property $props)
    } else {
      # 未指定 select 时按 PowerShell 默认显示字段精简，避免把 VersionInfo、Directory 等整棵对象树返回给模型
      $first = $null
      foreach ($candidate in $items) {
        if ($null -ne $candidate) { $first = $candidate; break }
      }
      if ($null -ne $first) {
        try {
          $std = $first.PSStandardMembers.DefaultDisplayPropertySet
          if ($null -ne $std -and $null -ne $std.ReferencedPropertyNames) {
            $defaultProps = [string[]]@($std.ReferencedPropertyNames)
          }
        } catch {
          $defaultProps = @()
        }
      }
      if ($defaultProps.Count -gt 0) {
        $items = @($items | Select-Object -Property $defaultProps)
      }
    }

    if ($null -ne $payload.limit) {
      $items = @($items | Select-Object -First ([int]$payload.limit))
    }

    $simple = New-Object System.Collections.ArrayList
    foreach ($item in $items) {
      [void]$simple.Add((ConvertTo-SimpleValue -Value $item -Depth 0))
    }

    $result = [ordered]@{ ok = $true; data = @($simple.ToArray()) }
    if (-not $hasSelect -and $defaultProps.Count -gt 0) { $result['defaultSelect'] = @($defaultProps) }
    Write-Result $result
    exit 0
  } catch {
    $err = New-ErrorInfo $_
    try { Write-Result ([ordered]@{ ok = $false; error = $err }) } catch { }
    [Console]::Error.WriteLine($err.message)
    exit 1
  }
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
    } elseif ($payload.invoke.kind -eq 'executable') {
      $program = [string]$payload.invoke.program
      if ([string]::IsNullOrWhiteSpace($program)) { throw '未指定可执行程序' }
      $arguments = @()
      if ($null -ne $payload.invoke.args) {
        foreach ($a in $payload.invoke.args) { $arguments += [string]$a }
      }
      $resolved = Get-Command -Name $program -ErrorAction SilentlyContinue |
        Where-Object { $_.CommandType -in @('Application', 'ExternalScript') } |
        Select-Object -First 1
      if ($null -eq $resolved) { throw "找不到可执行程序: $program" }

      if ($null -ne $payload.invoke.env) {
        foreach ($e in $payload.invoke.env.PSObject.Properties) {
          if ($e.Name -notmatch '^[A-Za-z_][A-Za-z0-9_]*$') { throw "环境变量名非法: $($e.Name)" }
          [Environment]::SetEnvironmentVariable($e.Name, [string]$e.Value, 'Process')
        }
      }

      if ($PSVersionTable.PSVersion.Major -ge 7) {
        try { $PSNativeCommandArgumentPassing = 'Standard' } catch { }
      }
      $ErrorActionPreference = 'Continue'
      $LASTEXITCODE = $null
      & $resolved.Source @arguments
      $nativeOk = $?
      $code = 0
      if ($null -ne $LASTEXITCODE) { $code = [int]$LASTEXITCODE }
      elseif (-not $nativeOk) { $code = 1 }
      try { Write-Result ([ordered]@{ ok = ($code -eq 0); exitCode = $code }) } catch { }
      exit $code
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
