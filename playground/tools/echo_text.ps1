param(
  [Parameter(Mandatory = $true)]
  [string]$Text,
  [switch]$Upper
)

if ($Upper) { $Text = $Text.ToUpperInvariant() }

[pscustomobject][ordered]@{
  Text   = $Text
  Length = $Text.Length
  Upper  = [bool]$Upper
}
