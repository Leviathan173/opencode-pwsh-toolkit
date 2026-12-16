param(
  [Parameter(Mandatory = $true)]
  [string]$Name,
  [string]$Type = 'A'
)

$ErrorActionPreference = 'Stop'

foreach ($r in @(Resolve-DnsName -Name $Name -Type $Type -ErrorAction Stop)) {
  $strings = $null
  if ($r.PSObject.Properties['Strings'] -and $null -ne $r.Strings) {
    $strings = @($r.Strings) -join ''
  }
  [pscustomobject][ordered]@{
    Name      = $r.Name
    Type      = [string]$r.Type
    TTL       = $r.TTL
    IPAddress = if ($r.PSObject.Properties['IPAddress']) { $r.IPAddress } else { $null }
    NameHost  = if ($r.PSObject.Properties['NameHost']) { $r.NameHost } else { $null }
    Strings   = $strings
  }
}
