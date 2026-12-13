[首页](../README.md) / 构建　·　[部署](deployment.md)　·　[验证](validation.md)

# 从源码构建 luci-app-easynet

目标是 **ImmortalWrt 25.12.2 · x86_64**。本仓库按 ImmortalWrt 包目录组织，包含 LuCI 页面、网关脚本、构建配方和许可。构建分为两个阶段，先用 Rust 编译 EasyTier，再由 ImmortalWrt 源码树生成插件包。

## 1　准备工具链

在支持原生 Linux 文件权限的工作目录中，以普通用户构建。准备 Git、curl、GNU tar、coreutils、C/C++ 工具链、CMake、pkg-config、musl-gcc、protoc 和 Rust 1.95.0。若使用 rustup，安装对应目标。

```bash
rustup toolchain install 1.95.0 --profile minimal
rustup target add x86_64-unknown-linux-musl --toolchain 1.95.0
export RUSTUP_TOOLCHAIN=1.95.0
mkdir -p ~/project
cd ~/project
git clone https://github.com/tcpqueue/luci-app-easynet.git
cd luci-app-easynet
```

另行准备已完成 feeds 配置的 [ImmortalWrt 源码树](https://github.com/immortalwrt/immortalwrt)，选用与目标固件相同的版本、架构、内核和包签名方案。下文假设源码树位于 `~/project/immortalwrt`。

## 2　编译 EasyTier

```bash
JOBS=4 ./scripts/build-easytier.sh
./vendor/easytier-core --version
./vendor/easytier-cli --version
```

[脚本](../scripts/build-easytier.sh)下载 [EasyTier v2.6.4 源码](https://codeload.github.com/EasyTier/EasyTier/tar.gz/refs/tags/v2.6.4)，校验 SHA-256 和许可证，按上游 `Cargo.lock` 构建两个 musl 可执行文件。编译缓存保留在 `.build/`。生成的二进制不进入 Git。

| 项目 | 固定值 |
| :--- | :--- |
| 源码压缩包 SHA-256 | `352c0866da709415a837405a6ce4f51b8dfae27e5d5c1da1fb4d8f7338e46795` |
| Rust target | `x86_64-unknown-linux-musl` |
| Cargo | `--release --locked --package easytier` |
| 产物 | `vendor/easytier-core` 和 `vendor/easytier-cli` |

已有压缩包可指定 `EASYTIER_ARCHIVE=/absolute/path/to/v2.6.4.tar.gz`。仍需可用的 Cargo 注册表、Git 依赖和子模块，或完整的离线缓存。校验失败时先确认下载来源和版本。固定上游源码不保证不同工作路径和编译环境产生相同的二进制哈希。

## 3　编译 LuCI 包

仅复制打包必需文件，避免把 Cargo 缓存带入固件源码树。在插件仓库根目录执行下面的 Bash 命令。示例要求目标目录尚不存在，若已维护同名包，先核对本地修改。

```bash
set -e
WRT="$HOME/project/immortalwrt"
pkg="$WRT/package/easynet"
test -f "$WRT/rules.mk"
mkdir "$pkg"
cp -R Makefile post-install root vendor "$pkg/"
cd "$WRT"
make menuconfig
```

选择 **x86 → x86_64**，在 **LuCI → 3. Applications** 选择 `luci-app-easynet`，编译为模块或内置包。首次构建请确保 LuCI 和包依赖可用。新源码树先构建工具链和目标系统。

```bash
make defconfig
grep '^CONFIG_PACKAGE_luci-app-easynet=' .config
make -j4 download
make -j4
```

在已完成同目标构建的源码树中更新包时，可单独编译。

```bash
make -j4 package/easynet/compile V=s
find bin -type f -name 'luci-app-easynet-*.apk'
```

## 4　安装和升级

使用自己管理的签名密钥，确认目标固件信任对应公钥。将已签名的包传入设备的 `/tmp`，核对文件哈希、依赖和签名后，在设备上执行。

```sh
apk add /tmp/luci-app-easynet-1.5.0-r1.apk
```

如已内置在固件中，无需重复安装。重新登录 LuCI，进入 **服务 → EasyNet 组网中心**。如果 WireGuard 协议尚未被 netifd 加载，请安排维护窗口重启。安装插件不会替你创建专用的 LAN 防火墙基线，启用前完成[部署检查表](deployment.md)。

升级前备份现有配置和凭证，核对 `.apk-new` 差异。旧配置缺少 `secure` 字段时沿用兼容模式。不要在尚未更新客户端的情况下直接切换握手模式。

## 5　校验与分发

运行 [本地检查](validation.md)。如需分发带有上游二进制的安装包，请保留 [第三方许可声明](../NOTICE)、对应源码和构建信息，并按各组件的许可要求处理。不要将签名私钥放入源码包或固件。
