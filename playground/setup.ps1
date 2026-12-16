param(
  [switch]$NoClear,
  [switch]$Open
)

$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$root = Split-Path $here -Parent
$target = Join-Path $root '.opencode'

New-Item -ItemType Directory -Path $target -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $target 'plugins') -Force | Out-Null

Set-Content -LiteralPath (Join-Path $target '.pwsh-playground') -Value 'temporary playground config; safe to delete' -Encoding utf8
Copy-Item -LiteralPath (Join-Path $here 'project-config\opencode.json') -Destination (Join-Path $target 'opencode.json') -Force
Copy-Item -LiteralPath (Join-Path $here 'audit-plugin.ts') -Destination (Join-Path $target 'plugins\audit-log.ts') -Force

if (-not $Open) {
  New-Item -ItemType Directory -Path (Join-Path $target 'tools') -Force | Out-Null
  Copy-Item -LiteralPath (Join-Path $here 'project-config\pwsh-commands.json') -Destination (Join-Path $target 'pwsh-commands.json') -Force
  Copy-Item -Path (Join-Path $here 'tools\*.ps1') -Destination (Join-Path $target 'tools') -Force
}

if (-not $NoClear) {
  $out = Join-Path $here 'out'
  if (Test-Path -LiteralPath $out) { Remove-Item -LiteralPath $out -Recurse -Force }
  New-Item -ItemType Directory -Path $out -Force | Out-Null
  $audit = Join-Path $here 'audit.jsonl'
  if (Test-Path -LiteralPath $audit) { Remove-Item -LiteralPath $audit -Force }
}

if ($Open) {
  Write-Host 'Open 模式 Playground 配置已生成: .opencode/'
  Write-Host '  - opencode.json（仅放行 pwsh 的 run / pipeline / exec / echo_text / read_text；不加载测试命令清单）'
  Write-Host '  - plugins/audit-log.ts（记录工具调用到 playground/audit.jsonl）'
  Write-Host '等待 1-2 秒让 OpenCode 热加载，再派发子代理执行 playground/OPEN_TASK.md。'
} else {
  Write-Host 'Playground 配置已生成: .opencode/'
  Write-Host '  - opencode.json（仅放行 pwsh 的 run / pipeline / exec / echo_text / read_text）'
  Write-Host '  - pwsh-commands.json（echo_text、read_text 测试命令）'
  Write-Host '  - plugins/audit-log.ts（记录工具调用到 playground/audit.jsonl）'
  Write-Host '等待 1-2 秒让 OpenCode 热加载，再派发子代理执行 playground/TASK.md。'
}
Write-Host '用完后运行 playground/teardown.ps1 清理临时配置。'
