# reg.ps1 - small registry readers for collectors. ASCII only.
# Values are read WITHOUT expanding %VAR% (like Python winreg), so UninstallString etc. are the raw text.

function Open-DcRegBase {
    param([string]$Hive, [int]$View = 0)    # Hive: HKLM | HKCU ; View: 64 | 32 | 0
    $h = if ($Hive -eq 'HKLM') { [Microsoft.Win32.RegistryHive]::LocalMachine } else { [Microsoft.Win32.RegistryHive]::CurrentUser }
    $v = switch ($View) { 64 { [Microsoft.Win32.RegistryView]::Registry64 } 32 { [Microsoft.Win32.RegistryView]::Registry32 } default { [Microsoft.Win32.RegistryView]::Default } }
    return [Microsoft.Win32.RegistryKey]::OpenBaseKey($h, $v)
}

# Raw value (string / int / ...) or $null when the key or value does not exist.
function Get-DcRegValue {
    param([string]$Hive, [string]$Path, [string]$Name, [int]$View = 0)
    $base = Open-DcRegBase $Hive $View
    try {
        $k = $base.OpenSubKey($Path)
        if ($null -eq $k) { return $null }
        try { return $k.GetValue($Name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } finally { $k.Close() }
    } finally { $base.Close() }
}

# Same as Python rv(): text, trimmed, '' when missing.
function Get-DcRegText {
    param([string]$Hive, [string]$Path, [string]$Name, [int]$View = 0)
    $v = $null
    try { $v = Get-DcRegValue $Hive $Path $Name $View } catch { }
    if ($null -eq $v) { return '' }
    return ([string]$v).Trim()
}

# One registry value converted for JSON: string / int / long as is, byte[] -> latin1 text, string[] -> joined.
function ConvertTo-DcRegJsonValue {
    param($V)
    if ($null -eq $V) { return '' }
    if ($V -is [byte[]]) { return [System.Text.Encoding]::GetEncoding(28591).GetString($V) }
    if ($V -is [string[]]) { return ($V -join "`n") }
    return $V
}
