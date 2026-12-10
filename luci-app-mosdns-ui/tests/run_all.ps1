param(
    [ValidateSet("static", "live", "all")]
    [string]$Mode = "static",
    [string]$RouterHost = $(if ($env:MOSDNS_UI_TARGET) { $env:MOSDNS_UI_TARGET } else { "root@192.168.1.1" })
)

$ErrorActionPreference = "Stop"
$TestsDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ProjectDir = Split-Path -Parent $TestsDir

Write-Host "========================================" -ForegroundColor Cyan
Write-Host " luci-app-mosdns-ui Test Suite ($Mode)" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan

$failed = 0

if ($Mode -eq "static" -or $Mode -eq "all") {
    Write-Host "`n[1/3] Running static & offline unit tests (test_static.ps1)..." -ForegroundColor Yellow
    & "$TestsDir\test_static.ps1" -Root $ProjectDir
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[FAIL] test_static.ps1 failed with exit code $LASTEXITCODE" -ForegroundColor Red
        $failed++
    } else {
        Write-Host "[PASS] test_static.ps1" -ForegroundColor Green
    }
}

if ($Mode -eq "live" -or $Mode -eq "all") {
    Write-Host "`n[2/3] Running router-side unit tests (test_router_unit.sh)..." -ForegroundColor Yellow
    $unitSh = (Get-Content -Raw -Encoding UTF8 "$TestsDir\test_router_unit.sh") -replace "`r`n", "`n"
    $tmpLocal = [System.IO.Path]::GetTempFileName()
    [System.IO.File]::WriteAllText($tmpLocal, $unitSh, (New-Object System.Text.UTF8Encoding($false)))
    try {
        scp $tmpLocal "${RouterHost}:/tmp/mosdns_test_unit.sh" | Out-Null
        ssh $RouterHost "chmod +x /tmp/mosdns_test_unit.sh && /tmp/mosdns_test_unit.sh; rc=$?; rm -f /tmp/mosdns_test_unit.sh; exit $rc"
        if ($LASTEXITCODE -ne 0) {
            Write-Host "[FAIL] test_router_unit.sh failed with exit code $LASTEXITCODE" -ForegroundColor Red
            $failed++
        } else {
            Write-Host "[PASS] test_router_unit.sh" -ForegroundColor Green
        }
    } finally {
        Remove-Item -Force $tmpLocal -ErrorAction SilentlyContinue
    }

    Write-Host "`n[3/3] Running live E2E tests (test_live_e2e.ps1)..." -ForegroundColor Yellow
    & "$TestsDir\test_live_e2e.ps1" -RouterHost $RouterHost
    if ($LASTEXITCODE -ne 0) {
        Write-Host "[FAIL] test_live_e2e.ps1 failed with exit code $LASTEXITCODE" -ForegroundColor Red
        $failed++
    } else {
        Write-Host "[PASS] test_live_e2e.ps1" -ForegroundColor Green
    }
}

Write-Host "`n========================================" -ForegroundColor Cyan
if ($failed -gt 0) {
    Write-Host " RESULT: $failed suite(s) FAILED" -ForegroundColor Red
    exit 1
} else {
    Write-Host " RESULT: ALL SUITES PASSED" -ForegroundColor Green
    exit 0
}
