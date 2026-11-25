param([string]$KeyPath = (Join-Path $env:LOCALAPPDATA 'Longdao\secrets\alipay.key'))
$ErrorActionPreference = 'Stop'
$target = [System.IO.Path]::GetFullPath($KeyPath)
$workspace = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..')).TrimEnd('\') + '\'
if ($target.StartsWith($workspace, [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Store the master key outside the project directory.' }
if (Test-Path -LiteralPath $target) { throw 'Key already exists. Never overwrite it: historical payments require the original key.' }
$directory = [System.IO.Path]::GetDirectoryName($target)
$identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$system = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')
$acl = New-Object System.Security.AccessControl.DirectorySecurity
$acl.SetOwner($identity)
$acl.SetAccessRuleProtection($true, $false)
foreach ($sid in @($identity, $system)) {
  $rule = New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'ContainerInherit,ObjectInherit', 'None', 'Allow')
  $acl.AddAccessRule($rule)
}
if (Test-Path -LiteralPath $directory) { throw 'Use a new dedicated secret directory to avoid changing existing directory permissions.' }
# Create a restricted directory before any key bytes are written.
[System.IO.Directory]::CreateDirectory($directory, $acl) | Out-Null
$bytes = New-Object byte[] 32
$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try {
  $rng.GetBytes($bytes)
  $stream = [System.IO.File]::Open($target, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)
  try {
    $encoded = [System.Text.Encoding]::ASCII.GetBytes([Convert]::ToBase64String($bytes))
    $stream.Write($encoded, 0, $encoded.Length)
  } finally { $stream.Dispose(); if ($encoded) { [Array]::Clear($encoded, 0, $encoded.Length) } }
} finally { $rng.Dispose(); [Array]::Clear($bytes, 0, $bytes.Length) }
Write-Output "Alipay vault key created with restricted ACL: $target"
Write-Output 'Back up this file separately in an encrypted, access-controlled backup. Never commit it or replace it.'
