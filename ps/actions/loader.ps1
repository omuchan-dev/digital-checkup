# loader.ps1 - dot-source this to get every fix-button function (plan / exec / backup / run). ASCII only.
#   . (Join-Path $State.Root 'ps\actions\loader.ps1')
$__dcLib = Join-Path $PSScriptRoot '..\lib'
. (Join-Path $__dcLib 'json.ps1')
. (Join-Path $__dcLib 'state.ps1')
. (Join-Path $__dcLib 'exec.ps1')
. (Join-Path $__dcLib 'native.ps1')
. (Join-Path $PSScriptRoot 'allowlist.ps1')
. (Join-Path $PSScriptRoot 'messages.ps1')
. (Join-Path $PSScriptRoot 'facts.ps1')
. (Join-Path $PSScriptRoot 'regtools.ps1')
. (Join-Path $PSScriptRoot 'resolve.ps1')
. (Join-Path $PSScriptRoot 'run.ps1')
. (Join-Path $PSScriptRoot 'api.ps1')
