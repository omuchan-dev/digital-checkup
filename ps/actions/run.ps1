# run.ps1 - executes a frozen sub plan (built by resolve.ps1). ASCII only (texts: messages.ps1).
# In dry-run every executor writes the exact command to State.Log2 and returns "[dry-run] ..." without running anything.
# Nothing is written to disk (winget output is read from pipes; the .reg backup is built in memory by regtools.ps1).

function Write-DcDryLog {
    param($State, [string]$Line)
    if ($State.Log2.Count -gt 500) { $State.Log2.Clear() }
    [void]$State.Log2.Add($Line)
}

function Get-DcWingetExe {
    try { return (Get-Command winget.exe -ErrorAction Stop).Source } catch { return $null }
}

# run a program, stdin closed, stdout+stderr decoded (utf8 | unicode). Returns @{ rc (int32); text; timedOut }
function Invoke-DcRunProc {
    param([string]$File, [string[]]$Argv = @(), [int]$TimeoutSec = 3600, [string]$Encoding = 'utf8')
    $enc = if ($Encoding -eq 'unicode') { [System.Text.Encoding]::Unicode } else { New-Object System.Text.UTF8Encoding($false) }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $File
    $psi.Arguments = (@($Argv | ForEach-Object { ConvertTo-DcArgument ([string]$_) }) -join ' ')
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardInput = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $enc
    $psi.StandardErrorEncoding = $enc
    $p = New-Object System.Diagnostics.Process
    $p.StartInfo = $psi
    [void]$p.Start()
    try { $p.StandardInput.Close() } catch { }
    $o = $p.StandardOutput.ReadToEndAsync()
    $e = $p.StandardError.ReadToEndAsync()
    $to = $false
    if (-not $p.WaitForExit($TimeoutSec * 1000)) { $to = $true; try { $p.Kill() } catch { } }
    [void]$o.Wait(5000); [void]$e.Wait(5000)
    $rc = if ($to) { -1 } else { $p.ExitCode }
    $text = [string]$o.Result + [string]$e.Result
    $p.Dispose()
    return @{ rc = [int]$rc; text = $text; timedOut = $to }
}

# tail_msg: last two meaningful lines, noise (progress bars, spinners) removed, scrubbed, 240 chars
function Get-DcTailMsg {
    param([string]$Text)
    $lines = @(($Text.Replace("`r", "`n") -split "`n") | ForEach-Object { $_.Trim() } | Where-Object { $_ -ne '' -and $_ -notmatch '\A[\s\-\\|/\u2588\u2592\u2591\u2593%.\d]*\z' -and -not $_.Contains([string][char]0x2588) })
    $t = if ($lines.Count -le 2) { $lines -join ' / ' } else { ($lines[($lines.Count - 2)..($lines.Count - 1)]) -join ' / ' }
    $t = ConvertTo-DcScrubbed $t
    if ($t.Length -gt 240) { $t = $t.Substring(0, 240) }
    return $t
}

function ConvertTo-DcNormKey {
    param([string]$S)
    return ([regex]::Replace($S.ToLowerInvariant(), '[^0-9a-z]+', ''))
}

# ---- in-use check: who holds the files of this app (Restart Manager; reads only) ----
function Get-DcAppFolder {
    param([string]$Name)
    $want = ConvertTo-DcNormKey $Name
    if (-not $want) { return $null }
    foreach ($hv in @(@('HKLM', 64), @('HKLM', 32), @('HKCU', 0))) {
        $base = Open-DcBase $hv[0] $hv[1]
        try {
            $u = $base.OpenSubKey($global:DcUninstPath)
            if ($null -eq $u) { continue }
            try {
                foreach ($sub in $u.GetSubKeyNames()) {
                    $s = $null
                    try { $s = $u.OpenSubKey($sub) } catch { }
                    if ($null -eq $s) { continue }
                    try {
                        $dn = [string]$s.GetValue('DisplayName')
                        if (-not (ConvertTo-DcNormKey $dn).StartsWith($want)) { continue }
                        foreach ($vn in @('InstallLocation', 'UninstallString', 'DisplayIcon')) {
                            $raw = ([string]$s.GetValue($vn)).Trim()
                            if (-not $raw) { continue }
                            $m = [regex]::Match($raw, '^"([^"]+)"')
                            if (-not $m.Success) { $m = [regex]::Match($raw, '^(.+?\.exe)', 'IgnoreCase') }
                            if (-not $m.Success) { $m = [regex]::Match($raw, '^(.+)$') }
                            $p = if ($m.Success) { $m.Groups[1].Value.Split(',')[0].Trim() } else { '' }
                            if ($p -and -not [System.IO.Directory]::Exists($p)) { try { $p = [System.IO.Path]::GetDirectoryName($p) } catch { $p = '' } }
                            if ($p -and [System.IO.Directory]::Exists($p) -and $p.Length -gt 3 -and $p -notmatch '\\(windows|system32|installer)\\?$') { return $p }
                        }
                    } finally { $s.Close() }
                }
            } finally { $u.Close() }
        } finally { $base.Close() }
    }
    return $null
}
function Get-DcFilesUnder {
    param([string[]]$Roots, [int]$Max = 3000)
    $exts = @('.dll', '.exe', '.sys', '.ax', '.ocx')
    $files = New-Object System.Collections.ArrayList
    foreach ($r in $Roots) {
        $stack = New-Object System.Collections.Stack
        $stack.Push($r)
        while ($stack.Count -gt 0 -and $files.Count -lt $Max) {
            $d = [string]$stack.Pop()
            try {
                foreach ($f in [System.IO.Directory]::GetFiles($d)) {
                    if ($exts -contains [System.IO.Path]::GetExtension($f).ToLowerInvariant()) { [void]$files.Add($f); if ($files.Count -ge $Max) { break } }
                }
                foreach ($s in [System.IO.Directory]::GetDirectories($d)) { $stack.Push($s) }
            } catch { }
        }
    }
    return @($files.ToArray())
}
function Get-DcAppHolders {
    param([string]$AppName)
    try {
        $folder = Get-DcAppFolder $AppName
        if (-not $folder) { return @() }
        $roots = @($folder)
        $base = [System.IO.Path]::GetFileName($folder.TrimEnd('\', '/')).ToLowerInvariant()
        if ($base.Length -ge 3) {
            foreach ($ev in @('ProgramData', 'APPDATA', 'LOCALAPPDATA')) {
                $root = [Environment]::GetEnvironmentVariable($ev)
                if (-not $root) { continue }
                try { foreach ($d in [System.IO.Directory]::GetDirectories($root)) { if ([System.IO.Path]::GetFileName($d).ToLowerInvariant().StartsWith($base)) { $roots += $d } } } catch { }
            }
        }
        $files = @(Get-DcFilesUnder $roots)
        if ($files.Count -eq 0) { return @() }
        return @(Get-DcWhoUses $files)
    } catch { return @() }
}

function Get-DcMsiStill {
    param([string]$Guid)
    foreach ($v in @(64, 32)) {
        if (Test-DcRegKeyExists @{ hive = 'HKLM'; view = $v; sub = $Guid }) { return $true }
    }
    return $false
}
function Get-DcDepLeft {
    param([string]$Guid)
    $base = Open-DcBase 'HKLM' 64
    try {
        $k = $base.OpenSubKey('SOFTWARE\Classes\Installer\Dependencies')
        if ($null -eq $k) { return $false }
        try {
            foreach ($sub in $k.GetSubKeyNames()) {
                $s = $null
                try { $s = $k.OpenSubKey($sub) } catch { }
                if ($null -eq $s) { continue }
                try { if (([string]$s.GetValue('')).ToUpperInvariant() -eq $Guid.ToUpperInvariant()) { return $true } } finally { $s.Close() }
            }
        } finally { $k.Close() }
    } finally { $base.Close() }
    return $false
}

function Set-DcTried {
    param($State, $Key)
    $State.Tried[$Key.keyId] = (Get-Date).ToString('yyyy-MM-dd HH:mm')
}

# ---------------- winget / wsl / msi ----------------
function Invoke-DcCmdKind {
    param($State, $Sub)
    $kind = $Sub.kind; $d = $Sub.data; $dry = [bool]$State.Dry
    $notes = New-Object System.Collections.ArrayList
    $outs = @(); $okAll = $true; $scopeUser = $false; $next = $null
    $msiDone = 0; $msiLeft = 0; $depLeft = 0
    $argvs = @($d.argvs)
    if ($kind -eq 'msi_uninstall') {
        foreach ($a in $argvs) {   # old _msi_ok: only msiexec /x {GUID} [IGNOREDEPENDENCIES=ALL] /passive /norestart
            $okShape = ($a.Count -in @(5, 6)) -and ([System.IO.Path]::GetFileName($a[0]).ToLowerInvariant() -eq 'msiexec.exe') -and ($a[0].ToLowerInvariant().EndsWith('\system32\msiexec.exe')) -and
                       ($a[1] -ceq '/x') -and ($a[2] -cmatch ('(?i)' + $global:DcRe.Guid)) -and ($a[$a.Count - 2] -ceq '/passive') -and ($a[$a.Count - 1] -ceq '/norestart') -and
                       ($a.Count -eq 5 -or $a[3] -ceq 'IGNOREDEPENDENCIES=ALL')
            if (-not $okShape) { return @{ ok = $false; msg = (Get-DcT 'bad_cmd') } }
        }
    }
    $wingetExe = $null
    foreach ($a in $argvs) {
        $a = [string[]]$a
        $line = ConvertTo-DcCmdLine $a
        if ($dry) { Write-DcDryLog $State $line; $outs += ((Get-DcT 'dry') + $line); continue }
        $file = $null; $enc = 'utf8'
        switch ($a[0]) {
            'winget' { if (-not $wingetExe) { $wingetExe = Get-DcWingetExe }; $file = $wingetExe }
            'wsl'    { $file = Join-Path (Get-DcSystem32) 'wsl.exe'; $enc = 'unicode' }
            default  { $file = $a[0] }
        }
        if (-not $file) { return @{ ok = $false; msg = (Get-DcT 'no_winget') } }
        $r = Invoke-DcRunProc $file @($a[1..($a.Count - 1)]) 3600 $enc
        $text = $r.text
        $rc = [int]$r.rc
        $code = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$rc), 0)
        if ($code -eq 0x8A15007DL -and $kind -like 'winget_*') {
            # user-scope package: an elevated winget refuses -> the same command again with the desktop user's rights (anonymous pipe, no temp file)
            $cl = '"' + (Join-Path (Get-DcSystem32) 'cmd.exe') + '" /d /s /c "' + (@($a | ForEach-Object { ConvertTo-DcArgument $_ }) -join ' ') + '"'
            $pr = Invoke-DcPiped -CmdLine $cl -Unelevated -TimeoutSec 3600
            if ($pr.status -ne 'ok') {
                $okAll = $false; $scopeUser = $true
                [void]$notes.Add((Get-DcT 'user_scope_manual' $line))
                break
            }
            $rc = [BitConverter]::ToInt32([BitConverter]::GetBytes([uint32]($pr.rc -band 0xFFFFFFFF)), 0)
            $code = [BitConverter]::ToUInt32([BitConverter]::GetBytes([int]$rc), 0)
            $text = (New-Object System.Text.UTF8Encoding($false)).GetString([byte[]]$pr.out)
        }
        if ($kind -eq 'msi_uninstall') {
            $guid = $a[2]
            if (@(0, 3010, 1641) -contains $rc -and (Get-DcMsiStill $guid)) { $msiLeft++; continue }   # reported success but still there (Visual Studio etc. still uses it)
            if (@(0, 1605, 3010, 1641) -contains $rc) {
                $msiDone++
                if ($rc -ne 1605 -and (Get-DcDepLeft $guid)) { $depLeft++ }
                if ($rc -eq 3010 -or $rc -eq 1641) { [void]$notes.Add($global:DcOkRc[[string]$rc]) }
                continue
            }
            $okAll = $false
            $m = $global:DcMsiRc[[string]$rc]
            [void]$notes.Add($(if ($m) { $m } else { (Get-DcT 'rc_plain' $rc) }))
            break
        }
        if ($global:DcOkRc.ContainsKey([string]$rc) -and -not ($rc -eq -1978335189 -and $kind -in @('winget_upgrade', 'winget_install'))) {
            $t = $global:DcOkRc[[string]$rc]
            [void]$notes.Add($(if ($t) { $t } else { Get-DcTailMsg $text }))
        } else {
            $okAll = $false
            $low = $code -band 0xFFFF
            $known = $null
            if (($code -shr 16) -eq 0x8A15) { $known = $global:DcWg[[string]$low] }
            $users = $null
            if ($low -eq 6 -and ($code -shr 16) -eq 0x8A15) { $u = @(Get-DcAppHolders ([string]$d.app)); if ($u.Count -gt 0) { $users = $u } }
            if ($users) { [void]$notes.Add((Get-DcT 'in_use' ($users -join ([string][char]0x3001)))) }
            elseif ($low -eq 0x2B -and ($code -shr 16) -eq 0x8A15 -and $kind -eq 'winget_install') {
                [void]$notes.Add((Get-DcT 'wgi_scope'))   # installed outside winget but winget sees it: in-place install refused (e.g. machine -> user scope)
                if ($d.wgiId) { $State.NoInstall[[string]$d.wgiId] = (Get-Date).ToString('yyyy-MM-dd HH:mm'); $next = [ordered]@{ kind = 'winget_swap'; ref = ('wgs:' + [string]$d.wgiId) } }   # the page asks right away: uninstall + install   # next check: no install button for it
            }
            elseif ($known) {
                [void]$notes.Add($known)
                if ($low -eq 0x8E -and $kind -eq 'winget_upgrade' -and $d.matchId) {
                    $State.NeedReinstall[[string]$d.matchId] = [string]$d.avail   # "installed differently": offer reinstall at the next check
                    [void]$notes.Add((Get-DcT 'reinstall_hint'))
                }
            }
            else { [void]$notes.Add((Get-DcT 'rc_unknown' @(('{0:X8}' -f $code), (Get-DcTailMsg $text)))) }
            break
        }
    }
    if ($dry) { return @{ ok = $true; msg = (ConvertTo-DcScrubbed ($outs -join ' ; ')) } }
    if ($kind -eq 'winget_uninstall' -and -not $okAll -and $d.keys -and -not $scopeUser) {
        foreach ($K in @($d.keys)) { Set-DcTried $State $K }   # next check offers "remove from the list"
        [void]$notes.Add((Get-DcT 'tried_hint'))
    }
    if ($kind -eq 'msi_uninstall') {
        $notes.Insert(0, (Get-DcT 'msi_done' @($msiDone, $argvs.Count)))
        if ($msiLeft -gt 0) { $okAll = $false; $notes.Insert(1, (Get-DcT 'msi_left' $msiLeft)) }
        if ($depLeft -gt 0) { [void]$notes.Add((Get-DcT 'msi_dep_left' $depLeft)) }
    }
    $uniq = @($notes | Where-Object { $_ } | Select-Object -Unique)
    $msg = ($uniq -join ' ')
    if (-not $msg) { $msg = if ($okAll) { (Get-DcT 'run_ok') } else { (Get-DcT 'run_fail') } }
    $res = @{ ok = $okAll; msg = $msg }
    if ($next) { $res.next = $next }
    return $res
}

# ---------------- launch_uninstall ----------------
function Invoke-DcLaunchUninstall {
    param($State, $Sub)
    $K = $Sub.data.key
    $cmd = Get-DcUninstallCmd $K            # re-read right before running
    if ($null -eq $cmd) {
        if (-not $State.Dry) { Set-DcTried $State $K }
        return @{ ok = $false; msg = (Get-DcT 'launch_nocmd') }
    }
    $shown = if ($cmd -is [string]) { $cmd } else { ($cmd -join ' ') }
    if ($State.Dry) { Write-DcDryLog $State $shown; return @{ ok = $true; msg = (ConvertTo-DcScrubbed ((Get-DcT 'dry') + $shown)) } }
    Set-DcTried $State $K
    $cl = if ($cmd -is [string]) { $cmd } else { (@($cmd | ForEach-Object { ConvertTo-DcArgument ([string]$_) }) -join ' ') }
    Initialize-DcNative
    [int]$le = 0
    $pid2 = [DcNative]::Launch($cl, $null, [ref]$le)
    if ($pid2 -eq 0) { return @{ ok = $false; msg = (Get-DcT 'launch_fail' $le) } }
    return @{ ok = $true; msg = (Get-DcT 'launch_ok') }
}

# ---------------- reg_remove / ghost_remove ----------------
function Invoke-DcRegRemove {
    param($State, $Sub)
    $force = [bool]$Sub.data.force
    $done = 0; $skipped = 0; $lines = @()
    $reg = Join-Path (Get-DcSystem32) 'reg.exe'
    foreach ($K in @($Sub.data.keys)) {
        $ok = if ($force) { (Test-DcRegKeyExists $K) -and ($K.sub -cmatch $global:DcRe.SafeSub) } else { Test-DcStillGhost $K }   # re-checked right now
        if (-not $ok) { $skipped++; continue }
        $argv = @(Get-DcRegDeleteArgv $K)
        if ($State.Dry) { Write-DcDryLog $State (ConvertTo-DcCmdLine $argv); $lines += (ConvertTo-DcCmdLine $argv); $done++; continue }
        if ($K.hive -eq 'HKLM' -and -not $State.IsAdmin) { $skipped++; continue }
        $r = Invoke-DcRunProc $reg @($argv[1..($argv.Count - 1)]) 60 'utf8'
        if (Test-DcRegKeyExists $K) { $skipped++ } else { $done++ }
    }
    if ($State.Dry) { return @{ ok = $true; msg = (ConvertTo-DcScrubbed ((Get-DcT 'dry') + ($lines -join ' ; '))) } }
    if ($done -eq 0) { return @{ ok = $false; msg = (Get-DcT 'reg_none') } }
    $msg = (Get-DcT 'reg_done' $done)
    if ($skipped -gt 0) { $msg += ' ' + (Get-DcT 'reg_skipped' $skipped) }
    return @{ ok = ($skipped -eq 0); msg = $msg }
}

# ---------------- open_* ----------------
function Start-DcProgram {
    param([string[]]$Argv, [string]$WorkDir = $null)
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $Argv[0]
    $psi.Arguments = (@($Argv[1..($Argv.Count - 1)] | ForEach-Object { ConvertTo-DcArgument ([string]$_) }) -join ' ')
    if ($Argv.Count -eq 1) { $psi.Arguments = '' }
    $psi.UseShellExecute = $false
    if ($WorkDir) { $psi.WorkingDirectory = $WorkDir }
    $p = [System.Diagnostics.Process]::Start($psi)
    if ($p) { $p.Dispose() }
}
function Test-DcProcessRunning {
    param([string]$ExeName)
    $n = [System.IO.Path]::GetFileNameWithoutExtension($ExeName)
    return (@(Get-Process -Name $n -ErrorAction SilentlyContinue).Count -gt 0)
}

function Invoke-DcOpen {
    param($State, $Sub)
    $d = $Sub.data
    switch ($Sub.kind) {
        'open_settings' {
            if ($d.uri -cnotmatch '\A(?:ms-settings:|windowsdefender:)') { return @{ ok = $false; msg = (Get-DcT 'not_allowed') } }
            if ($State.Dry) { Write-DcDryLog $State ('start ' + $d.uri); return @{ ok = $true; msg = ((Get-DcT 'dry') + 'start ' + $d.uri) } }
            [void][System.Diagnostics.Process]::Start($d.uri)
            return @{ ok = $true; msg = (Get-DcT 'settings_ok') }
        }
        'open_tool' {
            $argv = [string[]]$d.argv
            if ($State.Dry) { Write-DcDryLog $State (ConvertTo-DcCmdLine $argv); return @{ ok = $true; msg = ((Get-DcT 'dry') + [System.IO.Path]::GetFileName($argv[$argv.Count - 1])) } }
            if (-not [System.IO.File]::Exists($argv[0])) { return @{ ok = $false; msg = (Get-DcT 'not_allowed') } }
            Start-DcProgram $argv (Get-DcSystem32)
            return @{ ok = $true; msg = (Get-DcT 'open_ok') }
        }
        'open_ext' {
            $argv = [string[]]$d.argv
            if ($State.Dry) { Write-DcDryLog $State (ConvertTo-DcCmdLine $argv); return @{ ok = $true; msg = ((Get-DcT 'dry') + $d.browser) } }
            if (-not $d.exe) { return @{ ok = $false; msg = (Get-DcT 'ext_nobrowser') } }
            if ($State.IsAdmin -and -not (Test-DcProcessRunning ([System.IO.Path]::GetFileName($d.exe)))) { return @{ ok = $false; msg = (Get-DcT 'ext_open_first' $d.browser) } }
            Start-DcProgram $argv
            return @{ ok = $true; msg = (Get-DcT 'browser_ok') }
        }
        'open_url' {
            if ($d.url -cnotmatch '\Ahttps?://') { return @{ ok = $false; msg = (Get-DcT 'not_allowed') } }
            if ($State.Dry) { Write-DcDryLog $State ('open ' + $d.url); return @{ ok = $true; msg = ((Get-DcT 'dry') + 'open') } }
            Start-DcProgram @('explorer.exe', $d.url)   # explorer opens it with the desktop user's rights even when this server is elevated
            return @{ ok = $true; msg = (Get-DcT 'browser_ok') }
        }
    }
    return @{ ok = $false; msg = (Get-DcT 'unknown_kind') }
}

# ---------------- fw_rules ----------------
function Invoke-DcFwRules {
    param($State, $Sub)
    $d = $Sub.data
    $names = @($d.names)
    if (@('enable', 'disable') -cnotcontains $d.op -or $names.Count -eq 0 -or @($names | Where-Object { $_ -cnotmatch $global:DcRe.FwName }).Count -gt 0) { return @{ ok = $false; msg = (Get-DcT 'fw_not_allowed') } }
    $verb = if ($d.op -eq 'enable') { 'Enable-NetFirewallRule' } else { 'Disable-NetFirewallRule' }
    if ($State.Dry) {
        Write-DcDryLog $State ($verb + ' -Name ' + (($names | ForEach-Object { "'" + $_ + "'" }) -join ',') + ' -ErrorAction Stop')
        return @{ ok = $true; msg = ((Get-DcT 'dry') + $verb + '(' + $names.Count + ')') }
    }
    if (-not $State.IsAdmin) { return @{ ok = $false; msg = (Get-DcT 'need_admin') } }
    try {
        if ($d.op -eq 'enable') { Enable-NetFirewallRule -Name $names -ErrorAction Stop } else { Disable-NetFirewallRule -Name $names -ErrorAction Stop }
    } catch {
        $m = ConvertTo-DcScrubbed (([string]$_.Exception.Message) -replace '\s+', ' ')
        if ($m.Length -gt 160) { $m = $m.Substring(0, 160) }
        return @{ ok = $false; msg = (Get-DcT 'fw_fail' $m) }
    }
    return @{ ok = $true; msg = $(if ($d.op -eq 'disable') { (Get-DcT 'fw_off_ok') } else { (Get-DcT 'fw_on_ok') }) }
}

# ---------------- profile_remove ----------------
function Read-DcLocalState {
    param([string]$Path)
    Add-Type -AssemblyName System.Web.Extensions
    $ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
    $ser.MaxJsonLength = [int]::MaxValue; $ser.RecursionLimit = 500
    return @{ ser = $ser; obj = $ser.DeserializeObject([System.IO.File]::ReadAllText($Path, [System.Text.Encoding]::UTF8)) }
}

function Invoke-DcProfileRemove {
    param($State, $Sub)
    $d = $Sub.data
    $browser = $d.browser; $prof = $d.profile
    if (@('Chrome', 'Edge') -cnotcontains $browser -or $prof -cnotmatch $global:DcRe.Profile) { return @{ ok = $false; msg = (Get-DcT 'not_allowed') } }
    $base = Get-DcBrowserData $browser
    if (-not $base) { return @{ ok = $false; msg = (Get-DcT 'not_allowed') } }
    $lsp = Join-Path $base 'Local State'; $pdir = Join-Path $base $prof
    $exe = if ($browser -eq 'Chrome') { 'chrome.exe' } else { 'msedge.exe' }
    $ls = $null
    try { $ls = Read-DcLocalState $lsp } catch { return @{ ok = $false; msg = (Get-DcT 'prof_nolocal' $browser) } }
    $pr = Get-DcD $ls.obj 'profile'
    $ic = Get-DcD $pr 'info_cache'
    if ($ic -isnot [System.Collections.IDictionary] -or -not (Test-DcHas $ic $prof) -or -not [System.IO.Directory]::Exists($pdir)) { return @{ ok = $false; msg = (Get-DcT 'prof_gone') } }
    if ($ic.Count -le 1) { return @{ ok = $false; msg = (Get-DcT 'prof_last') } }
    $name = [string](Get-DcD $ic[$prof] 'name'); if (-not $name) { $name = $prof }
    if ($State.Dry) {
        Write-DcDryLog $State ('recycle ' + $pdir + ' ; edit ' + $lsp)
        return @{ ok = $true; msg = ((Get-DcT 'dry') + (Get-DcT 'prof_dry' (ConvertTo-DcScrubbed $name))) }
    }
    if (Test-DcProcessRunning $exe) { return @{ ok = $false; msg = (Get-DcT 'prof_running' $browser) } }
    Add-Type -AssemblyName Microsoft.VisualBasic
    try { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($pdir, 'OnlyErrorDialogs', 'SendToRecycleBin') } catch { }
    if ([System.IO.Directory]::Exists($pdir)) { return @{ ok = $false; msg = (Get-DcT 'prof_recycle') } }
    $ic.Remove($prof)
    foreach ($lk in @('profiles_order', 'last_active_profiles')) {
        if ((Test-DcHas $pr $lk) -and $pr[$lk] -is [System.Collections.IEnumerable] -and $pr[$lk] -isnot [string]) {
            $nl = New-Object System.Collections.ArrayList
            foreach ($x in $pr[$lk]) { if ([string]$x -cne $prof) { [void]$nl.Add($x) } }
            $pr[$lk] = $nl
        }
    }
    if ((Test-DcHas $pr 'last_used') -and [string]$pr['last_used'] -ceq $prof) {
        $pr['last_used'] = $(if (Test-DcHas $ic 'Default') { 'Default' } else { (@($ic.Keys | Sort-Object -CaseSensitive))[0] })
    }
    $tmp = $lsp + '.dc.tmp'
    [System.IO.File]::WriteAllText($tmp, $ls.ser.Serialize($ls.obj), (New-Object System.Text.UTF8Encoding($false)))
    [System.IO.File]::Replace($tmp, $lsp, $null)   # atomic swap; the temp file is gone afterwards
    return @{ ok = $true; msg = (Get-DcT 'prof_done' (ConvertTo-DcScrubbed $name)) }
}

# ---------------- one sub plan ----------------
function Invoke-DcSubExec {
    param($State, $Sub)
    switch ($Sub.kind) {
        { $_ -like 'winget_*' -or $_ -eq 'wsl_update' -or $_ -eq 'msi_uninstall' } { return (Invoke-DcCmdKind $State $Sub) }
        'launch_uninstall' { return (Invoke-DcLaunchUninstall $State $Sub) }
        { $_ -in @('reg_remove', 'ghost_remove') } { return (Invoke-DcRegRemove $State $Sub) }
        { $_ -in @('open_settings', 'open_tool', 'open_ext', 'open_url') } { return (Invoke-DcOpen $State $Sub) }
        'fw_rules' { return (Invoke-DcFwRules $State $Sub) }
        'profile_remove' { return (Invoke-DcProfileRemove $State $Sub) }
    }
    return @{ ok = $false; msg = (Get-DcT 'unknown_kind') }
}
