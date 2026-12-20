# server.ps1 - digital-checkup local server (Windows PowerShell 5.1). ASCII only, CRLF.
#
# Usage (normally via start.cmd):
#   powershell -NoProfile -ExecutionPolicy Bypass -File ps\server.ps1 [-NoElevate] [-NoOpen] [-Port N] [-DryRun]
#     -NoElevate  do not ask for UAC (testing; admin-only facts will be missing)
#     -NoOpen     do not open the browser; the URL is printed instead
#     -Port N     fixed port (default: a random free port)
#     -DryRun     the page is told dry=true (actions must only show their plan)
#
# Design rules:
#   * Nothing user-specific is written to disk. Facts live in memory only.
#     The only files written are PUBLIC data caches in %TEMP%\digital-checkup\cache\.
#   * 127.0.0.1 only, random token in the URL path (/t/<token>/), strict Host/Origin checks.
#   * Requests run in a RunspacePool so a long job never blocks other requests.
#
# ------------------------------------------------------------------------------------------
# COLLECTOR CONTRACT  (ps/collect/<name>.ps1)
#   * One file = one collector. <name> must match ^[A-Za-z0-9_-]{1,40}$.
#   * The script returns ONE PowerShell object (use [ordered]@{...}); the server serializes it
#     (ConvertTo-Json -Depth 20 -Compress) and puts it under  facts.<name>.
#     Put lists INSIDE the object (property = @(...)); do not return a bare array
#     (the pipeline would unroll it). Dates: return ISO strings, not [datetime].
#   * Optional: declare  param($Ctx)  . $Ctx = @{ IsAdmin=<bool>; DryRun=<bool>; Today='yyyy-MM-dd' }
#   * Optional escape hatch for huge/lossless data: return @{ __rawjson = '<already valid JSON text>' }.
#   * Collectors run in PARALLEL, each in its own runspace (own variable scope, no shared state).
#     Time limit 180 s per job. Start with $ErrorActionPreference = 'Stop' (set by the server).
#   * Errors: if the script throws, the part is recorded as failed and the message goes to
#     errors.<name> (the other parts continue), like the old Try-Do. A failed part has no facts.<name>.
#   * Files starting with "# DC-REQUIRES-ENV: VARNAME" in the first 6 lines are only loaded when
#     that environment variable is "1" (used by TEST-ONLY collectors).
#   * Never write user data to disk. Keep .ps1 ASCII-only (or UTF-8 with BOM); Japanese text lives in web/.
#   * Response of POST /api/collect (and GET /api/facts):
#       {"today":"..","admin":bool,"parts":{name:{ok,ms}},"errors":{name:msg},"facts":{name:<object>},"lines":[{t,msg}]}
# ------------------------------------------------------------------------------------------

[CmdletBinding()]
param(
    [switch]$NoElevate,
    [switch]$NoOpen,
    [int]$Port = 0,
    [switch]$DryRun,
    [switch]$Elevated,          # internal: set when we relaunched ourselves with UAC
    [string]$ShellSid = ''      # internal: SID of the user who started start.cmd
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Root = Split-Path -Parent $PSScriptRoot
$Lib = Join-Path $PSScriptRoot 'lib'

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$mySid = $identity.User.Value
$IsAdmin = ([Security.Principal.WindowsPrincipal]$identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

# ---- elevation: one UAC prompt, then relaunch; keep going without admin if declined ----
if (-not $IsAdmin -and -not $NoElevate -and -not $Elevated) {
    $argList = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', ('"' + $PSCommandPath + '"'), '-Elevated', '-ShellSid', $mySid)
    if ($NoOpen) { $argList += '-NoOpen' }
    if ($DryRun) { $argList += '-DryRun' }
    if ($Port -gt 0) { $argList += @('-Port', [string]$Port) }
    try {
        Start-Process -FilePath 'powershell.exe' -Verb RunAs -ArgumentList $argList | Out-Null
        exit 0
    } catch {
        Write-Host 'UAC was declined or failed. Continuing WITHOUT administrator rights (some checks will be unavailable).'
    }
}

# ---- the elevated user must be the same user as the one at the desktop (HKCU / browser profiles) ----
function Test-DcShellUser {
    if ($ShellSid -ne '' -and $ShellSid -ne $mySid) { return $false }
    try {
        $sess = (Get-Process -Id $PID).SessionId
        $owners = @()
        foreach ($p in @(Get-CimInstance -ClassName Win32_Process -Filter "Name='explorer.exe'")) {
            if ($p.SessionId -ne $sess) { continue }
            $o = Invoke-CimMethod -InputObject $p -MethodName GetOwnerSid
            if ($o.Sid) { $owners += [string]$o.Sid }
        }
        if ($owners.Count -gt 0 -and $owners -notcontains $mySid) { return $false }
    } catch { }
    return $true
}
if (-not (Test-DcShellUser)) {
    Write-Host 'The administrator account differs from the signed-in desktop user. Refusing to start.'
    Write-Host 'Run start.cmd again as the signed-in user (approve UAC with that same user).'
    exit 2
}

. (Join-Path $Lib 'json.ps1')
. (Join-Path $Lib 'state.ps1')
. (Join-Path $Lib 'exec.ps1')
. (Join-Path $Lib 'runspace.ps1')
. (Join-Path $Lib 'http.ps1')

# ---- port + token ----
if ($Port -le 0) {
    $tl = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, 0)
    $tl.Start(); $Port = ([System.Net.IPEndPoint]$tl.LocalEndpoint).Port; $tl.Stop()
}
$rb = New-Object byte[] 24
$rng = New-Object System.Security.Cryptography.RNGCryptoServiceProvider
$rng.GetBytes($rb); $rng.Dispose()
$Token = (($rb | ForEach-Object { $_.ToString('x2') }) -join '')

$State = New-DcState -Port $Port -Token $Token -IsAdmin $IsAdmin -Dry ([bool]$DryRun) -Root $Root
$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add('http://127.0.0.1:' + $Port + '/')
try { $listener.Start() } catch {
    Write-Host ('Could not listen on 127.0.0.1:' + $Port + ' : ' + $_.Exception.Message)
    exit 3
}
$httpPool = New-DcPool 8
# Warm the PUBLIC OUI list (IEEE, vendor names for LAN devices) in the background, so that no collector ever waits for the download.
$prefetch = [powershell]::Create()
[void]$prefetch.AddScript('param($Dir) try { . (Join-Path $Dir "_common.ps1"); [void](Get-DcPublicFile "oui.json") } catch { }').AddArgument((Join-Path $PSScriptRoot 'fetch'))
$prefetchAsync = $prefetch.BeginInvoke()
$State.CollectorPool = New-DcPool 8

$Url = 'http://127.0.0.1:' + $Port + '/t/' + $Token + '/'
Write-Host ('digital-checkup is running (admin=' + $IsAdmin + ', dry-run=' + [bool]$DryRun + ').')
Write-Host ('URL: ' + $Url)
Write-Host 'Leave this window open while you use the page. Close the page to stop.'
if (-not $NoOpen) {
    # explorer.exe opens the default browser WITHOUT administrator rights
    Start-Process -FilePath 'explorer.exe' -ArgumentList $Url
}

$handler = {
    param($Context, $State, $Lib)
    $ErrorActionPreference = 'Stop'
    try {
        . (Join-Path $Lib 'json.ps1')
        . (Join-Path $Lib 'state.ps1')
        . (Join-Path $Lib 'exec.ps1')
        . (Join-Path $Lib 'runspace.ps1')
        . (Join-Path $Lib 'http.ps1')
        Invoke-DcRequest -Context $Context -State $State
    } catch {
        try {
            Add-DcLog $State ('request: ' + $_.Exception.Message)
            Send-DcError $Context 500 'internal'
        } catch { }
    } finally {
        try { $Context.Response.Close() } catch { }
    }
}
$handlerText = $handler.ToString()

# lifecycle limits
$IDLE = 1800; $BEAT_LOST = 300; $FIRST_GRACE = 180
$inflight = New-Object System.Collections.ArrayList

try {
    $ar = $listener.BeginGetContext($null, $null)
    while (-not $State.Stop) {
        if ($ar.AsyncWaitHandle.WaitOne(500)) {
            $ctx = $listener.EndGetContext($ar)
            $ar = $listener.BeginGetContext($null, $null)
            $ps = [powershell]::Create()
            $ps.RunspacePool = $httpPool
            [void]$ps.AddScript($handlerText).AddArgument($ctx).AddArgument($State).AddArgument($Lib)
            [void]$inflight.Add([pscustomobject]@{ PS = $ps; Async = $ps.BeginInvoke() })
        }
        for ($i = $inflight.Count - 1; $i -ge 0; $i--) {
            if ($inflight[$i].Async.IsCompleted) {
                try { [void]$inflight[$i].PS.EndInvoke($inflight[$i].Async) } catch { }
                $inflight[$i].PS.Dispose()
                $inflight.RemoveAt($i)
            }
        }
        if ($State.Checking -or $State.Busy) { continue }     # never stop in the middle of a job
        $now = Get-DcNow
        if ($State.ByeAt -gt 0 -and $now -gt $State.ByeAt) { break }
        if (-not $State.SeenPage -and ($now - $State.Started) -gt $FIRST_GRACE) { break }
        if ($State.SeenPage -and ($now - $State.LastBeat) -gt $BEAT_LOST) { break }
        if (($now - $State.LastAction) -gt $IDLE) { break }
    }
} finally {
    try { $listener.Stop(); $listener.Close() } catch { }
    try { [void]$prefetch.BeginStop($null, $null) } catch { }
    try { $httpPool.Close() } catch { }
    # Close() waits for running pipelines; after a timeout one of them may never return
    if ([int]$State.Abandoned -gt 0) { try { [void]$State.CollectorPool.BeginClose($null, $null) } catch { } } else { try { $State.CollectorPool.Close() } catch { } }
    Write-Host 'Stopped. Nothing was saved. You can close this window.'
}
