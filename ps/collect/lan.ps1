# lan.ps1 - collector "lan": how many other devices are on our subnet (ping sweep + arp). ASCII only.
# Shape = report.lan without status/summary: {count, arpCount}. count excludes the gateway.
# No device is probed here (router.ps1 does the per-device identification); no IP/MAC is returned.
param($Ctx)
. (Join-Path $PSScriptRoot '..\lib\netprobe.ps1')
$gw = Get-DcGateway
$me = Get-DcOwnIp $gw
$net = Get-DcNetwork $me
Invoke-DcPingSweep -Hosts $net.Hosts
$table = Get-DcArp $net
$n = @($table.Keys | Where-Object { $_ -ne $gw }).Count
[ordered]@{ count = $n; arpCount = $table.Count }
