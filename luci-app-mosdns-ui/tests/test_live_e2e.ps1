param(
    [string]$RouterHost = $(if ($env:MOSDNS_UI_TARGET) { $env:MOSDNS_UI_TARGET } else { "root@192.168.1.1" })
)

$ErrorActionPreference = "Stop"
$script:Passed = 0
$script:Failed = 0

function Invoke-Ubus {
    param(
        [string]$Method,
        [hashtable]$Payload = @{}
    )
    $json = ($Payload | ConvertTo-Json -Compress -Depth 10)
    $b64 = [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json))
    $cmd = "printf '%s' '$b64' | base64 -d | ubus call luci.mosdns $Method"
    $out = ssh $RouterHost $cmd
    if ($LASTEXITCODE -ne 0) {
        throw "ubus call $Method failed (exit=$LASTEXITCODE): $out"
    }
    return ($out | ConvertFrom-Json)
}

function Assert-Check {
    param(
        [string]$Name,
        [bool]$Condition,
        [string]$Detail = ""
    )
    if ($Condition) {
        $script:Passed++
        Write-Host "  [PASS] $Name" -ForegroundColor Green
    } else {
        $script:Failed++
        $msg = "  [FAIL] $Name"
        if ($Detail) { $msg += " -> $Detail" }
        Write-Host $msg -ForegroundColor Red
    }
}

Write-Host "Backing up live MosDNS files on $RouterHost..." -ForegroundColor Cyan
ssh $RouterHost "mkdir -p /tmp/mosdns_e2e_bak/rules && cp -f /mnt/data/mosdns/hosts.txt /mnt/data/mosdns/config.yaml /tmp/mosdns_e2e_bak/ && cp -f /mnt/data/mosdns/rules/custom-*.txt /tmp/mosdns_e2e_bak/rules/ && [ -f /mnt/data/mosdns/upstreams.json ] && cp -f /mnt/data/mosdns/upstreams.json /tmp/mosdns_e2e_bak/ || true"
if ($LASTEXITCODE -ne 0) { throw "Pre-test backup failed" }

try {
    Write-Host "`n[Case 1] Read-only RPC contract checks..." -ForegroundColor Yellow
    $st = Invoke-Ubus -Method "status"
    Assert-Check "status ok & running" ($st.ok -eq $true -and $st.running -eq $true -and $st.pid -gt 0)
    Assert-Check "status api_ok & rss_kb > 0" ($st.api_ok -eq $true -and $st.rss_kb -gt 0)
    Assert-Check "status upstreams_summary present" ($null -ne $st.upstreams_summary.forward_local -and $null -ne $st.upstreams_summary.forward_native -and $null -ne $st.upstreams_summary.forward_remote)

    foreach ($r in @("1h", "6h", "24h")) {
        $tr = Invoke-Ubus -Method "trend" -Payload @{ range = $r }
        Assert-Check "trend($r) returns ok & h24" ($tr.ok -eq $true -and $null -ne $tr.h24 -and $null -ne $tr.points)
    }

    foreach ($fn in @("hosts", "custom-allow", "custom-block", "custom-direct", "custom-remote")) {
        $gf = Invoke-Ubus -Method "get_file" -Payload @{ name = $fn }
        Assert-Check "get_file($fn) returns sha & content" ($gf.ok -eq $true -and [string]::IsNullOrEmpty($gf.sha) -eq $false)
    }

    $badFileFailed = $false
    try {
        $bf = Invoke-Ubus -Method "get_file" -Payload @{ name = "../etc/passwd" }
        if ($bf.ok -eq $false) { $badFileFailed = $true }
    } catch { $badFileFailed = $true }
    Assert-Check "get_file rejects path traversal" $badFileFailed

    $up = Invoke-Ubus -Method "get_upstreams"
    Assert-Check "get_upstreams returns 3 groups" ($up.ok -eq $true -and $up.groups.Count -eq 3)

    $lg = Invoke-Ubus -Method "get_log" -Payload @{ source = "mosdns"; lines = 20; level = "WARN" }
    Assert-Check "get_log(mosdns, WARN) returns lines" ($lg.ok -eq $true -and $lg.exists -eq $true)
    $lgu = Invoke-Ubus -Method "get_log" -Payload @{ source = "update"; lines = 20 }
    Assert-Check "get_log(update) handles missing or existing gracefully" ($lgu.ok -eq $true)

    Write-Host "`n[Case 2] hosts.txt roundtrip, sha lock, dual-stack DNS & # [disabled]..." -ForegroundColor Yellow
    $hostsFile = Invoke-Ubus -Method "get_file" -Payload @{ name = "hosts" }
    $origHosts = $hostsFile.content
    $origSha = $hostsFile.sha

    # SHA conflict check
    $conflictRes = Invoke-Ubus -Method "save_file" -Payload @{ name = "hosts"; content = $origHosts; sha = "0000deadbeef" }
    Assert-Check "save_file detects sha conflict" ($conflictRes.ok -eq $false -and $conflictRes.stage -eq "conflict")

    # Invalid IP check
    $badHostsRes = Invoke-Ubus -Method "save_file" -Payload @{ name = "hosts"; content = ($origHosts + "`nfull:bad-e2e.lan 999.1.1.1`n"); sha = $origSha }
    Assert-Check "save_file rejects invalid IP at validate stage" ($badHostsRes.ok -eq $false -and $badHostsRes.stage -eq "validate")

    # Append dual-stack test record
    $testRecord = "full:e2e-test.lan 10.254.254.1 fd00:254::1"
    $newHosts = $origHosts.TrimEnd("`n") + "`n" + $testRecord + "`n"
    $saveRes = Invoke-Ubus -Method "save_file" -Payload @{ name = "hosts"; content = $newHosts; sha = $origSha }
    Assert-Check "save_file(hosts) dual-stack save & restart alive" ($saveRes.ok -eq $true -and $saveRes.alive -eq $true)

    $dnsV4 = ssh $RouterHost "nslookup e2e-test.lan 127.0.0.1 2>&1"
    Assert-Check "DNS :53 resolves e2e-test.lan -> 10.254.254.1" ($dnsV4 -match "10\.254\.254\.1")

    # Toggle # [disabled]
    $disabledHosts = $origHosts.TrimEnd("`n") + "`n# [disabled] " + $testRecord + "`n"
    $disRes = Invoke-Ubus -Method "save_file" -Payload @{ name = "hosts"; content = $disabledHosts; sha = $saveRes.new_sha }
    Assert-Check "save_file(hosts) # [disabled] save & restart alive" ($disRes.ok -eq $true -and $disRes.alive -eq $true)

    $dnsDis = ssh $RouterHost "nslookup e2e-test.lan 127.0.0.1 2>&1"
    Assert-Check "Disabled host entry no longer returns 10.254.254.1" (-not ($dnsDis -match "10\.254\.254\.1"))

    # Restore hosts via restore_file
    $restHosts = Invoke-Ubus -Method "restore_file" -Payload @{ name = "hosts" }
    Assert-Check "restore_file(hosts) succeeds" ($restHosts.ok -eq $true -and $restHosts.alive -eq $true)

    Write-Host "`n[Case 3] custom-*.txt validation & empty rule file..." -ForegroundColor Yellow
    $cr = Invoke-Ubus -Method "get_file" -Payload @{ name = "custom-remote" }
    $crSave = Invoke-Ubus -Method "save_file" -Payload @{ name = "custom-remote"; content = $cr.content; sha = $cr.sha }
    Assert-Check "save_file(custom-remote) empty rule set allowed" ($crSave.ok -eq $true -and $crSave.alive -eq $true)

    $ca = Invoke-Ubus -Method "get_file" -Payload @{ name = "custom-allow" }
    $caBad = Invoke-Ubus -Method "save_file" -Payload @{ name = "custom-allow"; content = ($ca.content + "`nhttp://invalid.example.com/path`n"); sha = $ca.sha }
    Assert-Check "save_file(custom-allow) rejects URL pattern" ($caBad.ok -eq $false -and $caBad.stage -eq "validate")

    Write-Host "`n[Case 4] Upstreams management, probe_upstream & unmanaged block integrity..." -ForegroundColor Yellow
    $pidBeforeProbe = (Invoke-Ubus -Method "status").pid
    $probeOk = Invoke-Ubus -Method "probe_upstream" -Payload @{ addr = "quic://223.5.5.5" }
    Assert-Check "probe_upstream(quic://223.5.5.5) reachable" ($probeOk.ok -eq $true -and $probeOk.reachable -eq $true -and $probeOk.latency_ms -gt 0)
    $probeFail = Invoke-Ubus -Method "probe_upstream" -Payload @{ addr = "udp://192.0.2.1:53" }
    Assert-Check "probe_upstream(192.0.2.1) reports unreachable without crashing" ($probeFail.ok -eq $true -and $probeFail.reachable -eq $false)
    $pidAfterProbe = (Invoke-Ubus -Method "status").pid
    Assert-Check "probe_upstream did not restart production :53 mosdns" ($pidBeforeProbe -eq $pidAfterProbe)

    $upNow = Invoke-Ubus -Method "get_upstreams"
    $emptyGroupTest = $upNow.groups | ConvertTo-Json -Depth 10 | ConvertFrom-Json
    foreach ($c in $emptyGroupTest[0].candidates) { $c.enabled = $false }
    $upReject = Invoke-Ubus -Method "save_upstreams" -Payload @{ groups = $emptyGroupTest; sha = $upNow.sha }
    Assert-Check "save_upstreams rejects disabling all candidates in a group" ($upReject.ok -eq $false -and $upReject.stage -eq "validate")

    # Save valid concurrent tweak and verify unmanaged config.yaml blocks are untouched
    $validGroupTest = $upNow.groups | ConvertTo-Json -Depth 10 | ConvertFrom-Json
    $origConc = $validGroupTest[0].concurrent
    $validGroupTest[0].concurrent = $(if ($origConc -eq 2) { 3 } else { 2 })
    $upSave = Invoke-Ubus -Method "save_upstreams" -Payload @{ groups = $validGroupTest; sha = $upNow.sha }
    Assert-Check "save_upstreams valid update succeeds & alive" ($upSave.ok -eq $true -and $upSave.alive -eq $true)

    $unmanagedDiff = ssh $RouterHost "awk '/# BEGIN MANAGED UPSTREAMS/{skip=1;next} /# END MANAGED UPSTREAMS/{skip=0;next} !skip{print}' /tmp/mosdns_e2e_bak/config.yaml > /tmp/cfg_before.txt && awk '/# BEGIN MANAGED UPSTREAMS/{skip=1;next} /# END MANAGED UPSTREAMS/{skip=0;next} !skip{print}' /mnt/data/mosdns/config.yaml > /tmp/cfg_after.txt && cmp -s /tmp/cfg_before.txt /tmp/cfg_after.txt && echo SAME || echo DIFF; rm -f /tmp/cfg_before.txt /tmp/cfg_after.txt"
    Assert-Check "config.yaml outside MANAGED UPSTREAMS is byte-for-byte unchanged" ($unmanagedDiff.Trim() -eq "SAME")

    $upRest = Invoke-Ubus -Method "restore_upstreams"
    Assert-Check "restore_upstreams restores backup & alive" ($upRest.ok -eq $true -and $upRest.alive -eq $true)

    Write-Host "`n[Case 5] flush_cache & restart..." -ForegroundColor Yellow
    $fc = Invoke-Ubus -Method "flush_cache" -Payload @{ tag = "cache_native" }
    Assert-Check "flush_cache(cache_native) ok" ($fc.ok -eq $true)
    $rst = Invoke-Ubus -Method "restart"
    Assert-Check "restart returns alive=true & pid > 0" ($rst.ok -eq $true -and $rst.alive -eq $true -and $rst.pid -gt 0)
}
finally {
    Write-Host "`nRestoring exact pre-test MosDNS files on $RouterHost..." -ForegroundColor Cyan
    ssh $RouterHost "cp -f /tmp/mosdns_e2e_bak/hosts.txt /mnt/data/mosdns/hosts.txt && cp -f /tmp/mosdns_e2e_bak/config.yaml /mnt/data/mosdns/config.yaml && cp -f /tmp/mosdns_e2e_bak/rules/custom-*.txt /mnt/data/mosdns/rules/ && ([ -f /tmp/mosdns_e2e_bak/upstreams.json ] && cp -f /tmp/mosdns_e2e_bak/upstreams.json /mnt/data/mosdns/upstreams.json || true) && rm -rf /tmp/mosdns_e2e_bak && /etc/init.d/mosdns restart"
    Start-Sleep -Seconds 2
    $postDns = ssh $RouterHost "nslookup example.com 127.0.0.1 2>&1"
    if ($postDns -match "Address:") {
        Write-Host "Post-test restore verified: :53 DNS resolution active" -ForegroundColor Green
    } else {
        Write-Host "WARNING: Post-test DNS verification failed!" -ForegroundColor Red
        $script:Failed++
    }
}

Write-Host "`nE2E Summary: $($script:Passed) passed, $($script:Failed) failed" -ForegroundColor Cyan
if ($script:Failed -gt 0) { exit 1 } else { exit 0 }
