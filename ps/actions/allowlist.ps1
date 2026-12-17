# allowlist.ps1 - fixed tables and formats for the fix buttons. ASCII only.
# The page only sends {kind, ref}. Everything below is what PowerShell is willing to build from.
# Fixed tables: tool commands, settings URIs, safe sub-keys, winget ids.

$global:DcRe = @{
    WingetId  = '\A[A-Za-z0-9][A-Za-z0-9._+\-]{1,100}\z'
    WingetVer = '\A[0-9][\w.+\-]*\z'
    Guid      = '\A\{[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\}\z'
    SafeSub   = '\A[A-Za-z0-9_.{}()+,\[\] \-]{1,120}\z'
    Profile   = '\A(?:Default|Profile \d{1,3})\z'
    ExtId     = '\A[a-p]{32}\z'
    FwName    = '\A[\w.{}\-]{1,120}\z'
    Handle    = '\Ak[0-9]{1,6}\z'
}

# kind -> allowed ref grammar (a ref of another kind is rejected before anything else happens)
$global:DcRefRe = @{
    winget_upgrade   = '\Awu[0-9]{1,5}\z'
    winget_reinstall = '\Awu[0-9]{1,5}\z'
    winget_uninstall = '\Aw[ul][0-9]{1,5}\z'
    winget_install   = '\A(?:ins:[A-Za-z0-9._+\-]{2,101}(?:\+[A-Za-z0-9._+\-]{2,101}){0,5}|wgi:[A-Za-z0-9._+\-]{2,101})\z'
    winget_swap      = '\Awgs:[A-Za-z0-9._+\-]{2,101}\z'
    wsl_update       = '\Awsl:update\z'
    msi_uninstall    = '\Ak[0-9]{1,6}\z'
    launch_uninstall = '\Ak[0-9]{1,6}\z'
    reg_remove       = '\Ak[0-9]{1,6}\z'
    ghost_remove     = '\Ak[0-9]{1,6}\z'
    open_settings    = '\Aset:[a-z0-9]{1,24}\z'
    open_tool        = '\Atool:[a-z0-9_]{1,24}\z'
    open_ext         = '\A(?:ext:(?:Chrome|Edge):(?:Default|Profile \d{1,3}):[a-p]{32}|prof:(?:Chrome|Edge):(?:Default|Profile \d{1,3}))\z'
    profile_remove   = '\Apdel:(?:Chrome|Edge):(?:Default|Profile \d{1,3})\z'
    open_url         = '\Aurl:router-admin\z'
    fw_rules         = '\Afw:smb-(?:close|open)\z'
}
# kinds whose ref may be a list of handles
$global:DcMultiRef = @('msi_uninstall', 'reg_remove', 'ghost_remove', 'winget_uninstall')
# kinds that may be part of the bulk "all" (old Book.add(bulk=True) is only used by upgrades)
$global:DcBulkKinds = @('winget_upgrade')
$global:DcOpenKinds = @('open_settings', 'open_tool', 'open_ext', 'open_url')

# settings key -> URI (rules/fixes.json "settings"; keys 'windowsupdate' and 'optional')
$global:DcSettings = @{
    defender         = 'ms-settings:windowsdefender'
    firewall         = 'windowsdefender://network'
    windowsupdate    = 'ms-settings:windowsupdate'
    optional         = 'ms-settings:windowsupdate-optionalupdates'
    deviceencryption = 'ms-settings:deviceencryption'
    activation       = 'ms-settings:activation'
    devicesecurity   = 'windowsdefender://devicesecurity'
    coreisolation    = 'windowsdefender://coreisolation'
    appbrowser       = 'windowsdefender://appbrowser'
    remotedesktop    = 'ms-settings:remotedesktop'
    optionalfeatures = 'ms-settings:optionalfeatures'
    proxy            = 'ms-settings:network-proxy'
    startupapps      = 'ms-settings:startupapps'
    signin           = 'ms-settings:signinoptions'
    otherusers       = 'ms-settings:otherusers'
    wifi             = 'ms-settings:network-wifi'
    wifisaved        = 'ms-settings:network-wifisettings'
    network          = 'ms-settings:network'
    networkadv       = 'ms-settings:network-advancedsettings'
}

function Get-DcSystem32 {
    $r = $env:SystemRoot
    if (-not $r) { $r = 'C:\Windows' }
    return (Join-Path $r 'System32')
}

# tool key -> argv. argv[0] is the program.
function Get-DcTools {
    $s = Get-DcSystem32
    $pf86 = ${env:ProgramFiles(x86)}
    if (-not $pf86) { $pf86 = 'C:\Program Files (x86)' }
    return [ordered]@{
        hosts        = @((Join-Path $s 'notepad.exe'), (Join-Path $s 'drivers\etc\hosts'))
        firewall_adv = @((Join-Path $s 'mmc.exe'), 'wf.msc')
        resmon       = @((Join-Path $s 'resmon.exe'))
        certmgr      = @((Join-Path $s 'mmc.exe'), 'certmgr.msc')
        certlm       = @((Join-Path $s 'mmc.exe'), 'certlm.msc')
        fsmgmt       = @((Join-Path $s 'mmc.exe'), 'fsmgmt.msc')
        services     = @((Join-Path $s 'mmc.exe'), 'services.msc')
        taskschd     = @((Join-Path $s 'mmc.exe'), 'taskschd.msc')
        netplwiz     = @((Join-Path $s 'netplwiz.exe'))
        uac          = @((Join-Path $s 'UserAccountControlSettings.exe'))
        ncpa         = @((Join-Path $s 'control.exe'), 'ncpa.cpl')
        msinfo32     = @((Join-Path $s 'msinfo32.exe'))
        winfeatures  = @((Join-Path $s 'OptionalFeatures.exe'))
        vsinstaller  = @((Join-Path $pf86 'Microsoft Visual Studio\Installer\setup.exe'))
    }
}

# winget ids allowed for "ins:" refs = rules/fixes.json eol_successors ids (data\rules\fixes.json; the same file the page reads)
function Get-DcInstallIds {
    param($State)
    $ids = New-Object System.Collections.ArrayList
    $p = Join-Path $State.Root 'data\rules\fixes.json'
    try {
        Add-Type -AssemblyName System.Web.Extensions
        $ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
        $o = $ser.DeserializeObject([System.IO.File]::ReadAllText($p, [System.Text.Encoding]::UTF8))
        $succ = $o['eol_successors']
        foreach ($prod in $succ.Keys) {
            $x = $succ[$prod]['ids']
            if ($x -is [System.Collections.IDictionary]) { foreach ($v in $x.Values) { [void]$ids.Add([string]$v) } }
            else { foreach ($v in @($x)) { [void]$ids.Add([string]$v) } }
        }
    } catch { }
    return @($ids | Where-Object { $_ -cmatch $global:DcRe.WingetId })
}

# browser exe at the fixed locations only
function Get-DcBrowserExe {
    param([string]$Browser)
    $rel = switch ($Browser) { 'Chrome' { 'Google\Chrome\Application\chrome.exe' } 'Edge' { 'Microsoft\Edge\Application\msedge.exe' } default { $null } }
    if (-not $rel) { return $null }
    foreach ($root in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
        if (-not $root) { continue }
        $p = Join-Path $root $rel
        if ([System.IO.File]::Exists($p)) { return $p }
    }
    return $null
}

function Get-DcBrowserData {
    param([string]$Browser)
    $la = $env:LOCALAPPDATA
    if (-not $la) { return $null }
    switch ($Browser) {
        'Chrome' { return (Join-Path $la 'Google\Chrome\User Data') }
        'Edge'   { return (Join-Path $la 'Microsoft\Edge\User Data') }
    }
    return $null
}

# private-IP test (port of book.js isPrivateIp for the router gateway)
function Test-DcPrivateIp {
    param([string]$Ip)
    $m = [regex]::Match($Ip, '\A(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\z')
    if (-not $m.Success) { return $false }
    $o = @()
    for ($i = 1; $i -le 4; $i++) {
        $t = $m.Groups[$i].Value
        if ($t.Length -gt 1 -and $t[0] -eq '0') { return $false }
        $n = [int]$t
        if ($n -gt 255) { return $false }
        $o += $n
    }
    $a = $o[0]; $b = $o[1]; $c = $o[2]; $d = $o[3]
    return ($a -eq 0 -or $a -eq 10 -or $a -eq 127 -or ($a -eq 169 -and $b -eq 254) -or ($a -eq 172 -and $b -ge 16 -and $b -le 31) -or ($a -eq 192 -and $b -eq 168) -or
            ($a -eq 192 -and $b -eq 0 -and $c -eq 0 -and $d -le 7) -or ($a -eq 192 -and $b -eq 0 -and $c -eq 0 -and ($d -eq 170 -or $d -eq 171)) -or ($a -eq 192 -and $b -eq 0 -and $c -eq 2) -or
            ($a -eq 198 -and ($b -eq 18 -or $b -eq 19)) -or ($a -eq 198 -and $b -eq 51 -and $c -eq 100) -or ($a -eq 203 -and $b -eq 0 -and $c -eq 113) -or $a -ge 240)
}

# MAC / IP scrub (scrub one string)
$global:DcMacRe = New-Object System.Text.RegularExpressions.Regex('\b(?<![0-9a-fA-F][-:])[0-9a-fA-F]{2}(?:[-:][0-9a-fA-F]{2}){5}(?![-:][0-9a-fA-F])\b')
$global:DcIpRe = New-Object System.Text.RegularExpressions.Regex('(?<![\d.])(?:(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|169\.254)\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}(?:\.\d{1,3})?)(?!\.?\d)|\b192\.168\.')
function ConvertTo-DcScrubbed {
    param([string]$Text)
    if ($null -eq $Text) { return '' }
    return $global:DcIpRe.Replace($global:DcMacRe.Replace($Text, '[mac]'), '[ip]')
}

# Build a command line: quote only what needs it
function ConvertTo-DcCmdLine {
    param([string[]]$Argv)
    return (@($Argv | ForEach-Object { if ($_ -cmatch '\A[\w.:/+\-<>=,@]+\z') { $_ } else { '"' + $_ + '"' } }) -join ' ')
}
