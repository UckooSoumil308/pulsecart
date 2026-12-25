<#
.SYNOPSIS
  Shows or toggles a temporary one-line /health regression in api/src/server.js
  for testing Render deploy failures and OpsPilot M8 deploy correlation.
  Never commits or pushes automatically.
#>
param(
  [ValidateSet("break", "revert")]
  [string]$Action = "break"
)

$serverFile = Join-Path $PSScriptRoot "..\api\src\server.js"
$content = Get-Content -Raw $serverFile

$healthyLine = "if (chaosState.failMode) {"
$brokenLine  = "if (true /* SIMULATED_BAD_DEPLOY */ || chaosState.failMode) {"

if ($Action -eq "break") {
  if ($content.Contains($brokenLine)) {
    Write-Host "Already in simulated bad-deploy state." -ForegroundColor Yellow
    exit 0
  }
  $updated = $content.Replace($healthyLine, $brokenLine)
  Set-Content -Path $serverFile -Value $updated -NoNewline
  Write-Host "Applied simulated /health 500 regression in api/src/server.js." -ForegroundColor Cyan
  Write-Host "To test on Render, commit on a branch or main and push manually; revert with:"
  Write-Host "  .\scripts\simulate_bad_deploy.ps1 -Action revert"
} else {
  $updated = $content.Replace($brokenLine, $healthyLine)
  Set-Content -Path $serverFile -Value $updated -NoNewline
  Write-Host "Reverted simulated /health regression in api/src/server.js." -ForegroundColor Green
}
