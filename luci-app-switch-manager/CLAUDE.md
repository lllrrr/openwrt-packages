# CLAUDE.md
# Switch Manager — OpenWrt LuCI Application

## Project Identity

| Property | Value |
|---|---|
| English Name | Switch Manager |
| Simplified Chinese Name | 交换机管理 |
| Package Name | `luci-app-switch-manager` |
| Repository Name | `luci-app-switch-manager` |
| Application Category | Network |
| Primary Architecture | Linux DSA |
| Frontend | LuCI JavaScript |
| Backend | ucode |
| RPC Framework | rpcd / ubus |
| Network Configuration | UCI / netifd / Linux bridge |
| Firewall Integration | nftables / firewall4 |
| Package Architecture | `all` / `noarch` |
| Target OpenWrt | 24.10.x / 25.12.x |
| Supported Themes | Bootstrap / Argon 2.x / Argon 3.x |
| Supported Languages | English / Simplified Chinese |

**English Description:**

A modern, unified DSA switch management interface for OpenWrt.

**中文描述：**

面向 OpenWrt 的现代化 DSA 交换机管理界面。

---

# 1. Project Mission

Develop a standalone, modern and comprehensive switch management application for OpenWrt.

The application must provide a centralized management interface for Linux DSA switches while preserving OpenWrt's native networking architecture.

The application must NOT replace, duplicate or bypass the existing OpenWrt networking subsystem.

The goal is to provide a professional managed-switch administration experience integrated naturally into LuCI.

The application must be:

- DSA-first.
- Hardware-independent.
- Modular and extensible.
- Mobile-first.
- Fully responsive.
- Automatically theme-aware.
- Fully internationalized.
- Secure.
- Lightweight.
- Compatible with native OpenWrt networking.
- Independently installable and removable.

All hardware-dependent features must be detected dynamically.

Never assume that every DSA device supports every feature.

Unsupported features must be hidden, disabled or clearly identified as unavailable.

Never display an unsupported feature as functional.

# 2. Mandatory Architecture and Development Boundaries

These rules are mandatory and take precedence over implementation convenience.

## 2.1 Preserve Native OpenWrt DSA Architecture

OpenWrt's native networking components remain the source of truth.

Use:

- Linux DSA.
- Linux bridge.
- netifd.
- UCI.
- ubus.
- rpcd.
- iproute2.
- ethtool.

Do not create an alternative network configuration system.

Do not independently implement DSA configuration.

Do not directly manipulate switch ASIC registers in the generic implementation.

Do not bypass netifd when applying persistent network configuration.

Do not modify OpenWrt core networking components.

Do not replace native LuCI network configuration functionality.

Switch Manager must act as an additional management interface over existing OpenWrt networking mechanisms.

## 2.2 Technology Responsibilities

The application must use the following architecture:

| Technology | Responsibility |
|---|---|
| LuCI JavaScript | Frontend interface and interaction |
| ucode | Backend logic and hardware discovery |
| rpcd / ubus | Frontend/backend communication |
| UCI | Persistent network configuration |
| netifd | Applying network configuration |
| Linux DSA | Switch port management |
| Linux bridge | Bridge and VLAN management |
| iproute2 | Runtime network information |
| ethtool | PHY and Ethernet link information |
| nftables | Applicable filtering and firewall policies |

Important:

nftables is NOT the DSA configuration engine.

Do not use nftables to replace:

- Bridge VLAN filtering.
- DSA port membership.
- Tagged/untagged VLAN configuration.
- PVID configuration.
- Native bridge port isolation.

nftables must only be used for features that genuinely require packet filtering or firewall integration.

The absence of nftables must not prevent basic DSA switch management.

## 2.3 Frontend Boundaries

Use native LuCI JavaScript.

Follow established LuCI frontend development conventions.

Do not introduce React, Vue, Angular or other frontend frameworks unless explicitly approved.

Do not introduce an unnecessary frontend build system.

Use standard LuCI RPC, view lifecycle, localization and notification mechanisms.

Keep frontend code modular and maintainable.

## 2.4 Dependency Boundaries

Keep the application lightweight.

Prefer native OpenWrt APIs and utilities.

Avoid unnecessary JavaScript libraries and external dependencies.

Optional dependencies must be detected before use.

Missing optional dependencies must not crash the application.

# 3. OpenWrt Compatibility

Support:

- OpenWrt 24.10.x.
- OpenWrt 25.12.x.

Compatibility must be verified against the actual target release.

Do not assume that package managers, LuCI APIs, ucode modules, rpcd integration or installation paths are identical across releases.

Implement compatibility handling where necessary.

## 3.1 Version Compatibility

Account for differences in:

- LuCI runtime.
- ucode runtime.
- rpcd module installation.
- ACL installation paths.
- Package dependencies.
- IPK and APK packaging.
- Available kernel interfaces.
- iproute2 features.
- DSA driver behavior.

Inspect the target SDK and firmware before choosing runtime paths or dependencies.

Do not blindly reuse APIs from another OpenWrt release.

## 3.2 Package Architecture

The package must be architecture-independent.

Required package architecture:

`all` / `noarch`

Target platforms include:

- ARM.
- ARM64.
- x86.
- x86_64.
- Other supported OpenWrt architectures.

Do not include architecture-specific binaries.

Hardware-specific functionality must be detected at runtime.

Provide appropriate package metadata and dependencies for each supported OpenWrt release.

# 4. DSA Device Discovery and Capability Detection

Hardware capability detection is one of the most important components.

Never hardcode:

- Number of ports.
- Interface names.
- Switch chip models.
- PHY addresses.
- Port numbering.
- VLAN limits.
- Supported link speeds.
- Hardware offloading capabilities.

Discover hardware dynamically.

## 4.1 Device Discovery

Inspect available information from:

- `/sys/class/net/`
- Network interface metadata.
- DSA-related sysfs attributes.
- Linux bridge information.
- Device tree information when available.
- Driver information.
- PHY information.
- ethtool.
- iproute2.

Do not rely on a single discovery method.

Distinguish:

- Physical Ethernet ports.
- Bridge interfaces.
- VLAN interfaces.
- WAN interfaces.
- Wireless interfaces.
- Virtual interfaces.
- CPU/conduit interfaces.

Do not display every Ethernet interface as a physical switch port.

## 4.2 Capability Provider Architecture

Implement a modular capability detection system.

Recommended architecture:

```text
Capability Manager
       |
       +-- Generic Linux DSA
       |
       +-- Linux Bridge
       |
       +-- Ethernet PHY
       |
       +-- ethtool
       |
       +-- Qualcomm Extensions
       |
       +-- Other Vendor Extensions
```

Each provider must report:

- Available features.
- Unsupported features.
- Detection method.
- Confidence level.
- Relevant driver information.

The generic DSA implementation must not depend on Qualcomm-specific code.

Qualcomm-specific functionality may be added through optional extensions.

Future extensions may support MediaTek, Realtek, Qualcomm and other Linux DSA drivers.

Never claim hardware offloading support without verification.

# 5. Functional Requirements

The application must provide seven primary management modules.

## 5.1 Overview

Display:

- Detected switch devices.
- Switch model and driver when available.
- Number of physical ports.
- Number of active ports.
- Number of disconnected ports.
- Current negotiated link speeds.
- Bridge count.
- VLAN count.
- Aggregate RX traffic.
- Aggregate TX traffic.

Provide a graphical Ethernet port overview.

Each port should display:

- Interface name.
- Port label.
- Link status.
- Negotiated speed.
- Duplex.
- Bridge membership.
- VLAN membership.

Adapt the layout dynamically to the number of detected ports.

## 5.2 Port Management

Provide:

- Physical port discovery.
- Link status.
- Link speed.
- Duplex status.
- Auto-negotiation status.
- MTU.
- Supported link modes.
- PHY information.
- RX/TX statistics.
- Supported administrative state controls.

Only expose settings supported by the detected device and driver.

Warn users before disabling interfaces involved in the current management connection.

## 5.3 VLAN Management

Provide:

- VLAN creation.
- VLAN modification.
- VLAN deletion.
- VLAN ID configuration.
- Bridge association.
- Port membership.
- Tagged membership.
- Untagged membership.
- PVID configuration.
- VLAN filtering status.

Use a matrix-style VLAN configuration interface.

Example:

| VLAN | Port 1 | Port 2 | Port 3 | Port 4 |
|---|---|---|---|---|
| 1 | Untagged | Untagged | Excluded | Tagged |
| 10 | Excluded | Tagged | Untagged | Excluded |
| 20 | Tagged | Excluded | Untagged | Excluded |

Provide clear visual indicators:

- Tagged.
- Untagged.
- Excluded.
- PVID.

Use native Linux bridge VLAN filtering and OpenWrt network configuration.

Do not use legacy swconfig syntax for DSA.

Validate VLAN membership and PVID configuration before applying changes.

## 5.4 Bridge Management

Provide:

- Bridge discovery.
- Bridge creation.
- Bridge deletion.
- Bridge port membership.
- Bridge configuration.
- VLAN filtering.
- STP configuration.
- Bridge status.
- Bridge member information.

Protect active management interfaces from accidental disconnection.

## 5.5 Port Isolation

Provide port isolation only when the underlying bridge or DSA implementation supports it.

Distinguish:

- Hardware isolation.
- Linux bridge isolation.
- Software-based filtering.
- Unsupported isolation.

Never claim hardware isolation when only software isolation is available.

Do not use nftables as a generic replacement for Layer 2 port isolation.

## 5.6 Traffic Statistics

Display:

- RX bytes.
- TX bytes.
- RX packets.
- TX packets.
- RX errors.
- TX errors.
- RX dropped packets.
- TX dropped packets.
- Current RX rate.
- Current TX rate.

Use 64-bit counters whenever available.

Calculate traffic rates from counter differences and elapsed time.

Handle counter resets and interface removal.

Statistics collection must be read-only.

Default refresh interval: 2 seconds.

## 5.7 Advanced Features

Expose optional features dynamically:

- STP.
- RSTP, where supported.
- IGMP Snooping.
- Multicast settings.
- EEE.
- Link advertising.
- Bridge VLAN filtering.
- Port isolation.
- Driver-specific features.

Do not expose unavailable controls as functional settings.

# 6. Native OpenWrt Plugin Compatibility

Switch Manager must coexist with existing OpenWrt networking applications.

It must not replace or interfere with:

- luci-app-network.
- luci-app-sqm.
- sqm-scripts.
- firewall4.
- nftables.
- netifd.
- Other LuCI networking applications.

## 6.1 SQM Compatibility

The application must remain independent of:

`luci-app-sqm`

Strict requirements:

1. Never modify `/etc/config/sqm`.
2. Never modify SQM service scripts.
3. Never modify CAKE or fq_codel configuration.
4. Never modify existing traffic control qdiscs.
5. Never delete traffic control classes or filters.
6. Never change WAN bandwidth settings.
7. Never introduce QoS or traffic shaping functionality.
8. Never interfere with SQM startup or shutdown.
9. Do not assume physical interfaces and logical WAN interfaces are interchangeable.

When a port or bridge change may affect an SQM-managed interface, display a warning.

Do not automatically modify SQM configuration.

## 6.2 firewall4 Compatibility

Use firewall4 as the supported firewall framework.

Never flush existing nftables rules.

Never replace firewall4-managed tables or chains.

If plugin-specific firewall rules are necessary, isolate them in dedicated tables and chains.

Clean up only rules owned by Switch Manager.

Basic DSA functionality must work independently of firewall4-specific extensions.

# 7. Theme Compatibility

Supported themes:

1. luci-theme-bootstrap.
2. luci-theme-argon 2.x.
3. luci-theme-argon 3.x.

The application must look native in all supported themes.

Do not depend on the internal DOM structure of any specific theme.

Do not assume all themes use identical CSS variables.

Do not overwrite global LuCI styles.

Use scoped CSS classes prefixed with:

`sm-`

Recommended stylesheet organization:

```text
css/
├── common.css
├── bootstrap.css
├── argon.css
├── responsive.css
└── components.css
```

Use common styles wherever possible.

Add theme-specific compatibility styles only when necessary.

## 7.1 Automatic Light/Dark Theme Adaptation

Mandatory requirements:

- Automatically follow the active LuCI theme appearance.
- No manual theme selector inside Switch Manager.
- No independent light/dark preference.
- No hardcoded global background colors.
- No hardcoded global text colors.
- No conflicting theme overrides.

Use the active theme's CSS variables whenever available.

Use theme-aware CSS fallbacks.

Use `prefers-color-scheme` only as a fallback when no usable LuCI theme appearance information exists.

Do not override an explicit appearance preference from the active LuCI theme.

The following elements must adapt correctly:

- Page backgrounds.
- Cards.
- Tables.
- Borders.
- Text.
- Secondary text.
- Buttons.
- Inputs.
- Select controls.
- Dialogs.
- Bottom drawers.
- Notifications.
- Status badges.
- Port indicators.
- Charts.
- SVG icons.

Test all supported themes in both light and dark appearance.

# 8. Internationalization (i18n)

Internationalization is mandatory.

Supported languages:

- English: `en`.
- Simplified Chinese: `zh_Hans` or the locale identifier used by the target LuCI release.

The application must automatically follow the language selected in LuCI.

Do not create an independent language selector.

Do not require users to change the language inside Switch Manager.

## 8.1 Localization Behavior

When LuCI language is English:

Display all application interface text in English.

When LuCI language is Simplified Chinese:

Display all application interface text in Simplified Chinese.

Follow the actual LuCI locale and installed translation packages.

If a translation is missing, fall back to English.

## 8.2 Translation Implementation

Use standard LuCI localization mechanisms.

Examples:

```javascript
_("Switch Manager")
_("Overview")
_("Port Management")
_("VLAN Management")
_("Bridge Management")
_("Traffic Statistics")
_("Apply Changes")
_("Cancel")
_("Unsupported Feature")
```

Never hardcode user-visible English or Chinese text directly in JavaScript.

Do not use inline language detection as a replacement for LuCI localization.

Avoid dynamically constructing translated sentences by concatenating fragments.

Use complete translation strings with proper placeholders.

## 8.3 Translation Files

Recommended logical structure:

```text
po/
├── templates/
│   └── switch-manager.pot
├── en/
│   └── switch-manager.po
└── zh_Hans/
    └── switch-manager.po
```

Adjust the actual directory and locale conventions to match the target LuCI translation build system.

Requirements:

- Complete English translation.
- Complete Simplified Chinese translation.
- Correct UTF-8 encoding.
- Proper plural handling.
- Proper placeholder handling.
- Consistent technical terminology.
- No untranslated interface elements.

Use natural technical Chinese rather than machine-translated wording.

Recommended terminology:

| English | 简体中文 |
|---|---|
| Switch Manager | 交换机管理 |
| Overview | 概览 |
| Port Management | 端口管理 |
| VLAN Management | VLAN 管理 |
| Bridge Management | 网桥管理 |
| Port Isolation | 端口隔离 |
| Tagged | 带标签 |
| Untagged | 不带标签 |
| Excluded | 不参与 |
| PVID | PVID |
| Link Status | 链路状态 |
| Connected | 已连接 |
| Disconnected | 未连接 |
| Traffic Statistics | 流量统计 |
| Unsupported | 不支持 |
| Apply Changes | 应用更改 |
| Rollback | 回滚 |
| Configuration Error | 配置错误 |

Do not translate interface identifiers, VLAN IDs, hardware model names or standard technical abbreviations.

# 9. Mobile-First Responsive Design

Mobile-first design is mandatory.

Design for narrow screens first, then progressively enhance the layout for tablets and desktops.

Supported environments:

- Smartphones.
- Tablets.
- Desktop browsers.
- Large desktop displays.

Do not simply shrink the desktop interface for mobile.

Avoid fixed-width layouts.

Avoid horizontal scrolling for the entire page.

Local horizontal scrolling is acceptable for genuinely wide data tables.

## 9.1 Responsive Breakpoints

Use these as initial design breakpoints:

| Screen width | Layout |
|---|---|
| Below 480px | Small mobile |
| 480px–767px | Mobile |
| 768px–1023px | Tablet |
| 1024px–1279px | Small desktop |
| 1280px and above | Desktop |

Adjust after actual testing.

Do not depend on specific device models.

## 9.2 Mobile Header

On narrow screens:

- Collapse nonessential header elements.
- Reduce unnecessary vertical spacing.
- Keep the page title visible.
- Avoid oversized dashboard headers.
- Preserve important action buttons.
- Prevent title and button overlap.

The header must expand naturally on larger screens.

## 9.3 Mobile Navigation

Requirements:

- Touch-friendly controls.
- Clear active states.
- No hover-only interactions.
- No tiny navigation targets.
- No overflowing tab bars.
- No overlapping controls.

Use horizontally scrollable local navigation tabs where appropriate.

## 9.4 Dialogs and Bottom Drawers

Desktop:

Use conventional centered dialogs where appropriate.

Mobile:

Dialogs must transform into bottom drawers or bottom sheets.

Requirements:

- Attach to the bottom of the viewport.
- Full-width presentation.
- Rounded upper corners.
- Proper internal scrolling.
- Clear title and close action.
- Fixed action area where appropriate.
- Touch-friendly interaction.
- Correct safe-area handling.
- Keyboard and screen-reader accessibility.

Avoid accidental dismissal while users interact with form controls.

Use a reusable application-level dialog/drawer component built around LuCI-compatible mechanisms.

Do not introduce a second unnecessary modal framework.

## 9.5 Mobile Select Controls

Requirements:

- Adequate control height.
- Readable text.
- No clipped dropdowns.
- No viewport overflow.
- Correct handling of long option labels.
- Proper behavior inside bottom drawers.
- Native select behavior where appropriate.

Avoid dropdown menus that extend beyond the screen.

## 9.6 Mobile Notifications and Toasts

Requirements:

- Responsive width.
- No content overflow.
- Readable messages.
- Touch-friendly close buttons.
- Correct bottom safe-area positioning.
- No obstruction of important controls.

Long messages must wrap naturally.

## 9.7 Safe Area and Notch Support

Support mobile devices with:

- Display notches.
- Rounded screen corners.
- Home indicators.
- Safe-area insets.
- Dynamic viewport heights.

Use CSS environment variables:

```css
env(safe-area-inset-top)
env(safe-area-inset-right)
env(safe-area-inset-bottom)
env(safe-area-inset-left)
```

Configure viewport handling where permitted by the LuCI layout.

Example:

```css
.sm-page {
    padding-bottom: calc(
        16px + env(safe-area-inset-bottom, 0px)
    );
}

.sm-bottom-drawer {
    padding-bottom: calc(
        16px + env(safe-area-inset-bottom, 0px)
    );
}

.sm-toast-container {
    bottom: calc(
        16px + env(safe-area-inset-bottom, 0px)
    );
}
```

Provide sensible fallbacks.

Use `100dvh` where supported, with a fallback to `100vh`.

Prevent drawers and notifications from being hidden behind browser UI or home indicators.

## 9.8 Touch Interaction

All interactive elements must work without a mouse.

Requirements:

- Adequate touch targets.
- Visible focus states.
- Clear active states.
- No hover-only functionality.
- No accidental double submissions.
- No overly dense controls.
- Proper touch scrolling.

Aim for approximately 44px touch targets for primary mobile controls where practical.

# 10. User Interface Design System

Create reusable UI components.

Recommended components:

- PortCard.
- PortStatusIndicator.
- PortSpeedBadge.
- VlanMatrix.
- VlanMembershipSelector.
- BridgeCard.
- TrafficStatisticsPanel.
- CapabilityBadge.
- ConfirmDialog.
- BottomDrawer.
- NotificationToast.
- EmptyState.
- LoadingState.
- ErrorState.

All components must:

- Support the active LuCI theme.
- Support English and Simplified Chinese.
- Support responsive layouts.
- Use consistent spacing and typography.
- Follow accessible interaction patterns.

Do not duplicate the same UI implementation across pages.

# 11. Backend Architecture

Use a modular ucode backend.

Recommended logical modules:

```text
Backend
│
├── Device Discovery
├── DSA Detection
├── Capability Manager
├── Port Manager
├── Bridge Manager
├── VLAN Manager
├── Statistics Manager
├── Configuration Validator
├── Configuration Backup
├── Configuration Apply
├── Rollback Manager
└── RPC Interface
```

Separate read-only operations from configuration-changing operations.

Do not expose arbitrary shell execution through RPC.

Use safe process execution and strict argument validation.

Never concatenate untrusted user input into shell commands.

Use structured output where available.

Handle missing utilities gracefully.

# 12. RPC API Design

Use rpcd / ubus to expose controlled backend operations.

Recommended object:

`switch-manager`

Recommended methods:

| Method | Purpose |
|---|---|
| getStatus | Overall switch status |
| getDevices | Detected DSA devices |
| getPorts | Physical port information |
| getPortDetails | Detailed port information |
| getCapabilities | Available hardware features |
| getBridges | Bridge information |
| getVlans | VLAN information |
| getStatistics | Traffic statistics |
| validateConfig | Configuration validation |
| backupConfig | Backup configuration |
| applyConfig | Apply configuration |
| rollbackConfig | Restore previous configuration |

All methods must return consistent JSON structures.

Use rpcd ACL permissions.

Separate read-only permissions from configuration-changing operations.

Never give the frontend unrestricted root access.

# 13. Configuration Safety and Rollback

Network configuration safety is mandatory.

Changing VLAN or bridge configuration can disconnect the management connection.

Implement:

1. Read current configuration.
2. Generate a proposed configuration.
3. Validate the complete proposed configuration.
4. Detect potentially disruptive changes.
5. Create a recoverable backup.
6. Apply the configuration.
7. Start a server-side rollback protection timer.
8. Allow the user to confirm successful connectivity.
9. Commit only after confirmation.
10. Automatically restore the previous configuration if confirmation expires.

The recovery mechanism must continue working even if the browser loses its network connection.

Do not rely only on frontend JavaScript timers.

Do not overwrite the previous backup before the new configuration has been safely confirmed.

Prevent concurrent configuration operations.

# 14. Security Requirements

Security is mandatory.

Requirements:

- Enforce rpcd ACL authorization.
- Validate every backend input.
- Never trust frontend validation alone.
- Prevent command injection.
- Avoid arbitrary filesystem access.
- Avoid arbitrary shell execution.
- Use configuration locks.
- Protect active management interfaces.
- Avoid logging credentials.
- Restrict configuration-changing RPC operations.
- Use safe temporary files.
- Set correct file permissions.
- Avoid exposing sensitive system information unnecessarily.

Never silently modify WAN, LAN or firewall configuration.

# 15. Performance Requirements

The application must remain lightweight.

Requirements:

- Avoid unnecessary JavaScript dependencies.
- Avoid excessive process creation.
- Avoid high-frequency polling.
- Cache static hardware information.
- Refresh dynamic status independently.
- Avoid unnecessary full-page rendering.
- Avoid memory leaks.
- Avoid excessive DOM manipulation.
- Avoid unnecessary flash writes.

Suggested refresh intervals:

| Data | Refresh |
|---|---|
| Port link status | 2 seconds |
| Traffic statistics | 2 seconds |
| Device capabilities | Page load / manual refresh |
| Bridge configuration | Page load / after changes |
| VLAN configuration | Page load / after changes |

Pause or reduce polling when the page is not visible.

# 16. Recommended Project Structure

```text
luci-app-switch-manager/
│
├── Makefile
├── README.md
├── CLAUDE.md
├── LICENSE
│
├── docs/
│   ├── ARCHITECTURE.md
│   ├── REQUIREMENTS.md
│   ├── BACKEND_API.md
│   ├── FRONTEND_UI.md
│   ├── DSA_COMPATIBILITY.md
│   ├── THEME_COMPATIBILITY.md
│   ├── INTERNATIONALIZATION.md
│   ├── MOBILE_DESIGN.md
│   ├── SECURITY.md
│   ├── TESTING.md
│   └── ROADMAP.md
│
├── htdocs/
│   └── luci-static/
│       └── resources/
│           ├── view/
│           │   └── switch-manager/
│           │       ├── overview.js
│           │       ├── ports.js
│           │       ├── vlans.js
│           │       ├── bridges.js
│           │       ├── isolation.js
│           │       ├── statistics.js
│           │       └── advanced.js
│           │
│           └── switch-manager/
│               ├── css/
│               │   ├── common.css
│               │   ├── bootstrap.css
│               │   ├── argon.css
│               │   ├── responsive.css
│               │   └── components.css
│               │
│               ├── js/
│               │   ├── api.js
│               │   ├── helpers.js
│               │   ├── capabilities.js
│               │   ├── validators.js
│               │   └── renderer.js
│               │
│               └── icons/
│
├── root/
│   └── usr/
│       └── share/
│           └── rpcd/
│               ├── ucode/
│               │   └── switch-manager.uc
│               │
│               └── acl.d/
│                   └── luci-app-switch-manager.json
│
├── po/
│   ├── templates/
│   │   └── switch-manager.pot
│   ├── en/
│   │   └── switch-manager.po
│   └── zh_Hans/
│       └── switch-manager.po
│
└── tests/
    ├── backend/
    ├── frontend/
    ├── fixtures/
    ├── integration/
    ├── themes/
    ├── mobile/
    └── i18n/
```

This is a recommended logical structure.

Adjust actual installation paths and LuCI registration conventions according to the target OpenWrt releases.

Do not create unnecessary files merely to match the example structure.

# 17. Testing Requirements

Testing must cover functionality, compatibility, usability and safety.

## 17.1 OpenWrt Version Matrix

| Version | Requirement |
|---|---|
| OpenWrt 24.10.x | Build and runtime test |
| OpenWrt 25.12.x | Build and runtime test |

## 17.2 Theme Matrix

| Theme | Light | Dark |
|---|---|---|
| Bootstrap | Required | Required |
| Argon 2.x | Required | Required |
| Argon 3.x | Required | Required |

## 17.3 Language Matrix

| Language | Requirement |
|---|---|
| English | Complete |
| Simplified Chinese | Complete |

Test language switching through LuCI.

Verify that no untranslated application text remains.

## 17.4 Responsive Matrix

Test:

- 320px.
- 360px.
- 375px.
- 390px.
- 414px.
- 480px.
- 768px.
- 1024px.
- 1280px.
- 1440px.

Verify:

- No unintended horizontal page overflow.
- No clipped dialogs.
- No hidden buttons.
- No overlapping text.
- Correct bottom drawer behavior.
- Correct safe-area spacing.
- Correct notification positioning.
- Touch interaction.
- Keyboard accessibility.

## 17.5 Functional Matrix

Test:

- DSA device discovery.
- Port discovery.
- Bridge discovery.
- VLAN configuration.
- Tagged/untagged membership.
- PVID.
- Port isolation.
- Traffic statistics.
- Unsupported features.
- Configuration backup.
- Configuration application.
- Rollback.
- Missing dependencies.
- RPC authorization.

## 17.6 Plugin Coexistence

Verify that installation and operation do not interfere with:

- luci-app-sqm.
- sqm-scripts.
- firewall4.
- netifd.
- Native LuCI network management.

# 18. Development Phases

Claude Code must implement the project incrementally.

Do not attempt to implement the complete project in one step.

## Phase 1 — Foundation

- Inspect target OpenWrt versions.
- Establish package structure.
- Implement LuCI menu.
- Implement RPC backend.
- Implement ACL.
- Implement DSA discovery.
- Implement capability detection.
- Implement internationalization framework.
- Implement theme compatibility.
- Implement responsive layout foundation.

Acceptance criteria:

The application installs, opens, detects DSA devices and displays basic information.

The LuCI menu must display:

- English: Switch Manager.
- Simplified Chinese: 交换机管理.

## Phase 2 — Port Management

- Port discovery.
- Link state.
- Speed and duplex.
- MTU.
- PHY information.
- Port details.

Acceptance criteria:

All detected physical ports display accurate information.

## Phase 3 — Bridge Management

- Bridge discovery.
- Bridge creation.
- Bridge membership.
- Bridge configuration.
- VLAN filtering.

Acceptance criteria:

Bridge operations work through native OpenWrt mechanisms.

## Phase 4 — VLAN Management

- VLAN discovery.
- VLAN creation.
- VLAN modification.
- VLAN deletion.
- Tagged/untagged membership.
- PVID configuration.
- Validation.

Acceptance criteria:

Complete DSA VLAN management with rollback protection.

## Phase 5 — Statistics

- RX/TX counters.
- Real-time traffic rates.
- Error counters.
- Traffic visualization.

Acceptance criteria:

Accurate and efficient port statistics.

## Phase 6 — Advanced Features

- Port isolation.
- STP/RSTP where supported.
- IGMP Snooping.
- EEE.
- Driver-specific extensions.

Acceptance criteria:

Optional features are exposed only when genuinely supported.

## Phase 7 — UI and Compatibility

- Bootstrap testing.
- Argon 2.x testing.
- Argon 3.x testing.
- Light/dark testing.
- English testing.
- Simplified Chinese testing.
- Mobile testing.
- Safe-area testing.
- Bottom drawer testing.

Acceptance criteria:

The complete interface works correctly across all required themes, languages and screen sizes.

## Phase 8 — Release

- Security audit.
- Performance optimization.
- Rollback verification.
- IPK/APK packaging.
- OpenWrt 24.10 build.
- OpenWrt 25.12 build.
- Installation and upgrade tests.
- Documentation.

Acceptance criteria:

Release-ready architecture-independent packages for supported releases.

# 19. Claude Code Execution Rules

Before implementing anything:

1. Read this entire CLAUDE.md.
2. Inspect the repository.
3. Inspect target OpenWrt versions.
4. Inspect available LuCI APIs.
5. Inspect ucode and rpcd capabilities.
6. Inspect installed network utilities.
7. Inspect DSA driver interfaces.
8. Inspect Bootstrap theme behavior.
9. Inspect Argon 2.x and 3.x compatibility.
10. Verify localization conventions.
11. Identify potential network disruption risks.

Before implementing each feature:

- Explain the design.
- Identify required dependencies.
- Identify hardware limitations.
- Identify compatibility issues.
- Define acceptance criteria.

After implementing each feature:

- Review the implementation.
- Check security.
- Check performance.
- Check theme compatibility.
- Check internationalization.
- Check responsive behavior.
- Run available tests.
- Update documentation.

Do not invent APIs.

Do not assume a feature is supported.

Do not claim a feature is complete without testing.

Do not silently omit errors.

Do not make destructive changes without explicit approval.

Do not rewrite unrelated parts of the repository.

Do not generate all project files blindly before understanding the target environment.

# 20. Definition of Done

The project is ready for release only when all mandatory requirements are met.

## Architecture

- Native DSA integration.
- Native OpenWrt configuration compatibility.
- Modular ucode backend.
- Controlled RPC interface.
- No duplicate network configuration system.

## Functionality

- Port management.
- Bridge management.
- VLAN management.
- Tagged/untagged configuration.
- PVID.
- Port isolation where supported.
- Traffic statistics.
- Capability detection.
- Backup and rollback.

## Themes

- Bootstrap compatibility.
- Argon 2.x compatibility.
- Argon 3.x compatibility.
- Automatic light/dark adaptation.
- No manual theme switching.

## Internationalization

- English.
- Simplified Chinese.
- Automatic LuCI language following.
- Complete translation coverage.
- English fallback.

## Mobile

- Mobile-first design.
- Responsive layout.
- Collapsible headers.
- Bottom drawer dialogs.
- Mobile-friendly selection controls.
- Mobile notifications.
- Safe-area support.
- Touch-friendly interaction.

## Compatibility

- OpenWrt 24.10.
- OpenWrt 25.12.
- Architecture-independent packaging.
- SQM coexistence.
- firewall4 coexistence.

## Security and Reliability

- RPC ACL.
- Input validation.
- Safe command execution.
- Configuration backup.
- Rollback protection.
- No unauthorized network modifications.

---

# 21. Final Product Direction

Build **Switch Manager (交换机管理)** as a professional, standalone OpenWrt DSA management application.

The application must provide a modern and unified switch management experience without replacing OpenWrt's native networking architecture.

Prioritize:

1. Correct DSA functionality.
2. Hardware independence.
3. Configuration safety.
4. Native OpenWrt compatibility.
5. Theme consistency.
6. Complete internationalization.
7. Mobile usability.
8. Lightweight performance.
9. Security.
10. Long-term maintainability.

All development decisions must follow these principles.

**Build a reliable switch management application, not just a visually attractive LuCI interface.**