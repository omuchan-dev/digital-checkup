# router.ps1 - collector "router": gateway, its UPnP/HTTP identity, and the other LAN devices.
# Network and LAN scan. Read-only; no login; own /24 only. ASCII only.
# Output shape = report.router (without the JS-made status/summary). No IP/MAC except the gateway IP.
param($Ctx)
$lib = Join-Path $PSScriptRoot '..\lib\netprobe.ps1'
. $lib

$errs = New-Object System.Collections.ArrayList
$gw = Get-DcGateway

# ---- the router itself: SSDP (multicast + direct to the gateway), description XML, TCP80 peek ----
$ssdp = New-Object System.Collections.ArrayList
$seen = @{}
$found = @()
if ($gw) {
    try { $found = Search-DcSsdp -Gateway $gw -WaitSec 3.0 -StopOnFrom $gw } catch { [void]$errs.Add('SSDP: ' + $_.Exception.Message) }
}
foreach ($f in $found) {
    if ($f.From -ne $gw) { continue }
    $d = $null
    try { $d = Read-DcDesc $f.Loc $f.From } catch { [void]$errs.Add($f.From + ': ' + $_.Exception.GetType().Name); continue }
    if (-not $d) { continue }
    $k = $f.From + '|' + $d['friendlyName'] + '|' + $d['modelName']
    if ($seen.ContainsKey($k)) { continue }
    $seen[$k] = $true
    [void]$ssdp.Add([ordered]@{
        friendlyName = $d['friendlyName']; manufacturer = $d['manufacturer']; modelName = $d['modelName']
        modelNumber = $d['modelNumber']; firmware = $d['firmware']; fromIp = $f.From
    })
}
$router = [ordered]@{ ip = $gw; ssdp = @($ssdp.ToArray()) }
if ($gw) {
    try { $router['http'] = Get-DcHttpPeek -Ip $gw -Gateway }
    catch { $router['httpError'] = $_.Exception.GetType().Name + ': ' + ([string]$_.Exception.Message).Substring(0, [Math]::Min(100, ([string]$_.Exception.Message).Length)) }
}

# ---- other devices on our subnet ----
$others = New-Object System.Collections.ArrayList
$arpCount = 0
$ouiPending = $false
try {
    $me = Get-DcOwnIp $gw
    $net = Get-DcNetwork $me
    Invoke-DcPingSweep -Hosts $net.Hosts
    $table = Get-DcArp $net
    $arpCount = $table.Count
    $targets = @($table.Keys | Where-Object { $_ -ne $gw })
    $macs = @($targets | ForEach-Object { $table[$_].Replace('-', '').Substring(0, 6) })
    $oui = Get-DcOui $macs
    # no cached public OUI list yet (cold start): vendor names are skipped now and filled in on the next collect (page does it, see app.js)
    if ($oui.Count -eq 0 -and $targets.Count -gt 0) {
        if (Test-DcOuiCached) { [void]$errs.Add('OUI list unavailable') } else { $ouiPending = $true }
    }
    $raw = Invoke-DcProbes -Ips $targets -LibPath $lib -Threads 8
    foreach ($ip in $targets) {
        $r = $raw[$ip]
        if (-not $r) { [void]$errs.Add('probe failed'); continue }
        [void]$others.Add((ConvertTo-DcOther -Raw $r -Mac $table[$ip] -Oui $oui))
    }
} catch {
    [void]$errs.Add('LAN: ' + (Remove-DcAddr $_.Exception.Message))
}

[ordered]@{
    gateway  = $gw
    router   = $router
    arpCount = $arpCount
    ouiPending = $ouiPending
    others   = @($others.ToArray())
    errors   = @($errs.ToArray())
}
