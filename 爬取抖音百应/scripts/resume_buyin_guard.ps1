param(
    [Parameter(Mandatory = $true)][string]$Workspace,
    [Parameter(Mandatory = $true)][string]$OutDir,
    [Parameter(Mandatory = $true)][string]$PythonLauncher,
    [int]$MinimumFreeMB = 1024,
    [switch]$LoginFirst
)
$ErrorActionPreference = 'Stop'
$stamp = Get-Date -Format 'yyyyMMdd_HHmmss'
$stdout = Join-Path $OutDir "resume_$stamp.stdout.log"
$stderr = Join-Path $OutDir "resume_$stamp.stderr.log"
$guardLog = Join-Path $OutDir "resume_$stamp.guard.log"
$env:PYTHONIOENCODING = 'utf-8'
$env:PYTHONUTF8 = '1'
function Write-Guard([string]$Message) {
    Add-Content -LiteralPath $guardLog -Value "$(Get-Date -Format o) $Message" -Encoding utf8
}
function Stop-CollectorTree([int]$RootId) {
    $processes = @(Get-CimInstance Win32_Process)
    $ids = [System.Collections.Generic.HashSet[int]]::new()
    [void]$ids.Add($RootId)
    do {
        $changed = $false
        foreach ($item in $processes) {
            if ($ids.Contains([int]$item.ParentProcessId) -and $ids.Add([int]$item.ProcessId)) {
                $changed = $true
            }
        }
    } while ($changed)
    Stop-Process -Id $RootId -Force -ErrorAction SilentlyContinue
    foreach ($processId in $ids) {
        if ($processId -ne $RootId) { Stop-Process -Id $processId -Force -ErrorAction SilentlyContinue }
    }
}
$arguments = @(
    '-3.12', '-u', ('"' + (Join-Path $Workspace 'buyin_hot_video.py') + '"'),
    '--batch-date', '2026-10-20', '--industries', 'all', '--subcategories', 'all',
    '--products', '20', '--videos', '20', '--level', '3', '--time-range', '4', '--sort', '2',
    '--delay', '45', '90', '--risk-wait', '300', '--out-dir', ('"' + $OutDir + '"')
)
if ($LoginFirst) {
    $arguments = @('-3.12', '-u', ('"' + (Join-Path $Workspace 'buyin_hot_video.py') + '"'),
        '--login', '--out-dir', ('"' + $OutDir + '"'))
}
$collector = Start-Process -FilePath $PythonLauncher -ArgumentList $arguments `
    -WorkingDirectory $Workspace -WindowStyle Hidden -PassThru `
    -RedirectStandardOutput $stdout -RedirectStandardError $stderr
$state = [ordered]@{
    GuardPid = $PID; CollectorPid = $collector.Id; StartedAt = (Get-Date -Format o)
    OutDir = $OutDir; BatchDate = '2026-10-20'; TimeRange = '4'
    Stdout = $stdout; Stderr = $stderr; GuardLog = $guardLog
    MinimumFreeMB = $MinimumFreeMB; Status = 'running'
    Stage = $(if ($LoginFirst) { 'waiting_for_login' } else { 'collecting' })
}
$statePath = Join-Path $OutDir 'active_run.json'
$state | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding utf8
Write-Guard "CollectorPid=$($collector.Id); stop on risk, 3 incomplete products, or 3 low-memory samples."
$seenLines = 0
$incomplete = 0
$lowMemory = 0
$stopReason = ''
try {
    while (-not $collector.HasExited) {
        Start-Sleep -Seconds 5
        $lines = @(Get-Content -LiteralPath $stdout -Encoding utf8 -ErrorAction SilentlyContinue)
        for ($index = $seenLines; $index -lt $lines.Count; $index++) {
            $line = $lines[$index]
            if ($line -match '\u98ce\u63a7|\u64cd\u4f5c\u8fc7\u4e8e\u9891\u7e41|\u5b89\u5168\u9a8c\u8bc1|RiskControl') {
                $stopReason = "Risk signal: $line"
                break
            }
            if ($line -match '->.* / \u5f85\u8865\u91c7\s*$|\u672c\u6b21\u672a\u53d6\u5230') { $incomplete++ }
            elseif ($line -match '->.* / \u5b8c\u6210\s*$') { $incomplete = 0 }
            if ($incomplete -ge 3) { $stopReason = 'Three consecutive incomplete products.'; break }
        }
        $seenLines = $lines.Count
        $freeMB = [math]::Floor((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory / 1024)
        if ($freeMB -lt $MinimumFreeMB) { $lowMemory++ } else { $lowMemory = 0 }
        if ($lowMemory -ge 3) { $stopReason = "Low memory: ${freeMB}MB available." }
        if ($stopReason) { Write-Guard "Stopping: $stopReason"; Stop-CollectorTree $collector.Id; break }
        $collector.Refresh()
    }
    $collector.WaitForExit()
    $state.Status = if ($stopReason) { 'stopped_by_guard' } else { 'exited' }
    $state.StopReason = $stopReason
    $state.ExitCode = $collector.ExitCode
    $state.EndedAt = Get-Date -Format o
    Write-Guard "CollectorExitCode=$($collector.ExitCode); Status=$($state.Status)"
} catch {
    Write-Guard "Guard error; stopping collector: $_"
    Stop-CollectorTree $collector.Id
    $state.Status = 'guard_error'
    $state.StopReason = "$_"
    $state.EndedAt = Get-Date -Format o
    throw
} finally {
    $state | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding utf8
}
if ($LoginFirst -and $state.Status -eq 'exited' -and $state.ExitCode -eq 0) {
    Write-Guard 'Login completed; starting collection with the same checkpoints.'
    & $PSCommandPath -Workspace $Workspace -OutDir $OutDir `
        -PythonLauncher $PythonLauncher -MinimumFreeMB $MinimumFreeMB
}
