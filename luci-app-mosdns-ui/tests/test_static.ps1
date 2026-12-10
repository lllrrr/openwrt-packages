param(
    [string]$Root = (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path))
)

$ErrorActionPreference = "Stop"
$script:Passed = 0
$script:Failed = 0

function Check-Assert {
    param([string]$Name, [bool]$Cond, [string]$Detail = "")
    if ($Cond) {
        $script:Passed++
        Write-Host "  [PASS] $Name" -ForegroundColor Green
    } else {
        $script:Failed++
        $msg = "  [FAIL] $Name"
        if ($Detail) { $msg += " -> $Detail" }
        Write-Host $msg -ForegroundColor Red
    }
}

$ExpectedReadMethods = @("status", "trend", "get_file", "get_upstreams", "get_log")
$ExpectedWriteMethods = @("save_file", "restore_file", "save_upstreams", "restore_upstreams", "probe_upstream", "flush_cache", "restart", "update_rules")

$SampleHosts = @(
    "# MosDNS v5 local hosts mapping",
    "# Syntax: <pattern> <ip1> [ip2...] (# inline comment)",
    "",
    "full:gateway.lan 192.168.1.1 fd00::1",
    "full:ap.lan 192.168.1.2 fd00::2",
    "full:server.lan 192.168.1.10 fd00::10",
    "full:nas.lan 192.168.1.20 fd00::20",
    "full:printer.lan 192.168.1.30",
    "full:switch.lan 192.168.1.40",
    "full:chat.example.com 192.168.1.1",
    "full:dns.example.com 192.168.1.1 fd00::1",
    "# Standalone comment between entries",
    "full:portal.example.com 192.168.1.1 fd00::1",
    "full:monitor.lan 10.0.0.10",
    "full:homeassistant.lan 192.168.1.50",
    "full:homeassistant.local 192.168.1.50",
    "full:blocked.example.com 0.0.0.0",
    "full:time.android.com 203.107.6.88",
    "full:media.lan 192.168.1.60 # inline comment",
    "",
    "# Wildcard domain rewrite (domain: matches root and all subdomains)",
    "domain:vpn.example.com 10.0.0.2",
    "domain:localtest.lan 127.0.0.1"
) -join "`n"

function Test-ValidIp {
    param([string]$Val)
    if ([string]::IsNullOrWhiteSpace($Val) -or $Val.Contains("%") -or $Val.Contains("/")) { return $false }
    $ipObj = $null
    return [System.Net.IPAddress]::TryParse($Val, [ref]$ipObj)
}

function Test-ValidDomainPattern {
    param([string]$Pattern)
    $body = $Pattern
    foreach ($prefix in @("full:", "domain:", "keyword:", "regexp:")) {
        if ($Pattern.StartsWith($prefix)) {
            $body = $Pattern.Substring($prefix.Length)
            if ([string]::IsNullOrEmpty($body)) { return $false }
            if ($prefix -eq "regexp:") {
                try {
                    [void][regex]::new($body)
                    return $true
                } catch {
                    return $false
                }
            }
            break
        }
    }
    if ($body.Contains("://") -or $body.Contains("/") -or $body.Contains(" ")) { return $false }
    return ($body -match '^[A-Za-z0-9._-]+$')
}

function Parse-HostsLine {
    param([string]$Line)
    $trimmed = $Line.Trim()
    if ($trimmed -eq "") {
        return @{ kind = "blank"; raw = $Line }
    }
    if ($trimmed.StartsWith("# [disabled]")) {
        $inner = $trimmed.Substring("# [disabled]".Length).Trim()
        $parsed = Parse-HostsLine -Line $inner
        if ($parsed.kind -eq "rule") {
            $parsed.enabled = $false
            $parsed.raw = $Line
            return $parsed
        }
        return @{ kind = "comment"; raw = $Line }
    }
    if ($trimmed.StartsWith("#")) {
        return @{ kind = "comment"; raw = $Line }
    }

    $codePart = $Line
    $comment = ""
    if ($Line -match '^(.+?)(\s+#.*)$') {
        $codePart = $Matches[1]
        $comment = $Matches[2]
    }

    $tokens = $codePart.Trim() -split '\s+'
    if ($tokens.Count -lt 2) {
        return @{ kind = "invalid"; raw = $Line }
    }
    $ruleToken = $tokens[0]
    $ips = $tokens[1..($tokens.Count - 1)]
    if (-not (Test-ValidDomainPattern $ruleToken)) {
        return @{ kind = "invalid"; raw = $Line }
    }
    foreach ($ip in $ips) {
        if (-not (Test-ValidIp $ip)) {
            return @{ kind = "invalid"; raw = $Line }
        }
    }
    return @{
        kind = "rule"
        enabled = $true
        pattern = $ruleToken
        ips = $ips
        comment = $comment
        raw = $Line
    }
}

function Serialize-HostsEntry {
    param([hashtable]$Entry, [bool]$Dirty = $false)
    if (-not $Dirty -and $Entry.ContainsKey("raw")) {
        return $Entry.raw
    }
    if ($Entry.kind -in @("blank", "comment", "invalid")) {
        return $Entry.raw
    }
    $base = "$($Entry.pattern) $($Entry.ips -join ' ')$($Entry.comment)"
    if (-not $Entry.enabled) {
        return "# [disabled] $base"
    }
    return $base
}

Write-Host "[A] Checking UTF-8 (no BOM) & LF line endings..."
$textExts = @(".sh", ".uc", ".json", ".js", ".css", ".md", ".yaml", ".txt")
$routerRoot = Join-Path $Root "root"
$bomBad = @()
$crlfBad = @()
$checked = 0

Get-ChildItem -Path $Root -Recurse -File | Where-Object { $_.FullName -notmatch '\\tests\\' -and $_.FullName -notmatch '\\\.git\\' } | ForEach-Object {
    if ($textExts -contains $_.Extension -or $_.Name -in @("luci.mosdns", "Makefile", "LICENSE", ".gitattributes", ".gitignore", "99-luci-app-mosdns-ui")) {
        $checked++
        $bytes = [System.IO.File]::ReadAllBytes($_.FullName)
        if ($bytes.Length -ge 3 -and $bytes[0] -eq 0xEF -and $bytes[1] -eq 0xBB -and $bytes[2] -eq 0xBF) {
            $bomBad += $_.FullName.Substring($Root.Length + 1)
        }
        $inRouter = $_.FullName.StartsWith($routerRoot) -or ($_.Name -eq "Makefile")
        if ($inRouter) {
            $text = [System.Text.Encoding]::UTF8.GetString($bytes)
            if ($text.Contains("`r`n")) {
                $crlfBad += $_.FullName.Substring($Root.Length + 1)
            }
        }
    }
}
Check-Assert "Checked $checked project files for UTF-8 without BOM" ($bomBad.Count -eq 0) ($bomBad -join ", ")
Check-Assert "Router-bound files (root/, Makefile) use LF only" ($crlfBad.Count -eq 0) ($crlfBad -join ", ")

Write-Host "[B] Checking OpenWrt packaging structure & Makefile..."
$requiredFiles = @(
    "Makefile",
    "LICENSE",
    ".gitignore",
    ".gitattributes",
    "README.md",
    "deploy.ps1",
    "root\usr\share\mosdns-ui\mosdns_metrics_sample.sh",
    "root\usr\share\mosdns-ui\patch_config.uc",
    "root\etc\uci-defaults\99-luci-app-mosdns-ui"
)
foreach ($rel in $requiredFiles) {
    $fp = Join-Path $Root $rel
    Check-Assert "$rel exists" (Test-Path -LiteralPath $fp) $fp
}

$makefilePath = Join-Path $Root "Makefile"
if (Test-Path -LiteralPath $makefilePath) {
    $mk = Get-Content -Raw -Encoding UTF8 $makefilePath
    Check-Assert "Makefile PKG_VERSION has no v prefix" ($mk -match '(?m)^PKG_VERSION:=\d+\.\d+\.\d+\s*$')
    Check-Assert "Makefile sets LUCI_MINIFY_CSS:=0" ($mk -match '(?m)^LUCI_MINIFY_CSS:=0\s*$')
    Check-Assert "Makefile includes luci.mk" ($mk -match 'luci\.mk')
}

Write-Host "[C] Checking JSON syntax, menu.d, and ACL..."
$menuPath = Join-Path $Root "root\usr\share\luci\menu.d\luci-app-mosdns-ui.json"
$aclPath = Join-Path $Root "root\usr\share\rpcd\acl.d\luci-app-mosdns-ui.json"

if (Test-Path $menuPath) {
    try {
        $menu = Get-Content -Raw -Encoding UTF8 $menuPath | ConvertFrom-Json
        Check-Assert "menu.d valid JSON" $true
        $parent = $menu."admin/services/mosdns"
        Check-Assert "menu order == 45" ($parent.order -eq 45) "got $($parent.order)"
        foreach ($sub in @("overview", "hosts", "upstreams", "rules")) {
            $k = "admin/services/mosdns/$sub"
            Check-Assert "menu child $k exists" ($null -ne $menu.$k)
        }
    } catch {
        Check-Assert "menu.d valid JSON" $false $_.Exception.Message
    }
} else {
    Check-Assert "menu.d exists" $false $menuPath
}

if (Test-Path $aclPath) {
    try {
        $aclObj = Get-Content -Raw -Encoding UTF8 $aclPath | ConvertFrom-Json
        Check-Assert "acl.d valid JSON" $true
        $acl = $aclObj."luci-app-mosdns-ui"
        $readUbus = @($acl.read.ubus."luci.mosdns")
        $writeUbus = @($acl.write.ubus."luci.mosdns")
        $missingRead = $ExpectedReadMethods | Where-Object { $readUbus -notcontains $_ }
        $missingWrite = $ExpectedWriteMethods | Where-Object { $writeUbus -notcontains $_ }
        $overlap = $ExpectedWriteMethods | Where-Object { $readUbus -contains $_ }
        Check-Assert "ACL read methods match contract" ($missingRead.Count -eq 0) ($missingRead -join ", ")
        Check-Assert "ACL write methods match contract" ($missingWrite.Count -eq 0) ($missingWrite -join ", ")
        Check-Assert "ACL read/write separation" ($overlap.Count -eq 0) ($overlap -join ", ")
    } catch {
        Check-Assert "acl.d valid JSON" $false $_.Exception.Message
    }
} else {
    Check-Assert "acl.d exists" $false $aclPath
}

Write-Host "[D] Checking backend/frontend RPC contract alignment..."
$ucPath = Join-Path $Root "root\usr\share\rpcd\ucode\luci.mosdns"
$commonJsPath = Join-Path $Root "htdocs\luci-static\resources\mosdns\common.js"
$allMethods = $ExpectedReadMethods + $ExpectedWriteMethods

if (Test-Path $ucPath) {
    $ucText = Get-Content -Raw -Encoding UTF8 $ucPath
    $missingUc = $allMethods | Where-Object { $ucText -notmatch "\b$_\b" }
    Check-Assert "luci.mosdns implements all 13 RPC methods" ($missingUc.Count -eq 0) ($missingUc -join ", ")
} else {
    Check-Assert "luci.mosdns exists" $false $ucPath
}

if (Test-Path $commonJsPath) {
    $jsText = Get-Content -Raw -Encoding UTF8 $commonJsPath
    $missingJs = $allMethods | Where-Object { -not $jsText.Contains($_) }
    Check-Assert "common.js declares all 13 RPC methods" ($missingJs.Count -eq 0) ($missingJs -join ", ")
} else {
    Check-Assert "common.js exists" $false $commonJsPath
}

Write-Host "[E] Running offline hosts.txt & custom rules validation matrix..."
$lines = $SampleHosts -split "`n"
$parsed = @()
foreach ($ln in $lines) { $parsed += (Parse-HostsLine -Line $ln) }
$roundtrip = ($parsed | ForEach-Object { Serialize-HostsEntry -Entry $_ -Dirty $false }) -join "`n"
Check-Assert "Sample hosts.txt lossless roundtrip" ($roundtrip -eq $SampleHosts)

$rules = @($parsed | Where-Object { $_.kind -eq "rule" })
$dualStack = @($rules | Where-Object { $_.ips.Count -ge 2 })
Check-Assert "Sample hosts parsed 17 rules & 6 dual-stack rules" ($rules.Count -eq 17 -and $dualStack.Count -eq 6)

$toggled = $rules[0].Clone()
$toggled.enabled = $false
$disLine = Serialize-HostsEntry -Entry $toggled -Dirty $true
Check-Assert "# [disabled] serialization" ($disLine -eq "# [disabled] full:gateway.lan 192.168.1.1 fd00::1") $disLine
$reparsed = Parse-HostsLine -Line $disLine
Check-Assert "# [disabled] re-parse preserves enabled=false & dual-stack" ($reparsed.kind -eq "rule" -and -not $reparsed.enabled -and $reparsed.ips.Count -eq 2)

$badCases = @(
    "full:bad.lan 999.1.1.1",
    "full:bad.lan 192.168.1.1/24",
    "full:bad.lan fd00::1%eth0",
    "http://bad.lan 1.1.1.1",
    "onlydomain.lan"
)
$allRejected = $true
foreach ($bc in $badCases) {
    if ((Parse-HostsLine -Line $bc).kind -ne "invalid") { $allRejected = $false }
}
Check-Assert "Invalid hosts lines rejected" $allRejected

$goodCustom = @("example.com", "full:api.example.com", "domain:cdn.example.org", "keyword:tracker", "regexp:^ad\.")
$badCustom = @("http://example.com", "a/b.com", "bad domain.com", "regexp:[unclosed")
$goodOk = ($goodCustom | Where-Object { -not (Test-ValidDomainPattern $_) }).Count -eq 0
$badOk = ($badCustom | Where-Object { Test-ValidDomainPattern $_ }).Count -eq 0
Check-Assert "Valid custom rule patterns accepted" $goodOk
Check-Assert "Invalid custom rule patterns rejected" $badOk

Write-Host "`nSummary: $($script:Passed) passed, $($script:Failed) failed" -ForegroundColor Cyan
if ($script:Failed -gt 0) { exit 1 } else { exit 0 }
