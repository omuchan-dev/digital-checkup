# DC-NOT-COLLECTOR
# wgsearch-live.ps1 - background `winget search`. NOT a collector:
# the server starts it itself from POST /api/wgsearch (ps/lib/http.ps1) in a runspace, after the page has shown its first result.
#   * Query = an app name the page derived from the collected uninstall list. The server has already validated it
#     (3..100 chars, no control characters / quotes / pipes / etc, no leading - or /).
#   * --source winget is FIXED (the old code asked msstore too, which sent the app names to the Microsoft Store).
#   * Runs the queries one after another. Each result (cleaned raw table text) is appended to $State.WgList as soon as it is
#     done, so the page can poll GET /api/wgsearch?from=N and show candidates progressively.
#   * Results live in memory only. Nothing is written to disk (the queries are the user's app names).
param($State, $Queries, $Lib)
$ErrorActionPreference = 'Stop'
. (Join-Path $Lib 'exec.ps1')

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

$W = $State.Wg
try {
    $wg = $null
    try { $wg = (Get-Command winget.exe -ErrorAction Stop).Source } catch { }
    if (-not $wg) { $W.noWinget = $true; return }
    foreach ($q in $Queries) {
        if ($W.cancel) { break }
        $text = ''
        $rc = -2
        try {
            $r = Invoke-DcProcess -FilePath $wg -Arguments @('search', [string]$q, '--source', 'winget', '--accept-source-agreements', '--count', '15') -TimeoutSec 60 -Encoding utf8
            $rc = $r.rc
            $text = Clear-DcWingetNoise $r.out
            if ($text.Length -gt 20000) { $text = $text.Substring(0, 20000) }
        } catch { }
        [void]$State.WgList.Add(@{ q = [string]$q; rc = $rc; text = $text })
        $W.done = [int]$W.done + 1
    }
} finally {
    $W.state = 'done'
}
