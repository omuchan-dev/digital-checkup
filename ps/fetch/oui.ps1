# oui.ps1 - IEEE OUI (MA-L, 6 hex digits) -> { "286FB9": "Organization name", ... }
# The MAC addresses of the user's devices are looked up INSIDE PowerShell with this table; they never leave it.
param([string]$Dest)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '_common.ps1')
Add-Type -AssemblyName Microsoft.VisualBasic

$csv = $Dest + '.csv.part'
Save-DcDownload 'https://standards-oui.ieee.org/oui/oui.csv' $csv 90
$map = New-Object 'System.Collections.Generic.Dictionary[string,object]'
$p = New-Object Microsoft.VisualBasic.FileIO.TextFieldParser($csv, (New-Object System.Text.UTF8Encoding($false)))
try {
    $p.TextFieldType = [Microsoft.VisualBasic.FileIO.FieldType]::Delimited
    $p.SetDelimiters(',')
    $p.HasFieldsEnclosedInQuotes = $true
    while (-not $p.EndOfData) {
        try { $f = $p.ReadFields() } catch { continue }
        if ($f.Length -ge 3 -and $f[1] -match '^[0-9A-Fa-f]{6}$') { $map[$f[1].ToUpperInvariant()] = $f[2].Trim() }
    }
} finally { $p.Close(); Remove-Item -LiteralPath $csv -Force -ErrorAction SilentlyContinue }
if ($map.Count -lt 1000) { throw 'oui: too few rows' }
$js = New-DcSerializer
Write-DcAtomic $Dest ($js.Serialize($map))
