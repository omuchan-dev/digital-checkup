# eol.ps1 - endoflife.date for all products -> { product: [ {cycle, eol}, ... ] }
# eol is false (no end date), "YYYY-MM-DD", or true (already ended without a date).
param([string]$Dest)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '_common.ps1')

$js = New-DcSerializer
$out = New-Object 'System.Collections.Generic.Dictionary[string,object]'

function Convert-DcEolRows {
    param($Releases)
    $rows = New-Object System.Collections.ArrayList
    foreach ($r in @($Releases)) {
        $eolFrom = $r['eolFrom']
        $isEol = [bool]$r['isEol']
        if (-not $isEol -and -not $eolFrom) { $e = $false }
        elseif ($eolFrom) { $e = [string]$eolFrom }
        else { $e = $true }
        $row = New-Object 'System.Collections.Generic.Dictionary[string,object]'
        $row['cycle'] = [string]$r['name']
        $row['eol'] = $e
        [void]$rows.Add($row)
    }
    return ,$rows
}

try {
    $data = $js.DeserializeObject((Get-DcText 'https://endoflife.date/api/v1/products/full' 90))
    foreach ($p in @($data['result'])) {
        $rows = Convert-DcEolRows $p['releases']
        $out[[string]$p['name']] = $rows
        foreach ($a in @($p['aliases'])) {
            if ($a -and -not $out.ContainsKey([string]$a)) { $out[[string]$a] = $rows }
        }
    }
} catch { $out.Clear() }

if ($out.Count -eq 0) {
    # fallback: all.json then one request per product (same traffic for every user)
    $names = $js.DeserializeObject((Get-DcText 'https://endoflife.date/api/all.json' 30))
    foreach ($n in @($names)) {
        try {
            $arr = $js.DeserializeObject((Get-DcText ('https://endoflife.date/api/' + $n + '.json') 20))
            $rows = New-Object System.Collections.ArrayList
            foreach ($r in @($arr)) {
                $row = New-Object 'System.Collections.Generic.Dictionary[string,object]'
                $row['cycle'] = [string]$r['cycle']
                $row['eol'] = $r['eol']
                [void]$rows.Add($row)
            }
            $out[[string]$n] = $rows
        } catch { }
    }
}
if ($out.Count -lt 10) { throw 'eol: no data' }
Write-DcAtomic $Dest (ConvertTo-Json -InputObject $out -Depth 10 -Compress)
