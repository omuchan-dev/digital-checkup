# exec.ps1 - run an external program with a timeout and a chosen output encoding.
# ASCII only. Uses System.Diagnostics.Process with async reads (no deadlock on big output).
# winget = UTF-8, wsl.exe = Unicode (UTF-16LE), netsh/route/arp/tasklist = OEM codepage.

function ConvertTo-DcArgument {
    param([string]$Arg)
    if ($Arg -eq '') { return '""' }
    if ($Arg -notmatch '[\s"]') { return $Arg }
    $s = $Arg -replace '(\\*)"', '$1$1\"'
    $s = $s -replace '(\\+)$', '$1$1'
    return '"' + $s + '"'
}

function Invoke-DcProcess {
    param(
        [Parameter(Mandatory = $true)][string]$FilePath,
        [string[]]$Arguments = @(),
        [int]$TimeoutSec = 60,
        [string]$Encoding = 'utf8'   # utf8 | unicode | oem
    )
    $enc = switch ($Encoding) {
        'unicode' { [System.Text.Encoding]::Unicode }
        'oem'     { [System.Text.Encoding]::GetEncoding([System.Globalization.CultureInfo]::CurrentCulture.TextInfo.OEMCodePage) }
        default   { New-Object System.Text.UTF8Encoding($false) }
    }
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $FilePath
    $psi.Arguments = (@($Arguments | ForEach-Object { ConvertTo-DcArgument ([string]$_) }) -join ' ')
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    $psi.StandardOutputEncoding = $enc
    $psi.StandardErrorEncoding = $enc
    $p = New-Object System.Diagnostics.Process
    $p.StartInfo = $psi
    [void]$p.Start()
    $outTask = $p.StandardOutput.ReadToEndAsync()
    $errTask = $p.StandardError.ReadToEndAsync()
    $timedOut = $false
    if (-not $p.WaitForExit($TimeoutSec * 1000)) {
        $timedOut = $true
        try { $p.Kill() } catch { }
    }
    [void]$outTask.Wait(5000)
    [void]$errTask.Wait(5000)
    $rc = if ($timedOut) { -1 } else { $p.ExitCode }
    $r = [ordered]@{ rc = $rc; out = $outTask.Result; err = $errTask.Result; timedOut = $timedOut }
    $p.Dispose()
    return $r
}

# Last few meaningful lines of an output (drops progress-bar noise).
function Get-DcOutputTail {
    param([string]$Text, [int]$Lines = 5)
    $l = @(($Text -split "\r?\n") | Where-Object { $_.Trim() -ne '' -and $_ -notmatch '^[\s\\|/\-]*$' -and $_ -notmatch '[\u2588\u2592\u2591]' })
    if ($l.Count -le $Lines) { return ($l -join "`n") }
    return (($l | Select-Object -Last $Lines) -join "`n")
}
