# jvn_index.ps1 - JVN iPedia (this year and last year, detail RDF) -> slim index, same shape as the old jvn_index.json
#   { "years":[y-1,y], "built":"YYYY-MM-DD", "entries":[ {id, d, aff:[{v, p, ver:[..]}]} ] }
#   d = DateFirstPublished (10 chars), aff = AffectedItem Name / ProductName / VersionNumber (first 6) (first 40 items)
# Streams the XML with XmlReader; the raw RDF (60-100 MB) is deleted afterwards.
# Matching against the installed software is NOT done here: it is done by the page (web/judge) inside the PC.
param([string]$Dest)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '_common.ps1')

function ConvertTo-DcJsStr {
    param([string]$S)
    if ($null -eq $S) { return '""' }
    $t = $S.Replace('\', '\\').Replace('"', '\"')
    if ($t -match '[\x00-\x1f]') {
        $t = [regex]::Replace($t, '[\x00-\x1f]', { param($m) '\u{0:x4}' -f [int][char]$m.Value })
    }
    return '"' + $t + '"'
}

# Appends one year's entries as JSON objects to $Sb (comma separated). Returns the number of entries.
function Add-DcJvnYear {
    param([string]$Path, [System.Text.StringBuilder]$Sb, [bool]$First)
    $st = New-Object System.Xml.XmlReaderSettings
    $st.DtdProcessing = [System.Xml.DtdProcessing]::Ignore
    $st.IgnoreWhitespace = $true
    $st.CloseInput = $true
    $r = [System.Xml.XmlReader]::Create($Path, $st)
    $n = 0
    try {
        $inVul = $false; $inItem = $false
        $vdepth = 0
        $vid = ''; $pub = ''
        $aff = $null; $iv = ''; $ip = ''; $ivers = $null
        [void]$r.Read()
        while (-not $r.EOF) {
            $nt = $r.NodeType
            if ($nt -eq [System.Xml.XmlNodeType]::Element) {
                $ln = $r.LocalName
                if ($ln -eq 'Vulinfo') {
                    $inVul = $true; $vdepth = $r.Depth; $vid = ''; $pub = ''
                    $aff = New-Object System.Collections.ArrayList
                    if ($r.IsEmptyElement) { $inVul = $false }
                    [void]$r.Read(); continue
                }
                if ($inVul) {
                    $d = $r.Depth
                    if ($ln -eq 'VulinfoID' -and $d -eq $vdepth + 1) { $vid = $r.ReadElementContentAsString(); continue }
                    if ($ln -eq 'DateFirstPublished' -and $d -eq $vdepth + 2) { $pub = $r.ReadElementContentAsString(); continue }
                    if ($ln -eq 'AffectedItem') {
                        $inItem = $true; $iv = ''; $ip = ''; $ivers = New-Object System.Collections.ArrayList
                        [void]$r.Read(); continue
                    }
                    if ($inItem) {
                        if ($ln -eq 'Name') { $iv = $r.ReadElementContentAsString().Trim(); continue }
                        if ($ln -eq 'ProductName') { $ip = $r.ReadElementContentAsString().Trim(); continue }
                        if ($ln -eq 'VersionNumber') { $x = $r.ReadElementContentAsString().Trim(); if ($ivers.Count -lt 6) { [void]$ivers.Add($x) }; continue }
                    }
                }
            } elseif ($nt -eq [System.Xml.XmlNodeType]::EndElement) {
                $ln = $r.LocalName
                if ($ln -eq 'AffectedItem' -and $inItem) {
                    $inItem = $false
                    [void]$aff.Add(@($iv, $ip, $ivers))
                } elseif ($ln -eq 'Vulinfo' -and $inVul) {
                    $inVul = $false
                    if ($vid -ne '' -and $aff.Count -gt 0) {
                        if (-not ($First -and $n -eq 0)) { [void]$Sb.Append(',') }
                        [void]$Sb.Append('{"id":').Append((ConvertTo-DcJsStr $vid)).Append(',"d":').Append((ConvertTo-DcJsStr $pub.Substring(0, [Math]::Min(10, $pub.Length)))).Append(',"aff":[')
                        $k = 0
                        foreach ($a in $aff) {
                            if ($k -ge 40) { break }
                            if ($k -gt 0) { [void]$Sb.Append(',') }
                            [void]$Sb.Append('{"v":').Append((ConvertTo-DcJsStr $a[0])).Append(',"p":').Append((ConvertTo-DcJsStr $a[1])).Append(',"ver":[')
                            $j = 0
                            foreach ($v in $a[2]) { if ($j -gt 0) { [void]$Sb.Append(',') }; [void]$Sb.Append((ConvertTo-DcJsStr $v)); $j++ }
                            [void]$Sb.Append(']}')
                            $k++
                        }
                        [void]$Sb.Append(']}')
                        $n++
                    }
                }
            }
            [void]$r.Read()
        }
    } finally { $r.Close() }
    return $n
}

$now = Get-Date
$years = @(($now.Year - 1), $now.Year)
$sb = New-Object System.Text.StringBuilder(24000000)
[void]$sb.Append('{"years":[').Append($years[0]).Append(',').Append($years[1]).Append('],"built":"').Append($now.ToString('yyyy-MM-dd')).Append('","entries":[')
$ok = 0; $total = 0
foreach ($y in $years) {
    $raw = Join-Path (Split-Path -Parent $Dest) ('jvn_' + $y + '.rdf.tmp')
    try {
        Save-DcDownload ('https://jvndb.jvn.jp/ja/feed/detail/jvndb_detail_' + $y + '.rdf') $raw 120
        $c = Add-DcJvnYear $raw $sb ($total -eq 0)
        $total += $c
        $ok++
    } catch {
        Write-Verbose ('jvn ' + $y + ': ' + $_.Exception.Message)
    } finally { if (Test-Path -LiteralPath $raw) { Remove-Item -LiteralPath $raw -Force -ErrorAction SilentlyContinue } }
}
if ($ok -eq 0) { throw 'jvn: nothing downloaded' }
[void]$sb.Append(']}')
Write-DcAtomic $Dest $sb.ToString()
