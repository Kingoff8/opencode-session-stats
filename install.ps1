# Installs Session stats and Context+ (an override of the built-in Context plugin) for OpenCode Desktop.
#
# One command, downloads the latest plugins from GitHub:
#   irm https://raw.githubusercontent.com/Kingoff8/opencode-session-stats/main/install.ps1 | iex
#
# From a cloned repository:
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
$sourceUrl = "https://github.com/Kingoff8/opencode-session-stats/archive/refs/heads/main.zip"
$scriptDir = ""
$commandPath = $null
if ($MyInvocation.MyCommand) {
    $commandPath = $MyInvocation.MyCommand.Path
}
if ($commandPath) {
    $scriptDir = Split-Path -Parent $commandPath
}
$repo = $scriptDir
$tmpRoot = ""

function Get-Sources {
    param([string]$Dir)
    if ($Dir -ne "" -and (Test-Path (Join-Path $Dir "plugins\session-stats\plugin.toml"))) {
        return $Dir
    }
    $work = Join-Path ([System.IO.Path]::GetTempPath()) ("opencode-session-stats-" + [Guid]::NewGuid().ToString("N"))
    New-Item -ItemType Directory -Force -Path $work | Out-Null
    $zip = Join-Path $work "main.zip"
    Write-Host "Downloading plugins from $sourceUrl"
    try {
        [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
    } catch {
    }
    Invoke-WebRequest -Uri $sourceUrl -OutFile $zip -UseBasicParsing
    Expand-Archive -Path $zip -DestinationPath $work -Force
    $dirs = @(Get-ChildItem $work -Directory | Where-Object { Test-Path (Join-Path $_.FullName "plugins\session-stats\plugin.toml") })
    if ($dirs.Count -eq 0) {
        Write-Host "The downloaded archive does not contain the plugins."
        exit 1
    }
    $script:tmpRoot = $work
    return $dirs[0].FullName
}

if ($AppDir -eq "" -and $env:OC_APP_DIR) {
    $AppDir = $env:OC_APP_DIR
}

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

$repo = Get-Sources $repo
$srcStats = Join-Path $repo "plugins\session-stats"
$srcContext = Join-Path $repo "plugins\context-plus"

New-Item -ItemType Directory -Force -Path (Join-Path $AppDir "plugins") | Out-Null
if (Test-Path $statsDir) { Remove-Item $statsDir -Recurse -Force }
Copy-Item $srcStats $statsDir -Recurse -Force
Write-Host "Installed Session stats 1.4.1 -> $statsDir"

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

if ($tmpRoot -ne "" -and (Test-Path $tmpRoot)) {
    Remove-Item $tmpRoot -Recurse -Force -ErrorAction SilentlyContinue
}

Write-Host ""
Write-Host "Next steps:"
Write-Host "  1. Restart OpenCode Desktop."
Write-Host "  2. Press Enable in the Enable plugin prompts (Session stats, and Context+ unless -NoContext)."
Write-Host "     Context+ replaces a built-in plugin, so the prompt describes it as an override."
