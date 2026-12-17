# api.ps1 - /api/plan, /api/backup, /api/exec, /api/run. ASCII only.
#   POST /api/plan   {kind, ref, id?}  |  {kind:"all", steps:[{kind,ref,id?}...]}
#        -> {planId, kind, title, line, items[], steps[{id,label,line,cmds[],warn[]}], warn[], backup:null|{what,count,ask}, needAdmin, adminOk, dry, open}
#   POST /api/backup {planId}          -> {files:[{name,mime,b64}]}   (built in memory from the live registry / Local State; the PAGE saves it)
#   POST /api/exec   {planId, backup?:bool} -> {run:"r1"}  (the plan is consumed: a second exec with the same planId is refused)
#   GET  /api/run?id=r1 | /api/run/r1   -> {state, steps[{id,label,state,msg}], summary, dry, recollect[]}
# Errors: {"error": code}. Codes: bad-request 400, unknown-kind 400, bad-ref 400, unknown-ref 404, no-target 404, not-allowed 403,
#         unknown-plan 404, backup-not-saved 409, busy 409.

$global:DcPlanTtlSec = 600
$global:DcMaxPlans = 50

function New-DcRandomHex {
    param([int]$Bytes = 16)
    $b = New-Object byte[] $Bytes
    $rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
    $rng.GetBytes($b); $rng.Dispose()
    return (($b | ForEach-Object { $_.ToString('x2') }) -join '')
}

function Get-DcErrorStatus {
    param([string]$Code)
    switch ($Code) {
        { $_ -in @('bad-request', 'unknown-kind', 'bad-ref') } { return 400 }
        { $_ -in @('unknown-ref', 'no-target', 'unknown-plan') } { return 404 }
        'not-allowed' { return 403 }
        { $_ -in @('busy', 'backup-not-saved') } { return 409 }
    }
    return 500
}

function Remove-DcOldPlans {
    param($State)
    $now = Get-DcNow
    foreach ($k in @($State.Plans.Keys)) {
        $p = $State.Plans[$k]
        if ($null -eq $p -or ($now - $p.created) -gt $global:DcPlanTtlSec) { $State.Plans.Remove($k) }
    }
    while ($State.Plans.Count -gt $global:DcMaxPlans) {
        $oldest = @($State.Plans.Keys | Sort-Object { $State.Plans[$_].created })[0]
        $State.Plans.Remove($oldest)
    }
}

function Test-DcIdText {
    param($Id)
    return ($null -eq $Id -or ($Id -is [string] -and $Id.Length -le 80 -and $Id -cmatch '\A[\w:.+\- ]*\z'))
}

# kind -> collector parts to re-run afterwards (the page does POST /api/collect {parts})
function Get-DcRecollect {
    param($Subs)
    $parts = New-Object System.Collections.ArrayList
    foreach ($s in $Subs) {
        $add = switch -Regex ($s.kind) {
            '^(winget_|wsl_update|msi_uninstall|launch_uninstall|reg_remove|ghost_remove)' { @('windows', 'browsers', 'uninstall', 'winget', 'session') }
            '^(profile_remove|fw_rules)$' { @('security', 'session') }
            default { @() }
        }
        foreach ($p in $add) { if (-not $parts.Contains($p)) { [void]$parts.Add($p) } }
    }
    return @($parts.ToArray())
}

function Get-DcPlanJson {
    param($State, $Plan)
    $subs = @($Plan.subs)
    $warn = New-Object System.Collections.ArrayList
    $steps = @()
    foreach ($s in $subs) {
        foreach ($w in @($s.warn)) { if ($w -and -not $warn.Contains($w)) { [void]$warn.Add($w) } }
        $steps += [ordered]@{ id = [string]$s.id; label = [string]$s.title; line = [string]$s.line; cmds = @($s.cmds); warn = @($s.warn) }
    }
    $needAdmin = (@($subs | Where-Object { $_.needAdmin }).Count -gt 0)
    if ($needAdmin -and -not $State.IsAdmin) { [void]$warn.Add((Get-DcT 'need_admin')) }
    $backup = $null
    if ($Plan.backup) {
        $ask = if ($Plan.backup.what -eq 'localstate') { (Get-DcT 'backup_local') } else { (Get-DcT 'backup_reg') }
        $backup = [ordered]@{ what = $Plan.backup.what; count = $Plan.backup.count; ask = $ask }
    }
    if ($subs.Count -eq 1) { $title = $subs[0].title; $line = $subs[0].line; $items = @($subs[0].items) }
    else { $title = (Get-DcT 'bulk_title'); $line = (Get-DcT 'bulk_line' $subs.Count); $items = @($subs | ForEach-Object { $_.title }) }
    $o = [ordered]@{
        planId = $Plan.id; kind = $Plan.kind; title = $title; line = $line; items = @($items); steps = @($steps); warn = @($warn.ToArray())
        backup = $backup; needAdmin = $needAdmin; adminOk = ((-not $needAdmin) -or [bool]$State.IsAdmin); dry = [bool]$State.Dry
        open = (@($subs | Where-Object { $global:DcOpenKinds -cnotcontains $_.kind }).Count -eq 0)
    }
    return (ConvertTo-DcJson $o)
}

function New-DcPlan {
    param($State, $B)
    if ($B -isnot [System.Management.Automation.PSCustomObject]) { throw 'bad-request' }
    $kind = $B.kind
    if ($kind -isnot [string]) { throw 'bad-request' }
    if (-not (Test-DcIdText $B.id)) { throw 'bad-request' }
    $subs = New-Object System.Collections.ArrayList
    if ($kind -ceq 'all') {
        $steps = @($B.steps)
        if ($steps.Count -lt 1 -or $steps.Count -gt 300) { throw 'bad-request' }
        $seen = @{}
        foreach ($st in $steps) {
            if ($st -isnot [System.Management.Automation.PSCustomObject] -or $st.kind -isnot [string] -or -not (Test-DcIdText $st.id)) { throw 'bad-request' }
            if ($global:DcBulkKinds -cnotcontains $st.kind) { throw 'bad-request' }   # only upgrades may be bulk
            if ($st.ref -isnot [string]) { throw 'bad-ref' }
            if ($seen.ContainsKey($st.ref)) { continue }
            $seen[$st.ref] = $true
            try { [void]$subs.Add((Resolve-DcSub $State $st.kind $st.ref ([string]$st.id))) }
            catch { if (@('unknown-ref', 'no-target', 'not-allowed') -contains $_.Exception.Message) { continue }; throw }   # a stale row: leave it out
        }
        if ($subs.Count -eq 0) { throw 'no-target' }
    } else {
        [void]$subs.Add((Resolve-DcSub $State $kind $B.ref ([string]$B.id)))
    }
    $backup = $null
    if ($subs.Count -eq 1) { $backup = $subs[0].backup }
    $plan = @{ id = (New-DcRandomHex 16); kind = $kind; created = (Get-DcNow); subs = @($subs.ToArray()); backup = $backup; backupServed = $false; used = $false }
    Remove-DcOldPlans $State
    $State.Plans[$plan.id] = $plan
    return $plan
}

function Get-DcPlanById {
    param($State, $B)
    if ($B -isnot [System.Management.Automation.PSCustomObject] -or $B.planId -isnot [string] -or $B.planId -cnotmatch '\A[0-9a-f]{32}\z') { throw 'bad-request' }
    $p = $State.Plans[$B.planId]
    if ($null -eq $p -or ((Get-DcNow) - $p.created) -gt $global:DcPlanTtlSec) { throw 'unknown-plan' }
    return $p
}

# the .reg / Local State copy the page offers to save (built in memory; the page downloads it)
function Get-DcBackupJson {
    param($State, $Plan)
    if (-not $Plan.backup) { throw 'not-allowed' }
    $stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')
    $sub = $Plan.subs[0]
    $files = @()
    if ($Plan.backup.what -eq 'reg') {
        $bytes = New-DcRegBackupBytes @($sub.data.keys)
        if ($null -eq $bytes) { throw 'no-target' }
        $base = if (@($sub.data.keys).Count -eq 1) { (Get-DcBackupBase $sub.data.keys[0].name) } else { (@($sub.data.keys).Count.ToString() + '-items') }
        $files += [ordered]@{ name = ($stamp + '_' + $base + '.reg'); mime = 'application/octet-stream'; b64 = [Convert]::ToBase64String($bytes) }
    } else {
        $lsp = Join-Path $sub.data.base 'Local State'
        if (-not [System.IO.File]::Exists($lsp)) { throw 'no-target' }
        $bytes = [System.IO.File]::ReadAllBytes($lsp)
        $files += [ordered]@{ name = ($stamp + '_' + $sub.data.browser + '_Local State.json'); mime = 'application/json'; b64 = [Convert]::ToBase64String($bytes) }
    }
    $Plan.backupServed = $true
    return (ConvertTo-DcJson ([ordered]@{ files = @($files) }))
}

function Get-DcRunJson {
    param($Run)
    [System.Threading.Monitor]::Enter($Run)
    try {
        $steps = @($Run.steps | ForEach-Object { [ordered]@{ id = $_.id; label = $_.label; state = $_.state; msg = $_.msg } })
        $o = [ordered]@{ id = $Run.id; state = $Run.state; label = $Run.label; steps = @($steps); summary = $Run.summary; dry = $Run.dry; recollect = @($Run.recollect) }
        if ($Run.dry) { $o.log = @($Run.log) }
        if ($Run.ContainsKey('next') -and $Run.next) { $o.next = $Run.next }
        return (ConvertTo-DcJson $o)
    } finally { [System.Threading.Monitor]::Exit($Run) }
}

# ---- worker: runs inside a pool runspace ----
function Invoke-DcRunWorker {
    param($State, [string]$RunId)
    $run = $State.Runs[$RunId]
    try {
        $failed = 0
        for ($i = 0; $i -lt $run.subs.Count; $i++) {
            $sub = $run.subs[$i]
            $step = $run.steps[$i]
            [System.Threading.Monitor]::Enter($run); try { $step.state = 'running' } finally { [System.Threading.Monitor]::Exit($run) }
            $res = $null
            try { $res = Invoke-DcSubExec $State $sub }
            catch { $res = @{ ok = $false; msg = (ConvertTo-DcScrubbed ($_.Exception.GetType().Name + ': ' + (([string]$_.Exception.Message) -replace '\s+', ' ').Substring(0, [Math]::Min(120, ([string]$_.Exception.Message).Length)))) } }
            [System.Threading.Monitor]::Enter($run)
            try { $step.state = $(if ($res.ok) { 'done' } else { 'failed' }); $step.msg = [string]$res.msg; if ($res.next -and -not $run.next) { $run.next = $res.next } } finally { [System.Threading.Monitor]::Exit($run) }
            if (-not $res.ok) { $failed++ }
        }
        [System.Threading.Monitor]::Enter($run)
        try {
            $run.summary = ([string]($run.subs.Count - $failed) + '/' + [string]$run.subs.Count + ' ok' + $(if ($failed) { ', ' + $failed + ' failed' } else { '' }))
            if ($State.Dry) { $run.log = @($State.Log2.ToArray()) }
            $run.state = $(if ($failed) { 'failed' } else { 'done' })
        } finally { [System.Threading.Monitor]::Exit($run) }
    } catch {
        [System.Threading.Monitor]::Enter($run); try { $run.state = 'failed'; $run.summary = 'internal' } finally { [System.Threading.Monitor]::Exit($run) }
        Add-DcLog $State ('run: ' + $_.Exception.Message)
    } finally {
        $State.LastAction = Get-DcNow
        $State.Busy = $false
    }
}

$global:DcWorkerScript = @'
param($Root, $State, $RunId)
$ErrorActionPreference = 'Stop'
. (Join-Path $Root 'ps\actions\loader.ps1')
Invoke-DcRunWorker $State $RunId
'@

function Start-DcExec {
    param($State, $Plan, [bool]$BackupYes)
    # peek checks first (nothing is consumed on these errors)
    if ($Plan.backup -and $BackupYes -and -not $Plan.backupServed) { throw 'backup-not-saved' }
    [System.Threading.Monitor]::Enter($State.SyncRoot)
    try {
        if ($State.Busy -or $State.Checking) { throw 'busy' }
        if ($Plan.used) { throw 'unknown-plan' }
        $Plan.used = $true
        $State.Plans.Remove($Plan.id)        # one use only
        $State.Busy = $true
        $State.RunSeq = [int]$State.RunSeq + 1
        $rid = 'r' + $State.RunSeq
    } finally { [System.Threading.Monitor]::Exit($State.SyncRoot) }
    try {
        # drop finished runs' PowerShell objects
        foreach ($k in @($State.Runs.Keys)) {
            $r = $State.Runs[$k]
            if ($r.state -ne 'running' -and $r.ps) { try { $r.ps.Dispose() } catch { }; $r.ps = $null }
        }
        $steps = New-Object System.Collections.ArrayList
        foreach ($s in $Plan.subs) { [void]$steps.Add(@{ id = [string]$s.id; label = [string]$s.title; state = 'wait'; msg = '' }) }
        $label = if ($Plan.subs.Count -eq 1) { $Plan.subs[0].title } else { (Get-DcT 'bulk_title') }
        $run = @{ id = $rid; state = 'running'; label = $label; steps = $steps; subs = @($Plan.subs); summary = ''; dry = [bool]$State.Dry; recollect = @(Get-DcRecollect $Plan.subs); log = @(); ps = $null }
        $State.Runs[$rid] = $run
        $State.LastAction = Get-DcNow
        $ps = [powershell]::Create()
        $ps.RunspacePool = $State.CollectorPool
        [void]$ps.AddScript($global:DcWorkerScript).AddArgument([string]$State.Root).AddArgument($State).AddArgument($rid)
        $run.ps = $ps
        $run.async = $ps.BeginInvoke()
    } catch {
        $State.Busy = $false
        throw
    }
    return $rid
}

function Send-DcActionError {
    param($Context, [string]$Code)
    $st = Get-DcErrorStatus $Code
    if ($st -eq 500) { $Code = 'internal' }
    Send-DcError $Context $st $Code
}

# entry point from http.ps1 (api = '/plan' | '/exec' | '/backup' | '/run' | '/run/<id>')
function Invoke-DcActionApi {
    param($Context, $State, [string]$Api, [string]$Method, [string]$Body, [string]$Query)
    Initialize-DcActionState $State
    try {
        if ($Api -eq '/run' -or $Api -like '/run/*') {
            if ($Method -ne 'GET') { Send-DcError $Context 405 'method-not-allowed'; return }
            $id = if ($Api -like '/run/*') { $Api.Substring(5) } else { ([regex]::Match($Query, '(?:^|&)id=([A-Za-z0-9]{1,12})(?:&|$)')).Groups[1].Value }
            if ($id -cnotmatch '\Ar[0-9]{1,6}\z') { Send-DcError $Context 400 'bad-request'; return }
            $run = $State.Runs[$id]
            if ($null -eq $run) { Send-DcError $Context 404 'unknown-run'; return }
            if ($run.state -ne 'running' -and $run.ps) { try { $run.ps.Dispose() } catch { }; $run.ps = $null }
            $State.LastAction = Get-DcNow
            Send-DcJson $Context 200 (Get-DcRunJson $run)
            return
        }
        if ($Method -ne 'POST') { Send-DcError $Context 405 'method-not-allowed'; return }
        $b = $null
        try { $b = ConvertFrom-DcJson $Body } catch { throw 'bad-request' }
        $State.LastAction = Get-DcNow
        switch ($Api) {
            '/plan' {
                $plan = New-DcPlan $State $b
                Send-DcJson $Context 200 (Get-DcPlanJson $State $plan)
                return
            }
            '/backup' {
                $plan = Get-DcPlanById $State $b
                Send-DcJson $Context 200 (Get-DcBackupJson $State $plan)
                return
            }
            '/exec' {
                $plan = Get-DcPlanById $State $b
                $yes = ($b.backup -eq $true)
                $rid = Start-DcExec $State $plan $yes
                Send-DcJson $Context 200 ('{"run":"' + $rid + '"}')
                return
            }
        }
        Send-DcError $Context 404 'not-found'
    } catch {
        $m = [string]$_.Exception.Message
        if ($m -cmatch '\A[a-z\-]{3,30}\z') { Send-DcActionError $Context $m; return }
        Add-DcLog $State ('actions: ' + $_.Exception.GetType().Name + ' ' + $m + ' @' + $_.InvocationInfo.ScriptName + ':' + $_.InvocationInfo.ScriptLineNumber)
        Send-DcError $Context 500 'internal'
    }
}
