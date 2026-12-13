# 参与 EasyNet

欢迎提交可复现的问题、文档修正、设备兼容性记录和代码变更。先阅读[架构说明](docs/architecture.md)，确认修改涉及页面、路由计算还是系统应用过程。

## 开始前

- 搜索已有 Issue。报告网络问题时附上固件版本、CPU 架构、接入方式、预期路径和实际结果。
- 使用虚构名称和示例 IP，保留网段之间的包含和重叠关系。涉及凭证或未公开安全问题时先读[安全说明](SECURITY.md)。
- 在独立分支完成一项变更。不要提交运行目录、密钥、设备导出文件或本地编译产物。

## 本地检查

```bash
git switch -c fix/short-description
REQUIRE_UCODE=1 ./scripts/check.sh
git diff --check
```

测试需要 Bash、Node.js 22 和 ucode。修改构建流程时按[源码构建](docs/build.md)验证。改动路由规划时，在 [tests/routes.uc](tests/routes.uc) 加入失败样例。变更管理接口时同步核对 rpcd 的读写权限。

## 提交合并请求

写清楚用户能观察到的变化、测试平台、已验证路径和未覆盖的情况。界面改动提供脱敏截图。涉及升级、停机或默认策略变化时说明迁移和恢复办法。历史实验记录保留原样，新测试请单独标明版本和环境。
