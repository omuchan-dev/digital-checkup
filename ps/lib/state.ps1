# state.ps1 - shared in-memory state. NOTHING here writes user data to disk.
# ASCII only. $State is a synchronized hashtable shared by the main loop and all runspaces.

function Get-DcNow {
    return ([DateTime]::UtcNow.Ticks / 10000000.0)
}

function New-DcState {
    param([int]$Port, [string]$Token, [bool]$IsAdmin, [bool]$Dry, [string]$Root)
    $now = Get-DcNow
    $s = [hashtable]::Synchronized(@{})
    $s.Port         = $Port
    $s.Token        = $Token
    $s.IsAdmin      = $IsAdmin
    $s.Dry          = $Dry
    $s.Root         = $Root
    $s.WebRoot      = (Join-Path $Root 'web')
    $s.CollectDir   = (Join-Path $Root 'ps\collect')
    $s.Started      = $now
    $s.LastAction   = $now
    $s.LastBeat     = $now
    $s.SeenPage     = $false
    $s.ByeAt        = 0.0
    $s.Stop         = $false
    $s.Checking     = $false       # a collect job is running
    $s.Busy         = $false       # an action (exec) is running; never auto-stop while true
    $s.JobError     = $null
    $s.JobStart     = 0.0
    $s.Lines        = [System.Collections.ArrayList]::Synchronized((New-Object System.Collections.ArrayList))
    $s.Parts        = [hashtable]::Synchronized(@{})   # name -> @{state; ms; err}
    $s.Facts        = [hashtable]::Synchronized(@{})   # name -> serialized JSON (memory only)
    $s.Result       = $null        # last /api/collect response JSON (memory only)
    $s.CollectorPool = $null
    # background winget search (memory only; public search results, but the QUERIES are the user's app names, so never on disk)
    $s.Wg           = [hashtable]::Synchronized(@{ state = 'idle'; total = 0; done = 0; noWinget = $false; cancel = $false; job = $null })
    $s.WgList       = [System.Collections.ArrayList]::Synchronized((New-Object System.Collections.ArrayList))   # @{ q; rc; text } in finish order
    $s.Log          = [System.Collections.ArrayList]::Synchronized((New-Object System.Collections.ArrayList))
    $s.Handles      = [hashtable]::Synchronized(@{})   # 'k12' -> @{ kind; hive; view; sub; ... } real key paths etc. NEVER sent to the page
    return $s
}

# progress line: msg is a short ASCII code; the page maps it to Japanese text
function Add-DcLine {
    param($State, [string]$Msg)
    $d = (Get-DcNow) - $State.JobStart
    [void]$State.Lines.Add(@{ t = [int]$d; ms = [int]($d * 1000); msg = $Msg })
}

# server-side diagnostic (no user data; exception messages only). Kept in memory.
function Add-DcLog {
    param($State, [string]$Msg)
    if ($State.Log.Count -gt 200) { $State.Log.RemoveAt(0) }
    [void]$State.Log.Add($Msg)
}

# public data cache (NOT user data): %TEMP%\digital-checkup\cache\
function Get-DcCacheDir {
    return (Join-Path ([System.IO.Path]::GetTempPath()) 'digital-checkup\cache')
}

# names that /api/public/<name> may serve
$global:DcPublicNames = @('eol.json', 'jvn_index.json', 'oui.json', 'authroot.json', 'btsig.json')   # = keys of $global:DcPublicMaxAge in ps/fetch/_common.ps1

# handle table: facts carry an opaque handle (k1, wu2, ...); the real object stays here in memory.
# Collectors get the State through $Ctx.State.
function Set-DcHandle {
    param($State, [string]$Handle, $Info)
    $State.Handles[$Handle] = $Info
}

function Clear-DcHandles {
    param($State, [string]$Prefix)
    foreach ($k in @($State.Handles.Keys)) { if ($k -cmatch ('^' + [regex]::Escape($Prefix) + '[0-9]+$')) { $State.Handles.Remove($k) } }
}
