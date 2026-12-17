# uninstall.ps1 - the FULL "Apps & features" registry index plus the live inputs the judge needs.
# facts.uninstall = {
#   entries: [ { handle:'k1', hive:'HKLM'|'HKCU', view:64|32|0, sub, keyId:'HKLM:64:<sub>',
#                values:{ DisplayName, DisplayVersion, Publisher, UninstallString, QuietUninstallString, InstallLocation,
#                         DisplayIcon, SystemComponent, WindowsInstaller, ModifyPath, ParentKeyName, ReleaseType, InstallDate },
#                bpk, pdn,    # BundleProviderKey (UPPER) / ParentDisplayName, only for entries that have a DisplayName
#                fs:{ exe, exeExists, loc, locExists, icon, iconExists, driveOk, iconDriveOk } } ],   # file-exists answers
#   dependencies:{ deps:{ KEY:[dependents] }, prov:{ KEY:productGuid } },     # dependencies
#   dependents:{ GUID:[dependents] },                                          # dependents
#   vsProductCodes:[GUID,...] | null }                                         # vs product codes (null = VS installed but unreadable)
# Order: HKLM64, HKLM32, HKCU - the same as the frozen data. Missing values are '' ; DWORD values stay numbers.
# The registry key (hive/view/sub) of every entry is ALSO kept in the server's handle table ($Ctx.State.Handles[handle]).
param($Ctx)
. (Join-Path $PSScriptRoot '..\lib\reg.ps1')

$UNINST = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'
$NAMES = @('DisplayName', 'DisplayVersion', 'Publisher', 'UninstallString', 'QuietUninstallString', 'InstallLocation',
           'DisplayIcon', 'SystemComponent', 'WindowsInstaller', 'ModifyPath', 'ParentKeyName', 'ReleaseType', 'InstallDate')
$CMD_EXE = New-Object System.Text.RegularExpressions.Regex('^\s*(?:"([^"]+)"|(.+?\.(?:exe|bat|cmd|com))(?=\s|$))', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
$ABS = New-Object System.Text.RegularExpressions.Regex('^[A-Za-z]:[\\/]')

function Get-DcExists {
    param([string]$P)
    try { return ([System.IO.File]::Exists($P) -or [System.IO.Directory]::Exists($P)) } catch { return $true }   # unknown -> "exists" (safe side)
}
function Get-DcExe {
    param([string]$Cmd)
    $c = [Environment]::ExpandEnvironmentVariables($Cmd.Trim())
    $m = $CMD_EXE.Match($c)
    if (-not $m.Success) { return $null }
    $p = if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value }
    $p = $p.Trim().Trim('"')
    if ($ABS.IsMatch($p)) { return $p } else { return $null }
}
function Get-DcIconPath {
    param([string]$V)
    $v = [Environment]::ExpandEnvironmentVariables($V.Trim())
    if ($v.StartsWith('"')) { $v = $v.Substring(1).Split('"')[0] } else { $v = [regex]::Replace($v, ',\s*-?\d+\s*$', '') }
    $v = $v.Trim()
    if ($ABS.IsMatch($v)) { return $v } else { return '' }
}

$State = $Ctx.State
if ($State) { Clear-DcHandles $State 'k' }

$entries = New-Object System.Collections.ArrayList
$n = 0
$existsCache = @{}
function Test-DcCached {
    param([string]$P)
    if (-not $existsCache.ContainsKey($P)) { $existsCache[$P] = (Get-DcExists $P) }
    return $existsCache[$P]
}
foreach ($hv in @(@('HKLM', 64), @('HKLM', 32), @('HKCU', 0))) {
    $hive = $hv[0]; $view = [int]$hv[1]
    $base = Open-DcRegBase $hive $view
    try {
        $u = $base.OpenSubKey($UNINST)
        if ($null -eq $u) { continue }
        try {
            foreach ($sub in $u.GetSubKeyNames()) {
                $sk = $null
                try { $sk = $u.OpenSubKey($sub) } catch { }
                if ($null -eq $sk) { continue }
                try {
                    $vals = [ordered]@{}
                    foreach ($nm in $NAMES) {
                        $raw = $null
                        try { $raw = $sk.GetValue($nm, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } catch { }
                        $vals[$nm] = ConvertTo-DcRegJsonValue $raw
                    }
                    $bpk = ''; $pdn = ''
                    if ((([string]$vals['DisplayName']).Trim()) -ne '') {
                        $b = $sk.GetValue('BundleProviderKey'); if ($b) { $bpk = ([string]$b).ToUpperInvariant() }
                        $p = $sk.GetValue('ParentDisplayName'); if ($p) { $pdn = ([string]$p).Trim() }
                    }
                    $cmd = ([string]$vals['UninstallString']).Trim()
                    if ($cmd -eq '') { $cmd = ([string]$vals['QuietUninstallString']).Trim() }
                    $exe = Get-DcExe $cmd
                    $loc = ([Environment]::ExpandEnvironmentVariables(([string]$vals['InstallLocation']).Trim())).Trim().Trim('"')
                    $icon = Get-DcIconPath ([string]$vals['DisplayIcon'])
                    $fs = [ordered]@{
                        exe = $exe
                        exeExists = $(if ($exe) { Test-DcCached $exe } else { $null })
                        loc = $loc
                        locExists = $(if ($loc -and $ABS.IsMatch($loc)) { Test-DcCached $loc } else { $null })
                        icon = $icon
                        iconExists = $(if ($icon) { Test-DcCached $icon } else { $null })
                        driveOk = $(if ($exe) { Test-DcCached $exe.Substring(0, 3) } else { $null })
                        iconDriveOk = $(if ($icon) { Test-DcCached $icon.Substring(0, 3) } else { $null })
                    }
                    $n++
                    $handle = 'k' + $n
                    if ($State) { Set-DcHandle $State $handle @{ kind = 'uninstall'; hive = $hive; view = $view; sub = $sub } }
                    [void]$entries.Add([ordered]@{
                        handle = $handle; hive = $hive; view = $view; sub = $sub
                        keyId = ($hive + ':' + $view + ':' + $sub)
                        values = $vals; bpk = $bpk; pdn = $pdn; fs = $fs
                    })
                } finally { $sk.Close() }
            }
        } finally { $u.Close() }
    } finally { $base.Close() }
}

# ---- Windows Installer dependency records (HKLM64 SOFTWARE\Classes\Installer\Dependencies) ----
$deps = New-Object 'System.Collections.Generic.Dictionary[string,object]'
$prov = New-Object 'System.Collections.Generic.Dictionary[string,object]'
$dependents = New-Object 'System.Collections.Generic.Dictionary[string,object]'
$GUIDRE = New-Object System.Text.RegularExpressions.Regex('^\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}$')
$base = Open-DcRegBase 'HKLM' 64
try {
    $dk = $base.OpenSubKey('SOFTWARE\Classes\Installer\Dependencies')
    if ($null -ne $dk) {
        try {
            foreach ($sub in $dk.GetSubKeyNames()) {
                $sk = $null
                try { $sk = $dk.OpenSubKey($sub) } catch { }
                if ($null -eq $sk) { continue }
                try {
                    $pcRaw = $sk.GetValue('')
                    $pc = if ($null -ne $pcRaw) { ([string]$pcRaw).ToUpperInvariant() } else { '' }
                    $dsRaw = New-Object System.Collections.ArrayList
                    $dd = $null
                    try { $dd = $sk.OpenSubKey('Dependents') } catch { }
                    if ($null -ne $dd) { try { foreach ($x in $dd.GetSubKeyNames()) { [void]$dsRaw.Add($x) } } finally { $dd.Close() } }
                    $up = $sub.ToUpperInvariant()
                    # dependencies (upper-cased dependents; extends the list for the product code and for the key name)
                    if ($pc -ne '') {
                        $prov[$up] = $pc
                        if (-not $deps.ContainsKey($pc)) { $deps[$pc] = New-Object System.Collections.ArrayList }
                        foreach ($x in $dsRaw) { [void]$deps[$pc].Add($x.ToUpperInvariant()) }
                    }
                    if (-not $deps.ContainsKey($up)) { $deps[$up] = New-Object System.Collections.ArrayList }
                    foreach ($x in $dsRaw) { [void]$deps[$up].Add($x.ToUpperInvariant()) }
                    # dependents (as-is dependents; only GUID products that have any)
                    if ($null -ne $pcRaw -and $GUIDRE.IsMatch($pc) -and $dsRaw.Count -gt 0) {
                        if (-not $dependents.ContainsKey($pc)) { $dependents[$pc] = New-Object System.Collections.ArrayList }
                        foreach ($x in $dsRaw) { [void]$dependents[$pc].Add($x) }
                    }
                } finally { $sk.Close() }
            }
        } finally { $dk.Close() }
    }
} finally { $base.Close() }

# ---- Visual Studio product codes (catalog.json of every installed instance) ----
$vsCodes = $null
try {
    $pd = $env:ProgramData
    if (-not $pd) { $pd = 'C:\ProgramData' }
    $vbase = Join-Path $pd 'Microsoft\VisualStudio\Packages\_Instances'
    $cats = @()
    if (Test-Path -LiteralPath $vbase -PathType Container) {
        foreach ($d in [System.IO.Directory]::GetDirectories($vbase)) {
            $c = Join-Path $d 'catalog.json'
            if ([System.IO.File]::Exists($c)) { $cats += $c }
        }
    }
    $codes = New-Object 'System.Collections.Generic.SortedSet[string]' ([System.StringComparer]::Ordinal)
    $okv = $true
    if ($cats.Count -gt 0) {
        Add-Type -AssemblyName System.Web.Extensions
        $js = New-Object System.Web.Script.Serialization.JavaScriptSerializer
        $js.MaxJsonLength = [int]::MaxValue
        $js.RecursionLimit = 500
        try {
            foreach ($c in $cats) {
                $o = $js.DeserializeObject([System.IO.File]::ReadAllText($c, [System.Text.Encoding]::UTF8))
                foreach ($p in @($o['packages'])) { if ($p -and $p['productCode']) { [void]$codes.Add(([string]$p['productCode']).ToUpperInvariant()) } }
            }
        } catch { $okv = $false }
    } elseif ((Test-Path -LiteralPath $vbase -PathType Container) -and @([System.IO.Directory]::GetFileSystemEntries($vbase)).Count -gt 0) {
        $okv = $false     # VS is installed but nothing can be read: tell the judge (null)
    }
    if ($okv) { $vsCodes = [string[]]@($codes) }
} catch { $vsCodes = $null }

[ordered]@{
    entries        = @($entries)
    dependencies   = [ordered]@{ deps = $deps; prov = $prov }
    dependents     = $dependents
    vsProductCodes = $vsCodes
}
