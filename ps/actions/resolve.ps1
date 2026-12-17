# resolve.ps1 - (kind, ref) -> a frozen "sub plan". ASCII only (texts come from messages.ps1: Get-DcT).
# The page sends only {kind, ref}. This file rebuilds the exact operation from:
#   facts PowerShell collected (State.Facts), the handle table (State.Handles), the session memory, and the fixed tables in allowlist.ps1.
# It NEVER takes argv, paths, URIs, registry keys or package ids from the page. Failures throw a short code:
#   bad-request | unknown-kind | bad-ref | unknown-ref | not-allowed | no-target
# A sub plan is a hashtable: kind, id, title, line, items[], cmds[] (display, scrubbed), warn[], backup, needAdmin, ... + the frozen data used by run.ps1.

function Get-DcWingetArgv {
    param([string]$Op, $Row, [bool]$Pin = $false)
    switch ($Op) {
        'upgrade' {
            $a = @('winget', 'upgrade', '--id', $Row.id, '--exact')
            if ($Row.src -ne 'winget') { $a += @('--source', $Row.src) }
            return @($a + @('--silent', '--accept-source-agreements', '--accept-package-agreements'))
        }
        'uninstall' {
            $a = @('winget', 'uninstall', '--id', $Row.id, '--exact')
            if ($Pin -and $Row.ver -and ($Row.ver -cmatch $global:DcRe.WingetVer)) { $a += @('--version', $Row.ver) }
            if ($Row.src -ne 'winget') { $a += @('--source', $Row.src) }
            return @($a + @('--silent', '--accept-source-agreements'))
        }
        'install' {
            return @('winget', 'install', '--id', $Row.id, '--exact', '--silent', '--accept-source-agreements', '--accept-package-agreements')
        }
    }
    throw 'bad-request'
}

# is this winget id a token in a result table of the background `winget search` (State.WgList = [{q, rc, text}])?
function Test-DcWgSearchHas {
    param($State, [string]$Id)
    if ($Id -cnotmatch $global:DcRe.WingetId -or -not $State.ContainsKey('WgList') -or $null -eq $State.WgList) { return $false }
    foreach ($e in $State.WgList.ToArray()) {
        foreach ($line in (([string]$e.text) -split "`n")) {
            foreach ($tok in ($line -split '\s+')) { if ($tok -ceq $Id) { return $true } }
        }
    }
    return $false
}

function Get-DcListCount {
    param($State, [string]$Id)
    $rows = Get-DcWingetRows $State 'list'
    if ($null -eq $rows) { return 0 }
    $n = 0
    foreach ($r in $rows) { if ([string](Get-DcD $r 'id') -ceq $Id) { $n++ } }
    return $n
}

# uninstall facts, parsed once per request
function Get-DcUninstEntries {
    param($State)
    $j = $State.Facts['uninstall']
    if ($null -ne $script:DcUF -and [object]::ReferenceEquals($script:DcUFJson, $j)) { return $script:DcUF }
    $o = Get-DcFactObj $State 'uninstall'
    $script:DcUF = @(Get-DcD $o 'entries')
    $script:DcUFJson = $j
    return $script:DcUF
}

# uninstall entries that look like the winget row (name + version) -> handle infos (validated through the handle table)
function Find-DcEntriesForRow {
    param($State, $Row)
    $want = (Get-DcAppName $Row.name).ToLowerInvariant()
    $out = New-Object System.Collections.ArrayList
    if ($want.Length -lt 2) { return @() }
    foreach ($e in @(Get-DcUninstEntries $State)) {
        $v = Get-DcD $e 'values'
        $dn = ([string](Get-DcD $v 'DisplayName')).Trim().ToLowerInvariant()
        if ($dn -eq '' -or -not ($dn -eq $want -or $dn.StartsWith($want))) { continue }
        $sc = [string](Get-DcD $v 'SystemComponent'); if ($sc -ne '0' -and $sc -ne '') { continue }
        $dv = ([string](Get-DcD $v 'DisplayVersion')).Trim()
        if ($Row.ver -and $dv -ne '' -and $dv -ne $Row.ver) { continue }
        $K = Get-DcHandleInfo $State ([string](Get-DcD $e 'handle'))
        if ($null -ne $K) { [void]$out.Add($K) }
    }
    return @($out.ToArray())
}

function New-DcSub {
    param([string]$Kind, [string]$Id)
    return @{ kind = $Kind; id = $Id; title = ''; line = ''; items = @(); cmds = @(); warn = @(); backup = $null; needAdmin = $false; blocked = ''; data = @{} }
}

function Resolve-DcRefList {
    param([string]$Kind, $Ref)
    # -> string[] of refs, validated against the grammar of THIS kind (a ref of another kind is rejected)
    $list = @()
    if ($Ref -is [string]) { $list = @($Ref) }
    elseif ($Ref -is [System.Collections.IEnumerable] -and $Ref -isnot [System.Collections.IDictionary]) { $list = @($Ref) }
    else { throw 'bad-ref' }
    if ($list.Count -lt 1 -or $list.Count -gt 600) { throw 'bad-ref' }
    if ($list.Count -gt 1 -and $global:DcMultiRef -cnotcontains $Kind) { throw 'bad-ref' }
    if (-not $global:DcRefRe.ContainsKey($Kind)) { throw 'unknown-kind' }
    $seen = @{}
    $out = New-Object System.Collections.ArrayList
    $i = 0
    foreach ($r in $list) {
        if ($r -isnot [string] -or $r.Length -gt 200) { throw 'bad-ref' }
        $re = $global:DcRefRe[$Kind]
        # winget_uninstall: [wl3|wu3, k5, k6, ...] (the row first, then the registry handles of the same app)
        if ($Kind -eq 'winget_uninstall' -and $i -gt 0) { $re = '\Ak[0-9]{1,6}\z' }
        if ($r -cnotmatch $re) { throw 'bad-ref' }
        if (-not $seen.ContainsKey($r)) { $seen[$r] = $true; [void]$out.Add($r) }
        $i++
    }
    return @($out.ToArray())
}

function Resolve-DcSub {
    param($State, [string]$Kind, $Ref, [string]$Id = '')
    if ($Kind -isnot [string] -or $Kind -cnotmatch '\A[a-z_]{1,24}\z' -or -not $global:DcRefRe.ContainsKey($Kind)) { throw 'unknown-kind' }
    $refs = @(Resolve-DcRefList $Kind $Ref)
    $sub = New-DcSub $Kind $Id
    switch ($Kind) {

        { $_ -in @('winget_upgrade', 'winget_reinstall', 'winget_uninstall') } {
            $row = Get-DcWingetRow $State $refs[0]
            if ($null -eq $row) { throw 'unknown-ref' }
            $sub.data.row = $row
            if ($Kind -eq 'winget_upgrade') {
                if ([string]::IsNullOrEmpty($row.avail)) { throw 'unknown-ref' }
                $t = Get-DcTextUpgrade $row
                $sub.title = $t.title; $sub.line = $t.line
                $sub.data.argvs = @(, (Get-DcWingetArgv 'upgrade' $row))
                $sub.data.matchId = $row.id; $sub.data.avail = $row.avail; $sub.data.app = (Get-DcAppName $row.name)
            }
            elseif ($Kind -eq 'winget_reinstall') {
                if ([string]::IsNullOrEmpty($row.avail) -or $row.table -ne 'u') { throw 'unknown-ref' }
                $need = $State.NeedReinstall[$row.id]
                if ($null -eq $need -or [string]$need -cne $row.avail) { throw 'not-allowed' }   # only apps whose last in-place update failed with 0x8E
                $t = Get-DcTextReinstall $row
                $sub.title = $t.title; $sub.line = $t.line
                $pin = ((Get-DcListCount $State $row.id) -gt 1)
                $ins = @(Get-DcWingetArgv 'install' $row)
                if ($row.src -ne 'winget') { $ins = @($ins[0..4]) + @('--source', $row.src) + @($ins[5..($ins.Count - 1)]) }
                $sub.data.argvs = @(@(Get-DcWingetArgv 'uninstall' $row $pin), $ins)
            }
            else {
                $t = Get-DcTextUninstall $row
                $sub.title = $t.title; $sub.line = $t.line
                $pin = ((Get-DcListCount $State $row.id) -gt 1)
                $sub.data.argvs = @(, (Get-DcWingetArgv 'uninstall' $row $pin))
                $sub.data.matchId = $row.id; $sub.data.app = (Get-DcAppName $row.name)
                # registry keys of the same app: given handles (validated) or found by name+version
                $keys = New-Object System.Collections.ArrayList
                for ($i = 1; $i -lt $refs.Count; $i++) { $K = Get-DcHandleInfo $State $refs[$i]; if ($null -eq $K) { throw 'unknown-ref' }; [void]$keys.Add($K) }
                if ($keys.Count -eq 0) { foreach ($K in @(Find-DcEntriesForRow $State $row)) { [void]$keys.Add($K) } }
                $sub.data.keys = @($keys.ToArray())
            }
            $sub.data.argvs = @($sub.data.argvs | ForEach-Object { , @($_) })
            # user-scope packages (HKCU entry of the same app) cannot be changed by an elevated winget: say so up front
            if ($State.IsAdmin -and $Kind -ne 'winget_install') {
                $hk = @(Find-DcEntriesForRow $State $row | Where-Object { $_.hive -eq 'HKCU' })
                if ($hk.Count -gt 0) { $sub.warn += $global:DcTextUserScope; $sub.data.userScope = $true }
            }
        }

        'winget_swap' {
            # only after winget refused the in-place install of this id in this session (run.ps1 sets State.NoInstall)
            $wid = $refs[0].Substring(4)
            if (-not (Test-DcWgSearchHas $State $wid)) { throw 'unknown-ref' }
            if (-not $State.ContainsKey('NoInstall') -or -not $State.NoInstall.ContainsKey($wid)) { throw 'not-allowed' }
            $row = @{ id = $wid; src = 'winget' }
            $sub.data.argvs = @(@(Get-DcWingetArgv 'uninstall' $row), @(Get-DcWingetArgv 'install' $row))
            $sub.title = (Get-DcT 'swap_title' $wid)
            $sub.line = (Get-DcT 'swap_line' $wid)
            $sub.warn += (Get-DcT 'swap_warn')
        }

        'winget_install' {
            $r = $refs[0]
            $ids = @()
            if ($r.StartsWith('ins:')) {
                $allowed = @(Get-DcInstallIds $State)
                foreach ($p in $r.Substring(4).Split('+')) {
                    if ($allowed -cnotcontains $p) { throw 'unknown-ref' }
                    $ids += $p
                }
            } else {
                $wid = $r.Substring(4)
                if (-not (Test-DcWgSearchHas $State $wid)) { throw 'unknown-ref' }   # only ids PowerShell itself got from `winget search`
                $ids = @($wid)
                $sub.data.wgiId = $wid   # remembered if winget refuses the in-place install
            }
            if ($ids.Count -lt 1) { throw 'unknown-ref' }
            $sub.data.argvs = @($ids | ForEach-Object { , @(Get-DcWingetArgv 'install' @{ id = $_ }) })
            if ($sub.data.wgiId) {
                $sub.title = (Get-DcT 'wgi_title' $sub.data.wgiId)
                $sub.line = (Get-DcT 'wgi_line' $sub.data.wgiId)
                $sub.warn += (Get-DcT 'wgi_note')
            } else {
                $sub.title = (Get-DcT 'install_title' ($ids -join ', '))
                $sub.line = (Get-DcT 'install_line' ($ids -join ([string][char]0x3001)))
            }
        }

        'wsl_update' {
            $sub.data.argvs = @(, @('wsl', '--update'))
            $sub.title = 'WSL'
            $sub.line = (Get-DcT 'wsl_line')
        }

        'msi_uninstall' {
            $vs = Get-DcFactObj $State 'uninstall'
            $depsAll = Get-DcD $vs 'dependents'
            $codes = Get-DcD $vs 'vsProductCodes'
            $vsSet = $null
            if ($null -ne $codes) { $vsSet = @($codes | ForEach-Object { ([string]$_).ToUpperInvariant() }) }
            $argvs = New-Object System.Collections.ArrayList
            $names = @()
            $msiexec = Join-Path (Get-DcSystem32) 'msiexec.exe'
            foreach ($h in $refs) {
                $K = Get-DcHandleInfo $State $h
                if ($null -eq $K -or $K.hive -ne 'HKLM' -or $K.sub -cnotmatch $global:DcRe.Guid) { throw 'unknown-ref' }
                $v = Read-DcUninstValues $K
                if ($null -eq $v) { continue }   # already gone
                $nm = ([string]$v['DisplayName'])
                $sc = [string]$v['SystemComponent']; $wi = [string]$v['WindowsInstaller']
                if (-not ($nm.Contains('.NET') -or $nm.Contains('Windows Desktop Runtime'))) { throw 'not-allowed' }
                if ($sc -eq '0' -or $sc -eq '' -or $wi -eq '0' -or $wi -eq '') { throw 'not-allowed' }   # hidden + MSI components only
                $g = $K.sub.ToUpperInvariant()
                $deps = Get-DcD $depsAll $g
                $held = $false
                if ($null -ne $deps) { foreach ($d in @($deps)) { if (([string]$d).StartsWith('VS.')) { $held = $true } } }
                if ($held -and ($null -eq $vsSet -or $vsSet -contains $g)) { throw 'not-allowed' }   # Visual Studio still owns it
                $a = @($msiexec, '/x', $K.sub)
                if ($held) { $a += 'IGNOREDEPENDENCIES=ALL' }
                $a += @('/passive', '/norestart')
                [void]$argvs.Add($a)
                $names += $nm
            }
            if ($argvs.Count -eq 0) { throw 'no-target' }
            $sub.data.argvs = @($argvs.ToArray())
            $sub.data.guids = @($refs | ForEach-Object { (Get-DcHandleInfo $State $_).sub })
            $sub.title = (Get-DcT 'msi_title')
            $sub.line = (Get-DcT 'msi_line' $argvs.Count)
            $sub.items = @($names)
        }

        'launch_uninstall' {
            $K = Get-DcHandleInfo $State $refs[0]
            if ($null -eq $K) { throw 'unknown-ref' }
            $v = Read-DcUninstValues $K
            if ($null -eq $v) { throw 'unknown-ref' }
            $sub.data.key = $K
            $cmd = Get-DcUninstallCmd $K
            $sub.data.cmd = $cmd
            $nm = ([string]$v['DisplayName']).Trim()
            $sub.title = $nm
            $sub.line = (Get-DcT 'launch_line' $nm)
            $sub.data.shown = if ($null -eq $cmd) { '' } elseif ($cmd -is [string]) { $cmd } else { ($cmd -join ' ') }
        }

        { $_ -in @('reg_remove', 'ghost_remove') } {
            $force = ($Kind -eq 'reg_remove')
            $keys = New-Object System.Collections.ArrayList
            $names = @()
            foreach ($h in $refs) {
                $K = Get-DcHandleInfo $State $h
                if ($null -eq $K) { throw 'unknown-ref' }
                $v = Read-DcUninstValues $K
                if ($null -eq $v) { continue }                                  # already gone
                if (-not $force -and $null -eq (Get-DcGhostReason $v)) { continue }   # ghost_remove: only what is STILL a leftover right now
                $K.name = ([string]$v['DisplayName']).Trim()
                [void]$keys.Add($K)
                $names += $K.name
            }
            if ($keys.Count -eq 0) { throw 'no-target' }
            $sub.data.keys = @($keys.ToArray())
            $sub.data.force = $force
            $sub.needAdmin = (@($keys | Where-Object { $_.hive -eq 'HKLM' }).Count -gt 0)
            $sub.title = if ($keys.Count -eq 1) { $names[0] } else { (Get-DcT 'ghost_title' $keys.Count) }
            $sub.line = if ($force) { (Get-DcT 'regrm_line' $names[0]) } else { (Get-DcT 'ghost_line' $keys.Count) }
            if ($keys.Count -gt 1) { $sub.items = @($names) }
            $sub.backup = @{ what = 'reg'; count = $keys.Count }
        }

        'open_settings' {
            $key = $refs[0].Substring(4)
            if (-not $global:DcSettings.ContainsKey($key)) { throw 'unknown-ref' }
            $sub.data.uri = $global:DcSettings[$key]
            $sub.title = $key
            $sub.line = (Get-DcT 'settings_line')
        }

        'open_tool' {
            $key = $refs[0].Substring(5)
            $tools = Get-DcTools
            if (-not $tools.Contains($key)) { throw 'unknown-ref' }
            $sub.data.argv = @($tools[$key])
            $sub.title = $key
            $sub.line = (Get-DcT 'tool_line' $key)
        }

        'open_ext' {
            $p = $refs[0].Split(':')
            $browser = $p[1]; $prof = $p[2]; $ext = ''
            if ($p[0] -eq 'ext') { $ext = $p[3] }
            if ($prof -cnotmatch $global:DcRe.Profile -or ($ext -ne '' -and $ext -cnotmatch $global:DcRe.ExtId)) { throw 'bad-ref' }
            $sec = Get-DcFactObj $State 'security'
            $store = ''
            $found = $false
            if ($ext -ne '') {
                foreach ($e in @(Get-DcD $sec 'extensions')) {
                    if ([string](Get-DcD $e 'browser') -ceq $browser -and [string](Get-DcD $e 'id') -ceq $ext) {
                        foreach ($pl in @(Get-DcD $e 'places')) { if ([string](Get-DcD $pl 'profile') -ceq $prof) { $found = $true; $store = [string](Get-DcD $e 'store') } }
                    }
                }
            } else {
                foreach ($e in @(Get-DcD $sec 'profiles')) { if ([string](Get-DcD $e 'browser') -ceq $browser -and [string](Get-DcD $e 'profile') -ceq $prof) { $found = $true } }
                if (-not $found) {   # profile of an extension that has no store page
                    foreach ($e in @(Get-DcD $sec 'extensions')) {
                        if ([string](Get-DcD $e 'browser') -ceq $browser) { foreach ($pl in @(Get-DcD $e 'places')) { if ([string](Get-DcD $pl 'profile') -ceq $prof) { $found = $true } } }
                    }
                }
            }
            if (-not $found) { throw 'unknown-ref' }
            $exe = Get-DcBrowserExe $browser
            $sub.data.browser = $browser; $sub.data.exe = $exe
            $argv = @($exe, ('--profile-directory=' + $prof))
            if ($ext -ne '') { $argv += $(if ($store -eq 'edge') { 'https://microsoftedge.microsoft.com/addons/detail/' + $ext } else { 'https://chromewebstore.google.com/detail/' + $ext }) }
            if (-not $exe) { $argv[0] = $browser }
            $sub.data.argv = @($argv)
            $sub.title = $browser
            $sub.line = (Get-DcT 'ext_line' $browser)
        }

        'open_url' {
            $rt = Get-DcFactObj $State 'router'
            $gw = [string](Get-DcD $rt 'gateway')
            if (-not $gw -or -not (Test-DcPrivateIp $gw)) { throw 'unknown-ref' }   # only a private gateway address PowerShell itself found
            $sub.data.url = 'http://' + $gw + '/'
            $sub.title = 'router'
            $sub.line = (Get-DcT 'url_line')
        }

        'fw_rules' {
            $op = if ($refs[0] -ceq 'fw:smb-close') { 'disable' } else { 'enable' }
            $names = @()
            if ($op -eq 'disable') {
                $sec = Get-DcFactObj $State 'security'
                $fw = Get-DcD $sec 'fw445'
                foreach ($r in @(Get-DcD $fw 'rules')) {
                    $n = [string](Get-DcD $r 'name')
                    if ($n -cmatch $global:DcRe.FwName -and -not (Get-DcD $r 'policy')) { $names += $n }   # only names PowerShell read itself (not Group Policy rules)
                }
            } else { $names = @('FPS-SMB-In-TCP') }
            if ($names.Count -eq 0) { throw 'no-target' }
            $sub.data.op = $op; $sub.data.names = @($names)
            $sub.needAdmin = $true
            $sub.title = if ($op -eq 'disable') { (Get-DcT 'fw_close_title') } else { (Get-DcT 'fw_open_title') }
            $sub.line = if ($op -eq 'disable') { (Get-DcT 'fw_close_line' $names.Count) } else { (Get-DcT 'fw_open_line') }
        }

        'profile_remove' {
            $p = $refs[0].Split(':')
            $browser = $p[1]; $prof = $p[2]
            if ($prof -cnotmatch $global:DcRe.Profile) { throw 'bad-ref' }
            $base = Get-DcBrowserData $browser
            if (-not $base) { throw 'not-allowed' }
            $sec = Get-DcFactObj $State 'security'
            $pname = $null; $cnt = 0
            foreach ($e in @(Get-DcD $sec 'profiles')) {
                if ([string](Get-DcD $e 'browser') -ceq $browser) {
                    $cnt++
                    if ([string](Get-DcD $e 'profile') -ceq $prof) { $pname = [string](Get-DcD $e 'name') }
                }
            }
            if ($null -eq $pname) { throw 'unknown-ref' }
            $sub.data.browser = $browser; $sub.data.profile = $prof; $sub.data.base = $base
            $sub.title = $pname
            $sub.line = (Get-DcT 'profile_line' @($browser, $pname))
            $sub.warn += (Get-DcT 'profile_close' $browser)
            $sub.backup = @{ what = 'localstate'; count = 1 }
        }

        default { throw 'unknown-kind' }
    }
    Add-DcSubCmds $State $sub
    return $sub
}

# the exact commands, shown to the user in the confirmation (scrubbed) and compared by the tests
function Add-DcSubCmds {
    param($State, $Sub)
    $c = New-Object System.Collections.ArrayList
    $d = $Sub.data
    switch ($Sub.kind) {
        { $_ -like 'winget_*' -or $_ -eq 'wsl_update' -or $_ -eq 'msi_uninstall' } { foreach ($a in $d.argvs) { [void]$c.Add((ConvertTo-DcCmdLine ([string[]]$a))) } }
        'launch_uninstall' { [void]$c.Add($(if ($d.shown) { $d.shown } else { '(none)' })) }
        { $_ -in @('reg_remove', 'ghost_remove') } { foreach ($K in $d.keys) { [void]$c.Add((ConvertTo-DcCmdLine ([string[]](Get-DcRegDeleteArgv $K)))) } }
        'open_settings' { [void]$c.Add('start ' + $d.uri) }
        'open_tool' { [void]$c.Add((ConvertTo-DcCmdLine ([string[]]$d.argv))) }
        'open_ext' { [void]$c.Add((ConvertTo-DcCmdLine ([string[]]$d.argv))) }
        'open_url' { [void]$c.Add('open ' + $d.url) }
        'fw_rules' {
            $verb = if ($d.op -eq 'enable') { 'Enable-NetFirewallRule' } else { 'Disable-NetFirewallRule' }
            [void]$c.Add($verb + ' -Name ' + ((@($d.names) | ForEach-Object { "'" + $_ + "'" }) -join ',') + ' -ErrorAction Stop')
        }
        'profile_remove' { [void]$c.Add('recycle ' + (Join-Path $d.base $d.profile) + ' ; edit ' + (Join-Path $d.base 'Local State')) }
    }
    $Sub.cmds = @($c | ForEach-Object { ConvertTo-DcScrubbed ([string]$_) })
    $Sub.cmdsRaw = @($c.ToArray())
}
