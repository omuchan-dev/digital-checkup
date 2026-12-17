# http.ps1 - request validation, responses, static allowlist, and the request router.
# ASCII only. Runs inside RunspacePool threads (one call per request).

$global:DcMime = @{
    '.html' = 'text/html; charset=utf-8'
    '.js'   = 'application/javascript; charset=utf-8'
    '.css'  = 'text/css; charset=utf-8'
    '.json' = 'application/json; charset=utf-8'
}

function Set-DcCommonHeaders {
    param($Res)
    $Res.Headers.Set('Cache-Control', 'no-store')
    $Res.Headers.Set('Pragma', 'no-cache')
    $Res.Headers.Set('Referrer-Policy', 'no-referrer')
    $Res.Headers.Set('X-Content-Type-Options', 'nosniff')
    $Res.Headers.Set('X-Frame-Options', 'DENY')
    $Res.Headers.Set('Cross-Origin-Resource-Policy', 'same-origin')
    $Res.Headers.Set('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
}

function Send-DcBytes {
    param($Context, [int]$Status, [string]$ContentType, [byte[]]$Bytes)
    $res = $Context.Response
    $res.StatusCode = $Status
    $res.ContentType = $ContentType
    Set-DcCommonHeaders $res
    $res.ContentLength64 = $Bytes.Length
    if ($Context.Request.HttpMethod -ne 'HEAD' -and $Bytes.Length -gt 0) {
        $res.OutputStream.Write($Bytes, 0, $Bytes.Length)
    }
}

function Send-DcJson {
    param($Context, [int]$Status, [string]$Json)
    $bytes = (New-Object System.Text.UTF8Encoding($false)).GetBytes($Json)
    Send-DcBytes $Context $Status 'application/json; charset=utf-8' $bytes
}

function Send-DcError {
    param($Context, [int]$Status, [string]$Code)
    Send-DcJson $Context $Status ('{"error":"' + $Code + '"}')
}

function Test-DcSameString {
    param([string]$A, [string]$B)
    if ($A.Length -ne $B.Length) { return $false }
    $d = 0
    for ($i = 0; $i -lt $A.Length; $i++) { $d = $d -bor ([int][char]$A[$i] -bxor [int][char]$B[$i]) }
    return ($d -eq 0)
}

# Returns the static file path for a request path under web/, or $null (strict allowlist).
function Get-DcStaticPath {
    param([string]$WebRoot, [string]$Rel)
    if ($Rel -eq '/' -or $Rel -eq '') { $Rel = '/index.html' }
    if ($Rel -notmatch '^/([A-Za-z0-9_\-]+/)*[A-Za-z0-9_\-]+\.(html|js|css|json)$') { return $null }
    $full = [System.IO.Path]::GetFullPath((Join-Path $WebRoot ($Rel.Substring(1).Replace('/', '\'))))
    $rootFull = [System.IO.Path]::GetFullPath($WebRoot).TrimEnd('\') + '\'
    if (-not $full.StartsWith($rootFull, [System.StringComparison]::OrdinalIgnoreCase)) { return $null }
    if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { return $null }
    return $full
}

function Read-DcBody {
    param($Context, [int]$Max = 4096)
    $req = $Context.Request
    if ($req.ContentLength64 -gt $Max) { throw 'too-large' }
    $ms = New-Object System.IO.MemoryStream
    $buf = New-Object byte[] 1024
    while (($n = $req.InputStream.Read($buf, 0, $buf.Length)) -gt 0) {
        $ms.Write($buf, 0, $n)
        if ($ms.Length -gt $Max) { throw 'too-large' }
    }
    return [System.Text.Encoding]::UTF8.GetString($ms.ToArray())
}

function Invoke-DcRequest {
    param($Context, $State)
    $req = $Context.Request
    $port = $State.Port
    $method = $req.HttpMethod

    # --- Host (DNS rebinding) / Origin / Fetch-Metadata ---
    if ([string]$req.Headers['Host'] -cne ('127.0.0.1:' + $port)) { Send-DcError $Context 403 'bad-host'; return }
    $origin = $req.Headers['Origin']
    if ($null -ne $origin -and [string]$origin -cne ('http://127.0.0.1:' + $port)) { Send-DcError $Context 403 'bad-origin'; return }
    $sfs = $req.Headers['Sec-Fetch-Site']
    if ($null -ne $sfs -and @('same-origin', 'none') -notcontains [string]$sfs) { Send-DcError $Context 403 'bad-origin'; return }

    # --- path + token ---
    $raw = $req.RawUrl
    $q = $raw.IndexOf('?')
    $path = if ($q -ge 0) { $raw.Substring(0, $q) } else { $raw }
    $prefix = '/t/' + $State.Token
    if ($path -ne $prefix -and -not $path.StartsWith($prefix + '/', [System.StringComparison]::Ordinal)) { Send-DcError $Context 404 'not-found'; return }
    if ($path.Length -gt 200 -or $path.Contains('%') -or $path.Contains('\') -or $path.Contains('..') -or $path.Contains('//')) { Send-DcError $Context 404 'not-found'; return }
    if ($path -eq $prefix) {
        $Context.Response.Headers.Set('Location', $prefix + '/')
        Send-DcError $Context 302 'redirect'; $Context.Response.StatusCode = 302; return
    }
    $rest = $path.Substring($prefix.Length)   # starts with '/'

    if ($method -ne 'GET' -and $method -ne 'POST') {
        $Context.Response.Headers.Set('Allow', 'GET, POST')
        Send-DcError $Context 405 'method-not-allowed'; return
    }
    $body = $null
    if ($method -eq 'POST') {
        if ($null -eq $origin) { Send-DcError $Context 403 'bad-origin'; return }
        if (([string]$req.ContentType) -notmatch '^application/json\s*(;|$)') { Send-DcError $Context 415 'bad-content-type'; return }
        $maxBody = if ($rest -eq '/api/wgsearch') { 65536 } elseif ($rest -eq '/api/plan') { 32768 } else { 4096 }
        try { $body = Read-DcBody $Context $maxBody } catch { Send-DcError $Context 413 'too-large'; return }
    }

    $now = Get-DcNow
    switch -Regex ($rest) {
        '^/api/' {
            $api = $rest.Substring(4)    # '/progress' etc.
            switch ($api) {
                '/info' {
                    if ($method -ne 'GET') { Send-DcError $Context 405 'method-not-allowed'; return }
                    Send-DcJson $Context 200 (ConvertTo-DcJson ([ordered]@{ admin = [bool]$State.IsAdmin; dry = [bool]$State.Dry; today = (Get-Date).ToString('yyyy-MM-dd'); tool = 'digital-checkup/0.1' }))
                    return
                }
                '/progress' {
                    if ($method -ne 'GET') { Send-DcError $Context 405 'method-not-allowed'; return }
                    $pc = $State.Parts.Clone()
                    $parts = [ordered]@{}
                    $done = 0
                    foreach ($k in (@($pc.Keys) | Sort-Object)) {
                        $v = $pc[$k]
                        $o = [ordered]@{ state = $v.state; ms = $v.ms }
                        if ($v.err) { $o.err = $v.err }
                        $parts[$k] = $o
                        if ($v.state -eq 'done' -or $v.state -eq 'failed') { $done++ }
                    }
                    $lines = ConvertTo-DcJsonArray ($State.Lines.ToArray())
                    $j = '{"checking":' + $(if ($State.Checking) { 'true' } else { 'false' }) +
                         ',"error":' + (ConvertTo-DcJsonString $State.JobError) +
                         ',"done":' + $done + ',"total":' + $pc.Count +
                         ',"parts":' + (ConvertTo-DcJson $parts) + ',"lines":' + $lines + '}'
                    Send-DcJson $Context 200 $j
                    return
                }
                '/collect' {
                    if ($method -ne 'POST') { Send-DcError $Context 405 'method-not-allowed'; return }
                    $only = @()
                    if (-not [string]::IsNullOrWhiteSpace($body)) {
                        try { $b = ConvertFrom-DcJson $body } catch { Send-DcError $Context 400 'bad-json'; return }
                        if ($null -ne $b -and $null -ne $b.parts) {
                            $known = (Get-DcCollectors $State).Keys
                            foreach ($p in @($b.parts)) {
                                if ($known -notcontains [string]$p) { Send-DcError $Context 400 'unknown-part'; return }
                                $only += [string]$p
                            }
                        }
                    }
                    $State.LastAction = $now
                    if ($State.Busy) { Send-DcError $Context 409 'busy'; return }   # a fix is running
                    try { $json = Invoke-DcCollect $State $only }
                    catch {
                        if ($_.Exception.Message -eq 'busy') { Send-DcError $Context 409 'busy'; return }
                        Add-DcLog $State ('collect: ' + $_.Exception.Message)
                        Send-DcError $Context 500 'collect-failed'; return
                    }
                    Send-DcJson $Context 200 $json
                    return
                }
                '/facts' {
                    if ($method -ne 'GET') { Send-DcError $Context 405 'method-not-allowed'; return }
                    if ($null -eq $State.Result) { Send-DcError $Context 409 'not-ready'; return }
                    Send-DcJson $Context 200 $State.Result
                    return
                }
                '/wgsearch' {
                    if ($method -eq 'GET') {
                        $from = 0
                        $fs = $req.QueryString['from']
                        if ($fs -match '^[0-9]{1,6}$') { $from = [int]$fs }
                        $W = $State.Wg
                        $all = $State.WgList.ToArray()
                        $items = @()
                        if ($from -lt $all.Count) { $items = @($all[$from..($all.Count - 1)]) }
                        $j = '{"state":' + (ConvertTo-DcJsonString $W.state) + ',"total":' + [int]$W.total + ',"done":' + [int]$W.done +
                             ',"noWinget":' + $(if ($W.noWinget) { 'true' } else { 'false' }) +
                             ',"next":' + $all.Count + ',"items":' + (ConvertTo-DcJsonArray $items) + '}'
                        Send-DcJson $Context 200 $j
                        return
                    }
                    if ($method -ne 'POST') { Send-DcError $Context 405 'method-not-allowed'; return }
                    try { $b = ConvertFrom-DcJson $body } catch { Send-DcError $Context 400 'bad-json'; return }
                    if ($null -eq $b -or $null -eq $b.queries) { Send-DcError $Context 400 'bad-json'; return }
                    $W = $State.Wg
                    if ($W.state -eq 'running') { Send-DcError $Context 409 'busy'; return }
                    $have = @{}
                    foreach ($e in $State.WgList.ToArray()) { $have[([string]$e.q).ToLowerInvariant()] = $true }
                    $qs = New-Object System.Collections.ArrayList
                    $rejected = 0
                    foreach ($q0 in @($b.queries)) {
                        $q = [string]$q0
                        # the query is an app name the page derived from the collected uninstall list: only plain text is accepted
                        if ($q.Length -lt 3 -or $q.Length -gt 100 -or $q -cne $q.Trim() -or $q -match '^[-/]' -or $q -match '[\p{C}"<>|*?\;%`$]') { $rejected++; continue }
                        if ($have.ContainsKey($q.ToLowerInvariant())) { continue }
                        $have[$q.ToLowerInvariant()] = $true
                        if ($qs.Count -ge 500) { $rejected++; continue }
                        [void]$qs.Add($q)
                    }
                    $State.LastAction = $now
                    if ($qs.Count -gt 0) {
                        if ($null -ne $W.job) { try { $W.job.Dispose() } catch { } }
                        $W.total = $qs.Count; $W.done = 0; $W.cancel = $false; $W.state = 'running'
                        $ps = [powershell]::Create()
                        $ps.RunspacePool = $State.CollectorPool
                        [void]$ps.AddScript('param($Path,$State,$Queries,$Lib) & $Path -State $State -Queries $Queries -Lib $Lib')
                        [void]$ps.AddArgument((Join-Path $State.Root 'ps\collect\wgsearch-live.ps1')).AddArgument($State).AddArgument($qs.ToArray()).AddArgument((Join-Path $State.Root 'ps\lib'))
                        $W.job = $ps
                        [void]$ps.BeginInvoke()
                    }
                    Send-DcJson $Context 200 ('{"started":' + $qs.Count + ',"rejected":' + $rejected + '}')
                    return
                }
                '/ping' {
                    if ($method -ne 'POST') { Send-DcError $Context 405 'method-not-allowed'; return }
                    $State.LastBeat = $now; $State.ByeAt = 0.0
                    Send-DcJson $Context 200 '{"ok":true}'
                    return
                }
                '/bye' {
                    if ($method -ne 'POST') { Send-DcError $Context 405 'method-not-allowed'; return }
                    $State.ByeAt = $now + 6
                    Send-DcJson $Context 200 '{"ok":true}'
                    return
                }
                { $_ -in @('/plan', '/exec', '/backup', '/run') -or $_ -like '/run/*' } {
                    # fix buttons: ps/actions/api.ps1 (two-step plan -> exec)
                    . (Join-Path $State.Root 'ps\actions\loader.ps1')
                    $qi0 = $req.RawUrl.IndexOf('?')
                    $qs0 = if ($qi0 -ge 0) { $req.RawUrl.Substring($qi0 + 1) } else { '' }
                    Invoke-DcActionApi $Context $State $api $method $body $qs0
                    return
                }
                default {
                    if ($api -match '^/rules/([A-Za-z0-9_\-]+\.json)$') {
                        if ($method -ne 'GET') { Send-DcError $Context 405 'method-not-allowed'; return }
                        $rf = Join-Path (Join-Path $State.Root 'data\rules') $Matches[1]
                        if (-not (Test-Path -LiteralPath $rf -PathType Leaf)) { Send-DcError $Context 404 'not-found'; return }
                        Send-DcBytes $Context 200 'application/json; charset=utf-8' ([System.IO.File]::ReadAllBytes($rf))
                        return
                    }
                    if ($api -match '^/public/([A-Za-z0-9_\-]+\.json)$') {
                        if ($method -ne 'GET') { Send-DcError $Context 405 'method-not-allowed'; return }
                        $name = $Matches[1]
                        if ($global:DcPublicNames -notcontains $name) { Send-DcError $Context 404 'not-found'; return }
                        # public data only: cached in %TEMP%\digital-checkup\cache\, (re)built by ps/fetch/<name>.ps1 when stale
                        . (Join-Path $State.Root 'ps\fetch\_common.ps1')
                        try { $f = Get-DcPublicFile $name }
                        catch {
                            Add-DcLog $State ('public ' + $name + ': ' + $_.Exception.Message)
                            Send-DcError $Context 502 'fetch-failed'; return
                        }
                        Send-DcBytes $Context 200 'application/json; charset=utf-8' ([System.IO.File]::ReadAllBytes($f))
                        return
                    }
                    Send-DcError $Context 404 'not-found'
                    return
                }
            }
        }
        default {
            if ($method -ne 'GET') { Send-DcError $Context 405 'method-not-allowed'; return }
            $file = Get-DcStaticPath $State.WebRoot $rest
            if ($null -eq $file) { Send-DcError $Context 404 'not-found'; return }
            if ($rest -eq '/' -or $rest -eq '/index.html') {
                $State.SeenPage = $true; $State.ByeAt = 0.0; $State.LastBeat = $now; $State.LastAction = $now
            }
            $ext = [System.IO.Path]::GetExtension($file).ToLowerInvariant()
            Send-DcBytes $Context 200 $global:DcMime[$ext] ([System.IO.File]::ReadAllBytes($file))
            return
        }
    }
}
