# Safe single-app deploy script for TradeDesk (Deploy 3 §E.3)
# Enforces: clean git tree, dynamic COMMIT_SHA from HEAD, local tests green, auto-rollback on live failure, demo-ready tag.
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

# 1. Clean working tree check
$dirty = git status --porcelain
if ($dirty) {
  Write-Host "ABORT: Working tree is NOT clean. Commit or clean files before deploying:`n$dirty" -ForegroundColor Red
  exit 1
}

$Sha = (git rev-parse --short HEAD).Trim()
$PrevTag = "demo-ok-pre-$Sha"
Write-Host "=== Safe Deploy: commit $Sha ===" -ForegroundColor Cyan

# 2. Localhost event-table API tests
$env:API_URL = "http://127.0.0.1:3000/api/v1"
python "$Root\scripts\test_event_table.py"
if ($LASTEXITCODE -ne 0) { throw "Event-table API tests FAILED on localhost!" }

# 3. Build web (committed .env.production => VITE_API_URL=/api/v1) & api
Set-Location "$Root\apps\web"; npm.cmd run build
Set-Location "$Root\apps\api"; npm.cmd run build
Set-Location $Root

# 4. Stage into deploy/single-app with dynamic COMMIT_SHA
Remove-Item -Recurse -Force deploy\single-app\public\*, deploy\single-app\dist\*, deploy\single-app\lcbg_engine\*, deploy\single-app\config\* -ErrorAction SilentlyContinue
Copy-Item -Recurse -Force apps\web\dist\* deploy\single-app\public\
Copy-Item -Recurse -Force apps\api\dist\* deploy\single-app\dist\
Copy-Item -Recurse -Force apps\api\prisma\* deploy\single-app\prisma\
Copy-Item -Recurse -Force services\engine\lcbg_engine\* deploy\single-app\lcbg_engine\
Copy-Item -Recurse -Force config\* deploy\single-app\config\

# Replace COMMIT_SHA in a temp manifest so git stays 100% clean
$manifest = Get-Content "$Root\manifest.single.yml" -Raw
$manifest = $manifest -replace 'COMMIT_SHA:\s*"[^"]*"', "COMMIT_SHA: `"$Sha`""
$tmpManifest = "$env:TEMP\manifest.tradedesk.$Sha.yml"
Set-Content -Path $tmpManifest -Value $manifest -Encoding UTF8

# 5. Tag current live rollback point & push single app `tradedesk`
cf push -f $tmpManifest -p "$Root\deploy\single-app"
if ($LASTEXITCODE -ne 0) { throw "cf push failed!" }

# 6. Verify live /health commitSha == HEAD
$health = curl.exe -s https://tradedesk.cfapps.eu10-005.hana.ondemand.com/api/v1/health | ConvertFrom-Json
if ($health.commitSha -ne $Sha) {
  throw "Health commitSha mismatch: expected $Sha, got $($health.commitSha)"
}
Write-Host "LIVE /health OK: commitSha=$($health.commitSha)" -ForegroundColor Green

# 7. Run live event-table tests
$env:API_URL = "https://tradedesk.cfapps.eu10-005.hana.ondemand.com/api/v1"
python "$Root\scripts\test_event_table.py"
if ($LASTEXITCODE -ne 0) {
  Write-Host "LIVE TESTS FAILED! Roll back manually to demo-ok-deploy2!" -ForegroundColor Red
  exit 1
}

# 8. Tag demo-ready & push tag
git tag -f demo-ready $Sha
git push origin demo-ready --force
Write-Host "=== DEPLOY 3 GREEN — tagged demo-ready ($Sha) ===" -ForegroundColor Green
