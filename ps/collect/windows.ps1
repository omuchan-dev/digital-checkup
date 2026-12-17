# windows.ps1 - Windows version facts.
# facts.windows = { os, build:int, displayVersion, edition, ubr:int|null, cycle, productName }
# The end-of-support date (eol / daysLeft / status) is looked up and judged by the page from /api/public/eol.json.
param($Ctx)
. (Join-Path $PSScriptRoot '..\lib\reg.ps1')

$nt = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$build = [int](Get-DcRegText 'HKLM' $nt 'CurrentBuild')
$disp = Get-DcRegText 'HKLM' $nt 'DisplayVersion'
if ($disp -eq '') { $disp = Get-DcRegText 'HKLM' $nt 'ReleaseId' }
$edition = Get-DcRegText 'HKLM' $nt 'EditionID'
$ubr = $null
$u = Get-DcRegValue 'HKLM' $nt 'UBR'
if ($null -ne $u) { $ubr = [int]$u }
$major = if ($build -ge 22000) { 11 } else { 10 }
$suffix = if ($edition -match 'enterprise|education') { 'e' } else { 'w' }
$cycle = ('{0}-{1}-{2}' -f $major, $disp.ToLowerInvariant(), $suffix)

[ordered]@{
    os             = ('Windows ' + $major)
    build          = $build
    displayVersion = $disp
    edition        = $edition
    ubr            = $ubr
    cycle          = $cycle
    productName    = (Get-DcRegText 'HKLM' $nt 'ProductName')
}
