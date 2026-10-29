param(
  [ValidateSet('setup','start','stop','status')][string]$Action = 'status',
  [string]$UvPath = 'uv'
)
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$state = Join-Path $projectRoot '.local/speech-gateway'
$python = Join-Path $state 'venv/Scripts/python.exe'
$pidFile = Join-Path $state 'service.pid'
$url = 'http://127.0.0.1:8001'
if ($Action -eq 'setup') {
  Push-Location $projectRoot
  try {
    if (!(Test-Path -LiteralPath $python)) {
      & $UvPath venv --python 3.11 (Join-Path $state 'venv')
      if ($LASTEXITCODE -ne 0) { throw 'Python environment setup failed' }
    }
    & $UvPath pip install --python $python -r services/speech-gateway/requirements.lock.txt
    if ($LASTEXITCODE -ne 0) { throw 'Speech dependency installation failed' }
    & $python services/speech-gateway/prepare.py
    if ($LASTEXITCODE -ne 0) { throw 'Model preparation failed' }
  } finally { Pop-Location }
  exit 0
}
$service = $null
if (Test-Path -LiteralPath $pidFile) {
  $serviceId = 0
  if (![int]::TryParse([IO.File]::ReadAllText($pidFile).Trim(), [ref]$serviceId)) { throw 'Invalid speech PID file' }
  $service = Get-CimInstance Win32_Process -Filter "ProcessId = $serviceId"
  if ($service -and ($service.ExecutablePath -ne $python -or !$service.CommandLine.Contains('gateway:app'))) {
    throw 'PID does not belong to this speech gateway'
  }
}
if ($Action -eq 'stop') {
  if ($service) {
    $children = Get-CimInstance Win32_Process -Filter "ParentProcessId = $($service.ProcessId)"
    foreach ($child in $children) {
      if ($child.CommandLine -and $child.CommandLine.Contains('gateway:app') -and $child.CommandLine.Contains('services/speech-gateway')) {
        Stop-Process -Id $child.ProcessId -ErrorAction SilentlyContinue
      }
    }
    Stop-Process -Id $service.ProcessId -ErrorAction SilentlyContinue
  }
  if (Test-Path -LiteralPath $pidFile) { Remove-Item -LiteralPath $pidFile }
  Write-Output 'Speech gateway stopped. Models and settings preserved.'
  exit 0
}
$tokenFile = Join-Path $state 'gateway-token.key'
if (!(Test-Path -LiteralPath $tokenFile)) { throw 'Run speech-gateway.ps1 setup first' }
$headers = @{ Authorization = 'Bearer ' + [IO.File]::ReadAllText($tokenFile).Trim() }
if ($Action -eq 'status') {
  if (!$service) { Write-Output 'Speech gateway is not running.'; exit 1 }
  Invoke-RestMethod "$url/ready" -Headers $headers -TimeoutSec 5 | ConvertTo-Json -Compress
  exit 0
}
if ($service) {
  Invoke-RestMethod "$url/ready" -Headers $headers -TimeoutSec 5 | ConvertTo-Json -Compress
  exit 0
}
if (!(Test-Path -LiteralPath $python)) { throw 'Speech Python environment missing' }
if (Get-NetTCPConnection -LocalPort 8001 -State Listen -ErrorAction SilentlyContinue) { throw 'Port 8001 is occupied' }
$logs = Join-Path $state 'logs'
[IO.Directory]::CreateDirectory($logs) | Out-Null
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
$process = Start-Process -FilePath $python -ArgumentList @('-m','uvicorn','gateway:app','--app-dir','services/speech-gateway','--host','127.0.0.1','--port','8001','--log-level','info','--no-access-log') -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $logs "$stamp.stdout.log") -RedirectStandardError (Join-Path $logs "$stamp.stderr.log")
[IO.File]::WriteAllText($pidFile, [string]$process.Id)
for ($attempt = 0; $attempt -lt 240; $attempt++) {
  if ($process.HasExited) { throw "Speech gateway exited. Check $logs" }
  try {
    $ready = Invoke-RestMethod "$url/ready" -Headers $headers -TimeoutSec 1
    if ($ready.ready) { Write-Output "Speech gateway ready: $url"; exit 0 }
  } catch { }
  Start-Sleep -Milliseconds 750
}
throw "Speech gateway is still loading. Check logs in $logs and run status."
