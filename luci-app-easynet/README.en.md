![EasyNet — LuCI network gateway](docs/assets/easynet.svg)

<div align="center">

[简体中文](README.md) · **English**

[Deployment](docs/deployment.md) · [Build](docs/build.md) · [Enrollment](docs/enrollment.md) · [Architecture](docs/architecture.md) · [Lab report](docs/validation.md)

</div>

# EasyNet for LuCI

Keep your existing firewall, DHCP server and default gateway. Add an **ImmortalWrt** appliance on the office LAN to route between branch routers running native **WireGuard** and remote devices running **EasyTier**.

| Package | Tested target | Deployment | License |
| :--- | :--- | :--- | :--- |
| [1.5.0-r1](CHANGELOG.md) | ImmortalWrt 25.12.2 · x86_64 | Single LAN interface | [MIT](LICENSE) · [Notices](NOTICE) |

![Lab topology with five branches and four connected devices](docs/assets/topology.png)

<sub>Topology captured on 1.4.0. The enrollment dialog below is from 1.5.0. Site traffic is estimated from connection tracking.</sub>

## What it does

- **Plan branch routes.** Reserve a pool and exclude each branch’s local subnets. Adding another site inside the pool leaves the existing branch target lists unchanged.
- **Inspect traffic.** Search the topology by name, network or IP. Select a flow to highlight its path or open a node to inspect its configuration.
- **Enroll devices.** Generate TOML, shell, PowerShell or Docker commands. Issue time-limited individual credentials for devices that should not receive the network secret.
- **Manage changes.** Validate addresses and listeners before applying a draft. The gateway checks firewall syntax and service readiness and attempts recovery on failure.

## First deployment

This is a source distribution for a dedicated single-interface gateway. The UI and detailed guides are in Simplified Chinese. Verify console access before changing network policy.

1. Build the [pinned EasyTier binaries and LuCI package](docs/build.md). EasyNet starts disabled.
2. Give the appliance a static LAN address, for example `10.236.10.2/24`. Keep the upstream router at `10.236.10.1`. Disable local DHCP and review the [firewall prerequisites](docs/deployment.md).
3. Route the branch pool `10.237.0.0/16` and endpoint network `10.236.0.0/24` through `10.236.10.2` on the upstream router. Forward UDP 51821 and TCP 11010 only when required.
4. Register each branch’s public key, tunnel address and subnets. Apply the generated peer settings on that branch. IPv6 is available for the outer WireGuard transport. Routed business networks use IPv4.
5. Enroll a device from the topology. Standard TOML contains the shared network secret. Use individual credentials for revocable access.

<details>
<summary><strong>Preview the enrollment dialog</strong></summary>

![Enrollment options on EasyNet 1.5.0](docs/assets/enroll.png)

</details>

## Validation

An isolated lab with one office host, five branch hosts and five EasyTier devices passed all **110 directed paths**. Each path included ten DF IPv4 echoes and a 32 KiB TCP transmission with source-address and payload checks. Physical firewall and router interoperability requires separate testing.

[Recorded matrix](tests/matrix.csv) · [Test procedure](docs/validation.md) · [Contribution guide](CONTRIBUTING.md) · [Security](SECURITY.md)

EasyNet is an independent project. Its own code is released under the [MIT License](LICENSE). See [NOTICE](NOTICE) for EasyTier and QRCode.js.
