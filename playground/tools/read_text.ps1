param(
  [Parameter(Mandatory = $true)]
  [string]$Path
)

$ErrorActionPreference = 'Stop'

$item = Get-Item -LiteralPath $Path -ErrorAction Stop
if ($item.PSIsContainer) {
  throw "Path 是目录，不是文件: $Path"
}

$content = Get-Content -LiteralPath $Path -Raw -Encoding UTF8

[pscustomobject][ordered]@{
  Name    = $item.Name
  Length  = $item.Length
  Content = $content
}
