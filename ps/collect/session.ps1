# session.ps1 - collector "session": what the fix buttons remember in MEMORY (replaces the old uninstall_tried.json /
# winget_reinstall.json). facts.session = { tried:[], triedKeys:{ "HKLM:64:<sub>": "yyyy-MM-dd HH:mm" }, needReinstall:{ "<winget id>": "<avail>" }, noInstall:{ "<winget id>": "yyyy-MM-dd HH:mm" } }
# `tried` (handles) stays empty on purpose: handles are renumbered at every re-collect, key ids are stable.
param($Ctx)
$State = $Ctx.State
$tk = [ordered]@{}
$nr = [ordered]@{}
$ni = [ordered]@{}
if ($State -and $State.ContainsKey("Tried") -and $State.ContainsKey("NeedReinstall")) {
    foreach ($k in @(@($State.Tried.Keys) | Sort-Object)) { $tk[[string]$k] = [string]$State.Tried[$k] }
    foreach ($k in @(@($State.NeedReinstall.Keys) | Sort-Object)) { $nr[[string]$k] = [string]$State.NeedReinstall[$k] }
    if ($State.ContainsKey("NoInstall")) { foreach ($k in @(@($State.NoInstall.Keys) | Sort-Object)) { $ni[[string]$k] = [string]$State.NoInstall[$k] } }
}
[ordered]@{ tried = @(); triedKeys = $tk; needReinstall = $nr; noInstall = $ni }
