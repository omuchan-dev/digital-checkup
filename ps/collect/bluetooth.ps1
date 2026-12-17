# bluetooth.ps1 - collector "bluetooth": passive BLE listen (20 s) + paired devices.
# Read-only: it only listens (never connects or pairs). Device addresses live in memory only and are never returned.
# Output shape = report.bluetooth without the JS-made status/summary. UTF-8 BOM + CRLF (Japanese labels).
param($Ctx)
$Seconds = 20
$cache = Join-Path ([System.IO.Path]::GetTempPath()) 'digital-checkup\cache'
if (-not (Test-Path -LiteralPath $cache)) { [void](New-Item -ItemType Directory -Force -Path $cache) }

function New-BtFail {
    param([string]$Why, $Paired)
    $o = [ordered]@{ ok = $false; error = $Why; devices = @() }
    if ($null -ne $Paired) { $o['paired'] = @($Paired) } else { $o['paired'] = @() }
    return $o
}

# ---- 1. build (or reuse) the small WinRT helper dll. Name carries the source hash, so a changed .cs never hits a locked old dll ----
$src = Join-Path $PSScriptRoot 'bt-scan.cs'
$dll = $null
try {
    $hash = (Get-FileHash -LiteralPath $src -Algorithm SHA256).Hash.Substring(0, 12).ToLower()
    $dll = Join-Path $cache ('dcbt-' + $hash + '.dll')
    if (-not (Test-Path -LiteralPath $dll)) {
        $fw = [System.Runtime.InteropServices.RuntimeEnvironment]::GetRuntimeDirectory()
        $md = Join-Path $env:SystemRoot 'System32\WinMetadata'
        $refs = @((Join-Path $md 'Windows.Devices.winmd'), (Join-Path $md 'Windows.Foundation.winmd'), (Join-Path $md 'Windows.Storage.winmd'),
            (Join-Path $fw 'System.Runtime.dll'), (Join-Path $fw 'System.Runtime.WindowsRuntime.dll'), (Join-Path $fw 'System.Runtime.InteropServices.WindowsRuntime.dll'))
        $tmp = Join-Path $cache ('dcbt-' + [guid]::NewGuid().ToString('N') + '.tmp.dll')
        $a = @('/nologo', '/target:library', ('/out:' + $tmp)) + @($refs | ForEach-Object { '/r:' + $_ }) + @($src)
        $o = & (Join-Path $fw 'csc.exe') @a 2>&1
        if (-not (Test-Path -LiteralPath $tmp)) { throw (($o | Out-String).Trim()) }
        try { Move-Item -LiteralPath $tmp -Destination $dll -Force } catch { if (-not (Test-Path -LiteralPath $dll)) { throw } else { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue } }
    }
} catch {
    return (New-BtFail 'この PC では Bluetooth の探索を使えません（csc.exe で作れませんでした）')
}

# ---- 2. start the 20 s listen in its own runspace; do the other work meanwhile ----
$rs = [runspacefactory]::CreateRunspace(); $rs.Open()
$ps = [powershell]::Create(); $ps.Runspace = $rs
[void]$ps.AddScript({
    param($dll, $sec)
    [void][System.Reflection.Assembly]::LoadFrom($dll)
    [DcBt]::Run($sec)
}).AddArgument($dll).AddArgument($Seconds)
$async = $ps.BeginInvoke()

function Get-SigTable {
    param([string]$File, [string]$Url, [string]$Key)
    $path = Join-Path $cache $File
    $fresh = $false
    if (Test-Path -LiteralPath $path) { $fresh = ((Get-Date) - (Get-Item -LiteralPath $path).LastWriteTime).TotalDays -lt 30 }
    if (-not $fresh) {
        try {
            [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
            $tmp = $path + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
            Invoke-WebRequest -UseBasicParsing -Uri $Url -OutFile $tmp -TimeoutSec 40 -UserAgent 'digital-checkup/0.1'
            Move-Item -LiteralPath $tmp -Destination $path -Force
        } catch { }
    }
    $tab = @{}
    try {
        $txt = [System.IO.File]::ReadAllText($path, [System.Text.Encoding]::UTF8)
        $re = $Key + ':\s*0x([0-9A-Fa-f]+)\s*\r?\n\s*name:\s*(?:''((?:[^'']|'''')*)''|"([^"]*)"|(.+))'
        foreach ($m in [regex]::Matches($txt, $re)) {
            $nm = $m.Groups[2].Value
            if (-not $nm) { $nm = $m.Groups[3].Value }
            if (-not $nm) { $nm = $m.Groups[4].Value }
            $tab[[Convert]::ToInt32($m.Groups[1].Value, 16)] = $nm.Replace("''", "'").Trim()
        }
    } catch { }
    return $tab
}
$company = Get-SigTable 'bt_company_ids.yaml' 'https://bitbucket.org/bluetooth-SIG/public/raw/main/assigned_numbers/company_identifiers/company_identifiers.yaml' 'value'
$member = Get-SigTable 'bt_member_uuids.yaml' 'https://bitbucket.org/bluetooth-SIG/public/raw/main/assigned_numbers/uuids/member_uuids.yaml' 'uuid'

$CodMajor = @{ 1 = 'パソコン'; 2 = 'スマホ'; 3 = 'ネットワーク機器'; 4 = 'オーディオ'; 5 = '入力機器'; 6 = 'カメラ・プリンター'; 7 = 'ウェアラブル'; 8 = 'おもちゃ'; 9 = '健康機器' }
$paired = New-Object System.Collections.ArrayList
try {
    $seenA = @{}
    foreach ($d in @(Get-PnpDevice -ErrorAction Stop | Where-Object { $_.InstanceId -match '^(BTHENUM|BTHLE)\\DEV_' })) {
        $id = [string]$d.InstanceId
        $m = [regex]::Match($id, 'DEV_([0-9A-Fa-f]{12})')
        if (-not $m.Success) { continue }
        $addr = [Convert]::ToInt64($m.Groups[1].Value, 16)
        if ($seenA.ContainsKey($addr)) { continue }
        $seenA[$addr] = $true
        $con = $null; $cod = $null
        try { $con = (Get-PnpDeviceProperty -InstanceId $id -KeyName '{83DA6326-97A6-4088-9453-A1923F573B29} 15' -ErrorAction SilentlyContinue).Data } catch { }
        try { $cod = (Get-PnpDeviceProperty -InstanceId $id -KeyName '{2BD67D8B-8BEB-48D5-87E0-6CDA3428040A} 10' -ErrorAction SilentlyContinue).Data } catch { }
        $kind = $null
        if ($cod -is [int] -or $cod -is [uint32] -or $cod -is [long]) { $mj = ([int64]$cod -shr 8) -band 0x1F; if ($CodMajor.ContainsKey([int]$mj)) { $kind = $CodMajor[[int]$mj] } }
        [void]$paired.Add(@{ addr = $addr; name = ([string]$d.FriendlyName).Trim(); connected = [bool]$con; kind = $kind })
    }
} catch { }

# ---- 3. wait for the listener ----
$rows = New-Object System.Collections.ArrayList
$runErr = $null
try {
    foreach ($ln in @($ps.EndInvoke($async))) {
        $t = ([string]$ln).Trim()
        if ($t.StartsWith('{')) { try { [void]$rows.Add(($t | ConvertFrom-Json)) } catch { } }
    }
    if ($ps.Streams.Error.Count -gt 0) { $runErr = [string]$ps.Streams.Error[0] }
} catch { $runErr = [string]$_.Exception.Message }
finally { $ps.Dispose(); $rs.Close(); $rs.Dispose() }

$pairedAwayAll = @($paired | ForEach-Object { [ordered]@{ name = $(if ($_.name) { $_.name } else { '名前なし' }); kind = $_.kind; connected = $_.connected } })
if ($runErr -and $rows.Count -eq 0) { return (New-BtFail 'Bluetooth がオフか無いようです' $pairedAwayAll) }
$st = $null
foreach ($r in $rows) { if ($r.k -eq 'stopped' -and $r.e -and $r.e -ne 'Success') { $st = [string]$r.e; break } }
if ($st) {
    $why = switch ($st) { 'RadioNotAvailable' { 'Bluetooth がオフ、または無い' } 'DisabledByUser' { 'Bluetooth がオフ' } 'NotSupported' { 'この PC は Bluetooth の探索に対応していない' } default { $st } }
    return (New-BtFail $why $pairedAwayAll)
}

# ---- 4. analyse (the address is only a grouping key here) ----
function Get-ShortName {
    param([string]$Name)
    $n = [regex]::Replace($Name, '[,\s]+(Inc\.?|Corp\.?|Corporation|Co\.,? ?Ltd\.?|Ltd\.?|LLC|GmbH|B\.V\.|d\.o\.o\.|Oy|AB|AG|S\.A\.|Limited|Company)\.?(?=$|[,\s])', '', 'IgnoreCase')
    $n = [regex]::Replace($n, '[,\s]+$', '').Trim()
    if ($n) { return $n } else { return $Name }
}
function ConvertFrom-HexStr {
    param([string]$H)
    if (-not $H) { return , (New-Object byte[] 0) }
    $b = New-Object byte[] ($H.Length / 2)
    for ($i = 0; $i -lt $b.Length; $i++) { $b[$i] = [Convert]::ToByte($H.Substring($i * 2, 2), 16) }
    return , $b
}
$TrackerUuid = @{
    0xFEED = @('Tile', 'サービス UUID 0xFEED（Tile）'); 0xFEEC = @('Tile', 'サービス UUID 0xFEEC（Tile）')
    0xFD5A = @('Samsung SmartTag 系', 'サービス UUID 0xFD5A（Samsung SmartThings Find）'); 0xFE33 = @('Chipolo', 'サービス UUID 0xFE33（Chipolo）')
}
$AppleType = @{ 0x07 = 'AirPods などのイヤホン'; 0x0C = 'Apple 機器（Handoff）'; 0x0F = 'Apple 機器'; 0x10 = 'Apple 機器（iPhone・Mac など）'
    0x09 = 'Apple 機器（AirPlay）'; 0x05 = 'Apple 機器（AirDrop）'; 0x06 = 'Apple 機器（HomeKit）'; 0x0B = 'Apple Watch'
    0x0D = 'Apple 機器（テザリング）'; 0x0E = 'Apple 機器（テザリング）'; 0x03 = 'Apple 機器（AirPrint）'; 0x08 = 'Apple 機器（Siri）' }
$Appearance = @{ 1 = 'スマホ'; 2 = 'パソコン'; 3 = '腕時計'; 4 = '時計'; 5 = 'ディスプレイ'; 6 = 'リモコン'; 7 = 'メガネ型'; 8 = 'タグ'; 9 = 'キーホルダー型'
    10 = 'プレーヤー'; 11 = 'バーコードリーダー'; 12 = '温度計'; 13 = '心拍計'; 14 = '血圧計'; 15 = '入力機器'; 16 = '血糖計'; 17 = 'ランニング機器'
    18 = '自転車機器'; 19 = '制御機器'; 20 = 'ネットワーク機器'; 21 = 'センサー'; 22 = '照明'; 23 = '家電'; 24 = 'IP 機器'; 25 = '環境センサー'
    26 = '体重計'; 27 = '医療機器'; 49 = 'オーディオ機器'; 50 = '医療機器'; 51 = 'スポーツ機器' }
$SvcKind = @{ 0x180D = '心拍計'; 0x1812 = '入力機器（キーボード・マウス等）'; 0x181A = '環境センサー'; 0x180F = 'バッテリー付き機器'; 0xFE2C = 'Google Fast Pair 対応機器'
    0xFE9F = 'Google 製品'; 0x1802 = 'アラート機器'; 0x1816 = '自転車センサー'; 0x1818 = '自転車パワーメーター'; 0x181D = '体重計'; 0xFD6F = '接触確認アプリ' }

$byAddr = @{}
$classicNames = New-Object System.Collections.ArrayList
foreach ($r in $rows) {
    if ($r.k -eq 'classic') { if ($r.n) { [void]$classicNames.Add([string]$r.n) }; continue }
    if ($r.k -ne 'ble') { continue }
    $key = [string]$r.a
    if (-not $byAddr.ContainsKey($key)) {
        $byAddr[$key] = @{ r = (New-Object System.Collections.Generic.List[int]); t = (New-Object System.Collections.Generic.List[double]); n = ''
            mf = @{}; svc = (New-Object System.Collections.Generic.HashSet[int]); sd = @{}; app = $null; addr = [int64]$r.a }
    }
    $g = $byAddr[$key]
    $g.r.Add([int]$r.r); $g.t.Add([double]$r.t)
    if ($r.n -and -not $g.n) { $g.n = [string]$r.n }
    foreach ($m in @($r.mf)) { if ($null -eq $m) { continue }; $c = [int]$m.c; if (-not $g.mf.ContainsKey($c)) { $g.mf[$c] = New-Object System.Collections.Generic.HashSet[string] }; [void]$g.mf[$c].Add([string]$m.d) }
    foreach ($u in @($r.u)) {
        $mm = [regex]::Match([string]$u, '^0000([0-9a-f]{4})-0000-1000-8000-00805f9b34fb$', 'IgnoreCase')
        if ($mm.Success) { [void]$g.svc.Add([Convert]::ToInt32($mm.Groups[1].Value, 16)) }
    }
    foreach ($s in @($r.ds)) {
        if ($null -eq $s) { continue }
        $t = [int]$s.t; $b = ConvertFrom-HexStr ([string]$s.d)
        if ($t -eq 2 -or $t -eq 3) { for ($i = 0; $i -lt $b.Length - 1; $i += 2) { [void]$g.svc.Add([int]$b[$i] -bor ([int]$b[$i + 1] -shl 8)) } }
        elseif ($t -eq 0x16 -and $b.Length -ge 2) {
            $v = [int]$b[0] -bor ([int]$b[1] -shl 8)
            [void]$g.svc.Add($v)
            if (-not $g.sd.ContainsKey($v)) { $g.sd[$v] = New-Object System.Collections.Generic.HashSet[string] }
            $rest = ''; if ($b.Length -gt 2) { $rest = (($b[2..($b.Length - 1)] | ForEach-Object { $_.ToString('x2') }) -join '') }
            [void]$g.sd[$v].Add($rest)
        }
        elseif ($t -eq 0x19 -and $b.Length -ge 2) { $g.app = (([int]$b[0] -bor ([int]$b[1] -shl 8)) -shr 6) }
        elseif (($t -eq 8 -or $t -eq 9) -and -not $g.n) { $g.n = [System.Text.Encoding]::UTF8.GetString($b) }
    }
}

$pairedByAddr = @{}; $pairedByName = @{}
foreach ($p in $paired) { $pairedByAddr[[int64]$p.addr] = $p; if ($p.name) { $pairedByName[$p.name.ToLower()] = $p } }
$devices = New-Object System.Collections.ArrayList
$usedPairs = @{}
foreach ($g in $byAddr.Values) {
    $rs2 = @($g.r | Sort-Object)
    $rssi = $rs2[[int][Math]::Floor($rs2.Count / 2)]
    if ($rssi -ge -55) { $tier = 'すぐ近く'; $tord = 0 } elseif ($rssi -ge -75) { $tier = '近く'; $tord = 1 } else { $tier = '離れている'; $tord = 2 }
    $seen = [int][Math]::Round((($g.t | Measure-Object -Maximum).Maximum) - (($g.t | Measure-Object -Minimum).Minimum))
    $makers = New-Object System.Collections.ArrayList; $kinds = New-Object System.Collections.ArrayList
    $tracker = $null; $tnote = ''
    foreach ($cid in $g.mf.Keys) {
        if ($company.ContainsKey($cid)) { [void]$makers.Add((Get-ShortName $company[$cid])) } else { [void]$makers.Add('会社番号 0x{0:X4}' -f $cid) }
        if ($cid -eq 0x004C) {
            foreach ($d in $g.mf[$cid]) {
                $b = ConvertFrom-HexStr $d
                if ($b.Length -gt 0 -and $AppleType.ContainsKey([int]$b[0])) { [void]$kinds.Add($AppleType[[int]$b[0]]) }
                if ($b.Length -ge 2 -and $b[0] -eq 0x12 -and $b[1] -eq 0x19) {
                    $tracker = 'Apple Find My 系'
                    $tnote = 'Apple の Find My 用の信号（会社番号 0x004C・タイプ 0x12・長さ 0x19）。AirTag など持ち主から離れた追跡タグが出す形だが、持ち主から離れた iPhone や AirPods も同じ形を出すことがある'
                }
            }
        } elseif ($cid -eq 0x0006) { [void]$kinds.Add('Windows 機器') }
    }
    foreach ($v in @($g.svc | Sort-Object)) {
        if ($TrackerUuid.ContainsKey($v) -and -not $tracker) { $tracker = $TrackerUuid[$v][0]; $tnote = $TrackerUuid[$v][1] + '。見えただけで、持ち主の物かどうかは分からない' }
        if ($v -eq 0xFEAA -and -not $tracker -and $g.sd.ContainsKey($v)) {
            foreach ($d in $g.sd[$v]) {
                if ($d.Length -ge 2 -and ($d.Substring(0, 2) -eq '40' -or $d.Substring(0, 2) -eq '41')) {
                    $tracker = 'Google Find My Device 系'; $tnote = 'サービス 0xFEAA のフレームタイプ 0x' + $d.Substring(0, 2) + '（Google の Find My Device ネットワークの形）'
                }
            }
        }
        if ($SvcKind.ContainsKey($v)) { [void]$kinds.Add($SvcKind[$v]) }
        if ($member.ContainsKey($v) -and $makers.Count -eq 0 -and @(0x180D, 0x1812, 0x181A, 0x180F) -notcontains $v) { [void]$makers.Add((Get-ShortName $member[$v])) }
    }
    if ($null -ne $g.app -and $Appearance.ContainsKey([int]$g.app)) { [void]$kinds.Add($Appearance[[int]$g.app]) }
    $p = $null
    if ($pairedByAddr.ContainsKey([int64]$g.addr)) { $p = $pairedByAddr[[int64]$g.addr] }
    elseif ($g.n -and $pairedByName.ContainsKey($g.n.ToLower())) { $p = $pairedByName[$g.n.ToLower()] }
    if ($tracker -and -not $p) { $kinds.Insert(0, '追跡タグらしい') }
    if ($p) { $usedPairs[[int64]$p.addr] = $true }
    [void]$devices.Add([ordered]@{
        name = [string]$g.n; makers = @($makers | Select-Object -Unique); kinds = @($kinds | Select-Object -Unique)
        rssi = $rssi; tier = $tier; tierOrd = $tord; seenSec = $seen
        paired = [bool]$p; pairedName = $(if ($p -and $p.name) { $p.name } else { $null }); connected = [bool]($p -and $p.connected)
        tracker = $(if ($p) { $null } else { $tracker }); trackerNote = $(if ($tracker -and -not $p) { $tnote } else { '' }); via = 'ble'
    })
}
$have = @{}
foreach ($d in $devices) { if ($d.name) { $have[([string]$d.name).ToLower()] = $true } }
foreach ($nm in @($classicNames | Select-Object -Unique)) {
    if ($have.ContainsKey($nm.ToLower())) { continue }
    $p = $pairedByName[$nm.ToLower()]
    [void]$devices.Add([ordered]@{
        name = $nm; makers = @(); kinds = @('従来型 Bluetooth'); rssi = $null; tier = '不明'; tierOrd = 3; seenSec = $null
        paired = [bool]$p; pairedName = $(if ($p) { $nm } else { $null }); connected = $false; tracker = $null; trackerNote = ''; via = 'classic'
    })
}
$away = New-Object System.Collections.ArrayList
foreach ($p in $paired) {
    if ($usedPairs.ContainsKey([int64]$p.addr) -or ($p.name -and $have.ContainsKey($p.name.ToLower()))) { continue }
    [void]$away.Add([ordered]@{ name = $(if ($p.name) { $p.name } else { '名前なし' }); kind = $p.kind; connected = $p.connected })
}
$sorted = @($devices | Sort-Object @{ e = { if ($_.tracker) { 0 } else { 1 } } }, @{ e = { $_.tierOrd } }, @{ e = { if ($null -ne $_.rssi) { - [int]$_.rssi } else { 999 } } })
$ntrk = @($sorted | Where-Object { $_.tracker }).Count
$npair = @($sorted | Where-Object { $_.paired }).Count

[ordered]@{
    ok = $true; seconds = $Seconds; count = $sorted.Count; pairedNear = $npair; trackers = $ntrk
    companyTable = [bool]($company.Count -gt 0)
    devices = $sorted
    pairedAway = @($away.ToArray())
    note = 'ランダムアドレスの機器は、スキャン中にアドレスが変わると別の機器として数えられます。アドレスは保存していません。'
}
