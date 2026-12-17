# btsig.ps1 - Bluetooth SIG assigned numbers -> { "company": { "<decimal id>": name }, "member": { "<decimal uuid16>": name } }
# (the regex is the same). Keys are DECIMAL strings of the 0x.... values.
param([string]$Dest)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
. (Join-Path $PSScriptRoot '_common.ps1')

function ConvertFrom-DcSigYaml {
    param([string]$Text, [string]$Key)
    $t = New-Object 'System.Collections.Generic.Dictionary[string,object]'
    $re = New-Object System.Text.RegularExpressions.Regex(($Key + ':\s*0x([0-9A-Fa-f]+)\s*\n\s*name:\s*(?:''((?:[^'']|'''')*)''|"([^"]*)"|([^\r\n]+))'))
    foreach ($m in $re.Matches($Text)) {
        $nm = if ($m.Groups[2].Success) { $m.Groups[2].Value } elseif ($m.Groups[3].Success) { $m.Groups[3].Value } else { $m.Groups[4].Value }
        $nm = $nm.Replace("''", "'").Trim()
        $t[[Convert]::ToInt64($m.Groups[1].Value, 16).ToString()] = $nm
    }
    return $t
}

$base = 'https://bitbucket.org/bluetooth-SIG/public/raw/main/assigned_numbers/'
$company = ConvertFrom-DcSigYaml (Get-DcText ($base + 'company_identifiers/company_identifiers.yaml') 60) 'value'
$member = ConvertFrom-DcSigYaml (Get-DcText ($base + 'uuids/member_uuids.yaml') 60) 'uuid'
if ($company.Count -lt 100) { throw 'btsig: too few company ids' }
$o = New-Object 'System.Collections.Generic.Dictionary[string,object]'
$o['company'] = $company
$o['member'] = $member
$js = New-DcSerializer
Write-DcAtomic $Dest (ConvertTo-Json -InputObject $o -Depth 10 -Compress)
