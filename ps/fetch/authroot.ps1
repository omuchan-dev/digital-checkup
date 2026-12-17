# authroot.ps1 - thumbprints (40 hex, lowercase, sorted) of Microsoft's trusted root list -> JSON array
# Download authrootstl.cab, expand.exe, certutil -dump, pick the thumbprints.
param([string]$Dest)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '_common.ps1')
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'lib\exec.ps1')

$work = Join-Path ([System.IO.Path]::GetTempPath()) ('digital-checkup\cache\authroot-' + [Guid]::NewGuid().ToString('N'))
[void](New-Item -ItemType Directory -Path $work -Force)
try {
    $cab = Join-Path $work 'authrootstl.cab'
    $stl = Join-Path $work 'authroot.stl'
    Save-DcDownload 'http://ctldl.windowsupdate.com/msdownload/update/v3/static/trustedr/en/authrootstl.cab' $cab 60
    $sys = Join-Path $env:windir 'System32'
    [void](Invoke-DcProcess -FilePath (Join-Path $sys 'expand.exe') -Arguments @($cab, $stl) -TimeoutSec 60 -Encoding oem)
    $d = Invoke-DcProcess -FilePath (Join-Path $sys 'certutil.exe') -Arguments @('-dump', $stl) -TimeoutSec 120 -Encoding oem
    $set = New-Object 'System.Collections.Generic.SortedSet[string]'
    foreach ($m in [regex]::Matches($d.out, '(?m)^[^\r\n ][^\r\n]*? : ([0-9a-fA-F]{40})[ \t]*\r?$')) { [void]$set.Add($m.Groups[1].Value.ToLowerInvariant()) }
    if ($set.Count -lt 100) { throw 'authroot: too few thumbprints' }
    $js = New-DcSerializer
    Write-DcAtomic $Dest ($js.Serialize([string[]]@($set)))
} finally { Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue }
