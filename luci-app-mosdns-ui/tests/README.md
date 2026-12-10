# luci-app-mosdns-ui 测试套件

## 文件清单
- `run_all.ps1`：一键总入口（`-Mode static | live | all`，`-RouterHost root@192.168.1.1`）。
- `test_static.ps1`：本地静态与离线逻辑测试（UTF-8 无 BOM、路由器文件 LF 换行、`Makefile` 规范、JSON 语法、menu.d/ACL 权限分离、13 个 RPC 契约对齐、`hosts.txt` 无损往返与 `# [disabled]` 校验）。
- `test_router_unit.sh`：路由器端隔离沙盒单元测试（`ucode -c`、`sh -n`、计数器归零跳变、1440 行环形截断、`procfs` PID/VmRSS/uptime 计算）。
- `test_live_e2e.ps1`：实机 `ubus call luci.mosdns` 全量端到端验证（测试前自动备份现网配置，测试后无论成败自动还原并验证 `:53` DNS 解析正常）。

## 执行方式
```powershell
# 仅本地静态测试（不连路由器）
.\tests\run_all.ps1 -Mode static

# 全量测试（本地 + 路由器实机批量测试）
.\tests\run_all.ps1 -Mode all -RouterHost root@192.168.1.1
```
