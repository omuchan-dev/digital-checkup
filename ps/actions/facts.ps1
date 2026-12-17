# facts.ps1 - what the fix buttons are allowed to look at: facts the collectors produced (State.Facts),
# the handle table (State.Handles) and the session memory. ASCII only. Nothing here touches the disk.

# Session state of the actions lives in the shared State (memory only). Idempotent.
function Initialize-DcActionState {
    param($State)
    [System.Threading.Monitor]::Enter($State.SyncRoot)
    try {
        if (-not $State.ContainsKey('Log2')) { $State['Log2'] = [System.Collections.ArrayList]::Synchronized((New-Object System.Collections.ArrayList)) }
        foreach ($k in @('Plans', 'Runs', 'Tried', 'NeedReinstall', 'NoInstall')) {
            if (-not $State.ContainsKey($k)) { $State[$k] = [hashtable]::Synchronized(@{}) }
        }
        if (-not $State.ContainsKey('RunSeq')) { $State['RunSeq'] = 0 }
    } finally { [System.Threading.Monitor]::Exit($State.SyncRoot) }
}

# dictionary access that works for hashtables, ordered dictionaries AND the Dictionary[string,object] JavaScriptSerializer returns
function Test-DcHas {
    param($D, [string]$Key)
    if ($D -is [System.Collections.Generic.IDictionary[string, object]]) { return $D.ContainsKey($Key) }
    if ($D -is [System.Collections.IDictionary]) { return $D.Contains($Key) }
    return $false
}
function Get-DcD {
    param($D, [string]$Key)
    if (Test-DcHas $D $Key) { return $D[$Key] }
    return $null
}

# facts.<name> as a dictionary tree (JavaScriptSerializer: case-sensitive keys, tolerant). $null when the part is missing.
function Get-DcFactObj {
    param($State, [string]$Name)
    $json = $State.Facts[$Name]
    if ([string]::IsNullOrEmpty($json)) { return $null }
    Add-Type -AssemblyName System.Web.Extensions
    $ser = New-Object System.Web.Script.Serialization.JavaScriptSerializer
    $ser.MaxJsonLength = [int]::MaxValue
    $ser.RecursionLimit = 300
    return $ser.DeserializeObject($json)
}

# winget table rows the collector saw. Ref scheme (web/judge/book.js annotate): wu<i> = upgrade[i], wl<i> = list[i].
function Get-DcWingetRows {
    param($State, [string]$Which)   # 'upgrade' | 'list'
    $w = Get-DcFactObj $State 'winget'
    if ($null -eq $w) { return $null }
    $rows = Get-DcD $w $Which
    if ($null -eq $rows) { return $null }
    return , @($rows)
}

function Get-DcWingetRow {
    param($State, [string]$Ref)
    $m = [regex]::Match($Ref, '\Aw([ul])([0-9]{1,5})\z')
    if (-not $m.Success) { return $null }
    $rows = Get-DcWingetRows $State $(if ($m.Groups[1].Value -eq 'u') { 'upgrade' } else { 'list' })
    if ($null -eq $rows) { return $null }
    $i = [int]$m.Groups[2].Value
    if ($i -ge $rows.Count) { return $null }
    $r = $rows[$i]
    $id = [string](Get-DcD $r 'id'); $src = [string](Get-DcD $r 'src')
    if ($id -cnotmatch $global:DcRe.WingetId) { return $null }
    if ($src -ne 'winget' -and $src -ne 'msstore') { return $null }
    return @{ ref = $Ref; table = $m.Groups[1].Value; name = [string](Get-DcD $r 'name'); id = $id; ver = [string](Get-DcD $r 'ver'); avail = [string](Get-DcD $r 'avail'); src = $src }
}

# ---- registry handle -> live key ----
function Get-DcHandleInfo {
    param($State, [string]$Handle, [string]$Kind = 'uninstall')
    if ($Handle -cnotmatch $global:DcRe.Handle) { return $null }
    $h = $State.Handles[$Handle]
    if ($null -eq $h -or $h.kind -ne $Kind) { return $null }
    if (@('HKLM', 'HKCU') -cnotcontains $h.hive) { return $null }
    if ([int]$h.view -notin @(0, 32, 64)) { return $null }
    if ([string]$h.sub -cnotmatch $global:DcRe.SafeSub) { return $null }   # odd sub-key names are never touched
    return @{ handle = $Handle; hive = [string]$h.hive; view = [int]$h.view; sub = [string]$h.sub; keyId = ([string]$h.hive + ':' + [int]$h.view + ':' + [string]$h.sub) }
}

$global:DcUninstPath = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'
$global:DcRegValueNames = @('DisplayName', 'DisplayVersion', 'Publisher', 'UninstallString', 'QuietUninstallString', 'InstallLocation',
                            'DisplayIcon', 'SystemComponent', 'WindowsInstaller', 'ModifyPath', 'ParentKeyName', 'ReleaseType')

function Open-DcBase {
    param([string]$Hive, [int]$View)
    $h = if ($Hive -eq 'HKLM') { [Microsoft.Win32.RegistryHive]::LocalMachine } else { [Microsoft.Win32.RegistryHive]::CurrentUser }
    $v = switch ($View) { 64 { [Microsoft.Win32.RegistryView]::Registry64 } 32 { [Microsoft.Win32.RegistryView]::Registry32 } default { [Microsoft.Win32.RegistryView]::Default } }
    return [Microsoft.Win32.RegistryKey]::OpenBaseKey($h, $v)
}

# live values of an Uninstall key. $null = the key is gone. Missing values are ''.
function Read-DcUninstValues {
    param($K)   # @{hive;view;sub}
    $base = Open-DcBase $K.hive $K.view
    try {
        $sk = $null
        try { $sk = $base.OpenSubKey($global:DcUninstPath + '\' + $K.sub) } catch { $sk = $null }
        if ($null -eq $sk) { return $null }
        try {
            $o = @{}
            foreach ($n in $global:DcRegValueNames) {
                $v = $null
                try { $v = $sk.GetValue($n, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } catch { }
                if ($null -eq $v) { $o[$n] = '' } elseif ($v -is [byte[]]) { $o[$n] = [System.Text.Encoding]::GetEncoding(28591).GetString($v) } else { $o[$n] = $v }
            }
            return $o
        } finally { $sk.Close() }
    } finally { $base.Close() }
}

function Test-DcRegKeyExists {
    param($K)
    return ($null -ne (Read-DcUninstValues $K))
}
