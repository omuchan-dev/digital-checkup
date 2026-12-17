# runspace.ps1 - RunspacePools and the parallel "collect" job.
# ASCII only. See the collector contract at the top of ps/server.ps1.

function New-DcPool {
    param([int]$Max = 8)
    $pool = [runspacefactory]::CreateRunspacePool(1, $Max)
    $pool.Open()
    return $pool
}

# Runs inside a collector runspace. Returns nothing; reports through $State.
$global:DcCollectorWrapper = @'
param($Path, $Name, $State, $Ctx, $StatePs1)
. $StatePs1
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$sw = [System.Diagnostics.Stopwatch]::StartNew()
$State.Parts[$Name] = @{ state = 'running'; ms = 0 }
Add-DcLine $State ($Name + ':running')
try {
    $r = @(& $Path $Ctx)
    $obj = $null
    if ($r.Count -gt 0) { $obj = $r[$r.Count - 1] }
    if (($obj -is [System.Collections.IDictionary]) -and $obj.Count -eq 1 -and $obj.Contains('__rawjson')) {
        $json = [string]$obj['__rawjson']      # collector already serialized (big / lossless data)
    } elseif ($null -eq $obj) {
        $json = 'null'
    } else {
        $json = ConvertTo-Json -InputObject $obj -Depth 20 -Compress
    }
    $State.Facts[$Name] = $json
    $State.Parts[$Name] = @{ state = 'done'; ms = [int]$sw.ElapsedMilliseconds }
    Add-DcLine $State ($Name + ':done')
} catch {
    $State.Facts.Remove($Name)
    $State.Parts[$Name] = @{ state = 'failed'; ms = [int]$sw.ElapsedMilliseconds; err = [string]$_.Exception.Message }
    Add-DcLine $State ($Name + ':failed')
}
'@

# name -> script path for ps/collect/*.ps1. A collector whose first lines contain
# "# DC-REQUIRES-ENV: VARNAME" is skipped unless that environment variable is "1".
function Get-DcCollectors {
    param($State)
    $map = [ordered]@{}
    if (-not (Test-Path -LiteralPath $State.CollectDir)) { return $map }
    foreach ($f in (Get-ChildItem -LiteralPath $State.CollectDir -Filter '*.ps1' -File | Sort-Object Name)) {
        if ($f.BaseName -notmatch '^[A-Za-z0-9_\-]{1,40}$') { continue }
        $head = (Get-Content -LiteralPath $f.FullName -TotalCount 6) -join "`n"
        if ($head -match '#\s*DC-NOT-COLLECTOR') { continue }     # helper scripts (e.g. wgsearch-live.ps1) started by the server itself
        if ($head -match '#\s*DC-REQUIRES-ENV:\s*([A-Za-z0-9_]+)') {
            $v = [Environment]::GetEnvironmentVariable($Matches[1])
            if ($v -ne '1') { continue }
        }
        $map[$f.BaseName] = $f.FullName
    }
    return $map
}

# Runs collectors in parallel runspaces and returns the JSON response text.
# $Only = list of collector names (re-check); empty = all. Throws 'busy' if a job is running.
function Invoke-DcCollect {
    param($State, [string[]]$Only = @())
    $got = $false
    [System.Threading.Monitor]::Enter($State.SyncRoot)
    try {
        if (-not $State.Checking) { $State.Checking = $true; $got = $true }
    } finally { [System.Threading.Monitor]::Exit($State.SyncRoot) }
    if (-not $got) { throw 'busy' }

    $handles = @()
    try {
        $all = Get-DcCollectors $State
        $names = @()
        foreach ($n in $all.Keys) { if ($Only.Count -eq 0 -or $Only -contains $n) { $names += $n } }
        $State.JobStart = Get-DcNow
        $State.JobError = $null
        $State.Lines.Clear()
        if ($Only.Count -eq 0) { $State.Parts.Clear(); $State.Facts.Clear() }
        Add-DcLine $State 'collect:start'
        foreach ($n in $names) { $State.Parts[$n] = @{ state = 'wait'; ms = 0 } }

        $ctx = @{ IsAdmin = [bool]$State.IsAdmin; DryRun = [bool]$State.Dry; Today = (Get-Date).ToString('yyyy-MM-dd'); State = $State; Root = [string]$State.Root }
        foreach ($n in $names) {
            $ps = [powershell]::Create()
            $ps.RunspacePool = $State.CollectorPool
            [void]$ps.AddScript($global:DcCollectorWrapper)
            [void]$ps.AddArgument($all[$n]).AddArgument($n).AddArgument($State).AddArgument($ctx).AddArgument((Join-Path $State.Root 'ps\lib\state.ps1'))
            $handles += [pscustomobject]@{ Name = $n; PS = $ps; Async = $ps.BeginInvoke() }
        }

        $deadline = (Get-DcNow) + 180
        while ($true) {
            $pending = @($handles | Where-Object { -not $_.Async.IsCompleted })
            if ($pending.Count -eq 0) { break }
            if ((Get-DcNow) -gt $deadline) {
                foreach ($h in $pending) {
                    try { $h.PS.Stop() } catch { }
                    $State.Parts[$h.Name] = @{ state = 'failed'; ms = 180000; err = 'timeout' }
                    Add-DcLine $State ($h.Name + ':failed')
                }
                break
            }
            Start-Sleep -Milliseconds 50
        }
        foreach ($h in $handles) {
            try { if ($h.Async.IsCompleted) { [void]$h.PS.EndInvoke($h.Async) } } catch { Add-DcLog $State ('collector ' + $h.Name + ': ' + $_.Exception.Message) }
            $h.PS.Dispose()
        }
        $handles = @()
        Add-DcLine $State 'collect:done'

        $parts = [ordered]@{}
        $errors = [ordered]@{}
        $facts = [ordered]@{}
        foreach ($n in (@($State.Parts.Keys) | Sort-Object)) {
            $p = $State.Parts[$n]
            $parts[$n] = [ordered]@{ ok = ($p.state -eq 'done'); ms = $p.ms }
            if ($p.state -eq 'failed') { $errors[$n] = $p.err }
            if ($State.Facts.Contains($n)) { $facts[$n] = $State.Facts[$n] }
        }
        $json = '{"today":' + (ConvertTo-DcJsonString (Get-Date).ToString('yyyy-MM-dd')) +
                ',"admin":' + $(if ($State.IsAdmin) { 'true' } else { 'false' }) +
                ',"parts":' + (ConvertTo-DcJson $parts) +
                ',"errors":' + (ConvertTo-DcJson $errors) +
                ',"facts":' + (Join-DcJsonObject $facts) + '}'
        $State.Result = $json
        return $json
    } catch {
        $State.JobError = [string]$_.Exception.Message
        throw
    } finally {
        foreach ($h in $handles) { try { $h.PS.Stop() } catch { }; try { $h.PS.Dispose() } catch { } }
        $State.Checking = $false
    }
}
