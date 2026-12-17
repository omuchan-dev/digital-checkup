# netprobe.ps1 - read-only network helpers shared by collect/router.ps1 and collect/lan.ps1.
# Dot-source it:  . (Join-Path $PSScriptRoot '..\lib\netprobe.ps1')
# Encoding: UTF-8 BOM + CRLF (it holds Japanese device-kind labels).
#
# What it may send: ICMP echo, UDP to ONE host at a time on 1900 (SSDP),
# 5353 (mDNS unicast PTR) and 137 (NetBIOS name query), the multicast SSDP search, TCP80 GET (no credentials),
# and the UPnP description XML that the device itself named (same host only).
# No login, no port scan, no settings change. MAC / IP are used for matching only and never returned
# (except the default gateway IP, which the page needs for the router admin link).

$script:DcUA = 'digital-checkup/0.1'

function Get-DcNetCache {
    $d = Join-Path ([System.IO.Path]::GetTempPath()) 'digital-checkup\cache'
    if (-not (Test-Path -LiteralPath $d)) { [void](New-Item -ItemType Directory -Force -Path $d) }
    return $d
}

# ---------- addresses ----------
function ConvertTo-DcU32 {
    param([string]$Ip)
    $b = [System.Net.IPAddress]::Parse($Ip).GetAddressBytes()
    return ([uint64]$b[0] * 16777216 + [uint64]$b[1] * 65536 + [uint64]$b[2] * 256 + [uint64]$b[3])
}
function ConvertFrom-DcU32 {
    param([uint64]$N)
    return ('{0}.{1}.{2}.{3}' -f (($N -shr 24) -band 255), (($N -shr 16) -band 255), (($N -shr 8) -band 255), ($N -band 255))
}

function Get-DcGateway {
    try {
        $r = Get-NetRoute -DestinationPrefix '0.0.0.0/0' -ErrorAction Stop |
            Where-Object { $_.NextHop -match '^\d+\.\d+\.\d+\.\d+$' -and $_.NextHop -ne '0.0.0.0' } |
            Sort-Object RouteMetric | Select-Object -First 1
        if ($r) { return [string]$r.NextHop }
    } catch { }
    try {
        foreach ($line in @(& route.exe print 0.0.0.0)) {
            $p = ([string]$line).Trim() -split '\s+'
            if ($p.Count -ge 3 -and $p[0] -eq '0.0.0.0' -and $p[1] -eq '0.0.0.0' -and $p[2] -match '^\d+\.\d+\.\d+\.\d+$' -and $p[2] -ne '0.0.0.0') { return $p[2] }
        }
    } catch { }
    return $null
}

# our own address on the route toward the gateway (a UDP connect sends nothing)
function Get-DcOwnIp {
    param([string]$Gateway)
    $t = if ($Gateway) { $Gateway } else { '192.0.2.1' }
    $s = New-Object System.Net.Sockets.Socket([System.Net.Sockets.AddressFamily]::InterNetwork, [System.Net.Sockets.SocketType]::Dgram, [System.Net.Sockets.ProtocolType]::Udp)
    try {
        $s.Connect([System.Net.IPAddress]::Parse($t), 9)
        return ([System.Net.IPEndPoint]$s.LocalEndPoint).Address.ToString()
    } finally { $s.Close() }
}

# our subnet, never larger than a /24 (same rule as the old tool)
function Get-DcNetwork {
    param([string]$Ip)
    $prefix = 24
    try {
        $pl = [int](Get-NetIPAddress -IPAddress $Ip -AddressFamily IPv4 -ErrorAction Stop | Select-Object -First 1).PrefixLength
        if ($pl -gt 24) { $prefix = $pl }
    } catch { }
    $full = [uint64]4294967295
    $mask = ($full -shl (32 - $prefix)) -band $full
    $base = (ConvertTo-DcU32 $Ip) -band $mask
    $bcast = $base -bor (($full -bxor $mask) -band $full)
    $hosts = New-Object System.Collections.Generic.List[string]
    for ($n = $base + 1; $n -lt $bcast; $n++) {
        $h = ConvertFrom-DcU32 $n
        if ($h -ne $Ip) { $hosts.Add($h) }
    }
    return @{ Me = $Ip; Prefix = $prefix; Mask = $mask; Base = $base; Bcast = $bcast; Hosts = @($hosts) }
}

function Invoke-DcPingSweep {
    param($Hosts, [int]$Rounds = 2)
    for ($i = 0; $i -lt $Rounds; $i++) {
        $pings = New-Object System.Collections.ArrayList
        $tasks = New-Object System.Collections.ArrayList
        foreach ($h in $Hosts) {
            try {
                $p = New-Object System.Net.NetworkInformation.Ping
                [void]$tasks.Add($p.SendPingAsync($h, 500)); [void]$pings.Add($p)
            } catch { }
        }
        try { [void][System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]@($tasks.ToArray()), 6000) } catch { }
        foreach ($p in $pings) { try { $p.Dispose() } catch { } }
    }
}

# arp -a -> @{ ip = mac }   (MAC stays in memory; only used for OUI / random-MAC checks)
function Get-DcArp {
    param($Net)
    $res = [ordered]@{}
    foreach ($line in @(& arp.exe -a)) {
        $m = [regex]::Match([string]$line, '^\s*(\d+\.\d+\.\d+\.\d+)\s+([0-9a-fA-F]{2}(?:-[0-9a-fA-F]{2}){5})\s')
        if (-not $m.Success) { continue }
        $ip = $m.Groups[1].Value; $mac = $m.Groups[2].Value.ToLower()
        $u = $null
        try { $u = ConvertTo-DcU32 $ip } catch { continue }
        if (($u -band $Net.Mask) -ne $Net.Base) { continue }
        if ($ip -eq $Net.Me -or $u -eq $Net.Base -or $u -eq $Net.Bcast) { continue }
        if ($mac -eq 'ff-ff-ff-ff-ff-ff' -or $mac.StartsWith('01-00-5e')) { continue }
        $res[$ip] = $mac
    }
    return $res
}

# ---------- OUI (public IEEE list: the public file oui.json in %TEMP%\digital-checkup\cache) ----------
# $Prefixes = array of 'AABBCC'. Returns @{ 'AABBCC' = 'Maker' } for those found.
# NEVER downloads: the first render must not wait for IEEE (it took 60+ s). The server warms oui.json in the background
# at start-up (ps/server.ps1) and the page re-collects the router part when it is there (router.ouiPending). A stale copy is fine.
function Test-DcOuiCached {
    return (Test-Path -LiteralPath (Join-Path (Get-DcNetCache) 'oui.json') -PathType Leaf)
}
function Get-DcOui {
    param($Prefixes)
    $out = @{}
    if (@($Prefixes).Count -eq 0) { return $out }
    $path = Join-Path (Get-DcNetCache) 'oui.json'
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { return $out }
    try {
        Add-Type -AssemblyName System.Web.Extensions
        $js = New-Object System.Web.Script.Serialization.JavaScriptSerializer
        $js.MaxJsonLength = [int]::MaxValue
        $map = $js.DeserializeObject([System.IO.File]::ReadAllText($path, (New-Object System.Text.UTF8Encoding($false))))
        foreach ($p in $Prefixes) {
            $k = ([string]$p).ToUpper()
            if ($map.ContainsKey($k)) { $out[$k] = ([string]$map[$k]).Trim() }
        }
    } catch { }
    return $out
}

# ---------- scrub (scrub strings) ----------
$script:DcMacRe = [regex]'\b(?<![0-9a-fA-F][-:])[0-9a-fA-F]{2}(?:[-:][0-9a-fA-F]{2}){5}(?![-:][0-9a-fA-F])\b'
$script:DcIpRe = [regex]'(?<![\d.])(?:(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|169\.254)\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}(?:\.\d{1,3})?)(?!\.?\d)|\b192\.168\.'
function Remove-DcAddr {
    param($S)
    if ($null -eq $S) { return $null }
    return $script:DcIpRe.Replace($script:DcMacRe.Replace([string]$S, '[mac]'), '[ip]')
}

# ---------- HTTP (TCP80 GET, no credentials, no proxy, no auto redirect) ----------
function Get-DcHttpOnce {
    param([string]$Ip, [string]$Path, [int]$MaxBytes = 32768, [int]$TimeoutMs = 3000)
    $req = [System.Net.HttpWebRequest]::Create('http://' + $Ip + $Path)
    $req.Method = 'GET'; $req.UserAgent = $script:DcUA; $req.AllowAutoRedirect = $false
    $req.Proxy = $null; $req.Timeout = $TimeoutMs; $req.ReadWriteTimeout = $TimeoutMs; $req.KeepAlive = $false
    $resp = $null
    try { $resp = $req.GetResponse() } catch [System.Net.WebException] {
        $resp = $_.Exception.Response
        if (-not $resp) { throw }
    }
    try {
        $status = [int]$resp.StatusCode
        $body = ''
        if ($status -ne 401 -and $status -ne 403) {
            $st = $resp.GetResponseStream()
            $buf = New-Object byte[] $MaxBytes
            $n = 0
            try {
                while ($n -lt $MaxBytes) {
                    $k = $st.Read($buf, $n, $MaxBytes - $n)
                    if ($k -le 0) { break }
                    $n += $k
                }
            } catch { }
            $body = [System.Text.Encoding]::UTF8.GetString($buf, 0, $n)
        }
        return @{ Status = $status; Server = $resp.Headers['Server']; Location = $resp.Headers['Location']; Body = $body }
    } finally { $resp.Close() }
}

# Follows up to 3 redirects inside the same host. -Gateway = the router variant (title 120, model hints, body redirects).
function Get-DcHttpPeek {
    param([string]$Ip, [switch]$Gateway)
    $info = [ordered]@{}
    $path = '/'; $seen = @()
    $maxB = if ($Gateway) { 65536 } else { 32768 }
    $tmo = if ($Gateway) { 3000 } else { 2500 }
    $tlen = if ($Gateway) { 120 } else { 80 }
    for ($i = 0; $i -lt 4; $i++) {
        $r = Get-DcHttpOnce -Ip $Ip -Path $path -MaxBytes $maxB -TimeoutMs $tmo
        $seen += $path
        $info['httpStatus'] = $r.Status
        if ($r.Server) { $info['server'] = [string]$r.Server } elseif (-not $info.Contains('server')) { $info['server'] = $null }
        $info['path'] = $path
        if ($r.Status -eq 401 -or $r.Status -eq 403) { $info['authRequired'] = $true; break }
        $m = [regex]::Match($r.Body, '<title[^>]*>(.*?)</title>', 'IgnoreCase,Singleline')
        $title = $null
        if ($m.Success) {
            $title = ([regex]::Replace($m.Groups[1].Value, '\s+', ' ')).Trim()
            if ($title.Length -gt $tlen) { $title = $title.Substring(0, $tlen) }
        }
        $info['title'] = $title
        if ($Gateway) {
            $hits = [regex]::Matches($r.Body, '\b(?:Aterm|WSR|WXR|WN-|WHR|WMR|WCR|Archer|RT-AX|RT-AC|Deco|PR-|RS-|RT-|RX-|GE-|XG-|HGW|Speed Wi-Fi)[\w\-]*')
            if ($hits.Count -gt 0) {
                $u = @($hits | ForEach-Object { $_.Value } | Select-Object -Unique)
                [Array]::Sort($u, [System.StringComparer]::Ordinal)
                $info['modelHint'] = @($u | Select-Object -First 5)
            }
        }
        $nxt = $r.Location
        if (-not $nxt -and $Gateway) {
            $mm = [regex]::Match($r.Body, '(?:url=|location(?:\.href)?\s*=\s*|location\.replace\()\s*[''"]?([^''"\s>;)]+)', 'IgnoreCase')
            if ($mm.Success) { $nxt = $mm.Groups[1].Value }
        }
        if (-not $nxt) { break }
        $uri = $null
        try { $uri = [Uri]::new([Uri]('http://' + $Ip + $path), $nxt) } catch { break }
        if ($uri.Host -ne $Ip) { if ($Gateway) { $info['redirectOut'] = $uri.Host }; break }
        $np = $uri.PathAndQuery
        if ($seen -contains $np) { break }
        $path = $np
    }
    return $info
}

# ---------- UPnP description (only the host that answered) ----------
function Read-DcDesc {
    param([string]$Url, [string]$Ip)
    $u = $null
    try { $u = [Uri]$Url } catch { return $null }
    if ($u.Scheme -ne 'http' -or $u.Host -ne $Ip) { return $null }
    $req = [System.Net.HttpWebRequest]::Create($u)
    $req.UserAgent = $script:DcUA; $req.Proxy = $null; $req.Timeout = 3000; $req.ReadWriteTimeout = 3000; $req.AllowAutoRedirect = $false
    $resp = $req.GetResponse()
    $buf = New-Object byte[] 200000; $n = 0
    try {
        $st = $resp.GetResponseStream()
        while ($n -lt 200000) { $k = $st.Read($buf, $n, 200000 - $n); if ($k -le 0) { break }; $n += $k }
    } finally { $resp.Close() }
    $doc = New-Object System.Xml.XmlDocument
    $doc.XmlResolver = $null
    $settings = New-Object System.Xml.XmlReaderSettings
    $settings.DtdProcessing = [System.Xml.DtdProcessing]::Prohibit
    $settings.XmlResolver = $null
    $ms = New-Object System.IO.MemoryStream(, [byte[]]($buf[0..($n - 1)]))
    $rd = [System.Xml.XmlReader]::Create($ms, $settings)
    try { $doc.Load($rd) } finally { $rd.Close() }
    $dev = $null
    foreach ($el in $doc.GetElementsByTagName('*')) { if ($el.LocalName -eq 'device') { $dev = $el; break } }
    if (-not $dev) { return $null }
    $d = [ordered]@{ friendlyName = $null; manufacturer = $null; modelName = $null; modelNumber = $null; deviceType = $null }
    $fw = [ordered]@{}
    foreach ($c in $dev.ChildNodes) {
        if ($c.NodeType -ne 'Element') { continue }
        $t = $c.LocalName; $txt = ([string]$c.InnerText).Trim()
        if ($d.Contains($t) -and $t -ne 'deviceType') { $d[$t] = $txt }
        elseif ($t -eq 'deviceType') { $d['deviceType'] = $txt }
        elseif ($t -match 'firmware|version' -and $txt) { $fw[$t] = $txt }
    }
    $d['firmware'] = if ($fw.Count -gt 0) { $fw } else { $null }
    return $d
}

# ---------- SSDP ----------
function Get-DcSsdpMsg {
    param([string]$HostPort, [string]$St, [int]$Mx = 2)
    $t = "M-SEARCH * HTTP/1.1`r`nHOST: $HostPort`r`nMAN: `"ssdp:discover`"`r`nMX: $Mx`r`nST: $St`r`n`r`n"
    return [System.Text.Encoding]::ASCII.GetBytes($t)
}

# router: multicast + direct to the gateway. Returns @( @{ Loc=..; From=ip } ) for answers (any source; caller filters)
function Search-DcSsdp {
    param([string]$Gateway, [double]$WaitSec = 3.0, [string]$StopOnFrom = $null)
    $found = New-Object System.Collections.ArrayList
    $u = New-Object System.Net.Sockets.UdpClient(0)
    try {
        $u.Client.SetSocketOption([System.Net.Sockets.SocketOptionLevel]::IP, [System.Net.Sockets.SocketOptionName]::MulticastTimeToLive, 2)
        $u.Client.ReceiveTimeout = 400
        $targets = @(,@('239.255.255.250', 1900))
        if ($Gateway) { $targets += , @($Gateway, 1900) }
        foreach ($t in $targets) {
            foreach ($st in @('ssdp:all', 'upnp:rootdevice')) {
                $b = Get-DcSsdpMsg ($t[0] + ':' + $t[1]) $st 2
                try { [void]$u.Send($b, $b.Length, [string]$t[0], [int]$t[1]) } catch { }
            }
        }
        $end = (Get-Date).AddSeconds($WaitSec)
        $stopAt = $null
        while ((Get-Date) -lt $end) {
            if ($stopAt -and (Get-Date) -gt $stopAt) { break }
            $ep = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 0)
            $data = $null
            try { $data = $u.Receive([ref]$ep) } catch { continue }
            $txt = [System.Text.Encoding]::UTF8.GetString($data)
            $m = [regex]::Match($txt, '(?im)^location:\s*(\S+)')
            if ($m.Success) {
                [void]$found.Add(@{ Loc = $m.Groups[1].Value; From = $ep.Address.ToString() })
                if ($StopOnFrom -and $ep.Address.ToString() -eq $StopOnFrom -and -not $stopAt) { $stopAt = (Get-Date).AddSeconds(0.8) }
            }
        }
    } finally { $u.Close() }
    return , @($found.ToArray())
}

function Get-DcSsdpOne {
    param([string]$Ip, [double]$WaitSec = 1.5)
    $loc = $null; $server = $null
    $u = New-Object System.Net.Sockets.UdpClient(0)
    try {
        $u.Client.ReceiveTimeout = 300
        foreach ($st in @('ssdp:all', 'upnp:rootdevice')) {
            $b = Get-DcSsdpMsg ($Ip + ':1900') $st 1
            try { [void]$u.Send($b, $b.Length, $Ip, 1900) } catch { }
        }
        $end = (Get-Date).AddSeconds($WaitSec)
        while ((Get-Date) -lt $end) {
            $ep = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 0)
            $data = $null
            try { $data = $u.Receive([ref]$ep) } catch { continue }
            if ($ep.Address.ToString() -ne $Ip) { continue }
            $txt = [System.Text.Encoding]::UTF8.GetString($data)
            $m = [regex]::Match($txt, '(?im)^location:\s*(\S+)')
            if ($m.Success -and -not $loc) { $loc = $m.Groups[1].Value }
            $m = [regex]::Match($txt, '(?im)^server:\s*(.+)$')
            if ($m.Success -and -not $server) { $server = $m.Groups[1].Value.Trim(); if ($server.Length -gt 120) { $server = $server.Substring(0, 120) } }
            if ($loc) { break }
        }
    } finally { $u.Close() }
    return @{ Loc = $loc; Server = $server }
}

# ---------- mDNS (unicast to one host) / NetBIOS ----------
function Get-DcQName {
    param([string]$Name)
    $l = New-Object System.Collections.Generic.List[byte]
    foreach ($p in ($Name -split '\.')) {
        if (-not $p) { continue }
        $b = [System.Text.Encoding]::UTF8.GetBytes($p)
        $l.Add([byte]$b.Length); $l.AddRange($b)
    }
    $l.Add([byte]0)
    return , $l.ToArray()
}
function Get-DcDnsQuery {
    param([string]$Name, [int]$QType = 12)
    $l = New-Object System.Collections.Generic.List[byte]
    $l.AddRange([byte[]](0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0))
    $l.AddRange([byte[]](Get-DcQName $Name))
    $l.AddRange([byte[]](0, [byte]$QType, 0x80, 0x01))
    return , $l.ToArray()
}
# returns @{ Name=..; End=pos }
function Read-DcDnsName {
    param([byte[]]$D, [int]$Pos)
    $labels = New-Object System.Collections.ArrayList
    $jumped = $false; $end = $Pos; $hops = 0
    while ($Pos -lt $D.Length -and $hops -lt 20) {
        $n = $D[$Pos]
        if ($n -eq 0) { $Pos++; break }
        if (($n -band 0xC0) -eq 0xC0) {
            $ptr = (($n -band 0x3F) -shl 8) -bor $D[$Pos + 1]
            if (-not $jumped) { $end = $Pos + 2 }
            $jumped = $true; $Pos = $ptr; $hops++
            continue
        }
        [void]$labels.Add([System.Text.Encoding]::UTF8.GetString($D, $Pos + 1, [Math]::Min($n, $D.Length - $Pos - 1)))
        $Pos += 1 + $n
    }
    if (-not $jumped) { $end = $Pos }
    return @{ Name = ($labels -join '.'); End = $end }
}
function Get-DcDnsPtrs {
    param([byte[]]$D)
    $out = New-Object System.Collections.ArrayList
    try {
        $qd = $D[4] * 256 + $D[5]; $an = $D[6] * 256 + $D[7]; $ns = $D[8] * 256 + $D[9]; $ar = $D[10] * 256 + $D[11]
        $pos = 12
        for ($i = 0; $i -lt $qd; $i++) { $r = Read-DcDnsName $D $pos; $pos = $r.End + 4 }
        for ($i = 0; $i -lt ($an + $ns + $ar); $i++) {
            $r = Read-DcDnsName $D $pos; $pos = $r.End
            $t = $D[$pos] * 256 + $D[$pos + 1]
            $rl = $D[$pos + 8] * 256 + $D[$pos + 9]
            $pos += 10
            if ($t -eq 12) { [void]$out.Add((Read-DcDnsName $D $pos).Name) }
            $pos += $rl
        }
    } catch { }
    return , @($out.ToArray())
}
function Get-DcMdnsOne {
    param([string]$Ip, [double]$WaitSec = 1.0)
    $names = New-Object System.Collections.ArrayList; $svcs = New-Object System.Collections.ArrayList
    $parts = $Ip -split '\.'; [Array]::Reverse($parts)
    $rev = ($parts -join '.') + '.in-addr.arpa'
    $u = New-Object System.Net.Sockets.UdpClient(0)
    try {
        $u.Client.ReceiveTimeout = 300
        foreach ($q in @($rev, '_services._dns-sd._udp.local')) {
            $b = Get-DcDnsQuery $q 12
            try { [void]$u.Send($b, $b.Length, $Ip, 5353) } catch { }
        }
        $end = (Get-Date).AddSeconds($WaitSec)
        while ((Get-Date) -lt $end) {
            $ep = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 0)
            $data = $null
            try { $data = $u.Receive([ref]$ep) } catch { continue }
            if ($ep.Address.ToString() -ne $Ip) { continue }
            foreach ($p in @(Get-DcDnsPtrs $data)) { if ($p.StartsWith('_')) { [void]$svcs.Add($p) } else { [void]$names.Add($p) } }
        }
    } finally { $u.Close() }
    $hostName = $null
    if ($names.Count -gt 0) { $hostName = ([string]$names[0]).Replace('.local', '') }
    $sv = @($svcs | Sort-Object -Unique | Select-Object -First 12)
    return @{ Host = $hostName; Services = $sv }
}
function Get-DcNetbiosOne {
    param([string]$Ip, [double]$WaitSec = 1.0)
    $q = New-Object System.Collections.Generic.List[byte]
    $q.AddRange([byte[]](0x4E, 0x42, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0))
    $q.Add([byte]0x20)
    $q.AddRange([System.Text.Encoding]::ASCII.GetBytes('CKAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'))
    $q.AddRange([byte[]](0, 0, 0x21, 0, 1))
    $qb = $q.ToArray()
    $u = New-Object System.Net.Sockets.UdpClient(0)
    try {
        $u.Client.ReceiveTimeout = 300
        try { [void]$u.Send($qb, $qb.Length, $Ip, 137) } catch { }
        $end = (Get-Date).AddSeconds($WaitSec)
        while ((Get-Date) -lt $end) {
            $ep = New-Object System.Net.IPEndPoint([System.Net.IPAddress]::Any, 0)
            $d = $null
            try { $d = $u.Receive([ref]$ep) } catch { continue }
            if ($ep.Address.ToString() -ne $Ip -or $d.Length -lt 57) { continue }
            try {
                $pos = (Read-DcDnsName $d 12).End + 10
                $n = $d[$pos]; $pos++
                for ($i = 0; $i -lt $n; $i++) {
                    $nm = ([System.Text.Encoding]::ASCII.GetString($d, $pos, 15)).Trim()
                    $suf = $d[$pos + 15]
                    $fl = $d[$pos + 16] * 256 + $d[$pos + 17]
                    $pos += 18
                    if ($suf -eq 0 -and -not ($fl -band 0x8000) -and $nm) { return $nm }
                }
            } catch { }
        }
    } finally { $u.Close() }
    return $null
}

# ---------- one LAN host: raw answers only (the caller turns them into the report shape) ----------
function Get-DcProbeRaw {
    param([string]$Ip)
    $r = @{ Desc = $null; Server = $null; Host = $null; Services = @(); Netbios = $null; Http = $null }
    try {
        $s = Get-DcSsdpOne $Ip
        $r.Server = $s.Server
        if ($s.Loc) { $r.Desc = Read-DcDesc $s.Loc $Ip }
    } catch { }
    try { $m = Get-DcMdnsOne $Ip; $r.Host = $m.Host; $r.Services = @($m.Services) } catch { }
    try { $r.Netbios = Get-DcNetbiosOne $Ip } catch { }
    try { $r.Http = Get-DcHttpPeek -Ip $Ip } catch { }
    return $r
}

# run Get-DcProbeRaw for many hosts on a small thread pool. -> @{ ip = raw }
function Invoke-DcProbes {
    param($Ips, [string]$LibPath, [int]$Threads = 8)
    $out = @{}
    if (@($Ips).Count -eq 0) { return $out }
    $pool = [runspacefactory]::CreateRunspacePool(1, $Threads)
    $pool.Open()
    $hs = New-Object System.Collections.ArrayList
    try {
        foreach ($ip in $Ips) {
            $ps = [powershell]::Create(); $ps.RunspacePool = $pool
            [void]$ps.AddScript({ param($lib, $ip) $ErrorActionPreference = 'Continue'; . $lib; Get-DcProbeRaw $ip }).AddArgument($LibPath).AddArgument($ip)
            [void]$hs.Add(@{ PS = $ps; H = $ps.BeginInvoke(); Ip = $ip })
        }
        foreach ($h in $hs) {
            try {
                $res = @($h.PS.EndInvoke($h.H))
                if ($res.Count -gt 0) { $out[$h.Ip] = $res[0] }
            } catch { }
            $h.PS.Dispose()
        }
    } finally { $pool.Close(); $pool.Dispose() }
    return $out
}

# ---------- kind hint (judgement label; Japanese text) ----------
function Get-DcKindHint {
    param($Desc, $Services, [string]$Server, [string]$Title, [string]$Netbios)
    $ks = New-Object System.Collections.ArrayList
    $dt = ''
    if ($Desc -and $Desc['deviceType']) { $dt = [string]$Desc['deviceType'] }
    $upnp = @(@('InternetGateway', 'ルーター'), @('MediaRenderer', 'メディア機器'), @('MediaServer', 'メディアサーバー'), @('Printer', 'プリンタ'), @('WLANAP', '無線AP'))
    foreach ($k in $upnp) { if ($dt.Contains($k[0])) { [void]$ks.Add($k[1]) } }
    $svc = @(
        @('_ipp', 'プリンタ'), @('_printer', 'プリンタ'), @('_pdl-datastream', 'プリンタ'),
        @('_airplay', 'メディア機器'), @('_raop', 'オーディオ機器'), @('_googlecast', 'メディア機器'),
        @('_hap', 'HomeKit機器'), @('_homekit', 'HomeKit機器'), @('_smb', 'ファイル共有'),
        @('_afpovertcp', 'ファイル共有'), @('_workstation', 'PC'), @('_spotify', 'オーディオ機器'),
        @('_companion-link', 'Apple機器'), @('_sleep-proxy', 'Apple機器'))
    foreach ($s in @($Services)) {
        foreach ($k in $svc) {
            if (([string]$s).StartsWith($k[0]) -and -not $ks.Contains($k[1])) { [void]$ks.Add($k[1]) }
        }
    }
    $blob = (@($Server, $Title) | Where-Object { $_ }) -join ' '
    if ($blob -match 'printer|プリンタ|複合機' -and -not $ks.Contains('プリンタ')) { [void]$ks.Add('プリンタ') }
    if ($blob -match '\bNAS\b|LinkStation|DiskStation|synology|qnap') { [void]$ks.Add('NAS') }
    if ($blob -match 'camera|カメラ') { [void]$ks.Add('カメラ') }
    if ($Netbios -and $ks.Count -eq 0) { [void]$ks.Add('Windows/ファイル共有機器') }
    return , @($ks.ToArray() | Select-Object -First 3)
}

# Raw probe answers + MAC facts -> one report.router.others[] row (no IP / MAC inside).
function ConvertTo-DcOther {
    param($Raw, [string]$Mac, $Oui)
    $key = $Mac.Replace('-', '').Substring(0, 6).ToUpper()
    $mk = $null; if ($Oui.ContainsKey($key)) { $mk = [string]$Oui[$key] }
    $desc = $Raw.Desc
    $model = $null; $mnum = $null; $maker = $null; $friendly = $null
    if ($desc) {
        if ($desc['modelName']) { $model = [string]$desc['modelName'] }
        if ($desc['modelNumber']) { $mnum = [string]$desc['modelNumber'] }
        if ($mnum -and $mnum -match 'version') { $mnum = $null }
        if ($desc['manufacturer']) { $maker = ([string]$desc['manufacturer']).Trim() }
        if ($maker -eq '') { $maker = $null }
        if ($desc['friendlyName']) { $friendly = [string]$desc['friendlyName'] }
    }
    $http = $Raw.Http
    $server = $null; $title = $null
    if ($http) { $server = $http['server']; $title = $http['title'] }
    if (-not $server) { $server = $Raw.Server }
    $makerFrom = $null
    if ($maker) { $makerFrom = 'upnp' } elseif ($mk) { $makerFrom = 'oui' }
    $mm = if ($model) { $model } else { $mnum }
    $kinds = Get-DcKindHint -Desc $desc -Services $Raw.Services -Server $server -Title $title -Netbios $Raw.Netbios
    $o = [ordered]@{
        oui         = $mk
        randomMac   = [bool]([Convert]::ToInt32($Mac.Substring(0, 2), 16) -band 2)
        maker       = $(if ($maker) { $maker } else { $mk })
        makerFrom   = $makerFrom
        model       = $mm
        modelNumber = $(if ($model -and $mnum -and $mnum -ne $model) { $mnum } else { $null })
        friendly    = $friendly
        host        = Remove-DcAddr $Raw.Host
        netbios     = Remove-DcAddr $Raw.Netbios
        server      = Remove-DcAddr $server
        title       = Remove-DcAddr $title
        kinds       = $kinds
    }
    return $o
}
