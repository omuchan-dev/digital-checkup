# device.ps1 - basic facts about this PC. Read-only, no MAC / IP.
# facts.device = { name, maker, model, cpu, ramGB, disk:{total,free}|null, os, osVersion, build }
param($Ctx)
. (Join-Path $PSScriptRoot '..\lib\reg.ps1')

$bios = 'HARDWARE\DESCRIPTION\System\BIOS'
$maker = Get-DcRegText 'HKLM' $bios 'SystemManufacturer'
$model = Get-DcRegText 'HKLM' $bios 'SystemProductName'
if ($model -match 'to be filled|default string|system product name|^o\.?e\.?m') { $model = Get-DcRegText 'HKLM' $bios 'BaseBoardProduct' }
if ($maker -match 'to be filled|default string|system manufacturer|^o\.?e\.?m') { $maker = Get-DcRegText 'HKLM' $bios 'BaseBoardManufacturer' }
$cpu = ((Get-DcRegText 'HKLM' 'HARDWARE\DESCRIPTION\System\CentralProcessor\0' 'ProcessorNameString') -replace '\s+', ' ')

$ram = $null
try {
    Add-Type -AssemblyName Microsoft.VisualBasic
    $bytes = (New-Object Microsoft.VisualBasic.Devices.ComputerInfo).TotalPhysicalMemory     # GlobalMemoryStatusEx
    $ram = [int][Math]::Round([double]$bytes / 1GB)
} catch { }

$disk = $null
try {
    $sd = $env:SystemDrive
    if (-not $sd) { $sd = 'C:' }
    $di = New-Object System.IO.DriveInfo($sd)
    $disk = [ordered]@{ total = [int][Math]::Round($di.TotalSize / 1GB); free = [int][Math]::Round($di.AvailableFreeSpace / 1GB) }
} catch { }

$nt = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion'
$prod = Get-DcRegText 'HKLM' $nt 'ProductName'
$cb = Get-DcRegText 'HKLM' $nt 'CurrentBuild'
$ubr = Get-DcRegText 'HKLM' $nt 'UBR'
if ($ubr -eq '') { $ubr = '0' }
$cbn = 0
[void][int]::TryParse($cb, [ref]$cbn)
$osName = if ($cbn -ge 22000) { $prod.Replace('Windows 10', 'Windows 11') } else { $prod }

[ordered]@{
    name      = [string]$env:COMPUTERNAME
    maker     = $maker
    model     = $model
    cpu       = $cpu
    ramGB     = $ram
    disk      = $disk
    os        = $osName
    osVersion = (Get-DcRegText 'HKLM' $nt 'DisplayVersion')
    build     = ($cb + '.' + $ubr)
}
