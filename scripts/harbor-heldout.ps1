# Held-out Harbor runs for Configurations A, B, and Best.
# Task ids come from HELDOUT.md (one markdown bullet per SWE-rebench task).
# Set HARBOR_DATASET to the registry name@version from `harbor datasets list`.
param(
    [ValidateSet("A", "B", "Best", "all")]
    [string]$Config = "all",
    [string]$Dataset = $env:HARBOR_DATASET
)

$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

if (-not (Test-Path ".env")) {
    throw "Missing .env. Harbor needs GEMINI_API_KEY and NVIDIA_API_KEY."
}
if (-not (Test-Path "HELDOUT.md")) {
    throw "HELDOUT.md is not in the repo yet. Write the held-out SWE-rebench task ids before this script."
}
if (-not $Dataset) {
    throw "Set HARBOR_DATASET to the Harbor dataset name@version. List candidates with: harbor datasets list"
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
        [string[]]$ExtraArgs
    )
    Write-Host "Harbor $Name -> $Model ($($tasks.Count) tasks)"
    & $harbor run `
        -a pi `
        -m $Model `
        --agent-kwarg "version=1.10.0" `
        --env-file .env `
        -d $Dataset `
        @include `
        -o "runs/$Name" `
        --job-name $Name `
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
            throw @"
Configuration Best is the routed plugin. Harbor's installed Pi agent only loads its own max-turns extension, not plugin/index.mjs, so a harbor run cannot apply setModel inside the SWE-rebench container yet.
Prove the switch with: node scripts/smoke-test.mjs
A and B below are the pinned Harbor runs.
"@
        }
    }
}
