# WenFlow environment setup helper (delegates to cross-platform scripts/setup-env.mjs)

param(
    [switch]$EditOnly,
    [switch]$NoPause,
    [switch]$Auto
)

$ErrorActionPreference = 'Stop'

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Definition
$setupMjsPath = Join-Path $scriptDir 'scripts\setup-env.mjs'
if (-not (Test-Path -LiteralPath $setupMjsPath)) {
    Write-Host "Setup script not found: $setupMjsPath" -ForegroundColor Red
    exit 1
}

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Host 'Node.js is required to run setup-env. Please install Node.js >= 22.23.4.' -ForegroundColor Red
    exit 1
}

$nodeArgs = @($setupMjsPath)
if ($EditOnly) {
    $nodeArgs += '--edit'
} elseif ($Auto) {
    $nodeArgs += '--auto'
}

& node @nodeArgs
if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
}

if (-not $NoPause -and -not $EditOnly -and -not $Auto) {
    Write-Host ''
    Write-Host 'Initial setup complete. Press any key to exit...' -ForegroundColor Green
    try {
        $null = $Host.UI.RawUI.ReadKey('NoEcho,IncludeKeyDown')
    } catch {
        Read-Host 'Press Enter to exit'
    }
}
