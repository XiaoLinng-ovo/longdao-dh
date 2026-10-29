param(
    [ValidateSet('start', 'stop', 'status')]
    [string]$Action = 'status'
)

$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../.local/dysync'))
$runtime = Join-Path $root 'dotnet'
$publish = Join-Path $root 'publish'
$dll = Join-Path $publish 'dy.net.dll'
$data = Join-Path $root 'data'
$logs = Join-Path $root 'logs'
$pidFile = Join-Path $root 'service.pid'
$url = 'http://127.0.0.1:10101'

function Get-DysyncProcess {
    if (!(Test-Path -LiteralPath $pidFile)) { return $null }
    $serviceId = 0
    if (![int]::TryParse([IO.File]::ReadAllText($pidFile).Trim(), [ref]$serviceId)) {
        throw 'Invalid dysync PID file. No process was modified.'
    }
    $process = Get-CimInstance Win32_Process -Filter "ProcessId = $serviceId"
    if (!$process) { return $null }
    $expectedExe = Join-Path $runtime 'dotnet.exe'
    if ($process.ExecutablePath -ne $expectedExe -or !$process.CommandLine.Contains($dll)) {
        throw 'PID does not belong to this dysync instance. No process was modified.'
    }
    return $process
}

$service = Get-DysyncProcess
if ($Action -eq 'stop') {
    if ($service) { Stop-Process -Id $service.ProcessId -ErrorAction Stop }
    if (Test-Path -LiteralPath $pidFile) { Remove-Item -LiteralPath $pidFile }
    Write-Output 'dysync stopped. Data and downloaded files are preserved.'
    exit 0
}
if ($Action -eq 'status') {
    if (!$service) { Write-Output 'dysync is not running.'; exit 1 }
    $response = Invoke-WebRequest "$url/" -TimeoutSec 10 -UseBasicParsing
    Write-Output "dysync running: PID $($service.ProcessId), HTTP $($response.StatusCode), $url"
    exit 0
}
if ($service) { Write-Output "dysync already running: $url"; exit 0 }
if (!(Test-Path -LiteralPath $dll)) { throw "Published application missing: $dll" }
if (Get-NetTCPConnection -LocalPort 10101 -State Listen -ErrorAction SilentlyContinue) {
    throw 'Port 10101 is occupied. No existing service was stopped.'
}
[IO.Directory]::CreateDirectory($data) | Out-Null
[IO.Directory]::CreateDirectory($logs) | Out-Null
$environment = @{
    DOTNET_ROOT = $runtime
    DOTNET_MULTILEVEL_LOOKUP = '0'
    DOTNET_CLI_TELEMETRY_OPTOUT = '1'
    DOTNET_NOLOGO = '1'
    ASPNETCORE_ENVIRONMENT = 'Production'
}
$previous = @{}
try {
    foreach ($key in $environment.Keys) {
        $previous[$key] = [Environment]::GetEnvironmentVariable($key, 'Process')
        [Environment]::SetEnvironmentVariable($key, $environment[$key], 'Process')
    }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $process = Start-Process -FilePath (Join-Path $runtime 'dotnet.exe') `
        -ArgumentList @("`"$dll`"", "`"$data`"") -WorkingDirectory $publish `
        -WindowStyle Hidden -PassThru `
        -RedirectStandardOutput (Join-Path $logs "$stamp.stdout.log") `
        -RedirectStandardError (Join-Path $logs "$stamp.stderr.log")
    [IO.File]::WriteAllText($pidFile, [string]$process.Id)
} finally {
    foreach ($key in $previous.Keys) {
        [Environment]::SetEnvironmentVariable($key, $previous[$key], 'Process')
    }
}
for ($attempt = 0; $attempt -lt 60; $attempt++) {
    if ($process.HasExited) { throw "dysync exited. Check logs in $logs" }
    try {
        $response = Invoke-WebRequest "$url/" -TimeoutSec 2 -UseBasicParsing
        if ($response.StatusCode -eq 200) {
            $listeners = @(Get-NetTCPConnection -LocalPort 10101 -State Listen -ErrorAction Stop)
            if ($listeners | Where-Object { $_.LocalAddress -ne '127.0.0.1' -or $_.OwningProcess -ne $process.Id }) {
                Stop-Process -Id $process.Id
                throw 'Unexpected listener address or process. dysync was stopped.'
            }
            Write-Output "dysync started: $url"
            Write-Output "Local login details: $(Join-Path $root 'admin-credentials.json')"
            exit 0
        }
    } catch {
        if ($_.Exception.Message -like 'Unexpected listener*') { throw }
    }
    Start-Sleep -Seconds 1
}
Stop-Process -Id $process.Id -ErrorAction SilentlyContinue
throw "dysync did not become healthy within 60 attempts and was stopped. Check $logs"
