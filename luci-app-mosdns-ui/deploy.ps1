<#
.SYNOPSIS
    luci-app-mosdns-ui 一键幂等部署与回滚脚本（Windows PowerShell 5.1+ 兼容）
.DESCRIPTION
    免编译将本仓库中的 rpcd/ucode 后端、ACL、菜单、采样与补丁脚本及前端资源同步至
    OpenWrt / LibWrt 路由器，自动处理 LF 换行与权限、执行 config.yaml 幂等补丁、配置
    crontab 分钟级采样与 /etc/sysupgrade.conf 持久化、重启 rpcd/mosdns 并完成全链路自检。
.EXAMPLE
    .\deploy.ps1 -Target root@192.168.1.1
    $env:MOSDNS_UI_TARGET = "root@192.168.1.1"; .\deploy.ps1
    .\deploy.ps1 -Target root@192.168.1.1 -SkipPatch
    .\deploy.ps1 -Target root@192.168.1.1 -Rollback
#>
[CmdletBinding()]
param(
    [string]$Target = $(if ($env:MOSDNS_UI_TARGET) { $env:MOSDNS_UI_TARGET } else { "root@192.168.1.1" }),
    [switch]$Rollback,
    [switch]$SkipPatch
)

$ErrorActionPreference = "Stop"
$ProjectRoot = $PSScriptRoot

function Invoke-SSH {
    param([string]$Cmd)
    & ssh $Target $Cmd
    if ($LASTEXITCODE -ne 0) {
        throw "SSH command failed (exit=$LASTEXITCODE)"
    }
}

function Invoke-SCP {
    param([string]$LocalPath, [string]$RemotePath)
    & scp $LocalPath "${Target}:${RemotePath}"
    if ($LASTEXITCODE -ne 0) {
        throw "SCP failed: $LocalPath -> ${Target}:${RemotePath} (exit=$LASTEXITCODE)"
    }
}

if ($Rollback) {
    Write-Host "=== [Rollback] 正在回滚 ${Target} 上的 luci-app-mosdns-ui 变更 ===" -ForegroundColor Yellow
    $rollbackCmd = @'
set -e
MOSDNS_DIR="/etc/mosdns"
[ -f /mnt/data/mosdns/config.yaml ] && MOSDNS_DIR="/mnt/data/mosdns"

if [ -f "${MOSDNS_DIR}/config.yaml.pre-ui.bak" ]; then
    cp -f "${MOSDNS_DIR}/config.yaml.pre-ui.bak" "${MOSDNS_DIR}/config.yaml"
    echo "[rollback] Restored ${MOSDNS_DIR}/config.yaml from pre-ui backup"
else
    echo "[rollback] WARN: ${MOSDNS_DIR}/config.yaml.pre-ui.bak not found"
fi
if [ -f /etc/crontabs/root ]; then
    grep -v 'mosdns_metrics_sample.sh' /etc/crontabs/root > /tmp/crontab.rollback.tmp || true
    mv -f /tmp/crontab.rollback.tmp /etc/crontabs/root
    /etc/init.d/cron restart >/dev/null 2>&1 || true
    echo "[rollback] Removed sampling cron job"
fi
rm -f /tmp/mosdns_stats.jsonl /tmp/mosdns_stats.prev /tmp/mosdns_stats.lock
/etc/init.d/mosdns restart
sleep 2
PID=$(pidof mosdns | awk '{print $1}')
echo "[rollback] MosDNS PID=${PID:-NONE}"
nslookup -type=A example.com 127.0.0.1 | head -n 6
'@
    Invoke-SSH ($rollbackCmd -replace "`r`n", "`n")
    Write-Host "=== [Rollback] 完成 ===" -ForegroundColor Green
    exit 0
}

Write-Host "=== [Deploy] 开始部署 luci-app-mosdns-ui -> ${Target} ===" -ForegroundColor Cyan

# 1. 确保远端目录存在
Write-Host "[1/6] 准备远端目录..."
Invoke-SSH 'mkdir -p /usr/share/rpcd/ucode /usr/share/rpcd/acl.d /usr/share/luci/menu.d /usr/share/mosdns-ui /www/luci-static/resources/view/mosdns /www/luci-static/resources/mosdns'

# 2. 同步后端、ACL、菜单与辅助脚本
Write-Host "[2/6] 同步后端、ACL、菜单与采样/补丁脚本..."
$fileMap = @(
    @{ Local = "root\usr\share\rpcd\ucode\luci.mosdns";                Remote = "/usr/share/rpcd/ucode/luci.mosdns" },
    @{ Local = "root\usr\share\rpcd\acl.d\luci-app-mosdns-ui.json";    Remote = "/usr/share/rpcd/acl.d/luci-app-mosdns-ui.json" },
    @{ Local = "root\usr\share\luci\menu.d\luci-app-mosdns-ui.json";   Remote = "/usr/share/luci/menu.d/luci-app-mosdns-ui.json" },
    @{ Local = "root\usr\share\mosdns-ui\mosdns_metrics_sample.sh";    Remote = "/usr/share/mosdns-ui/mosdns_metrics_sample.sh" },
    @{ Local = "root\usr\share\mosdns-ui\patch_config.uc";             Remote = "/usr/share/mosdns-ui/patch_config.uc" }
)

foreach ($item in $fileMap) {
    $full = Join-Path $ProjectRoot $item.Local
    if (Test-Path -LiteralPath $full) {
        Write-Host "  scp $($item.Local) -> $($item.Remote)"
        Invoke-SCP $full $item.Remote
    } else {
        Write-Host "  skip (not present): $($item.Local)" -ForegroundColor DarkGray
    }
}

# 3. 同步前端静态资源
Write-Host "[3/6] 同步前端资源 (htdocs)..."
$htdocsDir = Join-Path $ProjectRoot "htdocs\luci-static\resources"
if (Test-Path -LiteralPath $htdocsDir) {
    $staticFiles = Get-ChildItem -Path $htdocsDir -Recurse -File
    foreach ($f in $staticFiles) {
        $rel = $f.FullName.Substring($htdocsDir.Length).TrimStart('\') -replace '\\', '/'
        $remotePath = "/www/luci-static/resources/$rel"
        Write-Host "  scp htdocs/.../$rel -> $remotePath"
        Invoke-SCP $f.FullName $remotePath
    }
} else {
    Write-Host "  htdocs/ 不存在，跳过前端同步" -ForegroundColor DarkGray
}

# 4. 执行幂等 config.yaml 补丁
if (-not $SkipPatch) {
    Write-Host "[4/6] 执行 config.yaml 幂等补丁..."
    $patchRemote = @'
set -e
sed -i 's/\r$//' /usr/share/mosdns-ui/patch_config.uc
chmod 0755 /usr/share/mosdns-ui/patch_config.uc
ucode -c /usr/share/mosdns-ui/patch_config.uc
ucode /usr/share/mosdns-ui/patch_config.uc
'@
    Invoke-SSH ($patchRemote -replace "`r`n", "`n")
} else {
    Write-Host "[4/6] 跳过 config.yaml 补丁 (-SkipPatch)" -ForegroundColor DarkGray
}

# 5. 修复 LF/权限、写入 crontab 与 sysupgrade.conf、重启服务
Write-Host "[5/6] 修复换行与权限、更新 crontab/sysupgrade.conf 并重启服务..."
$setupCmd = @'
set -e
for f in \
    /usr/share/rpcd/ucode/luci.mosdns \
    /usr/share/mosdns-ui/mosdns_metrics_sample.sh \
    /usr/share/mosdns-ui/patch_config.uc \
    /usr/share/rpcd/acl.d/luci-app-mosdns-ui.json \
    /usr/share/luci/menu.d/luci-app-mosdns-ui.json
do
    [ -f "$f" ] && sed -i 's/\r$//' "$f"
done
for f in /www/luci-static/resources/mosdns/* /www/luci-static/resources/view/mosdns/*; do
    [ -f "$f" ] && sed -i 's/\r$//' "$f"
done

chmod 0755 \
    /usr/share/rpcd/ucode/luci.mosdns \
    /usr/share/mosdns-ui/mosdns_metrics_sample.sh \
    /usr/share/mosdns-ui/patch_config.uc
chmod 0644 /usr/share/rpcd/acl.d/luci-app-mosdns-ui.json
[ -f /usr/share/luci/menu.d/luci-app-mosdns-ui.json ] && chmod 0644 /usr/share/luci/menu.d/luci-app-mosdns-ui.json

# ucode 语法检查
ucode -c /usr/share/rpcd/ucode/luci.mosdns

# 幂等写入 crontab（若存在旧路径采样项则平滑迁移至 /usr/share/mosdns-ui/mosdns_metrics_sample.sh）
CRON_LINE='* * * * * /usr/share/mosdns-ui/mosdns_metrics_sample.sh'
touch /etc/crontabs/root
if grep -Fq '/root/my_sh/mosdns_metrics_sample.sh' /etc/crontabs/root; then
    sed -i 's|/root/my_sh/mosdns_metrics_sample.sh|/usr/share/mosdns-ui/mosdns_metrics_sample.sh|g' /etc/crontabs/root
    echo "[deploy] Migrated sampling cron entry to /usr/share/mosdns-ui/mosdns_metrics_sample.sh"
elif ! grep -Fq '/usr/share/mosdns-ui/mosdns_metrics_sample.sh' /etc/crontabs/root; then
    printf '%s\n' "$CRON_LINE" >> /etc/crontabs/root
    echo "[deploy] Added sampling cron job"
fi
/etc/init.d/cron reload >/dev/null 2>&1 || /etc/init.d/cron restart >/dev/null 2>&1 || true

# 幂等写入 /etc/sysupgrade.conf
touch /etc/sysupgrade.conf
for entry in \
    /usr/share/rpcd/ucode/luci.mosdns \
    /usr/share/rpcd/acl.d/luci-app-mosdns-ui.json \
    /usr/share/luci/menu.d/luci-app-mosdns-ui.json \
    /usr/share/mosdns-ui/ \
    /www/luci-static/resources/view/mosdns/ \
    /www/luci-static/resources/mosdns/
do
    if ! grep -Fxq "$entry" /etc/sysupgrade.conf; then
        printf '%s\n' "$entry" >> /etc/sysupgrade.conf
        echo "[deploy] Added sysupgrade entry: $entry"
    fi
done

# 清理 LuCI 缓存并重启 rpcd 与 mosdns
rm -rf /tmp/luci-indexcache* /tmp/luci-modulecache*
/etc/init.d/rpcd restart
/etc/init.d/mosdns restart

# 等待 MosDNS API 就绪（最多 10 秒）
READY=0
i=0
while [ "$i" -lt 40 ]; do
    if curl -fsS --max-time 1 http://127.0.0.1:9099/metrics >/dev/null 2>&1; then
        READY=1
        break
    fi
    ucode -e 'sleep(250)'
    i=$((i + 1))
done
if [ "$READY" -ne 1 ]; then
    echo "[deploy] ERROR: MosDNS API 127.0.0.1:9099 not ready! Last logs:"
    tail -n 20 /tmp/mosdns.log
    exit 1
fi

# 初始化首次采样基线
/usr/share/mosdns-ui/mosdns_metrics_sample.sh --init-sample
'@
Invoke-SSH ($setupCmd -replace "`r`n", "`n")

# 6. 全链路自检
Write-Host "[6/6] 执行全链路自检 (:53 / :9099 / ubus)..."
$verifyCmd = @'
set -e
echo "--- DNS :53 check ---"
nslookup -type=A example.com 127.0.0.1 | head -n 6
echo "--- Metrics :9099 check ---"
curl -fsS http://127.0.0.1:9099/metrics | grep -E '^(mosdns_)?(metrics_collector_|cache_)' | head -n 25
echo "--- ubus check ---"
ubus list | grep -Fx 'luci.mosdns'
ubus call luci.mosdns status
'@
Invoke-SSH ($verifyCmd -replace "`r`n", "`n")

Write-Host "=== [Deploy] 部署与全链路验收成功！ ===" -ForegroundColor Green
