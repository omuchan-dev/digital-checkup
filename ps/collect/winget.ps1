# winget.ps1 - READ-ONLY winget tables. Installs / upgrades nothing.
# facts.winget = {
#   upgradeRaw, listRaw : the tables as text (decoded as UTF-8 from the process, spinner / progress noise removed),
#   upgrade, list       : parsed rows [{name,id,ver,avail,src}] (parsed from the winget table output;
#                         src is winget|msstore only). null = winget missing or failed,
#   upgradeRc, listRc, ok }
# `winget search` is NOT here: it runs later in the background (ps/collect/wgsearch-live.ps1, TODO stub).
param($Ctx)
. (Join-Path $PSScriptRoot '..\lib\exec.ps1')

$WINGET_ID = New-Object System.Text.RegularExpressions.Regex('^[A-Za-z0-9][A-Za-z0-9._+\-]{1,100}$')
$ROW = New-Object System.Text.RegularExpressions.Regex('^(?<name>.+?)\s+(?<id>\S+)\s+(?<ver>(?:[<>]\s*)?\S+)\s+(?<avail>\S+)\s+(?<src>winget|msstore)\s*$')

# display width: East Asian Wide / Fullwidth = 2, others 1 (old _dw)
function Get-DcCharWidth {
    param([int]$Cp)
    if (($Cp -ge 0x1100 -and $Cp -le 0x115F) -or ($Cp -eq 0x2329) -or ($Cp -eq 0x232A) -or
        ($Cp -ge 0x2E80 -and $Cp -le 0x303E) -or ($Cp -ge 0x3041 -and $Cp -le 0x33FF) -or
        ($Cp -ge 0x3400 -and $Cp -le 0x4DBF) -or ($Cp -ge 0x4E00 -and $Cp -le 0xA4CF) -or
        ($Cp -ge 0xA960 -and $Cp -le 0xA97F) -or ($Cp -ge 0xAC00 -and $Cp -le 0xD7A3) -or
        ($Cp -ge 0xF900 -and $Cp -le 0xFAFF) -or ($Cp -ge 0xFE10 -and $Cp -le 0xFE19) -or
        ($Cp -ge 0xFE30 -and $Cp -le 0xFE6F) -or ($Cp -ge 0xFF01 -and $Cp -le 0xFF60) -or
        ($Cp -ge 0xFFE0 -and $Cp -le 0xFFE6) -or ($Cp -eq 0x3000) -or
        ($Cp -ge 0x1F300 -and $Cp -le 0x1F64F) -or ($Cp -ge 0x1F900 -and $Cp -le 0x1F9FF) -or
        ($Cp -ge 0x20000 -and $Cp -le 0x3FFFD)) { return 2 }
    return 1
}

# the text of display columns [a, b) of a line (b = -1: to the end), trimmed
function Get-DcSlice {
    param([string]$Line, [int]$A, [int]$B)
    $sb = New-Object System.Text.StringBuilder
    $col = 0
    $i = 0
    while ($i -lt $Line.Length) {
        $cp = [char]::ConvertToUtf32($Line, $i)
        $len = if ($cp -gt 0xFFFF) { 2 } else { 1 }
        $w = Get-DcCharWidth $cp
        if ($col -ge $A -and ($B -lt 0 -or $col -lt $B)) { [void]$sb.Append($Line.Substring($i, $len)) }
        $col += $w
        $i += $len
    }
    return $sb.ToString().Trim()
}

function Get-DcHeadCols {
    param([string]$Head)
    $cols = New-Object System.Collections.ArrayList
    [void]$cols.Add(0)
    $col = 0; $sp = 0
    $h = $Head.TrimEnd()
    $i = 0
    while ($i -lt $h.Length) {
        $cp = [char]::ConvertToUtf32($h, $i)
        $len = if ($cp -gt 0xFFFF) { 2 } else { 1 }
        if ($cp -eq 32) { $sp++ } else {
            if ($sp -ge 1 -and $col -gt 0) { [void]$cols.Add($col) }
            $sp = 0
        }
        $col += (Get-DcCharWidth $cp)
        $i += $len
    }
    return @($cols)
}

function ConvertFrom-DcWingetUpgrade {
    param([string]$Text)
    $rows = New-Object System.Collections.ArrayList
    foreach ($line0 in ($Text.Replace("`r", "`n") -split "`n")) {
        $line = $line0.TrimEnd()
        if ($line -eq '' -or $line -match '^[-= ]+$') { continue }
        $m = $ROW.Match($line)
        if (-not $m.Success -or -not $WINGET_ID.IsMatch($m.Groups['id'].Value)) { continue }
        [void]$rows.Add([ordered]@{ name = $m.Groups['name'].Value.Trim(); id = $m.Groups['id'].Value; ver = $m.Groups['ver'].Value.Trim(); avail = $m.Groups['avail'].Value; src = $m.Groups['src'].Value })
    }
    return $rows
}

function ConvertFrom-DcWingetList {
    param([string]$Text)
    $rows = New-Object System.Collections.ArrayList
    $lines = @($Text.Replace("`r`n", "`n").Replace("`r", "`n") -split "`n")
    for ($n = 1; $n -lt $lines.Count; $n++) {
        $t = $lines[$n].Trim()
        if ($t -ne '' -and $t -match '^-+$') {
            $cols = @(Get-DcHeadCols $lines[$n - 1])
            if ($cols.Count -lt 5) { return $rows }
            for ($k = $n + 1; $k -lt $lines.Count; $k++) {
                $l2 = $lines[$k]
                if ($l2.Trim() -eq '') { continue }
                $f = @()
                for ($i = 0; $i -lt 5; $i++) { $f += (Get-DcSlice $l2 $cols[$i] $(if ($i + 1 -lt $cols.Count) { $cols[$i + 1] } else { -1 })) }
                if (($f[4] -eq 'winget' -or $f[4] -eq 'msstore') -and $f[0] -and $f[1]) {
                    [void]$rows.Add([ordered]@{ name = $f[0]; id = $f[1]; ver = $f[2].TrimStart('<', '>', ' ').Trim(); avail = $f[3]; src = $f[4] })
                }
            }
            return $rows
        }
    }
    return $rows
}

# CR-only spinner frames ("-", "\", "|", "/"), backspaces and progress bars are not part of the table
function Clear-DcWingetNoise {
    param([string]$Text)
    $out = New-Object System.Collections.ArrayList
    foreach ($seg in ($Text.Replace("`r`n", "`n") -split "`n")) {
        $s = $seg
        $cr = $s.LastIndexOf("`r")
        if ($cr -ge 0) { $s = $s.Substring($cr + 1) }
        $s = $s.Replace([string][char]8, '')
        if ($s -match '^\s*[\\|/\-]\s*$') { continue }
        if ($s -match '[\u2588\u2592\u2591]') { continue }
        [void]$out.Add($s)
    }
    while ($out.Count -gt 0 -and $out[$out.Count - 1].Trim() -eq '') { $out.RemoveAt($out.Count - 1) }
    return (($out -join "`r`n") + "`r`n")
}

$wg = $null
try { $c = Get-Command winget.exe -ErrorAction Stop; $wg = $c.Source } catch { }
if (-not $wg) {
    return [ordered]@{ ok = $false; upgrade = $null; list = $null; upgradeRaw = ''; listRaw = ''; upgradeRc = $null; listRc = $null; reason = 'no-winget' }
}

$u = Invoke-DcProcess -FilePath $wg -Arguments @('upgrade', '--include-unknown', '--accept-source-agreements') -TimeoutSec 150 -Encoding utf8
$l = Invoke-DcProcess -FilePath $wg -Arguments @('list', '--accept-source-agreements') -TimeoutSec 150 -Encoding utf8
$uRaw = Clear-DcWingetNoise $u.out
$lRaw = Clear-DcWingetNoise $l.out
$uRows = @(ConvertFrom-DcWingetUpgrade $uRaw)
$lRows = @(ConvertFrom-DcWingetList $lRaw)
$uOk = -not ($u.rc -ne 0 -and $uRows.Count -eq 0)
$lOk = -not ($l.rc -ne 0 -and $lRows.Count -eq 0)

[ordered]@{
    ok         = ($uOk -and $lOk)
    upgrade    = $(if ($uOk) { $uRows } else { $null })
    list       = $(if ($lOk) { $lRows } else { $null })
    upgradeRaw = $uRaw
    listRaw    = $lRaw
    upgradeRc  = $u.rc
    listRc     = $l.rc
}
