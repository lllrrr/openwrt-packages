# Domain Glossary (`luci-app-cfip`)

| 術語 (Term) | 定義 (Definition) | 對應檔案 / UCI 鍵名 |
| :--- | :--- | :--- |
| **IP Source (IP 源)** | 提供候選 Cloudflare IP / CIDR 的來源（內建官方 IPv4/IPv6 段、本地自訂文字清單、遠端 HTTP/HTTPS 訂閱 URL）。 | `/usr/libexec/cfip/sources.sh`, `cfip.main.custom_ips`, `cfip.main.source_urls` |
| **Probe Engine (測速引擎)** | 執行延遲測試與下載頻寬篩選的核心模組，支援 `CloudflareST (cfst)` 與內建 `curl` 降級模式。 | `/usr/libexec/cfip/probe.sh`, `cfip.main.probe_mode` |
| **Best IP List (優選清單)** | 依延遲與速度排序並截取前 `top_n` 筆有效 IP 後生成的最終產物。 | `/etc/cfip/best_ips.txt`, `/var/run/cfip/results.json` |
| **Circuit Breaker (熔斷保護)** | 當優選結果為 0 筆有效 IP 時，保留舊有清單並中止 GitHub 遠端覆蓋的安全機制。 | `/usr/libexec/cfip/run.sh` |
| **GitHub Sync (遠端同步)** | 透過 GitHub REST Contents API（含遠端 `sha` 查詢與差異略過）將優選清單推送至指定倉庫分支。 | `/usr/libexec/cfip/gh_sync.sh` |
| **APK Package (25.12 套件)** | 符合 OpenWrt 25.12+ `apk-tools v3` 規範的可安裝套件檔。 | `luci-app-cfip-*.apk` |
