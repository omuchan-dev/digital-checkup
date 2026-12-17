# _demo.ps1 - sample collector (see the COLLECTOR CONTRACT at the top of ps/server.ps1).
# Returns ONE ordered hashtable; the server stores it as facts._demo.
param($Ctx)
[ordered]@{
    ok    = $true
    admin = [bool]$Ctx.IsAdmin
    list  = @('a')     # single-element arrays stay arrays inside the object
}
