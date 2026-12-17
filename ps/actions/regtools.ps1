# regtools.ps1 - ghost re-check (classify / still_ghost), uninstall command re-read, and the
# in-memory .reg builder used for the "save a copy before deleting" download. ASCII only. Writes nothing to disk.

$global:DcCmdExeRe = New-Object System.Text.RegularExpressions.Regex('^\s*(?:"([^"]+)"|(.+?\.(?:exe|bat|cmd|com))(?=\s|$))', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
$global:DcAbsRe = New-Object System.Text.RegularExpressions.Regex('^[A-Za-z]:[\\/]')

function Test-DcPathExists {
    param([string]$P)
    try { return ([System.IO.File]::Exists($P) -or [System.IO.Directory]::Exists($P)) } catch { return $true }   # unknown -> "exists" (do not delete)
}
function Get-DcExeOf {
    param([string]$Cmd)
    $c = [Environment]::ExpandEnvironmentVariables(([string]$Cmd).Trim())
    $m = $global:DcCmdExeRe.Match($c)
    if (-not $m.Success) { return $null }
    $p = if ($m.Groups[1].Success) { $m.Groups[1].Value } else { $m.Groups[2].Value }
    $p = $p.Trim().Trim('"')
    if ($global:DcAbsRe.IsMatch($p)) { return $p } else { return $null }
}
function Get-DcIconOf {
    param([string]$V)
    $v = [Environment]::ExpandEnvironmentVariables(([string]$V).Trim())
    if ($v.StartsWith('"')) { $v = $v.Substring(1).Split('"')[0] } else { $v = [regex]::Replace($v, ',\s*-?\d+\s*$', '') }
    $v = $v.Trim()
    if ($global:DcAbsRe.IsMatch($v)) { return $v } else { return '' }
}
function Test-DcDriveOk {
    param([string]$P)
    return (Test-DcPathExists $P.Substring(0, 3))
}

# classify: a short reason when the key is a leftover of an uninstalled app, else $null. v = Read-DcUninstValues result.
function Get-DcGhostReason {
    param($V)
    $s = { param($k) ([string]$V[$k]).Trim() }
    if ((& $s 'DisplayName') -eq '') { return $null }
    $sc = [string]$V['SystemComponent']; if ($sc -ne '0' -and $sc -ne '') { return $null }
    if ((& $s 'ParentKeyName') -ne '' -or (& $s 'ReleaseType') -ne '') { return $null }
    $wi = [string]$V['WindowsInstaller']; if ($wi -ne '0' -and $wi -ne '') { return $null }
    $cmd = & $s 'UninstallString'
    if ($cmd -eq '') { $cmd = & $s 'QuietUninstallString' }
    $low = ($cmd + ' ' + (& $s 'ModifyPath')).ToLowerInvariant()
    if ($low.Contains('msiexec') -or $low.Contains('rundll32')) { return $null }
    $loc = ([Environment]::ExpandEnvironmentVariables((& $s 'InstallLocation'))).Trim().Trim('"')
    if ($loc -ne '' -and (-not $global:DcAbsRe.IsMatch($loc) -or (Test-DcPathExists $loc))) { return $null }
    $ico = Get-DcIconOf (& $s 'DisplayIcon')
    if ($cmd -ne '') {
        $exe = Get-DcExeOf $cmd
        if (-not $exe -or -not (Test-DcDriveOk $exe) -or (Test-DcPathExists $exe)) { return $null }
        if ($ico -and (Test-DcPathExists $ico)) { return $null }
        return 'uninstaller-missing'
    }
    if ((& $s 'ModifyPath') -ne '') { return $null }
    if (-not $ico -or -not (Test-DcDriveOk $ico) -or (Test-DcPathExists $ico)) { return $null }
    return 'nothing-left'
}

function Test-DcStillGhost {
    param($K)
    $v = Read-DcUninstValues $K
    if ($null -eq $v) { return $false }
    if ($K.sub -cnotmatch $global:DcRe.SafeSub) { return $false }
    return ($null -ne (Get-DcGhostReason $v))
}

# uninstall_cmd: the UninstallString, re-read right before running. [string] or [string[]] (argv for MsiExec /I|/X {GUID}). $null = none.
function Get-DcUninstallCmd {
    param($K)
    $v = Read-DcUninstValues $K
    if ($null -eq $v) { return $null }
    $cmd = [Environment]::ExpandEnvironmentVariables(([string]$v['UninstallString']).Trim())
    if ($cmd -eq '') { return $null }
    $m = [regex]::Match($cmd, '^\s*"?(?:[A-Za-z]:\\[^"]*\\)?msiexec(?:\.exe)?"?\s+/[IX]\s*(\{[0-9A-Fa-f\-]{36}\})\s*$', [System.Text.RegularExpressions.RegexOptions]::IgnoreCase)
    if ($m.Success) { return , @((Join-Path (Get-DcSystem32) 'msiexec.exe'), '/x', $m.Groups[1].Value) }
    return $cmd
}

# reg_path / delete_argv  (reg.exe, exactly as the old tool ran it)
function Get-DcRegPath {
    param($K)
    return ($K.hive + '\' + $global:DcUninstPath + '\' + $K.sub)
}
function Get-DcRegFlag {
    param($K)
    if ($K.view -eq 32 -or $K.view -eq 64) { return @('/reg:' + $K.view) }
    return @()
}
function Get-DcRegDeleteArgv {
    param($K)
    return @(@('reg', 'delete', (Get-DcRegPath $K), '/f') + @(Get-DcRegFlag $K))
}

# ---------------- in-memory .reg (what `reg export` would write) ----------------
function ConvertTo-DcRegStr {
    param([string]$S)
    return ('"' + $S.Replace('\', '\\').Replace('"', '\"') + '"')
}
function ConvertTo-DcHexLine {
    param([byte[]]$B)
    return (($B | ForEach-Object { $_.ToString('x2') }) -join ',')
}
function Add-DcRegKeyText {
    param($Key, [string]$Path, $Sb)
    [void]$Sb.Append("`r`n[" + $Path + "]`r`n")
    foreach ($n in @($Key.GetValueNames())) {
        $kind = $Key.GetValueKind($n)
        $v = $Key.GetValue($n, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        $nm = if ($n -eq '') { '@' } else { ConvertTo-DcRegStr $n }
        $line = $null
        switch ($kind) {
            'String' { $line = ConvertTo-DcRegStr ([string]$v) }
            'DWord' { $line = 'dword:' + ([BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$v), 0)).ToString('x8') }
            'QWord' { $line = 'hex(b):' + (ConvertTo-DcHexLine ([BitConverter]::GetBytes([int64]$v))) }
            'ExpandString' { $line = 'hex(2):' + (ConvertTo-DcHexLine ([System.Text.Encoding]::Unicode.GetBytes(([string]$v) + [char]0))) }
            'MultiString' {
                $b = New-Object System.Collections.ArrayList
                foreach ($s in @($v)) { [void]$b.AddRange([System.Text.Encoding]::Unicode.GetBytes([string]$s + [char]0)) }
                [void]$b.AddRange([byte[]]@(0, 0))
                $line = 'hex(7):' + (ConvertTo-DcHexLine ([byte[]]$b.ToArray([byte])))
            }
            'Binary' { $line = 'hex:' + (ConvertTo-DcHexLine ([byte[]]$v)) }
            default { $line = 'hex(0):' + (ConvertTo-DcHexLine ([byte[]]$v)) }
        }
        [void]$Sb.Append($nm + '=' + $line + "`r`n")
    }
    foreach ($s in @($Key.GetSubKeyNames())) {
        $sk = $Key.OpenSubKey($s)
        if ($null -eq $sk) { continue }
        try { Add-DcRegKeyText $sk ($Path + '\' + $s) $Sb } finally { $sk.Close() }
    }
}

# One .reg (UTF-16LE with BOM, CRLF) holding all keys. Returns bytes, or $null when no key could be read.
function New-DcRegBackupBytes {
    param($Keys)
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append("Windows Registry Editor Version 5.00`r`n")
    $n = 0
    foreach ($K in $Keys) {
        $base = Open-DcBase $K.hive $K.view
        try {
            $sk = $base.OpenSubKey($global:DcUninstPath + '\' + $K.sub)
            if ($null -eq $sk) { continue }
            try {
                # a 32-bit view key is addressed through WOW6432Node so that double-clicking the file puts it back in the same place
                $hive = if ($K.hive -eq 'HKLM') { 'HKEY_LOCAL_MACHINE' } else { 'HKEY_CURRENT_USER' }
                $p = if ($K.hive -eq 'HKLM' -and $K.view -eq 32) { $hive + '\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\' + $K.sub } else { $hive + '\' + $global:DcUninstPath + '\' + $K.sub }
                Add-DcRegKeyText $sk $p $sb
                $n++
            } finally { $sk.Close() }
        } finally { $base.Close() }
    }
    if ($n -eq 0) { return $null }
    $enc = New-Object System.Text.UnicodeEncoding($false, $true)
    $pre = $enc.GetPreamble(); $body = $enc.GetBytes($sb.ToString())
    $all = New-Object byte[] ($pre.Length + $body.Length)
    [Array]::Copy($pre, 0, $all, 0, $pre.Length); [Array]::Copy($body, 0, $all, $pre.Length, $body.Length)
    return , $all
}

# backup_name base part
function Get-DcBackupBase {
    param([string]$Name)
    $b = [regex]::Replace($Name, '[\\/:*?"<>|\x00-\x1f%$]+', '_').Trim(' ', '.', '_')
    if ($b.Length -gt 60) { $b = $b.Substring(0, 60) }
    if ($b -eq '') { $b = 'item' }
    return $b
}
