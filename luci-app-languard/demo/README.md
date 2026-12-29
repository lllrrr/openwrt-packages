# Zora Static Live Demo（Cloudflare Workers）

在线访问：[**https://zora-demo.rheatin.workers.dev/**](https://zora-demo.rheatin.workers.dev/)

基于**零改动**的 `luci-theme-zora` 原版前端资源，通过轻量级 LuCI 运行时垫片（`luci-shim.js`）与全脱敏模拟数据（`mock-data.js`），零成本部署在 Cloudflare Workers Static Assets 作为在线交互演示站。

> 所有设备名、IP、MAC、域名、节点与审计日志均为纯虚构脱敏数据；任何写操作（改名、限速、封禁、切换主题/语言）仅在浏览器内存中生效，不会连接任何真实路由器。

## 本地预览

```sh
sh demo/build.sh
python3 -m http.server 8787 --directory demo/dist
# 打开 http://127.0.0.1:8787/
```

## Cloudflare Workers 部署设置

在 Cloudflare Dashboard → **Workers & Pages → Create → Workers → Connect to Git** 选择 `rheatin/Zora` 后：

| 配置项 | 填写值 |
| --- | --- |
| Branch | `main` |
| Build command | `sh demo/build.sh` |
| Deploy command | `npx wrangler deploy --assets=demo/dist --name=zora-demo --compatibility-date=2026-12-01` |

无需安装额外 npm 依赖。每次发布合入或推送至 `main` 分支后，Cloudflare Workers Builds 会自动运行 `sh demo/build.sh` 并更新 [zora-demo.rheatin.workers.dev](https://zora-demo.rheatin.workers.dev/)，始终与 `luci-theme-zora` 真实界面保持同步。

## 文件说明

- `index.html`：静态外壳（替代 OpenWrt `header.ut` / `footer.ut`），加载主题 CSS、垫片、模拟数据与 `menu-zora` / `view.zora.overview`。
- `luci-shim.js`：轻量 LuCI 运行时垫片（`E()`、`L`、`baseclass`、`view`、`poll`、`ui`、`uci`、`rpc.declare` 与模块加载器）。
- `mock-data.js`：内存 Mock RPC 分发器与拟真遥测数据生成器（含实时波动速率、拓扑节点、应用排行、DNS 拦截、QoS 5 级队列与 `CS4`/`AF41` 示例流）。
- `_headers`：Cloudflare Pages 安全响应头与静态资源缓存策略。
- `build.sh`：纯 POSIX 构建脚本，将演示外壳与 `luci-theme-zora/htdocs/luci-static` 汇总到 `demo/dist/`。
