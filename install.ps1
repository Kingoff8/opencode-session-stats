# Installs Session stats and Context+ (an override of the built-in Context plugin) for OpenCode Desktop.
#
# Usage:
#   powershell -ExecutionPolicy Bypass -File .\install.ps1
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 -NoContext
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 -Uninstall
#   powershell -ExecutionPolicy Bypass -File .\install.ps1 -AppDir "C:\path\to\rune-opencode.stable"

param(
    [switch]$Uninstall,
    [switch]$NoContext,
    [string]$AppDir = ""
)

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $MyInvocation.MyCommand.Path

if ($AppDir -eq "") {
    $names = @("rune-opencode.stable", "rune-opencode.beta", "rune-opencode")
    $found = $null
    foreach ($name in $names) {
        $dir = Join-Path $env:APPDATA $name
        if (Test-Path (Join-Path $dir "opencode.sqlite")) {
            $found = $dir
            break
        }
    }
    if ($null -eq $found) {
        foreach ($name in $names) {
            $dir = Join-Path $env:APPDATA $name
            if (Test-Path $dir) {
                $found = $dir
                break
            }
        }
    }
    if ($null -eq $found) {
        Write-Host "OpenCode Desktop data folder was not found under $env:APPDATA."
        Write-Host "Start OpenCode Desktop once, quit it, and run this script again."
        Write-Host "Or pass -AppDir <path> pointing at your rune-opencode folder."
        exit 1
    }
    $AppDir = $found
}

$statsDir = Join-Path $AppDir "plugins\session-stats"
$overrideDir = Join-Path $AppDir "plugins-override\context"

if ($Uninstall) {
    if (Test-Path $statsDir) { Remove-Item $statsDir -Recurse -Force }
    if (Test-Path $overrideDir) { Remove-Item $overrideDir -Recurse -Force }
    Write-Host "Removed Session stats and Context+ from $AppDir."
    Write-Host "Restart OpenCode Desktop to return to the built-in Context plugin."
    exit 0
}

$srcStats = Join-Path $repo "plugins\session-stats"
$srcContext = Join-Path $repo "plugins\context-plus"
if (-not (Test-Path (Join-Path $srcStats "plugin.toml"))) {
    Write-Host "Plugin sources are missing next to this script: $srcStats"
    exit 1
}

New-Item -ItemType Directory -Force -Path (Join-Path $AppDir "plugins") | Out-Null
if (Test-Path $statsDir) { Remove-Item $statsDir -Recurse -Force }
Copy-Item $srcStats $statsDir -Recurse -Force
Write-Host "Installed Session stats 1.4.0 -> $statsDir"

if (-not $NoContext) {
    if (-not (Test-Path (Join-Path $srcContext "plugin.toml"))) {
        Write-Host "Context+ sources are missing: $srcContext"
        exit 1
    }
    New-Item -ItemType Directory -Force -Path (Join-Path $AppDir "plugins-override") | Out-Null
    if (Test-Path $overrideDir) { Remove-Item $overrideDir -Recurse -Force }
    Copy-Item $srcContext $overrideDir -Recurse -Force
    Write-Host "Installed Context+ 1.0.0 -> $overrideDir (replaces the built-in Context plugin)"
}

Write-Host ""
Write-Host "Next steps:"
Write-Host "  1. Restart OpenCode Desktop."
Write-Host "  2. Press Enable in the Enable plugin prompts (Session stats, and Context+ unless -NoContext)."
Write-Host "     Context+ replaces a built-in plugin, so the prompt describes it as an override."
