# json.ps1 - thin wrappers around ConvertTo-Json for Windows PowerShell 5.1.
# ASCII only. Always -Depth 20 -Compress. Guards single-element / empty arrays.

function ConvertTo-DcJson {
    param($Object)
    if ($null -eq $Object) { return 'null' }
    return (ConvertTo-Json -InputObject $Object -Depth 20 -Compress)
}

# Force a JSON array even for 0 or 1 items (5.1 collapses them otherwise).
function ConvertTo-DcJsonArray {
    param($Items)
    $a = [object[]]@($Items | Where-Object { $true })
    if ($a.Count -eq 0) { return '[]' }
    return (ConvertTo-Json -InputObject $a -Depth 20 -Compress)
}

function ConvertTo-DcJsonString {
    param($Text)
    if ($null -eq $Text) { return 'null' }
    $Text = [string]$Text
    return (ConvertTo-Json -InputObject $Text -Compress)
}

# Build {"k1":<raw json 1>,"k2":<raw json 2>} from name -> already-serialized JSON.
function Join-DcJsonObject {
    param($Map)
    $sb = New-Object System.Text.StringBuilder
    [void]$sb.Append('{')
    $first = $true
    foreach ($k in $Map.Keys) {
        if (-not $first) { [void]$sb.Append(',') }
        $first = $false
        [void]$sb.Append((ConvertTo-DcJsonString ([string]$k)))
        [void]$sb.Append(':')
        $v = $Map[$k]
        if ([string]::IsNullOrEmpty($v)) { $v = 'null' }
        [void]$sb.Append($v)
    }
    [void]$sb.Append('}')
    return $sb.ToString()
}

function ConvertFrom-DcJson {
    param([string]$Text)
    if ([string]::IsNullOrWhiteSpace($Text)) { return $null }
    return (ConvertFrom-Json -InputObject $Text)
}
