param(
  [switch]$Clean
)

$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$root = Split-Path $here -Parent
$target = Join-Path $root '.opencode'
$marker = Join-Path $target '.pwsh-playground'

if (Test-Path -LiteralPath $marker) {
  Remove-Item -LiteralPath $target -Recurse -Force
  Write-Host '已移除临时的 .opencode/ 配置。'
} else {
  Write-Host '未发现 playground 标记（.opencode/.pwsh-playground），不删除 .opencode/。'
}

if ($Clean) {
  foreach ($name in @('out', 'audit.jsonl')) {
    $path = Join-Path $here $name
    if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
  }
  Write-Host '已清理 playground/out 与 audit.jsonl。'
}
