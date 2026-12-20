# security.ps1 - collector "security".
# Read-only. Never reads passwords, Wi-Fi keys or the DefaultPassword value (existence only).
# Returns the same shape as report.json -> security. Each part has its own try/catch -> errors{}.
# Needs a UTF-8 BOM (Japanese labels in output strings).
param($Ctx)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$PSDefaultParameterValues['*:ErrorAction'] = 'Stop'

$isAdmin = $false
if ($Ctx) { $isAdmin = [bool]$Ctx.IsAdmin }
$swAll = [System.Diagnostics.Stopwatch]::StartNew()
$libExec = Join-Path (Split-Path -Parent $PSScriptRoot) 'lib\exec.ps1'
if (-not (Get-Command Invoke-DcProcess -ErrorAction SilentlyContinue)) { . $libExec }

$sec = [ordered]@{}
$errs = [ordered]@{}
$tm = [ordered]@{}

function Get-Short([string]$m) {
    $s = ($m -replace '\s+', ' ')
    if ($s.Length -gt 160) { $s = $s.Substring(0, 160) }
    return $s
}
# Progress log for the page ("sec|<part>|<call>|done|<ms>"): names and times only, never values.
$LogState = $null
if ($Ctx -and $Ctx.State) { $LogState = $Ctx.State }
$curPart = ''
function Write-SecLog([string]$msg) {
    if ($null -eq $script:LogState) { return }
    if ($Ctx.JobId -ne $script:LogState.JobId) { return }   # abandoned after a timeout: do not write into a later job's log
    try { Add-DcLine $script:LogState ('sec|' + $msg) } catch { }
}
function Run-Part([string]$name, [scriptblock]$sb) {
    $t0 = $script:swAll.ElapsedMilliseconds
    $script:curPart = $name
    Write-SecLog ($name + '|start')
    $res = 'done'
    try { $script:sec[$name] = & $sb } catch { $script:errs[$name] = (Get-Short $_.Exception.Message); $res = $(if ($_.Exception.Message -eq 'timeout') { 'timeout' } else { 'failed' }) }
    $script:tm[$name] = [int]($script:swAll.ElapsedMilliseconds - $t0)
    Write-SecLog ($name + '|' + $res + '|' + $script:tm[$name])
}
function D($d) {
    if ($d) { try { return ([datetime]$d).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture) } catch { return $null } }
    return $null
}
function RegVal($hive, [string]$path, [string]$name) {
    try {
        $k = $hive.OpenSubKey($path, $false)
        if (-not $k) { return $null }
        try { return $k.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } finally { $k.Close() }
    } catch { return $null }
}
function RegValues($hive, [string]$path) {
    $out = @()
    try {
        $k = $hive.OpenSubKey($path, $false)
        if ($k) {
            try {
                foreach ($n in $k.GetValueNames()) {
                    $out += , @($n, $k.GetValue($n, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames))
                }
            } finally { $k.Close() }
        }
    } catch { }
    return , $out
}
$HKLM = [Microsoft.Win32.Registry]::LocalMachine
$HKCU = [Microsoft.Win32.Registry]::CurrentUser

# ---- JSON reading that survives duplicate/case-different keys (ConvertFrom-Json in 5.1 does not) ----
Add-Type -AssemblyName System.Web.Extensions
$ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
$ser.MaxJsonLength = [int]::MaxValue
$ser.RecursionLimit = 400
function Read-Json([string]$p) {
    try {
        if (-not [IO.File]::Exists($p)) { return $null }
        return $script:ser.DeserializeObject([IO.File]::ReadAllText($p, [Text.Encoding]::UTF8))
    } catch { return $null }
}
function Jget($o, [string]$k) {
    if ($o -is [System.Collections.IDictionary]) { if ($o -is [hashtable] -or $o -is [System.Collections.Generic.IDictionary[string,object]]) { if ($o.ContainsKey($k)) { return $o[$k] } } elseif ($o.Contains($k)) { return $o[$k] } }
    return $null
}
function Jdict($o, [string]$k) {
    $v = Jget $o $k
    if ($v -is [System.Collections.IDictionary]) { return $v }
    return @{}
}
function Ord-Sort($arr) {
    $a = [string[]]@($arr)
    [Array]::Sort($a, [StringComparer]::Ordinal)
    return , $a
}

function Get-NetshText([string[]]$a) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = Join-Path $env:windir 'System32\netsh.exe'
    $psi.Arguments = (@($a | ForEach-Object { ConvertTo-DcArgument ([string]$_) }) -join ' ')
    $psi.UseShellExecute = $false; $psi.CreateNoWindow = $true; $psi.RedirectStandardOutput = $true; $psi.RedirectStandardError = $true
    $label = 'netsh ' + (@($a | Where-Object { $_ -notlike 'name=*' }) -join ' ')   # the Wi-Fi name is not logged
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    Write-SecLog ($script:curPart + '|' + $label + '|wait')
    $p = [System.Diagnostics.Process]::Start($psi)
    $ms = New-Object System.IO.MemoryStream
    $t = $p.StandardOutput.BaseStream.CopyToAsync($ms)
    $e = $p.StandardError.ReadToEndAsync()
    $res = 'done'
    if (-not $p.WaitForExit(20000)) { try { $p.Kill() } catch { }; $res = 'timeout' }
    Write-SecLog ($script:curPart + '|' + $label + '|' + $res + '|' + [int]$sw.ElapsedMilliseconds)
    [void]$t.Wait(3000)
    $bytes = $ms.ToArray()
    # netsh writes UTF-8 when the system code page is UTF-8, otherwise the OEM code page: try strict UTF-8 first
    try { $txt = (New-Object System.Text.UTF8Encoding($false, $true)).GetString($bytes) }
    catch { $txt = [System.Text.Encoding]::GetEncoding([System.Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage).GetString($bytes) }
    $p.Dispose()
    return ($txt -replace "\r\n", "`n")
}
# ---- slow CIM calls run in background runspaces while the other parts proceed ----
function Start-Bg([string]$code, $arg = $null) {
    $ps = [powershell]::Create()
    # the call times itself, so a result picked up late is not logged as slow
    $body = '$ErrorActionPreference = "Stop"; $dcSw = [Diagnostics.Stopwatch]::StartNew(); try { ' + $code + "`n" + ' } finally { $global:dcMs = [int]$dcSw.ElapsedMilliseconds }'
    if ($null -ne $arg) { [void]$ps.AddScript('param($a) ' + $body).AddArgument($arg) }
    else { [void]$ps.AddScript($body) }
    # short name for the log: the cmdlet (+ CIM class), never arguments
    $label = 'call'
    $m = [regex]::Match($code, '\b[A-Z][a-z]+-[A-Z][A-Za-z]+\b'); if ($m.Success) { $label = $m.Value }
    $c = [regex]::Match($code, '(?:-ClassName|Get-CimInstance)\s+(\w+)'); if ($c.Success -and $c.Groups[1].Value -ne 'Get') { $label += ' ' + $c.Groups[1].Value }
    return [pscustomobject]@{ PS = $ps; Async = $ps.BeginInvoke(); Label = $label; Sw = [Diagnostics.Stopwatch]::StartNew() }
}
# A WMI / Defender / SMB call can hang forever on some PCs (broken WMI repository, a third-party
# antivirus, ...). Every such call runs in its own runspace and is waited for at most $capMs, and all
# waits share one budget so the whole collector ends well inside the server's 180 s limit.
# On timeout the runspace is abandoned with BeginStop (Stop/Dispose would block on the hung call).
$BgBudgetMs = 120000
function Get-BgMs($h) {
    try { $v = $h.PS.Runspace.SessionStateProxy.GetVariable('dcMs'); if ($null -ne $v) { return [int]$v } } catch { }
    return [int]$h.Sw.ElapsedMilliseconds
}
function Wait-Bg($h, [int]$capMs = 30000) {
    $left = $script:BgBudgetMs - [int]$script:swAll.ElapsedMilliseconds
    $ms = [Math]::Max(1000, [Math]::Min($capMs, $left))
    Write-SecLog ($script:curPart + '|' + $h.Label + '|wait')
    if (-not $h.Async.AsyncWaitHandle.WaitOne($ms)) {
        try { [void]$h.PS.BeginStop($null, $null) } catch { }
        Write-SecLog ($script:curPart + '|' + $h.Label + '|timeout|' + [int]$h.Sw.ElapsedMilliseconds)
        throw 'timeout'
    }
    try {
        $out = , @($h.PS.EndInvoke($h.Async))
        Write-SecLog ($script:curPart + '|' + $h.Label + '|done|' + (Get-BgMs $h))
        return $out
    }
    catch {
        Write-SecLog ($script:curPart + '|' + $h.Label + '|error|' + (Get-BgMs $h))
        # EndInvoke wraps the cmdlet's error twice; keep the cmdlet's own message
        $e = $_.Exception
        while ($e -is [System.Management.Automation.MethodInvocationException] -and $e.InnerException) { $e = $e.InnerException }
        if ($e -is [System.Management.Automation.ActionPreferenceStopException] -and $e.ErrorRecord -and $e.ErrorRecord.Exception) { $e = $e.ErrorRecord.Exception }
        throw $e
    }
    finally { $h.PS.Dispose() }
}
# Emits the results one by one, like calling the cmdlet directly. The type data that turns raw CIM
# values into names (Enabled -> 'True', NetworkCategory -> 'Private', ...) lives only in the runspace
# that loaded the module, so such properties are converted inside $code, not by the caller.
function Invoke-Bg([string]$code, [int]$capMs = 30000, $arg = $null) { $a = Wait-Bg (Start-Bg $code $arg) $capMs; foreach ($x in $a) { $x } }
$bgBl = Start-Bg '$b = Get-BitLockerVolume -MountPoint $env:SystemDrive; @([string]$b.VolumeStatus, [string]$b.ProtectionStatus)'
$bgTpm = Start-Bg 'Get-CimInstance -Namespace root\cimv2\Security\MicrosoftTpm -ClassName Win32_Tpm | Select-Object -First 1 | ForEach-Object { [string]$_.SpecVersion }'
$bgHot = Start-Bg '$h = Get-HotFix | Where-Object { $_.InstalledOn } | Sort-Object InstalledOn -Descending | Select-Object -First 1; if ($h) { ([datetime]$h.InstalledOn).ToString("yyyy-MM-dd", [Globalization.CultureInfo]::InvariantCulture) } else { "" }'

# ================= registry basics =================
Run-Part 'reg' {
    $sysp = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
    $wl = 'SOFTWARE\Microsoft\Windows NT\CurrentVersion\Winlogon'
    $rdp = 'SYSTEM\CurrentControlSet\Control\Terminal Server'
    $ie = 'Software\Microsoft\Windows\CurrentVersion\Internet Settings'
    $auto = RegVal $HKLM $wl 'AutoAdminLogon'
    $pwdExists = $false
    try {
        $k = $HKLM.OpenSubKey($wl, $false)
        if ($k) { try { $pwdExists = (@($k.GetValueNames()) -contains 'DefaultPassword') } finally { $k.Close() } }   # names only; the value is never read
    } catch { }
    [ordered]@{
        uac = [ordered]@{ lua = (RegVal $HKLM $sysp 'EnableLUA'); consent = (RegVal $HKLM $sysp 'ConsentPromptBehaviorAdmin') }
        secureBootReg = (RegVal $HKLM 'SYSTEM\CurrentControlSet\Control\SecureBoot\State' 'UEFISecureBootEnabled')
        hvciReg = (RegVal $HKLM 'SYSTEM\CurrentControlSet\Control\DeviceGuard\Scenarios\HypervisorEnforcedCodeIntegrity' 'Enabled')
        sac = (RegVal $HKLM 'SYSTEM\CurrentControlSet\Control\CI\Policy' 'VerifiedAndReputablePolicyState')
        rdp = [ordered]@{ deny = (RegVal $HKLM $rdp 'fDenyTSConnections'); nla = (RegVal $HKLM ($rdp + '\WinStations\RDP-Tcp') 'UserAuthentication') }
        smb1Reg = (RegVal $HKLM 'SYSTEM\CurrentControlSet\Services\LanmanServer\Parameters' 'SMB1')
        autologon = [ordered]@{ auto = $(if ($null -ne $auto) { [string]$auto } else { $null }); pwdExists = $pwdExists }
        wininet = [ordered]@{
            enable = (RegVal $HKCU $ie 'ProxyEnable'); server = (RegVal $HKCU $ie 'ProxyServer')
            pac = [bool](RegVal $HKCU $ie 'AutoConfigURL'); auto = (RegVal $HKCU $ie 'AutoDetect')
        }
    }
}

# ================= hosts =================
Run-Part 'hosts' {
    $p = Join-Path ($(if ($env:SystemRoot) { $env:SystemRoot } else { 'C:\Windows' })) 'System32\drivers\etc\hosts'
    $out = @()
    try { $lines = [IO.File]::ReadAllLines($p, [Text.Encoding]::UTF8) } catch { return $null }
    foreach ($ln in $lines) {
        $s = ($ln -split '#', 2)[0].Trim()
        if (-not $s) { continue }
        $parts = @($s -split '\s+')
        if ($parts.Count -ge 2) {
            $ip = $parts[0]
            $blocked = @('0.0.0.0', '127.0.0.1', '::1', '::', '0') -contains $ip
            $loop = $ip.StartsWith('127.') -or $ip -eq '::1'
            for ($i = 1; $i -lt $parts.Count; $i++) {
                $out += [ordered]@{ host = $parts[$i].ToLowerInvariant(); blocked = $blocked; loop = $loop }
            }
        }
    }
    , @($out)
}

# ================= browser extensions / profiles =================
function Get-ExtMsg([string]$extDir, [string]$key, $defLocale) {
    foreach ($loc in @($defLocale, 'ja', 'en', 'en_US')) {
        if (-not $loc) { continue }
        try {
            $d = Read-Json (Join-Path $extDir ('_locales\' + $loc + '\messages.json'))
            if ($d -is [System.Collections.IDictionary]) {
                foreach ($k in $d.Keys) {
                    if ([string]::Equals([string]$k, $key, [StringComparison]::OrdinalIgnoreCase)) {
                        $v = $d[$k]
                        if ($v -is [System.Collections.IDictionary] -and (Jget $v 'message')) { return [string](Jget $v 'message') }
                        return $null
                    }
                }
            }
        } catch { }
    }
    return $null
}
function Get-Short60([string]$s, [int]$n) { if ($s.Length -gt $n) { return $s.Substring(0, $n) } return $s }

function Get-ChromiumExt([string]$label, [string]$base) {
    $out = @()
    if (-not [IO.Directory]::Exists($base)) { return $out }
    $pnames = @{}
    $ic = Jdict (Jdict (Read-Json (Join-Path $base 'Local State')) 'profile') 'info_cache'
    foreach ($k in $ic.Keys) {
        $nm = Jget $ic[$k] 'name'
        $pnames[[string]$k] = $(if ($nm) { [string]$nm } else { [string]$k })
    }
    foreach ($prof in (Ord-Sort ([IO.Directory]::GetDirectories($base) | ForEach-Object { [IO.Path]::GetFileName($_) }))) {
        $pdir = Join-Path $base $prof
        $edir = Join-Path $pdir 'Extensions'
        if (-not [IO.Directory]::Exists($edir)) { continue }
        $settings = @{}
        foreach ($fn in @('Preferences', 'Secure Preferences')) {
            $d = Read-Json (Join-Path $pdir $fn)
            $st = Jdict (Jdict $d 'extensions') 'settings'
            foreach ($id in $st.Keys) {
                $v = $st[$id]
                if ($v -isnot [System.Collections.IDictionary]) { continue }
                if (-not $settings.ContainsKey($id)) { $settings[$id] = @{} }
                foreach ($a in @('from_webstore', 'location', 'state')) { if ($v.ContainsKey($a)) { $settings[$id][$a] = $v[$a] } }
                $uu = Jget (Jdict $v 'manifest') 'update_url'
                if ($uu) { $settings[$id]['update_url'] = [string]$uu }
            }
        }
        if (-not $pnames.ContainsKey($prof)) { continue }
        foreach ($eid in (Ord-Sort ([IO.Directory]::GetDirectories($edir) | ForEach-Object { [IO.Path]::GetFileName($_) }))) {
            if (-not $settings.ContainsKey($eid)) { continue }
            $vdir = Join-Path $edir $eid
            $vers = Ord-Sort ([IO.Directory]::GetDirectories($vdir) | ForEach-Object { [IO.Path]::GetFileName($_) })
            if ($vers.Count -eq 0) { continue }
            $ev = Join-Path $vdir $vers[$vers.Count - 1]
            $m = Read-Json (Join-Path $ev 'manifest.json')
            if ($m -isnot [System.Collections.IDictionary]) { continue }
            $name = [string](Jget $m 'name')
            if (-not $name) { $name = $eid }
            if ($name -match '^__MSG_(.+)__$') {
                $t = Get-ExtMsg $ev $Matches[1] (Jget $m 'default_locale')
                $name = $(if ($t) { $t } else { $eid })
            }
            $s = $settings[$eid]
            $loc = $s['location']
            if ($loc -eq 5 -or $loc -eq 10) { continue }
            $fw = $s['from_webstore']
            $off = (($fw -is [bool]) -and ($fw -eq $false)) -or $loc -eq 3 -or $loc -eq 4
            $uu = [string]$s['update_url']
            $store = ''
            if ($uu.Contains('google.com') -or $uu.Contains('edge.microsoft.com')) { $store = $(if ($uu.Contains('edge.microsoft.com')) { 'edge' } else { 'chrome' }) }
                        $out += [ordered]@{
                browser = $label; name = (Get-Short60 $name 60); ver = [string](Jget $m 'version'); id = $eid
                profile = $prof; profileName = (Get-Short60 $pnames[$prof] 40); store = $store; offStore = [bool]$off
                whyCode = $(if ($off) { if ($loc -eq 4) { 4 } elseif ($loc -eq 3) { 3 } else { 0 } } else { -1 })
                disabled = ($s['state'] -is [int] -and $s['state'] -eq 0)
            }
        }
    }
    return $out
}
function Get-FirefoxExt {
    $out = @()
    $root = Join-Path $env:APPDATA 'Mozilla\Firefox\Profiles'
    if (-not [IO.Directory]::Exists($root)) { return $out }
    foreach ($pd in [IO.Directory]::GetDirectories($root)) {
        $d = Read-Json (Join-Path $pd 'extensions.json')
        $addons = Jget $d 'addons'
        if (-not $addons) { continue }
        foreach ($a in @($addons)) {
            if ($a -isnot [System.Collections.IDictionary]) { continue }
            if ((Jget $a 'type') -ne 'extension' -or (Jget $a 'isBuiltin') -eq $true) { continue }
            $loc = [string](Jget $a 'location')
            if ($loc.StartsWith('app-builtin') -or $loc.StartsWith('app-system-defaults') -or $loc.StartsWith('app-system-addons')) { continue }
            $name = Jget (Jdict $a 'defaultLocale') 'name'
            if (-not $name) { $name = Jget $a 'id' }
            $ss = Jget $a 'signedState'
            $off = (($ss -is [int]) -and $ss -le 0 -and $ss -ne -1) -or $loc -eq 'app-temporary'
            $act = $null
            if ($a.ContainsKey('active')) { $act = $a['active'] }
            $out += [ordered]@{
                browser = 'Firefox'; name = (Get-Short60 ([string]$name) 60); ver = [string](Jget $a 'version')
                offStore = [bool]$off; whyCode = $(if ($off) { 100 } else { -1 }); disabled = (($act -is [bool]) -and ($act -eq $false))
            }
        }
    }
    return $out
}

Run-Part 'extensions' {
    $all = @()
    $la = $env:LOCALAPPDATA
    foreach ($b in @(@('Chrome', (Join-Path $la 'Google\Chrome\User Data')), @('Edge', (Join-Path $la 'Microsoft\Edge\User Data')))) {
        try { $all += @(Get-ChromiumExt $b[0] $b[1]) } catch { }
    }
    try { $all += @(Get-FirefoxExt) } catch { }
    $seen = @{}
    $uniq = @()
    foreach ($e in $all) {
        $hasId = $e.Contains('id') -and $e['id']
        $key = $e['browser'] + '|' + $(if ($hasId) { $e['id'] } else { $e['name'] }) + '|' + $(if ($hasId) { '' } else { $e['ver'] })
        if (-not $seen.ContainsKey($key)) {
            $why = ''
            switch ([int]$e['whyCode']) {
                4 { $why = 'ローカルから読み込まれた拡張' }
                3 { $why = '他のアプリが入れた拡張' }
                0 { $why = 'ストア外から入った拡張' }
                100 { $why = '署名のない拡張' }
            }
            $o = [ordered]@{ browser = $e['browser']; name = $e['name']; ver = $e['ver'] }
            if ($hasId) { $o['id'] = $e['id']; $o['store'] = $e['store'] }
            $o['offStore'] = $e['offStore']; $o['why'] = $why; $o['disabled'] = $e['disabled']
            $o['places'] = @()
            $seen[$key] = $o
            $uniq += $o
        }
        if ($e.Contains('profile') -and $e['profile']) {
            $seen[$key]['places'] = @($seen[$key]['places']) + , ([ordered]@{ profile = $e['profile']; profileName = $e['profileName'] })
        }
    }
    , @($uniq)
}

Run-Part 'profiles' {
    $out = @()
    $la = $env:LOCALAPPDATA
    foreach ($b in @(@('Chrome', (Join-Path $la 'Google\Chrome\User Data')), @('Edge', (Join-Path $la 'Microsoft\Edge\User Data')))) {
        $base = $b[1]
        $ls = Jdict (Read-Json (Join-Path $base 'Local State')) 'profile'
        $ic = Jdict $ls 'info_cache'
        $lastUsed = Jget $ls 'last_used'
        foreach ($prof in (Ord-Sort @($ic.Keys))) {
            if (-not [IO.Directory]::Exists((Join-Path $base $prof))) { continue }
            $v = $ic[$prof]
            $t = Jget $v 'active_time'
            $last = ''
            try { if ($t) { $last = [DateTimeOffset]::FromUnixTimeSeconds([long][math]::Floor([double]$t)).ToLocalTime().ToString('yyyy-MM-dd') } } catch { $last = '' }
            $nm = Jget $v 'name'
            $out += [ordered]@{
                browser = $b[0]; profile = $prof; name = (Get-Short60 $(if ($nm) { [string]$nm } else { $prof }) 40)
                last = $last; current = ($prof -ceq $lastUsed); count = $ic.Count
            }
        }
    }
    , @($out)
}

# ================= certificates (compared with the cached authroot thumbprints) =================
$sec['certThumbs'] = $null
Run-Part 'certs' {
    $f = { param($path) @(Get-ChildItem $path | ForEach-Object { [ordered]@{ t = ([string]$_.Thumbprint).ToLowerInvariant(); s = [string]$_.Subject; e = (D $_.NotAfter) } }) }
    $lm = @(& $f 'Cert:\LocalMachine\Root')
    $cu = @(& $f 'Cert:\CurrentUser\Root')
    $ref = $null
    $cache = Join-Path $env:TEMP 'digital-checkup\cache\authroot.json'
    try {
        if ([IO.File]::Exists($cache)) {
            $j = $ser.DeserializeObject([IO.File]::ReadAllText($cache, [Text.Encoding]::UTF8))
            $set = New-Object 'System.Collections.Generic.HashSet[string]'
            foreach ($x in @($j)) { [void]$set.Add(([string]$x).ToLowerInvariant()) }
            if ($set.Count -gt 0) { $ref = $set }
        }
    } catch { $ref = $null }
    if ($null -ne $ref) {
        $res = [ordered]@{}
        $res['ref'] = $ref.Count
        foreach ($pair in @(@('lm', $lm), @('cu', $cu))) {
            $list = @()
            foreach ($c in $pair[1]) {
                if (-not $ref.Contains($c.t)) { $c['unk'] = $true; $list += $c }
            }
            $res[$pair[0]] = @($list)
            $res[$pair[0] + 'n'] = $pair[1].Count
        }
        $o = [ordered]@{ lm = $res['lm']; cu = $res['cu']; ref = $res['ref']; lmn = $res['lmn']; cun = $res['cun'] }
        $o
    } else {
        # no cached Microsoft list yet (cold start): hand over every cert; the page compares them with /api/public/authroot.json (judge/security.js)
        [ordered]@{ lm = @(); cu = @(); ref = $null; lmn = $lm.Count; cun = $cu.Count; all = [ordered]@{ lm = @($lm); cu = @($cu) } }
    }
}

# ================= Windows protection parts =================
Run-Part 'av' {
    $r = [ordered]@{}
    try {
        $m = @(Invoke-Bg 'Get-MpComputerStatus')[0]
        $r.defender = [ordered]@{
            serviceEnabled = [bool]$m.AMServiceEnabled; antivirusEnabled = [bool]$m.AntivirusEnabled
            realtime = [bool]$m.RealTimeProtectionEnabled; sigUpdated = (D $m.AntivirusSignatureLastUpdated)
            quickScan = (D $m.QuickScanEndTime); fullScan = (D $m.FullScanEndTime); tamper = [bool]$m.IsTamperProtected
        }
    } catch { $r.defenderErr = ($_.Exception.Message -replace '\s+', ' ') }
    try {
        $r.products = @(Invoke-Bg 'Get-CimInstance -Namespace root\SecurityCenter2 -ClassName AntivirusProduct' | ForEach-Object {
            $st = [int]$_.productState
            [ordered]@{ name = $_.displayName; on = ((($st -shr 12) -band 0xF) -eq 1); upToDate = ((($st -shr 4) -band 0xF) -eq 0) }
        })
    } catch { $r.productsErr = 1 }
    $r
}
$fwProfiles = $null
$FwCode = 'Get-NetFirewallProfile | ForEach-Object { [pscustomobject]@{ Name = [string]$_.Name; On = ([string]$_.Enabled -eq ''True''); Off = (-not $_.Enabled) } }'
Run-Part 'fw' {
    $script:fwProfiles = @(Invoke-Bg $FwCode)
    , @($script:fwProfiles | ForEach-Object { [ordered]@{ name = $_.Name; on = $_.On } })
}
Run-Part 'hotfix' {
    $v = Wait-Bg $bgHot
    [ordered]@{ last = $(if ($v.Count -and $v[0]) { [string]$v[0] } else { $null }) }
}
Run-Part 'wupause' {
    $v = Get-ItemProperty -Path 'HKLM:\SOFTWARE\Microsoft\WindowsUpdate\UX\Settings'
    [ordered]@{ qualityEnd = $v.PauseQualityUpdatesEndTime; featureEnd = $v.PauseFeatureUpdatesEndTime; allEnd = $v.PauseUpdatesExpiryTime }
}
Run-Part 'bitlocker' {
    $sd = $env:SystemDrive
    $r = [ordered]@{ drive = $sd }
    try {
        $b = Wait-Bg $bgBl
        $r.status = [string]$b[0]; $r.protection = [string]$b[1]
    } catch { $r.err = ($_.Exception.Message -replace '\s+', ' ') }
    try { $r.edition = [string](Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion').EditionID } catch { }
    if ($isAdmin) { try { $t = @(Invoke-Bg '$t = Get-Tpm; [pscustomobject]@{ P = [bool]$t.TpmPresent; R = [bool]$t.TpmReady }')[0]; $r.tpmPresent = $t.P; $r.tpmReady = $t.R } catch { } }
    try {
        $w = Wait-Bg $bgTpm
        if ($w.Count -and $w[0]) { $r.tpmVer = ([string]$w[0] -split ',')[0].Trim() }
    } catch { }
    if (-not $r.Contains('tpmPresent')) {
        try {
            $d = @(Invoke-Bg 'Get-PnpDevice -Class SecurityDevices | Where-Object { $_.InstanceId -match ''MSFT0101|PNP0C31'' } | ForEach-Object { [pscustomobject]@{ Status = [string]$_.Status; FriendlyName = [string]$_.FriendlyName } }')
            $r.tpmPresent = [bool]$d; $r.tpmReady = [bool]($d | Where-Object { $_.Status -eq 'OK' })
            $m = [regex]::Match(($d | Select-Object -First 1).FriendlyName, '(\d\.\d)'); if ($m.Success) { $r.tpmVer = $m.Groups[1].Value }
        } catch { }
    }
    $r.uefi = [bool](Test-Path 'HKLM:\SYSTEM\CurrentControlSet\Control\SecureBoot\State')
    $r
}
Run-Part 'laptop' {
    $c = @((Invoke-Bg 'Get-CimInstance Win32_SystemEnclosure' | Select-Object -First 1).ChassisTypes)
    $bat = $false
    try { $bat = [bool]@(Invoke-Bg 'Get-CimInstance Win32_Battery').Count } catch { }
    [ordered]@{ chassis = $c; battery = $bat }
}
Run-Part 'secureboot' { try { [ordered]@{ on = [bool](Confirm-SecureBootUEFI) } } catch { [ordered]@{ err = ($_.Exception.Message -replace '\s+', ' ') } } }
Run-Part 'dg' {
    $d = @(Invoke-Bg 'Get-CimInstance -Namespace root\Microsoft\Windows\DeviceGuard -ClassName Win32_DeviceGuard')[0]
    [ordered]@{ running = @($d.SecurityServicesRunning); configured = @($d.SecurityServicesConfigured) }
}
Run-Part 'smb' {
    $r = [ordered]@{}
    try { $r.smb1 = [bool]@(Invoke-Bg '[bool](Get-SmbServerConfiguration).EnableSMB1Protocol')[0] } catch { $r.smb1Err = ($_.Exception.Message -replace '\s+', ' ') }
    $r
}
Run-Part 'shares' {
    $all = @(Invoke-Bg @'
foreach ($s in @(Get-SmbShare | Where-Object { $_.Name -notmatch '\$$' -and -not $_.Special })) {
    $acc = @()
    try { $acc = @(Get-SmbShareAccess -Name $s.Name | ForEach-Object { [ordered]@{ who = [string]$_.AccountName; right = [string]$_.AccessRight; type = [string]$_.AccessControlType } }) } catch { }
    [ordered]@{ name = [string]$s.Name; acl = $acc }
}
'@)
    , @($all)
}

# ---- listening ports: only external yes/no is kept (no addresses) ----
function Test-IpLoopbackOrTailscale([string]$a) {
    $a = ($a -split '%')[0]
    $ip = $null
    if (-not [Net.IPAddress]::TryParse($a, [ref]$ip)) { return $false }
    if ([Net.IPAddress]::IsLoopback($ip)) { return $true }
    $b = $ip.GetAddressBytes()
    if ($b.Length -eq 4) { return ($b[0] -eq 100 -and ($b[1] -band 0xC0) -eq 64) }
    # fd7a:115c:a1e0::/48
    return ($b[0] -eq 0xFD -and $b[1] -eq 0x7A -and $b[2] -eq 0x11 -and $b[3] -eq 0x5C -and $b[4] -eq 0xA1 -and $b[5] -eq 0xE0)
}
Run-Part 'extPorts' {
    $pm = @{}
    Get-Process | ForEach-Object { $pm[[int]$_.Id] = $_.ProcessName }
    $seenP = @{}
    foreach ($c in @(Invoke-Bg 'Get-NetTCPConnection -State Listen | ForEach-Object { [pscustomobject]@{ LocalAddress = [string]$_.LocalAddress; LocalPort = [int]$_.LocalPort; OwningProcess = [int]$_.OwningProcess } }')) {
        if (Test-IpLoopbackOrTailscale ([string]$c.LocalAddress)) { continue }
        $proc = [string]$pm[[int]$c.OwningProcess]
        $seenP[[string]::Format('{0:D6}|{1}', [int]$c.LocalPort, $proc)] = @([int]$c.LocalPort, $proc)
    }
    $keys = Ord-Sort @($seenP.Keys)
    $out = @()
    foreach ($k in $keys) { $out += [ordered]@{ port = $seenP[$k][0]; proc = $seenP[$k][1] } }
    , @($out)
}
Run-Part 'fw445' {
    $rules = @()
    foreach ($k in @('HKLM:\SYSTEM\CurrentControlSet\Services\SharedAccess\Parameters\FirewallPolicy\FirewallRules',
                     'HKLM:\SOFTWARE\Policies\Microsoft\WindowsFirewall\FirewallRules')) {
        if (-not (Test-Path $k)) { continue }
        $pol = $k -like '*Policies*'
        foreach ($n in (Get-ItemProperty $k).PSObject.Properties) {
            if ($n.Name -like 'PS*') { continue }
            $v = [string]$n.Value + '|'
            if ($v -match '\|Dir=In\|' -and $v -match '\|Action=Allow\|' -and $v -match '\|Active=TRUE\|' -and
                $v -match '\|Protocol=6\|' -and $v -match '\|LPort=445\|') {
                $pr = @([regex]::Matches($v, '\|Profile=(\w+)') | ForEach-Object { $_.Groups[1].Value })
                $rules += [ordered]@{ name = [string]$n.Name; prof = $pr; policy = $pol }
            }
        }
    }
    $fp = $script:fwProfiles
    if ($null -eq $fp) { $fp = @(Invoke-Bg $FwCode) }
    [ordered]@{
        rules = @($rules)
        nets  = @(Invoke-Bg 'Get-NetConnectionProfile | ForEach-Object { [string]$_.NetworkCategory }')
        fwoff = @($fp | Where-Object { $_.Off } | ForEach-Object { [string]$_.Name })
    }
}

# ---- DNS: private IPs become a label (router / this PC); public IPs stay ----
$DnsPublic = @{
    '8.8.8.8' = 'Google'; '8.8.4.4' = 'Google'; '2001:4860:4860::8888' = 'Google'; '2001:4860:4860::8844' = 'Google'
    '1.1.1.1' = 'Cloudflare'; '1.0.0.1' = 'Cloudflare'; '2606:4700:4700::1111' = 'Cloudflare'; '2606:4700:4700::1001' = 'Cloudflare'
    '9.9.9.9' = 'Quad9'; '149.112.112.112' = 'Quad9'; '2620:fe::fe' = 'Quad9'; '2620:fe::9' = 'Quad9'
    '208.67.222.222' = 'OpenDNS'; '208.67.220.220' = 'OpenDNS'; '94.140.14.14' = 'AdGuard'; '94.140.15.15' = 'AdGuard'
    '100.100.100.100' = 'Tailscale'
}
$LblRouter = 'ルーター'
$LblThisPc = 'この PC'
$LblUnknown = '不明'
function Get-DnsLabel([string]$s) {
    $s = ($s -split '%')[0]
    if ($script:DnsPublic.ContainsKey($s)) { return , @($script:DnsPublic[$s], $true) }
    $ip = $null
    if (-not [Net.IPAddress]::TryParse($s, [ref]$ip)) { return , @($script:LblUnknown, $false) }
    if ([Net.IPAddress]::IsLoopback($ip)) { return , @($script:LblThisPc, $true) }
    $b = $ip.GetAddressBytes()
    $priv = $false
    if ($b.Length -eq 4) {
        $priv = ($b[0] -eq 0) -or ($b[0] -eq 10) -or ($b[0] -eq 127) -or ($b[0] -eq 169 -and $b[1] -eq 254) -or
                ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31) -or ($b[0] -eq 192 -and $b[1] -eq 168) -or
                ($b[0] -eq 192 -and $b[1] -eq 0 -and $b[2] -eq 0) -or ($b[0] -eq 192 -and $b[1] -eq 0 -and $b[2] -eq 2) -or
                ($b[0] -eq 198 -and ($b[1] -eq 18 -or $b[1] -eq 19)) -or ($b[0] -eq 198 -and $b[1] -eq 51 -and $b[2] -eq 100) -or
                ($b[0] -eq 203 -and $b[1] -eq 0 -and $b[2] -eq 113) -or ($b[0] -ge 240)
    } else {
        $priv = (($b[0] -band 0xFE) -eq 0xFC) -or ($b[0] -eq 0xFE -and ($b[1] -band 0xC0) -eq 0x80) -or ($b[0] -eq 0x20 -and $b[1] -eq 0x01 -and $b[2] -eq 0x0D -and $b[3] -eq 0xB8)
    }
    if ($priv) { return , @($script:LblRouter, $true) }
    return , @($s, $false)
}
Run-Part 'dns' {
    $out = @()
    foreach ($a in @(Invoke-Bg 'Get-DnsClientServerAddress | Where-Object { $_.ServerAddresses.Count -gt 0 } | ForEach-Object { [pscustomobject]@{ InterfaceAlias = [string]$_.InterfaceAlias; ServerAddresses = @($_.ServerAddresses | ForEach-Object { [string]$_ }) } }')) {
        $sv = @($a.ServerAddresses | Where-Object { $l = ([string]$_).ToLowerInvariant(); -not ($l.StartsWith('fec0:') -or $l.StartsWith('fe80:') -or $l.StartsWith('::')) })
        if ($sv.Count -gt 0) {
            $labels = @()
            foreach ($x in $sv) { $labels += , (Get-DnsLabel ([string]$x)) }
            $out += [ordered]@{ alias = [string]$a.InterfaceAlias; labels = $labels }
        }
    }
    , @($out)
}
Run-Part 'winhttp' {
    $lines = @((Get-NetshText @('winhttp', 'show', 'proxy')) -split "\n")
    if ($lines.Count -gt 0 -and $lines[$lines.Count - 1] -eq '') { $lines = $lines[0..($lines.Count - 2)] }
    ($lines -join "`n")
}
Run-Part 'accounts' {
    $r = [ordered]@{}
    try { $r.guest = [bool]@(Invoke-Bg 'Get-LocalUser -Name Guest')[0].Enabled } catch { $r.guestErr = 1 }
    try { $r.noPass = @(Invoke-Bg 'Get-LocalUser' | Where-Object { $_.Enabled -and -not $_.PasswordRequired -and $_.Name -ne 'Guest' } | ForEach-Object { [string]$_.Name }) } catch { $r.noPassErr = 1 }
    try { $r.admins = @(Invoke-Bg "Get-LocalGroupMember -SID 'S-1-5-32-544' -ErrorAction SilentlyContinue").Count } catch { $r.adminsErr = 1 }
    $r
}

# ================= Wi-Fi (netsh without key=clear) =================
Run-Part 'wifi' {
    $iface = Get-NetshText @('wlan', 'show', 'interfaces')
    $cur = @()
    $pState = '(?m)^\s*(?:State|' + '状態' + ')\s*:\s*(.+?)\s*$'
    $pAuth = '(?m)^\s*(?:Authentication|' + '認証' + ')\s*:\s*(.+?)\s*$'
    $pCiph = '(?m)^\s*(?:Cipher|' + '暗号' + ')\s*:\s*(.+?)\s*$'
    $okState = '^(connected|' + '接続されました' + ')$'
    foreach ($blk in ($iface -split '\n\s*\n')) {
        $st = ''; $ssid = ''; $au = ''; $ci = ''
        $m = [regex]::Match($blk, $pState); if ($m.Success) { $st = $m.Groups[1].Value }
        $m = [regex]::Match($blk, '(?m)^\s*(?:SSID)\s*:\s*(.+?)\s*$'); if ($m.Success) { $ssid = $m.Groups[1].Value }
        $m = [regex]::Match($blk, $pAuth); if ($m.Success) { $au = $m.Groups[1].Value }
        $m = [regex]::Match($blk, $pCiph); if ($m.Success) { $ci = $m.Groups[1].Value }
        if ($st -and ($st -match $okState) -and $ssid) { $cur += [ordered]@{ ssid = $ssid; auth = $au; cipher = $ci } }
    }
    $hasIface = [regex]::IsMatch($iface, '(?m)^\s*(?:Name|' + '名前' + ')\s*:')
    $pProf = '^\s*(?:All User Profile|' + 'ユーザー' + ' ' +
        'プロファイル' + '|' +
        'すべての' + 'ユーザー' + ' ' +
        'プロファイル' + ')\s*:\s*(.+?)\s*$'
    $names = @()
    foreach ($l in ((Get-NetshText @('wlan', 'show', 'profiles')) -split '\n')) {
        $m = [regex]::Match($l, $pProf); if ($m.Success) { $names += $m.Groups[1].Value }
    }
    $saved = @()
    foreach ($n in $names) {
        if ($script:swAll.ElapsedMilliseconds -gt $script:BgBudgetMs) { $script:errs['wifiProfiles'] = 'timeout'; break }   # netsh waits up to 20 s per call
        $p = Get-NetshText @('wlan', 'show', 'profile', ('name=' + $n))   # no key=clear: the key is never read
        $auth = ''; $ciph = ''
        $m = [regex]::Match($p, $pAuth); if ($m.Success) { $auth = $m.Groups[1].Value }
        $m = [regex]::Match($p, $pCiph); if ($m.Success) { $ciph = $m.Groups[1].Value }
        $saved += [ordered]@{ ssid = $n; auth = $auth; cipher = $ciph }
    }
    [ordered]@{ cur = @($cur); hasIface = $hasIface; saved = @($saved) }
}

# ================= autostart =================
$lblReg = 'レジストリ'
$lblStartup = 'スタートアップ フォルダ'
$lblTask = '予約タスク'
$RiskyRe = [regex]::new('\\(?:Temp|Downloads|Public)\\|\\Users\\Public\\|\\AppData\\Local\\Temp\\', 'IgnoreCase')
$ExtRe = [regex]::new('^(.*?\.(?:exe|bat|cmd|ps1|vbs|js|com|scr|msi))(?:\b|$)', 'IgnoreCase')
function Get-ExeOf([string]$cmd) {
    $s = [Environment]::ExpandEnvironmentVariables($cmd.Trim())
    if ($s.StartsWith('"')) {
        $e = $s.IndexOf('"', 1)
        if ($e -gt 0) { return $s.Substring(1, $e - 1) } else { return $s.Substring(1) }
    }
    $m = $script:ExtRe.Match($s)
    if ($m.Success) { return $m.Groups[1].Value }
    return ($s -split ' ')[0]
}
Run-Part 'autostart' {
    $dis = @{}
    $base = 'Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved'
    foreach ($root in @($HKCU, $HKLM)) {
        foreach ($sub in @('Run', 'Run32', 'StartupFolder')) {
            foreach ($nv in (RegValues $root ($base + '\' + $sub))) {
                $v = $nv[1]
                if ($v -is [byte[]] -and $v.Length -gt 0 -and ($v[0] -band 1)) { $dis[([string]$nv[0]).ToLowerInvariant()] = $true }
            }
        }
    }
    $entries = @()
    $rk = @(
        @($HKLM, 'SOFTWARE\Microsoft\Windows\CurrentVersion\Run', 'Run'),
        @($HKLM, 'SOFTWARE\Microsoft\Windows\CurrentVersion\RunOnce', 'RunOnce'),
        @($HKLM, 'SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\Run', 'Run'),
        @($HKCU, 'Software\Microsoft\Windows\CurrentVersion\Run', 'Run'),
        @($HKCU, 'Software\Microsoft\Windows\CurrentVersion\RunOnce', 'RunOnce'))
    foreach ($r in $rk) {
        foreach ($nv in (RegValues $r[0] $r[1])) {
            $v = $nv[1]
            if ($v -is [string] -and $v.Trim() -and -not $dis.ContainsKey(([string]$nv[0]).ToLowerInvariant())) {
                $entries += @{ name = [string]$nv[0]; cmd = $v; src = ($script:lblReg + ' ' + $r[2]) }
            }
        }
    }
    # startup folders
    try {
        $ws = New-Object -ComObject WScript.Shell
        foreach ($d in @([Environment]::GetFolderPath('Startup'), [Environment]::GetFolderPath('CommonStartup'))) {
            if ($d -and (Test-Path -LiteralPath $d)) {
                foreach ($f in @(Get-ChildItem -LiteralPath $d -File | Where-Object { $_.Name -ne 'desktop.ini' })) {
                    $t = $f.FullName
                    if ($f.Extension -eq '.lnk') { try { $t = $ws.CreateShortcut($f.FullName).TargetPath } catch { } }
                    $entries += @{ name = $f.BaseName; cmd = [string]$t; src = $script:lblStartup }
                }
            }
        }
    } catch { $script:errs['startup'] = (Get-Short $_.Exception.Message) }
    # scheduled tasks (non-Microsoft, enabled)
    try {
        foreach ($t in @(Invoke-Bg 'Get-ScheduledTask | Where-Object { $_.TaskPath -notlike ''\Microsoft\*'' -and [string]$_.State -ne ''Disabled'' } | ForEach-Object { [pscustomobject]@{ TaskName = [string]$_.TaskName; Actions = @($_.Actions | ForEach-Object { [pscustomobject]@{ Execute = [string]$_.Execute; Arguments = [string]$_.Arguments } }) } }')) {
            $a = @($t.Actions | Where-Object { $_.Execute } | Select-Object -First 1)
            if ($a.Count) { $entries += @{ name = [string]$t.TaskName; cmd = ([string]$a[0].Execute + ' ' + [string]$a[0].Arguments).Trim(); src = $script:lblTask } }
        }
    } catch { $script:errs['tasks'] = (Get-Short $_.Exception.Message) }

    $risky = @{}
    foreach ($e in $entries) {
        $e['exe'] = Get-ExeOf $e['cmd']
        $e['risky'] = $false
        if ($e['exe'] -and $RiskyRe.IsMatch($e['exe']) -and (Test-Path -LiteralPath $e['exe'] -ErrorAction SilentlyContinue)) { $e['risky'] = $true; $risky[$e['exe']] = $true }
    }
    $sig = @{}
    # signature checks can wait on CryptSvc / revocation lookups: one time-limited run for all files
    $sorted = Ord-Sort @($risky.Keys)   # returns the array as one object
    $paths = [string[]]@($sorted | Select-Object -First 40)
    if ($paths.Count) {
        try {
            foreach ($x in @(Invoke-Bg 'foreach ($p in $a) { $st = ''Error''; try { $st = [string](Get-AuthenticodeSignature -LiteralPath $p).Status } catch { }; [pscustomobject]@{ P = $p; S = $st } }' 60000 (, $paths))) {
                $sig[[string]$x.P] = [string]$x.S
            }
        } catch { $script:errs['sig'] = (Get-Short $_.Exception.Message) }   # not checked: shown as unknown, not as bad
    }
    $out = @()
    foreach ($e in $entries) {
        $exe = [string]$e['exe']
        $file = ''
        try { $file = [IO.Path]::GetFileName($exe) } catch { $file = '' }
        if (-not $file) { $file = Get-Short60 $exe 40 }
        $out += [ordered]@{
            name = ($e['name'] -replace '-S-1-5-21-[\d-]+$', ''); src = $e['src']; file = $file
            risky = [bool]$e['risky']; sig = $(if ($e['risky']) { $sig[$exe] } else { $null })
        }
    }
    , @($out)
}

$sec['admin'] = $isAdmin
$sec['errors'] = $errs
$sec['ok'] = $true
$secs = [int]$swAll.Elapsed.TotalSeconds
if ($env:DC_SEC_TIMING -eq '1') { $sec['timingMs'] = $tm }
$sec['summary'] = 'secs=' + $secs + ';errors=' + $errs.Count
$sec
