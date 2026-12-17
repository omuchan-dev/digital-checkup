# browsers.ps1 - installed browser versions.
# facts.browsers = { items:[ {browser:'chrome'|'edge'|'firefox', installed:bool, version?:string} ] }
# "latest major", "behind" and status come from endoflife (/api/public/eol.json) and are judged by the page.
param($Ctx)
. (Join-Path $PSScriptRoot '..\lib\reg.ps1')

$chrome = Get-DcRegValue 'HKCU' 'Software\Google\Chrome\BLBeacon' 'version'
$edge = Get-DcRegValue 'HKCU' 'Software\Microsoft\Edge\BLBeacon' 'version'

# Firefox: first Uninstall entry named "Mozilla Firefox*" that has a version (HKLM64, HKLM32, HKCU)
$firefox = $null
foreach ($hv in @(@('HKLM', 64), @('HKLM', 32), @('HKCU', 0))) {
    $base = Open-DcRegBase $hv[0] $hv[1]
    try {
        $u = $base.OpenSubKey('SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall')
        if ($null -eq $u) { continue }
        try {
            foreach ($sn in $u.GetSubKeyNames()) {
                $sk = $u.OpenSubKey($sn)
                if ($null -eq $sk) { continue }
                try {
                    $dn = $sk.GetValue('DisplayName')
                    if ($dn -and ([string]$dn) -match '^Mozilla Firefox') {
                        $dv = [string]$sk.GetValue('DisplayVersion')
                        if ($dv) { $firefox = $dv; break }
                    }
                } finally { $sk.Close() }
            }
        } finally { $u.Close() }
    } finally { $base.Close() }
    if ($firefox) { break }
}

$items = New-Object System.Collections.ArrayList
foreach ($p in @(@('chrome', $chrome), @('edge', $edge), @('firefox', $firefox))) {
    if ($p[1]) { [void]$items.Add([ordered]@{ browser = $p[0]; installed = $true; version = [string]$p[1] }) }
    else { [void]$items.Add([ordered]@{ browser = $p[0]; installed = $false }) }
}
[ordered]@{ items = @($items) }
