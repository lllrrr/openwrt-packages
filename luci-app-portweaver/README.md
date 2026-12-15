# LuCI app for PortWeaver

This package provides a LuCI web interface for PortWeaver port forwarding configuration.

## Features

- Enable/disable PortWeaver service
- Configure global settings (log level)
- Manage port forwarding rules
- Support for TCP, UDP, and both protocols
- Simple and intuitive web interface

## Installation

From the repository root, run `pnpm install --frozen-lockfile` and `pnpm package:generate`. Copy `dist/package/luci-app-portweaver/` into the OpenWrt SDK's `package/` directory, with the LuCI feed available, then build from the SDK root:

```bash
make package/luci-app-portweaver/compile V=s
```

## Usage

After installation, access the web interface at:
**Services → PortWeaver**
