# _common.ps1 - helpers for ps/fetch/*.ps1 (PUBLIC data only: eol, JVN, OUI, authroot, Bluetooth SIG).
# ASCII only. Dot-source this file. The only things ever written to disk by this tool are the files
# produced here, in %TEMP%\digital-checkup\cache\ . They contain nothing about the user.
#
# FETCH CONTRACT  (ps/fetch/<base>.ps1  <->  /api/public/<base>.json)
#   * param([string]$Dest) : write the finished JSON file to $Dest (UTF-8, no BOM). Use Write-DcAtomic.
#   * Get-DcPublicFile <name.json> returns the cache path; it runs the fetch script when the file is
#     missing or older than its max age (eol 1 day, jvn 1 day, oui 7 days, authroot 7 days, btsig 30 days),
#     under a named mutex so that two requests never download the same thing twice.
#   * If the download fails and an older copy exists, the older copy is used (like the old code).

$global:DcFetchDir = $PSScriptRoot
$global:DcPublicMaxAge = @{
    'eol.json'       = 86400
    'jvn_index.json' = 86400
    'oui.json'       = 604800
    'authroot.json'  = 604800
    'btsig.json'     = 2592000
}
$global:DcUserAgent = 'digital-checkup/0.1'

function Test-DcFresh {
    param([string]$Path, [double]$MaxAgeSec)
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return $false }
    $age = ([DateTime]::UtcNow - (Get-Item -LiteralPath $Path).LastWriteTimeUtc).TotalSeconds
    return ($age -lt $MaxAgeSec)
}

function Initialize-DcTls {
    try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }
}

# Streams a URL to $Dest via a .part file (never leaves a half file under the final name).
function Save-DcDownload {
    param([string]$Url, [string]$Dest, [int]$TimeoutSec = 60)
    Initialize-DcTls
    $dir = Split-Path -Parent $Dest
    if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir -Force) }
    $tmp = $Dest + '.part'
    $req = [Net.HttpWebRequest]::Create($Url)
    $req.UserAgent = $global:DcUserAgent
    $req.Timeout = $TimeoutSec * 1000
    $req.ReadWriteTimeout = $TimeoutSec * 1000
    $req.AutomaticDecompression = [Net.DecompressionMethods]::GZip -bor [Net.DecompressionMethods]::Deflate
    $res = $req.GetResponse()
    try {
        $in = $res.GetResponseStream()
        $out = [System.IO.File]::Create($tmp)
        try { $in.CopyTo($out, 1048576) } finally { $out.Dispose(); $in.Dispose() }
    } finally { $res.Close() }
    if (Test-Path -LiteralPath $Dest) { Remove-Item -LiteralPath $Dest -Force }
    Move-Item -LiteralPath $tmp -Destination $Dest -Force
}

function Get-DcText {
    param([string]$Url, [int]$TimeoutSec = 60)
    $t = Join-Path ([System.IO.Path]::GetTempPath()) ('digital-checkup\cache\dl-' + [Guid]::NewGuid().ToString('N') + '.tmp')
    try {
        Save-DcDownload $Url $t $TimeoutSec
        return [System.IO.File]::ReadAllText($t, (New-Object System.Text.UTF8Encoding($false)))
    } finally { if (Test-Path -LiteralPath $t) { Remove-Item -LiteralPath $t -Force -ErrorAction SilentlyContinue } }
}

function Write-DcAtomic {
    param([string]$Path, [string]$Text)
    $dir = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir -Force) }
    $tmp = $Path + '.part'
    [System.IO.File]::WriteAllText($tmp, $Text, (New-Object System.Text.UTF8Encoding($false)))
    if (Test-Path -LiteralPath $Path) { Remove-Item -LiteralPath $Path -Force }
    Move-Item -LiteralPath $tmp -Destination $Path -Force
}

function New-DcSerializer {
    Add-Type -AssemblyName System.Web.Extensions
    $js = New-Object System.Web.Script.Serialization.JavaScriptSerializer
    $js.MaxJsonLength = [int]::MaxValue
    $js.RecursionLimit = 200
    return $js
}

# Returns the cache path of a public file, (re)building it when stale. Throws when nothing is available.
function Get-DcPublicFile {
    param([string]$Name)
    if (-not $global:DcPublicMaxAge.ContainsKey($Name)) { throw 'unknown-public' }
    $dir = Join-Path ([System.IO.Path]::GetTempPath()) 'digital-checkup\cache'
    if (-not (Test-Path -LiteralPath $dir)) { [void](New-Item -ItemType Directory -Path $dir -Force) }
    $path = Join-Path $dir $Name
    if (Test-DcFresh $path $global:DcPublicMaxAge[$Name]) { return $path }
    $mutex = New-Object System.Threading.Mutex($false, ('Local\digital-checkup-fetch-' + $Name))
    $held = $false
    try {
        try { $held = $mutex.WaitOne(600000) } catch [System.Threading.AbandonedMutexException] { $held = $true }
        if (Test-DcFresh $path $global:DcPublicMaxAge[$Name]) { return $path }   # somebody else just built it
        $script = Join-Path $global:DcFetchDir ([System.IO.Path]::GetFileNameWithoutExtension($Name) + '.ps1')
        try {
            & $script -Dest $path
        } catch {
            if (Test-Path -LiteralPath $path -PathType Leaf) { return $path }      # stale copy is better than nothing
            throw
        }
        return $path
    } finally {
        if ($held) { try { $mutex.ReleaseMutex() } catch { } }
        $mutex.Dispose()
    }
}
