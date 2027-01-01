# luci-app-cfip (OpenWrt / ImmortalWrt 25.12+)

專為 **OpenWrt 25.12.6+** 與 **ImmortalWrt 25.12.x**（`apk` 套件系統與現代純 JS LuCI）設計的 Cloudflare 優選 IP 插件。支援混合 IP 源自動識別、強制直連防代理繞過、自訂網域 WebSocket `403` 篩選、定時優選與結果自動推送至 GitHub 倉庫。

> 註：OpenWrt / ImmortalWrt **24.10 及更早版本**使用 `opkg`（`.ipk` 格式），無法直接安裝 `.apk`。

---

## 功能特色

- **現代 LuCI 前端**：純 JavaScript (`L.form` / `L.Poll`) + `rpcd` `ubus` 後端，不依賴 `luci-compat`。
- **強制直連防代理繞過**：
  - 自動清除代理環境變數、綁定真實 WAN 出口介面（`ubus` 自動偵測或手動指定）。
  - 以 `cgroupv2 + nftables + ip rule` 僅針對測速進程繞過本機代理插件（OpenClash / Passwall / Passwall2 / HomeProxy / Nikki），不影響 LAN 設備；建立規則前自動冪等清理異常中斷殘留規則。
  - 針對 `honk` / `dae` 等 eBPF 代理提供 `cfst` / `cfip_curl` 專屬進程名隔離。
- **探測與下載完全分離（保護測速源與 Worker 額度）**：
  - **CloudflareST (`cfst`)**：介面一鍵下載/更新（支援全架構），內建 6 組 GitHub 下載加速鏡像與自定義地址。
  - **分離測速管線**：無論是否開啟「自動展開 `/24`」，前段延遲（Ping / HTTPing）、機房篩選（`-cfcolo`）與自訂網域 WS 驗證**一律先走 Cloudflare 官方 0 流量端點 / 驗證網域**；通過後才抽取延遲最低的少量 Top 候選 IP，使用你指定的測速 URL（如自建 Worker）實測下載頻寬。
  - **自建 Cloudflare Workers 助手**：測速 URL 欄位旁附設 **`?`** 按鈕，提供免改代碼版 `worker.js`（環境變數設定 `SECRET_PATH`）、隨機路徑產生器與一鍵複製教學（註：大流量非 HTML 傳輸存在遭 Cloudflare 封鎖網域之風險，請勿綁定主力網域，相關風險須自行承擔）。
  - **智慧跨源換源重測**：出現下載失敗或配額/限流時，自動依 `-dn` 實際測速缺口計算失敗數量（不誤判未測速的 `0.00` 候選列），跳過同主機來源並先以輕量預檢排除 `403`/`404`/`429`/`5xx` 失效源。
  - **內建 `curl` 備援模式**：無需外部二進制檔即可透過 `curl --resolve --interface` 測試 TLS TTFB、下載速度並解析 `CF-RAY` 機房。
  - **HTTPing 與機房對照表**：支援 `-httping` 與 `-cfcolo` 黑/白名單篩選，輸入框旁附設 **`?`** 互動視窗（含 300+ 個全球機房中英文代碼，支援搜尋、點擊勾選與一鍵排除不支援 AI 地區）。
- **自訂網域 / WebSocket 403 驗證與 `/24` 深度展開**：
  - 可填入自己的網域或 WebSocket 端點（例如 `https://your.domain.com/ws` 或 `wss://your.domain.com/ws`），於下載測速前自動剔除邊緣回傳 `403` / `5xx` / 超時的不可用 IP（正確認別 `101 Switching Protocols`）。
  - 開啟「自動展開 `/24`」時走 **3 輪精篩**（Pass 1 子網探針 + WS 預驗 → Pass 2 展開 `/24` 全量走官方 0 流量端點 → Pass 3 抽取 Top 候選下載測速）；關閉時走 **2 輪分離**（Pass 1 直接走官方端點測延遲與 WS 驗證 → Pass 2 抽取 Top 候選下載測速）。
  - 可選擇自動將通過驗證的新發現黃金 `/24` 網段去重寫入「自訂 IP 源」。
- **統一 IP 源管理**：
  - 勾選官方段時優先從 `https://www.cloudflare.com/ips-v4` / `ips-v6` 即時拉取最新網段（離線自動降級內建備份）。
  - 單一輸入框自動識別混用的單一 IP、`IP:PORT#備註`、`[IPv6]:PORT#備註`、CIDR 網段與 `http(s)://` 遠端訂閱網址，自動拉取合併去重。
- **彈性輸出格式**：支援純 IP、完整 CSV，以及帶中文機房標籤格式：`104.21.231.10#SEA(西雅圖):348ms | 27.76 MB/s`。
- **定時自動優選與 GitHub 同步**：
  - 透過 `crond` 依自訂週期執行，並以輕量 `curl` 呼叫 GitHub Contents REST API（無需安裝 `git`），自動取得檔案 `sha` 並在內容無變化時略過提交。
  - 下載加速鏡像與 API 上傳反代完全隔離，避免 PAT Token 傳送給第三方公開下載站。
- **安全與日誌保護**：
  - UCI 設定檔權限鎖定 `0600`，日誌自動將 Token 遮罩為 `<REDACTED>`。
  - **熔斷保護**：若無任何有效通過驗證的 IP，保留本地舊名單並中止覆蓋 GitHub。
  - 底部「運行日誌」支援智慧捲動至最底、旁附「清空日誌」按鈕，且檔案超過 **5MB** 時自動清空重置。

---

## 安裝與升級方式（OpenWrt / ImmortalWrt 25.12+）

### 方式 A：SSH 一鍵全自動安裝與升級（推薦，提供直連版與鏡像版）

在路由器 SSH 執行以下短指令（自動匯入公鑰、安裝/升級最新 `.apk` 並清除 `/tmp/` 暫存檔）：

- **直連版**（路由器可直接連通 GitHub）：
```sh
wget -qO- "https://raw.githubusercontent.com/sammy0101/luci-app-cfip/main/install.sh" | sh
```

- **鏡像加速版**（無法直連 GitHub / 需透過加速鏡像，內建 `ghfast.top` / `gh-proxy` 多節點備援且免除 API 依賴）：
```sh
wget -qO- "https://ghfast.top/https://raw.githubusercontent.com/sammy0101/luci-app-cfip/main/install-mirror.sh" | sh
```

> 若想自訂鏡像站，也可執行：`MIRROR="https://gh-proxy.org/" sh` 搭配上述腳本。

---

### 方式 B：LuCI 網頁「上傳套件」直接安裝

> 導入一次簽名公鑰後，未來升級新版 `.apk` 皆可直接在 **LuCI → 系統 → 軟體套件 → 上傳套件** 安裝，不再出現 `UNTRUSTED signature` 錯誤。

#### 1. 在路由器 SSH 導入簽名公鑰（僅需執行一次）

```sh
mkdir -p /etc/apk/keys
wget -O /etc/apk/keys/luci-app-cfip.pem "https://github.com/sammy0101/luci-app-cfip/releases/latest/download/luci-app-cfip.pem"
echo '/etc/apk/keys/luci-app-cfip.pem' >> /etc/sysupgrade.conf
```

#### 2. LuCI 網頁直接安裝

1. 前往 [sammy0101/luci-app-cfip Releases](https://github.com/sammy0101/luci-app-cfip/releases) 下載最新 `luci-app-cfip-*.apk`。
2. 進入 OpenWrt LuCI：**系統 → 軟體套件 → 上傳套件**，選擇 `.apk` 上傳並安裝。
3. 重新整理瀏覽器（若升級後沒看到新欄位，按 `F12` → Network 勾選 `Disable cache` 後按 `F5`，或使用無痕視窗），即可於 **服務 → CF IP 優選** 開啟介面。

---

### 方式 C：手動上傳 `/tmp/` 後 SSH 安裝（免導入公鑰）

上傳 `.apk` 至路由器 `/tmp/` 後執行（安裝成功後自動刪除 `/tmp/` 暫存檔）：

```sh
apk update && apk add --force-reinstall --allow-untrusted /tmp/luci-app-cfip-*.apk && rm -f /tmp/luci-app-cfip-*.apk && /etc/init.d/rpcd reload
```

---

## 代理插件直連相容設定

- **OpenClash / Passwall / Passwall2 / HomeProxy / Nikki（`nftables` 類）**：保持本插件「強制直連測速」與「cgroupv2 + nftables 代理鏈旁路」開啟即可自動繞過（若日誌提示缺乏核心模組，請執行 `apk update && apk add kmod-nft-socket`）。
- **`honk` / `dae`（eBPF 內核層透明代理）**：因 eBPF 攔截位置早於 `nftables`，請在 `honk` / `dae` 的 `routing { ... }` 規則**最上方**加入以下一行，精準放行測速進程直連（不影響 LAN 與系統其他 `curl` 流量）：

```text
pname(cfst, cfip_curl) -> direct(must)
```

---

## GitHub 同步 Token 權限設定

### 推薦：Fine-grained personal access tokens（最小權限）
1. **Repository access**：選 `Only select repositories` → 僅授權存放優選 IP 的目標倉庫。
2. **Permissions → Repository permissions**：將 **`Contents`** 設為 **`Read and write`**（其餘保持 `No access`）。

### 相容：Tokens (classic)
- **目標倉庫為公開（Public）**：只勾選 `repo` 底下的 **`public_repo`**。
- **目標倉庫為私人（Private）**：勾選最上方主框 **`repo`**。

---

## 解除安裝

```sh
apk del luci-app-cfip
```

---

## 維護者發版與簽章設定

1. 生成一次 ECDSA P-256 私鑰：
   ```sh
   openssl genpkey -algorithm EC -pkeyopt ec_paramgen_curve:prime256v1 -out cfip-private.pem
   ```
2. 前往 [sammy0101/luci-app-cfip Secrets 設定](https://github.com/sammy0101/luci-app-cfip/settings/secrets/actions) → **New repository secret**，建立名為 `APK_SIGN_KEY` 的 Secret 並貼上私鑰完整內容。
3. 前往 GitHub **Actions → Build & Test luci-app-cfip → Run workflow**：
   - 勾選 `Publish GitHub Release after build`，並於 `release_tag` 填入遞增版號（例如 `v1.0.10`），CI 會自動同步更新 `PKG_VERSION`、執行單元測試、編譯並簽章 `.apk`、連同 `luci-app-cfip.pem` 一併發佈至 Release。

---

## 開發與測試

```sh
dash tests/test_cfip.sh
```
