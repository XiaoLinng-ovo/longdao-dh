[CmdletBinding(SupportsShouldProcess)]
param(
    [ValidateSet('Plan', 'Install')][string]$Mode = 'Plan',
    [Parameter(Mandatory)][string]$Manifest,
    [Parameter(Mandatory)][string]$Gate,
    [string]$NodePath = 'D:\NODE\node.exe',
    [string]$TaskName = 'Longdao-Production-Service'
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$manifestPath = (Resolve-Path -LiteralPath $Manifest).Path
$gatePath = (Resolve-Path -LiteralPath $Gate).Path
$node = (Resolve-Path -LiteralPath $NodePath).Path
foreach ($value in @($manifestPath, $gatePath, $node, $root)) {
    if ($value.Contains('"') -or $value.Contains("`r") -or $value.Contains("`n")) { throw 'UNSAFE_TASK_ARGUMENT' }
}
if ($TaskName -notmatch '^[A-Za-z0-9_-]{3,80}$') { throw 'INVALID_TASK_NAME' }
$verification = & $node (Join-Path $PSScriptRoot 'production-artifacts.mjs') verify "--manifest=$manifestPath"
if ($LASTEXITCODE -ne 0) { throw 'ARTIFACT_VERIFICATION_FAILED' }
$release = ($verification -join "`n") | ConvertFrom-Json
$approval = Get-Content -LiteralPath $gatePath -Raw | ConvertFrom-Json
$checkedAt = [DateTimeOffset]::Parse($approval.checkedAt)
$age = [DateTimeOffset]::UtcNow - $checkedAt
if ($approval.status -ne 'passed' -or $approval.release -ne $release.id -or $approval.releaseDigest -ne $release.digest -or $null -eq $approval.blockers -or @($approval.blockers).Count -ne 0 -or $age.TotalHours -gt 24 -or $age.TotalSeconds -lt 0) {
    throw 'FRESH_MATCHING_RELEASE_GATE_REQUIRED'
}
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$action = New-ScheduledTaskAction -Execute $node -WorkingDirectory $root -Argument (
    '"' + (Join-Path $PSScriptRoot 'production-service.mjs') + '" --supervise "--manifest=' + $manifestPath + '" "--gate=' + $gatePath + '"'
)
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $identity
$principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -RestartCount 3 `
    -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -DisallowHardTerminate `
    -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$task = New-ScheduledTask -Action $action -Trigger $trigger -Principal $principal -Settings $settings
$installed = $false
if ($Mode -eq 'Install' -and $PSCmdlet.ShouldProcess($TaskName, 'Register logon recovery task without starting or replacing a task')) {
    if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) { throw 'TASK_ALREADY_EXISTS' }
    Register-ScheduledTask -TaskName $TaskName -InputObject $task | Out-Null
    $installed = $true
}
[pscustomobject]@{
    mode = $Mode; taskName = $TaskName; release = $release.id; trigger = 'Current-user logon';
    installed = $installed; started = $false;
    limits = @('Not a Windows boot service; requires interactive logon.', 'Does not start or repair a public tunnel.', 'Does not stop a running service.')
} | ConvertTo-Json -Depth 3
