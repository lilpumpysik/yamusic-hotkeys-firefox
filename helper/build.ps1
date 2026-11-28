$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$distDir = Join-Path (Split-Path -Parent $scriptDir) 'dist'
New-Item -ItemType Directory -Force -Path $distDir | Out-Null

$cargoBin = Join-Path $env:USERPROFILE '.cargo\bin'
if (Test-Path $cargoBin) {
  $env:PATH = "$cargoBin;$env:PATH"
}

Push-Location $scriptDir
try {
  cargo test
  if ($LASTEXITCODE -ne 0) { throw "cargo test failed ($LASTEXITCODE)" }
  cargo build --release
  if ($LASTEXITCODE -ne 0) { throw "cargo build failed ($LASTEXITCODE)" }
} finally {
  Pop-Location
}

$built = Join-Path $scriptDir 'target\release\yamusic-hotkeys-helper.exe'
$dest = Join-Path $distDir 'yamusic-hotkeys-helper.exe'
Copy-Item -Path $built -Destination $dest -Force
Write-Host "Built: $dest"
