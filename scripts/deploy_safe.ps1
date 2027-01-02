# Safe single-app deploy script for TradeDesk (Deploy 3 §E.3)
# Enforces: clean git tree, dynamic COMMIT_SHA from HEAD, local tests green,
# automatic rollback to demo-ok tag on any live failure, and demo-ready tag on green.
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root
$RollbackTag = "demo-ok-deploy2"

function Invoke-Rollback {
  param([string]$Reason)
  Write-Host "=== LIVE FAILURE: $Reason — ROLLING BACK TO $RollbackTag ===" -ForegroundColor Red
  $OrigRef = (git rev-parse --abbrev-ref HEAD).Trim()
  $WorkDir = "$env:TEMP\tradedesk-rollback-$RollbackTag"
  if (Test-Path $WorkDir) { Remove-Item -Recurse -Force $WorkDir }
  git worktree add --detach $WorkDir $RollbackTag
  try {
    Set-Location "$WorkDir\apps\web"; npm.cmd run build
    Set-Location "$WorkDir\apps\api"; npm.cmd run build
    Set-Location $WorkDir
    $rbSha = (git rev-parse --short HEAD).Trim()
    $stage = "$WorkDir\deploy\single-app"
    New-Item -ItemType Directory -Force -Path "$stage\public", "$stage\dist", "$stage\prisma", "$stage\lcbg_engine", "$stage\config" | Out-Null
    Copy-Item -Recurse -Force "$WorkDir\apps\web\dist\*" "$stage\public\"
    Copy-Item -Recurse -Force "$WorkDir\apps\api\dist\*" "$stage\dist\"
    Copy-Item -Recurse -Force "$WorkDir\apps\api\prisma\*" "$stage\prisma\"
    Copy-Item -Recurse -Force "$WorkDir\services\engine\lcbg_engine\*" "$stage\lcbg_engine\"
    Copy-Item -Recurse -Force "$WorkDir\config\*" "$stage\config\"
    Copy-Item -Force "$Root\deploy\single-app\package.json","$Root\deploy\single-app\requirements.txt","$Root\deploy\single-app\start.sh" "$stage\"
    $rbManifest = (Get-Content "$WorkDir\manifest.single.yml" -Raw) -replace 'COMMIT_SHA:\s*"[^"]*"', "COMMIT_SHA: `"$rbSha`""
    $rbFile = "$env:TEMP\manifest.rollback.$rbSha.yml"
    Set-Content -Path $rbFile -Value $rbManifest -Encoding UTF8
    cf push -f $rbFile -p $stage
    $rbHealth = curl.exe -s https://tradedesk.cfapps.eu10-005.hana.ondemand.com/api/v1/health | ConvertFrom-Json
    Write-Host "ROLLBACK /health: commitSha=$($rbHealth.commitSha), dbConnected=$($rbHealth.dbConnected)" -ForegroundColor Yellow
  } finally {
    Set-Location $Root
    git worktree remove --force $WorkDir | Out-Null
  }
  exit 1
}

# 1. Clean working tree check
$dirty = git status --porcelain
if ($dirty) {
  Write-Host "ABORT: Working tree is NOT clean. Commit or clean files before deploying:`n$dirty" -ForegroundColor Red
  exit 1
}

$Sha = (git rev-parse --short HEAD).Trim()
Write-Host "=== Safe Deploy: commit $Sha ===" -ForegroundColor Cyan

# 2. Localhost 9-row event-table API tests + Playwright demo
$env:API_URL = "http://127.0.0.1:3000/api/v1"
$env:WEB_URL = "http://localhost:5173"
python "$Root\scripts\test_event_table.py"
if ($LASTEXITCODE -ne 0) { throw "Event-table API tests FAILED on localhost!" }
python "$Root\artifacts\deploy3_verify.py"
if ($LASTEXITCODE -ne 0) { throw "Playwright demo FAILED on localhost!" }

# 3. Build web (committed .env.production => VITE_API_URL=/api/v1) & api
Set-Location "$Root\apps\web"; npm.cmd run build
Set-Location "$Root\apps\api"; npm.cmd run build
Set-Location $Root

# 4. Stage into deploy/single-app with dynamic COMMIT_SHA (temp manifest keeps git clean)
Remove-Item -Recurse -Force deploy\single-app\public\*, deploy\single-app\dist\*, deploy\single-app\lcbg_engine\*, deploy\single-app\config\* -ErrorAction SilentlyContinue
Copy-Item -Recurse -Force apps\web\dist\* deploy\single-app\public\
Copy-Item -Recurse -Force apps\api\dist\* deploy\single-app\dist\
Copy-Item -Recurse -Force apps\api\prisma\* deploy\single-app\prisma\
Copy-Item -Recurse -Force services\engine\lcbg_engine\* deploy\single-app\lcbg_engine\
Copy-Item -Recurse -Force config\* deploy\single-app\config\

$manifest = (Get-Content "$Root\manifest.single.yml" -Raw) -replace 'COMMIT_SHA:\s*"[^"]*"', "COMMIT_SHA: `"$Sha`""
$tmpManifest = "$env:TEMP\manifest.tradedesk.$Sha.yml"
Set-Content -Path $tmpManifest -Value $manifest -Encoding UTF8

# 5. Push single app `tradedesk`
cf push -f $tmpManifest -p "$Root\deploy\single-app"
if ($LASTEXITCODE -ne 0) { Invoke-Rollback "cf push failed" }

# 6. Verify live /health commitSha == HEAD
$health = curl.exe -s https://tradedesk.cfapps.eu10-005.hana.ondemand.com/api/v1/health | ConvertFrom-Json
if ($health.commitSha -ne $Sha) {
  Invoke-Rollback "Health commitSha mismatch: expected $Sha, got $($health.commitSha)"
}
Write-Host "LIVE /health OK: commitSha=$($health.commitSha)" -ForegroundColor Green

# 7. Run live 9-row event-table API tests AND live Playwright demo
$env:API_URL = "https://tradedesk.cfapps.eu10-005.hana.ondemand.com/api/v1"
$env:WEB_URL = "https://tradedesk.cfapps.eu10-005.hana.ondemand.com"
python "$Root\scripts\test_event_table.py"
if ($LASTEXITCODE -ne 0) { Invoke-Rollback "Live event-table API tests failed" }
python "$Root\artifacts\deploy3_verify.py"
if ($LASTEXITCODE -ne 0) { Invoke-Rollback "Live Playwright demo failed" }

# 8. Tag demo-ready & push tag
git tag -f demo-ready $Sha
git push origin demo-ready --force
Write-Host "=== DEPLOY 3 GREEN — tagged demo-ready ($Sha) ===" -ForegroundColor Green
