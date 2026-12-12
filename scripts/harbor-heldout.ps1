# Held-out Harbor runs for Configurations A, B, and Best.
# Task ids come from HELDOUT.md (one markdown bullet per SWE-rebench task).
# Set HARBOR_DATASET to the registry name@version from `harbor datasets list`.
param(
    [ValidateSet("A", "B", "Best", "all")]
    [string]$Config = "all",
    [string]$Dataset = $env:HARBOR_DATASET
)

$ErrorActionPreference = "Stop"
$env:PYTHONUTF8 = "1"
$env:PYTHONIOENCODING = "utf-8"
Set-Location (Split-Path -Parent $PSScriptRoot)
# harbor.exe does not put the repo on sys.path, so the Best agent import needs it.
$env:PYTHONPATH = (Get-Location).Path + $(if ($env:PYTHONPATH) { ";$env:PYTHONPATH" } else { "" })

if (-not (Test-Path ".env")) {
    throw "Missing .env. Harbor needs GEMINI_API_KEY and NVIDIA_API_KEY."
}
if (-not (Test-Path "HELDOUT.md")) {
    throw "HELDOUT.md is not in the repo yet. Write the held-out SWE-rebench task ids before this script."
}
if (-not $Dataset) {
    $datasetLine = Select-String -Path "HELDOUT.md" -Pattern 'Dataset:\s*`([^`]+)`' | Select-Object -First 1
    if ($datasetLine) { $Dataset = $datasetLine.Matches[0].Groups[1].Value }
}
if (-not $Dataset) {
    throw "Set HARBOR_DATASET to the Harbor dataset name@version, or add a Dataset: ``name@version`` line to HELDOUT.md."
}

$tasks = Select-String -Path "HELDOUT.md" -Pattern '^\s*-\s+`?([A-Za-z0-9_./:-]+)`?\s*$' |
    ForEach-Object { $_.Matches[0].Groups[1].Value }
if (-not $tasks -or $tasks.Count -eq 0) {
    throw "HELDOUT.md has no task bullets. Use one '- task-id' line per held-out task."
}

$harbor = Join-Path (Get-Location) ".venv-harbor\Scripts\harbor.exe"
if (-not (Test-Path $harbor)) { $harbor = "harbor" }

$include = @()
foreach ($task in $tasks) { $include += @("-i", $task) }

function Invoke-HarborConfig {
    param(
        [string]$Name,
        [string]$Model,
        [string]$Agent = "pi",
        [string[]]$ExtraArgs
    )
    Write-Host "Harbor $Name -> $Model via $Agent ($($tasks.Count) tasks)"
    & $harbor run `
        -a $Agent `
        -m $Model `
        --agent-kwarg "version=1.10.0" `
        --env-file .env `
        -d $Dataset `
        @include `
        -o "runs/$Name" `
        --job-name $Name `
        --n-concurrent 1 `
        --environment-build-timeout-multiplier 2 `
        --agent-setup-timeout-multiplier 2 `
        @ExtraArgs
    if ($LASTEXITCODE -ne 0) { throw "harbor run $Name failed with exit $LASTEXITCODE" }
}

$selected = if ($Config -eq "all") { @("A", "B", "Best") } else { @($Config) }

foreach ($name in $selected) {
    switch ($name) {
        "A" {
            Invoke-HarborConfig -Name "A" -Model "google/gemini-4-hydrogen" -ExtraArgs @(
                "--api-key-name", "GEMINI_API_KEY"
            )
        }
        "B" {
            Invoke-HarborConfig -Name "B" -Model "nvidia/nemotron-3.5-lightning-30b-a3b" -ExtraArgs @(
                "--api-key-name", "NVIDIA_API_KEY",
                "--base-url", "https://integrate.api.nvidia.com/v1",
                "--agent-kwarg", "model_api=openai-completions"
            )
        }
        "Best" {
            Invoke-HarborConfig -Name "Best" -Model "nvidia/nemotron-3.5-lightning-30b-a3b" -Agent "scripts.harbor_routed_pi_agent:RoutedPi" -ExtraArgs @(
                "--api-key-name", "NVIDIA_API_KEY",
                "--base-url", "https://integrate.api.nvidia.com/v1",
                "--agent-kwarg", "model_api=openai-completions"
            )
        }
    }
}
