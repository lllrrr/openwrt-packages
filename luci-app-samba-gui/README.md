# luci-app-samba-gui

图形化 Samba 配置插件（OpenWrt LuCI），参考 [bootli/luci-app-samba4](https://github.com/bootli/luci-app-samba4) 与对应论坛帖子<https://www.right.com.cn/forum/thread-8493061-1-1.html>思路使用AI工具重写，基于官方 luci-app-samba4 的 UCI 配置格式，两者数据完全兼容。特别感谢[tayunxianhe](https://www.right.com.cn/forum/space-uid-1022182.html)提供的思路。

## 为什么做这个

官方 luci-app-samba4 的配置界面对新手太不友好：共享目录要手敲路径，还要填掩码、分不清匿名和 guest。本插件把这一切变成点选卡片：

1. **可视化目录选择器** — 点"浏览"弹出对话框逐层选目录，自动区分外置存储（U盘/移动硬盘，蓝色标记）和内置存储；没有合适的目录还可以直接在当前位置新建文件夹。
2. **权限全点选** — 访问权限（读写/只读/只读+隐藏）、访问方式（匿名/账号密码/仅游客）都是单选卡片，不用懂掩码。
3. **权限智能联动** — 选"只读"自动锁定写权限掩码（保存值强制为 0444/0555）；选"仅游客"自动锁定为只读；非"账号密码"方式自动锁定用户列表，杜绝无效配置（写进配置文件的值也是强制纠正过的）。
4. **内置用户管理** — 页面上直接添加/删除 Samba 账号、改密码。输入框有规则提示（用户名以字母开头、2-24 位、仅字母数字点下划线，Linux 限制不能以数字开头；密码至少 5 位），失败会给出具体原因，添加成功提示「现在可以在共享中选择"需要账号密码"了」。添加账号时会自动创建对应的 Linux 系统用户（OpenWrt 没有 useradd，插件写 `/etc/passwd`/`/etc/group`），删除时一并清理。
5. **自动共享外置硬盘（默认开启）** — 「通用设置」里是**「关闭自动共享外置硬盘」**开关（v1.2.3 起定稿：勾选=关闭，默认不勾选=开启）：开启后插入U盘/移动硬盘会自动生成共享并出现在「共享目录列表」（保存时立即扫描 + hotplug 热插拔自动处理）；且**只共享外置硬盘，内置存储绝不自动共享**，防止误删路由器文件。**去重双重保险（v1.2.1）**：共享名相同或**路径已被任何现有共享使用**（含手动创建的共享）时均不再生成，已分享路径绝不重复自动共享。
6. **原版通用设置全保留** — 监听接口、额外调优、同步 I/O、macOS 兼容、SMBv1 老协议兼容（老电视救星）、Netbios/AD DC/Winbind 开关、smb.conf 模板在线编辑，一个不少。所有选项名与官方 luci-app-samba4 一致（`interface`/`workgroup`/`read_only`/`guest_ok`/`users`/`create_mask`…）。
7. **回收站（v1.2.0 新增）** — 编辑/添加共享时勾选「♻️ 回收站」，删除的文件进入共享目录下的 `.recycle` 文件夹，保留目录层级、同名自动存副本（`recycle:keeptree/versions`），误删救星。全局回收参数（repository/maxsize）自动补齐到模板，幂等不覆盖手改。
8. **Time Machine（v1.2.0 新增）** — 勾选「🕐 Time Machine」把共享变成 macOS 备份盘（`timemachine`/`timemachine_maxsize`），自动启用全局 macOS 兼容（catia/fruit）。
9. **只读共享的可写账号（v1.2.0 新增）** — 只读/隐藏共享可指定仍能写入的账号（`write_list`），适合"所有人只读、管理员可写"的场景。
10. **高级开关（v1.2.0 新增）** — force_root（以 root 访问解决 NAS 盘权限不匹配）、inherit_owner（新文件继承共享所有者），藏在「高级选项」折叠里。
11. **界面全新** — 靛蓝色卡片式设计，窄屏/低分辨率自动横向滚动。

菜单入口：**NAS → 网络共享 GUI**（与官方"网络共享"页并存，数据互通）。

## 安装前提

- OpenWrt 21.02 及以上（客户端渲染式 LuCI）
- 已安装 `samba4-server`（含 `smbpasswd`；大部分 NAS 固件自带）

## 安装方式一：通用一键安装包（推荐，opkg/apk/无包管理器固件通吃）

到 [Releases](../../releases) 页面下载 `luci-app-samba-gui-<版本>-install.tar.gz`：

```bash
scp luci-app-samba-gui-*-install.tar.gz root@路由器IP:/tmp/
ssh root@路由器IP "cd /tmp && tar xzf luci-app-samba-gui-*-install.tar.gz && sh /tmp/luci-app-samba-gui-*/install.sh"
```

安装脚本自带环境自检（缺 LuCI / samba4-server / rpcd file 扩展会中文提示），纯 busybox 实现，不依赖任何包管理器；卸载 `sh /tmp/luci-app-samba-gui-*/install.sh remove`。适用于 opkg 老固件、apk 新固件（OpenWrt SNAPSHOT/PonWrt 等）。

## 安装方式二：apk 安装包（apk-tools 3 固件：OpenWrt SNAPSHOT / PonWrt / ImmortalWrt snapshot 等）

到 [Releases](../../releases) 页面下载最新 apk（arch: noarch，全架构通用）：

```bash
scp luci-app-samba-gui_*-r1.apk root@路由器IP:/tmp/
ssh root@路由器IP "apk add --allow-untrusted /tmp/luci-app-samba-gui_*-r1.apk"
```

> 未签名包需 `--allow-untrusted`；安装后由 apk 包管理器接管（`apk del luci-app-samba-gui` 卸载）。post-install 自动重启 rpcd 并清理 LuCI 缓存；hotplug 脚本列入 conffiles，卸载/升级时保留自定义改动。

## 安装方式三：ipk 安装包（opkg 固件）

到 [Releases](../../releases) 页面下载最新 ipk（Architecture: all，全架构通用）：

```bash
scp luci-app-samba-gui_*_all.ipk root@路由器IP:/tmp/
ssh root@路由器IP "opkg install /tmp/luci-app-samba-gui_*_all.ipk"
```

安装时 postinst 自动重启 rpcd 并清理 LuCI 缓存；卸载 `opkg remove luci-app-samba-gui`（hotplug 配置文件列入 conffiles，升级保留）。

## 安装方式四：源码一键安装（SSH）

```bash
git clone https://github.com/<你的用户名>/luci-app-samba-gui.git
scp -r luci-app-samba-gui root@路由器IP:/tmp/
ssh root@路由器IP "sh /tmp/luci-app-samba-gui/install.sh"
```

装完浏览器 `Ctrl+F5` 强制刷新，进「NAS → 网络共享 GUI」。

## 安装方式五：OpenWrt SDK 编译 ipk

本仓库本身就是标准 OpenWrt feed 包结构（含 `Makefile`）：

```bash
# 在 SDK 根目录
cp -r luci-app-samba-gui package/luci-app-samba-gui
make menuconfig   # 选中 LuCI -> Applications -> luci-app-samba-gui
make package/luci-app-samba-gui/compile V=s
# 生成 bin/packages/<arch>/luci-app-samba-gui_*_all.ipk
opkg install luci-app-samba-gui_*_all.ipk
```

## 卸载

```bash
rm -f /www/luci-static/resources/view/samba-gui.js \
      /usr/libexec/samba-gui.sh \
      /usr/share/rpcd/acl.d/luci-app-samba-gui.json \
      /usr/share/luci/menu.d/luci-app-samba-gui.json \
      /etc/hotplug.d/block/60-samba-gui-autoscan
rm -rf /tmp/luci-*cache*
/etc/init.d/rpcd restart
```

（SDK 编译安装的用 `opkg remove luci-app-samba-gui`。）

## 兼容性 / 安全须知

- 本插件会**修改 rpcd ACL**：授权了 `mkdir`、用户管理脚本（`/usr/libexec/samba-gui.sh`）、`uci commit` 与 `samba4 reload`。介意的请先看 `root/usr/share/rpcd/acl.d/luci-app-samba-gui.json` 和 `root/usr/libexec/samba-gui.sh` 再装——脚本逻辑全在里面，可通读审计。
- 密码随调用参数传递（rpcd 新版禁止会话携带 env 环境变量）。`fs.exec` 走 fork+exec、不经 shell，特殊字符安全；密码仅短暂出现在进程列表中，家用环境可接受。
- **开"匿名访问"就是全局域可读写/只读，仅建议家用网络使用**；有陌生设备接入的场合请用"账号密码"方式。
- `root` 默认被 samba 模板禁止访问共享（模板里有 `invalid users = root`），建议用普通账号登录验证。
- 与官方 `luci-app-samba4` 可并存（菜单不冲突、UCI 数据互通），也可以把官方的卸掉只留本插件。

## 文件结构

```
luci-app-samba-gui/
├── Makefile                                            # SDK 编译用
├── install.sh                                          # 路由器端一键安装脚本
├── htdocs/luci-static/resources/view/samba-gui.js      # 主界面(客户端渲染)
└── root/
    ├── etc/hotplug.d/block/60-samba-gui-autoscan       # U盘插拔自动共享
    └── usr/
        ├── libexec/samba-gui.sh                        # 辅助脚本: 目录浏览/新建文件夹/
        │                                               #   用户增删改密/自动共享扫描
        └── share/
            ├── luci/menu.d/luci-app-samba-gui.json     # 菜单注册
            └── rpcd/acl.d/luci-app-samba-gui.json      # rpcd ACL 授权
```

## 辅助脚本方法一览（samba-gui.sh）

| 方法         | 参数      | 说明                                         |
| ---------- | ------- | ------------------------------------------ |
| `mounts`   | -       | 列出外置存储挂载点（U盘/移动硬盘，内置存储被排除）                 |
| `listdir`  | 路径      | 列目录（区分 D 目录 / F 文件），路径严格校验                 |
| `mkdir`    | 路径      | 新建文件夹（拒绝 `;`、引号、`/../` 等危险输入）              |
| `users`    | -       | 列出 Samba 用户（读 /etc/samba/smbpasswd，排除机器账号） |
| `adduser`  | 用户名、密码  | 添加用户；自动补 Linux 系统用户；失败自动回滚                 |
| `deluser`  | 用户名     | 删除 Samba 用户并清理系统用户                         |
| `passwd`   | 用户名、新密码 | 修改密码                                       |
| `autoscan` | -       | 扫描外置存储为每个未共享挂载点生成共享，仅当 `auto_share=1` 时执行  |

## License

MIT — 见 [LICENSE](LICENSE)。
# luci-app-samba-gui
